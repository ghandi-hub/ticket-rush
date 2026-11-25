// BullMQ worker for queue consumers + maintenance (M10-T4, docs/11_ASYNC_JOBS.md §7).
import http from 'node:http';
import { createHash, randomBytes } from 'node:crypto';
import { and, asc, eq, lte, sql } from 'drizzle-orm';
import { Worker, Queue, type Job } from 'bullmq';
import { encryptAdmissionToken } from '@ticketrush/shared';
import {
  db,
  events,
  orders,
  outboxEvents,
  queueAdmissions,
  queueEntries,
} from '@ticketrush/db';
import { QUEUE_NAMES, createQueueConnection, type AdmitBatchJobData, type ExpireAdmissionsJobData, type IssueTicketsJobData, type SweepUnissuedJobData } from '@ticketrush/queue';
import { issueTicketsForOrder } from './jobs/issue-tickets.js';
import { expireReservation, cleanupExpiredReservations, notifyExpiringReservations } from './jobs/reservation-lifecycle.js';
import { dispatchNotification, sendWebPush, sendEmail } from './jobs/notifications.js';
import {
  cleanupIdempotencyKeys,
  cleanupOldOutbox,
  cleanupExpiredSessions,
  attachDlqListener,
} from './jobs/maintenance.js';

const REDIS_URL = process.env.REDIS_URL ?? 'redis://localhost:6379';
const WORKER_CONCURRENCY = Number(process.env.WORKER_CONCURRENCY ?? 2);
const METRICS_PORT = Number(process.env.METRICS_PORT ?? 9102);
const SHUTDOWN_TIMEOUT_MS = 25_000; // matches stop_grace_period: 30s in Docker Compose
const ADMISSION_BATCH_SIZE = Number(process.env.ADMISSION_BATCH_SIZE ?? 50);
const EXPIRE_BATCH_SIZE = 100;

const encryptionKey = process.env.ADMISSION_ENCRYPTION_KEY
  ?? '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';

function sha256Hex(value: string): string {
  return createHash('sha256').update(value, 'utf8').digest('hex');
}

// ---------------------------------------------------------------------------
// admit-batch

async function admitBatchForEvent(eventId: string): Promise<number> {
  return db.transaction(async (tx) => {
    // Serialize concurrent batches per event.
    const locked = await tx
      .select({
        id: events.id,
        maxActiveAdmissions: events.maxActiveAdmissions,
        admissionWindowSeconds: events.admissionWindowSeconds,
      })
      .from(events)
      .where(and(eq(events.id, eventId), eq(events.status, 'ON_SALE'), eq(events.waitingRoomEnabled, true)))
      .for('update')
      .limit(1);
    const event = locked[0];
    if (!event) return 0;

    const activeRows = await tx
      .select({ value: sql<number>`count(*)::int` })
      .from(queueAdmissions)
      .where(
        and(
          eq(queueAdmissions.eventId, eventId),
          eq(queueAdmissions.status, 'ACTIVE'),
          sql`${queueAdmissions.expiresAt} > NOW()`,
        ),
      );
    const activeCount = Number(activeRows[0]?.value ?? 0);
    const slot = Math.min(ADMISSION_BATCH_SIZE, event.maxActiveAdmissions - activeCount);
    if (slot <= 0) return 0;

    const candidates = await tx
      .select({ id: queueEntries.id, userId: queueEntries.userId, queueNumber: queueEntries.queueNumber })
      .from(queueEntries)
      .where(and(eq(queueEntries.eventId, eventId), eq(queueEntries.status, 'WAITING')))
      .orderBy(asc(queueEntries.queueNumber))
      .limit(slot)
      .for('update', { skipLocked: true });
    if (candidates.length === 0) return 0;

    const now = new Date();
    const expiresAt = new Date(Date.now() + event.admissionWindowSeconds * 1000);

    for (const entry of candidates) {
      const rawToken = randomBytes(32).toString('hex');
      const tokenHash = sha256Hex(rawToken);
      const tokenEncrypted = encryptAdmissionToken(rawToken, encryptionKey);

      await tx
        .update(queueEntries)
        .set({ status: 'ADMITTED', admittedAt: now, updatedAt: now })
        .where(eq(queueEntries.id, entry.id));

      const admissionRows = await tx
        .insert(queueAdmissions)
        .values({
          queueEntryId: entry.id,
          eventId,
          userId: entry.userId,
          tokenHash,
          tokenEncrypted,
          status: 'ACTIVE',
          admittedAt: now,
          expiresAt,
          createdAt: now,
          updatedAt: now,
        })
        .returning({ id: queueAdmissions.id });
      const admissionId = admissionRows[0]!.id;

      await tx.insert(outboxEvents).values({
        aggregateType: 'queue_entry',
        aggregateId: entry.id,
        eventType: 'queue.admitted',
        payload: {
          eventId,
          userId: entry.userId,
          queueNumber: entry.queueNumber,
          admissionId,
          expiresAt: expiresAt.toISOString(),
        },
        correlationId: `adm-${entry.id}`,
        status: 'PENDING',
      });
    }

    return candidates.length;
  });
}

