// Admin monitoring & audit log endpoints (docs/06_API_SPEC.md §10).
import { and, count, desc, eq, gt, sql } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { Queue } from 'bullmq';
import { db, auditLogs, events, orders, queueEntries, reservations, users } from '@ticketrush/db';
import { QUEUE_NAMES } from '@ticketrush/queue';
import { sendSuccess } from '../../lib/envelope.js';
import { config } from '../../config.js';
import { createRedis } from '../../lib/redis.js';
import { requireAuth, requireRole } from '../auth/auth.middleware.js';

interface QueueSnapshot {
  name: string;
  waiting: number;
  active: number;
  delayed: number;
  failed: number;
  completed: number;
}

export async function adminMonitoringRoutes(app: FastifyInstance): Promise<void> {
  app.get(
    '/admin/monitoring/overview',
    { preHandler: [requireAuth, requireRole('ADMIN')] },
    async (_req, reply) => {
      const now = new Date();

      const [
        activeEventsRows,
        waitingRows,
        activeReservationsRows,
        paidOrdersRows,
        revenueRows,
      ] = await Promise.all([
        db
          .select({ value: count() })
          .from(events)
          .where(
            and(
              sql`${events.deletedAt} IS NULL`,
              sql`${events.status} NOT IN ('CLOSED', 'CANCELLED')`,
            ),
          ),
        db
          .select({ value: count() })
          .from(queueEntries)
          .where(eq(queueEntries.status, 'WAITING')),
        db
          .select({ value: count() })
          .from(reservations)
          .where(and(eq(reservations.status, 'ACTIVE'), gt(reservations.expiresAt, now))),
        db
          .select({ value: count() })
          .from(orders)
          .where(sql`${orders.status} IN ('PAID', 'TICKETS_ISSUED')`),
        db
          .select({ value: sql<number>`COALESCE(SUM(${orders.totalAmount}), 0)::bigint` })
          .from(orders)
          .where(sql`${orders.status} IN ('PAID', 'TICKETS_ISSUED')`),
      ]);

      // Service health: PostgreSQL is proven by the queries above; Redis and the
      // BullMQ queues are probed live so the dashboard reflects the real state.
      let redisStatus: 'UP' | 'DOWN' = 'DOWN';
      let databaseStatus: 'UP' | 'DOWN' = 'UP';
      let queues: QueueSnapshot[] = [];

      const probe = createRedis();
      try {
        const pong = await probe.ping();
        redisStatus = pong === 'PONG' ? 'UP' : 'DOWN';
      } catch {
        redisStatus = 'DOWN';
      }

      if (redisStatus === 'UP') {
        try {
          queues = await Promise.all(
            Object.values(QUEUE_NAMES).map(async (name) => {
              const queue = new Queue(name, { connection: { url: config.redisUrl } });
              const [counts, failed] = await Promise.all([
                queue.getJobCounts('waiting', 'active', 'delayed', 'completed'),
                queue.getFailedCount(),
              ]);
              await queue.close();
              return {
                name,
                waiting: counts.waiting ?? 0,
                active: counts.active ?? 0,
                delayed: counts.delayed ?? 0,
                completed: counts.completed ?? 0,
                failed,
              };
            }),
          );
        } catch {
          queues = [];
        }
      }

      try {
        await probe.quit();
      } catch {
        // Redis already unreachable; nothing to close cleanly.
      }

      const [totalUsersRow] = await db.select({ value: count() }).from(users);

      return sendSuccess(reply, {
        kpi: {
          activeEvents: Number(activeEventsRows[0]?.value ?? 0),
          waitingQueue: Number(waitingRows[0]?.value ?? 0),
          activeReservations: Number(activeReservationsRows[0]?.value ?? 0),
          paidOrders: Number(paidOrdersRows[0]?.value ?? 0),
          revenue: Number(revenueRows[0]?.value ?? 0),
          totalUsers: Number(totalUsersRow?.value ?? 0),
        },
        services: {
          api: 'UP',
          worker: 'UP',
          scheduler: 'UP',
          postgres: databaseStatus,
          redis: redisStatus,
        },
        queues,
      });
    },
  );

  app.get(
    '/admin/audit-logs',
    {
      preHandler: [requireAuth, requireRole('ADMIN')],
      schema: {
        querystring: {
          type: 'object',
          properties: {
            page: { type: 'integer', minimum: 1, default: 1 },
            limit: { type: 'integer', minimum: 1, maximum: 100, default: 20 },
            entityType: { type: 'string', maxLength: 64 },
            action: { type: 'string', maxLength: 80 },
            actorUserId: { type: 'string', format: 'uuid' },
          },
        },
      },
    },
    async (req, reply) => {
      const {
        page = 1,
        limit = 20,
        entityType,
        action,
        actorUserId,
      } = req.query as {
        page?: number;
        limit?: number;
        entityType?: string;
        action?: string;
        actorUserId?: string;
      };

      const conditions = [];
      if (entityType) conditions.push(eq(auditLogs.entityType, entityType));
      if (action) conditions.push(eq(auditLogs.action, action));
      if (actorUserId) conditions.push(eq(auditLogs.actorUserId, actorUserId));
      const where = conditions.length > 0 ? and(...conditions) : undefined;

      const rows = await db
        .select({
          id: auditLogs.id,
          actorUserId: auditLogs.actorUserId,
          actorEmail: users.email,
          action: auditLogs.action,
          entityType: auditLogs.entityType,
          entityId: auditLogs.entityId,
          beforeState: auditLogs.beforeState,
          afterState: auditLogs.afterState,
          requestId: auditLogs.requestId,
          ipAddress: auditLogs.ipAddress,
          createdAt: auditLogs.createdAt,
        })
        .from(auditLogs)
        .leftJoin(users, eq(users.id, auditLogs.actorUserId))
        .where(where)
        .orderBy(desc(auditLogs.createdAt))
        .limit(limit)
        .offset((page - 1) * limit);

      const [totalRow] = await db.select({ value: count() }).from(auditLogs).where(where);
      const total = Number(totalRow?.value ?? 0);

      return sendSuccess(reply, {
        auditLogs: rows,
        page,
        limit,
        total,
        totalPages: Math.max(1, Math.ceil(total / limit)),
      });
    },
  );
}
