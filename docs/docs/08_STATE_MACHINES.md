# 08 — State Machines: TicketRush

> **Document ID:** DOC-08  
> **Version:** 1.0.0  
> **Status:** Approved for Implementation (Canonical State Transition Reference)  
> **Related Docs:** `05_DATABASE.md`, `07_BUSINESS_RULES.md`, `09_WORKFLOWS.md`, `11_ASYNC_JOBS.md`  

---

Semua transisi status yang tidak tercantum dalam tabel *Allowed Transitions* dianggap **INVALID** dan wajib ditolak dengan error `422 Unprocessable Entity` (`INVALID_STATE_TRANSITION`).

---

## 1. Event State Machine (`events.status`)

- **Initial State:** `DRAFT`

```mermaid
stateDiagram-v2
    [*] --> DRAFT
    DRAFT --> PUBLISHED : Admin publish (BR-005)
    DRAFT --> CANCELLED : Admin cancel
    PUBLISHED --> QUEUE_OPEN : Admin / Schedule open waiting room
    PUBLISHED --> ON_SALE : Admin open direct sale
    PUBLISHED --> CANCELLED : Admin cancel
    QUEUE_OPEN --> ON_SALE : Admin / Schedule start sale
    QUEUE_OPEN --> CANCELLED : Admin cancel
    ON_SALE --> SOLD_OUT : All inventory sold
    ON_SALE --> CLOSED : Sale ended
    ON_SALE --> CANCELLED : Admin cancel
    SOLD_OUT --> ON_SALE : Inventory returned (cancel/refund)
    SOLD_OUT --> CLOSED : Event/Sale ended
    CLOSED --> [*]
    CANCELLED --> [*]
```

| From | To | Trigger | Side Effects & Recovery |
| :--- | :--- | :--- | :--- |
| `DRAFT` | `PUBLISHED` | Admin API | Validasi `BR-005`, tulis `audit_logs`. |
| `PUBLISHED` | `QUEUE_OPEN` | Admin API | Membuka endpoint `queue/join`. |
| `QUEUE_OPEN` / `PUBLISHED` | `ON_SALE` | Admin API | Mengaktifkan job `admit-batch` dan endpoint `reservations`. |
| `ON_SALE` | `SOLD_OUT` | Sistem / Admin | Menghentikan promosi admission baru. |
| `SOLD_OUT` | `ON_SALE` | Sistem / Admin | Jika refund/cancel mengembalikan stok saat `sale_end_at > NOW()`. |
| `ON_SALE` / `SOLD_OUT` | `CLOSED` | Admin / Schedule | Menutup seluruh penjualan baru; antrean `WAITING` dibatalkan (`CANCELLED`). |
| Any (kecuali `CLOSED`) | `CANCELLED` | Admin API | Mengubah seluruh `WAITING` queue entries ke `CANCELLED`, mencabut admission aktif. |

---

## 2. Queue Entry State Machine (`queue_entries.status`)

- **Initial State:** `WAITING`

```mermaid
stateDiagram-v2
    [*] --> WAITING : POST /queue/join
    WAITING --> ADMITTED : Worker admit-batch (FIFO)
    WAITING --> LEFT : DELETE /queue/leave
    WAITING --> CANCELLED : Event CLOSED/CANCELLED
    ADMITTED --> COMPLETED : Order PAID
    ADMITTED --> EXPIRED : Admission window elapsed
    ADMITTED --> LEFT : DELETE /queue/leave
    ADMITTED --> CANCELLED : Event CANCELLED
    COMPLETED --> [*]
    EXPIRED --> [*]
    LEFT --> [*]
    CANCELLED --> [*]
```

- **Invalid Transitions:** `EXPIRED → ADMITTED`, `LEFT → WAITING`, `COMPLETED → ADMITTED`, `WAITING → COMPLETED`.
- **Recovery Behavior:** Jika user disconnect saat `WAITING` atau `ADMITTED`, status **tidak berubah**; user cukup memanggil `GET /queue/status` saat kembali.

---

## 3. Admission State Machine (`queue_admissions.status`)

- **Initial State:** `ACTIVE`

```mermaid
stateDiagram-v2
    [*] --> ACTIVE : Worker admit-batch
    ACTIVE --> CONSUMED : Payment SUCCEEDED (Order PAID)
    ACTIVE --> EXPIRED : Worker expire-admissions (expires_at <= NOW)
    ACTIVE --> REVOKED : User leaves queue / Admin revokes / Event cancelled
    CONSUMED --> [*]
    EXPIRED --> [*]
    REVOKED --> [*]
```

- **Side Effects:** Saat berpindah ke `CONSUMED`, `EXPIRED`, atau `REVOKED`, kolom `token_encrypted` wajib di-set `NULL` sehingga token mentah tidak dapat diambil kembali.
- **Invalid Transitions:** Segala transisi keluar dari `CONSUMED`, `EXPIRED`, atau `REVOKED` (mencegah *token reuse*).

---

## 4. Seat State Machine (`seats.status`)

- **Initial State:** `AVAILABLE`

```mermaid
stateDiagram-v2
    [*] --> AVAILABLE : Bulk seat creation
    AVAILABLE --> BLOCKED : Admin block seat
    BLOCKED --> AVAILABLE : Admin unblock seat
    AVAILABLE --> LOCKED : POST /reservations (FOR UPDATE)
    LOCKED --> SOLD : Payment SUCCEEDED
    LOCKED --> AVAILABLE : Reservation CANCELLED / EXPIRED
    SOLD --> AVAILABLE : Admin Refund Simulation
```

