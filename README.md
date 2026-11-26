# TicketRush

Simulasi sistem ticketing konkurensi tinggi: virtual waiting room, seat locking,
payment simulation, dan e-ticket dengan QR bertanda tangan.

Monorepo **Modular Monolith** dengan empat proses:

| App | Port | Peran |
| --- | --- | --- |
| `apps/web` | 3000 | SvelteKit 2 + Svelte 5 (adapter-node) |
| `apps/api` | 4000 | Fastify 5 REST API |
| `apps/worker` | 9102 | BullMQ worker + metrics/health |
| `apps/scheduler` | 9101 | BullMQ repeatable jobs + metrics/health |

Paket bersama: `packages/db` (Drizzle + PostgreSQL 16), `packages/shared`
(kontrak, kripto, metrics), `packages/queue` (BullMQ), `packages/notifications`.

---

## 1. Menjalankan di lokal (development)

```bash
pnpm install
docker compose -f docker-compose.dev.yml up -d   # PostgreSQL :5433, Redis :6379, Mailpit :8025
pnpm --filter @ticketrush/db migrate             # 6 migrasi SQL, idempoten
pnpm --filter @ticketrush/db seed                # admin + event demo (idempoten)
pnpm build
```

Jalankan tiap proses di terminal terpisah:

```bash
pnpm --filter @ticketrush/api dev                # :4000
pnpm --filter @ticketrush/worker dev             # :9102
pnpm --filter @ticketrush/scheduler dev          # :9101
pnpm --filter @ticketrush/web dev                # :5173
```

Buka `http://localhost:5173`. Akun seed:

- Admin: `admin@ticketrush.local`
- User: `user1@ticketrush.local`

> Gunakan `localhost`, bukan `127.0.0.1`: cookie sesi `SameSite=Lax` tidak
> terkirim lintas site.

---

## 2. Deployment produksi (Docker Compose)

Target: 4 vCPU / 8 GB RAM. Budget konsumsi terukur pada stack lengkap
(api, worker, scheduler, web, nginx, postgres, redis, prometheus, grafana,
exporter, mailpit) sekitar **650 MB RAM idle**.

### 2.0 Alternate: rootless Podman

Kalau host memakai Podman rootless, pakai override yang sudah disediakan:

```bash
cp .env.production.example .env.podman && chmod 600 .env.podman
# isi placeholder, lalu:
infra/scripts/podman-up.sh          # build + up, port 9080
infra/scripts/podman-up.sh ps
infra/scripts/podman-up.sh down
```

Dua perbedaan yang ditangani override ini:

- **Port 80 tidak bisa di-bind** oleh user rootless (`ip_unprivileged_port_start=1024`),
  jadi nginx dipublikasikan di `9080`. Ubah `PUBLIC_APP_URL` dan
  `ALLOWED_ORIGINS` di `.env.podman` sesuai.
- **DNS container berbeda**: Podman memakai `10.89.0.1`, Docker `127.0.0.11`.
  `nginx.podman.conf` dibuat otomatis dari `nginx.conf` saat skrip dijalankan.

Image dibangun dengan `podman build` langsung, karena provider `docker compose`
akan memanggil buildkit yang bentrok dengan shim buildx milik Podman.

### 2.0.1 Cloudflare Tunnel

Dua hostname, dua origin:

| Publik | Target lokal | Isi |
| --- | --- | --- |
| `https://ticket.codexlab.my.id` | `http://localhost:9080` | web + `/api/` + `/grafana/` via nginx |
| `https://apiticket.codexlab.my.id` | `http://localhost:4000` | API langsung (klien mobile/integrasi) |

`ALLOWED_ORIGINS` di `.env.podman` harus memuat kedua origin:

```env
PUBLIC_APP_URL=https://ticket.codexlab.my.id
ALLOWED_ORIGINS=https://ticket.codexlab.my.id,https://apiticket.codexlab.my.id
```

Catatan:

- Web produksi memakai path relatif `/api/v1` (same-origin), jadi domain web
  bisa diganti tanpa rebuild. `VITE_API_BASE` hanya perlu diisi kalau web
  memanggil API dari host lain.
- TLS berakhir di Cloudflare; nginx menerima HTTP biasa. `trustProxy` API sudah
  aktif sehingga cookie `Secure` dan rate limit per-IP bekerja.
- **Port 4000 tidak boleh dipakai proses lain.** Tunnel `apiticket.*` mengarah
  ke `localhost:4000`, jadi API produksi (container Podman) yang harus menempati
  port itu, bukan dev server `tsx`.

### 2.1 Persiapan

