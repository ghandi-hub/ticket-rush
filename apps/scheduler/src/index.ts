// BullMQ scheduler: upserts repeatable jobs, runs outbox relay, serves
// health/metrics endpoints (M10-T2, docs/11_ASYNC_JOBS.md §3, §4).
import http from 'node:http';
import { Queue } from 'bullmq';
import { QUEUE_NAMES, createQueueConnection } from '@ticketrush/queue';
import { createRelayQueues, startOutboxRelay, type OutboxRelayHandle } from './outbox-relay.js';
import {
  registry,
  startDefaultMetrics,
  queueWaitingLength,
  queueActiveAdmissions,
  outboxPendingCount,
} from '@ticketrush/shared';
import { sql, eq, and } from 'drizzle-orm';
import { db, queueEntries, queueAdmissions, outboxEvents } from '@ticketrush/db';

const REDIS_URL = process.env.REDIS_URL ?? 'redis://localhost:6379';
const METRICS_PORT = Number(process.env.METRICS_PORT ?? 9101);

const ADMIT_BATCH_EVERY_MS = 10_000;
const EXPIRE_ADMISSIONS_EVERY_MS = 30_000;
const SWEEP_UNISSUED_EVERY_MS = 60_000;
const CLEANUP_EXPIRED_RESERVATIONS_EVERY_MS = 15_000;
const NOTIFY_EXPIRING_RESERVATIONS_EVERY_MS = 30_000;
const CLEANUP_IDEMPOTENCY_KEYS_CRON = '0 3 * * *';
const CLEANUP_OLD_OUTBOX_CRON = '15 3 * * *';
const CLEANUP_EXPIRED_SESSIONS_CRON = '30 3 * * *';

const queue = new Queue(QUEUE_NAMES.QUEUE_ADMISSION, {
  connection: createQueueConnection(REDIS_URL),
});

const sweepQueue = new Queue(QUEUE_NAMES.TICKET_SWEEP, {
  connection: createQueueConnection(REDIS_URL),
});

const lifecycleQueue = new Queue(QUEUE_NAMES.RESERVATION_LIFECYCLE, {
  connection: createQueueConnection(REDIS_URL),
});

const maintenanceQueue = new Queue(QUEUE_NAMES.MAINTENANCE, {
  connection: createQueueConnection(REDIS_URL),
});

const relayQueues = createRelayQueues(REDIS_URL);

async function upsertRepeatableJobs(): Promise<void> {
  await queue.add(
    'admit-batch',
    {},
    { repeat: { every: ADMIT_BATCH_EVERY_MS }, jobId: 'admit-batch' },
  );
  await queue.add(
    'expire-admissions',
    {},
    { repeat: { every: EXPIRE_ADMISSIONS_EVERY_MS }, jobId: 'expire-admissions' },
  );
  await sweepQueue.add(
    'sweep-unissued',
    {},
    { repeat: { every: SWEEP_UNISSUED_EVERY_MS }, jobId: 'sweep-unissued' },
  );
  await lifecycleQueue.add(
    'cleanup-expired-reservations',
    {},
    {
      repeat: { every: CLEANUP_EXPIRED_RESERVATIONS_EVERY_MS },
      jobId: 'cleanup-expired-reservations',
    },
  );
  await lifecycleQueue.add(
    'notify-expiring-reservations',
    {},
    {
      repeat: { every: NOTIFY_EXPIRING_RESERVATIONS_EVERY_MS },
      jobId: 'notify-expiring-reservations',
    },
  );
  await maintenanceQueue.add(
    'cleanup-idempotency-keys',
    {},
    { repeat: { pattern: CLEANUP_IDEMPOTENCY_KEYS_CRON }, jobId: 'cleanup-idempotency-keys' },
  );
  await maintenanceQueue.add(
    'cleanup-old-outbox',
    {},
    { repeat: { pattern: CLEANUP_OLD_OUTBOX_CRON }, jobId: 'cleanup-old-outbox' },
  );
  await maintenanceQueue.add(
    'cleanup-expired-sessions',
    {},
    { repeat: { pattern: CLEANUP_EXPIRED_SESSIONS_CRON }, jobId: 'cleanup-expired-sessions' },
  );
  console.log('[scheduler] repeatable jobs upserted');
}

const relay: OutboxRelayHandle = startOutboxRelay(relayQueues);

const startedAt = Date.now();
startDefaultMetrics();

// Gauge refresh every 15s (docs/17 §3.2/§3.3).
const gaugeTimer = setInterval(() => void refreshGauges(), 15_000);

async function refreshGauges(): Promise<void> {
  try {
    const waitingRows = await db
      .select({ eventId: queueEntries.eventId, value: sql<number>`count(*)::int` })
      .from(queueEntries)
      .where(eq(queueEntries.status, 'WAITING'))
      .groupBy(queueEntries.eventId);
    for (const row of waitingRows) {
      queueWaitingLength.set({ event_id: row.eventId }, Number(row.value));
    }
    const activeRows = await db
      .select({ eventId: queueAdmissions.eventId, value: sql<number>`count(*)::int` })
      .from(queueAdmissions)
      .where(and(eq(queueAdmissions.status, 'ACTIVE'), sql`${queueAdmissions.expiresAt} > NOW()`))
      .groupBy(queueAdmissions.eventId);
    for (const row of activeRows) {
      queueActiveAdmissions.set({ event_id: row.eventId }, Number(row.value));
    }
    const pendingRows = await db
      .select({ value: sql<number>`count(*)::int` })
      .from(outboxEvents)
      .where(eq(outboxEvents.status, 'PENDING'));
    outboxPendingCount.set(Number(pendingRows[0]?.value ?? 0));
  } catch {
    // DB hiccup: keep last known values.
  }
}

void refreshGauges();

const server = http.createServer(async (req, res) => {
  const url = req.url ?? '';
  if (url === '/health/live' || url === '/health/ready') {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ status: 'ok' }));
    return;
  }
  if (url === '/metrics') {
    void refreshGauges();
    const body = await registry.metrics();
    res.writeHead(200, { 'content-type': registry.contentType });
    res.end(body);
    return;
  }
  res.writeHead(404, { 'content-type': 'application/json' });
  res.end(JSON.stringify({ error: 'not found' }));
});

server.listen(METRICS_PORT, () => {
  console.log(`[scheduler] metrics server listening on :${METRICS_PORT}`);
});

upsertRepeatableJobs().catch((err) => {
  console.error('fatal: failed to upsert repeatable jobs', err);
  process.exit(1);
});

console.log(`[scheduler] running (redis=${REDIS_URL})`);

async function shutdown(signal: string): Promise<void> {
  console.log(`[scheduler] ${signal} received, shutting down`);
  try {
    clearInterval(gaugeTimer);
    await relay.stop();
    server.close();
    await Promise.all([
      queue.close(),
      sweepQueue.close(),
      lifecycleQueue.close(),
      maintenanceQueue.close(),
      relayQueues.notifications.close(),
      relayQueues.reservationLifecycle.close(),
      relayQueues.ticketIssuance.close(),
    ]);
  } finally {
    process.exit(0);
  }
}
process.on('SIGTERM', () => void shutdown('SIGTERM'));
process.on('SIGINT', () => void shutdown('SIGINT'));
