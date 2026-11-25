// Queue repository: all queue_entries / queue_admissions / idempotency_keys SQL.
import { and, eq, gt, inArray, isNull, max, sql } from 'drizzle-orm';
import { db, idempotencyKeys, queueAdmissions, queueEntries, events } from '@ticketrush/db';
import type { Executor } from '../audit/audit.service.js';

export type QueueEntryRow = typeof queueEntries.$inferSelect;
export type QueueAdmissionRow = typeof queueAdmissions.$inferSelect;

const ACTIVE_STATUSES = ['WAITING', 'ADMITTED'] as const;

export async function findActiveEntry(eventId: string, userId: string, exec: Executor = db) {
  const rows = await exec
    .select()
    .from(queueEntries)
    .where(
      and(
        eq(queueEntries.eventId, eventId),
        eq(queueEntries.userId, userId),
        inArray(queueEntries.status, [...ACTIVE_STATUSES]),
      ),
    )
    .limit(1);
  return rows[0] ?? null;
}

export async function findEntry(eventId: string, userId: string, exec: Executor = db) {
  const rows = await exec
    .select()
    .from(queueEntries)
    .where(and(eq(queueEntries.eventId, eventId), eq(queueEntries.userId, userId)))
    .orderBy(sql`${queueEntries.createdAt} DESC`)
    .limit(1);
  return rows[0] ?? null;
}

/** Lock the event row and confirm it admits queue joins; null when locked row missing. */
export async function lockEventForJoin(eventId: string, exec: Executor) {
  const rows = await exec
    .select()
    .from(events)
    .where(
      and(
        eq(events.id, eventId),
        isNull(events.deletedAt),
        inArray(events.status, ['QUEUE_OPEN', 'ON_SALE']),
        eq(events.waitingRoomEnabled, true),
      ),
    )
    .for('update')
    .limit(1);
  return rows[0] ?? null;
}

export async function eventExists(eventId: string, exec: Executor = db) {
  const rows = await exec
    .select({ id: events.id })
    .from(events)
    .where(and(eq(events.id, eventId), isNull(events.deletedAt)))
    .limit(1);
  return rows.length > 0;
}

/** Atomically allocate the next queue number for the event. */
export async function nextQueueNumber(eventId: string, exec: Executor) {
  const rows = await exec
    .update(events)
    .set({ lastQueueNumber: sql`${events.lastQueueNumber} + 1`, updatedAt: new Date() })
    .where(eq(events.id, eventId))
    .returning({ lastQueueNumber: events.lastQueueNumber });
  return rows[0]!.lastQueueNumber;
}

export async function insertQueueEntry(
  values: typeof queueEntries.$inferInsert,
  exec: Executor,
) {
  const rows = await exec.insert(queueEntries).values(values).returning();
  return rows[0]!;
}

export async function touchHeartbeat(entryId: string) {
  const rows = await db
    .update(queueEntries)
    .set({ lastHeartbeatAt: new Date(), updatedAt: new Date() })
    .where(and(eq(queueEntries.id, entryId), inArray(queueEntries.status, [...ACTIVE_STATUSES])))
    .returning({ id: queueEntries.id });
  return rows[0] ?? null;
}

export async function leaveEntry(entryId: string, exec: Executor) {
  const now = new Date();
  await exec
    .update(queueEntries)
    .set({ status: 'LEFT', leftAt: now, completedAt: now, updatedAt: now })
    .where(eq(queueEntries.id, entryId));
}

export async function revokeActiveAdmission(queueEntryId: string, exec: Executor) {
  const now = new Date();
  await exec
    .update(queueAdmissions)
    .set({ status: 'REVOKED', tokenEncrypted: null, revokedAt: now, updatedAt: now })
    .where(and(eq(queueAdmissions.queueEntryId, queueEntryId), eq(queueAdmissions.status, 'ACTIVE')));
}

// ---------------------------------------------------------------------------
// Position calculation inputs

export interface QueueStats {
  currentAdmittedSeq: number;
  totalWaiting: number;
}

export async function getQueueStats(eventId: string): Promise<QueueStats> {
  const [admittedRow, waitingRow] = await Promise.all([
    db
      .select({ value: max(queueEntries.queueNumber) })
      .from(queueEntries)
      .where(
        and(
          eq(queueEntries.eventId, eventId),
          inArray(queueEntries.status, ['ADMITTED', 'COMPLETED']),
        ),
      ),
    db
      .select({ value: sql<number>`count(*)::int` })
      .from(queueEntries)
      .where(and(eq(queueEntries.eventId, eventId), eq(queueEntries.status, 'WAITING'))),
  ]);
  return {
    currentAdmittedSeq: Number(admittedRow[0]?.value ?? 0),
    totalWaiting: Number(waitingRow[0]?.value ?? 0),
  };
}

// ---------------------------------------------------------------------------
// Admissions

export async function findActiveAdmissionByEntry(entryId: string, exec: Executor = db) {
  const rows = await exec
    .select()
    .from(queueAdmissions)
    .where(and(eq(queueAdmissions.queueEntryId, entryId), eq(queueAdmissions.status, 'ACTIVE')))
    .limit(1);
  return rows[0] ?? null;
}

export async function findAdmissionByToken(tokenHash: string, userId: string, eventId: string) {
  const rows = await db
    .select()
    .from(queueAdmissions)
    .where(
      and(
        eq(queueAdmissions.tokenHash, tokenHash),
        eq(queueAdmissions.status, 'ACTIVE'),
        eq(queueAdmissions.userId, userId),
        eq(queueAdmissions.eventId, eventId),
        gt(queueAdmissions.expiresAt, new Date()),
      ),
    )
    .limit(1);
  return rows[0] ?? null;
}

// ---------------------------------------------------------------------------
// Idempotency keys (direct table approach, BR-011)

export async function findIdempotencyKey(userId: string, scope: string, key: string) {
  const rows = await db
    .select()
    .from(idempotencyKeys)
    .where(
      and(
        eq(idempotencyKeys.userId, userId),
        eq(idempotencyKeys.scope, scope),
        eq(idempotencyKeys.idempotencyKey, key),
      ),
    )
    .limit(1);
  return rows[0] ?? null;
}

export async function insertIdempotencyKey(
  values: typeof idempotencyKeys.$inferInsert,
  exec: Executor,
) {
  await exec.insert(idempotencyKeys).values(values);
}
