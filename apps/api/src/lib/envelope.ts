// Standard response envelope helpers (docs/06_API_SPEC.md §1.2).
import type { FastifyReply, FastifyRequest } from 'fastify';
import { randomUUID } from 'node:crypto';

export interface EnvelopeMeta {
  requestId: string;
  pagination?: { page: number; limit: number; total: number; totalPages: number };
}

export function requestIdOf(req: FastifyRequest): string {
  const existing = req.headers['x-request-id'];
  return typeof existing === 'string' && existing.length > 0 ? existing : (req.id as string);
}

export function sendSuccess<T>(
  reply: FastifyReply,
  data: T,
  meta?: Omit<EnvelopeMeta, 'requestId'>,
): FastifyReply {
  const requestId = requestIdOf(reply.request);
  void reply.header('x-request-id', requestId);
  return reply.status(reply.statusCode || 200).send({
    success: true,
    data,
    meta: { requestId, ...(meta ?? {}) },
  });
}

export function newRequestId(): string {
  return `req_${randomUUID()}`;
}
