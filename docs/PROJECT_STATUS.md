# TicketRush — Project & Documentation Status

> **Last Updated:** 2026-11-25  
> **Documentation Version:** 1.0.0  
> **Implementation Phase:** SELESAI (M1-T1 s/d M16-T1 SELESAI)  

---

## 0. Milestone Progress

| Milestone | Task | Status | Catatan |
| :--- | :--- | :--- | :--- |
| M1 | M1-T1 (Environment & Tooling Setup) | **SELESAI** | Commit `c521b7d`. Semua acceptance criteria terpenuhi: `pnpm install` sukses, `pnpm typecheck` exit 0, `docker compose dev up` dengan 3 container healthy (`ticketrush-postgres` di host port 5433, `ticketrush-redis`, `ticketrush-mailpit`). |
| M2 | M2-T1 (Database Schema & Migrations) | **SELESAI** | 18 tabel + 14 enum terbuat di `ticketrush-postgres`, 6 migrasi berjalan. |
| M2 | M2-T2 (Seed & Shared Validation) | **SELESAI** | Seed idempotent (2x, 3 users/2 events/100 seats), unit test shared 20/20 lulus, typecheck 8/8. |
| M3 | M3-T1 (Auth: Register & Login) | **SELESAI** | Typecheck 10/10. `/health/live` dan `/health/ready` 200 (postgres+redis up). Auth flow end-to-end via curl: register 201, login 200 (cookie `tr_session` HttpOnly), me 200, logout 200, me setelah logout 401 (session revoked). |
| M3 | M3-T2 (Auth: Session & Logout) | **SELESAI** | Tercover verifikasi M3-T1: logout mencabut session, `me` setelah logout 401 (session revoked). |
| M16 | M16-T1 (Deployment & Documentation) | **SELESAI** | Commit `e4c29bd`. `infra/docker/api.Dockerfile` (satu basis multi-stage untuk api/worker/scheduler via `--build-arg SERVICE`, Node 22 alpine, user non-root uid 1001) + `infra/docker/web.Dockerfile` (SvelteKit adapter-node, `PORT=3000`). `docker-compose.yml` produksi: 12 layanan (postgres, redis, mailpit, api, worker, scheduler, web, nginx, prometheus, grafana, postgres_exporter, redis_exporter) dengan resource limit, healthcheck, log rotation 10m x3, volume persisten, network privat. `infra/nginx/nginx.conf`: reverse proxy `/`→web, `/api/`→api (limit 30 r/s burst 60), `/health/`→api, `/grafana/`→grafana sub-path, `/metrics` 403, security header, resolusi DNS runtime via variabel (container recreate tidak memutus upstream). `infra/scripts/backup-db.sh`: pg_dump -Fc + verifikasi pg_restore -l + retensi 14 hari, kredensial dibaca dari container. `packages/db/src/migrate.ts`: runner SQL idempoten (tabel `drizzle.applied_migrations`), karena `drizzle-kit migrate` butuh snapshot yang tidak ada di repo. `README.md` + `.env.production.example`. Bug produksi ditemukan & diperbaiki: kategori dengan nama duplikat membalas 503 (unique violation tak tertangani) → kini 409. Verifikasi nyata: build 4 image sukses; `docker compose up` semua service healthy; alur penuh lewat nginx (create event → kategori → bulk seat → 3 transisi → register → queue → ADMITTED → reserve → checkout → pay → e-ticket → admin monitoring → audit log) 20/20 PASS; Prometheus 5/5 target UP; Grafana 2 dashboard terprovisi, `/grafana/api/health` OK; backup 80 KB + restore ke DB baru menghasilkan 12 users/8 events/1 order/1 ticket; migrasi idempoten terbukti (run kedua skip semua 6 file, 18 tabel); RAM idle stack ±650 MB (budget 6,5 GB); `pnpm build` 8/8, `pnpm typecheck` 0 errors, `pnpm test` 22/22. |
| M15 | M15-T1 (Test suites & load testing) | **SELESAI** | Commit `46e7b12`, `b27e0b0`, `e800b5b`, `f1301d1`. Concurrency/API (`tests/concurrency/`): TC-CON-01..04, TC-IDM-01..03, TC-AUTH-01..04, TC-QUE-01..06, TC-WRK-01 = 10/10 hijau terhadap stack dev nyata. E2E Playwright (`tests/e2e/flow.spec.ts`): TC-E2E-01 alur penuh admin create+open event, register, queue, admit, reserve, checkout, pay, e-ticket, admin check-in = 1/1 lulus (54,5s). Bug nyata ditemukan & diperbaiki lewat E2E: (1) response JSON schema auth memotong envelope `{success,data}` sehingga `/auth/login` membalas `{}`; (2) guard `/admin/*` redirect sebelum `/auth/me` selesai (hard reload memantulkan admin ke login). Load test k6 (`tests/load/`): 100 VU lulus seluruh threshold (failed 0,04%; p95 events 148,69 ms; p95 reservations 211,16 ms), 1.000 VU error rate tetap 0,15% namun p95 melewati target (events 1,53 s, queue_status 2,49 s, reservations 2,59 s), 10.000 VU tidak selesai karena generator OOM di 8.657/10.000 VU. Invarian integritas docs/16 §4 lulus 100% di semua run (0 oversold, 0 double booking, 0 order stuck PAID, 0 tiket ganda). Hasil aktual: `tests/load/reports/LOAD_TEST_RESULTS.md`. |
| M14 | M14-T1 (Prometheus instrumentation) | **SELESAI** | Commit `0669a75`, `f8d9d80`. `packages/shared/src/metrics.ts`: registry + 18 metrik katalog docs/17 §3. API: onResponse hook, `GET /metrics`, error counter di centralized handler, idempotency replay counter, reservation/checkout/payment counters. Worker: bullmq queue gauges 15s, worker_job_duration histogram, dlq counter, outbox pending gauge, admissions/tickets/expired/notifications counters. Scheduler: queue_waiting/active_admissions/outbox_pending gauges 15s. Verifikasi nyata: alur join→admit→reserve→checkout→pay memunculkan `queue_admissions_total`, `reservations_created_total{outcome=success}`, `checkouts_total`, `payments_total`, `tickets_issued_total`, `notifications_sent_total` (in_app/email) di endpoint /metrics masing-masing proses. |
| M14 | M14-T2 (Prometheus + Grafana) | **SELESAI** | Commit `6921275`. `infra/prometheus/prometheus.yml` (5 target, 15s) + `alert_rules.yml` (7 rule docs/17 §5, `promtool check config` SUCCESS), `infra/grafana/provisioning/{datasources,dashboards}`, 2 dashboard JSON (`ticketrush-overview` 10 panel, `ticketrush-infra-workers` 13 panel). Terverifikasi: Prometheus scrape `api`/`worker`/`scheduler` = UP dan mengembalikan series `ticketrush_*`; Grafana mem-provision datasource uid `prometheus` + kedua dashboard; 20 query panel diuji via `/api/ds/query` semuanya 200 dengan frame. Catatan deviasi: Prometheus diganti target `localhost` saat uji lokal karena nama service compose tidak resolve di luar jaringan compose; konfigurasi repo tetap memakai nama service. |
| M13 | M13-T1 (Admin Console UI) | **SELESAI** | Commit `ab293ef`…`c67ddde`. API: GET /admin/events/:eventId (detail + kategori). Web: /admin/events (list + filter + create link), /admin/events/new (form lengkap), /admin/events/[eventId] (transisi status + stats waiting room live + config form + tabel kategori + form kategori + bulk seats), /admin/tickets (tab order: filter status + refund modal alasan; tab check-in: ticketId + optional QR payload). Perbaikan: `categoryUpdateSchema` + totalQuantity (spec docs/06 §316) dengan delta `availableQuantity` + floor sold+locked; check-in idempoten. E2E admin (curl): create event 201, kategori 201, bulk seats 10 inserted, DRAFT->PUBLISHED->QUEUE_OPEN->ON_SALE 200, queue config 200, queue stats live, transisi illegal 422, user3 full chain join->ADMITTED->reserve->checkout->SUCCEEDED->TICKETS_ISSUED, refund 200 (order/payment REFUNDED, tiket VOIDED, kursi AVAILABLE), check-in ISSUED->CHECKED_IN + replay. Typecheck 0 errors, build OK, test 22/22. |
| M12 | M12-T1 (Web infrastructure) | **SELESAI** | Deps (svelte-query v5, socket.io-client, zod, tailwind v4, adapter-node, bits-ui), `app.css` @theme tokens (terracotta/mustard/warm off-white, Georgia display), `DESIGN.md`, lib (api.ts, config.ts, idempotency.ts, socket.ts, auth store runes, format.ts), components dasar, `static/sw.js`, layout QueryClientProvider + ssr=false. Typecheck 0 errors, build adapter-node OK. |
| M12 | M12-T2a (Landing + event listing) | **SELESAI** | `/` (hero serif, CTA, badge Mode Simulasi, feature list, featured events) + `/events` (debounced search, status filter, pagination, 9-card grid) + EventCard. |
| M12 | M12-T2b (Event detail, login, register) | **SELESAI** | `/events/[eventId]` (banner, countdown aria-live, tabel kategori, sticky CTA + login gate), `/login` (?redirect=), `/register` (password strength meter, auto-login). |
| M12 | M12-T2c (Sisa 7 halaman + dashboard API) | **SELESAI** | `/events/[eventId]/queue` (join idempoten, posisi + ETA + poll 5s, countdown admission, leave modal), `/events/[eventId]/select` (kategori + grid kursi SEATED + stepper GA, reserve dengan `x-admission-token`), `/checkout/[reservationId]` (countdown, rincian, checkout idempoten, cancel), `/payment/[orderId]` (3 mode simulasi, polling tiket + redirect), `/tickets` (list + unduh HTML), `/tickets/[ticketId]` (kartu e-ticket cetak), `/orders`, `/notifications` (read/read-all), `/dashboard` + endpoint baru `GET /dashboard`. App shell: nav + NotificationBell unread 30s + logout. Typecheck 0 errors, build OK, E2E API create sampai tiket ISSUED 2 buah + download HTML 200. |
| M11 | M11-T1 (packages/notifications) | **SELESAI** | Commit `d500aea`. Template renderer 6 eventTypes (verbatim per 12_NOTIFICATIONS.md §3), web-push VAPID sender (404/410 deactivate, 429/5xx retry), nodemailer SMTP sender (skipped if SMTP_HOST unset). |
| M11 | M11-T2 (worker + API) | **SELESAI** | Commit `d500aea`. dispatchNotification (dedupe, in-app, prefs check, push+email enqueue); API notifications module (list/unreadCount, read, read-all, preferences upsert, push subscribe/unsubscribe). E2E: RESERVATION_EXPIRING + PAYMENT_SUCCEEDED + TICKET_ISSUED delivered, Mailpit 2 emails, prefs + subscribe flows OK. |
| M10 | M10-T1 (packages/queue) | **SELESAI** | Commit `b5be26e`. 6 queue definitions, Zod payload schemas per 11_ASYNC_JOBS.md §5, DLQ helper, concurrency/retry options. |
| M10 | M10-T2 (scheduler) | **SELESAI** | Commit `b5be26e`. Outbox relay 500ms (SKIP LOCKED, mapping §3, delayed expire-reservation, retry backoff 2^min(n,6), FAILED at 20); 7 repeatable jobs §4; /health + /metrics :9101. |
| M10 | M10-T3 (workers) | **SELESAI** | Commit `b5be26e`. Workers queue-admission/reservation-lifecycle/notifications/maintenance/ticket-issuance; DLQ listener; graceful shutdown 25s; /health + /metrics :9102. E2E: relay PUBLISHED, expire-reservation EXPIRED + inventory restore + outbox, notifications in-app rows dedupe, SIGTERM clean exit. |
| M9 | M9-T1 (E-Ticket Issuance) | **SELESAI** | Commit `f050b7c`. issueTicketsForOrder per 10_CONCURRENCY.md §6 (idempoten, onConflictDoNothing, outbox ticket.issued); worker issue-tickets (conc 5) + ticket-sweep sweep 60s; payments enqueue post-commit (jobId tanpa colon); api tickets module (list/detail/download json+html/check-in admin dengan qr verify HMAC + audit). E2E: 3 tiket ISSUED, qrPayload terverifikasi, check-in idempoten, wrong QR 422, access control 404. |
| M8 | M8-T1 (Orders + Payment Simulation) | **SELESAI** | Commit feature M8. orders module: checkout (idempotent, PENDING_PAYMENT), GET orders/detail/admin, cancel (release seats+inventori), payments/simulate (SUCCEEDED/FAILED/DELAYED_SUCCESS, atomic PAID+CONFIRMED+SOLD+CONSUMED+COMPLETED+outbox order.paid), refund-simulate (ADMIN, REFUNDED + release + audit). E2E: checkout+replay 201, FAILED 200, SUCCEEDED atomic side-effects, re-pay 422, refund 200 (kuota 98-100), cancel 200, DELAYED 3.06s, admin list 200. |
| M7 | M7-T1 (Idempotency Module) | **SELESAI** | Commit `62f5e87`. `idempotency.service.ts`: acquireOrReplay (conflict handling, payload mismatch 422, in-flight 409, replay COMPLETED), complete, releaseOnFailure — sesuai `10_CONCURRENCY.md` §5. |
| M7 | M7-T2 (Reservations / Seat Locking) | **SELESAI** | Commit `62f5e87`. `POST /reservations` algoritma §3 persis: lock_timeout 3000ms, admission gate BR-015, advisory lock (user:event) BR-014, lock categories→seats ORDER BY id ASC, totalAmount server-side, outbox `reservation.created`. `GET /reservations/:id` (+remainingSeconds), `DELETE /reservations/:id` (CANCELLED + release seats + restore kuota + cancel order PENDING_PAYMENT + outbox). E2E: create 201 GA qty2, replay 201, limit 422, no-token 403 ADMISSION_REQUIRED, invalid token 403, payload mismatch 422, GET 200, DELETE 200 restore kuota. |
| M6 | M6-T1 (Admission System) | **SELESAI** | Commit `fa0de58`. Worker `admit-batch` (FIFO `FOR UPDATE SKIP LOCKED`, slot = min(batch, maxActiveAdmissions - activeCount), token 64-hex + sha256 + AES-256-GCM, outbox `queue.admitted`), worker `expire-admissions` (EXPIRED + clear token), scheduler repeatable 10s/30s, admin `GET .../queue/stats` + `PATCH .../queue/config` (audit `queue.config.update`), outbox helper. E2E: admit-batch WAITING->ADMITTED + token + outbox; expire-admissions EXPIRED + entry EXPIRED; stats/config live. Typecheck 11/11. |
| M5 | M5-T1 (Virtual Waiting Room: Queue Core API) | **SELESAI** | Commit `342f23b`. Modul `queue` lengkap: `POST /events/:id/queue/join` (idempotent BR-011, tx + `FOR UPDATE` pada events, `Idempotency-Key` + request-hash replay check), `GET /events/:id/queue/status` (posisi = queueNumber - admittedSeq - 1, ETA = ceil(ahead/rate)*60, Redis cache TTL 3s), `POST /queue/heartbeat`, `DELETE /queue/leave` (revoke admission + LEFT), `POST /events/:id/admission/verify` (sha256 token lookup, 403 `ADMISSION_INVALID`). Fix CSRF header (`x-requested-with`), tambah `ADMISSION_ENCRYPTION_KEY` + ioredis. E2E: join 201, rejoin 200, status positionAhead/ETA benar, heartbeat ack, leave LEFT lalu 404, admission verify valid 200 / invalid 403. Typecheck lulus, shared tests 20/20. |
| M4 | M4-T1 (Event & Inventory Management) | **SELESAI** | Commit `14fe3d3`. Modul `audit` + `events` lengkap. Verifikasi E2E: admin create event 201, update 200, publish 200 (dengan precondition cek kategori), illegal transition `PUBLISHED -> DRAFT` 422 `INVALID_STATE_TRANSITION`, bulk seats 201 (340 kursi), category create/update 200, seat block/unblock 200, public `GET /events` + detail + seats 200, audit_logs terisi (5 entri). Typecheck lulus. Bug fix: `requireRole` tanpa `requireAuth` sebelumnya menyebabkan admin route selalu 401. |

