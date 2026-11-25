// CSRF middleware (docs/14_SECURITY.md §4).
// For all POST/PUT/PATCH/DELETE:
//   - header X-Requested-With must be exactly 'TicketRush'
//   - if header Origin is present, it must match ALLOWED_ORIGINS
// Public auth endpoints (register/login/logout/me) are still CSRF-protected:
// logout is state-changing, and register/login attacker abuse is covered by
// SameSite=Lax + this header check, matching the spec's blanket rule.
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { config } from '../config.js';
import { requestIdOf } from '../lib/envelope.js';

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);
const MUTATING = ['POST', 'PUT', 'PATCH', 'DELETE'];

export function registerCsrf(app: FastifyInstance): void {
  app.addHook('onRequest', async (req: FastifyRequest, reply: FastifyReply) => {
    const url = req.url;
    const isHealth = url.startsWith('/health');
    const isDocs = url.startsWith('/docs');
    if (SAFE_METHODS.has(req.method) || isHealth || isDocs) return;

    const requestedWith = req.headers['x-requested-with'];
    if (requestedWith !== 'TicketRush') {
      void reply
        .status(403)
        .header('x-request-id', requestIdOf(req))
        .send({
          success: false,
          error: {
            code: 'CSRF_CHECK_FAILED',
            message: 'Missing or invalid X-Requested-With header',
            requestId: requestIdOf(req),
          },
        });
      return reply;
    }

    const origin = req.headers.origin;
    if (typeof origin === 'string' && origin.length > 0 && !config.allowedOrigins.includes(origin)) {
      void reply
        .status(403)
        .header('x-request-id', requestIdOf(req))
        .send({
          success: false,
          error: {
            code: 'CSRF_CHECK_FAILED',
            message: 'Origin not allowed',
            requestId: requestIdOf(req),
          },
        });
      return reply;
    }
    return undefined;
  });
}

export const CSRF_MUTATING_METHODS = MUTATING;
