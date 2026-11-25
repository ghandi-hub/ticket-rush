// Security headers (docs/14_SECURITY.md §6).
import type { FastifyInstance } from 'fastify';
import helmet from '@fastify/helmet';
import { config } from '../config.js';

export async function registerHelmet(app: FastifyInstance): Promise<void> {
  await app.register(helmet, {
    contentSecurityPolicy: false, // CSP is set at Nginx edge per spec.
    strictTransportSecurity: config.isProduction
      ? { maxAge: 31536000, includeSubDomains: true }
      : false,
    frameguard: { action: 'deny' },
    referrerPolicy: { policy: 'strict-origin-when-cross-origin' },
  });
}
