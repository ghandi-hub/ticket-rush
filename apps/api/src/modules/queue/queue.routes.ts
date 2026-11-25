// Queue routes: virtual waiting room + admission verify (docs/06_API_SPEC.md §5).
import type { FastifyInstance } from 'fastify';
import { sendSuccess } from '../../lib/envelope.js';
import { requireAuth } from '../auth/auth.middleware.js';
import {
  heartbeat,
  getQueueStatus,
  joinQueue,
  leaveQueue,
  verifyAdmission,
} from './queue.service.js';
import {
  eventIdParamsJsonSchema,
  requireAdmissionToken,
  requireIdempotencyKey,
} from './queue.schema.js';

// LOAD_TEST_MODE raises per-route rate caps (docs/16 §2); per-user caps in
// Redis stay, only the numeric ceilings change.
const rlMax = (base: number) => (process.env.LOAD_TEST_MODE === 'true' ? base * 10_000 : base);

export async function queueRoutes(app: FastifyInstance): Promise<void> {
  app.post(
    '/events/:eventId/queue/join',
    {
      preHandler: requireAuth,
      schema: { params: eventIdParamsJsonSchema },
      config: { rateLimit: { max: rlMax(5), timeWindow: '1 minute' } },
    },
    async (req, reply) => {
      const { eventId } = req.params as { eventId: string };
      const idempotencyKey = requireIdempotencyKey(req);
      const result = await joinQueue(req.user!, eventId, idempotencyKey, eventId);
      void reply.status(result.created ? 201 : 200);
      return sendSuccess(reply, {
        queueEntry: {
          id: result.entry.id,
          eventId: result.entry.eventId,
          queueNumber: result.entry.queueNumber,
          queueToken: result.entry.queueToken,
          status: result.entry.status,
          positionAhead: result.position.positionAhead,
          estimatedWaitSeconds: result.position.estimatedWaitSeconds,
          joinedAt: result.entry.joinedAt,
        },
        admission: null,
      });
    },
  );

  app.get(
    '/events/:eventId/queue/status',
    {
      preHandler: requireAuth,
      schema: { params: eventIdParamsJsonSchema },
      config: { rateLimit: { max: rlMax(30), timeWindow: '1 minute' } },
    },
    async (req, reply) => {
      const { eventId } = req.params as { eventId: string };
      const result = await getQueueStatus(req.user!, eventId);
      return sendSuccess(reply, result);
    },
  );

  app.post(
    '/events/:eventId/queue/heartbeat',
    {
      preHandler: requireAuth,
      schema: { params: eventIdParamsJsonSchema },
      config: { rateLimit: { max: rlMax(30), timeWindow: '1 minute' } },
    },
    async (req, reply) => {
      const { eventId } = req.params as { eventId: string };
      const result = await heartbeat(req.user!, eventId);
      return sendSuccess(reply, result);
    },
  );

  app.delete(
    '/events/:eventId/queue/leave',
    {
      preHandler: requireAuth,
      schema: { params: eventIdParamsJsonSchema },
      config: { rateLimit: { max: rlMax(10), timeWindow: '1 minute' } },
    },
    async (req, reply) => {
      const { eventId } = req.params as { eventId: string };
      const result = await leaveQueue(req.user!, eventId);
      return sendSuccess(reply, result);
    },
  );

  app.post(
    '/events/:eventId/admission/verify',
    {
      preHandler: requireAuth,
      schema: { params: eventIdParamsJsonSchema },
      config: { rateLimit: { max: rlMax(30), timeWindow: '1 minute' } },
    },
    async (req, reply) => {
      const { eventId } = req.params as { eventId: string };
      const rawToken = requireAdmissionToken(req);
      const result = await verifyAdmission(req.user!, eventId, rawToken);
      return sendSuccess(reply, result);
    },
  );
}
