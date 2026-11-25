# ADR-002: PostgreSQL 16 sebagai Single Source of Truth

- **Status:** Accepted
- **Date:** 2026-11-25
- **Deciders:** Database Architect, Principal Software Architect
- **Related Docs:** `05_DATABASE.md`, `10_CONCURRENCY.md`

## Context
Pada skenario *ticket war*, integritas inventori (*zero overselling*, *zero double booking*) dan ketahanan data transaksi (*durability*) adalah syarat mutlak. Beberapa sistem mengandalkan Redis untuk menyimpan stok tiket secara penuh, namun Redis bersifat *in-memory* dan tidak menyediakan jaminan ACID relasional penuh saat terjadi *crash* atau sinkronisasi ulang.

## Decision
Menetapkan **PostgreSQL 16** (diakses via **Drizzle ORM**) sebagai **satu-satunya Source of Truth** untuk seluruh state bisnis kritis: pengguna, sesi, event, kategori tiket, kursi, entri antrean, admission, reservasi, order, pembayaran, e-ticket, kunci idempotency, outbox events, notifikasi in-app, dan audit log.

## Alternatives Considered
1. **Redis sebagai Source of Truth Inventori (Lua Script decrement + async sync ke DB):**
   - *Ditolak:* Jika Redis restart atau AOF kehilangan 1 detik terakhir, stok di Redis dan pesanan di PostgreSQL dapat mengalami *drift* yang menyebabkan *overselling* atau kursi hilang (*ghost locks*).
2. **NoSQL (MongoDB):**
   - *Ditolak:* Kurang ideal untuk relasi ketat, *foreign key*, *partial unique index*, dan *row-level locking* multi-tabel seperti kursi + reservasi + order.

## Consequences
- **Positif:** Jaminan ACID penuh; kendala integritas (`CHECK`, `UNIQUE`, `FOREIGN KEY`) ditegakkan langsung di engine database; pemulihan pasca-crash Redis 100% aman.
- **Negatif:** Throughput tulis mentah dibatasi oleh PostgreSQL pada *home server*, sehingga wajib dikombinasikan dengan Virtual Waiting Room (`ADR-005`) untuk membatasi jumlah pembeli aktif yang melakukan transaksi simultan.

## Implementation Requirements
1. Seluruh perubahan inventori, kursi, reservasi, order, pembayaran, dan tiket wajib dieksekusi di dalam transaksi PostgreSQL (`db.transaction()`).
2. Redis hanya boleh digunakan untuk *read-through cache*, BullMQ, Socket.IO pub/sub, rate limiting, dan *advisory coordination*.
3. Setiap tabel inventori wajib memiliki `CHECK` constraint (mis. `available_quantity >= 0`).
