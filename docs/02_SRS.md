# 02 — Software Requirements Specification (SRS): TicketRush

> **Document ID:** DOC-02  
> **Version:** 1.0.0  
> **Status:** Approved for Implementation  
> **Related Docs:** `01_PRD.md`, `05_DATABASE.md`, `06_API_SPEC.md`, `07_BUSINESS_RULES.md`, `15_TEST_PLAN.md`  

---

## 1. Conventions & Measurement Rules

- Setiap kebutuhan memiliki ID unik: **`FR-XXX`** (Functional Requirement) dan **`NFR-XXX`** (Non-Functional Requirement).
- Seluruh target kuantitatif performa pada home server yang belum diuji aktual ditandai secara eksplisit dengan **`[ASUMSI TARGET — WAJIB DIVERIFIKASI VIA k6]`**.
- Setiap requirement dilengkapi *Acceptance Criteria* yang dapat diuji secara otomatis atau terukur.

---

## 2. Functional Requirements

### 2.1 Authentication & Authorization

| ID | Requirement | Acceptance Criteria |
| :--- | :--- | :--- |
| **FR-001** | Sistem harus menyediakan registrasi akun menggunakan `full_name`, `email` unik (case-insensitive), dan `password` (minimal 10 karakter, huruf besar, huruf kecil, angka). | `POST /api/v1/auth/register` mengembalikan `201 Created` untuk data valid, `409 Conflict` untuk email duplikat, dan menyimpan hash `Argon2id` (tidak pernah *plaintext*). |
| **FR-002** | Sistem harus menyediakan login berbasis email dan password yang menerbitkan sesi tersimpan di PostgreSQL dan cookie `tr_session`. | `POST /api/v1/auth/login` mengembalikan `200 OK` dengan header `Set-Cookie: tr_session=...; HttpOnly; SameSite=Lax; Path=/` dan `401 Unauthorized` untuk kredensial salah. |
| **FR-003** | Sistem harus menyediakan logout yang mencabut sesi aktif di PostgreSQL dan Redis serta menghapus cookie. | `POST /api/v1/auth/logout` menghapus hash sesi dari DB & cache Redis; request berikutnya dengan cookie lama mengembalikan `401 Unauthorized`. |
| **FR-004** | Sistem harus menegakkan kontrol akses berbasis peran (`USER`, `ADMIN`) pada setiap endpoint terproteksi. | Pengguna `USER` yang mengakses `/api/v1/admin/*` wajib menerima `403 Forbidden`. |

### 2.2 Event & Inventory Management

| ID | Requirement | Acceptance Criteria |
| :--- | :--- | :--- |
| **FR-005** | Admin harus dapat membuat, memperbarui, dan mengubah status Event (`DRAFT`, `PUBLISHED`, `QUEUE_OPEN`, `ON_SALE`, `SOLD_OUT`, `CLOSED`, `CANCELLED`). | Transisi status yang valid sesuai `08_STATE_MACHINES.md` berhasil (`200 OK`); transisi ilegal ditolak dengan `422 Unprocessable Entity` (`INVALID_STATE_TRANSITION`). |
| **FR-006** | Admin harus dapat menambahkan `ticket_categories` bertipe `SEATED` atau `GENERAL_ADMISSION` lengkap dengan `price_amount`, `total_quantity`, dan `max_per_user`. | Kategori tersimpan di PostgreSQL dengan `available_quantity = total_quantity`; `total_quantity` harus `> 0`. |
| **FR-007** | Admin harus dapat membuat kursi secara massal (*bulk generate*) untuk kategori bertipe `SEATED` dan mengubah status kursi antara `AVAILABLE` dan `BLOCKED`. | `POST /api/v1/admin/events/:eventId/seats/bulk` membuat baris di tabel `seats` dengan kombinasi `(event_id, section, row_label, seat_number)` unik; gagal jika kategori bertipe `GENERAL_ADMISSION`. |
| **FR-008** | Publik dan pengguna terautentikasi harus dapat melihat daftar event, detail event, daftar kategori dengan ketersediaan aktual, dan peta status kursi. | `GET /api/v1/events` mendukung paginasi, filter `status`, dan pencarian `q`; `GET /api/v1/events/:eventId/seats` mengembalikan status kursi terkini. |

