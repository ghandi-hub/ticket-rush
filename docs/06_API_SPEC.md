# 06 — API Specification: TicketRush

> **Document ID:** DOC-06  
> **Version:** 1.0.0  
> **Status:** Approved for Implementation (Canonical API Contract)  
> **Base Path:** `/api/v1`  
> **OpenAPI Spec:** Auto-generated via `@fastify/swagger` (OpenAPI 3.1) & tersedia di `GET /docs` (dev/admin) dan `GET /docs/json`  
> **Related Docs:** `05_DATABASE.md`, `07_BUSINESS_RULES.md`, `10_CONCURRENCY.md`, `14_SECURITY.md`  

---

## 1. Global API Conventions

### 1.1 Request Headers
| Header | Wajib? | Keterangan |
| :--- | :---: | :--- |
| `Content-Type` | Ya (untuk body) | `application/json` |
| `Cookie` | Ya (endpoint terproteksi) | `tr_session=<64-hex-token>` |
| `X-Requested-With` | Ya (seluruh `POST/PUT/PATCH/DELETE`) | Nilai wajib: `TicketRush` (mitigasi CSRF) |
| `Idempotency-Key` | Ya (endpoint mutasi kritis) | UUID v4 (`^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$`) |
| `X-Admission-Token` | Kondisional | Wajib pada `POST /api/v1/reservations` jika `event.waiting_room_enabled = true` |
| `X-Correlation-Id` | Opsional | Jika tidak dikirim klien, server menghasilkan UUID baru dan mengembalikannya di response header `X-Request-Id` |

### 1.2 Standard Response Envelope
**Success Response:**
```json
{
  "success": true,
  "data": {},
  "meta": {
    "requestId": "req_01J...",
    "pagination": {
      "page": 1,
      "limit": 20,
      "total": 42,
      "totalPages": 3
    }
  }
}
```
(`meta.pagination` hanya disertakan pada endpoint daftar berpaginasi.)

**Error Response:**
```json
{
  "success": false,
  "error": {
    "code": "SEAT_ALREADY_LOCKED",
    "message": "One or more selected seats are no longer available.",
    "details": {},
    "requestId": "req_01J..."
  }
}
```

### 1.3 Standard Error Codes
| HTTP | `error.code` | Keterangan |
| :---: | :--- | :--- |
| `400` | `VALIDATION_ERROR` | Payload/query/param gagal validasi Zod |
| `401` | `UNAUTHORIZED` | Sesi tidak ada, kedaluwarsa, atau dicabut |
| `403` | `FORBIDDEN` | Role tidak mencukupi atau bukan pemilik resource |
| `403` | `CSRF_CHECK_FAILED` | Header `Origin` atau `X-Requested-With` tidak valid |
| `403` | `ADMISSION_REQUIRED` / `ADMISSION_INVALID` | Admission token hilang, kedaluwarsa, sudah terpakai, atau bukan milik user |
| `404` | `NOT_FOUND` | Resource tidak ditemukan |
| `409` | `CONFLICT` / `EMAIL_ALREADY_EXISTS` | Konflik data unik |
| `409` | `SEAT_ALREADY_LOCKED` / `INSUFFICIENT_INVENTORY` | Kursi sudah dikunci/terjual atau kuota habis |
| `409` | `IDEMPOTENCY_CONFLICT` | Request paralel dengan `Idempotency-Key` sama masih diproses |
| `422` | `INVALID_STATE_TRANSITION` | Transisi status melanggar `08_STATE_MACHINES.md` |
| `422` | `IDEMPOTENCY_PAYLOAD_MISMATCH` | `Idempotency-Key` sama dipakai untuk payload berbeda |
| `422` | `USER_TICKET_LIMIT_EXCEEDED` | Melebihi `max_tickets_per_user` atau `max_per_user` |
| `422` | `RESERVATION_EXPIRED` | Reservasi sudah melewati `expires_at` |
| `429` | `RATE_LIMITED` | Melebihi batas rate limit (sertakan header `Retry-After`) |
| `503` | `SERVICE_UNAVAILABLE` | Dependensi kritis (PG/Redis) atau lock timeout (`LOCK_TIMEOUT`) |

