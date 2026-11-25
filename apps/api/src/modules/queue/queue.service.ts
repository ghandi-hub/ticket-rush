// Queue service: virtual waiting room business logic (docs/06_API_SPEC.md §5,
// BR-011 idempotent join, docs/10_CONCURRENCY.md position calculation).
import { createHash, randomBytes } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { ApiError, ERROR_CODES, canonicalSha256, decryptAdmissionToken } from '@ticketrush/shared';
import { db, events } from '@ticketrush/db';
import { config } from '../../config.js';
import { redis } from '../../lib/redis.js';
import * as repo from './queue.repository.js';
import type { QueueAdmissionRow, QueueEntryRow } from './queue.repository.js';

const JOIN_SCOPE = 'queue:join';
const IDEMPOTENCY_TTL_HOURS = 24;
const STATUS_CACHE_TTL_SECONDS = 3;

export interface QueueUser {
  id: string;
}

function statusCacheKey(eventId: string, userId: string): string {
  return `queue:status:${eventId}:${userId}`;
}

function sha256Hex(value: string): string {
  return createHash('sha256').update(value, 'utf8').digest('hex');
}

export interface PositionInfo {
  positionAhead: number;
  estimatedWaitSeconds: number;
  currentAdmittedSeq: number;
  totalWaiting: number;
}

/** docs/10_CONCURRENCY.md: position = queueNumber - admittedSeq - 1; ETA = ceil(ahead / rate) * 60. */
export function computePosition(entry: QueueEntryRow, ratePerMinute: number, stats: {
  currentAdmittedSeq: number;
  totalWaiting: number;
}): PositionInfo {
  const positionAhead = Math.max(0, entry.queueNumber - stats.currentAdmittedSeq - 1);
  const estimatedWaitSeconds = Math.ceil(positionAhead / ratePerMinute) * 60;
  return {
    positionAhead,
    estimatedWaitSeconds,
    currentAdmittedSeq: stats.currentAdmittedSeq,
    totalWaiting: stats.totalWaiting,
  };
}

function toQueueEntryPayload(entry: QueueEntryRow, position: PositionInfo) {
  return {
    id: entry.id,
    eventId: entry.eventId,
    userId: entry.userId,
    queueNumber: entry.queueNumber,
    queueToken: entry.queueToken,
    status: entry.status,
    positionAhead: position.positionAhead,
    estimatedWaitSeconds: position.estimatedWaitSeconds,
    joinedAt: entry.joinedAt,
    lastHeartbeatAt: entry.lastHeartbeatAt,
  };
}

function admissionPayload(admission: QueueAdmissionRow, decryptedToken: string) {
  return {
    id: admission.id,
    admissionToken: decryptedToken,
    status: admission.status,
    expiresAt: admission.expiresAt,
  };
}

async function loadAdmission(entry: QueueEntryRow): Promise<QueueAdmissionRow | null> {
  const admission = await repo.findActiveAdmissionByEntry(entry.id);
  return admission ?? null;
}

// ---------------------------------------------------------------------------
// POST /events/:eventId/queue/join

export async function joinQueue(
  user: QueueUser,
  eventId: string,
  idempotencyKey: string,
  requestHashSeed: unknown,
): Promise<{ entry: QueueEntryRow; position: PositionInfo; created: boolean }> {
  // BR-011: an active entry (WAITING/ADMITTED) is returned as-is.
  const existing = await repo.findActiveEntry(eventId, user.id);
  if (existing) {
    const stats = await repo.getQueueStats(eventId);
    // Best-effort cache warm for subsequent /queue/status calls.
    await cacheStatus(eventId, user.id, stats);
    return {
      entry: existing,
      position: computePosition(existing, await rateFor(eventId), stats),
      created: false,
    };
  }

  const requestHash = canonicalSha256(requestHashSeed ?? eventId);

  try {
    const result = await db.transaction(async (tx) => {
      const event = await repo.lockEventForJoin(eventId, tx);
      if (!event) {
        if (!(await repo.eventExists(eventId, tx))) {
          throw ApiError.notFound('Event not found');
        }
        throw new ApiError(
          422,
          ERROR_CODES.INVALID_STATE_TRANSITION,
          'Waiting room is not open for this event',
        );
      }

      const queueNumber = await repo.nextQueueNumber(eventId, tx);
      const entry = await repo.insertQueueEntry(
        {
          eventId,
          userId: user.id,
          queueNumber,
          queueToken: randomBytes(32).toString('hex'),
          status: 'WAITING',
        },
        tx,
      );

      await repo.insertIdempotencyKey(
        {
          userId: user.id,
          scope: JOIN_SCOPE,
          idempotencyKey,
          requestHash,
          status: 'COMPLETED',
          responseStatus: 201,
          responseBody: { entryId: entry.id },
          expiresAt: new Date(Date.now() + IDEMPOTENCY_TTL_HOURS * 3600 * 1000),
        },
        tx,
      );

      return { entry, ratePerMinute: event.admissionRatePerMinute };
    });

    const stats = await repo.getQueueStats(eventId);
    const position = computePosition(result.entry, result.ratePerMinute, stats);
    await cacheStatus(eventId, user.id, stats);
    return { entry: result.entry, position, created: true };
  } catch (err) {
    // Unique violation: idempotency key or active-entry index lost the race.
    if (isUniqueViolation(err)) {
      const replay = await replayJoin(user, eventId, idempotencyKey);
      if (replay) return replay;
    }
    throw err;
  }
}

