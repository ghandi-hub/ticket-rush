# 14 — Security Specification: TicketRush

> **Document ID:** DOC-14  
> **Version:** 1.0.0  
> **Status:** Approved for Implementation  
> **Related Docs:** `ADR-005`, `ADR-009`, `05_DATABASE.md`, `06_API_SPEC.md`, `18_DEPLOYMENT.md`  

---

## 1. Authentication Strategy (Single Chosen Strategy)

Sesuai `ADR-009`, TicketRush menggunakan **Opaque Session Cookie** tersimpan di PostgreSQL (`sessions`) dengan cache Redis (`sess:<sha256>`):
- **Token Generation:** `crypto.randomBytes(32).toString('hex')` (256-bit entropy).
- **Storage:** Hanya `SHA-256(rawToken)` yang disimpan di `sessions.token_hash` dan key Redis.
- **Cookie Flags:** `Name: tr_session`, `HttpOnly: true`, `SameSite: Lax`, `Path: /`, `Secure: true` (aktif otomatis saat `NODE_ENV=production` / di belakang Cloudflare Tunnel HTTPS), `Max-Age: 604800` (7 hari).
- **Session Sliding & Revocation:** Jika sisa masa berlaku sesi `< 24 jam`, perpanjang `expires_at` +7 hari. Saat logout atau penonaktifan akun, isi `revoked_at = NOW()` dan hapus key Redis `sess:<hash>` secara instan.

## 2. Password Hashing

- **Algorithm:** `Argon2id` menggunakan pustaka `@node-rs/argon2`.
- **Parameters:** `memoryCost: 65536` (64 MiB), `timeCost: 3`, `parallelism: 1`, `outputLen: 32`.
- **Timing Attack Prevention:** Pada `POST /api/v1/auth/login`, jika email tidak ditemukan, tetap lakukan dummy verify terhadap hash statis sebelum mengembalikan `401 UNAUTHORIZED` dengan pesan generik `"Invalid email or password"`.

## 3. Authorization & Ownership Enforcement

- **RBAC Middleware (`requireAuth`, `requireRole('ADMIN')`):** Diterapkan sebagai Fastify `preHandler` pada setiap rute terproteksi.
- **IDOR Prevention (Resource Ownership):** Setiap endpoint resource pengguna (`GET/DELETE /reservations/:id`, `GET/POST /orders/:id*`, `GET /tickets/:id*`, `PATCH /notifications/:id/read`) **WAJIB** memverifikasi `resource.userId === req.user.id || req.user.role === 'ADMIN'`. Jika bukan pemilik, kembalikan `403 FORBIDDEN` (atau `404 NOT_FOUND` agar tidak membocorkan eksistensi ID).

## 4. Web Vulnerabilities Protection

| Ancaman | Mitigasi Implementatif Wajib |
| :--- | :--- |
| **CSRF** | 1. Cookie memakai `SameSite=Lax`.<br>2. Middleware CSRF pada `apps/api` memeriksa seluruh request `POST/PUT/PATCH/DELETE`: header `X-Requested-With` wajib bernilai tepat `'TicketRush'`, dan jika header `Origin` ada, nilainya wajib cocok dengan whitelist `ALLOWED_ORIGINS`. |
| **XSS** | 1. Cookie sesi `HttpOnly` (tidak terbaca JS).<br>2. Svelte 5 auto-escaping (dilarang menggunakan `{@html ...}` untuk input user).<br>3. Header `Content-Security-Policy` di Nginx (`default-src 'self'; script-src 'self'; img-src 'self' data: https:; connect-src 'self' wss:`). |
| **SQL Injection** | Seluruh query menggunakan Drizzle ORM *parameterized queries*. Dilarang keras menggunakan `sql.raw()` dengan input pengguna. |
| **Input Validation** | Seluruh `params`, `querystring`, dan `body` divalidasi ketat dengan skema `Zod` (unknown keys di-strip). Batas payload Fastify `bodyLimit: 1048576` (1 MB). |
| **CORS** | `@fastify/cors` dengan `origin: ALLOWED_ORIGINS.split(',')`, `credentials: true`, metode terbatas pada `GET, POST, PUT, PATCH, DELETE, OPTIONS`. |

## 5. Queue Manipulation & Admission Token Protection

1. **Anti-Multi-Queue:** Partial unique index `idx_queue_active_user_event` mencegah 1 akun mengambil lebih dari 1 nomor antrean pada event yang sama.
2. **Anti-Queue-Bypass:** Endpoint `POST /api/v1/reservations` selalu mengecek `event.waiting_room_enabled` dari PostgreSQL (tidak pernah percaya flag dari klien) dan memverifikasi `X-Admission-Token` pada tabel `queue_admissions`.
3. **Anti-Token-Sharing & Anti-Reuse:**
   - Token terikat pada `user_id` sesi aktif dan `event_id` tujuan.
   - Token mentah disimpan sementara dalam bentuk terenkripsi `AES-256-GCM` (`ADMISSION_ENCRYPTION_KEY`) hanya selama `status = 'ACTIVE'`, dan segera dihapus (`NULL`) ketika `CONSUMED`, `EXPIRED`, atau `REVOKED`.
   - Verifikasi hash menggunakan perbandingan konstan (`crypto.timingSafeEqual`).
4. **Rate Limiting & Abuse Prevention:** Diterapkan dua lapis: Nginx `limit_req_zone` (proteksi flood IP di edge) dan `@fastify/rate-limit` berbasis Redis per `userId`/`IP` (`06_API_SPEC.md` Bagian 1.5).

## 6. Security Headers (Nginx & Fastify `@fastify/helmet`)

Wajib dikirim pada seluruh respons HTTP:
- `X-Content-Type-Options: nosniff`
- `X-Frame-Options: DENY`
- `Referrer-Policy: strict-origin-when-cross-origin`
- `Permissions-Policy: camera=(), microphone=(), geolocation=()`
- `Strict-Transport-Security: max-age=31536000; includeSubDomains` (diaktifkan pada production HTTPS via Cloudflare Tunnel)

## 7. Secrets Management & Logging Hygiene

- Seluruh secret (`DATABASE_URL`, `REDIS_PASSWORD`, `ADMISSION_ENCRYPTION_KEY` 32-byte hex, `TICKET_SIGNING_SECRET` 32-byte hex, `VAPID_PRIVATE_KEY`, `SMTP_PASS`, `CLOUDFLARE_TUNNEL_TOKEN`, `GRAFANA_ADMIN_PASSWORD`) dimuat dari file `.env` di server (permission `chmod 600 .env`) dan **dilarang** di-commit ke Git (`.gitignore` wajib memuat `.env`, `.env.*` kecuali `.env.example`).
- **Pino Log Redaction:** Konfigurasi `redact` wajib menyensor `req.headers.cookie`, `req.headers['x-admission-token']`, `req.body.password`, `*.token`, dan `*.passwordHash`.

## 8. Audit Logging

Seluruh operasi administratif (`/api/v1/admin/*` dan `POST /api/v1/payments/:id/refund-simulate`) wajib memanggil `writeAuditLog(tx, ...)` dalam transaksi DB yang sama, merekam `actor_user_id`, `action`, `entity_type`, `entity_id`, `before_state`, `after_state`, `request_id`, dan `ip_address`.