### 1.4 Pagination, Filtering, Sorting
- Query standar: `page` (default `1`, min `1`), `limit` (default `20`, min `1`, max `100`), `sortBy`, `sortOrder` (`asc` | `desc`).

### 1.5 Rate Limiting Rules (Redis-backed `@fastify/rate-limit`)
| Scope | Batas | Window | Key |
| :--- | :---: | :---: | :--- |
| Global API | `120 req` | `1 menit` | IP / User ID |
| `POST /auth/login` & `/auth/register` | `10 req` | `1 menit` | IP |
| `POST /events/:eventId/queue/join` | `5 req` | `1 menit` | User ID |
| `GET /events/:eventId/queue/status` | `30 req` | `1 menit` | User ID |
| `POST /reservations` & `POST /orders/checkout` | `15 req` | `1 menit` | User ID |
| `POST /payments/simulate` | `10 req` | `1 menit` | User ID |

---

## 2. Health & Observability Endpoints

| Method | Path | Auth | Success | Error |
| :--- | :--- | :--- | :--- | :--- |
| `GET` | `/health/live` | Public | `200 { status: "ok", uptime }` | — |
| `GET` | `/health/ready` | Public | `200 { status: "ready", postgres: "up", redis: "up" }` | `503` jika PG/Redis down |
| `GET` | `/metrics` | Internal Network Only | `200 text/plain` (Prometheus exposition format) | `403` jika diakses dari luar jaringan internal |

---

## 3. Authentication Endpoints (`/api/v1/auth`)

### 3.1 `POST /api/v1/auth/register`
- **Auth:** Public | **Idempotency:** Tidak (email unik)
- **Request Body:** `{ "fullName": "string (2..120)", "email": "email", "password": "string (min 10, upper, lower, digit)" }`
- **Success (`201`):** `{ "user": { "id", "email", "fullName", "role": "USER" } }` + `Set-Cookie: tr_session=...`
- **Errors:** `400 VALIDATION_ERROR`, `409 EMAIL_ALREADY_EXISTS`, `429 RATE_LIMITED`
- **Side Effects:** Membuat baris di `users`, `notification_preferences` (default true), dan `sessions`.

### 3.2 `POST /api/v1/auth/login`
- **Auth:** Public
- **Request Body:** `{ "email": "email", "password": "string" }`
- **Success (`200`):** `{ "user": { "id", "email", "fullName", "role" } }` + `Set-Cookie: tr_session=...`
- **Errors:** `400`, `401 UNAUTHORIZED`, `429 RATE_LIMITED`
- **Side Effects:** Membuat baris `sessions` dan cache Redis `sess:<hash>`.

### 3.3 `POST /api/v1/auth/logout`
- **Auth:** `USER` / `ADMIN`
- **Success (`200`):** `{ "loggedOut": true }` + clear cookie `tr_session`
- **Side Effects:** Mengisi `sessions.revoked_at = NOW()` dan menghapus key Redis `sess:<hash>`.

### 3.4 `GET /api/v1/auth/me`
- **Auth:** `USER` / `ADMIN`
- **Success (`200`):** `{ "user": { "id", "email", "fullName", "role", "createdAt" } }`
- **Errors:** `401 UNAUTHORIZED`

---

## 4. Public Events & Inventory Endpoints (`/api/v1/events`)

### 4.1 `GET /api/v1/events`
- **Auth:** Public
- **Query Params:** `page`, `limit`, `status` (opsional: `PUBLISHED|QUEUE_OPEN|ON_SALE|SOLD_OUT`), `q` (search title/venue), `sortBy` (`event_start_at|created_at`), `sortOrder`
- **Success (`200`):** Array event publik (tidak pernah menampilkan `DRAFT`) + `meta.pagination`.

### 4.2 `GET /api/v1/events/:eventId`
- **Auth:** Public | **Path Params:** `eventId` (UUID)
- **Success (`200`):** Detail event lengkap + ringkasan `categories[]` (`id`, `name`, `seatingType`, `priceAmount`, `currency`, `totalQuantity`, `availableQuantity`, `maxPerUser`).
- **Errors:** `404 NOT_FOUND`

