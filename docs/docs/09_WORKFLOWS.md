# 09 — System Workflows: TicketRush

> **Document ID:** DOC-09  
> **Version:** 1.0.0  
> **Status:** Approved for Implementation  
> **Related Docs:** `06_API_SPEC.md`, `08_STATE_MACHINES.md`, `10_CONCURRENCY.md`, `11_ASYNC_JOBS.md`, `12_NOTIFICATIONS.md`  

---

Dokumen ini mendefinisikan 19 alur kerja end-to-end (termasuk skenario kegagalan dan pemulihan) yang wajib diikuti oleh implementasi backend, frontend, dan worker.

---

## WF-01: User Registration & Login
1. Klien mengirim `POST /api/v1/auth/register` (atau `/login`) dengan header `X-Requested-With: TicketRush`.
2. API memvalidasi input dengan Zod (`BR-001`, `BR-002`).
3. Pada registrasi: hash password dengan `Argon2id`, simpan ke `users`, buat `notification_preferences` default dalam 1 transaksi.
4. Pada login: verifikasi `Argon2id` hash, periksa `is_active = true` dan `deleted_at IS NULL`.
5. Hasilkan token sesi 256-bit, simpan `SHA256(token)` ke tabel `sessions`, cache ke Redis `sess:<hash>` (TTL 300s), set cookie `tr_session` (`HttpOnly; SameSite=Lax; Path=/`).
6. **Failure:** Email duplikat → `409 EMAIL_ALREADY_EXISTS`; password salah → `401 UNAUTHORIZED` (pesan generik agar tidak membocorkan eksistensi email).

## WF-02: User Membuka Event
1. Klien memanggil `GET /api/v1/events` lalu `GET /api/v1/events/:eventId`.
2. API membaca data event publik + `ticket_categories` (termasuk `available_quantity`).
3. UI menampilkan tombol berdasarkan `event.status`: `QUEUE_OPEN` → *"Join Waiting Room"*; `ON_SALE` + `waitingRoomEnabled` → *"Join Waiting Room"*; `ON_SALE` tanpa waiting room → *"Select Tickets"*; `SOLD_OUT` → *"Sold Out"*.

## WF-03 & WF-04: Masuk Waiting Room & Meninggalkan Halaman Antrean

```mermaid
sequenceDiagram
    actor User
    participant Web as SvelteKit Web
    participant API as Fastify API
    participant PG as PostgreSQL
    participant Redis as Redis

    User->>Web: Klik "Join Waiting Room"
    Web->>API: POST /events/:id/queue/join (Idempotency-Key)
    API->>PG: BEGIN TX
    API->>PG: Check existing active queue_entries (event_id, user_id)
    alt Belum ada
        API->>PG: UPDATE events SET last_queue_number = last_queue_number + 1 RETURNING last_queue_number
        API->>PG: INSERT queue_entries (WAITING, queue_number)
    end
    API->>PG: COMMIT
    API->>Redis: Read cached queue stats (admitted_seq, total_waiting)
    API-->>Web: 201 { queueNumber, positionAhead, estimatedWaitSeconds }
    Web->>API: Connect Socket.IO (room event:<id>)
    Note over User,Web: User mengaktifkan Web Push lalu MENUTUP TAB BROWSER
    Web--xAPI: Socket.IO disconnected
    Note over PG: queue_entries tetap WAITING di PostgreSQL (tidak hilang)
```

## WF-05 & WF-06: Admission Notification & Masuk Halaman Pembelian

```mermaid
sequenceDiagram
    participant Sched as Scheduler
    participant Worker as BullMQ Worker
    participant PG as PostgreSQL
    participant Redis as Redis
    participant User as User Browser / Email

    Sched->>Redis: Enqueue admit-batch (setiap 10 detik)
    Worker->>PG: BEGIN TX
    Worker->>PG: Hitung slot = min(batchSize, max_active_admissions - activeCount)
    Worker->>PG: SELECT queue_entries WHERE status='WAITING' ORDER BY queue_number ASC LIMIT slot FOR UPDATE SKIP LOCKED
    Worker->>PG: UPDATE queue_entries SET status='ADMITTED'
    Worker->>PG: INSERT queue_admissions (token_hash, token_encrypted, expires_at)
    Worker->>PG: INSERT outbox_events (event_type='queue.admitted')
    Worker->>PG: COMMIT
    Sched->>PG: Poll outbox_events -> Enqueue dispatch-notification
    Worker->>PG: INSERT notifications (In-App)
    Worker->>Redis: Emit Socket.IO queue:admitted (jika online)
    Worker->>User: Send Web Push & Email Fallback
    User->>User: Klik notifikasi -> buka /events/:id/select
    User->>API: GET /events/:id/queue/status -> peroleh admissionToken aktif
```

