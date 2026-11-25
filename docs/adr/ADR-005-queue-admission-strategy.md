# ADR-005: Persisten FIFO Virtual Waiting Room & Token-Bound Admission

- **Status:** Accepted
- **Date:** 2026-11-25
- **Deciders:** Principal Software Architect, Senior Backend Engineer
- **Related Docs:** `05_DATABASE.md`, `08_STATE_MACHINES.md`, `10_CONCURRENCY.md`, `14_SECURITY.md`

## Context
Pengguna harus masuk antrean secara adil (FIFO), dapat menutup browser tanpa kehilangan posisi, tidak dapat melewati antrean (*queue bypass*) dengan memanggil API reservasi secara langsung, dan *admission token* tidak boleh dipakai ulang atau dipindahkan ke pengguna lain.

## Decision
1. **Persistensi Antrean di PostgreSQL:** Setiap pengguna yang bergabung ke antrean event dicatat di tabel `queue_entries` dengan `UNIQUE (event_id, user_id)` (parsial untuk status aktif) dan `queue_number` monotonik yang dihasilkan secara atomik per event menggunakan `events.last_queue_number` (`UPDATE events SET last_queue_number = last_queue_number + 1 ... RETURNING last_queue_number`).
2. **Read Acceleration di Redis:** Status ringkas antrean event (`admitted_seq`, `total_waiting`) di-cache di Redis (TTL 3 detik) untuk melayani polling/Socket.IO tanpa membebani PostgreSQL.
3. **Batch Admission via Scheduler + Worker:** Setiap `10 detik`, job `admit-batch` menghitung kapasitas slot admission (`min(batch_size_from_rate, max_active_admissions - current_active_admissions)`), mengunci `N` baris teratas berstatus `WAITING` (`ORDER BY queue_number ASC FOR UPDATE SKIP LOCKED`), mengubah status ke `ADMITTED`, dan membuat `queue_admissions` dengan token acak 256-bit (disimpan sebagai SHA-256 hash) berdurasi `admission_window_seconds`.
4. **Anti-Bypass & Anti-Reuse:** Endpoint `POST /api/v1/reservations` memverifikasi header `X-Admission-Token` terhadap `queue_admissions` (`token_hash`, `user_id`, `event_id`, `status = 'ACTIVE'`, `expires_at > NOW()`). Ketika order berhasil dibayar (`PAID`), `queue_admissions.status` diubah menjadi `CONSUMED` sehingga token tidak dapat digunakan kembali.

## Alternatives Considered
1. **Antrean murni di Redis Sorted Set (`ZADD`):**
   - *Ditolak:* Jika Redis restart tanpa sinkronisasi penuh, posisi antrean pengguna hilang.
2. **Client-side / Cookie-only Queue Position:**
   - *Ditolak:* Mudah dipalsukan oleh klien untuk melakukan *queue bypass*.

## Consequences
- **Positif:** Posisi antrean 100% tahan *disconnect* dan *restart*; urutan FIFO dijamin oleh database; *queue bypass* dan *token reuse* dicegah secara kriptografis dan transaksional.
- **Negatif:** Operasi `join` memerlukan 1 update ringan pada baris `events` (sangat cepat karena hanya increment integer dan insert 1 baris).

## Implementation Requirements
1. Raw `admission_token` hanya dikirimkan saat pengguna mengambil status `ADMITTED` (disimpan terenkripsi AES-256-GCM sementara di kolom `token_encrypted` pada `queue_admissions` agar user yang *reconnect* tetap dapat memperoleh tokennya selama masih `ACTIVE`, lalu dihapus/`NULL` saat `CONSUMED`/`EXPIRED`/`REVOKED`).
2. Verifikasi token pada endpoint reservasi menggunakan pencocokan `token_hash = SHA256(X-Admission-Token)` dengan `timingSafeEqual`.