### 4.3 `GET /api/v1/events/:eventId/categories`
- **Auth:** Public | **Success (`200`):** Daftar kategori tiket beserta `availableQuantity` terbaru.

### 4.4 `GET /api/v1/events/:eventId/seats`
- **Auth:** `USER` / `ADMIN` | **Query Params:** `categoryId` (opsional UUID), `section` (opsional)
- **Success (`200`):** Daftar kursi `{ id, categoryId, section, rowLabel, seatNumber, label, status }`.

---

## 5. Virtual Waiting Room Endpoints (`/api/v1/events/:eventId/queue`)

### 5.1 `POST /api/v1/events/:eventId/queue/join`
- **Auth:** `USER` / `ADMIN` | **Headers:** `Idempotency-Key` (wajib)
- **Validation:** Event wajib `waiting_room_enabled = true` dan berstatus `QUEUE_OPEN` atau `ON_SALE`.
- **Success (`201` baru / `200` sudah bergabung):**
```json
{
  "queueEntry": {
    "id": "uuid",
    "eventId": "uuid",
    "queueNumber": 142,
    "queueToken": "64-hex",
    "status": "WAITING",
    "positionAhead": 41,
    "estimatedWaitSeconds": 246,
    "joinedAt": "2026-11-25T10:00:00Z"
  },
  "admission": null
}
```
- **Side Effects:** Jika belum punya entri aktif, increment `events.last_queue_number` dan insert `queue_entries`. Jika sudah berstatus `WAITING` atau `ADMITTED`, kembalikan entri yang sama tanpa mengubah `queueNumber`.
- **Errors:** `401`, `404`, `422 INVALID_STATE_TRANSITION` (event belum buka antrean / sudah `SOLD_OUT`), `429`.

### 5.2 `GET /api/v1/events/:eventId/queue/status`
- **Auth:** `USER` / `ADMIN`
- **Success (`200`):** Mengembalikan status `queueEntry`, `positionAhead`, `estimatedWaitSeconds`, dan jika `status === 'ADMITTED'`, menyertakan objek `admission`:
```json
{
  "admission": {
    "id": "uuid",
    "admissionToken": "<raw-64-hex-decrypted-while-active>",
    "status": "ACTIVE",
    "expiresAt": "2026-11-25T10:25:00Z"
  }
}
```
- **Errors:** `404 NOT_FOUND` (user belum bergabung antrean).

### 5.3 `POST /api/v1/events/:eventId/queue/heartbeat`
- **Auth:** `USER` / `ADMIN`
- **Success (`200`):** `{ "acknowledged": true, "serverTime": "ISO-8601" }`
- **Side Effects:** Memperbarui `queue_entries.last_heartbeat_at = NOW()`.

### 5.4 `DELETE /api/v1/events/:eventId/queue/leave`
- **Auth:** `USER` / `ADMIN`
- **Success (`200`):** `{ "status": "LEFT" }`
- **Side Effects:** Mengubah `queue_entries.status` → `LEFT`; jika memiliki `queue_admissions` berstatus `ACTIVE`, mengubahnya ke `REVOKED` dan menghapus `token_encrypted`.

### 5.5 `POST /api/v1/events/:eventId/admission/verify`
- **Auth:** `USER` / `ADMIN` | **Headers:** `X-Admission-Token` (wajib)
- **Success (`200`):** `{ "valid": true, "admissionId": "uuid", "expiresAt": "ISO-8601" }`
- **Errors:** `403 ADMISSION_INVALID`

---

## 6. Reservation Endpoints (`/api/v1/reservations`)

