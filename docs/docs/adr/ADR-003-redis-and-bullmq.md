# ADR-003: Redis 7 dan BullMQ 5 untuk Cache, Queue, dan Koordinasi

- **Status:** Accepted
- **Date:** 2026-11-25
- **Deciders:** Principal Software Architect, Senior Backend Engineer
- **Related Docs:** `03_TDD.md`, `11_ASYNC_JOBS.md`, `18_DEPLOYMENT.md`

## Context
TicketRush membutuhkan antrean pekerjaan asinkron (*background jobs*) untuk penerbitan e-ticket, pengiriman notifikasi, promosi antrean, dan pembersihan reservasi kedaluwarsa, sekaligus membutuhkan lapisan cache cepat untuk polling waiting room, rate limiting, dan pub/sub Socket.IO.

## Decision
Menggunakan **Redis 7** dengan persistensi AOF (`appendonly yes`, `appendfsync everysec`) dan **BullMQ 5** sebagai sistem antrean pekerjaan asinkron, ditambah `@socket.io/redis-adapter` untuk real-time broadcast dan `@fastify/rate-limit` Redis store.

## Alternatives Considered
1. **RabbitMQ / Apache Kafka:**
   - *Ditolak:* Konsumsi RAM dan kompleksitas konfigurasi terlalu berat untuk *home server* 8 GB RAM; BullMQ di atas Redis sudah menyediakan *delayed jobs*, *repeatable jobs*, *exponential backoff*, dan *concurrency control* dengan footprint ringan.
2. **PostgreSQL-only Queue (pg-boss):**
   - *Ditolak:* Menambah beban polling dan *vacuum bloat* ke PostgreSQL yang sudah sibuk menangani transaksi tiket; Redis tetap dibutuhkan untuk cache waiting room dan Socket.IO adapter.

## Consequences
- **Positif:** Footprint memori kecil (`<= 512 MB` limit container), dukungan native TypeScript, fitur *delayed/repeatable jobs*, dan dapat dipantau melalui Prometheus.
- **Negatif:** Kebijakan `maxmemory-policy` untuk BullMQ wajib `noeviction` agar data job tidak terhapus paksa oleh Redis saat memori penuh.

## Implementation Requirements
1. Konfigurasi Redis wajib menggunakan `--appendonly yes --appendfsync everysec --maxmemory-policy noeviction`.
2. Semua key non-BullMQ (cache status antrean, cache sesi, rate limit) wajib memiliki **TTL eksplisit** agar tidak menyebabkan kehabisan memori.
3. Koneksi Redis untuk BullMQ wajib menyetel `maxRetriesPerRequest: null` sesuai syarat BullMQ 5.
