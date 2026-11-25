# 11 — Async Jobs & Workers Specification: TicketRush

> **Document ID:** DOC-11  
> **Version:** 1.0.0  
> **Status:** Approved for Implementation  
> **Runtime:** `apps/worker` (BullMQ 5 Workers) & `apps/scheduler` (Outbox Relay + Repeatable Jobs)  
> **Related Docs:** `ADR-003`, `ADR-006`, `05_DATABASE.md`, `10_CONCURRENCY.md`, `12_NOTIFICATIONS.md`  

---

## 1. Redis Configuration untuk BullMQ

- **Engine:** Redis 7 (`redis:7-alpine`).
- **Persistence:** `--appendonly yes --appendfsync everysec` (AOF wajib aktif).
- **Eviction Policy:** `--maxmemory-policy noeviction` (wajib bagi BullMQ agar metadata job tidak terhapus).
- **Connection Options (`packages/queue/src/redis.ts`):**
  ```typescript
  export const bullmqConnection = {
    host: env.REDIS_HOST,
    port: env.REDIS_PORT,
    password: env.REDIS_PASSWORD,
    maxRetriesPerRequest: null, // Wajib untuk BullMQ 5
    enableReadyCheck: true,
    retryStrategy: (times: number) => Math.min(times * 200, 5000),
  };
  ```
- **Prefix Key:** `ticketrush:bull` (memisahkan namespace BullMQ dari cache `sess:*` dan `wr:*`).

---

## 2. Queue Definitions, Concurrency & Retry Policies

| Queue Name | Job Names | Concurrency | Max Attempts | Backoff | Timeout (`lockDuration`) | Priority / Purpose |
| :--- | :--- | :---: | :---: | :--- | :---: | :--- |
| `queue-admission` | `admit-batch`, `expire-admissions` | `2` | `3` | Exponential `2000ms` | `30000ms` | Promosi FIFO & kedaluwarsa admission |
| `reservation-lifecycle` | `expire-reservation`, `cleanup-expired-reservations`, `notify-expiring-reservations` | `5` | `5` | Exponential `2000ms` | `30000ms` | Pelepasan kursi & peringatan TTL |
| `ticket-issuance` | `issue-tickets` | `10` | `5` | Exponential `3000ms` | `30000ms` | Penerbitan e-ticket setelah `order.paid` |
| `notifications` | `dispatch-notification`, `send-web-push`, `send-email` | `15` | `5` | Exponential `5000ms` | `20000ms` | Fan-out In-App, Socket.IO, Web Push, Email |
| `maintenance` | `cleanup-idempotency-keys`, `cleanup-old-outbox`, `cleanup-expired-sessions` | `1` | `3` | Fixed `10000ms` | `60000ms` | Housekeeping harian |
| `dead-letter-queue` | `dlq-entry` | `0` (manual/inspect) | `1` | — | — | Menyimpan job yang kehabisan retry |

**Default Job Cleanup Options:**
- `removeOnComplete: { age: 86400, count: 1000 }` (simpan histori 24 jam / 1000 job terakhir)
- `removeOnFail: false` (dipindahkan ke `dead-letter-queue` melalui listener `worker.on('failed')` saat `job.attemptsMade >= job.opts.attempts`).

---

## 3. Transactional Outbox Relay (`apps/scheduler/src/outbox-relay.ts`)

Berjalan terus-menerus dengan interval **`500 ms`** di proses `apps/scheduler`:

1. Ambil batch hingga `50` event dengan:
   ```sql
   SELECT * FROM outbox_events
   WHERE status = 'PENDING' AND next_attempt_at <= NOW()
   ORDER BY created_at ASC
   LIMIT 50
   FOR UPDATE SKIP LOCKED;
   ```
2. Petakan `event_type` ke Queue & Job tujuan:
   | `outbox_events.event_type` | Target Queue | Target Job Name | Deterministic `jobId` |
   | :--- | :--- | :--- | :--- |
   | `queue.admitted` | `notifications` | `dispatch-notification` | `ntf-admitted:${aggregate_id}` |
   | `reservation.created` | `reservation-lifecycle` | `expire-reservation` (delayed hingga `expiresAt`) | `exp-res:${aggregate_id}` |
   | `reservation.expiring` | `notifications` | `dispatch-notification` | `ntf-res-expiring:${aggregate_id}` |
   | `reservation.expired` | `notifications` | `dispatch-notification` | `ntf-res-expired:${aggregate_id}` |
   | `order.paid` | `ticket-issuance` + `notifications` | `issue-tickets` & `dispatch-notification` | `issue:${aggregate_id}` & `ntf-paid:${aggregate_id}` |
   | `payment.failed` | `notifications` | `dispatch-notification` | `ntf-pay-fail:${payload.paymentId}` |
   | `ticket.issued` | `notifications` | `dispatch-notification` | `ntf-ticket:${aggregate_id}` |
3. Jika enqueue ke BullMQ berhasil → update `outbox_events SET status = 'PUBLISHED', published_at = NOW()`.
4. Jika enqueue gagal (mis. Redis sedang restart) → increment `retry_count`, set `next_attempt_at = NOW() + (2^min(retry_count, 6)) seconds`, simpan `last_error`. Jika `retry_count >= 20`, set `status = 'FAILED'` dan naikkan metrik alert.

---