### 6.1 `POST /api/v1/reservations`
- **Auth:** `USER` / `ADMIN` | **Headers:** `Idempotency-Key` (wajib), `X-Admission-Token` (wajib jika `waiting_room_enabled = true`)
- **Request Body:**
```json
{
  "eventId": "uuid",
  "items": [
    { "categoryId": "uuid", "seatIds": ["uuid-1", "uuid-2"] },
    { "categoryId": "uuid-ga", "quantity": 2 }
  ]
}
```
- **Validation Rules:**
  - `items` minimal 1 item.
  - Untuk kategori `SEATED`: `seatIds` wajib array UUID unik non-empty, `quantity` tidak boleh diset.
  - Untuk kategori `GENERAL_ADMISSION`: `quantity` wajib integer `>= 1`, `seatIds` tidak boleh diset.
  - Total tiket (termasuk reservasi aktif & tiket yang sudah dibeli user pada event ini) `<= event.max_tickets_per_user`.
- **Success (`201`):** Mengembalikan `reservation` lengkap (`id`, `status: "ACTIVE"`, `totalQuantity`, `totalAmount`, `expiresAt`, `items[]`).
- **Errors:** `400`, `403 ADMISSION_REQUIRED/ADMISSION_INVALID`, `409 SEAT_ALREADY_LOCKED / INSUFFICIENT_INVENTORY / IDEMPOTENCY_CONFLICT`, `422 USER_TICKET_LIMIT_EXCEEDED / IDEMPOTENCY_PAYLOAD_MISMATCH`, `503 LOCK_TIMEOUT`.
- **Side Effects:** Mengunci kursi (`LOCKED`) atau mengurangi `available_quantity` secara atomik di PostgreSQL; mendaftarkan delayed job `expire-reservation` via outbox/queue.

### 6.2 `GET /api/v1/reservations/:reservationId`
- **Auth:** `USER` (pemilik) / `ADMIN`
- **Success (`200`):** Detail reservasi beserta item dan sisa waktu (`remainingSeconds`).

### 6.3 `DELETE /api/v1/reservations/:reservationId`
- **Auth:** `USER` (pemilik) / `ADMIN`
- **Success (`200`):** `{ "reservationId": "uuid", "status": "CANCELLED" }`
- **Side Effects:** Mengubah status ke `CANCELLED`, melepaskan kursi kembali ke `AVAILABLE` (atau menambah `available_quantity`), dan membatalkan order `PENDING_PAYMENT` terkait jika ada.
- **Errors:** `422 INVALID_STATE_TRANSITION` (jika sudah `CONFIRMED`/`EXPIRED`).

---

## 7. Checkout & Payment Simulation Endpoints (`/api/v1/orders`, `/api/v1/payments`)

### 7.1 `POST /api/v1/orders/checkout`
- **Auth:** `USER` / `ADMIN` | **Headers:** `Idempotency-Key` (wajib)
- **Request Body:** `{ "reservationId": "uuid" }`
- **Success (`201`):** `{ "order": { "id", "orderNumber", "reservationId", "status": "PENDING_PAYMENT", "totalQuantity", "totalAmount", "currency", "expiresAt" } }`
- **Errors:** `404`, `409 IDEMPOTENCY_CONFLICT`, `422 RESERVATION_EXPIRED / INVALID_STATE_TRANSITION`.
- **Side Effects:** Mengunci reservasi (`ACTIVE` → `CHECKOUT_IN_PROGRESS`), membuat baris `orders` (`PENDING_PAYMENT`).

### 7.2 `GET /api/v1/orders` & `GET /api/v1/orders/:orderId`
- **Auth:** `USER` (milik sendiri) / `ADMIN`
- **Success (`200`):** Daftar order (paginated) atau detail order lengkap beserta `payments[]` dan `tickets[]`.

### 7.3 `POST /api/v1/orders/:orderId/cancel`
- **Auth:** `USER` (pemilik) / `ADMIN`
- **Success (`200`):** `{ "orderId": "uuid", "status": "CANCELLED" }`
- **Side Effects:** Hanya boleh untuk `PENDING_PAYMENT`; membatalkan reservasi terkait dan melepaskan kursi/inventori.

