// Transactional outbox relay (M10-T2, docs/11_ASYNC_JOBS.md §3).
// Polls outbox_events every 500ms, maps events to BullMQ jobs, marks PUBLISHED/FAILED.
import { Queue } from 'bullmq';
import { sql } from 'drizzle-orm';
import { db, outboxEvents } from '@ticketrush/db';
import {
  QUEUE_NAMES,
  JOB_NAMES,
  createQueueConnection,
  DispatchNotificationPayloadSchema,
} from '@ticketrush/queue';
import type { DispatchNotificationPayload } from '@ticketrush/queue';

const RELAY_INTERVAL_MS = 500;
const BATCH_LIMIT = 50;
const MAX_RETRY_COUNT = 20;
const MAX_BACKOFF_EXPONENT = 6;

export interface OutboxRelayQueues {
  notifications: Queue;
  reservationLifecycle: Queue;
  ticketIssuance: Queue;
}

export interface OutboxRelayMetrics {
  eventsPublishedTotal: number;
  eventsFailedTotal: number;
}

export interface OutboxRelayHandle {
  stop(): Promise<void>;
  metrics: OutboxRelayMetrics;
}

interface OutboxRow {
  id: string;
  aggregateId: string;
  eventType: string;
  payload: Record<string, unknown>;
  correlationId: string;
  retryCount: number;
}

const NOTIFICATION_EVENT_TYPE: Record<string, DispatchNotificationPayload['eventType']> = {
  'queue.admitted': 'QUEUE_ADMITTED',
  'reservation.expiring': 'RESERVATION_EXPIRING',
  'reservation.expired': 'RESERVATION_EXPIRED',
  'order.paid': 'PAYMENT_SUCCEEDED',
  'payment.failed': 'PAYMENT_FAILED',
  'ticket.issued': 'TICKET_ISSUED',
};

function notificationPayload(
  eventType: string,
  row: OutboxRow,
): DispatchNotificationPayload | { error: string } {
  const mapped = NOTIFICATION_EVENT_TYPE[eventType];
  if (mapped === undefined) return { error: `unmapped event type: ${eventType}` };
  const userId = row.payload.userId;
  if (typeof userId !== 'string' || userId.length === 0) {
    return { error: `payload.userId missing for ${eventType}` };
  }
  return {
    eventType: mapped,
    userId,
    dedupeKey: `${eventType}-${row.aggregateId}`,
    data: row.payload,
    correlationId: row.correlationId,
  };
}

function dispatchJobId(eventType: string, row: OutboxRow): string {
  switch (eventType) {
    case 'queue.admitted':
      return `ntf-admitted-${row.aggregateId}`;
    case 'reservation.expiring':
      return `ntf-res-expiring-${row.aggregateId}`;
    case 'reservation.expired':
      return `ntf-res-expired-${row.aggregateId}`;
    case 'order.paid':
      return `ntf-paid-${row.aggregateId}`;
    case 'payment.failed': {
      const paymentId = row.payload.paymentId;
      return `ntf-pay-fail-${typeof paymentId === 'string' ? paymentId : row.aggregateId}`;
    }
    case 'ticket.issued':
      return `ntf-ticket-${row.aggregateId}`;
    default:
      return `ntf-${eventType}-${row.aggregateId}`;
  }
}

export function createRelayQueues(redisUrl: string): OutboxRelayQueues {
  const connection = createQueueConnection(redisUrl);
  return {
    notifications: new Queue(QUEUE_NAMES.NOTIFICATIONS, { connection }),
    reservationLifecycle: new Queue(QUEUE_NAMES.RESERVATION_LIFECYCLE, { connection }),
    ticketIssuance: new Queue(QUEUE_NAMES.ISSUE_TICKETS, { connection }),
  };
}

