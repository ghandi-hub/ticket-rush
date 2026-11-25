// Reservation service (docs/10_CONCURRENCY.md §3 exact algorithm).
import { and, asc, eq, gt, inArray, sql } from 'drizzle-orm';
import { ApiError, ERROR_CODES, canonicalSha256, sha256Hex } from '@ticketrush/shared';
import {
  db,
  events,
  orders,
  queueAdmissions,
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
import type { CreateReservationInput, ReservationItemInput } from './reservations.schema.js';
import { reservationsCreatedTotal } from '@ticketrush/shared';

const SCOPE = 'POST:/api/v1/reservations';
const LOCK_TIMEOUT_MS = '3000ms';
const STATEMENT_TIMEOUT_MS = '8000ms';
const DEADLOCK_RETRIES = 2;

export interface CreateReservationCtx {
  userId: string;
  idempotencyKey: string;
  admissionToken?: string;
  body: CreateReservationInput;
  correlationId: string;
}

interface DomainErrorShape {
  statusCode: number;
  code: string;
  message: string;
  details?: unknown;
}

function domainError(statusCode: number, code: string, message: string, details?: unknown): ApiError {
  return new ApiError(statusCode, code, message, details);
}

function isPgError(err: unknown, code: string): boolean {
  return typeof err === 'object' && err !== null && 'code' in err && (err as { code?: string }).code === code;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** Retry helper for unexpected 40P01 deadlocks (docs/10_CONCURRENCY.md §2.4). */
async function withDeadlockRetry<T>(fn: () => Promise<T>, maxRetries = DEADLOCK_RETRIES): Promise<T> {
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

function computeRequestedTotalQuantity(items: ReservationItemInput[]): number {
  return items.reduce((sum, item) => sum + (item.seatIds?.length ?? item.quantity ?? 0), 0);
}

/** Sum of quantities across the user's ACTIVE / CHECKOUT_IN_PROGRESS / CONFIRMED reservations. */
async function countUserActiveAndIssuedTickets(
  tx: Tx,
  userId: string,
  eventId: string,
): Promise<number> {
  const [row] = await tx
    .select({ total: sql<string>`coalesce(sum(${reservationItems.quantity}), 0)` })
    .from(reservationItems)
    .innerJoin(reservations, eq(reservationItems.reservationId, reservations.id))
    .where(
      and(
        eq(reservations.userId, userId),
        eq(reservations.eventId, eventId),
        inArray(reservations.status, ['ACTIVE', 'CHECKOUT_IN_PROGRESS', 'CONFIRMED']),
      ),
    );
  return Number(row?.total ?? 0);
}

async function setTxTimeouts(tx: Tx): Promise<void> {
  await tx.execute(sql.raw(`SET LOCAL lock_timeout = '${LOCK_TIMEOUT_MS}'`));
  await tx.execute(sql.raw(`SET LOCAL statement_timeout = '${STATEMENT_TIMEOUT_MS}'`));
}

// ---------------------------------------------------------------------------
// POST /reservations

export async function createReservation(ctx: CreateReservationCtx): Promise<StoredResponse> {
  const requestHash = canonicalSha256({
    method: 'POST',
    path: '/api/v1/reservations',
    body: ctx.body,
  });

  // Step 1: acquire idempotency slot outside the main TX.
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
    const reservation = await withDeadlockRetry(() =>
      db.transaction(async (tx) => {
        await setTxTimeouts(tx);

        // Step 2: event must be ON_SALE.
        const [event] = await tx
          .select()
          .from(events)
          .where(and(eq(events.id, ctx.body.eventId), sql`${events.deletedAt} IS NULL`));
        if (!event) {
          throw domainError(404, ERROR_CODES.NOT_FOUND, 'Event not found');
        }
        if (event.status !== 'ON_SALE') {
          throw domainError(
            422,
            ERROR_CODES.INVALID_STATE_TRANSITION,
            'Event is not on sale',
          );
        }

        // Step 3: admission gate when waiting room is enabled.
        let admissionId: string | null = null;
        if (event.waitingRoomEnabled) {
          if (!ctx.admissionToken) {
            throw domainError(403, ERROR_CODES.ADMISSION_REQUIRED, 'Admission token required');
          }
          const tokenHash = sha256Hex(ctx.admissionToken);
          const [admission] = await tx
            .select({ id: queueAdmissions.id })
            .from(queueAdmissions)
            .where(
              and(
                eq(queueAdmissions.tokenHash, tokenHash),
                eq(queueAdmissions.userId, ctx.userId),
                eq(queueAdmissions.eventId, event.id),
                eq(queueAdmissions.status, 'ACTIVE'),
                gt(queueAdmissions.expiresAt, sql`NOW()`),
              ),
            );
          if (!admission) {
            throw domainError(
              403,
              ERROR_CODES.ADMISSION_INVALID,
              'Invalid or expired admission token',
            );
          }
          admissionId = admission.id;
        }

        // Step 4: per-user ticket cap under an advisory lock.
        await tx.execute(
          sql`SELECT pg_advisory_xact_lock(hashtext(${ctx.userId + ':' + event.id}))`,
        );
        const existingCount = await countUserActiveAndIssuedTickets(tx, ctx.userId, event.id);
        const requestedCount = computeRequestedTotalQuantity(ctx.body.items);
        if (existingCount + requestedCount > event.maxTicketsPerUser) {
          throw domainError(
            422,
            ERROR_CODES.USER_TICKET_LIMIT_EXCEEDED,
            'Exceeds max tickets per user',
          );
        }

        // Step 5: lock categories, sorted id ASC.
        const sortedCategoryIds = [...new Set(ctx.body.items.map((i) => i.categoryId))].sort();
        const lockedCategories = await tx
          .select()
          .from(ticketCategories)
          .where(
            and(
              eq(ticketCategories.eventId, event.id),
              inArray(ticketCategories.id, sortedCategoryIds),
            ),
          )
          .orderBy(asc(ticketCategories.id))
          .for('update');

        if (lockedCategories.length !== sortedCategoryIds.length) {
          throw domainError(404, ERROR_CODES.NOT_FOUND, 'One or more ticket categories not found');
        }
        const categoryMap = new Map(lockedCategories.map((c) => [c.id, c]));

        // Cross-field check: seating type must match the input shape.
        for (const item of ctx.body.items) {
          const cat = categoryMap.get(item.categoryId);
          if (!cat) continue;
          if (cat.seatingType === 'SEATED' && (!item.seatIds || item.seatIds.length === 0)) {
            throw ApiError.validation(`Category ${cat.name} requires seatIds`);
          }
          if (cat.seatingType === 'GENERAL_ADMISSION' && item.seatIds) {
            throw ApiError.validation(`Category ${cat.name} does not accept seatIds`);
          }
        }

        // Step 6: lock seats, sorted id ASC.
        const allRequestedSeatIds = ctx.body.items.flatMap((i) => i.seatIds ?? []).sort();
        if (allRequestedSeatIds.length > 0) {
          const lockedSeats = await tx
            .select()
            .from(seats)
            .where(and(eq(seats.eventId, event.id), inArray(seats.id, allRequestedSeatIds)))
            .orderBy(asc(seats.id))
            .for('update');

          if (lockedSeats.length !== allRequestedSeatIds.length) {
            throw domainError(404, ERROR_CODES.NOT_FOUND, 'One or more seats not found');
          }
          const unavailable = lockedSeats.filter((s) => s.status !== 'AVAILABLE');
          if (unavailable.length > 0) {
            throw domainError(
              409,
              ERROR_CODES.SEAT_ALREADY_LOCKED,
              'Selected seats unavailable',
              { unavailableSeatIds: unavailable.map((s) => s.id) },
            );
          }
        }

        // Step 7: verify inventory and compute totalAmount server-side.
        let totalAmount = 0;
        const perCategoryQty = new Map<string, number>();
        for (const item of ctx.body.items) {
          const cat = categoryMap.get(item.categoryId)!;
          const qty =
            cat.seatingType === 'SEATED' ? (item.seatIds?.length ?? 0) : (item.quantity ?? 0);
          if (cat.availableQuantity < qty) {
            throw domainError(
              409,
              ERROR_CODES.INSUFFICIENT_INVENTORY,
              `Insufficient tickets for ${cat.name}`,
            );
          }
          perCategoryQty.set(cat.id, (perCategoryQty.get(cat.id) ?? 0) + qty);
          totalAmount += cat.priceAmount * qty;
        }

        // Step 8: insert reservation + items, lock seats, decrement inventory.
        const expiresAt = new Date(Date.now() + event.reservationTtlSeconds * 1000);
        const [reservation] = await tx
          .insert(reservations)
          .values({
            eventId: event.id,
            userId: ctx.userId,
            admissionId,
            status: 'ACTIVE',
            totalQuantity: requestedCount,
            totalAmount,
            currency: 'IDR',
            expiresAt,
          })
          .returning();
        if (!reservation) {
          throw new Error('reservation insert returned no rows');
        }

        for (const item of ctx.body.items) {
          const cat = categoryMap.get(item.categoryId)!;
          if (cat.seatingType === 'SEATED') {
            for (const seatId of item.seatIds ?? []) {
              await tx.insert(reservationItems).values({
                reservationId: reservation.id,
                categoryId: cat.id,
                seatId,
                quantity: 1,
                unitPrice: cat.priceAmount,
                subtotalAmount: cat.priceAmount,
              });
            }
          } else {
            const qty = item.quantity ?? 0;
            await tx.insert(reservationItems).values({
              reservationId: reservation.id,
              categoryId: cat.id,
              quantity: qty,
              unitPrice: cat.priceAmount,
              subtotalAmount: cat.priceAmount * qty,
            });
          }
        }

        if (allRequestedSeatIds.length > 0) {
          await tx
            .update(seats)
            .set({
              status: 'LOCKED',
              lockedByReservationId: reservation.id,
              lockedUntil: expiresAt,
              updatedAt: new Date(),
            })
            .where(inArray(seats.id, allRequestedSeatIds));
        }

        for (const [categoryId, qty] of perCategoryQty) {
          await tx
            .update(ticketCategories)
            .set({
              availableQuantity: sql`${ticketCategories.availableQuantity} - ${qty}`,
              updatedAt: new Date(),
            })
            .where(eq(ticketCategories.id, categoryId));
        }

        // Step 9: transactional outbox event.
        await insertOutboxEvent(tx, {
          aggregateType: 'RESERVATION',
          aggregateId: reservation.id,
          eventType: 'reservation.created',
          payload: {
            reservationId: reservation.id,
            eventId: event.id,
            userId: ctx.userId,
            expiresAt: expiresAt.toISOString(),
          },
          correlationId: ctx.correlationId,
        });

        await writeAuditLog(tx, {
          actorUserId: ctx.userId,
          action: 'reservation.create',
          entityType: 'reservation',
          entityId: reservation.id,
          afterState: {
            eventId: event.id,
            totalQuantity: requestedCount,
            totalAmount,
            status: 'ACTIVE',
          },
          requestId: ctx.correlationId,
        });

        return reservation;
      }),
    );

    reservationsCreatedTotal.inc({ event_id: ctx.body.eventId, outcome: 'success' });

    // Step 10: store the COMPLETED idempotency response.
    const response: StoredResponse = {
      statusCode: 201,
      body: { success: true, data: { reservation } },
    };
    await idempotencyService.complete(ctx.userId, SCOPE, ctx.idempotencyKey, response);
    return response;
  } catch (err) {
    if (err instanceof ApiError && err.statusCode >= 400) {
      const outcome = err.code === 'INSUFFICIENT_INVENTORY'
        ? 'conflict'
        : err.code === 'MAX_TICKETS_PER_USER' || err.code === 'USER_TICKET_LIMIT_EXCEEDED'
          ? 'limit_exceeded'
          : 'conflict';
      reservationsCreatedTotal.inc({ event_id: ctx.body.eventId, outcome });
    }
    await idempotencyService.releaseOnFailure(ctx.userId, SCOPE, ctx.idempotencyKey);
    if (isPgError(err, '55P03')) {
      throw new ApiError(
        503,
        ERROR_CODES.LOCK_TIMEOUT,
        'Could not acquire inventory locks in time, please retry',
      );
    }
    throw err;
  }
}

// ---------------------------------------------------------------------------
// GET /reservations/:reservationId

export async function getReservation(
  userId: string,
  reservationId: string,
  isAdmin = false,
): Promise<{
  reservation: typeof reservations.$inferSelect;
  items: Array<typeof reservationItems.$inferSelect>;
  remainingSeconds: number;
}> {
  const [reservation] = await db
    .select()
    .from(reservations)
    .where(eq(reservations.id, reservationId));

  if (!reservation || (reservation.userId !== userId && !isAdmin)) {
    throw new ApiError(404, ERROR_CODES.RESERVATION_NOT_FOUND, 'Reservation not found');
  }

  const items = await db
    .select()
    .from(reservationItems)
    .where(eq(reservationItems.reservationId, reservation.id));

  const remainingSeconds = Math.max(
    0,
    Math.ceil((reservation.expiresAt.getTime() - Date.now()) / 1000),
  );

  return { reservation, items, remainingSeconds };
}

// ---------------------------------------------------------------------------
// DELETE /reservations/:reservationId

export async function cancelReservation(
  userId: string,
  reservationId: string,
  correlationId: string,
): Promise<{ reservationId: string; status: 'CANCELLED' }> {
  return withDeadlockRetry(() =>
    db.transaction(async (tx) => {
      await setTxTimeouts(tx);

      const [reservation] = await tx
        .select()
        .from(reservations)
        .where(eq(reservations.id, reservationId))
        .for('update');

      if (!reservation || reservation.userId !== userId) {
        throw new ApiError(404, ERROR_CODES.RESERVATION_NOT_FOUND, 'Reservation not found');
      }
      if (reservation.status === 'CANCELLED') {
        return { reservationId: reservation.id, status: 'CANCELLED' as const };
      }
      if (reservation.status === 'CONFIRMED' || reservation.status === 'EXPIRED') {
        throw domainError(
          422,
          ERROR_CODES.INVALID_STATE_TRANSITION,
          `Reservation in status ${reservation.status} cannot be cancelled`,
        );
      }

      await tx
        .update(reservations)
        .set({ status: 'CANCELLED', cancelledAt: new Date(), updatedAt: new Date() })
        .where(eq(reservations.id, reservation.id));

      // Release locked seats.
      const releasedSeats = await tx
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

      // Restore category inventory from the reservation items.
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

      // Cancel a linked pending-payment order, if any.
      const [order] = await tx
        .select()
        .from(orders)
        .where(and(eq(orders.reservationId, reservation.id), eq(orders.status, 'PENDING_PAYMENT')))
        .for('update');
      if (order) {
        await tx
          .update(orders)
          .set({ status: 'CANCELLED', cancelledAt: new Date(), updatedAt: new Date() })
          .where(eq(orders.id, order.id));
      }

      await insertOutboxEvent(tx, {
        aggregateType: 'RESERVATION',
        aggregateId: reservation.id,
        eventType: 'reservation.cancelled',
        payload: {
          reservationId: reservation.id,
          eventId: reservation.eventId,
          userId: reservation.userId,
          releasedSeatIds: releasedSeats.map((s) => s.id),
        },
        correlationId,
      });

      await writeAuditLog(tx, {
        actorUserId: userId,
        action: 'reservation.cancel',
        entityType: 'reservation',
        entityId: reservation.id,
        beforeState: { status: reservation.status },
        afterState: { status: 'CANCELLED' },
        requestId: correlationId,
      });

      return { reservationId: reservation.id, status: 'CANCELLED' as const };
    }),
  );
}
