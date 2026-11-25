# 17 — Observability & Monitoring Specification: TicketRush

> **Document ID:** DOC-17  
> **Version:** 1.0.0  
> **Status:** Approved for Implementation  
> **Stack:** Pino (Structured JSON Logging), Prometheus (`prom-client`, `postgres_exporter`, `redis_exporter`), Grafana  
> **Related Docs:** `03_TDD.md`, `11_ASYNC_JOBS.md`, `18_DEPLOYMENT.md`  

---

## 1. Structured Logging, Request ID & Correlation ID

Seluruh proses Node.js (`apps/api`, `apps/worker`, `apps/scheduler`) wajib menggunakan **Pino** dengan output JSON ke `stdout`:
- **Mandatory Fields di Setiap Log:** `timestamp`, `level`, `service` (`api|worker|scheduler`), `requestId`, `correlationId`, `userId` (jika terautentikasi), `msg`.
- **Propagation:**
  1. Fastify membaca header `X-Correlation-Id` (atau generate UUID baru jika tidak ada) dan menghasilkan `requestId` unik per HTTP request, lalu mengembalikannya di response header `X-Request-Id` dan `X-Correlation-Id`.
  2. Saat menyisipkan `outbox_events`, `correlationId` disimpan pada kolom `outbox_events.correlation_id`.
  3. `apps/scheduler` meneruskan `correlationId` ke payload BullMQ job sehingga log `apps/worker` dapat ditelusuri kembali ke HTTP request asalnya.
- **Redaction:** `req.headers.cookie`, `req.headers['x-admission-token']`, `req.body.password`, `*.token` wajib disensor (`[REDACTED]`).

---

## 2. Health, Readiness & Liveness Checks

| Service | Port | Liveness (`/health/live`) | Readiness (`/health/ready`) |
| :--- | :---: | :--- | :--- |
| `apps/api` | `4000` | `200 OK` jika event loop aktif | `SELECT 1` ke PostgreSQL (timeout 2s) + `PING` ke Redis (timeout 2s) |
| `apps/worker` | `4001` | `200 OK` jika proses hidup | Cek koneksi PG + Redis + status worker aktif |
| `apps/scheduler` | `4002` | `200 OK` jika proses hidup | Cek koneksi PG + Redis + last outbox poll `< 10s` lalu |

---

## 3. Prometheus Metrics Catalog

Semua metrik aplikasi diekspos di `GET /metrics` (scrape interval Prometheus: `15 detik`) beserta default Node.js metrics (`process_cpu_*`, `nodejs_eventloop_lag_seconds`, `nodejs_heap_size_used_bytes`).

### 3.1 API & Active Users Metrics (`apps/api`)
| Metric Name | Type | Labels | Cara Pengukuran |
| :--- | :--- | :--- | :--- |
| `ticketrush_http_requests_total` | Counter | `method`, `route`, `status_code` | Hook `onResponse` Fastify |
| `ticketrush_http_request_duration_seconds` | Histogram | `method`, `route`, `status_code` | Buckets `[0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5]` |
| `ticketrush_http_errors_total` | Counter | `route`, `error_code`, `status_code` | Centralized error handler |
| `ticketrush_active_websocket_connections` | Gauge | — | Increment di Socket.IO `connection`, decrement di `disconnect` |
| `ticketrush_idempotency_replays_total` | Counter | `scope` | Increment saat respons di-replay dari `idempotency_keys` |