### Catatan Penyimpangan

- **M1-T1:** Port PostgreSQL host digeser dari `5432` ke `5433` karena `5432` sudah dipakai container lain (`ali-postgres`).

---

## 1. Documentation Status Summary

- **Overall Status:** `COMPLETE & AUDITED`
- **Completed Documents:** 21/21 kelompok dokumen + `README.md` + `PROJECT_STATUS.md` (total `31` file Markdown):
  - `00_PROJECT_OVERVIEW.md` .. `03_TDD.md` (4 file)
  - `adr/ADR-001` .. `adr/ADR-009` (9 file)
  - `05_DATABASE.md` .. `20_CODING_AGENT_GUIDE.md` (16 file)
  - `README.md` & `PROJECT_STATUS.md` (2 file)
- **Pending Documents:** `0` (seluruh dokumen selesai).

---

## 2. Active Assumptions Register

| ID | Asumsi | Alasan | Dampak | Perlu Konfirmasi? |
| :--- | :--- | :--- | :--- | :---: |
| **ASM-01** | Home server Ubuntu memiliki minimal `4 vCPU`, `8 GB RAM`, `50 GB SSD`. | Profil umum mini PC / home server. | Menentukan memory limits di `18_DEPLOYMENT.md` (total alokasi ~5.8 GB) dan max connections PostgreSQL (`100`). | Ya (jika spesifikasi server aktual lebih kecil) |
| **ASM-02** | Mata uang default adalah `IDR` (`BIGINT` tanpa desimal). | Lokasi pengguna & menghindari floating-point error. | Semua kolom harga menggunakan `BIGINT` + `currency = 'IDR'`. | Tidak |
| **ASM-03** | Batas default tiket per user per event adalah `4` (`max_tickets_per_user`). | Mencegah monopoli inventori pada simulasi ticket war. | Ditegakkan pada `BR-014` dan dapat diubah per event oleh Admin. | Tidak |
| **ASM-04** | Email lokal/simulasi menggunakan **Mailpit** (`mailpit:1025`), dapat diganti ke SMTP nyata via `.env`. | Menghindari ketergantungan layanan SMTP berbayar saat pengujian & k6. | Tidak ada pengiriman email keluar yang gagal akibat limit SMTP saat load test. | Tidak |
| **ASM-05** | Seluruh angka latensi p95/p99 pada `02_SRS.md` & `16_LOAD_TESTING.md` adalah **target awal**, bukan klaim hasil uji sebelum `k6` dijalankan. | Kejujuran teknis & keterbatasan home server. | Hasil aktual wajib dicatat di `tests/load/reports/` setelah M15 dijalankan. | Tidak |