export async function processAdmitBatch(_job: Job<AdmitBatchJobData>): Promise<{ admitted: Record<string, number> }> {
  const rows = await db
    .select({ id: events.id })
    .from(events)
    .where(and(eq(events.status, 'ON_SALE'), eq(events.waitingRoomEnabled, true)));

  const admitted: Record<string, number> = {};
  for (const row of rows) {
    try {
      const count = await admitBatchForEvent(row.id);
      if (count > 0) admitted[row.id] = count;
    } catch (err) {
      console.error(`[admit-batch] event ${row.id} failed`, err);
    }
  }
  if (Object.keys(admitted).length > 0) {
    console.log('[admit-batch] admitted per event', admitted);
  }
  return { admitted };
}

// ---------------------------------------------------------------------------
// expire-admissions

export async function processExpireAdmissions(_job: Job<ExpireAdmissionsJobData>): Promise<{ expired: number }> {
  let totalExpired = 0;

  for (;;) {
    const expired = await db.transaction(async (tx) => {
      // Re-check + lock in the transaction; skip rows another worker took.
      const rows = await tx
        .select({ id: queueAdmissions.id, queueEntryId: queueAdmissions.queueEntryId })
        .from(queueAdmissions)
        .where(and(eq(queueAdmissions.status, 'ACTIVE'), lte(queueAdmissions.expiresAt, sql`NOW()`)))
        .orderBy(asc(queueAdmissions.expiresAt))
        .limit(EXPIRE_BATCH_SIZE)
        .for('update', { skipLocked: true });
      if (rows.length === 0) return 0;

      const now = new Date();
      for (const row of rows) {
        await tx
          .update(queueAdmissions)
          .set({ status: 'EXPIRED', tokenEncrypted: null, updatedAt: now })
          .where(and(eq(queueAdmissions.id, row.id), eq(queueAdmissions.status, 'ACTIVE')));

        await tx
          .update(queueEntries)
          .set({ status: 'EXPIRED', updatedAt: now })
          .where(and(eq(queueEntries.id, row.queueEntryId), eq(queueEntries.status, 'ADMITTED')));

        await tx.insert(outboxEvents).values({
          aggregateType: 'queue_entry',
          aggregateId: row.queueEntryId,
          eventType: 'queue.admission.expired',
          payload: { admissionId: row.id, queueEntryId: row.queueEntryId },
          correlationId: `adm-${row.queueEntryId}`,
          status: 'PENDING',
        });
      }
      return rows.length;
    });

    totalExpired += expired;
    if (expired < EXPIRE_BATCH_SIZE) break;
  }

  if (totalExpired > 0) console.log(`[expire-admissions] expired ${totalExpired}`);
  return { expired: totalExpired };
}

// ---------------------------------------------------------------------------
// issue-tickets + ticket-sweep

export async function processIssueTickets(job: Job<IssueTicketsJobData>): Promise<{ issued: number }> {
  const issued = await issueTicketsForOrder(job.data.orderId);
  if (issued > 0) console.log(`[issue-tickets] order ${job.data.orderId} issued ${issued}`);
  return { issued };
}

const SWEEP_BATCH_SIZE = 50;

export async function processSweepUnissued(_job: Job<SweepUnissuedJobData>): Promise<{ enqueued: number }> {
  const rows = await db
    .select({ id: orders.id })
    .from(orders)
    .where(
      and(
        eq(orders.status, 'PAID'),
        sql`${orders.ticketsIssuedAt} IS NULL`,
        sql`${orders.paidAt} < NOW() - INTERVAL '30 seconds'`,
      ),
    )
    .limit(SWEEP_BATCH_SIZE);

  for (const row of rows) {
    await issueQueue.add('issue-tickets', { orderId: row.id }, { jobId: `issue-${row.id}` });
  }
  if (rows.length > 0) console.log(`[ticket-sweep] enqueued ${rows.length} unissued orders`);
  return { enqueued: rows.length };
}

// ---------------------------------------------------------------------------
// Worker bootstrap

const worker = new Worker(
  QUEUE_NAMES.QUEUE_ADMISSION,
  async (job) => {
    switch (job.name) {
      case 'admit-batch':
        return processAdmitBatch(job as Job<AdmitBatchJobData>);
      case 'expire-admissions':
        return processExpireAdmissions(job as Job<ExpireAdmissionsJobData>);
      default:
        console.warn(`[worker] unknown job name: ${job.name}`);
        return {};
    }
  },
  {
    connection: createQueueConnection(REDIS_URL),
    concurrency: WORKER_CONCURRENCY,
  },
);

