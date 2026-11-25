# 07 — Business Rules: TicketRush

> **Document ID:** DOC-07  
> **Version:** 1.0.0  
> **Status:** Approved for Implementation  
> **Related Docs:** `02_SRS.md`, `05_DATABASE.md`, `06_API_SPEC.md`, `08_STATE_MACHINES.md`, `09_WORKFLOWS.md`  

---

Setiap aturan bisnis memiliki ID unik (`BR-XXX`) yang bersifat mengikat untuk validasi backend, constraint database, dan acceptance testing.

## 1. Authentication & Account Rules

- **BR-001 (Unique Email):** Alamat email pengguna harus unik secara *case-insensitive* (`LOWER(email)`). Email disimpan dalam huruf kecil dan *trimmed*.
- **BR-002 (Password Strength):** Password minimal `10` karakter dan wajib mengandung minimal 1 huruf besar, 1 huruf kecil, dan 1 angka.
- **BR-003 (Account Status):** Pengguna dengan `is_active = false` atau `deleted_at IS NOT NULL` tidak dapat login dan sesi aktifnya segera dianggap tidak valid.

## 2. Event, Category & Inventory Rules

- **BR-004 (Event Schedule Ordering):** Wajib memenuhi `queue_open_at <= sale_start_at < sale_end_at` dan `event_start_at < event_end_at`.
- **BR-005 (Publish Precondition):** Event hanya dapat diubah dari `DRAFT` ke `PUBLISHED` apabila memiliki minimal 1 `ticket_categories` dengan `total_quantity > 0`. Jika kategori bertipe `SEATED`, jumlah kursi (`seats`) pada kategori tersebut wajib sama dengan `total_quantity`.
- **BR-006 (Category Immutability After Sale Starts):** Setelah event pernah memasuki status `QUEUE_OPEN` atau `ON_SALE`, `seating_type` tidak boleh diubah, dan `total_quantity` tidak boleh dikurangi di bawah jumlah `(total_quantity - available_quantity)`.
- **BR-007 (Seat Uniqueness):** Kombinasi `(event_id, section, row_label, seat_number)` harus unik di seluruh event.
- **BR-008 (Seat Blocking):** Admin hanya dapat memblokir (`BLOCKED`) kursi berstatus `AVAILABLE`, dan hanya dapat membuka blokir (`AVAILABLE`) kursi berstatus `BLOCKED`. Kursi `LOCKED` atau `SOLD` tidak dapat diubah paksa oleh admin (harus melalui pembatalan/refund).
- **BR-009 (Auto Sold-Out Detection):** Apabila seluruh kategori dalam sebuah event memiliki `available_quantity = 0` dan tidak ada kursi `AVAILABLE` maupun `LOCKED` yang tersisa (semua terjual/diblokir), sistem (atau admin) dapat menandai event menjadi `SOLD_OUT`.

## 3. Virtual Waiting Room & Admission Rules

- **BR-010 (Waiting Room Eligibility):** Pengguna hanya dapat bergabung ke Waiting Room jika `event.waiting_room_enabled = true` dan `event.status IN ('QUEUE_OPEN', 'ON_SALE')`.
- **BR-011 (One Active Queue Entry per User per Event):** Seorang pengguna hanya boleh memiliki 1 entri antrean aktif (`WAITING` atau `ADMITTED`) per event. Pemanggilan `queue/join` ulang mengembalikan entri yang sama tanpa mengubah `queue_number`.
- **BR-012 (Strict FIFO Promotion):** Promosi pengguna dari `WAITING` ke `ADMITTED` hanya berjalan saat `event.status = 'ON_SALE'` dan wajib mengikuti urutan `queue_number ASC`. Jumlah `queue_admissions` berstatus `ACTIVE` per event tidak boleh melampaui `event.max_active_admissions`.
- **BR-013 (Admission Window & Anti-Reuse):** Setiap admission berlaku selama `event.admission_window_seconds` (default `900` detik). Admission token terikat pada `(user_id, event_id)` dan hanya berlaku hingga pengguna menyelesaikan 1 pembayaran sukses (`CONSUMED`), waktu habis (`EXPIRED`), atau dicabut (`REVOKED`). Jika pengguna ingin membeli lagi (selama belum mencapai `max_tickets_per_user`), pengguna harus masuk antrean baru setelah admission sebelumnya selesai/kedaluwarsa.

## 4. Seat Selection & Reservation Rules

