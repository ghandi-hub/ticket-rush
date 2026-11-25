# ADR-004: Pessimistic Row-Level Locking untuk Seat & Inventory Locking

- **Status:** Accepted
- **Date:** 2026-11-25
- **Deciders:** Database Architect, Senior Backend Engineer
- **Related Docs:** `05_DATABASE.md`, `10_CONCURRENCY.md`

## Context
Saat puluhan hingga ratusan pengguna memilih kursi yang sama atau memperebutkan sisa kuota kategori yang hampir habis secara bersamaan, strategi *locking* yang salah dapat memicu *overselling*, *double booking*, *deadlock*, atau *retry storm*.

## Decision
Menggunakan **Pessimistic Row-Level Locking** di PostgreSQL (`SELECT ... FOR UPDATE`) dengan isolation level **`READ COMMITTED`**, dipadukan dengan:
1. **Deterministic Lock Ordering:** Seluruh `seat_id` yang diminta wajib diurutkan secara menaik (`ORDER BY id ASC`) sebelum dikunci untuk mencegah *deadlock*.
2. **Lock Timeout:** `SET LOCAL lock_timeout = '3000ms'` di awal transaksi agar request tidak menggantung selamanya.
3. **Database-level Guardrails:** `CHECK (available_quantity >= 0)` pada `ticket_categories` dan *partial unique index* pada `reservation_items` (untuk reservasi aktif) sebagai pertahanan berlapis (*defense-in-depth*).

## Alternatives Considered
1. **Optimistic Locking (kolom `version` + retry di aplikasi):**
   - *Ditolak sebagai mekanisme utama:* Pada *high contention* (mis. 100 orang memperebutkan 1 kategori *General Admission* yang sama), optimistic locking menyebabkan tingkat kegagalan & *retry storm* sangat tinggi.
2. **Serializable Isolation Level:**
   - *Ditolak:* Menghasilkan banyak error `40001 serialization_failure` di bawah konkurensi tinggi dan memaksa logika *retry* kompleks pada seluruh jalur transaksi.
3. **Redis Distributed Lock (Redlock) tanpa DB lock:**
   - *Ditolak:* Rentan terhadap *clock drift*, GC pause, dan tidak menjamin konsistensi jika terjadi kegagalan Redis.

## Consequences
- **Positif:** Deterministik, bebas *overselling* dan *double booking*, tidak ada *retry storm*, dan sangat mudah diuji dengan Vitest concurrency tests.
- **Negatif:** Transaksi harus dijaga tetap sangat singkat (`< 50 ms`) dan tidak boleh melakukan panggilan I/O eksternal (HTTP/SMTP/Web Push) di dalam blok transaksi.

## Implementation Requirements
1. Untuk kategori `SEATED`: kunci baris di `seats` dengan `SELECT id, status, category_id FROM seats WHERE id = ANY($1) ORDER BY id ASC FOR UPDATE`. Verifikasi semua baris berstatus `AVAILABLE`.
2. Untuk kategori `GENERAL_ADMISSION`: kunci baris di `ticket_categories` dengan `SELECT id, available_quantity FROM ticket_categories WHERE id = $1 FOR UPDATE`, lalu verifikasi `available_quantity >= quantity`.
3. Dilarang memanggil layanan jaringan eksternal di dalam `db.transaction()`.
