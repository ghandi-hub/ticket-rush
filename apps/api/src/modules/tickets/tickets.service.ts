// Ticket service: list, get, download, admin check-in (docs/06_API_SPEC.md §8).
import { and, desc, eq, sql } from 'drizzle-orm';
import { ApiError, ERROR_CODES, verifyTicketQr } from '@ticketrush/shared';
import { db, events, orders, seats, ticketCategories, tickets } from '@ticketrush/db';
import { config } from '../../config.js';
import type { Tx } from '../audit/audit.service.js';
import { writeAuditLog } from '../audit/audit.service.js';
import type { CheckInInput, ListTicketsQuery } from './tickets.schema.js';

const ticketColumns = {
  id: tickets.id,
  ticketCode: tickets.ticketCode,
  orderId: tickets.orderId,
  eventId: tickets.eventId,
  categoryId: tickets.categoryId,
  seatId: tickets.seatId,
  userId: tickets.userId,
  itemSequence: tickets.itemSequence,
  attendeeName: tickets.attendeeName,
  qrPayload: tickets.qrPayload,
  status: tickets.status,
  issuedAt: tickets.issuedAt,
  checkedInAt: tickets.checkedInAt,
  voidedAt: tickets.voidedAt,
  createdAt: tickets.createdAt,
  updatedAt: tickets.updatedAt,
};

// ---------------------------------------------------------------------------
// GET /tickets

export async function listTickets(
  userId: string,
  _role: string,
  query: ListTicketsQuery,
): Promise<{
  tickets: Array<typeof tickets.$inferSelect>;
  page: number;
  limit: number;
  total: number;
}> {
  const conditions = [eq(tickets.userId, userId)];
  if (query.eventId) {
    conditions.push(eq(tickets.eventId, query.eventId));
  }
  if (query.status) {
    conditions.push(eq(tickets.status, query.status));
  }
  const where = and(...conditions);

  const rows = await db
    .select(ticketColumns)
    .from(tickets)
    .where(where)
    .orderBy(desc(tickets.issuedAt))
    .limit(query.limit)
    .offset((query.page - 1) * query.limit);

  const [countRow] = await db
    .select({ total: sql<string>`count(*)` })
    .from(tickets)
    .where(where);

  return {
    tickets: rows,
    page: query.page,
    limit: query.limit,
    total: Number(countRow?.total ?? 0),
  };
}

// ---------------------------------------------------------------------------
// GET /tickets/:ticketId

export async function getTicket(
  userId: string,
  role: string,
  ticketId: string,
): Promise<{
  ticket: typeof tickets.$inferSelect;
  event: { name: string; slug: string; venue: string; startsAt: Date };
  category: { name: string; seatingType: string };
  seat: { section: string; rowLabel: string; seatNumber: number } | null;
  order: { orderNumber: string };
}> {
  const [row] = await db
    .select({
      ticket: ticketColumns,
      eventTitle: events.title,
      eventSlug: events.slug,
      eventVenue: events.venueName,
      eventStartsAt: events.eventStartAt,
      categoryName: ticketCategories.name,
      seatingType: ticketCategories.seatingType,
      seatSection: seats.section,
      seatRowLabel: seats.rowLabel,
      seatSeatNumber: seats.seatNumber,
      orderNumber: orders.orderNumber,
    })
    .from(tickets)
    .innerJoin(events, eq(events.id, tickets.eventId))
    .innerJoin(ticketCategories, eq(ticketCategories.id, tickets.categoryId))
    .innerJoin(orders, eq(orders.id, tickets.orderId))
    .leftJoin(seats, eq(seats.id, tickets.seatId))
    .where(eq(tickets.id, ticketId))
    .limit(1);

  if (!row || (row.ticket.userId !== userId && role !== 'ADMIN')) {
    throw new ApiError(404, ERROR_CODES.NOT_FOUND, 'Ticket not found');
  }

  return {
    ticket: row.ticket as typeof tickets.$inferSelect,
    event: {
      name: row.eventTitle,
      slug: row.eventSlug,
      venue: row.eventVenue,
      startsAt: row.eventStartsAt,
    },
    category: { name: row.categoryName, seatingType: row.seatingType },
    seat:
      row.seatSection !== null && row.seatRowLabel !== null && row.seatSeatNumber !== null
        ? {
            section: row.seatSection,
            rowLabel: row.seatRowLabel,
            seatNumber: row.seatSeatNumber,
          }
        : null,
    order: { orderNumber: row.orderNumber },
  };
}

