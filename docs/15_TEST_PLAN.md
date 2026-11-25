# 15 — Test Plan: TicketRush

> **Document ID:** DOC-15  
> **Version:** 1.0.0  
> **Status:** Approved for Implementation  
> **Tools:** Vitest (Unit, Integration, API, DB, Worker, Concurrency), Playwright (E2E), k6 (Load Testing — lihat `16_LOAD_TESTING.md`)  
> **Related Docs:** `02_SRS.md`, `07_BUSINESS_RULES.md`, `10_CONCURRENCY.md`, `16_LOAD_TESTING.md`  

---

## 1. Testing Layers & Execution Commands

| Layer | Tool | Lokasi | Target | Perintah |
| :--- | :--- | :--- | :--- | :--- |
| **Unit Tests** | Vitest | `packages/*/src/**/*.test.ts`, `apps/*/src/**/*.test.ts` | Pure logic: state transitions, price calc, QR HMAC, Zod schemas, canonical hash | `pnpm test:unit` |
| **Integration & API Tests** | Vitest + Fastify `inject()` | `apps/api/tests/integration/*.test.ts` | Seluruh endpoint REST API terhadap PostgreSQL & Redis test instance | `pnpm test:integration` |
| **Database & Worker Tests** | Vitest | `apps/worker/tests/*.test.ts` | Constraint DB, outbox relay, BullMQ job handlers, retry, DLQ | `pnpm test:worker` |
| **Concurrency & Race Tests** | Vitest (`Promise.all`) | `tests/concurrency/*.test.ts` | Overselling, double booking, idempotency races, expiration vs payment race | `pnpm test:concurrency` |
| **E2E Tests** | Playwright | `tests/e2e/*.spec.ts` | Alur browser penuh (login → waiting room → seat select → checkout → payment → e-ticket → admin) | `pnpm test:e2e` |
| **Load Tests** | k6 | `tests/load/*.js` | 100 / 1.000 / 10.000 VU (lihat `16_LOAD_TESTING.md`) | `k6 run ...` |

---

## 2. Critical Acceptance Test Scenarios (Given-When-Then)

### 2.1 Concurrency & Inventory Integrity Tests (`tests/concurrency/`)

#### TC-CON-01: Banyak Pengguna Membeli Tiket Terakhir Secara Bersamaan (Overselling Prevention)
- **Given:** Event `ON_SALE` memiliki kategori `GENERAL_ADMISSION` dengan `available_quantity = 1` dan `50` pengguna terautentikasi yang masing-masing memiliki `Admission Token` aktif.
- **When:** Ke-50 pengguna mengirim `POST /api/v1/reservations` meminta `quantity = 1` secara paralel (`Promise.all`).
- **Then:**
  - Tepat `1` request mengembalikan `201 Created`.
  - Tepat `49` request mengembalikan `409 Conflict` (`INSUFFICIENT_INVENTORY`).
  - Di PostgreSQL, `ticket_categories.available_quantity === 0` dan `COUNT(reservations WHERE status = 'ACTIVE') === 1`.

#### TC-CON-02: Dua Pengguna Memilih Kursi yang Sama Secara Bersamaan (Double Booking Prevention)
- **Given:** Kategori `SEATED` memiliki kursi `VIP-A-A1` berstatus `AVAILABLE`, dan 2 pengguna (`User A`, `User B`) memiliki `Admission Token` aktif.
- **When:** `User A` dan `User B` mengirim `POST /api/v1/reservations` untuk `seatIds: [VIP-A-A1]` secara paralel.
- **Then:**
  - Tepat `1` pengguna mendapat `201 Created` dan `1` pengguna mendapat `409 Conflict` (`SEAT_ALREADY_LOCKED`).
  - Di PostgreSQL, `seats.status === 'LOCKED'` dan `locked_by_reservation_id` menunjuk ke reservasi pemenang.

#### TC-CON-03: Deadlock Prevention pada Urutan Kursi Terbalik
- **Given:** Kursi `Seat-1` dan `Seat-2` keduanya `AVAILABLE`.
- **When:** `User A` meminta `[Seat-1, Seat-2]` dan `User B` meminta `[Seat-2, Seat-1]` secara paralel (diulang 20 iterasi pada pasangan kursi baru).
- **Then:**
  - `0` PostgreSQL deadlock (`40P01`) terjadi.
  - Pada setiap iterasi, tepat `1` user berhasil mengunci kedua kursi dan `1` user menerima `409 SEAT_ALREADY_LOCKED` (tanpa penguncian parsial).

#### TC-CON-04: Reservation Expired Tepat Ketika Checkout / Pembayaran Berlangsung
- **Given:** `User A` memiliki reservasi `CHECKOUT_IN_PROGRESS` + `Order` (`PENDING_PAYMENT`) dengan `expires_at` diset `NOW() - 1 second`.
- **When:** `POST /api/v1/payments/simulate` (`SUCCEEDED`) dan job `expire-reservation` dijalankan secara bersamaan.
- **Then:**
  - `POST /api/v1/payments/simulate` wajib mengembalikan `422 RESERVATION_EXPIRED`.
  - `reservations.status === 'EXPIRED'`, `orders.status === 'CANCELLED'`, `seats.status === 'AVAILABLE'`, dan `COUNT(payments WHERE status = 'SUCCEEDED') === 0`.

