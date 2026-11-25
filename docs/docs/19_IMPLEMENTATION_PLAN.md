# 19 — Implementation Plan: TicketRush

> **Document ID:** DOC-19  
> **Version:** 1.0.0  
> **Status:** Approved for Implementation (Execution Blueprint for AI Coding Agent)  
> **Related Docs:** `20_CODING_AGENT_GUIDE.md`, `03_TDD.md`, `05_DATABASE.md`, `06_API_SPEC.md`, `15_TEST_PLAN.md`  

---

## 1. Milestone Dependency Graph

Coding Agent **dilarang** memulai milestone sebelum seluruh milestone dependensinya berstatus selesai dan seluruh test milestone tersebut lulus.

```mermaid
flowchart TD
    M1["M1: Foundation & Monorepo"] --> M2["M2: Database & Shared Contracts"]
    M2 --> M3["M3: Auth & Authorization"]
    M3 --> M4["M4: Event & Inventory Mgmt"]
    M4 --> M5["M5: Virtual Waiting Room"]
    M5 --> M6["M6: Admission System"]
    M4 --> M7["M7: Seat Locking & Reservation"]
    M6 --> M7
    M7 --> M8["M8: Checkout & Payment Simulation"]
    M8 --> M9["M9: E-Ticket Issuance"]
    M6 --> M10["M10: Background Workers & Scheduler"]
    M9 --> M10
    M10 --> M11["M11: Notification System"]
    M11 --> M12["M12: Frontend Integration"]
    M12 --> M13["M13: Admin Dashboard"]
    M10 --> M14["M14: Monitoring & Observability"]
    M13 --> M15["M15: Testing & Concurrency Validation"]
    M14 --> M15
    M15 --> M16["M16: Deployment & Documentation"]
```

---

## 2. Detailed Milestone & Task Breakdown (16 Milestones)

### Milestone 1: Foundation and Monorepo
- **Task M1-T1:** Inisialisasi monorepo `pnpm` + `Turborepo` + TypeScript strict + ESLint/Prettier + `docker-compose.dev.yml` (PostgreSQL 16, Redis 7, Mailpit).
  - **Dependencies:** None.
  - **Files to Create:** `package.json`, `pnpm-workspace.yaml`, `turbo.json`, `tsconfig.base.json`, `.env.example`, `.gitignore`, `docker-compose.dev.yml`, skeleton `apps/{web,api,worker,scheduler}/package.json`, `packages/{db,shared,queue,notifications}/package.json`.
  - **Acceptance Criteria:** `pnpm install`, `pnpm typecheck`, dan `docker compose -f docker-compose.dev.yml up -d` berjalan tanpa error.
  - **Tests Required:** Smoke check build & lint.

### Milestone 2: Database and Shared Contracts
- **Task M2-T1:** Implementasi `packages/shared` (enum constants, error codes, Zod schemas, HMAC QR signer, AES-256-GCM admission token cipher, canonical SHA-256 hash).
- **Task M2-T2:** Implementasi `packages/db` (18 tabel + 14 enum sesuai `05_DATABASE.md`, Drizzle config, 6 file migrasi berurutan, connection pool, dan idempotent `seed.ts`).
  - **Dependencies:** `M1-T1`.
  - **Files to Create:** `packages/shared/src/{constants,errors,crypto,schemas}.ts`, `packages/db/src/{schema.ts,client.ts,seed.ts}`, `packages/db/drizzle/0001..0006_*.sql`.
  - **Acceptance Criteria:** Migrasi berhasil diterapkan ke PostgreSQL kosong; `seed.ts` dapat dijalankan 2x berturut-turut tanpa error duplikat.
  - **Tests Required:** Unit tests untuk crypto/HMAC/Zod (`packages/shared/src/*.test.ts`).

