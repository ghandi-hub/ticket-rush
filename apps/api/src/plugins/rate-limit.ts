// Redis-backed rate limiting (docs/06_API_SPEC.md §1.5).
import type { FastifyInstance } from 'fastify';
import rateLimit from '@fastify/rate-limit';
import { ApiError } from '@ticketrush/shared';
import { redis } from '../lib/redis.js';
import { requestIdOf } from '../lib/envelope.js';

export async function registerRateLimit(app: FastifyInstance): Promise<void> {
  await app.register(rateLimit, {
    global: true,
    // LOAD_TEST_MODE raises the ceiling so a single k6 host is not throttled
    // (docs/16 §2); concurrency guarantees in PostgreSQL are unaffected.
    max: process.env.LOAD_TEST_MODE === 'true' ? 100_000 : 120,
    timeWindow: '1 minute',
    redis,
    nameSpace: 'rl:',
    // Serializing to Redis means ioredis replies; keep default in-memory
    // fallback only if Redis is unavailable at construction.
    keyGenerator: (req) => {
      const userId = (req as { user?: { id: string } }).user?.id;
      return userId ?? req.ip;
    },
    errorResponseBuilder: (_req, _ctx) =>
      new ApiError(429, 'RATE_LIMITED', 'Too many requests, slow down'),
  });

  // Standard error envelope + Retry-After for 429s.
  app.addHook('onSend', async (req, reply, payload) => {
    if (reply.statusCode === 429) {
      const retryAfter = reply.getHeader('retry-after');
      if (retryAfter) void reply.header('Retry-After', String(retryAfter));
      return JSON.stringify({
        success: false,
        error: {
          code: 'RATE_LIMITED',
          message: 'Too many requests, slow down',
          requestId: requestIdOf(req),
        },
      });
    }
    return payload;
  });
}
