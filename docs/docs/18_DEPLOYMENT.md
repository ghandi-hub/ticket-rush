# 18 — Deployment & Infrastructure Specification: TicketRush

> **Document ID:** DOC-18  
> **Version:** 1.0.0  
> **Status:** Approved for Implementation  
> **Target Environment:** Ubuntu Server 24.04 LTS Home Server (`4 vCPU`, `8 GB RAM`, `50 GB SSD` — `ASM-01`), tanpa Public IP / tanpa Port Forwarding Router  
> **Related Docs:** `03_TDD.md`, `14_SECURITY.md`, `17_OBSERVABILITY.md`  

---

## 1. Docker Architecture & Resource Budget (Home Server)

Seluruh stack dijalankan melalui satu file `docker-compose.yml` di jaringan internal Docker (`ticketrush_net`). Total batas memori seluruh container dijaga di `~5.8 GB` agar menyisakan `>= 2 GB` untuk OS Ubuntu dan disk cache.

| Service | Image / Build | Port Internal | Memory Limit | CPU Limit | Health Check |
| :--- | :--- | :---: | :---: | :---: | :--- |
| `cloudflared` | `cloudflare/cloudflared:latest` | — | `128M` | `0.25` | `cloudflared --version` |
| `nginx` | `nginx:1.27-alpine` | `80` | `128M` | `0.50` | `wget -qO- http://127.0.0.1/nginx-health` |
| `web` | Build `apps/web` (Node 22 alpine) | `3000` | `512M` | `0.75` | `wget -qO- http://127.0.0.1:3000/` |
| `api` | Build `apps/api` (Node 22 alpine) | `4000` | `768M` | `1.25` | `wget -qO- http://127.0.0.1:4000/health/ready` |
| `worker` | Build `apps/worker` (Node 22 alpine) | `4001` | `512M` | `0.75` | `wget -qO- http://127.0.0.1:4001/health/ready` |
| `scheduler` | Build `apps/scheduler` (Node 22 alpine) | `4002` | `256M` | `0.25` | `wget -qO- http://127.0.0.1:4002/health/ready` |
| `postgres` | `postgres:16-alpine` | `5432` | `1536M` | `1.50` | `pg_isready -U $POSTGRES_USER -d $POSTGRES_DB` |
| `redis` | `redis:7-alpine` | `6379` | `512M` | `0.50` | `redis-cli -a $REDIS_PASSWORD ping` |
| `mailpit` | `axllent/mailpit:latest` | `1025`, `8025` | `128M` | `0.20` | `wget -qO- http://127.0.0.1:8025/livez` |
| `prometheus` | `prom/prometheus:latest` | `9090` | `512M` | `0.40` | `wget -qO- http://127.0.0.1:9090/-/healthy` |
| `grafana` | `grafana/grafana:latest` | `3001` | `384M` | `0.40` | `wget -qO- http://127.0.0.1:3001/api/health` |
| `postgres_exporter` | `prometheuscommunity/postgres-exporter` | `9187` | `96M` | `0.15` | — |
| `redis_exporter` | `oliver006/redis_exporter` | `9121` | `96M` | `0.15` | — |

**Container Dependencies (`depends_on` dengan `condition: service_healthy`):**
- `api`, `worker`, `scheduler` menunggu `postgres` (healthy) & `redis` (healthy).
- `web` menunggu `api` (healthy).
- `nginx` menunggu `web` & `api` (healthy).
- `cloudflared` menunggu `nginx` (healthy).

---

## 2. Persistent Volumes & Data Tuning

| Volume Name | Container Path | Tujuan |
| :--- | :--- | :--- |
| `pg_data` | `/var/lib/postgresql/data` | Data PostgreSQL 16 (`shared_buffers=384MB`, `work_mem=8MB`, `max_connections=100`, `effective_cache_size=1GB`) |
| `redis_data` | `/data` | Redis AOF (`--appendonly yes --appendfsync everysec --maxmemory 384mb --maxmemory-policy noeviction`) |
| `prometheus_data` | `/prometheus` | Time-series metrics (`--storage.tsdb.retention.time=14d` agar hemat disk SSD) |
| `grafana_data` | `/var/lib/grafana` | State Grafana & provisioned dashboards |

---

## 3. Nginx Reverse Proxy & Cloudflare Tunnel (Zero Public IP)

1. **Cloudflare Tunnel (`cloudflared`):**
   - Berjalan sebagai container menggunakan `TUNNEL_TOKEN` (`cloudflared tunnel --no-autoupdate run --token ${CLOUDFLARE_TUNNEL_TOKEN}`).
   - Meneruskan seluruh trafik HTTPS publik (TLS 1.3 ditangani di edge Cloudflare) menuju `http://nginx:80` di jaringan internal Docker — **tidak membutuhkan Public IP maupun port forwarding pada router rumah**.
