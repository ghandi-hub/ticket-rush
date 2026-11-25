# ADR-006: Transactional Outbox Pattern untuk Konsistensi DB dan BullMQ

- **Status:** Accepted
- **Date:** 2026-11-25
- **Deciders:** Principal Software Architect, Senior Backend Engineer
- **Related Docs:** `05_DATABASE.md`, `10_CONCURRENCY.md`, `11_ASYNC_JOBS.md`

## Context
Ketika pembayaran berhasil (`orders.status = 'PAID'`) atau pengguna dipromosikan di antrean (`queue_entries.status = 'ADMITTED'`), sistem harus memperbarui PostgreSQL dan mengirim job ke BullMQ (Redis) untuk penerbitan e-ticket serta notifikasi. Jika API langsung memanggil `queue.add()` setelah `COMMIT`, *crash* di antara `COMMIT` dan `queue.add()` (atau gangguan Redis sesaat) akan menyebabkan *dual-write inconsistency*: order sudah `PAID` tetapi e-ticket tidak pernah diterbitkan.

## Decision
Menerapkan **Transactional Outbox Pattern** menggunakan tabel `outbox_events` di PostgreSQL:
1. Setiap transaksi bisnis yang memicu pekerjaan asinkron wajib menyisipkan baris ke `outbox_events` (`status = 'PENDING'`) **di dalam transaksi PostgreSQL yang sama**.
2. Proses `apps/scheduler` menjalankan *Outbox Relay Poller* setiap `500 ms` menggunakan `SELECT ... FROM outbox_events WHERE status = 'PENDING' AND next_attempt_at <= NOW() ORDER BY created_at ASC LIMIT 50 FOR UPDATE SKIP LOCKED`.
3. Relay mengirim job ke BullMQ dengan `jobId = outbox_event.id` (sehingga deduplikasi BullMQ menjamin tidak ada job ganda di queue), lalu menandai baris menjadi `PUBLISHED`.

## Alternatives Considered
1. **Direct Enqueue setelah DB Commit:**
   - *Ditolak:* Rentan kehilangan event jika Redis sedang restart atau proses API crash tepat setelah commit.
2. **Change Data Capture (Debezium + Kafka):**
   - *Ditolak:* Terlalu berat untuk *home server* 8 GB RAM dan menambah komponen infrastruktur yang tidak diperlukan.

## Consequences
- **Positif:** Jaminan *at-least-once delivery* yang 100% konsisten dengan state database; tahan terhadap restart Redis atau API.
- **Negatif:** Menambahkan latensi pengiriman event kecil (`<= 500 ms`) dan mengharuskan seluruh consumer worker bersifat **idempoten** (karena *at-least-once*).

## Implementation Requirements
1. Dilarang memanggil `bullmqQueue.add()` secara langsung dari transaksi pembayaran, admission, atau ticket issuance; seluruhnya wajib melewati `insertOutboxEvent(tx, ...)`.
2. Outbox Relay wajib mengeset `jobId` BullMQ deterministik berbasis `outbox_events.id` atau kunci domain unik (mis. `issue-tickets:${orderId}`).
3. Baris `outbox_events` berstatus `PUBLISHED` lebih dari `7 hari` dibersihkan oleh job `cleanup-old-outbox`.
