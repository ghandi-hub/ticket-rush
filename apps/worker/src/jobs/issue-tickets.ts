// Idempotent e-ticket issuance (docs/10_CONCURRENCY.md §6).
import { randomUUID } from 'node:crypto';
import { asc, eq } from 'drizzle-orm';
import { generateTicketCode, signTicketQr } from '@ticketrush/shared';
import { db, orders, outboxEvents, reservationItems, tickets, users } from '@ticketrush/db';
import { ticketsIssuedTotal } from '@ticketrush/shared';

export async function issueTicketsForOrder(orderId: string): Promise<number> {
  const hmacKey = process.env.TICKET_QR_HMAC_KEY;
  if (!hmacKey) {
    throw new Error('TICKET_QR_HMAC_KEY is not set');
  }

  return db.transaction(async (tx) => {
    const [order] = await tx
      .select()
      .from(orders)
      .where(eq(orders.id, orderId))
      .for('update');
    if (!order) return 0; // permanent no-op
    if (order.status === 'TICKETS_ISSUED' || order.status === 'REFUNDED') return 0; // already done (idempotent)
    if (order.status !== 'PAID') {
      throw new Error(`Unexpected order status ${order.status}`);
    }

    const items = await tx
      .select()
      .from(reservationItems)
      .where(eq(reservationItems.reservationId, order.reservationId))
      .orderBy(asc(reservationItems.id));

    const [user] = await tx
      .select({ fullName: users.fullName })
      .from(users)
      .where(eq(users.id, order.userId))
      .limit(1);
    if (!user) {
      throw new Error(`User ${order.userId} not found for order ${order.id}`);
    }

    let seq = 1;
    const rowsToInsert = [];
    for (const item of items) {
      for (let i = 0; i < item.quantity; i += 1) {
        const ticketId = randomUUID();
        const ticketCode = generateTicketCode(); // TKT-YYYYMMDD-XXXXXXXX
        const qrPayload = signTicketQr({ ticketId, ticketCode, eventId: order.eventId }, hmacKey);
        rowsToInsert.push({
          id: ticketId,
          ticketCode,
          orderId: order.id,
          eventId: order.eventId,
          categoryId: item.categoryId,
          seatId: item.seatId,
          userId: order.userId,
          itemSequence: seq++,
          attendeeName: user.fullName,
          qrPayload,
          status: 'ISSUED' as const,
        });
      }
    }

    // ON CONFLICT (order_id, item_sequence) DO NOTHING guarantees no duplicate tickets.
    await tx.insert(tickets).values(rowsToInsert).onConflictDoNothing({
      target: [tickets.orderId, tickets.itemSequence],
    });

    await tx
      .update(orders)
      .set({ status: 'TICKETS_ISSUED', ticketsIssuedAt: new Date(), updatedAt: new Date() })
      .where(eq(orders.id, order.id));

    await tx.insert(outboxEvents).values({
      aggregateType: 'ORDER',
      aggregateId: order.id,
      eventType: 'ticket.issued',
      payload: {
        orderId: order.id,
        orderNumber: order.orderNumber,
        userId: order.userId,
        ticketCount: rowsToInsert.length,
      },
      correlationId: `issue-${order.id}`,
      status: 'PENDING',
    });

    ticketsIssuedTotal.inc({ event_id: order.eventId }, rowsToInsert.length);
    return rowsToInsert.length;
  });
}