const issueQueue = new Queue(QUEUE_NAMES.ISSUE_TICKETS, {
  connection: createQueueConnection(REDIS_URL),
});

const issueTicketsWorker = new Worker(
  QUEUE_NAMES.ISSUE_TICKETS,
  async (job) => {
    switch (job.name) {
      case 'issue-tickets':
        return processIssueTickets(job as Job<IssueTicketsJobData>);
      default:
        console.warn(`[worker] unknown job name: ${job.name} on ${QUEUE_NAMES.ISSUE_TICKETS}`);
        return {};
    }
  },
  {
    connection: createQueueConnection(REDIS_URL),
    concurrency: 5,
  },
);

const ticketSweepWorker = new Worker(
  QUEUE_NAMES.TICKET_SWEEP,
  async (job) => {
    switch (job.name) {
      case 'sweep-unissued':
        return processSweepUnissued(job as Job<SweepUnissuedJobData>);
      default:
        console.warn(`[worker] unknown job name: ${job.name} on ${QUEUE_NAMES.TICKET_SWEEP}`);
        return {};
    }
  },
  {
    connection: createQueueConnection(REDIS_URL),
    concurrency: 1,
  },
);

// ---------------------------------------------------------------------------
// maintenance

const maintenanceWorker = new Worker(
  QUEUE_NAMES.MAINTENANCE,
  async (job) => {
    switch (job.name) {
      case 'cleanup-idempotency-keys':
        return cleanupIdempotencyKeys();
      case 'cleanup-old-outbox':
        return cleanupOldOutbox();
      case 'cleanup-expired-sessions':
        return cleanupExpiredSessions();
      default:
        console.warn(`[maintenance] unknown job name: ${job.name}`);
        return {};
    }
  },
  {
    connection: createQueueConnection(REDIS_URL),
    concurrency: 1,
  },
);

// ---------------------------------------------------------------------------
// reservation-lifecycle

const reservationLifecycleWorker = new Worker(
  QUEUE_NAMES.RESERVATION_LIFECYCLE,
  async (job) => {
    switch (job.name) {
      case 'expire-reservation':
        return expireReservation((job.data as { reservationId: string }).reservationId);
      case 'cleanup-expired-reservations':
        return cleanupExpiredReservations();
      case 'notify-expiring-reservations':
        return notifyExpiringReservations();
      default:
        console.warn(`[reservation-lifecycle] unknown job name: ${job.name}`);
        return {};
    }
  },
  {
    connection: createQueueConnection(REDIS_URL),
    concurrency: 5,
  },
);

// ---------------------------------------------------------------------------
// notifications

const notificationsWorker = new Worker(
  QUEUE_NAMES.NOTIFICATIONS,
  async (job) => {
    switch (job.name) {
      case 'dispatch-notification':
        return dispatchNotification(job.data as Parameters<typeof dispatchNotification>[0]);
      case 'send-web-push':
        return sendWebPush(job.data as Parameters<typeof sendWebPush>[0]);
      case 'send-email':
        return sendEmail(job.data as Parameters<typeof sendEmail>[0]);
      default:
        console.warn(`[notifications] unknown job name: ${job.name}`);
        return {};
    }
  },
  {
    connection: createQueueConnection(REDIS_URL),
    concurrency: 15,
  },
);

// ---------------------------------------------------------------------------
// DLQ listeners + metrics

const startedAt = Date.now();
const processedTotal = new Map<string, number>();
let deadLetterTotal = 0;
// Outbox publish counters live in the scheduler relay; here we count
// outbox rows by status so /metrics still exposes published/failed totals.
let outboxPublishedTotal = 0;
let outboxFailedTotal = 0;
try {
  const publishedRows = await db
    .select({ value: sql<number>`count(*)::int` })
    .from(outboxEvents)
    .where(eq(outboxEvents.status, 'PUBLISHED'));
  outboxPublishedTotal = Number(publishedRows[0]?.value ?? 0);
  const failedRows = await db
    .select({ value: sql<number>`count(*)::int` })
    .from(outboxEvents)
    .where(eq(outboxEvents.status, 'FAILED'));
  outboxFailedTotal = Number(failedRows[0]?.value ?? 0);
} catch {
  // DB unreachable at boot: metrics endpoint will report 0 until next scrape.
}