---

### 2.2 Idempotency Tests

#### TC-IDM-01: Duplicate Checkout (Sequential & Concurrent)
- **Given:** `User A` memiliki reservasi `ACTIVE`.
- **When:** `User A` mengirim `5` request paralel `POST /api/v1/orders/checkout` dengan `Idempotency-Key` identik dan payload identik.
- **Then:**
  - Tepat `1` baris `orders` tercipta di PostgreSQL.
  - Tidak ada error `500`; request pertama mengembalikan `201`, request paralel menerima `409 IDEMPOTENCY_CONFLICT`, dan request ulang setelah selesai mengembalikan `201` dengan `order.id` yang sama persis.

#### TC-IDM-02: Duplicate Payment Confirmation
- **Given:** `User A` memiliki order `PENDING_PAYMENT`.
- **When:** `User A` mengirim `POST /api/v1/payments/simulate` (`SUCCEEDED`) dua kali dengan `Idempotency-Key` sama.
- **Then:**
  - Kedua respons mengembalikan `200 OK` dengan `payment.id` dan `paymentReference` yang sama.
  - Di PostgreSQL hanya terdapat `1` baris `payments` dan `1` baris `outbox_events` (`order.paid`).

#### TC-IDM-03: Idempotency Key Reuse dengan Payload Berbeda
- **Given:** `Idempotency-Key: K1` telah digunakan untuk `POST /reservations` pada `Seat-1`.
- **When:** Klien mengirim `POST /reservations` dengan `Idempotency-Key: K1` tetapi `Seat-2`.
- **Then:** Server mengembalikan `422 Unprocessable Entity` (`IDEMPOTENCY_PAYLOAD_MISMATCH`).

---

### 2.3 Worker, Notification & Failure Tests

#### TC-WRK-01: Worker Menjalankan Job `issue-tickets` Lebih dari Sekali
- **Given:** Order `PAID` dengan `total_quantity = 3`.
- **When:** Handler `issue-tickets` dieksekusi 3 kali berturut-turut untuk `orderId` yang sama.
- **Then:**
  - Di PostgreSQL hanya ada tepat `3` baris `tickets` (`item_sequence = 1, 2, 3`), bukan 9.
  - `orders.status === 'TICKETS_ISSUED'` dan tidak ada error duplikasi.

#### TC-NTF-01: Web Push 410 Gone Cleanup & Email Fallback
- **Given:** User memiliki 1 `push_subscriptions` aktif (mock endpoint mengembalikan HTTP `410`) dan `email_enabled = true`.
- **When:** Event `QUEUE_ADMITTED` diproses.
- **Then:**
  - Notifikasi In-App tersimpan (`notifications`).
  - `push_subscriptions.is_active` otomatis diubah ke `false` tanpa retry berulang.
  - Email diterima di Mailpit (`GET http://mailpit:8025/api/v1/messages`).

#### TC-FAIL-01: Redis Restart Recovery
- **Given:** Stack berjalan penuh; user menyelesaikan simulasi pembayaran tepat saat container `redis` dihentikan sementara (`docker stop redis`).
- **When:** `POST /payments/simulate` dipanggil saat Redis down, lalu `redis` dinyalakan kembali (`docker start redis`).
- **Then:**
  - Transaksi pembayaran tetap sukses tersimpan di PostgreSQL (`orders.status = 'PAID'`, `outbox_events.status = 'PENDING'`).
  - Dalam `<= 15 detik` setelah Redis hidup kembali, `apps/scheduler` mempublikasikan outbox dan `apps/worker` menerbitkan e-ticket hingga `orders.status === 'TICKETS_ISSUED'`.

#### TC-FAIL-02: Worker Crash Mid-Job & API Restart
- **Given:** Job `issue-tickets` sedang diproses, lalu container `worker` dimatikan paksa (`SIGKILL`) sebelum commit; atau container `api` di-restart saat user sedang menunggu di Waiting Room.
- **When:** Container hidup kembali.
- **Then:**
  - Stalled job BullMQ dieksekusi ulang hingga e-ticket terbit sempurna tanpa duplikasi.
  - User yang sedang di Waiting Room tetap mempertahankan `queue_number` dan menerima pembaruan status setelah reconnect.

---

### 2.4 Queue, Auth & E2E Tests

- **TC-AUTH-01..04:** Registrasi, duplicate email (`409`), login/logout + pencabutan cookie (`401`), akses `/admin/*` oleh `USER` (`403`).
- **TC-QUE-01..06:** FIFO ordering (`queue_number` 1..10 di-admit berurutan), persistensi setelah reload/disconnect, penolakan bypass tanpa `X-Admission-Token` (`403`), penolakan token milik user lain (`403`), penolakan reuse token `CONSUMED` (`403`), dan `DELETE /queue/leave`.
- **TC-E2E-01 (Playwright):** Admin membuat event → buka penjualan → User daftar & masuk antrean → di-admit → pilih kursi → checkout → simulasi bayar sukses → lihat halaman E-Ticket dengan QR Code → Admin check-in tiket berhasil.