## WF-07, WF-08 & WF-09: Memilih Kursi, Seat Locking & Membuat Reservation

```mermaid
sequenceDiagram
    actor User
    participant Web as SvelteKit Web
    participant API as Fastify API
    participant PG as PostgreSQL
    participant Redis as Redis

    User->>Web: Pilih 2 kursi VIP -> klik "Lock Seats"
    Web->>API: POST /reservations (X-Admission-Token, Idempotency-Key)
    API->>PG: BEGIN TX (SET LOCAL lock_timeout='3000ms')
    API->>PG: Validasi idempotency_keys (IN_PROGRESS)
    API->>PG: Validasi queue_admissions (ACTIVE, user_id, event_id, expires_at > NOW)
    API->>PG: Validasi batas tiket user (BR-014)
    API->>PG: SELECT seats WHERE id = ANY($seatIds) ORDER BY id ASC FOR UPDATE
    alt Semua kursi AVAILABLE
        API->>PG: INSERT reservations (ACTIVE, expires_at = NOW + 600s)
        API->>PG: INSERT reservation_items
        API->>PG: UPDATE seats SET status='LOCKED', locked_by_reservation_id=...
        API->>PG: UPDATE ticket_categories SET available_quantity = available_quantity - N
        API->>PG: INSERT outbox_events ('reservation.created')
        API->>PG: UPDATE idempotency_keys SET status='COMPLETED', response_body=...
        API->>PG: COMMIT
        API->>Redis: Broadcast seat:status_changed (LOCKED)
        API-->>Web: 201 Created { reservation }
    else Ada kursi tidak AVAILABLE
        API->>PG: ROLLBACK (hapus/gagal idempotency key atau simpan 409)
        API-->>Web: 409 SEAT_ALREADY_LOCKED
    end
```

## WF-10, WF-11, WF-12 & WF-13: Checkout, Simulasi Pembayaran, E-Ticket & Notifikasi

```mermaid
sequenceDiagram
    actor User
    participant API as Fastify API
    participant PG as PostgreSQL
    participant Sched as Outbox Relay
    participant Worker as BullMQ Worker

    User->>API: POST /orders/checkout { reservationId } (Idempotency-Key)
    API->>PG: TX: Lock reservation (ACTIVE, expires_at > NOW) -> CHECKOUT_IN_PROGRESS + INSERT orders (PENDING_PAYMENT)
    API-->>User: 201 { order }

    User->>API: POST /payments/simulate { orderId, simulationMode: "SUCCEEDED" } (Idempotency-Key)
    API->>PG: BEGIN TX
    API->>PG: Lock order (PENDING_PAYMENT) & reservation (expires_at > NOW)
    API->>PG: INSERT payments (SUCCEEDED)
    API->>PG: UPDATE orders SET status='PAID', paid_at=NOW()
    API->>PG: UPDATE reservations SET status='CONFIRMED'
    API->>PG: UPDATE seats SET status='SOLD'
    API->>PG: UPDATE queue_admissions SET status='CONSUMED', token_encrypted=NULL
    API->>PG: UPDATE queue_entries SET status='COMPLETED'
    API->>PG: INSERT outbox_events ('order.paid')
    API->>PG: COMMIT
    API-->>User: 200 { payment: SUCCEEDED, orderStatus: PAID }

    Sched->>PG: Poll outbox_events ('order.paid') -> Enqueue issue-tickets & dispatch-notification
    Worker->>PG: TX: Generate N tickets (ON CONFLICT DO NOTHING) + UPDATE orders SET status='TICKETS_ISSUED' + INSERT outbox ('ticket.issued')
    Worker-->>User: Socket.IO order:tickets_issued + Web Push + Email E-Ticket
```

## WF-14: Reservation Expiration
1. Dua mekanisme saling melengkapi:
   - **Delayed Job:** Saat `reservation.created` diproses, job `expire-reservation` dijadwalkan tepat di `expires_at`.
   - **Safety Net Sweep:** Setiap `15 detik`, job `cleanup-expired-reservations` mencari `reservations` dengan `status IN ('ACTIVE', 'CHECKOUT_IN_PROGRESS') AND expires_at <= NOW()` menggunakan `FOR UPDATE SKIP LOCKED`.
