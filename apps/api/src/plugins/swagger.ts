// OpenAPI docs (docs/06_API_SPEC.md: GET /docs + /docs/json, dev/admin only).
import type { FastifyInstance } from 'fastify';
import swagger from '@fastify/swagger';
import swaggerUi from '@fastify/swagger-ui';
import { config } from '../config.js';

export async function registerSwagger(app: FastifyInstance): Promise<void> {
  await app.register(swagger, {
    openapi: {
      info: {
        title: 'TicketRush API',
        description: 'TicketRush ticketing platform API. Base path /api/v1.',
        version: '1.0.0',
      },
      servers: [{ url: `/api/v1` }],
      components: {
        securitySchemes: {
          sessionCookie: {
            type: 'apiKey',
            in: 'cookie',
            name: config.session.cookieName,
          },
        },
      },
    },
  });

  if (!config.isProduction) {
    await app.register(swaggerUi, {
      routePrefix: '/docs',
      uiConfig: { docExpansion: 'none' },
    });
  }
}
