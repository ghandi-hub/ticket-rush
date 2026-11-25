// BullMQ worker for the queue-admission queue (M6-T1, docs/11_ASYNC_JOBS.md §3).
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

const REDIS_URL = process.env.REDIS_URL ?? 'redis://localhost:6379';
const WORKER_CONCURRENCY = Number(process.env.WORKER_CONCURRENCY ?? 2);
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

worker.on('failed', (job, err) => {
  console.error(`[worker] job ${job?.name ?? '?'} failed (attempt ${job?.attemptsMade ?? 0})`, err.message);
});
issueTicketsWorker.on('failed', (job, err) => {
  console.error(`[worker] job ${job?.name ?? '?'} failed (attempt ${job?.attemptsMade ?? 0})`, err.message);
});
ticketSweepWorker.on('failed', (job, err) => {
  console.error(`[worker] job ${job?.name ?? '?'} failed (attempt ${job?.attemptsMade ?? 0})`, err.message);
});

console.log(`[worker] queue-admission worker running (concurrency=${WORKER_CONCURRENCY}, redis=${REDIS_URL})`);
console.log(`[worker] issue-tickets worker running (concurrency=5, redis=${REDIS_URL})`);
console.log(`[worker] ticket-sweep worker running (concurrency=1, redis=${REDIS_URL})`);

async function shutdown(signal: string): Promise<void> {
  console.log(`[worker] ${signal} received, closing workers`);
  try {
    await Promise.all([worker.close(), issueTicketsWorker.close(), ticketSweepWorker.close(), issueQueue.close()]);
  } finally {
    process.exit(0);
  }
}
process.on('SIGTERM', () => void shutdown('SIGTERM'));
process.on('SIGINT', () => void shutdown('SIGINT'));
