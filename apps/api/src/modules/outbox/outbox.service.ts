// Outbox helper: services insert PENDING rows inside their own transactions;
// a relay publishes them later.
import { outboxEvents } from '@ticketrush/db';
import type { Executor } from '../audit/audit.service.js';

export interface OutboxEventInput {
  aggregateType: string;
  aggregateId: string;
  eventType: string;
  payload: unknown;
  correlationId: string;
}

/** Insert one outbox_events row with status PENDING using the given executor. */
export async function insertOutboxEvent(tx: Executor, input: OutboxEventInput): Promise<void> {
  await tx.insert(outboxEvents).values({
    aggregateType: input.aggregateType,
    aggregateId: input.aggregateId,
    eventType: input.eventType,
    payload: input.payload as object,
    correlationId: input.correlationId,
    status: 'PENDING',
  });
}