### 7.4 `POST /api/v1/payments/simulate`
- **Auth:** `USER` / `ADMIN` | **Headers:** `Idempotency-Key` (wajib)
- **Request Body:**
```json
{
  "orderId": "uuid",
  "simulationMode": "SUCCEEDED"
}
```
(`simulationMode`: `"SUCCEEDED"` | `"FAILED"` | `"DELAYED_SUCCESS"`).
- **Success (`200`):**
  - Jika `SUCCEEDED` atau `DELAYED_SUCCESS` (delay 3 detik sebelum transaksi commit): `{ "payment": { "id", "paymentReference", "status": "SUCCEEDED", "amount" }, "orderStatus": "PAID" }`.
  - Jika `FAILED`: `{ "payment": { "id", "paymentReference", "status": "FAILED", "failureReason": "Simulated payment decline" }, "orderStatus": "PENDING_PAYMENT" }` (user masih bisa mencoba bayar ulang selama `reservation.expires_at > NOW()`).
- **Errors:** `404`, `409 IDEMPOTENCY_CONFLICT`, `422 RESERVATION_EXPIRED / INVALID_STATE_TRANSITION`.
- **Side Effects (jika SUCCEEDED):** Memperbarui `orders.status = 'PAID'`, `reservations.status = 'CONFIRMED'`, `seats.status = 'SOLD'`, `queue_admissions.status = 'CONSUMED'`, `queue_entries.status = 'COMPLETED'`, dan menyisipkan `order.paid` ke `outbox_events` dalam satu transaksi atomik.

### 7.5 `POST /api/v1/payments/:paymentId/refund-simulate`
- **Auth:** `ADMIN` | **Headers:** `Idempotency-Key` (wajib)
- **Request Body:** `{ "reason": "string (5..200)" }`
- **Success (`200`):** `{ "paymentStatus": "REFUNDED", "orderStatus": "REFUNDED", "voidedTicketCount": 2 }`
- **Side Effects:** Mengubah `payment` → `REFUNDED`, `order` → `REFUNDED`, semua `tickets` → `VOIDED`, melepaskan kursi/inventori, mencatat `audit_logs`.

---

## 8. E-Ticket Endpoints (`/api/v1/tickets`)

| Method | Path | Auth | Keterangan |
| :--- | :--- | :--- | :--- |
| `GET` | `/api/v1/tickets` | `USER` / `ADMIN` | Daftar e-ticket milik user (paginated, filter `eventId`, `status`) |
| `GET` | `/api/v1/tickets/:ticketId` | `USER` (pemilik) / `ADMIN` | Detail tiket lengkap termasuk `ticketCode`, `qrPayload`, detail event & kursi |
| `GET` | `/api/v1/tickets/:ticketId/download` | `USER` (pemilik) / `ADMIN` | Mengembalikan payload HTML *print-ready* atau JSON terstruktur (`?format=json\|html`) |

---

## 9. Notification Endpoints (`/api/v1/notifications`)

| Method | Path | Auth | Request / Response |
| :--- | :--- | :--- | :--- |
| `GET` | `/api/v1/notifications` | `USER` / `ADMIN` | Query: `page`, `limit`, `unreadOnly=true\|false`. Response: daftar notifikasi + `unreadCount`. |
| `PATCH` | `/api/v1/notifications/:notificationId/read` | `USER` / `ADMIN` | Menandai 1 notifikasi sebagai `READ` (`read_at = NOW()`). |
| `PATCH` | `/api/v1/notifications/read-all` | `USER` / `ADMIN` | Menandai seluruh notifikasi user sebagai `READ`. |
| `GET` | `/api/v1/notifications/preferences` | `USER` / `ADMIN` | Mengembalikan `{ webPushEnabled, emailEnabled, inAppEnabled }`. |
| `PUT` | `/api/v1/notifications/preferences` | `USER` / `ADMIN` | Body: `{ webPushEnabled, emailEnabled, inAppEnabled }`. |
| `POST` | `/api/v1/notifications/push/subscribe` | `USER` / `ADMIN` | Body: `{ endpoint, keys: { p256dh, auth } }`. Menyimpan/mengaktifkan `push_subscriptions`. |
| `DELETE` | `/api/v1/notifications/push/unsubscribe` | `USER` / `ADMIN` | Body: `{ endpoint }`. Menonaktifkan/menghapus `push_subscriptions`. |