### 2.3 Virtual Waiting Room & Admission

| ID | Requirement | Acceptance Criteria |
| :--- | :--- | :--- |
| **FR-009** | Pengguna terautentikasi harus dapat bergabung ke Virtual Waiting Room pada event berstatus `QUEUE_OPEN` atau `ON_SALE` (jika `waiting_room_enabled = true`) dan menerima `queue_number` FIFO unik per event. | `POST /api/v1/events/:eventId/queue/join` bersifat idempoten per `(event_id, user_id)`: pemanggilan ulang oleh pengguna yang sudah berstatus `WAITING` atau `ADMITTED` mengembalikan entri yang sama tanpa mengubah `queue_number`. |
| **FR-010** | Sistem harus menyimpan state antrean secara persisten di PostgreSQL dan menyinkronkan posisi ke Redis agar pengguna dapat meninggalkan halaman dan kembali tanpa kehilangan posisi. | Setelah pengguna menutup browser/disconnect dan memanggil `GET /api/v1/events/:eventId/queue/status`, `queue_number` dan status tetap utuh. |
| **FR-011** | Sistem harus menyediakan endpoint *heartbeat* dan Socket.IO room per event agar pengguna aktif memperoleh pembaruan posisi real-time. | `POST /api/v1/events/:eventId/queue/heartbeat` memperbarui `last_heartbeat_at`; pengguna yang terhubung ke Socket.IO menerima event `queue:position_updated`. |
| **FR-012** | Scheduler & Worker `queue-admission` harus mempromosikan pengguna dari `WAITING` ke `ADMITTED` secara ketat mengikuti urutan `queue_number ASC` berdasarkan `admission_rate_per_minute` dan `max_active_admissions`. | Pengguna dengan `queue_number` lebih kecil selalu di-admit lebih dahulu daripada `queue_number` lebih besar; jumlah `queue_admissions` berstatus `ACTIVE` tidak pernah melampaui `max_active_admissions`. |
| **FR-013** | Saat di-admit, sistem harus menerbitkan `Admission Token` unik yang terikat pada `(user_id, event_id)` dan memiliki masa berlaku `admission_window_seconds`. | Token disimpan sebagai hash SHA-256 di `queue_admissions`; token tidak bisa dipakai oleh `user_id` lain, tidak bisa dipakai untuk `event_id` lain, tidak bisa dipakai setelah `expires_at`, dan tidak bisa dipakai ulang setelah berstatus `CONSUMED`. |
| **FR-014** | Pengguna harus dapat keluar dari antrean secara sukarela. | `DELETE /api/v1/events/:eventId/queue/leave` mengubah status `WAITING` menjadi `LEFT` (atau `ADMITTED` menjadi `LEFT` + `admission` menjadi `REVOKED`). |

### 2.4 Seat Locking & Reservation

