import type { FastifyInstance } from 'fastify';
import { registry, startDefaultMetrics, httpRequestsTotal, httpRequestDuration, httpErrorsTotal } from '@ticketrush/shared';

/**
 * Registers Prometheus instrumentation + GET /metrics (docs/17 §3).
 * Route labels use Fastify's route pattern (e.g. /api/v1/events/:eventId) to
 * keep cardinality bounded; unmatched requests fall back to 'unmatched'.
 */
export function registerMetrics(app: FastifyInstance): void {
  startDefaultMetrics();

  app.addHook('onResponse', async (req, reply) => {
    const route = req.routeOptions.url ?? 'unmatched';
    const labels = {
      method: req.method,
      route,
      status_code: String(reply.statusCode),
    };
    httpRequestsTotal.inc(labels);
    httpRequestDuration.observe(labels, reply.elapsedTime / 1000);
  });

  app.get('/metrics', async (_req, reply) => {
    reply.header('Content-Type', registry.contentType);
    return registry.metrics();
  });
}

/** Called from the centralized error handler. */
export function recordHttpError(route: string, errorCode: string, statusCode: number): void {
  httpErrorsTotal.inc({ route, error_code: errorCode, status_code: String(statusCode) });
}