2. Dalam satu transaksi DB: ubah `reservation.status` → `EXPIRED`, ubah `order.status` (jika `PENDING_PAYMENT`) → `CANCELLED`, kembalikan `seats.status` → `AVAILABLE` (atau `ticket_categories.available_quantity += qty`), dan tulis `outbox_events` (`reservation.expired`).
3. Broadcast `seat:status_changed` (`AVAILABLE`) ke room event.

## WF-15: Payment Failure
1. User mengirim `POST /payments/simulate` dengan `simulationMode: "FAILED"`.
2. API menyisipkan `payments` berstatus `FAILED`, membiarkan `orders.status` tetap `PENDING_PAYMENT` dan `reservations` tetap `CHECKOUT_IN_PROGRESS` selama `expires_at > NOW()`.
3. API menyisipkan `outbox_events` (`payment.failed`) → notifikasi dikirim ke user.
4. UI menampilkan alasan kegagalan dan tombol **Try Again** (menghasilkan `Idempotency-Key` baru di klien).

## WF-16: Duplicate Request (Sequential & Concurrent)
1. **Sequential Duplicate:** Request kedua dengan `Idempotency-Key` sama tiba setelah request pertama `COMPLETED` → server mencocokkan `request_hash`; jika cocok, langsung mengembalikan `response_status` & `response_body` tersimpan tanpa memicu transaksi baru.
2. **Concurrent Duplicate:** Request kedua tiba saat request pertama masih `IN_PROGRESS` → unique constraint `idempotency_keys` mencegah insert ganda; request kedua menerima `409 IDEMPOTENCY_CONFLICT` dan klien disarankan retry setelah `500 ms`.
3. **Payload Mismatch:** Key sama dengan body berbeda → `422 IDEMPOTENCY_PAYLOAD_MISMATCH`.

## WF-17: Worker Failure & Crash Recovery
1. Worker sedang memproses `issue-tickets` lalu container crash sebelum commit DB.
2. PostgreSQL me-rollback transaksi yang belum commit.
3. Setelah `30 detik` (`stalledInterval`), BullMQ mendeteksi job *stalled* dan memindahkannya kembali ke `WAITING`.
4. Worker yang hidup kembali mengambil job, menjalankan ulang secara idempoten (`ON CONFLICT (order_id, item_sequence) DO NOTHING`), dan menyelesaikannya.
5. Jika job tetap gagal hingga `attempts = 5`, job dipindahkan ke `dead-letter-queue` dan metrik `ticketrush_dlq_jobs_total` bertambah untuk memicu alert Grafana.

## WF-18: Redis Failure & Recovery
1. Jika Redis tidak dapat dijangkau sementara:
   - **API Auth:** Cache `sess:<hash>` miss/error → otomatis fallback membaca langsung tabel `sessions` di PostgreSQL.
   - **API Waiting Room Status:** Fallback membaca posisi langsung dari PostgreSQL (dengan peringatan log & metrik degraded).
   - **Critical Writes (Reservation/Checkout/Payment):** Tetap berhasil karena seluruh transaksi dan `outbox_events` ditulis ke PostgreSQL!
   - **Outbox Relay:** Gagal enqueue ke Redis → membiarkan baris `outbox_events` tetap `PENDING` dan menaikkan `next_attempt_at` (backoff).
2. Saat Redis kembali aktif (`<= 15 detik`), `apps/scheduler` segera memproses backlog `outbox_events` yang `PENDING` dan menerbitkan seluruh tiket/notifikasi yang tertunda tanpa kehilangan data.

## WF-19: Database Failure & Recovery
1. Jika PostgreSQL tidak dapat dijangkau:
   - `GET /health/ready` segera mengembalikan `503 Service Unavailable`.
   - Seluruh endpoint API yang membutuhkan DB mengembalikan `503 SERVICE_UNAVAILABLE` dengan pesan aman (tanpa stack trace).
   - Worker menghentikan eksekusi job (error akan memicu backoff retry BullMQ).
2. Saat PostgreSQL pulih, connection pool `pg` otomatis membuat koneksi baru, `/health/ready` kembali `200`, dan job yang tertunda diproses ulang secara aman.
