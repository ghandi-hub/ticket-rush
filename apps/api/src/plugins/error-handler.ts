// Centralized error handling (docs/06_API_SPEC.md §1.2, §1.3).
import type { FastifyError, FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { ApiError } from '@ticketrush/shared';
import { requestIdOf } from '../lib/envelope.js';
import { recordHttpError } from './metrics.js';

interface ZodIssueLike {
  path: (string | number | symbol)[];
  message: string;
}

function isZodError(value: unknown): value is { issues: ZodIssueLike[]; name: string } {
  return (
    typeof value === 'object' &&
    value !== null &&
    (value as { name?: string }).name === 'ZodError' &&
    Array.isArray((value as { issues?: unknown }).issues)
  );
}

export function registerErrorHandler(app: FastifyInstance): void {
  app.setErrorHandler(
    (err: FastifyError | ApiError | Error, req: FastifyRequest, reply: FastifyReply) => {
      const requestId = requestIdOf(req);
      void reply.header('x-request-id', requestId);

      if (err instanceof ApiError) {
        recordHttpError(req.routeOptions.url ?? 'unmatched', err.code, err.statusCode);
        void reply.status(err.statusCode).send({
          success: false,
          error: {
            code: err.code,
            message: err.message,
            ...(err.details !== undefined ? { details: err.details } : {}),
            requestId,
          },
        });
        return;
      }

      if (isZodError(err)) {
        recordHttpError(req.routeOptions.url ?? 'unmatched', 'VALIDATION_ERROR', 400);
        void reply.status(400).send({
          success: false,
          error: {
            code: 'VALIDATION_ERROR',
            message: 'Payload failed validation',
            details: err.issues.map((i) => ({
              path: i.path.map(String).join('.'),
              message: i.message,
            })),
            requestId,
          },
        });
        return;
      }

      // @fastify/swagger schema validation errors carry a `statusCode`.
      const rawStatus = (err as FastifyError).statusCode;
      const statusCode = typeof rawStatus === 'number' ? rawStatus : 500;

      if (statusCode >= 500) {
        recordHttpError(req.routeOptions.url ?? 'unmatched', 'SERVICE_UNAVAILABLE', 503);
        req.log.error({ err }, 'Unhandled error');
        void reply.status(503).send({
          success: false,
          error: {
            code: 'SERVICE_UNAVAILABLE',
            message: 'Internal service error',
            requestId,
          },
        });
        return;
      }

      recordHttpError(req.routeOptions.url ?? 'unmatched', (err as FastifyError).code ?? 'VALIDATION_ERROR', statusCode);
      req.log.warn({ err }, 'Request rejected');
      void reply.status(statusCode).send({
        success: false,
        error: {
          code: (err as FastifyError).code ?? 'VALIDATION_ERROR',
          message: err.message,
          requestId,
        },
      });
    },
  );

  app.setNotFoundHandler((req, reply) => {
    const requestId = requestIdOf(req);
    void reply.header('x-request-id', requestId).status(404).send({
      success: false,
      error: {
        code: 'NOT_FOUND',
        message: `Route ${req.method} ${req.url} not found`,
        requestId,
      },
    });
  });
}
