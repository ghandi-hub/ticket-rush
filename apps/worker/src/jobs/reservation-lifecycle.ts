import { and, asc, eq, lte, inArray, sql } from 'drizzle-orm';
import { db, orders, outboxEvents, reservations, reservationItems, seats, ticketCategories } from '@ticketrush/db';
import { reservationsExpiredTotal } from '@ticketrush/shared';

const BATCH_SIZE = 50;

// Shared internal release steps used by both expireReservation and
// cleanupExpiredReservations. Caller must have opened the TX and locked the
// reservation FOR UPDATE.
async function releaseReservation(
  tx: any,
  reservationId: string,
  correlationId: string,
): Promise<number> {
  const [reservation] = await tx
    .select()
    .from(reservations)
    .where(eq(reservations.id, reservationId))
    .for('update')
    .limit(1);
  if (!reservation) return 0;
  if (reservation.status !== 'ACTIVE' && reservation.status !== 'CHECKOUT_IN_PROGRESS') return 0;
  if (reservation.expiresAt > new Date()) return 0; // not yet expired

  const now = new Date();

  await tx
    .update(reservations)
    .set({ status: 'EXPIRED', expiredAt: now, updatedAt: now })
    .where(eq(reservations.id, reservationId));

  await tx
    .update(orders)
    .set({ status: 'CANCELLED', cancelledAt: now, updatedAt: now })
    .where(and(eq(orders.reservationId, reservationId), eq(orders.status, 'PENDING_PAYMENT')));

  const items = await tx
    .select()
    .from(reservationItems)
    .where(eq(reservationItems.reservationId, reservationId));

  // Lock in deterministic order to avoid deadlocks between workers.
  const categoryIds = [...new Set(items.map((i: { categoryId: string }) => i.categoryId))].sort() as string[];
  const seatIds = items.map((i: { seatId: string | null }) => i.seatId).filter((s: string | null): s is string => s !== null).sort() as string[];

  if (categoryIds.length > 0) {
    await tx
      .select({ id: ticketCategories.id })
      .from(ticketCategories)
      .where(inArray(ticketCategories.id, categoryIds))
      .orderBy(asc(ticketCategories.id))
      .for('update');
  }

  if (seatIds.length > 0) {
    await tx
      .select({ id: seats.id })
      .from(seats)
      .where(inArray(seats.id, seatIds))
      .orderBy(asc(seats.id))
      .for('update');

    await tx
      .update(seats)
      .set({ status: 'AVAILABLE', lockedByReservationId: null, lockedUntil: null, updatedAt: now })
      .where(and(eq(seats.lockedByReservationId, reservationId), eq(seats.status, 'LOCKED')));
  }

  for (const item of items) {
    await tx
      .update(ticketCategories)
      .set({ availableQuantity: sql`${ticketCategories.availableQuantity} + ${item.quantity}` })
      .where(eq(ticketCategories.id, item.categoryId));
  }

  await tx.insert(outboxEvents).values({
    aggregateType: 'reservation',
    aggregateId: reservationId,
    eventType: 'reservation.expired',
    payload: {
      reservationId,
      eventId: reservation.eventId,
      userId: reservation.userId,
    },
    correlationId,
    status: 'PENDING',
  });

  reservationsExpiredTotal.inc({ event_id: reservation.eventId });
  return 1;
}

export async function expireReservation(reservationId: string): Promise<{ expired: number }> {
  const expired = await db.transaction(async (tx) => {
    const [reservation] = await tx
      .select()
      .from(reservations)
      .where(eq(reservations.id, reservationId))
      .for('update')
      .limit(1);
    if (!reservation) return 0;
    if (reservation.status !== 'ACTIVE' && reservation.status !== 'CHECKOUT_IN_PROGRESS') return 0;
    if (reservation.expiresAt > new Date()) return 0; // not yet expired

    return releaseReservation(tx, reservationId, `expire-${reservationId}`);
  });
  return { expired };
}

export async function cleanupExpiredReservations(): Promise<{ expired: number }> {
  let expired = 0;

  for (;;) {
    const batch = await db.transaction(async (tx) => {
      const rows = await tx
        .select({ id: reservations.id })
        .from(reservations)
        .where(and(
          sql`${reservations.status} IN ('ACTIVE', 'CHECKOUT_IN_PROGRESS')`,
          lte(reservations.expiresAt, sql`NOW()`),
        ))
        .orderBy(asc(reservations.expiresAt))
        .limit(BATCH_SIZE)
        .for('update', { skipLocked: true });

      let count = 0;
      for (const row of rows) {
        count += await releaseReservation(tx, row.id, `cleanup-${row.id}`);
      }
      return count;
    });

    expired += batch;
    if (batch < BATCH_SIZE) break;
  }

  if (expired > 0) console.log(`[cleanup-expired] expired ${expired}`);
  return { expired };
}

export async function notifyExpiringReservations(): Promise<{ notified: number }> {
  let notified = 0;

  for (;;) {
    const batch = await db.transaction(async (tx) => {
      const rows = await tx
        .select({ id: reservations.id, eventId: reservations.eventId, userId: reservations.userId, expiresAt: reservations.expiresAt })
        .from(reservations)
        .where(and(
          sql`${reservations.status} IN ('ACTIVE', 'CHECKOUT_IN_PROGRESS')`,
          lte(reservations.expiresAt, sql`NOW() + INTERVAL '2 minutes'`),
          sql`${reservations.expiringNotifiedAt} IS NULL`,
        ))
        .orderBy(asc(reservations.expiresAt))
        .limit(BATCH_SIZE)
        .for('update', { skipLocked: true });

      const now = new Date();
      for (const row of rows) {
        await tx
          .update(reservations)
          .set({ expiringNotifiedAt: now, updatedAt: now })
          .where(eq(reservations.id, row.id));

        await tx.insert(outboxEvents).values({
          aggregateType: 'reservation',
          aggregateId: row.id,
          eventType: 'reservation.expiring',
          payload: {
            reservationId: row.id,
            eventId: row.eventId,
            userId: row.userId,
            expiresAt: row.expiresAt.toISOString(),
            correlationId: `not-${row.id}`,
          },
          correlationId: `not-${row.id}`,
          status: 'PENDING',
        });
      }
      return rows.length;
    });

    notified += batch;
    if (batch < BATCH_SIZE) break;
  }

  if (notified > 0) console.log(`[notify-expiring] notified ${notified}`);
  return { notified };
}
