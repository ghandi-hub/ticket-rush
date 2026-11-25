# TicketRush — Technical Documentation Index

> **Status:** Complete & Audited (v1.0.0)  
> **Total Documents:** 21 Document Groups (20 Core Specs + 9 ADRs) + Index (`README.md`) & Status (`PROJECT_STATUS.md`)  

Paket dokumentasi ini merupakan **sumber acuan tunggal (Single Source of Truth)** untuk merancang, mengimplementasikan, menguji, dan men-deploy aplikasi simulasi ticketing berkonkurensi tinggi **TicketRush**. Seluruh dokumen dirancang agar dapat langsung dieksekusi oleh **AI Coding Agent** tanpa memerlukan pengambilan keputusan arsitektur mandiri.

---

## 1. Daftar Seluruh Dokumen & Urutan Membaca

| No | File | Deskripsi Singkat | Dependensi Utama |
| :---: | :--- | :--- | :--- |
| **00** | `00_PROJECT_OVERVIEW.md` | Visi proyek, problem statement, tujuan, scope/out-of-scope, persona, role, glossary, dan asumsi awal. | — |
| **01** | `01_PRD.md` | Kebutuhan produk, matriks hak akses, deskripsi 9 fitur utama, user stories, user journeys, MVP vs future scope. | `00` |
| **02** | `02_SRS.md` | 30 Functional Requirements (`FR-001..030`), 20 Non-Functional Requirements (`NFR-001..020`), dan Requirement Traceability Matrix (RTM). | `01` |
| **03** | `03_TDD.md` | Arsitektur Modular Monolith (4 proses), diagram Mermaid, struktur monorepo, module boundaries, data flow, error handling. | `02`, `04` |
| **04** | `adr/ADR-001..009` | 9 Architecture Decision Records (Modular Monolith, PostgreSQL SoT, Redis/BullMQ, Seat Locking, Waiting Room, Outbox, Idempotency, Notifications, Auth). | `02` |
| **05** | `05_DATABASE.md` | ERD Mermaid, 14 PostgreSQL enum, 18 definisi tabel lengkap (kolom, FK, unique/check constraints, indexes), urutan migrasi, seed data, transaction boundaries. | `03`, `ADR-002..007` |
| **06** | `06_API_SPEC.md` | Konvensi REST API `/api/v1`, header, envelope, error codes, rate limit, kontrak lengkap seluruh endpoint (Public, User, Admin), dan kontrak Socket.IO. | `05`, `14` |
| **07** | `07_BUSINESS_RULES.md` | 30 aturan bisnis eksplisit (`BR-001..030`) mencakup auth, event, antrean, reservasi, checkout, pembayaran, e-ticket, refund, idempotency, dan audit. | `02`, `05` |
| **08** | `08_STATE_MACHINES.md` | 10 State Machine Mermaid (Event, Queue Entry, Admission, Seat, Reservation, Order, Payment, Ticket, Notification, Background Job) + aturan transisi. | `05`, `07` |
| **09** | `09_WORKFLOWS.md` | 19 alur end-to-end dengan sequence diagram Mermaid, termasuk skenario kegagalan (expiration, payment fail, duplicate, worker/Redis/DB failure). | `06`, `07`, `08` |
| **10** | `10_CONCURRENCY.md` | Desain konkurensi implementatif: threat matrix, Canonical Lock Order, `FOR UPDATE`, pseudocode reservasi, payment vs expiration race, idempotency, & ticket issuance. | `05`, `08`, `ADR-004..007` |
| **11** | `11_ASYNC_JOBS.md` | Konfigurasi Redis BullMQ, 6 queues, Outbox Relay 500ms, 7 repeatable jobs, skema Zod job payload, retry/backoff, DLQ, dan graceful shutdown. | `05`, `10`, `ADR-003`, `ADR-006` |
| **12** | `12_NOTIFICATIONS.md` | Arsitektur 4 kanal (In-App, Socket.IO, Web Push VAPID/SW, Email Nodemailer), matriks trigger, template, payload, fallback, dan batasan nyata browser/OS. | `06`, `11`, `ADR-008` |
| **13** | `13_UI_UX_SPEC.md` | Spesifikasi 16 halaman SvelteKit 2 + Svelte 5 (layout, komponen, data, interaksi, loading/empty/error states, responsif, otorisasi). | `01`, `06`, `12` |
| **14** | `14_SECURITY.md` | Strategi autentikasi Opaque Session Cookie, Argon2id, RBAC/IDOR, CSRF, XSS, SQLi, proteksi antrean & admission token, headers, secrets, audit log. | `05`, `06`, `ADR-009` |
| **15** | `15_TEST_PLAN.md` | Strategi Unit, Integration, Worker, Concurrency, E2E Playwright, dan skenario Given-When-Then untuk seluruh race conditions & failure recovery. | `02`, `07`, `10`, `11` |
| **16** | `16_LOAD_TESTING.md` | Spesifikasi k6 untuk `100`, `1.000`, dan `10.000` VUs, perbedaan metrik VU/connection/RPS/TPS, threshold target, dan skrip verifikasi integritas pasca-uji. | `02`, `15`, `17` |
| **17** | `17_OBSERVABILITY.md` | Logging Pino + `correlationId`, `/health/live`, `/health/ready`, katalog metrik Prometheus, 2 dashboard Grafana, dan alert rules. | `03`, `11` |
| **18** | `18_DEPLOYMENT.md` | Deployment Ubuntu Home Server (`4 vCPU`, `8 GB RAM`): Docker Compose resource limits, Nginx, Cloudflare Tunnel tanpa Public IP, backup, update, rollback. | `03`, `14`, `17` |
| **19** | `19_IMPLEMENTATION_PLAN.md` | 16 milestone berurutan + dependency graph, task ID, daftar file, acceptance criteria, dan test wajib per task. | Semua (`00`–`18`) |
| **20** | `20_CODING_AGENT_GUIDE.md` | Instruksi wajib bagi AI Coding Agent, protokol eksekusi, aturan eskalasi, dan checklist anti-regresi. | Semua (`00`–`19`) |
| — | `PROJECT_STATUS.md` | Status kelengkapan dokumentasi, asumsi aktif, open decisions, risiko, dan catatan hasil consistency audit. | Semua |