- **Invalid Transitions:** `SOLD → LOCKED`, `LOCKED → BLOCKED`, `SOLD → BLOCKED`, `BLOCKED → LOCKED`.
- **Recovery Behavior:** Jika API crash di tengah reservasi sebelum `COMMIT`, PostgreSQL otomatis rollback sehingga kursi tetap `AVAILABLE`. Jika reservasi sudah `COMMIT` tetapi user menghilang, `reservation-lifecycle` worker mengembalikan `LOCKED → AVAILABLE`.

---

## 5. Reservation State Machine (`reservations.status`)

- **Initial State:** `ACTIVE`

```mermaid
stateDiagram-v2
    [*] --> ACTIVE : POST /reservations
    ACTIVE --> CHECKOUT_IN_PROGRESS : POST /orders/checkout
    ACTIVE --> CANCELLED : DELETE /reservations/:id
    ACTIVE --> EXPIRED : Worker expire-reservation (expires_at <= NOW)
    CHECKOUT_IN_PROGRESS --> CONFIRMED : Payment SUCCEEDED
    CHECKOUT_IN_PROGRESS --> CANCELLED : User cancels order/reservation
    CHECKOUT_IN_PROGRESS --> EXPIRED : Worker expire-reservation (expires_at <= NOW)
    CONFIRMED --> [*]
    CANCELLED --> [*]
    EXPIRED --> [*]
```

- **Invalid Transitions:** `EXPIRED → CONFIRMED`, `CANCELLED → CHECKOUT_IN_PROGRESS`, `CONFIRMED → CANCELLED`.

---

## 6. Order State Machine (`orders.status`)

- **Initial State:** `PENDING_PAYMENT`

```mermaid
stateDiagram-v2
    [*] --> PENDING_PAYMENT : POST /orders/checkout
    PENDING_PAYMENT --> PAID : Payment SUCCEEDED
    PENDING_PAYMENT --> CANCELLED : User cancels / Reservation EXPIRED
    PENDING_PAYMENT --> FAILED : Terminal payment error (non-retryable)
    PAID --> TICKETS_ISSUED : Worker issue-tickets selesai
    PAID --> REFUNDED : Admin refund before issuance
    TICKETS_ISSUED --> REFUNDED : Admin refund (no tickets checked in)
    CANCELLED --> [*]
    FAILED --> [*]
    REFUNDED --> [*]
```

- **Catatan:** Saat simulasi pembayaran memilih `FAILED` sementara `reservation.expires_at > NOW()`, status `orders` tetap `PENDING_PAYMENT` agar pengguna dapat mencoba pembayaran ulang (`BR-022`).

---

## 7. Payment State Machine (`payments.status`)

- **Initial State:** `INITIATED`

```mermaid
stateDiagram-v2
    [*] --> INITIATED : POST /payments/simulate
    INITIATED --> PROCESSING : Start simulation
    PROCESSING --> SUCCEEDED : Simulation mode SUCCEEDED / DELAYED_SUCCESS
    PROCESSING --> FAILED : Simulation mode FAILED
    PROCESSING --> EXPIRED : Reservation expired during processing
    SUCCEEDED --> REFUNDED : Admin refund-simulate
    FAILED --> [*]
    EXPIRED --> [*]
    REFUNDED --> [*]
```

---

## 8. Ticket State Machine (`tickets.status`)

- **Initial State:** `ISSUED`

```mermaid
stateDiagram-v2
    [*] --> ISSUED : Worker issue-tickets
    ISSUED --> CHECKED_IN : Admin check-in
    ISSUED --> VOIDED : Admin refund-simulate
    CHECKED_IN --> [*]
    VOIDED --> [*]
```

- **Invalid Transitions:** `VOIDED → CHECKED_IN`, `CHECKED_IN → VOIDED`, `CHECKED_IN → CHECKED_IN` (ditolak dengan `409 Conflict` / `422`).

---

## 9. Notification State Machine (`notifications.status` & Channel Delivery)

- **Initial State (In-App):** `DELIVERED` (langsung tersimpan di DB) → `READ` (saat user menandai dibaca).
- **Channel Delivery Lifecycle (Web Push / Email):** `PENDING` → `SENT` → (`DELIVERED` | `FAILED`).

```mermaid
stateDiagram-v2
    [*] --> PENDING : Dispatch job enqueued
    PENDING --> SENT : Provider/SMTP accepted
    PENDING --> FAILED : Exhausted retries / 410 Gone
    SENT --> DELIVERED : In-App stored / Socket emitted
    DELIVERED --> READ : User PATCH /read
```

---

## 10. Background Job State Machine (BullMQ Logical Lifecycle)

- **Initial State:** `WAITING` (atau `DELAYED` untuk job berjangka seperti `expire-reservation`)

```mermaid
stateDiagram-v2
    [*] --> WAITING : Enqueued
    [*] --> DELAYED : Enqueued with delay
    DELAYED --> WAITING : Delay elapsed
    WAITING --> ACTIVE : Worker picks up job
    ACTIVE --> COMPLETED : Handler succeeds
    ACTIVE --> FAILED_RETRYING : Handler throws (attempts < maxAttempts)
    FAILED_RETRYING --> DELAYED : Exponential backoff scheduled
    ACTIVE --> DEAD_LETTER : Attempts exhausted -> moved to dead-letter-queue
    COMPLETED --> [*]
    DEAD_LETTER --> [*]
```

- **Recovery Behavior:** Jika worker crash saat job berada di `ACTIVE`, mekanisme *stalled job recovery* BullMQ (`stalledInterval: 30000ms`) mengembalikan job ke `WAITING` untuk diproses ulang secara idempoten.