// ---------------------------------------------------------------------------
// GET /tickets/:ticketId/download

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export async function downloadTicket(
  userId: string,
  role: string,
  ticketId: string,
  format: 'json' | 'html',
): Promise<{ json?: Awaited<ReturnType<typeof getTicket>>; html?: string }> {
  const enriched = await getTicket(userId, role, ticketId);
  if (format === 'json') {
    return { json: enriched };
  }
  const { ticket, event, category, seat, order } = enriched;
  const seatLine = seat
    ? `${escapeHtml(seat.section)} / Row ${escapeHtml(seat.rowLabel)} / Seat ${escapeHtml(String(seat.seatNumber))}`
    : 'General admission';
  const html = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>Ticket ${escapeHtml(ticket.ticketCode)}</title>
<style>
  body { font-family: -apple-system, "Helvetica Neue", Arial, sans-serif; margin: 2rem; color: #111; }
  .ticket { max-width: 480px; margin: 0 auto; border: 2px solid #111; border-radius: 8px; padding: 1.5rem; }
  h1 { font-size: 1.4rem; margin: 0 0 0.25rem; }
  .meta { font-size: 0.9rem; color: #444; margin: 0.15rem 0; }
  .code { font-size: 1.1rem; font-weight: 700; margin: 1rem 0 0.25rem; }
  .status { display: inline-block; border: 1px solid #111; border-radius: 4px; padding: 0.1rem 0.5rem; font-size: 0.8rem; text-transform: uppercase; }
  pre.qr { background: #f4f4f4; padding: 0.75rem; border-radius: 4px; font-size: 0.7rem; white-space: pre-wrap; word-break: break-all; }
  @media print { body { margin: 0; } .ticket { border: none; } }
</style>
</head>
<body>
  <div class="ticket">
    <h1>${escapeHtml(event.name)}</h1>
    <p class="meta">${escapeHtml(event.venue)}</p>
    <p class="meta">Starts: ${escapeHtml(event.startsAt.toISOString())}</p>
    <p class="meta">Category: ${escapeHtml(category.name)} (${escapeHtml(category.seatingType)})</p>
    <p class="meta">Seat: ${seatLine}</p>
    <p class="meta">Order: ${escapeHtml(order.orderNumber)}</p>
    <p class="meta">Attendee: ${escapeHtml(ticket.attendeeName)}</p>
    <p class="code">Ticket code: ${escapeHtml(ticket.ticketCode)}</p>
    <p><span class="status">${escapeHtml(ticket.status)}</span></p>
    <pre class="qr">${escapeHtml(ticket.qrPayload)}</pre>
  </div>
</body>
</html>`;
  return { html };
}

// ---------------------------------------------------------------------------
// POST /admin/tickets/:ticketId/check-in

export async function checkInTicket(
  adminUserId: string,
  ticketId: string,
  body: CheckInInput,
): Promise<{ ticketId: string; status: 'CHECKED_IN'; checkedInAt: Date }> {
  return db.transaction(async (tx: Tx) => {
    const [ticket] = await tx
      .select()
      .from(tickets)
      .where(eq(tickets.id, ticketId))
      .for('update');

    if (!ticket) {
      throw new ApiError(404, ERROR_CODES.NOT_FOUND, 'Ticket not found');
    }
    if (ticket.status === 'CHECKED_IN') {
      return { ticketId: ticket.id, status: 'CHECKED_IN' as const, checkedInAt: ticket.checkedInAt as Date };
    }
    if (ticket.status === 'VOIDED') {
      throw new ApiError(
        422,
        ERROR_CODES.INVALID_STATE_TRANSITION,
        'Ticket is voided and cannot be checked in',
      );
    }

    if (body.qrPayload !== undefined) {
      const verified = verifyTicketQr(body.qrPayload, config.ticketQrHmacKey);
      if (!verified.valid) {
        throw new ApiError(422, ERROR_CODES.INVALID_QR, `Invalid QR payload (${verified.reason ?? 'unknown'})`);
      }
    }

    const checkedInAt = new Date();
    await tx
      .update(tickets)
      .set({ status: 'CHECKED_IN', checkedInAt, updatedAt: checkedInAt })
      .where(eq(tickets.id, ticket.id));

    await writeAuditLog(tx, {
      actorUserId: adminUserId,
      action: 'ticket.check_in',
      entityType: 'ticket',
      entityId: ticket.id,
      beforeState: { status: ticket.status },
      afterState: { status: 'CHECKED_IN' },
    });

    return { ticketId: ticket.id, status: 'CHECKED_IN' as const, checkedInAt };
  });
}