| ID | Requirement | Acceptance Criteria |
| :--- | :--- | :--- |
| **FR-015** | Pembuatan reservasi pada event dengan `waiting_room_enabled = true` wajib menyertakan `X-Admission-Token` yang valid dan berstatus `ACTIVE`. | Request tanpa token atau dengan token `EXPIRED`/`CONSUMED`/`REVOKED`/milik user lain ditolak dengan `403 Forbidden` (`ADMISSION_REQUIRED` / `ADMISSION_INVALID`). |
| **FR-016** | Sistem harus mengunci kursi (`SEATED`) atau mengurangi `available_quantity` (`GENERAL_ADMISSION`) secara atomik dalam satu transaksi PostgreSQL dengan *row-level locking* (`SELECT ... FOR UPDATE`). | Jika 50 request paralel memperebutkan kursi yang sama atau tiket terakhir, tepat 1 request berhasil (`201 Created`) dan 49 request menerima `409 Conflict`. |
| **FR-017** | Setiap reservasi harus memiliki masa berlaku `expires_at = NOW() + reservation_ttl_seconds` (default `600` detik) dan dibatasi maksimum `max_tickets_per_user` per event. | Pembuatan reservasi melebihi kuota per pengguna ditolak dengan `422 Unprocessable Entity` (`USER_TICKET_LIMIT_EXCEEDED`). |
| **FR-018** | Pengguna harus dapat membatalkan reservasi miliknya selama belum terkonfirmasi menjadi `PAID`. | `DELETE /api/v1/reservations/:reservationId` mengubah status reservasi menjadi `CANCELLED` dan mengembalikan seluruh kursi/kuota secara atomik. |
| **FR-019** | Worker kedaluwarsa harus otomatis melepaskan reservasi yang melewati `expires_at` dan belum dibayar. | Reservasi berubah menjadi `EXPIRED`, kursi terkait kembali menjadi `AVAILABLE` (atau `available_quantity` bertambah), dan order `PENDING_PAYMENT` (jika ada) menjadi `CANCELLED`. |

### 2.5 Checkout, Payment Simulation & Ticket Issuance

| ID | Requirement | Acceptance Criteria |
| :--- | :--- | :--- |
| **FR-020** | Pengguna harus dapat melakukan checkout dari reservasi berstatus `ACTIVE` yang belum kedaluwarsa untuk membuat `Order` berstatus `PENDING_PAYMENT`. | `POST /api/v1/orders/checkout` wajib menyertakan `Idempotency-Key`; mengubah `reservation.status` ke `CHECKOUT_IN_PROGRESS` dan membuat `orders` dengan `total_amount` dihitung di server (mengabaikan harga dari klien). |
| **FR-021** | Sistem harus menyediakan simulasi pembayaran (`POST /api/v1/payments/simulate`) dengan mode `SUCCEEDED`, `FAILED`, atau `DELAYED_SUCCESS`. | Mode `SUCCEEDED` mengubah `payment` → `SUCCEEDED`, `order` → `PAID`, `reservation` → `CONFIRMED`, `admission` → `CONSUMED`, `seats` → `SOLD`, dan menyisipkan event `order.paid` ke `outbox_events` dalam satu transaksi atomik. |
| **FR-022** | Worker `ticket-issuance` harus menerbitkan `tickets` secara asinkron dan idempoten untuk setiap item pada `Order` berstatus `PAID`. | Jumlah baris di `tickets` untuk sebuah `order_id` selalu tepat sama dengan jumlah tiket pada `reservation_items`; eksekusi ulang job tidak menciptakan tiket duplikat; status order diperbarui menjadi `TICKETS_ISSUED`. |
| **FR-023** | Pengguna harus dapat melihat daftar e-ticket miliknya, detail e-ticket beserta QR code, dan mengunduh versi cetak. | `GET /api/v1/tickets/:ticketId` hanya dapat diakses pemilik tiket (atau `ADMIN`), mengembalikan `ticket_code` dan `qr_payload` terverifikasi HMAC. |
| **FR-024** | Admin harus dapat mensimulasikan refund pada order berstatus `PAID` atau `TICKETS_ISSUED`. | `POST /api/v1/payments/:paymentId/refund-simulate` mengubah `payment` → `REFUNDED`, `order` → `REFUNDED`, seluruh `tickets` → `VOIDED`, dan mengembalikan kursi/kuota ke `AVAILABLE` secara atomik. |

### 2.6 Idempotency & Async Processing