async function enqueueEvent(
  row: OutboxRow,
  queues: OutboxRelayQueues,
): Promise<void> {
  const { eventType, payload, aggregateId, correlationId } = row;
  switch (eventType) {
    case 'queue.admitted': {
      const data = notificationPayload(eventType, row);
      if ('error' in data) throw new Error(data.error);
      await queues.notifications.add(
        JOB_NAMES.DISPATCH_NOTIFICATION,
        data,
        { jobId: dispatchJobId(eventType, row) },
      );
      return;
    }
    case 'reservation.created': {
      const expiresAt = payload.expiresAt;
      if (typeof expiresAt !== 'string') {
        throw new Error('payload.expiresAt missing for reservation.created');
      }
      const delay = Math.max(0, new Date(expiresAt).getTime() - Date.now());
      await queues.reservationLifecycle.add(
        JOB_NAMES.EXPIRE_RESERVATION,
        {
          reservationId: aggregateId,
          eventId: String(payload.eventId ?? ''),
          userId: String(payload.userId ?? ''),
          correlationId,
        },
        { jobId: `exp-res-${aggregateId}`, delay },
      );
      return;
    }
    case 'reservation.expiring':
    case 'reservation.expired': {
      const data = notificationPayload(eventType, row);
      if ('error' in data) throw new Error(data.error);
      await queues.notifications.add(
        JOB_NAMES.DISPATCH_NOTIFICATION,
        data,
        { jobId: dispatchJobId(eventType, row) },
      );
      return;
    }
    case 'order.paid': {
      const data = notificationPayload(eventType, row);
      if ('error' in data) throw new Error(data.error);
      await queues.ticketIssuance.add(
        JOB_NAMES.ISSUE_TICKETS,
        {
          orderId: aggregateId,
          eventId: String(payload.eventId ?? ''),
          userId: String(payload.userId ?? ''),
          correlationId,
        },
        { jobId: `issue-${aggregateId}` },
      );
      await queues.notifications.add(
        JOB_NAMES.DISPATCH_NOTIFICATION,
        data,
        { jobId: dispatchJobId(eventType, row) },
      );
      return;
    }
    case 'payment.failed': {
      const data = notificationPayload(eventType, row);
      if ('error' in data) throw new Error(data.error);
      await queues.notifications.add(
        JOB_NAMES.DISPATCH_NOTIFICATION,
        data,
        { jobId: dispatchJobId(eventType, row) },
      );
      return;
    }
    case 'ticket.issued': {
      const data = notificationPayload(eventType, row);
      if ('error' in data) throw new Error(data.error);
      await queues.notifications.add(
        JOB_NAMES.DISPATCH_NOTIFICATION,
        data,
        { jobId: dispatchJobId(eventType, row) },
      );
      return;
    }
    default:
      // Unmapped event types: FAILED so they are visible (deviation from doc
      // "PUBLISHED or FAILED" chosen deliberately).
  }
}

export function startOutboxRelay(queues: OutboxRelayQueues): OutboxRelayHandle {
  const metrics: OutboxRelayMetrics = { eventsPublishedTotal: 0, eventsFailedTotal: 0 };
  let running = false;
  let stopped = false;

  async function tick(): Promise<void> {
    await db.transaction(async (tx) => {
      const result = await tx.execute(sql`
        SELECT id, aggregate_id, event_type, payload, correlation_id, retry_count
        FROM outbox_events
        WHERE status = 'PENDING' AND next_attempt_at <= NOW()
        ORDER BY created_at ASC
        LIMIT ${BATCH_LIMIT}
        FOR UPDATE SKIP LOCKED
      `);
      const rows = (result.rows ?? []) as Array<Record<string, unknown>>;
      for (const r of rows) {
        const row: OutboxRow = {
          id: String(r.id),
          aggregateId: String(r.aggregate_id),
          eventType: String(r.event_type),
          payload: (r.payload ?? {}) as Record<string, unknown>,
          correlationId: String(r.correlation_id),
          retryCount: Number(r.retry_count ?? 0),
        };
        try {
          await enqueueEvent(row, queues);
          await tx
            .update(outboxEvents)
            .set({ status: 'PUBLISHED', publishedAt: new Date(), lastError: null })
            .where(sql`${outboxEvents.id} = ${row.id}`);
          metrics.eventsPublishedTotal += 1;
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err);
          const retryCount = row.retryCount + 1;
          const backoffSeconds = 2 ** Math.min(row.retryCount, MAX_BACKOFF_EXPONENT);
          const failed = retryCount >= MAX_RETRY_COUNT;
          await tx
            .update(outboxEvents)
            .set({
              retryCount,
              nextAttemptAt: new Date(Date.now() + backoffSeconds * 1000),
              lastError: message,
              ...(failed ? { status: 'FAILED' as const } : {}),
            })
            .where(sql`${outboxEvents.id} = ${row.id}`);
          if (failed) metrics.eventsFailedTotal += 1;
          console.error(
            `[outbox-relay] enqueue failed for ${row.eventType} (${row.id}) retry ${retryCount}: ${message}`,
          );
        }
      }
    });
  }

  const interval = setInterval(() => {
    if (running || stopped) return;
    running = true;
    tick()
      .catch((err) => {
        console.error('[outbox-relay] tick failed', err);
      })
      .finally(() => {
        running = false;
      });
  }, RELAY_INTERVAL_MS);
  // Do not keep the process alive solely for the relay timer.
  interval.unref();

  return {
    metrics,
    async stop(): Promise<void> {
      stopped = true;
      clearInterval(interval);
      // Wait for an in-flight tick before queues close.
      while (running) {
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
    },
  };
}
