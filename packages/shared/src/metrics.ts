// Prometheus metrics registry shared by api/worker/scheduler (docs/17 §3).
import client from 'prom-client';

export const registry = new client.Registry();

export const httpRequestsTotal = new client.Counter({
  name: 'ticketrush_http_requests_total',
  help: 'Total HTTP requests',
  labelNames: ['method', 'route', 'status_code'],
  registers: [registry],
});

export const httpRequestDuration = new client.Histogram({
  name: 'ticketrush_http_request_duration_seconds',
  help: 'HTTP request duration in seconds',
  labelNames: ['method', 'route', 'status_code'],
  buckets: [0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5],
  registers: [registry],
});

export const httpErrorsTotal = new client.Counter({
  name: 'ticketrush_http_errors_total',
  help: 'Total HTTP errors by route and error code',
  labelNames: ['route', 'error_code', 'status_code'],
  registers: [registry],
});

export const idempotencyReplaysTotal = new client.Counter({
  name: 'ticketrush_idempotency_replays_total',
  help: 'Responses replayed from idempotency_keys',
  labelNames: ['scope'],
  registers: [registry],
});

export const queueWaitingLength = new client.Gauge({
  name: 'ticketrush_queue_waiting_length',
  help: 'Queue entries in WAITING per event',
  labelNames: ['event_id'],
  registers: [registry],
});

export const queueAdmissionsTotal = new client.Counter({
  name: 'ticketrush_queue_admissions_total',
  help: 'Users promoted to ADMITTED',
  labelNames: ['event_id'],
  registers: [registry],
});

export const queueActiveAdmissions = new client.Gauge({
  name: 'ticketrush_queue_active_admissions',
  help: 'Admissions in ACTIVE status per event',
  labelNames: ['event_id'],
  registers: [registry],
});

export const reservationsCreatedTotal = new client.Counter({
  name: 'ticketrush_reservations_created_total',
  help: 'Reservation creation outcomes',
  labelNames: ['event_id', 'outcome'],
  registers: [registry],
});

export const reservationsExpiredTotal = new client.Counter({
  name: 'ticketrush_reservations_expired_total',
  help: 'Reservations expired by lifecycle worker',
  labelNames: ['event_id'],
  registers: [registry],
});

export const checkoutsTotal = new client.Counter({
  name: 'ticketrush_checkouts_total',
  help: 'Checkout outcomes',
  labelNames: ['outcome'],
  registers: [registry],
});

export const paymentsTotal = new client.Counter({
  name: 'ticketrush_payments_total',
  help: 'Payment simulation outcomes',
  labelNames: ['simulation_mode', 'outcome'],
  registers: [registry],
});

export const ticketsIssuedTotal = new client.Counter({
  name: 'ticketrush_tickets_issued_total',
  help: 'E-tickets issued',
  labelNames: ['event_id'],
  registers: [registry],
});

export const notificationsSentTotal = new client.Counter({
  name: 'ticketrush_notifications_sent_total',
  help: 'Notification dispatch outcomes',
  labelNames: ['channel', 'event_type', 'outcome'],
  registers: [registry],
});

export const bullmqQueueJobs = new client.Gauge({
  name: 'ticketrush_bullmq_queue_jobs',
  help: 'BullMQ jobs per queue and state',
  labelNames: ['queue', 'state'],
  registers: [registry],
});

export const workerJobDuration = new client.Histogram({
  name: 'ticketrush_worker_job_duration_seconds',
  help: 'BullMQ job processing duration',
  labelNames: ['queue', 'job_name', 'outcome'],
  buckets: [0.01, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10, 30],
  registers: [registry],
});

export const dlqJobsTotal = new client.Counter({
  name: 'ticketrush_dlq_jobs_total',
  help: 'Jobs moved to the dead-letter queue',
  labelNames: ['queue', 'job_name'],
  registers: [registry],
});

export const outboxPendingCount = new client.Gauge({
  name: 'ticketrush_outbox_pending_count',
  help: 'Outbox events in PENDING status',
  registers: [registry],
});

export function startDefaultMetrics(intervalMs = 15_000): void {
  client.collectDefaultMetrics({ register: registry, prefix: '' });
  // collectDefaultMetrics starts its own interval; no extra timer needed.
}
