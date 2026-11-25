// Notification routes (docs/06_API_SPEC.md §9).
// TODO(M12): Socket.IO in-app realtime delivery (frontend integration task).
import type { FastifyInstance } from 'fastify';
import { sendSuccess } from '../../lib/envelope.js';
import { requireAuth } from '../auth/auth.middleware.js';
import {
  listQueryJsonSchema,
  markReadBodyJsonSchema,
  notificationIdParamsJsonSchema,
  subscribeBodyJsonSchema,
  unsubscribeBodyJsonSchema,
  updatePreferencesBodyJsonSchema,
  type ListNotificationsQuery,
  type SubscribePushBody,
  type UnsubscribePushBody,
  type UpdatePreferencesBody,
} from './notifications.schema.js';
import {
  getPreferences,
  listNotifications,
  markAllRead,
  markRead,
  subscribePush,
  unsubscribePush,
  updatePreferences,
} from './notifications.service.js';

export async function notificationRoutes(app: FastifyInstance): Promise<void> {
  app.get(
    '/notifications',
    { preHandler: requireAuth, schema: { querystring: listQueryJsonSchema } },
    async (req, reply) => {
      const query = (req.query ?? {}) as ListNotificationsQuery;
      const result = await listNotifications(req.user!.id, {
        page: query.page ?? 1,
        limit: query.limit ?? 10,
        unreadOnly: query.unreadOnly,
      });
      return sendSuccess(reply, result);
    },
  );

  app.patch(
    '/notifications/read-all',
    { preHandler: requireAuth, schema: { body: markReadBodyJsonSchema } },
    async (req, reply) => {
      const result = await markAllRead(req.user!.id);
      return sendSuccess(reply, result);
    },
  );

  app.patch(
    '/notifications/:notificationId/read',
    {
      preHandler: requireAuth,
      schema: { params: notificationIdParamsJsonSchema, body: markReadBodyJsonSchema },
    },
    async (req, reply) => {
      const { notificationId } = req.params as { notificationId: string };
      const result = await markRead(req.user!.id, notificationId);
      return sendSuccess(reply, result);
    },
  );

  app.get(
    '/notifications/preferences',
    { preHandler: requireAuth },
    async (req, reply) => {
      const result = await getPreferences(req.user!.id);
      return sendSuccess(reply, result);
    },
  );

  app.put(
    '/notifications/preferences',
    { preHandler: requireAuth, schema: { body: updatePreferencesBodyJsonSchema } },
    async (req, reply) => {
      const result = await updatePreferences(req.user!.id, req.body as UpdatePreferencesBody);
      return sendSuccess(reply, result);
    },
  );

  app.post(
    '/notifications/push/subscribe',
    { preHandler: requireAuth, schema: { body: subscribeBodyJsonSchema } },
    async (req, reply) => {
      const result = await subscribePush(req.user!.id, req.body as SubscribePushBody);
      return sendSuccess(reply, result);
    },
  );

  app.delete(
    '/notifications/push/unsubscribe',
    { preHandler: requireAuth, schema: { body: unsubscribeBodyJsonSchema } },
    async (req, reply) => {
      const result = await unsubscribePush(req.user!.id, req.body as UnsubscribePushBody);
      return sendSuccess(reply, result);
    },
  );
}
