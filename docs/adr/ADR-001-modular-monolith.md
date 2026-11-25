# ADR-001: Modular Monolith dengan 4 Proses Runtime Terpisah

- **Status:** Accepted
- **Date:** 2026-11-25
- **Deciders:** Principal Software Architect
- **Related Docs:** `03_TDD.md`, `18_DEPLOYMENT.md`, `19_IMPLEMENTATION_PLAN.md`

## Context
TicketRush membutuhkan arsitektur yang mampu menangani trafik tinggi (*high-concurrency*) sekaligus dijalankan pada *home server* Ubuntu dengan keterbatasan resource (`4 vCPU`, `8 GB RAM`) dan diimplementasikan oleh AI Coding Agent tanpa kompleksitas operasional berlebih.

## Decision
Menggunakan arsitektur **Modular Monolith** di dalam satu monorepo (`pnpm` + `Turborepo`) dengan **satu database PostgreSQL**, namun memisahkan eksekusi runtime menjadi **4 proses/container terpisah**:
1. `apps/web` (SvelteKit 2 + Svelte 5)
2. `apps/api` (Fastify 5 + Socket.IO)
3. `apps/worker` (BullMQ Workers)
4. `apps/scheduler` (Outbox Relay + Repeatable Job Scheduler)

## Alternatives Considered
1. **Microservices (terpisah per domain: Auth Service, Queue Service, Order Service, Ticket Service):**
   - *Ditolak:* Menambah overhead jaringan, *distributed transactions* (Saga kompleks), overhead RAM container pada *home server*, dan meningkatkan risiko inkonsistensi implementasi oleh AI Coding Agent.
2. **Single-Process Monolith (API + Worker + Scheduler dalam 1 proses Node.js):**
   - *Ditolak:* Beban *background job* (seperti pengiriman email/push atau batch admission) dapat memblokir event loop API dan menyulitkan isolasi metrik serta *scaling* worker.

## Consequences
- **Positif:** Transaksi ACID lintas modul (mis. `reservations` + `seats` + `orders` + `outbox_events`) dapat dieksekusi dalam satu transaksi PostgreSQL; *deployment* ringan di *home server*; tipe data TypeScript/Zod dibagikan langsung melalui `packages/shared`.
- **Negatif:** Disiplin *module boundary* harus dijaga di level kode agar tidak terjadi *spaghetti coupling*.

## Implementation Requirements
1. Kode domain pada `apps/api/src/modules/` wajib dipisahkan per folder domain (`auth`, `events`, `waiting-room`, `reservations`, `orders`, `tickets`, `notifications`, `idempotency`, `outbox`, `audit`, `monitoring`).
2. `apps/worker` dan `apps/scheduler` wajib memiliki entrypoint terpisah (`src/index.ts`) dan `Dockerfile` (atau target multi-stage build) masing-masing.
3. Dilarang menjalankan BullMQ worker atau cron loop di dalam proses `apps/api`.
