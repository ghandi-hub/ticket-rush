// Payment simulation service: simulate pay, admin refund (docs/06_API_SPEC.md §7).
import { and, eq, inArray, sql } from 'drizzle-orm';
import { ApiError, ERROR_CODES, canonicalSha256 } from '@ticketrush/shared';
import {
  db,
  orders,
  payments,
  queueAdmissions,
  queueEntries,
  reservationItems,
  reservations,
  seats,
  ticketCategories,
  tickets,
} from '@ticketrush/db';
import type { Tx } from '../audit/audit.service.js';
import { writeAuditLog } from '../audit/audit.service.js';
import { insertOutboxEvent } from '../outbox/outbox.service.js';
import * as idempotencyService from '../idempotency/idempotency.service.js';
import type { StoredResponse } from '../idempotency/idempotency.service.js';
import type { RefundSimulateInput, SimulatePaymentInput } from './orders.schema.js';
import { Queue } from 'bullmq';
import { QUEUE_NAMES, createQueueConnection } from '@ticketrush/queue';
import { paymentsTotal } from '@ticketrush/shared';

const PAY_SCOPE = 'POST:/api/v1/payments/simulate';
const REFUND_SCOPE = 'POST:/api/v1/payments/{id}/refund-simulate';
const LOCK_TIMEOUT_MS = '3000ms';
const STATEMENT_TIMEOUT_MS = '8000ms';
const DELAYED_SUCCESS_MS = 3000;

