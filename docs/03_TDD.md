# 03 — Technical Design Document (TDD): TicketRush

> **Document ID:** DOC-03  
> **Version:** 1.0.0  
> **Status:** Approved for Implementation  
> **Related Docs:** `docs/adr/*`, `05_DATABASE.md`, `06_API_SPEC.md`, `10_CONCURRENCY.md`, `11_ASYNC_JOBS.md`, `18_DEPLOYMENT.md`  

---

## 1. Overall Architecture

TicketRush menggunakan arsitektur **Modular Monolith** yang terorganisasi dalam satu monorepo (`pnpm` + `Turborepo`) dan dijalankan sebagai **4 proses runtime terpisah**:

1. **`apps/web` (Web Application):** SvelteKit 2 + Svelte 5 SSR/SPA server.
2. **`apps/api` (API & Realtime Server):** Fastify 5 REST API + OpenAPI + Socket.IO server.
3. **`apps/worker` (Background Worker):** BullMQ worker processor untuk admission, expiration, ticket issuance, notification delivery, dan maintenance.
4. **`apps/scheduler` (Scheduler & Outbox Relay):** Proses khusus yang menjalankan *Transactional Outbox Poller* dan mendaftarkan *BullMQ repeatable jobs* secara terpusat (single-leader / Redis distributed lock).

**Prinsip Utama:**
- **PostgreSQL 16** adalah *Single Source of Truth* untuk seluruh data pengguna, event, inventori, kursi, antrean, admission, reservasi, order, pembayaran, tiket, idempotency, dan outbox.
- **Redis 7** berfungsi sebagai broker BullMQ, adapter Socket.IO (`@socket.io/redis-adapter`), cache status baca cepat (posisi antrean, sesi), *rate-limiter store*, dan *distributed lock* untuk scheduler. Kehilangan data Redis tidak boleh menyebabkan kehilangan transaksi atau *overselling*.

---

## 2. System Architecture Diagram

```mermaid
flowchart TB
    User["Browser / Mobile User"] -->|HTTPS| CF["Cloudflare Tunnel (cloudflared)"]
    Admin["Admin Browser"] -->|HTTPS| CF
    K6["k6 Load Tester"] -->|HTTP/WS| Nginx

    CF -->|HTTP| Nginx["Nginx Reverse Proxy"]

    Nginx -->|/ (SSR & Assets)| Web["apps/web\n(SvelteKit 2 + Svelte 5)"]
    Nginx -->|/api/* & /socket.io/*| API["apps/api\n(Fastify 5 + Socket.IO)"]
    Nginx -->|/grafana/* (Admin)| Grafana["Grafana Dashboard"]

    Web -->|Internal HTTP /api/v1| API

    API -->|Read/Write TX| PG[("PostgreSQL 16\n(Source of Truth)")]
    API -->|Cache / RateLimit / Socket.IO PubSub| Redis[("Redis 7\n(Cache & BullMQ)")]

    Scheduler["apps/scheduler\n(Outbox Relay & Cron)"] -->|Poll outbox_events| PG
    Scheduler -->|Enqueue Jobs| Redis

    Worker["apps/worker\n(BullMQ Workers)"] -->|Consume Jobs| Redis
    Worker -->|Transactional Updates| PG
    Worker -->|Emit Realtime via Redis Emitter| Redis
    Worker -->|Web Push VAPID| PushSvc["Browser Push Services"]
    Worker -->|SMTP| Mail["Mailpit / SMTP Server"]

    Prom["Prometheus"] -->|Scrape /metrics| API
    Prom -->|Scrape /metrics| Worker
    Prom -->|Scrape /metrics| Scheduler
    Prom -->|Scrape| Exporters["postgres_exporter & redis_exporter"]
    Grafana --> Prom
```

---

## 3. Monorepo Directory Structure & Application Boundaries

Struktur direktori monorepo yang **wajib** diikuti oleh Coding Agent:

```text
ticketrush/
├── package.json                  # Root workspace scripts
├── pnpm-workspace.yaml           # apps/*, packages/*
├── turbo.json                    # Turborepo pipeline (build, dev, test, lint, typecheck)
├── tsconfig.base.json            # Shared strict TypeScript config
├── docker-compose.yml            # Production / Home Server stack
├── docker-compose.dev.yml        # Local dev dependencies (PG, Redis, Mailpit)
├── apps/
│   ├── web/                      # SvelteKit 2 + Svelte 5 + Tailwind + shadcn-svelte + TanStack Query
│   ├── api/                      # Fastify 5 + OpenAPI + Socket.IO + Domain Modules
│   ├── worker/                   # BullMQ Workers entrypoint + /metrics + /health
│   └── scheduler/                # Outbox Publisher + BullMQ Repeatable Job Scheduler + /metrics
├── packages/
│   ├── db/                       # Drizzle ORM schema, migrations, client pool, seed script
│   ├── shared/                   # Shared Zod schemas, TypeScript types, error codes, constants, HMAC utils
│   ├── queue/                    # BullMQ queue definitions, job payload schemas, Redis client factory
│   └── notifications/            # Web Push sender, Nodemailer sender, template renderer
├── infra/
│   ├── nginx/                    # nginx.conf
│   ├── prometheus/               # prometheus.yml & alert_rules.yml
│   └── grafana/                  # provisioned datasources & JSON dashboards
├── tests/
│   ├── e2e/                      # Playwright E2E specs
│   ├── concurrency/              # Vitest high-concurrency DB & API race tests
│   └── load/                     # k6 scripts (100, 1000, 10000 VU)
└── docs/                         # Paket dokumentasi teknis ini
```

