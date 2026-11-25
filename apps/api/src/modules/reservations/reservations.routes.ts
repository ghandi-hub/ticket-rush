// Reservation routes (docs/06_API_SPEC.md §6).
import type { FastifyInstance } from 'fastify';
import { ApiError, ERROR_CODES } from '@ticketrush/shared';
import { sendSuccess } from '../../lib/envelope.js';
import { requireAuth } from '../auth/auth.middleware.js';
import { admissionTokenHeaderSchema, requireIdempotencyKey } from '../queue/queue.schema.js';
import { cancelReservation, createReservation, getReservation } from './reservations.service.js';
import {
  createReservationBodyJsonSchema,
  reservationIdParamsJsonSchema,
  validateReservationInput,
  type CreateReservationInput,
} from './reservations.schema.js';

const rlMax = (base: number) => (process.env.LOAD_TEST_MODE === 'true' ? base * 10_000 : base);

export async function reservationRoutes(app: FastifyInstance): Promise<void> {
  app.post(
    '/reservations',
    {
      preHandler: requireAuth,
      schema: { body: createReservationBodyJsonSchema },
      config: { rateLimit: { max: rlMax(15), timeWindow: '1 minute' } },
    },
    async (req, reply) => {
      const idempotencyKey = requireIdempotencyKey(req);
      const rawAdmissionToken = req.headers['x-admission-token'];
      let admissionToken: string | undefined;
      if (typeof rawAdmissionToken === 'string' && rawAdmissionToken.length > 0) {
        const parsed = admissionTokenHeaderSchema.safeParse(rawAdmissionToken);
        if (!parsed.success) {
          throw new ApiError(
            400,
            ERROR_CODES.VALIDATION_ERROR,
            'X-Admission-Token must be a 64-char hex token',
          );
        }
        admissionToken = parsed.data;
      }

      const body = req.body as CreateReservationInput;
      validateReservationInput(body);

      const response = await createReservation({
        userId: req.user!.id,
        idempotencyKey,
        admissionToken,
        body,
        correlationId: req.id,
      });
      void reply.status(response.statusCode);
      return reply.send(response.body);
    },
  );

  app.get(
    '/reservations/:reservationId',
    {
      preHandler: requireAuth,
      schema: { params: reservationIdParamsJsonSchema },
    },
    async (req, reply) => {
      const { reservationId } = req.params as { reservationId: string };
      const result = await getReservation(req.user!.id, reservationId, req.user!.role === 'ADMIN');
      return sendSuccess(reply, result);
    },
  );

  app.delete(
    '/reservations/:reservationId',
    {
      preHandler: requireAuth,
      schema: { params: reservationIdParamsJsonSchema },
      config: { rateLimit: { max: rlMax(15), timeWindow: '1 minute' } },
    },
    async (req, reply) => {
      const { reservationId } = req.params as { reservationId: string };
      const result = await cancelReservation(req.user!.id, reservationId, req.id);
      return sendSuccess(reply, result);
    },
  );
}
