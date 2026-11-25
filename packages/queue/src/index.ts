// BullMQ queue definitions (docs/11_ASYNC_JOBS.md §2).
import type { ConnectionOptions } from 'bullmq';

export const QUEUE_NAMES = {
  QUEUE_ADMISSION: 'queue-admission',
  RESERVATION_LIFECYCLE: 'reservation-lifecycle',
  NOTIFICATIONS: 'notifications',
  MAINTENANCE: 'maintenance',
  ISSUE_TICKETS: 'issue-tickets',
  DEAD_LETTER: 'dead-letter-queue',
  TICKET_SWEEP: 'ticket-sweep',
} as const;

export const JOB_NAMES = {
  ADMIT_BATCH: 'admit-batch',
  EXPIRE_ADMISSIONS: 'expire-admissions',
  EXPIRE_RESERVATION: 'expire-reservation',
  CLEANUP_EXPIRED_RESERVATIONS: 'cleanup-expired-reservations',
  NOTIFY_EXPIRING_RESERVATIONS: 'notify-expiring-reservations',
  ISSUE_TICKETS: 'issue-tickets',
  DISPATCH_NOTIFICATION: 'dispatch-notification',
  SEND_WEB_PUSH: 'send-web-push',
  SEND_EMAIL: 'send-email',
  CLEANUP_IDEMPOTENCY_KEYS: 'cleanup-idempotency-keys',
  CLEANUP_OLD_OUTBOX: 'cleanup-old-outbox',
  CLEANUP_EXPIRED_SESSIONS: 'cleanup-expired-sessions',
  DLQ_ENTRY: 'dlq-entry',
  SWEEP_UNISSUED: 'sweep-unissued',
} as const;

/** BullMQ connection options for ioredis (maxRetriesPerRequest: null is required by Workers). */
export function createQueueConnection(url: string): ConnectionOptions {
  return {
    url,
    maxRetriesPerRequest: null,
  };
}

export * from './schemas.js';
export * from './worker-options.js';
export * from './dlq.js';
