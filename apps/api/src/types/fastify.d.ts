// Fastify type augmentation for the authenticated request user.
import type { userRole } from '@ticketrush/db';

declare module 'fastify' {
  interface FastifyRequest {
    user?: {
      id: string;
      email: string;
      fullName: string;
      role: (typeof userRole.enumValues)[number];
      createdAt: Date;
      sessionId: string;
      sessionExpiresAt: Date;
    };
  }
}

export {};
