// Order service: checkout from reservation, list, get, cancel (docs/06_API_SPEC.md §7).
import { and, desc, eq, sql } from 'drizzle-orm';
import { ApiError, ERROR_CODES, canonicalSha256 } from '@ticketrush/shared';
import {
  db,
  orders,
  payments,
  reservationItems,
  reservations,
  seats,
  ticketCategories,
} from '@ticketrush/db';
import type { Tx } from '../audit/audit.service.js';
import { writeAuditLog } from '../audit/audit.service.js';
import { insertOutboxEvent } from '../outbox/outbox.service.js';
import * as idempotencyService from '../idempotency/idempotency.service.js';
import type { StoredResponse } from '../idempotency/idempotency.service.js';
import type { CheckoutInput, ListOrdersQuery } from './orders.schema.js';
import { checkoutsTotal, paymentsTotal } from '@ticketrush/shared';

const SCOPE = 'POST:/api/v1/orders/checkout';
const LOCK_TIMEOUT_MS = '3000ms';
const STATEMENT_TIMEOUT_MS = '8000ms';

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

/** 'TR-' + base36 timestamp + '-' + 6 random uppercase alnum, <= 32 chars. */
function generateOrderNumber(): string {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';
  let suffix = '';
  for (let i = 0; i < 6; i += 1) {
    suffix += alphabet[Math.floor(Math.random() * alphabet.length)];
  }
  return `TR-${Date.now().toString(36).toUpperCase()}-${suffix}`;
}

// ---------------------------------------------------------------------------
// POST /orders/checkout

export interface CheckoutCtx {
  userId: string;
  role: string;
  body: CheckoutInput;
  idempotencyKey: string;
  correlationId: string;
}

export async function checkout(ctx: CheckoutCtx): Promise<StoredResponse> {
  const requestHash = canonicalSha256({
    method: 'POST',
    path: '/api/v1/orders/checkout',
    body: ctx.body,
  });

  const idem = await idempotencyService.acquireOrReplay(
    ctx.userId,
    SCOPE,
    ctx.idempotencyKey,
    requestHash,
  );
  if (idem.type === 'REPLAY') {
    return idem.response;
  }

  try {
    const order = await withDeadlockRetry(() =>
      db.transaction(async (tx) => {
        await setTxTimeouts(tx);

        const [reservation] = await tx
          .select()
          .from(reservations)
          .where(eq(reservations.id, ctx.body.reservationId))
          .for('update');

        if (!reservation) {
          throw new ApiError(404, ERROR_CODES.RESERVATION_NOT_FOUND, 'Reservation not found');
        }
        if (reservation.userId !== ctx.userId && ctx.role !== 'ADMIN') {
          throw new ApiError(403, ERROR_CODES.FORBIDDEN, 'Not the reservation owner');
        }
        if (
          reservation.status === 'ACTIVE' &&
          reservation.expiresAt.getTime() <= Date.now()
        ) {
          throw new ApiError(422, ERROR_CODES.RESERVATION_EXPIRED, 'Reservation has expired');
        }
        if (reservation.status !== 'ACTIVE') {
          throw new ApiError(
            422,
            ERROR_CODES.INVALID_STATE_TRANSITION,
            `Reservation in status ${reservation.status} cannot be checked out`,
          );
        }

        await tx
          .update(reservations)
          .set({ status: 'CHECKOUT_IN_PROGRESS', updatedAt: new Date() })
          .where(eq(reservations.id, reservation.id));

        const [order] = await tx
          .insert(orders)
          .values({
            orderNumber: generateOrderNumber(),
            reservationId: reservation.id,
            eventId: reservation.eventId,
            userId: reservation.userId,
            status: 'PENDING_PAYMENT',
            totalQuantity: reservation.totalQuantity,
            totalAmount: reservation.totalAmount,
            currency: reservation.currency,
          })
          .returning();
        if (!order) {
          throw new Error('order insert returned no rows');
        }

        await insertOutboxEvent(tx, {
          aggregateType: 'ORDER',
          aggregateId: order.id,
          eventType: 'order.created',
          payload: {
            orderId: order.id,
            orderNumber: order.orderNumber,
            reservationId: reservation.id,
            eventId: reservation.eventId,
            userId: reservation.userId,
            totalQuantity: order.totalQuantity,
            totalAmount: order.totalAmount,
            currency: order.currency,
          },
          correlationId: ctx.correlationId,
        });

        return order;
      }),
    );

    checkoutsTotal.inc({ outcome: 'success' });
    const response: StoredResponse = {
      statusCode: 201,
      body: { success: true, data: { order } },
    };
    await idempotencyService.complete(ctx.userId, SCOPE, ctx.idempotencyKey, response);
    return response;
  } catch (err) {
    checkoutsTotal.inc({ outcome: 'failed' });
    await idempotencyService.releaseOnFailure(ctx.userId, SCOPE, ctx.idempotencyKey);
    if (isPgError(err, '55P03')) {
      throw new ApiError(503, ERROR_CODES.LOCK_TIMEOUT, 'Could not acquire locks in time, please retry');
    }
    throw err;
  }
}

// ---------------------------------------------------------------------------
// GET /orders