function isPgError(err: unknown, code: string): boolean {
  return typeof err === 'object' && err !== null && 'code' in err && (err as { code?: string }).code === code;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function withDeadlockRetry<T>(fn: () => Promise<T>, maxRetries = 2): Promise<T> {
  let attempt = 0;
  for (;;) {
    try {
      return await fn();
    } catch (err) {
      if (isPgError(err, '40P01') && attempt < maxRetries) {
        attempt += 1;
        await sleep(50 + Math.random() * 100);
        continue;
      }
      throw err;
    }
  }
}

async function setTxTimeouts(tx: Tx): Promise<void> {
  await tx.execute(sql.raw(`SET LOCAL lock_timeout = '${LOCK_TIMEOUT_MS}'`));
  await tx.execute(sql.raw(`SET LOCAL statement_timeout = '${STATEMENT_TIMEOUT_MS}'`));
}

/** 'PAY-' + base36 timestamp + '-' + 8 random hex chars. */
function generatePaymentReference(): string {
  let suffix = '';
  for (let i = 0; i < 8; i += 1) {
    suffix += Math.floor(Math.random() * 16).toString(16);
  }
  return `PAY-${Date.now().toString(36).toUpperCase()}-${suffix}`;
}

function throwUniqueViolation(): never {
  throw new ApiError(
    422,
    ERROR_CODES.INVALID_STATE_TRANSITION,
    'Order already has a succeeded payment',
  );
}

// ---------------------------------------------------------------------------
// POST /payments/simulate

export interface SimulatePaymentCtx {
  userId: string;
  role: string;
  body: SimulatePaymentInput;
  idempotencyKey: string;
  correlationId: string;
}

export async function simulatePayment(ctx: SimulatePaymentCtx): Promise<StoredResponse> {
  const requestHash = canonicalSha256({
    method: 'POST',
    path: '/api/v1/payments/simulate',
    body: ctx.body,
  });

  const idem = await idempotencyService.acquireOrReplay(
    ctx.userId,
    PAY_SCOPE,
    ctx.idempotencyKey,
    requestHash,
  );
  if (idem.type === 'REPLAY') {
    return idem.response;
  }

  // Spec: DELAYED_SUCCESS sleeps ~3s before the transaction commits.
  if (ctx.body.simulationMode === 'DELAYED_SUCCESS') {
    await sleep(DELAYED_SUCCESS_MS);
  }

  try {
    const result = await withDeadlockRetry(() =>
      db.transaction(async (tx) => {
        await setTxTimeouts(tx);

        const [order] = await tx
          .select()
          .from(orders)
          .where(eq(orders.id, ctx.body.orderId))
          .for('update');

        if (!order || (order.userId !== ctx.userId && ctx.role !== 'ADMIN')) {
          throw new ApiError(404, ERROR_CODES.NOT_FOUND, 'Order not found');
        }
        if (order.status !== 'PENDING_PAYMENT') {
          throw new ApiError(
            422,
            ERROR_CODES.INVALID_STATE_TRANSITION,
            `Order in status ${order.status} cannot be paid`,
          );
        }

        const [reservation] = await tx
          .select()
          .from(reservations)
          .where(eq(reservations.id, order.reservationId))
          .for('update');

        if (!reservation) {
          throw new ApiError(404, ERROR_CODES.RESERVATION_NOT_FOUND, 'Reservation not found');
        }
        if (reservation.expiresAt.getTime() <= Date.now()) {
          throw new ApiError(422, ERROR_CODES.RESERVATION_EXPIRED, 'Reservation has expired');
        }

        const mode = ctx.body.simulationMode;

        if (mode === 'FAILED') {
          const [payment] = await tx
            .insert(payments)
            .values({
              orderId: order.id,
              userId: order.userId,
              paymentReference: generatePaymentReference(),
              amount: order.totalAmount,
              currency: order.currency,
              simulationMode: mode,
              status: 'FAILED',
              failureReason: 'Simulated payment decline',
              processedAt: new Date(),
            })
            .returning();
          if (!payment) {
            throw new Error('payment insert returned no rows');
          }
          return { payment, orderStatus: 'PENDING_PAYMENT' as const };
        }

        // SUCCEEDED / DELAYED_SUCCESS.
        const [payment] = await tx
          .insert(payments)
          .values({
            orderId: order.id,
            userId: order.userId,
            paymentReference: generatePaymentReference(),
            amount: order.totalAmount,
            currency: order.currency,
            simulationMode: mode,
            status: 'SUCCEEDED',
            processedAt: new Date(),
          })
          .returning();
        if (!payment) {
          throw new Error('payment insert returned no rows');
        }

        await tx
          .update(orders)
          .set({ status: 'PAID', paidAt: new Date(), updatedAt: new Date() })
          .where(eq(orders.id, order.id));

        await tx
          .update(reservations)
          .set({ status: 'CONFIRMED', confirmedAt: new Date(), updatedAt: new Date() })
          .where(eq(reservations.id, reservation.id));

        // Seats: LOCKED under this reservation become SOLD.
        await tx
          .update(seats)
          .set({
            status: 'SOLD',
            lockedByReservationId: null,
            lockedUntil: null,
            updatedAt: new Date(),
          })
          .where(
            and(
              eq(seats.lockedByReservationId, reservation.id),
              eq(seats.status, 'LOCKED'),
            ),
          );

        // Waiting room: consume the admission, complete the queue entry.
        if (reservation.admissionId) {
          await tx
            .update(queueAdmissions)
            .set({ status: 'CONSUMED', consumedAt: new Date(), updatedAt: new Date() })
            .where(eq(queueAdmissions.id, reservation.admissionId));
        }
        await tx
          .update(queueEntries)
          .set({ status: 'COMPLETED', completedAt: new Date(), updatedAt: new Date() })
          .where(
            and(
              eq(queueEntries.userId, order.userId),
              eq(queueEntries.eventId, order.eventId),
              inArray(queueEntries.status, ['WAITING', 'ADMITTED']),
            ),
          );

        await insertOutboxEvent(tx, {
          aggregateType: 'ORDER',
          aggregateId: order.id,
          eventType: 'order.paid',
          payload: {
            orderId: order.id,
            orderNumber: order.orderNumber,
            paymentId: payment.id,
            paymentReference: payment.paymentReference,
            reservationId: reservation.id,
            eventId: order.eventId,
            userId: order.userId,
            totalAmount: order.totalAmount,
            currency: order.currency,
          },
          correlationId: ctx.correlationId,
        });

        return { payment, orderStatus: 'PAID' as const };
      }),
    );

    paymentsTotal.inc({
      simulation_mode: ctx.body.simulationMode,
      outcome: result.orderStatus === 'PAID' ? 'succeeded' : 'failed',
    });

    const response: StoredResponse = {
      statusCode: 200,
      body: { success: true, data: result },
    };

    // Enqueue e-ticket issuance only after the payment TX committed; a failure
    // here must not fail the payment response (scheduler sweeps as backstop).
    if (result.orderStatus === 'PAID') {
      try {
        const issueQueue = new Queue(QUEUE_NAMES.ISSUE_TICKETS, {
          connection: createQueueConnection(process.env.REDIS_URL ?? 'redis://localhost:6379'),
        });
        await issueQueue.add('issue-tickets', { orderId: result.payment.orderId }, {
          jobId: `issue-${result.payment.orderId}`,
        });
        await issueQueue.close();
      } catch (enqueueErr) {
        console.error(`[payments] failed to enqueue issue-tickets for order ${result.payment.orderId}`, enqueueErr);
      }
    }

    await idempotencyService.complete(ctx.userId, PAY_SCOPE, ctx.idempotencyKey, response);
    return response;
  } catch (err) {
    await idempotencyService.releaseOnFailure(ctx.userId, PAY_SCOPE, ctx.idempotencyKey);
    if (isPgError(err, '55P03')) {
      throw new ApiError(503, ERROR_CODES.LOCK_TIMEOUT, 'Could not acquire locks in time, please retry');
    }
    if (isPgError(err, '23505')) {
      throwUniqueViolation();
    }
    throw err;
  }
}

// ---------------------------------------------------------------------------
// POST /payments/:paymentId/refund-simulate (ADMIN)

export interface RefundSimulateCtx {
  adminUserId: string;
  paymentId: string;
  body: RefundSimulateInput;
  idempotencyKey: string;
  correlationId: string;
}

export async function refundSimulate(ctx: RefundSimulateCtx): Promise<StoredResponse> {
  const requestHash = canonicalSha256({
    method: 'POST',
    path: `/api/v1/payments/${ctx.paymentId}/refund-simulate`,
    body: ctx.body,
  });

  const idem = await idempotencyService.acquireOrReplay(
    ctx.adminUserId,
    REFUND_SCOPE,
    ctx.idempotencyKey,
    requestHash,
  );
  if (idem.type === 'REPLAY') {
    return idem.response;
  }

  try {
    const result = await withDeadlockRetry(() =>
      db.transaction(async (tx) => {
        await setTxTimeouts(tx);

        const [payment] = await tx
          .select()
          .from(payments)
          .where(eq(payments.id, ctx.paymentId))
          .for('update');

        if (!payment) {
          throw new ApiError(404, ERROR_CODES.NOT_FOUND, 'Payment not found');
        }
        if (payment.status !== 'SUCCEEDED') {
          throw new ApiError(
            422,
            ERROR_CODES.INVALID_STATE_TRANSITION,
            `Payment in status ${payment.status} cannot be refunded`,
          );
        }

        const [order] = await tx
          .select()
          .from(orders)
          .where(eq(orders.id, payment.orderId))
          .for('update');

        if (!order) {
          throw new ApiError(404, ERROR_CODES.ORDER_NOT_FOUND, 'Order not found');
        }

        await tx
          .update(payments)
          .set({ status: 'REFUNDED', refundedAt: new Date(), updatedAt: new Date() })
          .where(eq(payments.id, payment.id));

        await tx
          .update(orders)
          .set({ status: 'REFUNDED', refundedAt: new Date(), updatedAt: new Date() })
          .where(eq(orders.id, order.id));

        // M9 issues tickets; for now this voids 0 rows.
        const voided = await tx
          .update(tickets)
          .set({ status: 'VOIDED', voidedAt: new Date(), updatedAt: new Date() })
          .where(eq(tickets.orderId, order.id))
          .returning({ id: tickets.id });

        // Release SOLD seats and restore category inventory from the
        // reservation items.
        const [reservation] = await tx
          .select()
          .from(reservations)
          .where(eq(reservations.id, order.reservationId));

        let releasedSeatIds: Array<string> = [];
        if (reservation) {
          const items = await tx
            .select()
            .from(reservationItems)
            .where(eq(reservationItems.reservationId, reservation.id));

          const seatIds = items.map((i) => i.seatId).filter((id): id is string => id !== null);
          if (seatIds.length > 0) {
            const released = await tx
              .update(seats)
              .set({
                status: 'AVAILABLE',
                lockedByReservationId: null,
                lockedUntil: null,
                updatedAt: new Date(),
              })
              .where(
                and(
                  eq(seats.eventId, order.eventId),
                  eq(seats.status, 'SOLD'),
                  inArray(seats.id, seatIds),
                ),
              )
              .returning({ id: seats.id });
            releasedSeatIds = released.map((s) => s.id);
          }

          const perCategoryQty = new Map<string, number>();
          for (const item of items) {
            perCategoryQty.set(
              item.categoryId,
              (perCategoryQty.get(item.categoryId) ?? 0) + item.quantity,
            );
          }
          for (const [categoryId, qty] of perCategoryQty) {
            await tx
              .update(ticketCategories)
              .set({
                availableQuantity: sql`${ticketCategories.availableQuantity} + ${qty}`,
                updatedAt: new Date(),
              })
              .where(eq(ticketCategories.id, categoryId));
          }
        }

        await insertOutboxEvent(tx, {
          aggregateType: 'PAYMENT',
          aggregateId: payment.id,
          eventType: 'payment.refunded',
          payload: {
            paymentId: payment.id,
            paymentReference: payment.paymentReference,
            orderId: order.id,
            orderNumber: order.orderNumber,
            eventId: order.eventId,
            userId: order.userId,
            amount: payment.amount,
            currency: payment.currency,
            reason: ctx.body.reason,
            releasedSeatIds,
          },
          correlationId: ctx.correlationId,
        });

        await writeAuditLog(tx, {
          actorUserId: ctx.adminUserId,
          action: 'payment.refund',
          entityType: 'payment',
          entityId: payment.id,
          beforeState: { paymentStatus: payment.status, orderStatus: order.status },
          afterState: { paymentStatus: 'REFUNDED', orderStatus: 'REFUNDED', reason: ctx.body.reason },
          requestId: ctx.correlationId,
        });

        return {
          paymentStatus: 'REFUNDED' as const,
          orderStatus: 'REFUNDED' as const,
          voidedTicketCount: voided.length,
        };
      }),
    );

    const response: StoredResponse = {
      statusCode: 200,
      body: { success: true, data: result },
    };
    await idempotencyService.complete(
      ctx.adminUserId,
      REFUND_SCOPE,
      ctx.idempotencyKey,
      response,
    );
    return response;
  } catch (err) {
    await idempotencyService.releaseOnFailure(ctx.adminUserId, REFUND_SCOPE, ctx.idempotencyKey);
    if (isPgError(err, '55P03')) {
      throw new ApiError(503, ERROR_CODES.LOCK_TIMEOUT, 'Could not acquire locks in time, please retry');
    }
    throw err;
  }
}