### Milestone 3: Authentication and Authorization
- **Task M3-T1:** Bootstrap `apps/api` (Fastify 5, Pino logging + redaction, `@fastify/cors`, `@fastify/helmet`, `@fastify/cookie`, `@fastify/swagger`, `@fastify/rate-limit`, CSRF middleware, centralized error handler, `/health/live`, `/health/ready`).
- **Task M3-T2:** Modul `auth` (`register`, `login`, `logout`, `me`, Argon2id hashing, session PostgreSQL + cache Redis, `requireAuth`, `requireRole`).
  - **Dependencies:** `M2-T1`, `M2-T2`.
  - **Files to Create:** `apps/api/src/{server.ts,app.ts,plugins/*,modules/auth/*}`.
  - **Acceptance Criteria:** Semua endpoint `/api/v1/auth/*` sesuai `06_API_SPEC.md` & `14_SECURITY.md`.
  - **Tests Required:** `TC-AUTH-01..04` (Vitest integration tests).

### Milestone 4: Event and Inventory Management
- **Task M4-T1:** Modul `audit` (`writeAuditLog`) + modul `events` (public `GET /events*`, `GET /events/:id/seats`, admin CRUD event, kategori, bulk seat generator, seat status toggle, state transition validator).
  - **Dependencies:** `M3-T2`.
  - **Files to Create:** `apps/api/src/modules/audit/*`, `apps/api/src/modules/events/*`.
  - **Acceptance Criteria:** Validasi `BR-004..009` dan state machine `events.status` berjalan tepat; setiap aksi admin menulis `audit_logs`.
  - **Tests Required:** `TC-EVT-01..04` (termasuk uji penolakan transisi status ilegal `422`).

### Milestone 5: Virtual Waiting Room
- **Task M5-T1:** Modul `waiting-room` (`POST /queue/join` dengan atomic `events.last_queue_number`, `GET /queue/status` dengan Redis read cache + PG fallback, `POST /queue/heartbeat`, `DELETE /queue/leave`) + Socket.IO server dengan `@socket.io/redis-adapter` & auth cookie `tr_session`.
  - **Dependencies:** `M4-T1`.
  - **Files to Create:** `apps/api/src/modules/waiting-room/*`, `apps/api/src/plugins/socketio.ts`.
  - **Acceptance Criteria:** `queue/join` idempoten per `(event_id, user_id)`; posisi tetap utuh pasca disconnect; Redis cache fallback ke PG berjalan mulus.
  - **Tests Required:** `TC-QUE-01`, `TC-QUE-02`, `TC-QUE-06`.

### Milestone 6: Admission System
- **Task M6-T1:** Implementasi logika `admit-batch` (FIFO `FOR UPDATE SKIP LOCKED`, `queue_admissions` dengan `token_hash` + `token_encrypted`, outbox `queue.admitted`), `expire-admissions`, dan endpoint `POST /events/:id/admission/verify` + `GET/PATCH /admin/events/:id/queue/*`.
  - **Dependencies:** `M5-T1`.
  - **Files to Create:** `apps/api/src/modules/waiting-room/admission.service.ts`, `apps/api/src/modules/outbox/outbox.service.ts`.
  - **Acceptance Criteria:** Urutan admission 100% FIFO; jumlah active admission tidak melebihi `max_active_admissions`; token tidak bisa dipakai user/event lain.
  - **Tests Required:** `TC-QUE-03`, `TC-QUE-04`, `TC-QUE-05`.

### Milestone 7: Seat Locking and Reservation
- **Task M7-T1:** Modul `idempotency` (`idempotency.service.ts` sesuai `10_CONCURRENCY.md` Bagian 5).
- **Task M7-T2:** Modul `reservations` (`POST /reservations` sesuai algoritma `10_CONCURRENCY.md` Bagian 3, `GET /reservations/:id`, `DELETE /reservations/:id`, broadcast `seat:status_changed`).
  - **Dependencies:** `M4-T1`, `M6-T1`.
  - **Files to Create:** `apps/api/src/modules/idempotency/*`, `apps/api/src/modules/reservations/*`.
  - **Acceptance Criteria:** Zero overselling, zero double booking, deterministic lock ordering, batas tiket per user (`BR-014`), admission gate (`BR-015`).
  - **Tests Required:** `TC-RES-01..06`, `TC-CON-01`, `TC-CON-02`, `TC-CON-03`.

