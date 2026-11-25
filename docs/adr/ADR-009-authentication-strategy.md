# ADR-009: Strategi Autentikasi Berbasis Opaque Session Cookie (PostgreSQL + Redis Cache)

- **Status:** Accepted
- **Date:** 2026-11-25
- **Deciders:** Principal Software Architect, Security Lead
- **Related Docs:** `05_DATABASE.md`, `06_API_SPEC.md`, `14_SECURITY.md`

## Context
TicketRush membutuhkan strategi autentikasi tunggal yang aman untuk SvelteKit SSR, REST API, Socket.IO, dan *load testing* `k6`, serta mendukung pencabutan sesi instan (*instant revocation* saat logout atau indikasi penyalahgunaan).

## Decision
Menggunakan **Opaque Session Token** (256-bit acak kriptografis via `crypto.randomBytes(32).toString('hex')`) yang disimpan sebagai hash **SHA-256** di tabel PostgreSQL `sessions`, di-cache di Redis (`sess:<sha256>`, TTL `300 detik`), dan dikirim ke browser melalui cookie `tr_session` (`HttpOnly; SameSite=Lax; Path=/; Secure` di production). Password di-hash menggunakan **Argon2id** (`@node-rs/argon2`).

## Alternatives Considered
1. **Stateless JWT (Access Token + Refresh Token di localStorage):**
   - *Ditolak:* `localStorage` rentan terhadap XSS; JWT stateless tidak mendukung *instant logout/revocation* tanpa daftar blokir (yang ujungnya tetap memerlukan lookup Redis/DB).
2. **JWT di HttpOnly Cookie:**
   - *Ditolak:* Tetap memerlukan mekanisme refresh rotation kompleks tanpa manfaat nyata karena sistem sudah memiliki PostgreSQL dan Redis.

## Consequences
- **Positif:** Aman dari pencurian token via XSS (`HttpOnly`); *instant session revocation* pada logout; bekerja mulus pada SvelteKit SSR (`event.cookies`), Socket.IO handshake (membaca cookie), dan `k6` (cookie jar bawaan).
- **Negatif:** Memerlukan lookup cache Redis (atau fallback PostgreSQL) per request, namun overhead `< 1 ms` pada Redis lokal.

## Implementation Requirements
1. Masa berlaku sesi default: `7 hari` (`SESSION_TTL_DAYS=7`), dengan *sliding extension* bila sisa waktu `< 24 jam`.
2. Password wajib di-hash dengan `Argon2id` (`memoryCost: 65536`, `timeCost: 3`, `parallelism: 1`).
3. Seluruh mutasi HTTP (`POST`, `PUT`, `PATCH`, `DELETE`) wajib memverifikasi header `Origin` (jika hadir) terhadap `ALLOWED_ORIGINS` dan mewajibkan header `X-Requested-With: TicketRush` untuk mitigasi CSRF.
4. Dilarang menyimpan atau mencatat nilai mentah `tr_session` di log aplikasi.
