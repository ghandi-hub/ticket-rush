// Waiting room & admission schemas (docs/06_API_SPEC.md §5).

import { z } from 'zod';
import { ERROR_CODES } from '@ticketrush/shared';
import { ApiError } from '@ticketrush/shared';

export const admissionTokenHeaderSchema = z
  .string()
  .min(32)
  .max(128)
  .regex(/^[0-9a-fA-F]{64}$/, 'X-Admission-Token must be a 64-char hex token');

/** Require the Idempotency-Key header on POST /queue/join (BR-011). */
export function requireIdempotencyKey(req: { headers: Record<string, unknown> }): string {
  const raw = req.headers['idempotency-key'];
  if (typeof raw !== 'string' || raw.length === 0) {
    throw new ApiError(400, ERROR_CODES.VALIDATION_ERROR, 'Idempotency-Key header is required');
  }
  return raw;
}

/** Require the X-Admission-Token header on POST /admission/verify. */
export function requireAdmissionToken(req: { headers: Record<string, unknown> }): string {
  const raw = req.headers['x-admission-token'];
  const result = admissionTokenHeaderSchema.safeParse(raw);
  if (!result.success) {
    throw new ApiError(400, ERROR_CODES.VALIDATION_ERROR, 'X-Admission-Token header is required (64-char hex)');
  }
  return result.data;
}

// Fastify JSON schemas for route-level validation.
export const eventIdParamsJsonSchema = {
  type: 'object',
  required: ['eventId'],
  properties: { eventId: { type: 'string', format: 'uuid' } },
} as const;
