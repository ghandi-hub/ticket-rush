// BullMQ queue definitions (docs/11_ASYNC_JOBS.md §2).
import type { ConnectionOptions } from 'bullmq';

export const QUEUE_NAMES = {
  QUEUE_ADMISSION: 'queue-admission',
  RESERVATION_LIFECYCLE: 'reservation-lifecycle',
  NOTIFICATIONS: 'notifications',
  MAINTENANCE: 'maintenance',
  ISSUE_TICKETS: 'issue-tickets',
  TICKET_SWEEP: 'ticket-sweep',
} as const;

// Recurring jobs (payloads intentionally empty for now; full payloads come
// in later milestones).
export interface AdmitBatchJobData {}

export interface ExpireAdmissionsJobData {}

export interface IssueTicketsJobData { orderId: string }

export interface SweepUnissuedJobData {}

export const JOB_NAMES = {
  ADMIT_BATCH: 'admit-batch',
  EXPIRE_ADMISSIONS: 'expire-admissions',
} as const;

/** BullMQ connection options for ioredis (maxRetriesPerRequest: null is required by Workers). */
export function createQueueConnection(url: string): ConnectionOptions {
  return {
    url,
    maxRetriesPerRequest: null,
  };
}