### 3.1 Module Boundaries di dalam `apps/api/src/modules/`

Setiap modul domain terisolasi dengan struktur seragam: `*.routes.ts`, `*.service.ts`, `*.repository.ts`, `*.schema.ts`.

| Modul | Tanggung Jawab | Modul yang Boleh Diimpor |
| :--- | :--- | :--- |
| `auth` | Registrasi, login, logout, manajemen sesi, middleware autentikasi & otorisasi. | `packages/db`, `packages/shared` |
| `events` | Katalog event publik, admin CRUD event/kategori/kursi, transisi status event. | `auth`, `audit`, `packages/db`, `packages/shared` |
| `waiting-room` | Join queue, status antrean, heartbeat, leave, verifikasi admission token, statistik antrean. | `auth`, `events`, `packages/db`, `packages/queue` |
| `reservations` | Seat locking, pembuatan reservasi, pembatalan reservasi, pengecekan batas tiket per user. | `auth`, `events`, `waiting-room`, `idempotency`, `packages/db` |
| `orders` | Checkout, pembuatan order, pembatalan order, simulasi pembayaran, simulasi refund. | `auth`, `reservations`, `idempotency`, `outbox`, `audit`, `packages/db` |
| `tickets` | Pengambilan daftar/detail e-ticket, verifikasi QR HMAC, admin check-in tiket. | `auth`, `orders`, `audit`, `packages/db`, `packages/shared` |
| `notifications` | Inbox in-app, preferensi notifikasi, manajemen push subscriptions. | `auth`, `packages/db`, `packages/shared` |
| `idempotency` | Middleware & helper kunci idempotency (lock, fingerprint, replay response). | `packages/db`, `packages/shared` |
| `outbox` | Helper `insertOutboxEvent(tx, ...)` yang dipanggil di dalam transaksi Drizzle DB. | `packages/db`, `packages/shared` |
| `audit` | Helper `writeAuditLog(tx, ...)` untuk aksi admin. | `packages/db` |
| `monitoring` | Endpoint `/metrics`, `/health/live`, `/health/ready`, dan `/api/v1/admin/monitoring/overview`. | `packages/db`, `packages/queue` |

**Aturan Ketat Boundary:**
- Dilarang terjadi *circular dependency* antar modul.
- Modul tidak boleh menulis langsung ke tabel milik modul lain kecuali melalui *service/repository* modul tersebut atau dalam transaksi terkoordinasi yang didokumentasikan pada `10_CONCURRENCY.md`.
- `apps/web` tidak boleh mengimpor `packages/db` atau `packages/queue`; `apps/web` hanya boleh mengimpor `packages/shared` untuk tipe data dan skema validasi.

---

## 4. Runtime Architecture & Process Responsibilities

| Proses | Port Internal | Tanggung Jawab Utama |
| :--- | :---: | :--- |
| **`web`** | `3000` | Rendering SvelteKit SSR, melayani aset statis, Service Worker (`/sw.js`), dan meneruskan panggilan API. |
| **`api`** | `4000` | Menangani seluruh REST API (`/api/v1/*`), dokumentasi Swagger (`/docs`), WebSocket Socket.IO (`/socket.io`), `/health/*`, dan `/metrics`. |
| **`worker`** | `4001` | Menjalankan BullMQ workers (`queue-admission`, `reservation-lifecycle`, `ticket-issuance`, `notifications`, `maintenance`) + HTTP server kecil khusus `/health/*` dan `/metrics`. |
| **`scheduler`** | `4002` | Menjalankan loop *Outbox Relay* (setiap `500 ms` dengan `SELECT ... FOR UPDATE SKIP LOCKED`) dan menjadwalkan *repeatable jobs* BullMQ + HTTP server kecil khusus `/health/*` dan `/metrics`. |

---

## 5. Data Flow Overview

### 5.1 High-Concurrency Read Flow (Waiting Room Polling)
1. Klien terhubung via Socket.IO (terautentikasi cookie `tr_session`) ke room `event:<eventId>` dan `user:<userId>`.
2. Jika Socket.IO terputus, klien melakukan *fallback polling* ke `GET /api/v1/events/:eventId/queue/status` setiap `5 detik` (dengan *jitter* `±1 detik`).
3. API membaca `current_admitted_seq` dan `total_waiting` dari Redis cache (TTL `3 detik`), lalu menghitung `position_ahead` terhadap `queue_number` milik pengguna. Jika cache miss, API melakukan query PostgreSQL dan mengisi ulang Redis.