2. **Nginx (`infra/nginx/nginx.conf`):**
   - `location /` → `http://web:3000`
   - `location /api/` → `http://api:4000` (meneruskan `X-Real-IP`, `X-Forwarded-For`, `X-Forwarded-Proto`)
   - `location /socket.io/` → `http://api:4000` (dengan `proxy_http_version 1.1`, `Upgrade`, `Connection "upgrade"`, `proxy_read_timeout 3600s`)
   - `location /grafana/` → `http://grafana:3001` (dilindungi autentikasi Grafana + opsional Cloudflare Access)
   - `location /metrics` → **DIBLOKIR (`return 403;`)** dari trafik eksternal (hanya boleh di-scrape oleh Prometheus di jaringan internal Docker).
   - `client_max_body_size 1m;` dan seluruh security headers dari `14_SECURITY.md`.

---

## 4. Environment Variables (`.env.example`)

```env
NODE_ENV=production
PUBLIC_APP_URL=https://ticketrush.example.com
ALLOWED_ORIGINS=https://ticketrush.example.com

# PostgreSQL
POSTGRES_USER=ticketrush
POSTGRES_PASSWORD=<strong-32-char-secret>
POSTGRES_DB=ticketrush
DATABASE_URL=postgresql://ticketrush:<password>@postgres:5432/ticketrush

# Redis
REDIS_HOST=redis
REDIS_PORT=6379
REDIS_PASSWORD=<strong-32-char-secret>

# Security & Crypto
SESSION_TTL_DAYS=7
ADMISSION_ENCRYPTION_KEY=<64-hex-chars-32-bytes>
TICKET_SIGNING_SECRET=<64-hex-chars-32-bytes>

# Web Push (VAPID)
VAPID_PUBLIC_KEY=<base64url-public-key>
VAPID_PRIVATE_KEY=<base64url-private-key>
VAPID_SUBJECT=mailto:admin@ticketrush.local

# Email (Default: Mailpit; ganti untuk SMTP eksternal)
SMTP_HOST=mailpit
SMTP_PORT=1025
SMTP_SECURE=false
SMTP_USER=
SMTP_PASS=
EMAIL_FROM="TicketRush <no-reply@ticketrush.local>"

# Monitoring & Tunnel
GRAFANA_ADMIN_USER=admin
GRAFANA_ADMIN_PASSWORD=<strong-password>
CLOUDFLARE_TUNNEL_TOKEN=<token-from-cloudflare-zero-trust>
```

---

## 5. Log Rotation, Backup & Operational Procedures

### 5.1 Docker Log Rotation
Setiap service di `docker-compose.yml` wajib menyetel:
```yaml
logging:
  driver: "json-file"
  options:
    max-size: "10m"
    max-file: "3"
```

### 5.2 PostgreSQL Backup (Cron Harian di Ubuntu Host)
Skrip `infra/scripts/backup-db.sh` dijadwalkan di crontab host (`0 2 * * *`):
```bash
docker exec ticketrush-postgres pg_dump -U "$POSTGRES_USER" -Fc "$POSTGRES_DB" \
  > "/var/backups/ticketrush/pg_$(date +%Y%m%d_%H%M%S).dump"
find /var/backups/ticketrush -name "pg_*.dump" -mtime +14 -delete
```

### 5.3 Deployment, Update, Rollback & Recovery Procedures
1. **Initial Deployment:** Clone repo → salin `.env.example` ke `.env` (`chmod 600 .env`) dan isi seluruh secret → `docker compose build` → jalankan migrasi (`docker compose run --rm api pnpm --filter @ticketrush/db migrate`) → jalankan seed opsional → `docker compose up -d` → verifikasi `/health/ready`.
2. **Update Procedure:** Ambil backup DB terlebih dahulu → `git pull` → `docker compose build web api worker scheduler` → jalankan migrasi DB baru (wajib *backward-compatible*) → `docker compose up -d --no-deps api worker scheduler web` → verifikasi `/health/ready` dan metrik error rate 5 menit.
3. **Rollback Procedure:** `git checkout <previous-tag>` → `docker compose build web api worker scheduler` → `docker compose up -d --no-deps api worker scheduler web`. Jika migrasi DB perlu dikembalikan, hentikan `api`/`worker`/`scheduler` lalu restore dump terakhir via `pg_restore --clean --if-exists`.
4. **Recovery Procedure (Power Outage / Reboot):** Semua container menggunakan `restart: unless-stopped`; PostgreSQL WAL dan Redis AOF otomatis memulihkan state, dan `apps/scheduler` otomatis melanjutkan publikasi baris `outbox_events` yang masih `PENDING`.
