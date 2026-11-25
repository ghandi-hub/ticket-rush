// Auth middleware: requireAuth + requireRole (docs/14_SECURITY.md §3).
import type { FastifyReply, FastifyRequest } from 'fastify';
import { ApiError, ERROR_CODES } from '@ticketrush/shared';
import { config } from '../../config.js';
import { resolveSession } from './auth.service.js';

/** Attach req.user from the opaque session cookie; 401 otherwise. */
export async function requireAuth(req: FastifyRequest, _reply: FastifyReply): Promise<void> {
  const rawToken = req.cookies[config.session.cookieName];
  if (!rawToken) {
    throw new ApiError(401, ERROR_CODES.UNAUTHORIZED, 'Authentication required');
  }

  const session = await resolveSession(rawToken);
  if (!session) {
    throw new ApiError(401, ERROR_CODES.UNAUTHORIZED, 'Session invalid or expired');
  }

  req.user = {
    id: session.user.id,
    email: session.user.email,
    fullName: session.user.fullName,
    role: session.user.role,
    createdAt: session.user.createdAt,
    sessionId: session.sessionId,
    sessionExpiresAt: session.sessionExpiresAt,
  };
}

export function requireRole(...roles: Array<'USER' | 'ADMIN'>) {
  return async (req: FastifyRequest, _reply: FastifyReply): Promise<void> => {
    if (!req.user) {
      throw new ApiError(401, ERROR_CODES.UNAUTHORIZED, 'Authentication required');
    }
    if (!roles.includes(req.user.role)) {
      throw new ApiError(403, ERROR_CODES.FORBIDDEN, 'Insufficient permissions');
    }
  };
}