---

## 3. Open Decisions (Non-Blocking Defaults Applied)

Semua keputusan kritis telah dikunci dengan *safe defaults* sehingga Coding Agent tidak perlu berhenti. Daftar berikut hanya bersifat opsional untuk konfirmasi pemilik proyek sebelum rilis produksi:
1. **Domain Publik Cloudflare Tunnel (`PUBLIC_APP_URL`):** Default `.env.example` menggunakan placeholder `https://ticketrush.example.com`; ganti dengan domain Cloudflare Anda saat deployment M16.
2. **SMTP Produksi:** Default menggunakan `Mailpit` internal; jika ingin mengirim email ke kotak masuk Gmail sungguhan saat demo, isi kredensial SMTP di `.env`.
3. **Akses Publik Grafana (`/grafana`):** Disarankan menambahkan policy **Cloudflare Access** di Cloudflare Zero Trust selain login internal Grafana.

---

## 4. Known Risks & Mitigations

| Risk ID | Risiko | Mitigasi dalam Spesifikasi |
| :--- | :--- | :--- |
| **RSK-01** | Exhaustion koneksi PostgreSQL saat `10.000 VU` mengakses Waiting Room. | Polling status antrean di-cache di Redis (TTL 3s) dan Virtual Waiting Room membatasi pembeli aktif via `max_active_admissions` (`ADR-005`, `18_DEPLOYMENT.md`). |
| **RSK-02** | Redis kehabisan memori akibat cache tanpa batas sehingga BullMQ menolak job (`noeviction`). | Semua cache non-BullMQ wajib memiliki TTL eksplisit dan Redis dipantau lewat alert `RedisMemoryHigh` (`17_OBSERVABILITY.md`). |
| **RSK-03** | Web Push gagal terkirim pada perangkat iOS non-PWA atau browser dengan izin ditolak. | Sistem menyimpan In-App Notification, menyediakan Email Fallback untuk event kritis, dan menampilkan info keterbatasan secara transparan di UI (`12_NOTIFICATIONS.md`). |
| **RSK-04** | Deadlock PostgreSQL saat pemilihan multi-kursi secara paralel. | Seluruh penguncian mengikuti Canonical Lock Order (`ORDER BY id ASC FOR UPDATE`) + `lock_timeout = 3000ms` (`10_CONCURRENCY.md`). |

---

## 5. Last Consistency Audit

- **Audit Date:** 2026-11-25
- **Audit Scope:** Seluruh 31 file dokumentasi (`docs/` dan `docs/adr/`).
- **Checks Verified:**
  - Kelengkapan seluruh 21 kelompok dokumentasi + indeks + status.
  - Konsistensi penamaan 18 tabel PostgreSQL & 14 enum terhadap `05_DATABASE.md`.
  - Konsistensi endpoint `/api/v1/*`, header (`Idempotency-Key`, `X-Admission-Token`, `X-Requested-With`), dan error codes terhadap `06_API_SPEC.md`.
  - Konsistensi status & transisi pada `08_STATE_MACHINES.md`, `07_BUSINESS_RULES.md`, `09_WORKFLOWS.md`, dan `10_CONCURRENCY.md`.
  - Validitas sintaks blok diagram Mermaid dan ketiadaan referensi file rusak atau placeholder ambigu (`TBD`/`TODO`).
- **Audit Result:** **PASS (0 inconsistencies remaining).**