---

## 10. Admin Endpoints (`/api/v1/admin`)

Semua endpoint di bawah ini wajib memiliki role `ADMIN` dan setiap mutasi wajib mencatat `audit_logs`.

| Method | Path | Purpose & Key Payload |
| :--- | :--- | :--- |
| `POST` | `/api/v1/admin/events` | Membuat event baru (`status = 'DRAFT'`). |
| `PATCH` | `/api/v1/admin/events/:eventId` | Memperbarui metadata event (judul, jadwal, deskripsi). |
| `POST` | `/api/v1/admin/events/:eventId/status` | Body: `{ "status": "PUBLISHED\|QUEUE_OPEN\|ON_SALE\|SOLD_OUT\|CLOSED\|CANCELLED" }`. Memvalidasi state machine. |
| `POST` | `/api/v1/admin/events/:eventId/categories` | Menambahkan kategori tiket (`name`, `seatingType`, `priceAmount`, `totalQuantity`, `maxPerUser`). |
| `PATCH` | `/api/v1/admin/categories/:categoryId` | Memperbarui nama/harga/batas kategori (kuota tidak boleh dikurangi di bawah jumlah terjual+terkunci). |
| `POST` | `/api/v1/admin/events/:eventId/seats/bulk` | Body: `{ categoryId, section, rows: ["A","B"], seatsPerRow: 20 }`. Generate kursi secara massal untuk kategori `SEATED`. |
| `PATCH` | `/api/v1/admin/seats/:seatId` | Body: `{ "status": "AVAILABLE\|BLOCKED" }`. Hanya berlaku jika kursi tidak sedang `LOCKED`/`SOLD`. |
| `GET` | `/api/v1/admin/events/:eventId/queue/stats` | Mengembalikan jumlah `WAITING`, `ADMITTED` aktif, `COMPLETED`, `EXPIRED`, `admissionRatePerMinute`, `maxActiveAdmissions`. |
| `PATCH` | `/api/v1/admin/events/:eventId/queue/config` | Body: `{ waitingRoomEnabled?, admissionRatePerMinute?, maxActiveAdmissions?, admissionWindowSeconds? }`. |
| `GET` | `/api/v1/admin/orders` | Daftar seluruh order dengan filter `eventId`, `status`, `userId`, `orderNumber`. |
| `GET` | `/api/v1/admin/monitoring/overview` | Ringkasan real-time: status PG/Redis, panjang queue BullMQ, jumlah active reservations, total orders, error rate ringkas. |
| `GET` | `/api/v1/admin/audit-logs` | Daftar audit log berpaginasi, filter `entityType`, `action`, `actorUserId`. |
| `POST` | `/api/v1/admin/tickets/:ticketId/check-in` | Memverifikasi `qrPayload` (opsional) dan mengubah status tiket `ISSUED` → `CHECKED_IN`. |

---

## 11. Socket.IO Real-Time Contract

- **Path:** `/socket.io` (di-proxy melalui Nginx dengan `Upgrade` & `Connection` headers).
- **Authentication:** Handshake membaca cookie `tr_session` dan memvalidasi sesi; koneksi tanpa sesi valid ditolak (`connect_error: UNAUTHORIZED`).
- **Rooms:**
  - `user:<userId>` (otomatis diikuti saat konek).
  - `event:<eventId>` (klien emit `queue:subscribe` dengan `{ eventId }`).
- **Server-to-Client Events:**
  - `queue:position_updated` → `{ eventId, queueNumber, positionAhead, estimatedWaitSeconds, totalWaiting }`
  - `queue:admitted` → `{ eventId, admissionId, admissionToken, expiresAt }`
  - `seat:status_changed` → `{ eventId, categoryId, seatIds, status }` (broadcast perubahan kursi untuk update UI peta kursi)
  - `order:tickets_issued` → `{ orderId, orderNumber, ticketCount }`
  - `notification:new` → `{ id, eventType, title, body, actionUrl, createdAt }`
