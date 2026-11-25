import Fastify from 'fastify';
import { config } from './config.js';
import { loggerOptions } from './plugins/logger.js';
import { registerCors } from './plugins/cors.js';
import { registerHelmet } from './plugins/helmet.js';
import { registerCookie } from './plugins/cookie.js';
import { registerSwagger } from './plugins/swagger.js';
import { registerRateLimit } from './plugins/rate-limit.js';
import { registerCsrf } from './plugins/csrf.js';
import { registerErrorHandler } from './plugins/error-handler.js';
import { registerHealth } from './plugins/health.js';
import { registerMetrics } from './plugins/metrics.js';
import { authRoutes } from './modules/auth/auth.routes.js';
import { eventRoutes } from './modules/events/events.routes.js';
import { queueRoutes } from './modules/queue/queue.routes.js';
import { queueAdminRoutes } from './modules/queue/queue.admin.routes.js';
import { reservationRoutes } from './modules/reservations/reservations.routes.js';
import { orderRoutes } from './modules/orders/orders.routes.js';
import { registerTicketsRoutes } from './modules/tickets/tickets.routes.js';
import { notificationRoutes } from './modules/notifications/notifications.routes.js';
import { dashboardRoutes } from './modules/dashboard/dashboard.routes.js';
import { adminMonitoringRoutes } from './modules/admin/admin.routes.js';

async function main(): Promise<void> {
  const app = Fastify({
    logger: loggerOptions(),
    bodyLimit: 1048576, // 1 MB (docs/14_SECURITY.md §4)
    trustProxy: true,
    genReqId: () => `req_${crypto.randomUUID()}`,
  });

  // Ordering: error handler early, then security, then routes.
  registerErrorHandler(app);
  await registerHelmet(app);
  await registerCors(app);
  await registerCookie(app);
  await registerRateLimit(app);
  await registerSwagger(app);
  registerCsrf(app);
  registerHealth(app);
  registerMetrics(app);

  await app.register(
    async (v1) => {
      await v1.register(authRoutes);
      await v1.register(eventRoutes);
      await v1.register(queueRoutes);
      await v1.register(queueAdminRoutes);
      await v1.register(reservationRoutes);
      await v1.register(orderRoutes);
      await v1.register(registerTicketsRoutes);
      await v1.register(notificationRoutes);
      await v1.register(dashboardRoutes);
      await v1.register(adminMonitoringRoutes);
    },
    { prefix: '/api/v1' },
  );

  const shutdown = async (signal: string): Promise<void> => {
    app.log.info({ signal }, 'shutting down');
    await app.close();
    process.exit(0);
  };
  process.on('SIGINT', () => void shutdown('SIGINT'));
  process.on('SIGTERM', () => void shutdown('SIGTERM'));

  await app.listen({ port: config.port, host: config.host });
  app.log.info(`ticketrush api listening on ${config.host}:${config.port}`);
}

main().catch((err) => {
  console.error('fatal: failed to start api', err);
  process.exit(1);
});
