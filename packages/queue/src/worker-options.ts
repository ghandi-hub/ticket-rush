// Worker concurrency and retry policies (docs/11_ASYNC_JOBS.md §2).
import type { DefaultJobOptions } from 'bullmq';

export const QUEUE_CONCURRENCY: Record<string, number> = {
  'queue-admission': 2,
  'reservation-lifecycle': 5,
  'issue-tickets': 10,
  notifications: 15,
  maintenance: 1,
  'ticket-sweep': 1,
  'dead-letter-queue': 0,
};

export function defaultJobOptions(queue: string): DefaultJobOptions {
  const attempts = queue === 'queue-admission' || queue === 'maintenance' ? 3 : 5;
  const backoffMs =
    queue === 'issue-tickets' ? 3000 : queue === 'notifications' ? 5000 : 2000;
  return {
    attempts,
    backoff: { type: 'exponential', delay: backoffMs },
    removeOnComplete: { age: 86400, count: 1000 },
    removeOnFail: false,
  };
}