- **BR-014 (Per-User Ticket Cap):** Total jumlah tiket seorang pengguna pada sebuah event — yaitu penjumlahan dari: (a) tiket pada `reservations` berstatus `ACTIVE` / `CHECKOUT_IN_PROGRESS`, (b) tiket pada `tickets` berstatus `ISSUED` / `CHECKED_IN`, dan (c) tiket yang sedang diminta — **tidak boleh melebihi `event.max_tickets_per_user`** (default `4`). Selain itu, jumlah per kategori tidak boleh melebihi `category.max_per_user`.
- **BR-015 (Admission Gate Enforcement):** Jika `event.waiting_room_enabled = true`, pembuatan reservasi wajib menyertakan `X-Admission-Token` yang valid (`status = 'ACTIVE'`, `expires_at > NOW()`, cocok dengan `user_id` dan `event_id`). Jika `waiting_room_enabled = false`, admission token tidak diperlukan selama `event.status = 'ON_SALE'`.
- **BR-016 (Atomic All-or-Nothing Locking):** Jika pengguna meminta 3 kursi dan 1 kursi di antaranya sudah `LOCKED` atau `SOLD`, maka **seluruh** permintaan reservasi ditolak (`409 Conflict`); tidak boleh terjadi penguncian parsial.
- **BR-017 (Reservation Expiration TTL):** Setiap reservasi baru memiliki `expires_at = NOW() + event.reservation_ttl_seconds` (default `600` detik). Reservasi tidak dapat diperpanjang secara sepihak oleh klien.
- **BR-018 (Inventory Release on Cancel/Expire):** Ketika reservasi berubah menjadi `CANCELLED` atau `EXPIRED`, seluruh kursi (`seats`) terkait wajib dikembalikan ke `AVAILABLE` (`locked_by_reservation_id = NULL`, `locked_until = NULL`) dan `ticket_categories.available_quantity` wajib dikembalikan sebesar kuantitas yang dilepaskan dalam satu transaksi atomik.

## 5. Checkout, Payment Simulation & E-Ticket Rules

- **BR-019 (Single Active Order per Reservation):** Satu `Reservation` hanya dapat menghasilkan maksimal 1 `Order` (`UNIQUE (reservation_id)` pada `orders`). Checkout hanya diperbolehkan jika `reservation.status = 'ACTIVE'` dan `reservation.expires_at > NOW()`.
- **BR-020 (Server-Side Price Authority):** `unit_price`, `subtotal_amount`, dan `total_amount` wajib dihitung sepenuhnya di server dari `ticket_categories.price_amount` saat reservasi dibuat dan disalin ke `orders`; server wajib mengabaikan segala nilai harga dari payload klien.
- **BR-021 (Payment Window Guard):** Simulasi pembayaran hanya diperbolehkan jika `order.status = 'PENDING_PAYMENT'` dan `reservation.expires_at > NOW()`. Jika `reservation.expires_at <= NOW()`, pembayaran wajib ditolak (`422 RESERVATION_EXPIRED`) meskipun worker pembersihan belum sempat berjalan.
- **BR-022 (Payment Retry on Failure):** Jika simulasi pembayaran menghasilkan `FAILED`, `order.status` tetap `PENDING_PAYMENT` dan kursi tetap terkunci hingga `reservation.expires_at`, sehingga pengguna dapat mencoba simulasi pembayaran ulang dengan `Idempotency-Key` baru.
- **BR-023 (Single Succeeded Payment per Order):** Satu `Order` hanya boleh memiliki maksimal 1 baris `payments` berstatus `SUCCEEDED` (ditegakkan oleh partial unique index `idx_payments_one_succeeded_per_order`).
- **BR-024 (Ticket Issuance 1-to-1):** Setiap unit tiket dalam `reservation_items` pada `Order` berstatus `PAID` wajib diterbitkan menjadi tepat 1 baris pada tabel `tickets` dengan `item_sequence` `1..total_quantity`, `ticket_code` unik, dan `qr_payload` bertanda tangan HMAC-SHA256.
- **BR-025 (Refund Simulation Rules):** Refund hanya dapat dilakukan oleh `ADMIN` pada order berstatus `PAID` atau `TICKETS_ISSUED` yang belum memiliki tiket berstatus `CHECKED_IN`. Refund bersifat penuh (*full order refund*), mengubah seluruh tiket menjadi `VOIDED`, dan mengembalikan kursi/inventori ke `AVAILABLE`.

## 6. Idempotency, Outbox, Notifications & Audit Rules

- **BR-026 (Idempotency Key Scope & Payload Fingerprint):** `Idempotency-Key` bersifat unik per `(user_id, scope, idempotency_key)` selama `24 jam`. Penggunaan ulang key yang sama untuk payload berbeda wajib ditolak (`422 IDEMPOTENCY_PAYLOAD_MISMATCH`).
- **BR-027 (Transactional Outbox Obligation):** Perubahan state yang memicu job asinkron (`queue.admitted`, `order.paid`, `payment.failed`, `reservation.expiring`, `reservation.expired`, `ticket.issued`) wajib ditulis ke `outbox_events` dalam transaksi DB yang sama.
- **BR-028 (Notification Channel Independence & Fallback):** Notifikasi In-App selalu disimpan. Socket.IO, Web Push, dan Email diproses independen. Untuk event kritis (`QUEUE_ADMITTED`, `TICKET_ISSUED`), jika pengguna mengaktifkan email atau tidak memiliki push subscription aktif (dan tidak menonaktifkan email), Email wajib dikirim sebagai *fallback*.
- **BR-029 (Push Subscription Hygiene):** Respons HTTP `404` atau `410` dari browser push service wajib langsung menonaktifkan `push_subscriptions.is_active = false`.
- **BR-030 (Mandatory Admin Audit Trail):** Setiap operasi tulis oleh `ADMIN` (`/api/v1/admin/*` dan `refund-simulate`) wajib menyisipkan 1 baris ke `audit_logs` dalam transaksi yang sama.