| ID | Requirement | Acceptance Criteria |
| :--- | :--- | :--- |
| **FR-025** | Semua endpoint mutasi kritis (`queue/join`, `reservations`, `orders/checkout`, `payments/simulate`) wajib menerapkan idempotency berbasis header `Idempotency-Key` + `request_hash` SHA-256 di tabel `idempotency_keys`. | Key sama + payload sama mengembalikan respons tersimpan; key sama + payload berbeda mengembalikan `422 Unprocessable Entity` (`IDEMPOTENCY_PAYLOAD_MISMATCH`); request paralel dengan key sama yang sedang diproses mengembalikan `409 Conflict` (`IDEMPOTENCY_CONFLICT`). |
| **FR-026** | Seluruh pengiriman event dari transaksi bisnis ke BullMQ wajib melalui Transactional Outbox (`outbox_events`). | Tidak ada panggilan `queue.add()` langsung di dalam handler HTTP untuk event bisnis kritis (`order.paid`, `queue.admitted`, `ticket.issued`); *outbox publisher* mempublikasikan baris `PENDING` dengan *at-least-once delivery*. |

### 2.7 Notifications

| ID | Requirement | Acceptance Criteria |
| :--- | :--- | :--- |
| **FR-027** | Sistem harus menyimpan notifikasi ke tabel `notifications` (In-App) dan menyalurkannya ke Socket.IO (jika online), Web Push (jika berlangganan dan diizinkan), serta Email via Nodemailer (jika diaktifkan di preferensi). | Pengguna dapat melihat notifikasi belum dibaca, menandai dibaca (`PATCH /read`), mendaftarkan/menghapus `push_subscriptions`, dan mengubah `notification_preferences`. |
| **FR-028** | Kegagalan pengiriman Web Push (mis. `410 Gone`) harus otomatis menonaktifkan subscription terkait dan tidak menggagalkan penyimpanan In-App maupun pengiriman Email. | Subscription yang mengembalikan HTTP `404`/`410` dari push service otomatis ditandai `is_active = false`; kanal lain tetap diproses independen. |

### 2.8 Admin, Audit & Monitoring

| ID | Requirement | Acceptance Criteria |
| :--- | :--- | :--- |
| **FR-029** | Seluruh aksi administratif (ubah status event, ubah admission rate, blokir kursi, refund, check-in) wajib dicatat di tabel `audit_logs`. | Setiap operasi admin menciptakan 1 baris `audit_logs` berisi `actor_user_id`, `action`, `entity_type`, `entity_id`, `before_state`, `after_state`, dan `request_id`. |
| **FR-030** | Sistem harus mengekspos endpoint `/metrics` (format Prometheus), `/health/live`, dan `/health/ready` pada API, Worker, dan Scheduler. | Prometheus dapat melakukan scrape metrik setiap 15 detik; `/health/ready` mengembalikan `503` jika PostgreSQL atau Redis tidak dapat dijangkau. |

---

## 3. Non-Functional Requirements

### 3.1 Performance Requirements

| ID | Requirement | Target / Ukuran | Status Target |
| :--- | :--- | :--- | :--- |
| **NFR-001** | Latensi baca katalog & detail event (`GET /api/v1/events*`) | `p95 <= 150 ms`, `p99 <= 300 ms` pada beban 100 VU | `[ASUMSI TARGET — WAJIB DIVERIFIKASI VIA k6]` |
| **NFR-002** | Latensi polling/status Waiting Room (`GET /queue/status`) | `p95 <= 100 ms`, `p99 <= 250 ms` (dibantu cache Redis) pada beban 1.000 VU | `[ASUMSI TARGET — WAJIB DIVERIFIKASI VIA k6]` |
| **NFR-003** | Latensi transaksi pembuatan reservasi (`POST /reservations`) | `p95 <= 400 ms`, `p99 <= 800 ms` pada 100 concurrent active buyers | `[ASUMSI TARGET — WAJIB DIVERIFIKASI VIA k6]` |
| **NFR-004** | Waktu penerbitan E-Ticket asinkron setelah `order.paid` | `p95 <= 3 detik`, maksimum `10 detik` dalam kondisi antrean normal | `[ASUMSI TARGET — WAJIB DIVERIFIKASI VIA k6]` |
| **NFR-005** | Waktu pelepasan reservasi kedaluwarsa setelah `expires_at` | `<= 30 detik` sejak `expires_at` terlewati (interval sweep scheduler `15 detik`) | Spesifikasi Desain |