export async function listOrders(
  userId: string,
  query: ListOrdersQuery,
): Promise<{
  orders: Array<typeof orders.$inferSelect>;
  page: number;
  limit: number;
  total: number;
}> {
  const conditions = [eq(orders.userId, userId)];
  if (query.status) {
    conditions.push(eq(orders.status, query.status));
  }
  const where = and(...conditions);

  const [row] = await db
    .select({ total: sql<string>`count(*)` })
    .from(orders)
    .where(where);

  const rows = await db
    .select()
    .from(orders)
    .where(where)
    .orderBy(desc(orders.createdAt))
    .limit(query.limit)
    .offset((query.page - 1) * query.limit);

  return { orders: rows, page: query.page, limit: query.limit, total: Number(row?.total ?? 0) };
}

// ---------------------------------------------------------------------------
// GET /admin/orders (ADMIN)

export async function adminListOrders(
  query: ListOrdersQuery & { eventId?: string },
): Promise<{
  orders: Array<typeof orders.$inferSelect>;
  page: number;
  limit: number;
  total: number;
}> {
  const conditions = [];
  if (query.status) {
    conditions.push(eq(orders.status, query.status));
  }
  if (query.eventId) {
    conditions.push(eq(orders.eventId, query.eventId));
  }
  const where = conditions.length > 0 ? and(...conditions) : undefined;

  const [row] = await db
    .select({ total: sql<string>`count(*)` })
    .from(orders)
    .where(where);

  const rows = await db
    .select()
    .from(orders)
    .where(where)
    .orderBy(desc(orders.createdAt))
    .limit(query.limit)
    .offset((query.page - 1) * query.limit);

  return { orders: rows, page: query.page, limit: query.limit, total: Number(row?.total ?? 0) };
}

// ---------------------------------------------------------------------------
// GET /orders/:orderId

export async function getOrder(
  userId: string,
  role: string,
  orderId: string,
): Promise<{
  order: typeof orders.$inferSelect;
  payments: Array<typeof import('@ticketrush/db').payments.$inferSelect>;
  tickets: Array<never>;
}> {
  const [order] = await db.select().from(orders).where(eq(orders.id, orderId));
  if (!order || (order.userId !== userId && role !== 'ADMIN')) {
    throw new ApiError(404, ERROR_CODES.NOT_FOUND, 'Order not found');
  }

  const orderPayments = await db
    .select()
    .from(payments)
    .where(eq(payments.orderId, order.id))
    .orderBy(desc(payments.createdAt));

  return { order, payments: orderPayments, tickets: [] as never[] };
}

// ---------------------------------------------------------------------------
// POST /orders/:orderId/cancel

export async function cancelOrder(
  userId: string,
  role: string,
  orderId: string,
  correlationId: string,
): Promise<{ orderId: string; status: 'CANCELLED' }> {
  return withDeadlockRetry(() =>
    db.transaction(async (tx) => {
      await setTxTimeouts(tx);

      const [order] = await tx
        .select()
        .from(orders)
        .where(eq(orders.id, orderId))
        .for('update');

      if (!order || (order.userId !== userId && role !== 'ADMIN')) {
        throw new ApiError(404, ERROR_CODES.NOT_FOUND, 'Order not found');
      }
      if (order.status !== 'PENDING_PAYMENT') {
        throw new ApiError(
          422,
          ERROR_CODES.INVALID_STATE_TRANSITION,
          `Order in status ${order.status} cannot be cancelled`,
        );
      }

      await tx
        .update(orders)
        .set({ status: 'CANCELLED', cancelledAt: new Date(), updatedAt: new Date() })
        .where(eq(orders.id, order.id));

      // Cancel the linked reservation and release its inventory, but only if
      // the reservation has not already been cancelled elsewhere.
      const [reservation] = await tx
        .select()
        .from(reservations)
        .where(eq(reservations.id, order.reservationId))
        .for('update');

      let releasedSeatIds: Array<string> = [];
      if (reservation && reservation.status !== 'CANCELLED') {
        await tx
          .update(reservations)
          .set({ status: 'CANCELLED', cancelledAt: new Date(), updatedAt: new Date() })
          .where(eq(reservations.id, reservation.id));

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
              eq(seats.lockedByReservationId, reservation.id),
              eq(seats.status, 'LOCKED'),
            ),
          )
          .returning({ id: seats.id });
        releasedSeatIds = released.map((s) => s.id);

        const items = await tx
          .select()
          .from(reservationItems)
          .where(eq(reservationItems.reservationId, reservation.id));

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
        aggregateType: 'ORDER',
        aggregateId: order.id,
        eventType: 'order.cancelled',
        payload: {
          orderId: order.id,
          orderNumber: order.orderNumber,
          reservationId: order.reservationId,
          eventId: order.eventId,
          userId: order.userId,
          releasedSeatIds,
        },
        correlationId,
      });

      await writeAuditLog(tx, {
        actorUserId: userId,
        action: 'order.cancel',
        entityType: 'order',
        entityId: order.id,
        beforeState: { status: order.status },
        afterState: { status: 'CANCELLED' },
        requestId: correlationId,
      });

      return { orderId: order.id, status: 'CANCELLED' as const };
    }),
  );
}