function isUniqueViolation(err: unknown): boolean {
  return typeof err === 'object' && err !== null && (err as { code?: string }).code === '23505';
}

/** Resolve a lost race: return the winner's entry (idempotency row or active entry). */
async function replayJoin(
  user: QueueUser,
  eventId: string,
  idempotencyKey: string,
): Promise<{ entry: QueueEntryRow; position: PositionInfo; created: false } | null> {
  const keyRow = await repo.findIdempotencyKey(user.id, JOIN_SCOPE, idempotencyKey);
  if (keyRow) {
    if (keyRow.requestHash !== canonicalSha256(eventId)) {
      throw new ApiError(409, ERROR_CODES.IDEMPOTENCY_KEY_REUSED, 'Idempotency-Key already used with a different request');
    }
    const entry = await repo.findActiveEntry(eventId, user.id) ?? await repo.findEntry(eventId, user.id);
    if (entry) {
      const stats = await repo.getQueueStats(eventId);
      return { entry, position: computePosition(entry, await rateFor(eventId), stats), created: false };
    }
  }
  const active = await repo.findActiveEntry(eventId, user.id);
  if (active) {
    const stats = await repo.getQueueStats(eventId);
    return { entry: active, position: computePosition(active, await rateFor(eventId), stats), created: false };
  }
  return null;
}

async function rateFor(eventId: string): Promise<number> {
  const rows = await db
    .select({ rate: events.admissionRatePerMinute })
    .from(events)
    .where(eq(events.id, eventId))
    .limit(1);
  return rows[0]?.rate ?? 60;
}

// ---------------------------------------------------------------------------
// Cache helpers

async function cacheStatus(
  eventId: string,
  userId: string,
  stats: { currentAdmittedSeq: number; totalWaiting: number },
): Promise<void> {
  try {
    await redis.set(
      statusCacheKey(eventId, userId),
      JSON.stringify(stats),
      'EX',
      STATUS_CACHE_TTL_SECONDS,
    );
  } catch {
    // Cache is best-effort; PostgreSQL is the source of truth.
  }
}

async function readCachedStatus(eventId: string, userId: string): Promise<{
  currentAdmittedSeq: number;
  totalWaiting: number;
} | null> {
  try {
    const raw = await redis.get(statusCacheKey(eventId, userId));
    if (!raw) return null;
    const parsed = JSON.parse(raw) as { currentAdmittedSeq: number; totalWaiting: number };
    if (typeof parsed.currentAdmittedSeq === 'number' && typeof parsed.totalWaiting === 'number') {
      return parsed;
    }
    return null;
  } catch {
    return null;
  }
}

async function invalidateStatusCache(eventId: string, userId: string): Promise<void> {
  try {
    await redis.del(statusCacheKey(eventId, userId));
  } catch {
    // Ignore cache errors.
  }
}

// ---------------------------------------------------------------------------
// GET /events/:eventId/queue/status

export async function getQueueStatus(user: QueueUser, eventId: string) {
  const entry = await repo.findEntry(eventId, user.id);
  if (!entry || entry.status === 'LEFT' || entry.status === 'CANCELLED') {
    throw ApiError.notFound('Queue entry not found');
  }

  let stats = await readCachedStatus(eventId, user.id);
  if (!stats) {
    stats = await repo.getQueueStats(eventId);
    await cacheStatus(eventId, user.id, stats);
  }

  const rate = await rateFor(eventId);
  const position = computePosition(entry, rate, stats);

  let admission = null;
  if (entry.status === 'ADMITTED') {
    const row = await loadAdmission(entry);
    if (row?.tokenEncrypted) {
      try {
        admission = admissionPayload(row, decryptAdmissionToken(row.tokenEncrypted, config.admission.encryptionKey));
      } catch {
        admission = { id: row.id, status: row.status, expiresAt: row.expiresAt };
      }
    }
  }

  return {
    queueEntry: toQueueEntryPayload(entry, position),
    admission,
  };
}

// ---------------------------------------------------------------------------
// POST /events/:eventId/queue/heartbeat

export async function heartbeat(user: QueueUser, eventId: string) {
  const entry = await repo.findActiveEntry(eventId, user.id);
  if (!entry) throw new ApiError(404, ERROR_CODES.QUEUE_NOT_FOUND, 'Not in queue');
  await repo.touchHeartbeat(entry.id);
  return { acknowledged: true, serverTime: new Date().toISOString() };
}

// ---------------------------------------------------------------------------
// DELETE /events/:eventId/queue/leave

export async function leaveQueue(user: QueueUser, eventId: string) {
  const entry = await repo.findActiveEntry(eventId, user.id);
  if (!entry) throw new ApiError(404, ERROR_CODES.QUEUE_NOT_FOUND, 'Not in queue');

  await db.transaction(async (tx) => {
    if (entry.status === 'ADMITTED') {
      await repo.revokeActiveAdmission(entry.id, tx);
    }
    await repo.leaveEntry(entry.id, tx);
  });

  await invalidateStatusCache(eventId, user.id);
  return { status: 'LEFT' as const };
}

// ---------------------------------------------------------------------------
// POST /events/:eventId/admission/verify

export async function verifyAdmission(user: QueueUser, eventId: string, rawToken: string) {
  const tokenHash = sha256Hex(rawToken);
  const admission = await repo.findAdmissionByToken(tokenHash, user.id, eventId);
  if (!admission) {
    throw new ApiError(403, ERROR_CODES.ADMISSION_INVALID, 'Admission token invalid or expired');
  }
  return { valid: true as const, admissionId: admission.id, expiresAt: admission.expiresAt };
}