### 3.2 Reliability & Data Integrity Requirements

| ID | Requirement | Acceptance Criteria |
| :--- | :--- | :--- |
| **NFR-006** | Zero Overselling | Invarian DB: `available_quantity >= 0` (CHECK constraint) dan `COUNT(SOLD seats) + COUNT(LOCKED seats) <= total_seats`. |
| **NFR-007** | Zero Double Booking | Invarian DB: `UNIQUE (reservation_id, seat_id)` dan *partial unique index* pada kursi aktif yang terkunci/terjual, ditambah `SELECT ... FOR UPDATE`. |
| **NFR-008** | Outbox & Job Durability | PostgreSQL WAL aktif; Redis menggunakan AOF (`appendonly yes`, `appendfsync everysec`); job gagal di-retry maksimal 5 kali dengan *exponential backoff* sebelum masuk `dead-letter-queue`. |
| **NFR-009** | Graceful Shutdown | Proses `api`, `worker`, dan `scheduler` menangani `SIGTERM`/`SIGINT`, berhenti menerima request/job baru, dan menyelesaikan pekerjaan yang sedang berjalan hingga batas `25 detik` sebelum keluar. |

### 3.3 Security Requirements

| ID | Requirement | Acceptance Criteria |
| :--- | :--- | :--- |
| **NFR-010** | Password Hashing | Menggunakan `Argon2id` (`memoryCost: 65536 KiB`, `timeCost: 3`, `parallelism: 1`). |
| **NFR-011** | Session & CSRF Protection | Cookie sesi `HttpOnly`, `Secure` (di produksi/HTTPS), `SameSite=Lax`; seluruh mutasi API memeriksa header `Origin`/`Referer` dan header `X-Requested-With: TicketRush` (atau token CSRF). |
| **NFR-012** | Input Validation & SQL Injection Prevention | Seluruh request body, query, dan params divalidasi dengan `Zod`; seluruh query DB menggunakan Drizzle ORM *parameterized queries* (dilarang string interpolation SQL). |
| **NFR-013** | Rate Limiting | Rate limiting terdistribusi berbasis Redis diterapkan pada level Nginx dan Fastify (`@fastify/rate-limit`) untuk login, join queue, reservasi, dan checkout. |
| **NFR-014** | Admission Token Integrity | Admission token berukuran 256-bit acak kriptografis, disimpan hanya hash SHA-256 di DB, dan diverifikasi konstan terhadap `user_id` + `event_id` + `status = ACTIVE` + `expires_at > NOW()`. |

### 3.4 Availability & Scalability Requirements

| ID | Requirement | Acceptance Criteria |
| :--- | :--- | :--- |
| **NFR-015** | Home Server Resource Budget | Seluruh stack Docker Compose (web, api, worker, scheduler, postgres, redis, nginx, cloudflared, prometheus, grafana) harus dapat berjalan stabil dalam batas `4 vCPU` dan `<= 6.5 GB RAM` total alokasi container (`ASM-01`). |
| **NFR-016** | Horizontal Worker Scalability | Proses `api` dan `worker` bersifat *stateless* (state sesi/queue di PostgreSQL/Redis) sehingga jumlah replika container dapat ditingkatkan tanpa perubahan kode. |
| **NFR-017** | Recovery from Dependency Restart | Jika container Redis atau Worker di-restart, API dan Worker harus otomatis *reconnect* dalam `<= 15 detik` tanpa kehilangan data transaksi di PostgreSQL. |