## 4. Scheduled (Repeatable) Jobs (`apps/scheduler/src/cron.ts`)

| Job Name | Queue | Schedule / Interval | Tanggung Jawab |
| :--- | :--- | :--- | :--- |
| `admit-batch` | `queue-admission` | Setiap `10 detik` | Mempromosikan pengguna `WAITING` → `ADMITTED` untuk semua event berstatus `ON_SALE` dengan `waiting_room_enabled = true`. |
| `expire-admissions` | `queue-admission` | Setiap `30 detik` | Menandai `queue_admissions` dengan `status = 'ACTIVE' AND expires_at <= NOW()` menjadi `EXPIRED`, `token_encrypted = NULL`, dan `queue_entries.status = 'EXPIRED'`. |
| `cleanup-expired-reservations` | `reservation-lifecycle` | Setiap `15 detik` | Safety net sweep untuk melepaskan reservasi kedaluwarsa (`10_CONCURRENCY.md` Bagian 4.2). |
| `notify-expiring-reservations` | `reservation-lifecycle` | Setiap `30 detik` | Mencari reservasi `ACTIVE`/`CHECKOUT_IN_PROGRESS` yang `expires_at <= NOW() + INTERVAL '2 minutes'` dan `expiring_notified_at IS NULL`, menandai `expiring_notified_at = NOW()`, dan menulis outbox `reservation.expiring`. |
| `cleanup-idempotency-keys` | `maintenance` | Harian (`03:00 UTC`) | `DELETE FROM idempotency_keys WHERE expires_at < NOW()`. |
| `cleanup-old-outbox` | `maintenance` | Harian (`03:15 UTC`) | `DELETE FROM outbox_events WHERE status = 'PUBLISHED' AND published_at < NOW() - INTERVAL '7 days'`. |
| `cleanup-expired-sessions` | `maintenance` | Harian (`03:30 UTC`) | `DELETE FROM sessions WHERE expires_at < NOW() OR revoked_at < NOW() - INTERVAL '7 days'`. |

---

## 5. Job Payload Schemas (Zod Contracts)

Seluruh payload job wajib divalidasi dengan Zod sebelum dieksekusi oleh worker:

```typescript
// issue-tickets
export const IssueTicketsPayloadSchema = z.object({
  orderId: z.string().uuid(),
  eventId: z.string().uuid(),
  userId: z.string().uuid(),
  correlationId: z.string(),
});

// expire-reservation
export const ExpireReservationPayloadSchema = z.object({
  reservationId: z.string().uuid(),
  eventId: z.string().uuid(),
  userId: z.string().uuid(),
  correlationId: z.string(),
});

// dispatch-notification
export const DispatchNotificationPayloadSchema = z.object({
  eventType: z.enum(['QUEUE_ADMITTED', 'RESERVATION_EXPIRING', 'RESERVATION_EXPIRED', 'PAYMENT_SUCCEEDED', 'PAYMENT_FAILED', 'TICKET_ISSUED']),
  userId: z.string().uuid(),
  dedupeKey: z.string().min(1),
  data: z.record(z.unknown()),
  correlationId: z.string(),
});

// send-web-push
export const SendWebPushPayloadSchema = z.object({
  notificationId: z.string().uuid(),
  subscriptionId: z.string().uuid(),
  userId: z.string().uuid(),
  title: z.string(),
  body: z.string(),
  actionUrl: z.string(),
  correlationId: z.string(),
});

// send-email
export const SendEmailPayloadSchema = z.object({
  notificationId: z.string().uuid(),
  userId: z.string().uuid(),
  toEmail: z.string().email(),
  templateName: z.string(),
  templateData: z.record(z.unknown()),
  correlationId: z.string(),
});
```

---

## 6. Job Dependencies & Execution Order

```mermaid
flowchart LR
    A["admit-batch"] -->|"outbox: queue.admitted"| B["dispatch-notification"]
    C["POST /reservations"] -->|"outbox: reservation.created"| D["expire-reservation (delayed)"]
    E["POST /payments/simulate (SUCCEEDED)"] -->|"outbox: order.paid"| F["issue-tickets"]
    E -->|"outbox: order.paid"| B
    F -->|"outbox: ticket.issued"| B
    B --> G["send-web-push (per subscription)"]
    B --> H["send-email"]
```

---

## 7. Dead-Letter Strategy & Graceful Shutdown

1. **Dead-Letter Handling:**
   - Setiap worker memasang listener `worker.on('failed', async (job, err) => ...)`.
   - Jika `job && job.attemptsMade >= (job.opts.attempts ?? 1)`:
     - Enqueue ringkasan job (`originalQueue`, `originalJobName`, `originalJobId`, `payload`, `errorMessage`, `stack`, `failedAt`) ke `dead-letter-queue`.
     - Increment counter Prometheus `ticketrush_dlq_jobs_total{queue, job_name}`.
     - Log level `error` dengan `correlationId`.
2. **Graceful Shutdown (`SIGTERM` / `SIGINT`):**
   - Panggil `await Promise.all(workers.map(w => w.close()))` (BullMQ menunggu job aktif selesai, tidak mengambil job baru).
   - Batas waktu tunggu: `25 detik` (cocok dengan `stop_grace_period: 30s` di Docker Compose).
   - Tutup koneksi Redis, tutup PostgreSQL pool, dan hentikan HTTP metrics server sebelum `process.exit(0)`.