### Milestone 8: Checkout and Payment Simulation
- **Task M8-T1:** Modul `orders` (`POST /orders/checkout`, `GET /orders`, `GET /orders/:id`, `POST /orders/:id/cancel`, `POST /payments/simulate`, `POST /payments/:id/refund-simulate`, `GET /admin/orders`).
  - **Dependencies:** `M7-T2`.
  - **Files to Create:** `apps/api/src/modules/orders/*`.
  - **Acceptance Criteria:** Mode `SUCCEEDED`, `FAILED`, `DELAYED_SUCCESS` (delay di luar TX DB!) berjalan sesuai `10_CONCURRENCY.md` Bagian 4; `order.paid` ditulis ke `outbox_events` dalam transaksi yang sama; refund mengembalikan inventori & mem-void tiket.
  - **Tests Required:** `TC-CHK-01..05`, `TC-IDM-01..03`, `TC-CON-04`.

### Milestone 9: E-Ticket Issuance
- **Task M9-T1:** Modul `tickets` (`GET /tickets`, `GET /tickets/:id`, `GET /tickets/:id/download`, `POST /admin/tickets/:id/check-in`) + handler idempoten `issueTicketsForOrder(orderId)` (`10_CONCURRENCY.md` Bagian 6).
  - **Dependencies:** `M8-T1`.
  - **Files to Create:** `apps/api/src/modules/tickets/*`, `packages/shared/src/ticket-qr.ts`.
  - **Acceptance Criteria:** Penerbitan tiket idempoten (`UNIQUE (order_id, item_sequence)`), verifikasi HMAC QR akurat, check-in menolak tiket `VOIDED` atau sudah `CHECKED_IN`.
  - **Tests Required:** `TC-TKT-01..03`, `TC-WRK-01`.

### Milestone 10: Background Workers and Scheduler
- **Task M10-T1:** Implementasi `packages/queue` (factory Redis BullMQ, 6 queue definitions, Zod job schemas, DLQ helper).
- **Task M10-T2:** Implementasi `apps/scheduler` (Outbox Relay loop 500ms + pendaftaran 7 repeatable jobs + `/health/*` & `/metrics`).
- **Task M10-T3:** Implementasi `apps/worker` (workers untuk `queue-admission`, `reservation-lifecycle`, `ticket-issuance`, `maintenance`, graceful shutdown 25s, `/health/*` & `/metrics`).
  - **Dependencies:** `M6-T1`, `M9-T1`.
  - **Files to Create:** `packages/queue/src/*`, `apps/scheduler/src/*`, `apps/worker/src/*`.
  - **Acceptance Criteria:** Outbox `PENDING` terpublikasi `< 1s`; reservasi kedaluwarsa dilepaskan `<= 30s`; job gagal 5x masuk `dead-letter-queue`; `SIGTERM` menutup worker dengan bersih.
  - **Tests Required:** `TC-WRK-01`, `TC-FAIL-01`, `TC-FAIL-02`.

### Milestone 11: Notification System
- **Task M11-T1:** Implementasi `packages/notifications` (template renderer, `web-push` VAPID sender dengan handler `404`/`410`, `Nodemailer` SMTP sender).
- **Task M11-T2:** Worker `notifications` (`dispatch-notification`, `send-web-push`, `send-email`, `@socket.io/redis-emitter`) + API modul `notifications` (`/api/v1/notifications/*`).
  - **Dependencies:** `M10-T3`.
  - **Files to Create:** `packages/notifications/src/*`, `apps/worker/src/processors/notifications.processor.ts`, `apps/api/src/modules/notifications/*`.
  - **Acceptance Criteria:** In-App, Socket.IO, Web Push, dan Email (Mailpit) bekerja independen dengan dedupe key & fallback email (`12_NOTIFICATIONS.md`).
  - **Tests Required:** `TC-NTF-01..04`.