### 5.2 Critical Write Flow (Reservation → Checkout → Payment → E-Ticket)
1. Klien mengirim `POST /api/v1/reservations` dengan `X-Admission-Token` dan `Idempotency-Key`.
2. API memulai transaksi PostgreSQL (`READ COMMITTED`), memvalidasi idempotency, memvalidasi admission token, mengunci baris `seats` atau `ticket_categories` dengan `SELECT ... FOR UPDATE` (terurut `id ASC` untuk mencegah *deadlock*), membuat `reservations` + `reservation_items`, dan commit.
3. Klien mengirim `POST /api/v1/orders/checkout` (`Idempotency-Key`) → transaksi PostgreSQL membuat `orders` (`PENDING_PAYMENT`) dan mengubah reservasi menjadi `CHECKOUT_IN_PROGRESS`.
4. Klien mengirim `POST /api/v1/payments/simulate` (`Idempotency-Key`) → transaksi PostgreSQL mencatat `payments` (`SUCCEEDED`), memperbarui `orders` (`PAID`), `reservations` (`CONFIRMED`), `seats` (`SOLD`), `queue_admissions` (`CONSUMED`), dan menyisipkan event `order.paid` ke `outbox_events`.
5. `apps/scheduler` membaca `outbox_events` (`PENDING`), memasukkan job `issue-tickets` dan `dispatch-notification` ke BullMQ, lalu menandai `outbox_events` menjadi `PUBLISHED`.
6. `apps/worker` mengeksekusi `issue-tickets` secara idempoten, membuat `tickets`, memperbarui `orders` menjadi `TICKETS_ISSUED`, menyisipkan event `ticket.issued` ke `outbox_events`, dan memancarkan event Socket.IO via `@socket.io/redis-emitter`.

---

## 6. Security Architecture

- **Transport:** Cloudflare Tunnel mengenkripsi trafik publik ke internet (TLS 1.3); Nginx menangani reverse proxy internal, header keamanan (`X-Content-Type-Options`, `X-Frame-Options`, `Referrer-Policy`, `CSP`), dan batas ukuran body (`1 MB`).
- **Authentication:** Session cookie `tr_session` (`HttpOnly`, `SameSite=Lax`, `Secure` di production) dengan 256-bit token acak yang disimpan sebagai hash SHA-256 di tabel `sessions` dan di-cache di Redis (TTL 5 menit).
- **CSRF Defense:** Semua request non-GET (`/api/v1/*`) wajib berasal dari `Origin` yang diizinkan dan membawa header `X-Requested-With: TicketRush` (atau mekanisme CSRF token pada form SvelteKit).
- **Admission Anti-Bypass:** `X-Admission-Token` wajib diverifikasi di sisi server untuk setiap reservasi pada event dengan waiting room aktif.
- **QR Ticket Integrity:** Payload QR (`ticket_id|ticket_code|event_id|signature`) ditandatangani menggunakan `HMAC-SHA256` dengan `TICKET_SIGNING_SECRET`.

---

## 7. Error Handling Strategy

Seluruh API menggunakan *centralized Fastify error handler* yang memetakan *domain error*, *Zod validation error*, *PostgreSQL constraint error* (`23505` unique violation, `55P03` lock not available, `40P01` deadlock), dan *unhandled error* ke format JSON standar (`06_API_SPEC.md`):

```json
{
  "success": false,
  "error": {
    "code": "SEAT_ALREADY_LOCKED",
    "message": "One or more selected seats are no longer available.",
    "details": {
      "unavailableSeatIds": ["uuid-1"]
    },
    "requestId": "req_01J..."
  }
}
```

- **5xx Errors:** Tidak pernah membocorkan *stack trace* atau detail skema SQL ke klien; seluruh detail dicatat di log terstruktur Pino beserta `requestId` dan `correlationId`.
- **Worker Errors:** Kesalahan sementara (jaringan SMTP, koneksi DB sesaat) memicu *retry* otomatis BullMQ dengan *exponential backoff*; kesalahan permanen (mis. `410 Gone` pada Web Push atau data tidak valid) ditangani secara deterministik tanpa *infinite retry*.

---

## 8. Scalability Strategy (Home Server & Beyond)

1. **Vertical & Efficient Resource Use (Tahap Home Server):**
   - Connection pooling PostgreSQL dibatasi ketat (`api`: max 20, `worker`: max 10, `scheduler`: max 5) agar total koneksi tetap aman di bawah `max_connections = 100`.
   - Virtual Waiting Room bertindak sebagai *load shedder*: meski 10.000 pengguna mengantre (hanya membaca cache Redis / Socket.IO), hanya sejumlah `max_active_admissions` (mis. 100–200 pengguna) yang melakukan transaksi berat ke PostgreSQL pada saat bersamaan.
2. **Horizontal Scaling Path (Jika Pindah ke Cloud):**
   - Menambah replika `apps/api` di belakang Nginx/Load Balancer (Socket.IO sudah menggunakan Redis Adapter).
   - Menambah replika `apps/worker` untuk meningkatkan *throughput* penerbitan tiket dan notifikasi.
   - `apps/scheduler` tetap 1 instance aktif (atau multi-instance dengan Redis leader lock).
   - Menambahkan PostgreSQL Read Replica untuk query katalog event dan admin reporting.