```bash
cp .env.production.example .env
chmod 600 .env
# Isi setiap <placeholder>:
#   openssl rand -hex 32            -> ADMISSION_ENCRYPTION_KEY, TICKET_QR_HMAC_KEY
#   openssl rand -base64 24         -> POSTGRES_PASSWORD, REDIS_PASSWORD
#   npx web-push generate-vapid-keys -> VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY
```

Variabel wajib: `PUBLIC_APP_URL`, `ALLOWED_ORIGINS`, `POSTGRES_*`,
`REDIS_PASSWORD`, `ADMISSION_ENCRYPTION_KEY`, `TICKET_QR_HMAC_KEY`,
`VAPID_*`, `SMTP_*`, `GRAFANA_ADMIN_*`.

### 2.2 Build dan nyalakan

```bash
docker compose build
docker compose up -d
docker compose ps          # semua service harus healthy
```

Urutan start diatur oleh health check: `postgres`/`redis` → `api`, `worker`,
`scheduler` → `web` → `nginx`. Nginx mendengarkan `:80` dan merutekan:

- `/` → web
- `/api/` → api (rate limit 30 r/s per IP, burst 60)
- `/health/` → api health probe
- `/grafana/` → grafana (sub-path)
- `/metrics` → 403 (hanya Prometheus internal yang scrape langsung)

### 2.3 Migrasi dan seed (sekali, setelah `api` healthy)

```bash
docker compose exec -T api node packages/db/dist/migrate.js
docker compose exec -T api node packages/db/dist/seed.js
```

Keduanya idempoten, jadi aman diulang. `migrate` mencatat tiap file di
`drizzle.applied_migrations` dan melewati yang sudah jalan.

### 2.4 Update dan rollback

```bash
git pull
docker compose build
docker compose up -d          # recreate hanya container yang image-nya berubah
```

Rollback: `docker compose down` lalu checkout tag sebelumnya dan build ulang.
Volume `pg_data`/`redis_data` tidak terhapus oleh `down` (jangan pakai `-v`).

---

## 3. Backup dan restore

```bash
# Manual
TICKETRUSH_BACKUP_DIR=/var/backups/ticketrush infra/scripts/backup-db.sh

# Cron harian 02:00
0 2 * * * /srv/ticketrush/infra/scripts/backup-db.sh >> /var/log/ticketrush-backup.log 2>&1
```

Skrip menulis dump `pg_<timestamp>.dump` (format custom), memverifikasi dengan
`pg_restore -l`, lalu menghapus dump lebih tua dari 14 hari. Kredensial dibaca
dari environment container, jadi host tidak menyimpan password DB.

Restore:

```bash
docker compose stop api worker scheduler web
docker compose exec -T postgres pg_restore -U "$POSTGRES_USER" -d "$POSTGRES_DB" \
  --clean --if-exists < /var/backups/ticketrush/pg_YYYYMMDD_HHMMSS.dump
docker compose start api worker scheduler web
```

---

## 4. Observability

- `/metrics` (Prometheus text) di api `:4000`, worker `:9102`, scheduler `:9101`.
- Prometheus scrape kelima target (`api`, `worker`, `scheduler`,
  `postgres-exporter`, `redis-exporter`), retensi 14 hari.
- Grafana di `https://<domain>/grafana/` dengan dua dashboard terprovisi:
  **TicketRush Overview** dan **TicketRush Infra & Workers**.
- 7 alert rule di `infra/prometheus/alert_rules.yml` (error rate, latency p95,
  queue backlog, outbox lag, worker down, disk, 5xx).

---

## 5. Test

```bash
pnpm test                     # unit test semua paket
pnpm typecheck                # TypeScript strict, seluruh workspace
pnpm test:concurrency         # 10 test konkurensi terhadap stack dev yang jalan
pnpm test:e2e                 # Playwright: alur beli end-to-end
pnpm test:load:seed 500       # seed 500 user + event untuk k6
pnpm test:load:verify         # invariants pasca-load + laporan Markdown
```

Load scenario k6: `tests/load/scenario-{100,1000,10000}vu.js`.
Hasil terakhir: `tests/load/reports/LOAD_TEST_RESULTS.md`.

---

## 6. Struktur

```
apps/{web,api,worker,scheduler}
packages/{db,shared,queue,notifications}
infra/
  docker/{api,web}.Dockerfile
  nginx/nginx.conf
  prometheus/{prometheus.yml,alert_rules.yml}
  grafana/{provisioning,dashboards}
  scripts/backup-db.sh
tests/{concurrency,e2e,load}
docs/                    # spesifikasi produk, arsitektur, API, keamanan
```

Dokumentasi lengkap ada di `docs/`; status implementasi per milestone di
`docs/PROJECT_STATUS.md`.
