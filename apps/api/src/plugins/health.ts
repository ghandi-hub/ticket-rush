// Liveness + readiness probes (docs/06_API_SPEC.md §2).
import type { FastifyInstance } from 'fastify';
import { sql } from 'drizzle-orm';
import { db } from '@ticketrush/db';
import { redis } from '../lib/redis.js';
import { requestIdOf } from '../lib/envelope.js';

export function registerHealth(app: FastifyInstance): void {
  app.get('/health/live', async (_req, reply) => {
    void reply.header('x-request-id', requestIdOf(_req));
    return { status: 'ok', uptime: process.uptime() };
  });

  app.get('/health/ready', async (req, reply) => {
    const [postgres, redisUp] = await Promise.all([
      db.execute(sql`select 1`).then(
        () => 'up' as const,
        () => 'down' as const,
      ),
      redis
        .ping()
        .then(() => 'up' as const)
        .catch(() => 'down' as const),
    ]);

    const ready = postgres === 'up' && redisUp === 'up';
    void reply
      .status(ready ? 200 : 503)
      .header('x-request-id', requestIdOf(req))
      .send(
        ready
          ? { status: 'ready', postgres, redis: redisUp }
          : {
              success: false,
              error: {
                code: 'SERVICE_UNAVAILABLE',
                message: 'Dependencies not ready',
                requestId: requestIdOf(req),
              },
            },
      );
  });
}
