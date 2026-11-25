// Admin queue endpoints: stats + config update (docs/06_API_SPEC.md §5).
import { and, count, eq, gt, sql } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { ApiError, ERROR_CODES } from '@ticketrush/shared';
import { db, events, queueAdmissions, queueEntries } from '@ticketrush/db';
import { sendSuccess } from '../../lib/envelope.js';
import { requireAuth, requireRole } from '../auth/auth.middleware.js';
import { writeAuditLog } from '../audit/audit.service.js';
import { eventIdParamsJsonSchema } from './queue.schema.js';

const updateQueueConfigSchema = z
  .object({
    waitingRoomEnabled: z.boolean().optional(),
    admissionRatePerMinute: z.number().int().min(1).max(10000).optional(),
    maxActiveAdmissions: z.number().int().min(1).max(5000).optional(),
    admissionWindowSeconds: z.number().int().min(60).max(3600).optional(),
  })
  .strict();

export async function queueAdminRoutes(app: FastifyInstance): Promise<void> {
  app.get(
    '/admin/events/:eventId/queue/stats',
    {
      preHandler: [requireAuth, requireRole('ADMIN')],
      schema: { params: eventIdParamsJsonSchema },
    },
    async (req, reply) => {
      const { eventId } = req.params as { eventId: string };

      const [eventRow] = await db
        .select({
          admissionRatePerMinute: events.admissionRatePerMinute,
          maxActiveAdmissions: events.maxActiveAdmissions,
        })
        .from(events)
        .where(and(eq(events.id, eventId), sql`${events.deletedAt} IS NULL`))
        .limit(1);
      if (!eventRow) {
        throw ApiError.notFound('Event not found');
      }

      const [waitingRow] = await db
        .select({ value: count() })
        .from(queueEntries)
        .where(and(eq(queueEntries.eventId, eventId), eq(queueEntries.status, 'WAITING')));

      const [admittedRow] = await db
        .select({ value: count() })
        .from(queueAdmissions)
        .where(
          and(
            eq(queueAdmissions.eventId, eventId),
            eq(queueAdmissions.status, 'ACTIVE'),
            gt(queueAdmissions.expiresAt, new Date()),
          ),
        );

      const [completedRow] = await db
        .select({ value: count() })
        .from(queueEntries)
        .where(and(eq(queueEntries.eventId, eventId), eq(queueEntries.status, 'COMPLETED')));

      const [expiredRow] = await db
        .select({ value: count() })
        .from(queueEntries)
        .where(and(eq(queueEntries.eventId, eventId), eq(queueEntries.status, 'EXPIRED')));

      return sendSuccess(reply, {
        waiting: Number(waitingRow?.value ?? 0),
        admittedActive: Number(admittedRow?.value ?? 0),
        completed: Number(completedRow?.value ?? 0),
        expired: Number(expiredRow?.value ?? 0),
        admissionRatePerMinute: eventRow.admissionRatePerMinute,
        maxActiveAdmissions: eventRow.maxActiveAdmissions,
      });
    },
  );

  app.patch(
    '/admin/events/:eventId/queue/config',
    {
      preHandler: [requireAuth, requireRole('ADMIN')],
      schema: {
        params: eventIdParamsJsonSchema,
        body: {
          type: 'object',
          additionalProperties: false,
          properties: {
            waitingRoomEnabled: { type: 'boolean' },
            admissionRatePerMinute: { type: 'integer', minimum: 1, maximum: 10000 },
            maxActiveAdmissions: { type: 'integer', minimum: 1, maximum: 5000 },
            admissionWindowSeconds: { type: 'integer', minimum: 60, maximum: 3600 },
          },
        },
      },
    },
    async (req, reply) => {
      const { eventId } = req.params as { eventId: string };
      const parsed = updateQueueConfigSchema.safeParse(req.body);
      if (!parsed.success) {
        throw new ApiError(400, ERROR_CODES.VALIDATION_ERROR, 'Invalid queue config payload');
      }

      const updated = await db.transaction(async (tx) => {
        const [before] = await tx
          .select()
          .from(events)
          .where(and(eq(events.id, eventId), sql`${events.deletedAt} IS NULL`))
          .for('update')
          .limit(1);
        if (!before) {
          throw ApiError.notFound('Event not found');
        }

        const [after] = await tx
          .update(events)
          .set({ ...parsed.data, updatedAt: new Date() })
          .where(eq(events.id, eventId))
          .returning({
            waitingRoomEnabled: events.waitingRoomEnabled,
            admissionRatePerMinute: events.admissionRatePerMinute,
            maxActiveAdmissions: events.maxActiveAdmissions,
            admissionWindowSeconds: events.admissionWindowSeconds,
          });

        await writeAuditLog(tx, {
          actorUserId: req.user!.id,
          action: 'queue.config.update',
          entityType: 'event',
          entityId: eventId,
          beforeState: {
            waitingRoomEnabled: before.waitingRoomEnabled,
            admissionRatePerMinute: before.admissionRatePerMinute,
            maxActiveAdmissions: before.maxActiveAdmissions,
            admissionWindowSeconds: before.admissionWindowSeconds,
          },
          afterState: after,
          requestId: req.id,
          ipAddress: req.ip,
        });

        return after;
      });

      return sendSuccess(reply, updated);
    },
  );
}