### 3.2 Business & Ticketing Domain Metrics (`apps/api`, `apps/worker`, `apps/scheduler`)
| Metric Name | Type | Labels | Cara Pengukuran |
| :--- | :--- | :--- | :--- |
| `ticketrush_queue_waiting_length` | Gauge | `event_id` | Diperbarui berkala (tiap 10s) oleh `scheduler` dari count `WAITING` |
| `ticketrush_queue_admissions_total` | Counter | `event_id` | Increment setiap user dipromosikan ke `ADMITTED` |
| `ticketrush_queue_active_admissions` | Gauge | `event_id` | Jumlah `queue_admissions` berstatus `ACTIVE` |
| `ticketrush_reservations_created_total` | Counter | `event_id`, `outcome` (`success|conflict|limit_exceeded`) | Di `reservations.service.ts` |
| `ticketrush_reservations_expired_total` | Counter | `event_id` | Di `reservation-lifecycle` worker |
| `ticketrush_checkouts_total` | Counter | `outcome` (`success|failed`) | Di `orders.service.ts` |
| `ticketrush_payments_total` | Counter | `simulation_mode`, `outcome` (`succeeded|failed|expired`) | Di `orders.service.ts` |
| `ticketrush_tickets_issued_total` | Counter | `event_id` | Di `ticket-issuance` worker |
| `ticketrush_notifications_sent_total` | Counter | `channel`, `event_type`, `outcome` (`sent|failed|subscription_gone`) | Di `notifications` worker |

### 3.3 Queue, Worker & Outbox Metrics (`apps/worker`, `apps/scheduler`)
| Metric Name | Type | Labels | Cara Pengukuran |
| :--- | :--- | :--- | :--- |
| `ticketrush_bullmq_queue_jobs` | Gauge | `queue`, `state` (`waiting|active|delayed|failed`) | Poll `queue.getJobCounts()` tiap 15s |
| `ticketrush_worker_job_duration_seconds` | Histogram | `queue`, `job_name`, `outcome` | Diukur pada wrapper processor worker |
| `ticketrush_dlq_jobs_total` | Counter | `queue`, `job_name` | Increment saat job masuk `dead-letter-queue` |
| `ticketrush_outbox_pending_count` | Gauge | — | Count `outbox_events WHERE status = 'PENDING'` tiap 15s |

### 3.4 Infrastructure Exporters
- **PostgreSQL (`postgres_exporter:9187`):** Active connections (`pg_stat_activity_count`), deadlocks (`pg_stat_database_deadlocks`), transaction rate (`xact_commit`, `xact_rollback`), lock waits.
- **Redis (`redis_exporter:9121`):** Connected clients, used memory vs maxmemory, commands/sec, AOF status, evicted keys (wajib `0`).

---

## 4. Grafana Dashboard Requirements (`infra/grafana/dashboards/`)

Sediakan 2 dashboard JSON ter-provision otomatis:
1. **`ticketrush-overview.json` (Executive & Business Flow):**
   - Active WebSocket Users, Total Waiting Queue Length, Admission Rate (/min), Reservation Rate (/min), Checkout Success Rate (%), Payment Success Rate (%), Tickets Issued (/min), API RPS, Error Rate (5xx %), API Latency (p50/p95/p99).
2. **`ticketrush-infra-workers.json` (Backend, Queue, DB & Redis):**
   - BullMQ Waiting/Active/Failed/DLQ per queue, Worker Job Latency p95, Outbox Pending Backlog, PostgreSQL Active Connections & Deadlocks, Redis Memory Usage & Ops/sec, Node.js Event Loop Lag & Heap Memory.

---

## 5. Alerting Rules (`infra/prometheus/alert_rules.yml`)

| Alert Name | Kondisi (PromQL Ringkas) | Durasi | Severity |
| :--- | :--- | :---: | :---: |
| `HighApiErrorRate` | `5xx rate / total rate > 0.05` | `2m` | Critical |
| `HighApiLatencyP95` | `histogram_quantile(0.95, ...) > 1.0` | `3m` | Warning |
| `OutboxBacklogGrowing` | `ticketrush_outbox_pending_count > 100` | `2m` | Critical |
| `DeadLetterQueueSpike` | `increase(ticketrush_dlq_jobs_total[5m]) > 0` | `1m` | Warning |
| `PostgresConnectionsHigh` | `pg_stat_activity_count > 75` | `2m` | Warning |
| `RedisMemoryHigh` | `redis_memory_used_bytes / redis_memory_max_bytes > 0.85` | `5m` | Critical |
| `ServiceDown` | `up == 0` | `1m` | Critical |
