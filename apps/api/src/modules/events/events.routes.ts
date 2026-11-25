// Events routes: public catalog (docs/06_API_SPEC.md §4) + admin CRUD (§10).
import type { FastifyInstance } from 'fastify';
import { EVENT_STATUS } from '@ticketrush/shared';
import { sendSuccess } from '../../lib/envelope.js';
import { requireAuth, requireRole } from '../auth/auth.middleware.js';
import {
  addCategory,
  bulkGenerateSeats,
  createEvent,
  getAdminEvent,
  getEventCategories,
  getEventSeats,
  getPublicEvent,
  listAdminEvents,
  listEvents,
  transitionEventStatus,
  updateCategory,
  updateEvent,
  updateSeatStatus,
} from './events.service.js';
import {
  categoryBodyJsonSchema,
  createEventBodyJsonSchema,
  seatStatusBodyJsonSchema,
  seatsBulkBodyJsonSchema,
  statusBodyJsonSchema,
  updateEventBodyJsonSchema,
} from './events.schema.js';

const eventIdParams = {
  type: 'object',
  required: ['eventId'],
  properties: { eventId: { type: 'string', format: 'uuid' } },
} as const;

const categoryIdParams = {
  type: 'object',
  required: ['categoryId'],
  properties: { categoryId: { type: 'string', format: 'uuid' } },
} as const;

const seatIdParams = {
  type: 'object',
  required: ['seatId'],
  properties: { seatId: { type: 'string', format: 'uuid' } },
} as const;

function adminCtx(req: { user?: { id: string }; id: string; ip: string }) {
  if (!req.user) {
    throw new Error('unreachable: requireRole(ADMIN) guarantees req.user');
  }
  return {
    actorUserId: req.user.id,
    requestId: req.id,
    ipAddress: req.ip,
  };
}

