// BullMQ scheduler: upserts repeatable jobs (M6-T1, docs/11_ASYNC_JOBS.md §3).
import { Queue } from 'bullmq';
import { QUEUE_NAMES, createQueueConnection } from '@ticketrush/queue';

const REDIS_URL = process.env.REDIS_URL ?? 'redis://localhost:6379';

const ADMIT_BATCH_EVERY_MS = 10_000;
const EXPIRE_ADMISSIONS_EVERY_MS = 30_000;
const SWEEP_UNISSUED_EVERY_MS = 60_000;

const queue = new Queue(QUEUE_NAMES.QUEUE_ADMISSION, {
  connection: createQueueConnection(REDIS_URL),
});

const sweepQueue = new Queue(QUEUE_NAMES.TICKET_SWEEP, {
  connection: createQueueConnection(REDIS_URL),
});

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
  console.log(
    `[scheduler] repeatable jobs upserted: admit-batch every ${ADMIT_BATCH_EVERY_MS}ms, expire-admissions every ${EXPIRE_ADMISSIONS_EVERY_MS}ms, sweep-unissued every ${SWEEP_UNISSUED_EVERY_MS}ms`,
  );
}

upsertRepeatableJobs().catch((err) => {
  console.error('fatal: failed to upsert repeatable jobs', err);
  process.exit(1);
});

console.log(`[scheduler] running (redis=${REDIS_URL})`);

async function shutdown(signal: string): Promise<void> {
  console.log(`[scheduler] ${signal} received, closing queue`);
  try {
    await Promise.all([queue.close(), sweepQueue.close()]);
  } finally {
    process.exit(0);
  }
}
process.on('SIGTERM', () => void shutdown('SIGTERM'));
process.on('SIGINT', () => void shutdown('SIGINT'));