### 3.5 Compatibility & Accessibility Requirements

| ID | Requirement | Acceptance Criteria |
| :--- | :--- | :--- |
| **NFR-018** | Browser Compatibility | Berfungsi penuh pada 2 versi mayor terbaru Chrome, Firefox, Edge, dan Safari desktop/mobile (Web Push mengikuti dukungan masing-masing browser; Safari memerlukan versi 16.4+ / PWA di iOS). |
| **NFR-019** | Responsive UI | Seluruh halaman antarmuka dapat digunakan tanpa *horizontal overflow* pada viewport `360px` (mobile), `768px` (tablet), dan `1280px+` (desktop). |
| **NFR-020** | Accessibility (WCAG 2.1 AA Dasar) | Rasio kontras teks `>= 4.5:1`, seluruh tombol/input/kursi dapat dinavigasi dengan keyboard (`Tab`/`Enter`/`Space`), atribut `aria-label` dan `aria-live="polite"` pada status antrean & countdown timer. |

---

## 4. Requirement Traceability Matrix (RTM)

Matriks ini menghubungkan setiap Requirement hingga ke Business Rule, Tabel Database, Endpoint API, Workflow, Implementation Task, dan Test Case.

| Req ID | Business Rule | Database Tables | API Endpoints | Workflow (`09`) | Milestone (`19`) | Test Cases (`15`) |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| **FR-001..004** | `BR-001..003` | `users`, `sessions` | `POST /auth/register`, `POST /auth/login`, `POST /auth/logout`, `GET /auth/me` | WF-01 | M3 | TC-AUTH-01..04 |
| **FR-005..008** | `BR-004..009` | `events`, `ticket_categories`, `seats` | `GET /events*`, `POST/PATCH /admin/events*`, `POST /admin/events/:id/seats/bulk` | WF-02 | M4, M13 | TC-EVT-01..04 |
| **FR-009..014** | `BR-010..013` | `queue_entries`, `queue_admissions` | `POST /events/:id/queue/join`, `GET /queue/status`, `POST /queue/heartbeat`, `DELETE /queue/leave`, `POST /admission/verify` | WF-03..06 | M5, M6 | TC-QUE-01..06 |
| **FR-015..019** | `BR-014..018` | `reservations`, `reservation_items`, `seats`, `ticket_categories` | `POST /reservations`, `GET /reservations/:id`, `DELETE /reservations/:id` | WF-07..09, WF-14 | M7, M10 | TC-RES-01..06, TC-CON-01..03 |
| **FR-020..024** | `BR-019..025` | `orders`, `payments`, `tickets`, `outbox_events` | `POST /orders/checkout`, `POST /payments/simulate`, `POST /payments/:id/refund-simulate`, `GET /tickets*` | WF-10..12, WF-15 | M8, M9 | TC-CHK-01..05, TC-TKT-01..03 |
| **FR-025..026** | `BR-026..027` | `idempotency_keys`, `outbox_events` | Header `Idempotency-Key` pada endpoint mutasi kritis | WF-16..18 | M2, M8, M10 | TC-IDM-01..04, TC-FAIL-01..03 |
| **FR-027..028** | `BR-028..029` | `notifications`, `push_subscriptions`, `notification_preferences` | `GET /notifications`, `PATCH /notifications/*/read`, `PUT /notifications/preferences`, `POST/DELETE /notifications/push/*` | WF-05, WF-13 | M11 | TC-NTF-01..04 |
| **FR-029..030** | `BR-030` | `audit_logs` | `GET /admin/audit-logs`, `GET /admin/monitoring/overview`, `GET /metrics`, `GET /health/*` | — | M13, M14 | TC-ADM-01..03, TC-OBS-01..02 |
| **NFR-001..009** | `BR-014..027` | Semua tabel transaksional | Semua endpoint | WF-14..19 | M15 | TC-CON-01..06, k6 Scenarios |
