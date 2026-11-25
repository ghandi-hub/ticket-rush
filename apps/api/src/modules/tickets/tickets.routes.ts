// Ticket routes: list, get, download, admin check-in (docs/06_API_SPEC.md §8).
import type { FastifyInstance } from 'fastify';
import { sendSuccess } from '../../lib/envelope.js';
import { requireAuth, requireRole } from '../auth/auth.middleware.js';
import { checkInTicket, downloadTicket, getTicket, listTickets } from './tickets.service.js';
import {
  checkInBodyJsonSchema,
  downloadQueryJsonSchema,
  listTicketsQueryJsonSchema,
  ticketIdParamsJsonSchema,
  type CheckInInput,
  type DownloadQuery,
  type ListTicketsQuery,
} from './tickets.schema.js';

export async function registerTicketsRoutes(app: FastifyInstance): Promise<void> {
  app.get(
    '/tickets',
    {
      preHandler: requireAuth,
      schema: { querystring: listTicketsQueryJsonSchema },
    },
    async (req, reply) => {
      const query = (req.query ?? {}) as ListTicketsQuery;
      const result = await listTickets(req.user!.id, req.user!.role, {
        page: query.page ?? 1,
        limit: query.limit ?? 10,
        eventId: query.eventId,
        status: query.status,
      });
      return sendSuccess(reply, result);
    },
  );

  app.get(
    '/tickets/:ticketId',
    {
      preHandler: requireAuth,
      schema: { params: ticketIdParamsJsonSchema },
    },
    async (req, reply) => {
      const { ticketId } = req.params as { ticketId: string };
      const result = await getTicket(req.user!.id, req.user!.role, ticketId);
      return sendSuccess(reply, result);
    },
  );

  app.get(
    '/tickets/:ticketId/download',
    {
      preHandler: requireAuth,
      schema: { params: ticketIdParamsJsonSchema, querystring: downloadQueryJsonSchema },
    },
    async (req, reply) => {
      const { ticketId } = req.params as { ticketId: string };
      const query = (req.query ?? {}) as DownloadQuery;
      const result = await downloadTicket(
        req.user!.id,
        req.user!.role,
        ticketId,
        query.format ?? 'json',
      );
      if (result.html !== undefined) {
        return reply.type('text/html').send(result.html);
      }
      return sendSuccess(reply, result.json);
    },
  );

  app.post(
    '/admin/tickets/:ticketId/check-in',
    {
      preHandler: [requireAuth, requireRole('ADMIN')],
      schema: { params: ticketIdParamsJsonSchema, body: checkInBodyJsonSchema },
    },
    async (req, reply) => {
      const { ticketId } = req.params as { ticketId: string };
      const body = (req.body ?? {}) as CheckInInput;
      const result = await checkInTicket(req.user!.id, ticketId, body);
      return sendSuccess(reply, result);
    },
  );
}
