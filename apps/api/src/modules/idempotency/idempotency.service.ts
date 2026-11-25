// Idempotency key store (docs/10_CONCURRENCY.md §5, table 4.13).
// acquireOrReplay runs OUTSIDE the main transaction so IN_PROGRESS is
// immediately visible to parallel requests.
import { and, eq } from 'drizzle-orm';
import { ApiError, ERROR_CODES } from '@ticketrush/shared';
import { db, idempotencyKeys } from '@ticketrush/db';
import { idempotencyReplaysTotal } from '@ticketrush/shared';

const IDEMPOTENCY_TTL_MS = 24 * 60 * 60 * 1000;

export interface StoredResponse {
  statusCode: number;
  body: unknown;
}

export type AcquireResult =
  | { type: 'ACQUIRED' }
  | { type: 'REPLAY'; response: StoredResponse };

function keyFilter(userId: string, scope: string, key: string) {
  return and(
    eq(idempotencyKeys.userId, userId),
    eq(idempotencyKeys.scope, scope),
    eq(idempotencyKeys.idempotencyKey, key),
  );
}

/**
 * Atomically claim the (userId, scope, key) slot.
 * - Insert wins -> ACQUIRED.
 * - Same requestHash, COMPLETED -> REPLAY with the stored response.
 * - Same requestHash, IN_PROGRESS -> 409 IDEMPOTENCY_CONFLICT.
 * - Different requestHash -> 422 IDEMPOTENCY_PAYLOAD_MISMATCH.
 * - FAILED -> delete the row and re-acquire.
 */
export async function acquireOrReplay(
  userId: string,
  scope: string,
  key: string,
  requestHash: string,
): Promise<AcquireResult> {
  const inserted = await db
    .insert(idempotencyKeys)
    .values({
      userId,
      scope,
      idempotencyKey: key,
      requestHash,
      status: 'IN_PROGRESS',
      expiresAt: new Date(Date.now() + IDEMPOTENCY_TTL_MS),
    })
    .onConflictDoNothing()
    .returning({ id: idempotencyKeys.id });

  if (inserted.length > 0) {
    return { type: 'ACQUIRED' };
  }

  const [existing] = await db
    .select()
    .from(idempotencyKeys)
    .where(keyFilter(userId, scope, key));

  if (!existing) {
    // Row vanished between insert conflict and select (FAILED cleanup race).
    return { type: 'ACQUIRED' };
  }

  if (existing.requestHash !== requestHash) {
    throw new ApiError(
      422,
      ERROR_CODES.IDEMPOTENCY_PAYLOAD_MISMATCH,
      'Idempotency-Key was already used with a different request payload',
    );
  }

  if (existing.status === 'IN_PROGRESS') {
    throw new ApiError(
      409,
      ERROR_CODES.IDEMPOTENCY_CONFLICT,
      'A request with this Idempotency-Key is still in progress',
    );
  }

  if (existing.status === 'COMPLETED') {
    idempotencyReplaysTotal.inc({ scope });
    return {
      type: 'REPLAY',
      response: {
        statusCode: existing.responseStatus ?? 200,
        body: existing.responseBody,
      },
    };
  }

  // FAILED: remove and let the caller re-acquire.
  await db.delete(idempotencyKeys).where(keyFilter(userId, scope, key));
  return { type: 'ACQUIRED' };
}

/** Mark the key COMPLETED with the final response (call after commit). */
export async function complete(
  userId: string,
  scope: string,
  key: string,
  response: StoredResponse,
): Promise<void> {
  await db
    .update(idempotencyKeys)
    .set({
      status: 'COMPLETED',
      responseStatus: response.statusCode,
      responseBody: response.body as object,
      updatedAt: new Date(),
    })
    .where(keyFilter(userId, scope, key));
}

/** Remove an IN_PROGRESS key so a failed request can be retried. */
export async function releaseOnFailure(
  userId: string,
  scope: string,
  key: string,
): Promise<void> {
  await db
    .delete(idempotencyKeys)
    .where(and(keyFilter(userId, scope, key), eq(idempotencyKeys.status, 'IN_PROGRESS')));
}
