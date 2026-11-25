// Dashboard aggregation endpoint (docs/06_API_SPEC.md §11 dashboard summary).
import type { FastifyInstance } from 'fastify';
import { and, desc, eq, gt, lt, ne } from 'drizzle-orm';
import { db } from '@ticketrush/db';
import { orders, reservations, tickets, events } from '@ticketrush/db';
import { sendSuccess } from '../../lib/envelope.js';
import { requireAuth } from '../auth/auth.middleware.js';

export async function dashboardRoutes(app: FastifyInstance): Promise<void> {
  app.get(
    '/dashboard',
    { preHandler: requireAuth },
    async (req, reply) => {
      const userId = req.user!.id;

      const now = new Date();

      const [activeReservations, pendingOrders, recentTickets] = await Promise.all([
        db
          .select({
            id: reservations.id,
            status: reservations.status,
            totalAmount: reservations.totalAmount,
            expiresAt: reservations.expiresAt,
            eventId: reservations.eventId,
          })
          .from(reservations)
          .where(
            and(
              eq(reservations.userId, userId),
              eq(reservations.status, 'ACTIVE'),
              gt(reservations.expiresAt, now),
            ),
          )
          .orderBy(reservations.expiresAt)
          .limit(5),

        db
          .select({
            id: orders.id,
            orderNumber: orders.orderNumber,
            status: orders.status,
            totalAmount: orders.totalAmount,
            createdAt: orders.createdAt,
          })
          .from(orders)
          .where(and(eq(orders.userId, userId), eq(orders.status, 'PENDING_PAYMENT')))
          .orderBy(desc(orders.createdAt))
          .limit(5),

        db
          .select({
            id: tickets.id,
            ticketCode: tickets.ticketCode,
            status: tickets.status,
            eventTitle: events.title,
          })
          .from(tickets)
          .innerJoin(events, eq(events.id, tickets.eventId))
          .where(and(eq(tickets.userId, userId), ne(tickets.status, 'VOIDED')))
          .orderBy(desc(tickets.issuedAt))
          .limit(5),
      ]);

      return sendSuccess(reply, { activeReservations, pendingOrders, recentTickets });
    },
  );
}