export async function eventRoutes(app: FastifyInstance): Promise<void> {
  // ------------------------------------------------------------------
  // Public catalog

  app.get(
    '/events',
    {
      schema: {
        querystring: {
          type: 'object',
          properties: {
            page: { type: 'integer', minimum: 1, default: 1 },
            limit: { type: 'integer', minimum: 1, maximum: 100, default: 20 },
            status: { type: 'string', enum: ['PUBLISHED', 'QUEUE_OPEN', 'ON_SALE', 'SOLD_OUT'] },
            q: { type: 'string', minLength: 1, maxLength: 200 },
            sortBy: { type: 'string', enum: ['event_start_at', 'created_at'], default: 'event_start_at' },
            sortOrder: { type: 'string', enum: ['asc', 'desc'], default: 'asc' },
          },
        },
      },
    },
    async (req, reply) => {
      const result = await listEvents(req.query);
      return sendSuccess(reply, result, { pagination: result.pagination });
    },
  );

  app.get(
    '/events/:eventId',
    { schema: { params: eventIdParams } },
    async (req, reply) => {
      const { eventId } = req.params as { eventId: string };
      const result = await getPublicEvent(eventId);
      return sendSuccess(reply, result);
    },
  );

  app.get(
    '/events/:eventId/categories',
    { schema: { params: eventIdParams } },
    async (req, reply) => {
      const { eventId } = req.params as { eventId: string };
      const result = await getEventCategories(eventId);
      return sendSuccess(reply, result);
    },
  );

  app.get(
    '/events/:eventId/seats',
    { preHandler: requireAuth, schema: { params: eventIdParams } },
    async (req, reply) => {
      const { eventId } = req.params as { eventId: string };
      const result = await getEventSeats(eventId, req.query);
      return sendSuccess(reply, result);
    },
  );

  // ------------------------------------------------------------------
  // Admin: events

  app.get(
    '/admin/events',
    {
      preHandler: [requireAuth, requireRole('ADMIN')],
      schema: {
        querystring: {
          type: 'object',
          properties: {
            page: { type: 'integer', minimum: 1, default: 1 },
            limit: { type: 'integer', minimum: 1, maximum: 100, default: 20 },
            status: { type: 'string', enum: [...EVENT_STATUS] },
            q: { type: 'string', minLength: 1, maxLength: 200 },
            sortBy: { type: 'string', enum: ['event_start_at', 'created_at'], default: 'created_at' },
            sortOrder: { type: 'string', enum: ['asc', 'desc'], default: 'desc' },
          },
        },
      },
    },
    async (req, reply) => {
      const result = await listAdminEvents(req.query);
      return sendSuccess(reply, result);
    },
  );

  app.post(
    '/admin/events',
    {
      preHandler: [requireAuth, requireRole('ADMIN')],
      schema: { body: createEventBodyJsonSchema },
    },
    async (req, reply) => {
      const result = await createEvent(req.body, adminCtx(req));
      void reply.status(201);
      return sendSuccess(reply, result);
    },
  );

  app.get(
    '/admin/events/:eventId',
    { preHandler: [requireAuth, requireRole('ADMIN')], schema: { params: eventIdParams } },
    async (req, reply) => {
      const { eventId } = req.params as { eventId: string };
      const result = await getAdminEvent(eventId);
      return sendSuccess(reply, result);
    },
  );

  app.patch(
    '/admin/events/:eventId',
    {
      preHandler: [requireAuth, requireRole('ADMIN')],
      schema: { params: eventIdParams, body: updateEventBodyJsonSchema },
    },
    async (req, reply) => {
      const { eventId } = req.params as { eventId: string };
      const result = await updateEvent(eventId, req.body, adminCtx(req));
      return sendSuccess(reply, result);
    },
  );

  app.post(
    '/admin/events/:eventId/status',
    {
      preHandler: [requireAuth, requireRole('ADMIN')],
      schema: { params: eventIdParams, body: statusBodyJsonSchema },
    },
    async (req, reply) => {
      const { eventId } = req.params as { eventId: string };
      const result = await transitionEventStatus(eventId, req.body, adminCtx(req));
      return sendSuccess(reply, result);
    },
  );

  // ------------------------------------------------------------------
  // Admin: categories & seats

  app.post(
    '/admin/events/:eventId/categories',
    {
      preHandler: [requireAuth, requireRole('ADMIN')],
      schema: { params: eventIdParams, body: categoryBodyJsonSchema },
    },
    async (req, reply) => {
      const { eventId } = req.params as { eventId: string };
      const result = await addCategory(eventId, req.body, adminCtx(req));
      void reply.status(201);
      return sendSuccess(reply, result);
    },
  );

  app.patch(
    '/admin/categories/:categoryId',
    {
      preHandler: [requireAuth, requireRole('ADMIN')],
      schema: { params: categoryIdParams },
    },
    async (req, reply) => {
      const { categoryId } = req.params as { categoryId: string };
      const result = await updateCategory(categoryId, req.body, adminCtx(req));
      return sendSuccess(reply, result);
    },
  );

  app.post(
    '/admin/events/:eventId/seats/bulk',
    {
      preHandler: [requireAuth, requireRole('ADMIN')],
      schema: { params: eventIdParams, body: seatsBulkBodyJsonSchema },
    },
    async (req, reply) => {
      const { eventId } = req.params as { eventId: string };
      const result = await bulkGenerateSeats(eventId, req.body, adminCtx(req));
      void reply.status(201);
      return sendSuccess(reply, result);
    },
  );

  app.patch(
    '/admin/seats/:seatId',
    {
      preHandler: [requireAuth, requireRole('ADMIN')],
      schema: { params: seatIdParams, body: seatStatusBodyJsonSchema },
    },
    async (req, reply) => {
      const { seatId } = req.params as { seatId: string };
      const result = await updateSeatStatus(seatId, req.body, adminCtx(req));
      return sendSuccess(reply, result);
    },
  );
}