### Milestone 12: Frontend Integration
- **Task M12-T1:** Setup `apps/web` (SvelteKit 2, Svelte 5, Tailwind v4, shadcn-svelte, TanStack Query v5, typed API client dengan otomatis `X-Requested-With` & `Idempotency-Key`, Socket.IO client, Service Worker `static/sw.js`).
- **Task M12-T2:** Implementasi 12 halaman pengguna (`/`, `/events`, `/events/[eventId]`, `/login`, `/register`, `/events/[eventId]/queue`, `/events/[eventId]/select`, `/checkout/[reservationId]`, `/payment/[orderId]`, `/tickets`, `/dashboard`, `/notifications`) sesuai `13_UI_UX_SPEC.md`.
  - **Dependencies:** `M11-T2`.
  - **Files to Create:** `apps/web/src/lib/*`, `apps/web/static/sw.js`, `apps/web/src/routes/**`.
  - **Acceptance Criteria:** Seluruh 12 halaman responsif (`360px`–`1280px`), memiliki loading/empty/error states, dan alur pembelian end-to-end berjalan mulus.
  - **Tests Required:** Playwright E2E `TC-E2E-01` (jalur pembeli).

### Milestone 13: Admin Dashboard
- **Task M13-T1:** Implementasi 4 halaman admin (`/admin`, `/admin/events`, `/admin/tickets`, `/admin/monitoring`) beserta proteksi route `ADMIN`.
  - **Dependencies:** `M12-T2`.
  - **Files to Create:** `apps/web/src/routes/admin/**`.
  - **Acceptance Criteria:** Admin dapat membuat event, bulk generate kursi, mengubah status & admission rate, melihat order, simulasi refund, check-in tiket, dan melihat audit logs.
  - **Tests Required:** Playwright E2E jalur admin & `TC-ADM-01..03`.

### Milestone 14: Monitoring and Observability
- **Task M14-T1:** Instrumentasi seluruh metrik Prometheus pada `17_OBSERVABILITY.md` di `apps/api`, `apps/worker`, `apps/scheduler` + endpoint `GET /api/v1/admin/monitoring/overview`.
- **Task M14-T2:** Konfigurasi `infra/prometheus/prometheus.yml`, `alert_rules.yml`, dan 2 dashboard JSON Grafana (`infra/grafana/dashboards/*`).
  - **Dependencies:** `M10-T3`.
  - **Files to Create:** `packages/shared/src/metrics.ts`, `infra/prometheus/*`, `infra/grafana/*`.
  - **Acceptance Criteria:** Prometheus memanen seluruh target `UP`; kedua dashboard Grafana menampilkan data real-time tanpa panel error.
  - **Tests Required:** `TC-OBS-01..02`.

### Milestone 15: Testing and Concurrency Validation
- **Task M15-T1:** Melengkapi seluruh suite `tests/concurrency/*.test.ts`, `tests/e2e/*.spec.ts`, serta 3 skrip k6 (`tests/load/scenario-{100,1000,10000}vu.js`) dan `tests/load/verify-integrity.ts`.
  - **Dependencies:** `M13-T1`, `M14-T2`.
  - **Files to Create:** `tests/concurrency/*`, `tests/e2e/*`, `tests/load/*`.
  - **Acceptance Criteria:** 100% unit, integration, worker, concurrency, dan Playwright E2E tests lulus; `k6` 100 VU & 1.000 VU dijalankan dengan `0` overselling dan laporan aktual tersimpan.
  - **Tests Required:** Full regression & load test suite.

### Milestone 16: Deployment and Documentation
- **Task M16-T1:** Membuat `Dockerfile` multi-stage untuk `web`, `api`, `worker`, `scheduler`, `docker-compose.yml` produksi dengan resource limits (`18_DEPLOYMENT.md`), `infra/nginx/nginx.conf`, `infra/scripts/backup-db.sh`, dan `README.md` root repo.
  - **Dependencies:** `M15-T1`.
  - **Files to Create:** `apps/*/Dockerfile`, `docker-compose.yml`, `infra/nginx/nginx.conf`, `infra/scripts/backup-db.sh`, `README.md`.
  - **Acceptance Criteria:** `docker compose up -d` menyala bersih dalam budget RAM home server (`<= 6.5 GB`), seluruh health check `healthy`, dan backup/restore DB terverifikasi.
  - **Tests Required:** Smoke test penuh di atas Docker Compose produksi.