### Daftar ADR (`docs/adr/`)
- `adr/ADR-001-modular-monolith.md`
- `adr/ADR-002-postgresql-source-of-truth.md`
- `adr/ADR-003-redis-and-bullmq.md`
- `adr/ADR-004-seat-locking-strategy.md`
- `adr/ADR-005-queue-admission-strategy.md`
- `adr/ADR-006-transactional-outbox.md`
- `adr/ADR-007-idempotency-strategy.md`
- `adr/ADR-008-notification-architecture.md`
- `adr/ADR-009-authentication-strategy.md`

---

## 2. Panduan Baca AI Coding Agent per Milestone

Sebelum memulai setiap milestone di `19_IMPLEMENTATION_PLAN.md`, Coding Agent **wajib** membaca `20_CODING_AGENT_GUIDE.md` ditambah dokumen spesifik berikut:

| Milestone (`19_IMPLEMENTATION_PLAN.md`) | Dokumen Wajib Dibaca |
| :--- | :--- |
| **M1: Foundation & Monorepo** | `03_TDD.md`, `adr/ADR-001-modular-monolith.md` |
| **M2: Database & Shared Contracts** | `05_DATABASE.md`, `adr/ADR-002-postgresql-source-of-truth.md`, `08_STATE_MACHINES.md` |
| **M3: Auth & Authorization** | `05_DATABASE.md`, `06_API_SPEC.md`, `14_SECURITY.md`, `adr/ADR-009-authentication-strategy.md` |
| **M4: Event & Inventory Mgmt** | `05_DATABASE.md`, `06_API_SPEC.md`, `07_BUSINESS_RULES.md`, `08_STATE_MACHINES.md` |
| **M5: Virtual Waiting Room** | `05_DATABASE.md`, `06_API_SPEC.md`, `08_STATE_MACHINES.md`, `09_WORKFLOWS.md`, `adr/ADR-005-queue-admission-strategy.md` |
| **M6: Admission System** | `05_DATABASE.md`, `07_BUSINESS_RULES.md`, `10_CONCURRENCY.md`, `11_ASYNC_JOBS.md`, `adr/ADR-005-queue-admission-strategy.md` |
| **M7: Seat Locking & Reservation** | `05_DATABASE.md`, `06_API_SPEC.md`, `07_BUSINESS_RULES.md`, `10_CONCURRENCY.md`, `adr/ADR-004-seat-locking-strategy.md`, `adr/ADR-007-idempotency-strategy.md` |
| **M8: Checkout & Payment Simulation** | `06_API_SPEC.md`, `07_BUSINESS_RULES.md`, `08_STATE_MACHINES.md`, `09_WORKFLOWS.md`, `10_CONCURRENCY.md`, `adr/ADR-006-transactional-outbox.md` |
| **M9: E-Ticket Issuance** | `05_DATABASE.md`, `06_API_SPEC.md`, `07_BUSINESS_RULES.md`, `10_CONCURRENCY.md`, `14_SECURITY.md` |
| **M10: Background Workers & Scheduler** | `03_TDD.md`, `08_STATE_MACHINES.md`, `10_CONCURRENCY.md`, `11_ASYNC_JOBS.md`, `adr/ADR-003-redis-and-bullmq.md`, `adr/ADR-006-transactional-outbox.md` |
| **M11: Notification System** | `05_DATABASE.md`, `06_API_SPEC.md`, `11_ASYNC_JOBS.md`, `12_NOTIFICATIONS.md`, `adr/ADR-008-notification-architecture.md` |
| **M12: Frontend Integration** | `06_API_SPEC.md`, `09_WORKFLOWS.md`, `12_NOTIFICATIONS.md`, `13_UI_UX_SPEC.md`, `14_SECURITY.md` |
| **M13: Admin Dashboard** | `06_API_SPEC.md`, `07_BUSINESS_RULES.md`, `08_STATE_MACHINES.md`, `13_UI_UX_SPEC.md` |
| **M14: Monitoring & Observability** | `03_TDD.md`, `11_ASYNC_JOBS.md`, `17_OBSERVABILITY.md` |
| **M15: Testing & Concurrency Validation** | `02_SRS.md`, `10_CONCURRENCY.md`, `15_TEST_PLAN.md`, `16_LOAD_TESTING.md` |
| **M16: Deployment & Documentation** | `03_TDD.md`, `14_SECURITY.md`, `17_OBSERVABILITY.md`, `18_DEPLOYMENT.md` |
