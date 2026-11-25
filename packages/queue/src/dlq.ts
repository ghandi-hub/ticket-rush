// Dead-letter queue helper (docs/11_ASYNC_JOBS.md §7).
import { Queue } from 'bullmq';
import { createQueueConnection, JOB_NAMES, QUEUE_NAMES } from './index.js';

export async function sendToDeadLetter(
  queue: string,
  jobName: string,
  jobId: string,
  payload: unknown,
  error: Error,
  stack?: string,
): Promise<void> {
  const dlq = new Queue(QUEUE_NAMES.DEAD_LETTER, {
    connection: createQueueConnection(process.env.REDIS_URL ?? 'redis://localhost:6379'),
  });
  try {
    await dlq.add(JOB_NAMES.DLQ_ENTRY, {
      originalQueue: queue,
      originalJobName: jobName,
      originalJobId: jobId,
      payload: JSON.stringify(payload ?? null),
      errorMessage: error.message,
      stack,
      failedAt: new Date().toISOString(),
    }, {
      jobId: `dlq-${queue}-${jobId}`,
    });
  } finally {
    await dlq.close();
  }
}