for (const [w, queueName] of [
  [worker, QUEUE_NAMES.QUEUE_ADMISSION],
  [issueTicketsWorker, QUEUE_NAMES.ISSUE_TICKETS],
  [ticketSweepWorker, QUEUE_NAMES.TICKET_SWEEP],
  [maintenanceWorker, QUEUE_NAMES.MAINTENANCE],
  [reservationLifecycleWorker, QUEUE_NAMES.RESERVATION_LIFECYCLE],
  [notificationsWorker, QUEUE_NAMES.NOTIFICATIONS],
] as const) {
  attachDlqListener(w, queueName);
  w.on('completed', (job) => {
    const key = `${queueName}:${job.name}`;
    processedTotal.set(key, (processedTotal.get(key) ?? 0) + 1);
  });
  w.on('failed', (job, err) => {
    console.error(`[worker] job ${queueName}/${job?.name ?? '?'} failed (attempt ${job?.attemptsMade ?? 0})`, err.message);
    if (job && job.attemptsMade >= (job.opts.attempts ?? 1)) deadLetterTotal += 1;
  });
}

console.log(`[worker] queue-admission worker running (concurrency=${WORKER_CONCURRENCY}, redis=${REDIS_URL})`);
console.log(`[worker] issue-tickets worker running (concurrency=5, redis=${REDIS_URL})`);
console.log(`[worker] ticket-sweep worker running (concurrency=1, redis=${REDIS_URL})`);
console.log(`[worker] maintenance worker running (concurrency=1, redis=${REDIS_URL})`);
console.log(`[worker] reservation-lifecycle worker running (concurrency=5, redis=${REDIS_URL})`);
console.log(`[worker] notifications worker running (concurrency=15, redis=${REDIS_URL})`);
console.log('[worker] dlq listener active (docs/11_ASYNC_JOBS.md §7)');

// ---------------------------------------------------------------------------
// health / metrics HTTP server (port METRICS_PORT ?? 9102)

const server = http.createServer(async (req, res) => {
  const url = req.url ?? '';
  if (url === '/health/live' || url === '/health/ready') {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ status: 'ok' }));
    return;
  }
  if (url === '/metrics') {
    // Refresh outbox counters on each scrape so they are not stale.
    try {
      const publishedRows = await db.select({ value: sql<number>`count(*)::int` }).from(outboxEvents).where(eq(outboxEvents.status, 'PUBLISHED'));
      outboxPublishedTotal = Number(publishedRows[0]?.value ?? 0);
      const failedRows = await db.select({ value: sql<number>`count(*)::int` }).from(outboxEvents).where(eq(outboxEvents.status, 'FAILED'));
      outboxFailedTotal = Number(failedRows[0]?.value ?? 0);
    } catch { /* keep last known values */ }
    const lines: string[] = [
      '# HELP process_uptime_seconds Process uptime in seconds',
      '# TYPE process_uptime_seconds gauge',
      `process_uptime_seconds ${((Date.now() - startedAt) / 1000).toFixed(3)}`,
      '# HELP ticketrush_worker_processed_total Jobs processed',
      '# TYPE ticketrush_worker_processed_total counter',
    ];
    for (const [key, value] of processedTotal) {
      const [queue, job] = key.split(':');
      lines.push(`ticketrush_worker_processed_total{queue="${queue}",job="${job}"} ${value}`);
    }
    lines.push(
      '# HELP ticketrush_dlq_jobs_total Jobs moved to dead-letter queue',
      '# TYPE ticketrush_dlq_jobs_total counter',
      `ticketrush_dlq_jobs_total ${deadLetterTotal}`,
      '# HELP ticketrush_outbox_published_total Outbox events published',
      '# TYPE ticketrush_outbox_published_total counter',
      `ticketrush_outbox_published_total ${outboxPublishedTotal}`,
      '# HELP ticketrush_outbox_failed_total Outbox events failed',
      '# TYPE ticketrush_outbox_failed_total counter',
      `ticketrush_outbox_failed_total ${outboxFailedTotal}`,
      '',
    );
    res.writeHead(200, { 'content-type': 'text/plain; version=0.0.4' });
    res.end(lines.join('\n'));
    return;
  }
  res.writeHead(404, { 'content-type': 'application/json' });
  res.end(JSON.stringify({ error: 'not found' }));
});

server.listen(METRICS_PORT, () => {
  console.log(`[worker] metrics server listening on :${METRICS_PORT}`);
});

const workers = [worker, issueTicketsWorker, ticketSweepWorker, maintenanceWorker, reservationLifecycleWorker, notificationsWorker];

async function shutdown(signal: string): Promise<void> {
  console.log(`[worker] ${signal} received, closing workers`);
  const timeout = setTimeout(() => {
    console.error('[worker] shutdown timed out after 25s, forcing exit');
    process.exit(1);
  }, SHUTDOWN_TIMEOUT_MS);
  timeout.unref();
  try {
    await Promise.all(workers.map((w) => w.close()));
    server.close();
    await issueQueue.close();
  } finally {
    clearTimeout(timeout);
    process.exit(0);
  }
}
process.on('SIGTERM', () => void shutdown('SIGTERM'));
process.on('SIGINT', () => void shutdown('SIGINT'));
