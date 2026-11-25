# ADR-007: Strategi Idempotency Berbasis PostgreSQL & Payload Fingerprint

- **Status:** Accepted
- **Date:** 2026-11-25
- **Deciders:** Principal Software Architect, Database Architect
- **Related Docs:** `05_DATABASE.md`, `06_API_SPEC.md`, `10_CONCURRENCY.md`

## Context
Pada kondisi jaringan tidak stabil atau pengguna yang menekan tombol berulang kali (*double click*), permintaan mutasi (`queue/join`, `reservations`, `orders/checkout`, `payments/simulate`) dapat terkirim berkali-kali secara berurutan maupun paralel. Tanpa mekanisme idempotency yang ketat, sistem dapat membuat reservasi ganda, order ganda, atau memproses pembayaran dua kali.

## Decision
Menerapkan mekanisme **Idempotency** dua lapis:
1. **HTTP API Level (`idempotency_keys` table):**
   - Klien wajib mengirim header `Idempotency-Key` (format UUID v4) pada semua endpoint mutasi kritis.
   - Server menghitung `request_hash = SHA-256(canonical_json(method + path + body))`.
   - Server menyisipkan baris baru ke `idempotency_keys` dengan `UNIQUE (user_id, scope, idempotency_key)` dalam status `IN_PROGRESS`.
   - Jika key sudah ada:
     - `request_hash` berbeda → `422 Unprocessable Entity` (`IDEMPOTENCY_PAYLOAD_MISMATCH`).
     - `status = IN_PROGRESS` → `409 Conflict` (`IDEMPOTENCY_CONFLICT`, klien boleh retry setelah delay singkat).
     - `status = COMPLETED` → langsung mengembalikan `response_status` dan `response_body` tersimpan tanpa menjalankan ulang logika bisnis.
   - Masa berlaku key (`expires_at`): `24 jam`.
2. **Background Job & Database Level:**
   - Setiap worker menggunakan *deterministic BullMQ `jobId`* serta constraint DB unik (mis. `UNIQUE (order_id, seat_id)` / `UNIQUE (order_id, item_index)` pada `tickets`, `UNIQUE (outbox_event_id)` atau state guard `WHERE status = 'PAID'`) sehingga eksekusi ulang job aman 100%.

## Alternatives Considered
1. **Idempotency hanya di Redis (`SET NX EX`):**
   - *Ditolak:* Jika Redis restart, kunci idempotency hilang dan request *retry* dapat menciptakan transaksi ganda di PostgreSQL.

## Consequences
- **Positif:** Tahan *retry* paralel, tahan restart Redis, dan tercatat konsisten di PostgreSQL.
- **Negatif:** Menambah 1 *insert/update* ringan pada tabel `idempotency_keys` per request mutasi.

## Implementation Requirements
1. Insert kunci idempotency dan pembaruan hasil (`COMPLETED` + `response_body`) wajib mengikuti algoritma pada `10_CONCURRENCY.md` Bagian 5.
2. Kunci yang gagal dengan error `5xx` (unhandled exception) wajib dihapus atau ditandai `FAILED` agar klien dapat melakukan retry dengan key yang sama.
3. Job `cleanup-idempotency-keys` berjalan harian untuk menghapus baris dengan `expires_at < NOW()`.
