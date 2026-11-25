import { lt, sql, or, isNotNull } from 'drizzle-orm';
import type { Worker } from 'bullmq';
import { db, idempotencyKeys, outboxEvents, sessions } from '@ticketrush/db';
import { sendToDeadLetter } from '@ticketrush/queue';

export async function cleanupIdempotencyKeys(): Promise<{ deleted: number }> {
  const result = await db
    .delete(idempotencyKeys)
    .where(lt(idempotencyKeys.expiresAt, sql`NOW()`))
    .returning({ id: idempotencyKeys.id });
  const deleted = result.length;
  if (deleted > 0) console.log(`[maintenance] cleaned ${deleted} idempotency keys`);
  return { deleted };
}

export async function cleanupOldOutbox(): Promise<{ deleted: number }> {
  const result = await db
    .delete(outboxEvents)
    .where(sql`${outboxEvents.status} = 'PUBLISHED' AND ${outboxEvents.publishedAt} < NOW() - INTERVAL '7 days'`)
    .returning({ id: outboxEvents.id });
  const deleted = result.length;
  if (deleted > 0) console.log(`[maintenance] cleaned ${deleted} old outbox events`);
  return { deleted };
}

export async function cleanupExpiredSessions(): Promise<{ deleted: number }> {
  const result = await db
    .delete(sessions)
    .where(
      or(
        lt(sessions.expiresAt, sql`NOW()`),
        sql`${sessions.revokedAt} IS NOT NULL AND ${sessions.revokedAt} < NOW() - INTERVAL '7 days'`
      )
    )
    .returning({ id: sessions.id });
  const deleted = result.length;
  if (deleted > 0) console.log(`[maintenance] cleaned ${deleted} expired sessions`);
  return { deleted };
}

// DLQ listener: jobs that exhausted their retries go to dead-letter-queue
// (docs/11_ASYNC_JOBS.md §7). Attach to every worker.
export function attachDlqListener(worker: Worker, queueName: string): void {
  worker.on('failed', async (job, err) => {
    const attemptsMade = job?.attemptsMade ?? 0;
    const attempts = job?.opts?.attempts ?? 1;
    if (!job || attemptsMade < attempts) return;
    const correlationId =
      typeof (job.data as { correlationId?: unknown })?.correlationId === 'string'
        ? (job.data as { correlationId: string }).correlationId
        : job.id ?? 'unknown';
    console.error(
      `[dlq] job ${queueName}/${job.name}#${job.id} exhausted ${attemptsMade} attempts, moving to dead-letter-queue (correlationId=${correlationId})`,
      err.stack ?? err.message,
    );
    try {
      await sendToDeadLetter(queueName, job.name, job.id ?? 'unknown', job.data ?? {}, err, err.stack);
    } catch (dlqErr) {
      console.error(`[dlq] failed to enqueue dead letter for ${queueName}/${job.name}#${job.id}`, dlqErr);
    }
  });
}
