// Notifications service (docs/06_API_SPEC.md §9, docs/12_NOTIFICATIONS.md §4).
import { and, desc, eq, isNull, sql } from 'drizzle-orm';
import { ApiError, ERROR_CODES } from '@ticketrush/shared';
import { db, notificationPreferences, notifications, pushSubscriptions } from '@ticketrush/db';
import type {
  ListNotificationsQuery,
  SubscribePushBody,
  UnsubscribePushBody,
  UpdatePreferencesBody,
} from './notifications.schema.js';

const DEFAULT_PREFERENCES = {
  webPushEnabled: true,
  emailEnabled: true,
  inAppEnabled: true,
};

// ---------------------------------------------------------------------------
// GET /notifications

export async function listNotifications(
  userId: string,
  query: ListNotificationsQuery,
): Promise<{
  notifications: Array<typeof notifications.$inferSelect>;
  page: number;
  limit: number;
  total: number;
  unreadCount: number;
}> {
  const page = query.page ?? 1;
  const limit = query.limit ?? 10;
  const conditions = [eq(notifications.userId, userId)];
  if (query.unreadOnly) {
    conditions.push(isNull(notifications.readAt));
  }
  const where = and(...conditions);

  const [totalRow] = await db
    .select({ total: sql<string>`count(*)` })
    .from(notifications)
    .where(where);

  const [unreadRow] = await db
    .select({ unread: sql<string>`count(*)` })
    .from(notifications)
    .where(and(eq(notifications.userId, userId), isNull(notifications.readAt)));

  const rows = await db
    .select()
    .from(notifications)
    .where(where)
    .orderBy(desc(notifications.createdAt))
    .limit(limit)
    .offset((page - 1) * limit);

  return {
    notifications: rows,
    page,
    limit,
    total: Number(totalRow?.total ?? 0),
    unreadCount: Number(unreadRow?.unread ?? 0),
  };
}

// ---------------------------------------------------------------------------
// PATCH /notifications/:notificationId/read

export async function markRead(
  userId: string,
  notificationId: string,
): Promise<{ notificationId: string; readAt: Date }> {
  const readAt = new Date();
  const updated = await db
    .update(notifications)
    .set({ readAt })
    .where(
      and(
        eq(notifications.id, notificationId),
        eq(notifications.userId, userId),
        isNull(notifications.readAt),
      ),
    )
    .returning({ id: notifications.id, readAt: notifications.readAt });

  const row = updated[0];
  if (!row) {
    // Not found, not owned, or already read: treat as not found per spec.
    const [existing] = await db
      .select({ id: notifications.id })
      .from(notifications)
      .where(eq(notifications.id, notificationId))
      .limit(1);
    if (!existing) throw new ApiError(404, ERROR_CODES.NOT_FOUND, 'Notification not found');
    throw new ApiError(409, ERROR_CODES.CONFLICT, 'Notification already read');
  }

  return { notificationId: row.id, readAt: row.readAt ?? readAt };
}

// ---------------------------------------------------------------------------
// PATCH /notifications/read-all

export async function markAllRead(userId: string): Promise<{ updated: number }> {
  const updated = await db
    .update(notifications)
    .set({ readAt: new Date() })
    .where(and(eq(notifications.userId, userId), isNull(notifications.readAt)))
    .returning({ id: notifications.id });

  return { updated: updated.length };
}

// ---------------------------------------------------------------------------
// GET /notifications/preferences

export type NotificationPreferences = typeof notificationPreferences.$inferSelect;

export async function getPreferences(
  userId: string,
): Promise<{ webPushEnabled: boolean; emailEnabled: boolean; inAppEnabled: boolean }> {
  const [prefs] = await db
    .select({
      webPushEnabled: notificationPreferences.webPushEnabled,
      emailEnabled: notificationPreferences.emailEnabled,
      inAppEnabled: notificationPreferences.inAppEnabled,
    })
    .from(notificationPreferences)
    .where(eq(notificationPreferences.userId, userId))
    .limit(1);

  return prefs ?? { ...DEFAULT_PREFERENCES };
}

// ---------------------------------------------------------------------------
// PUT /notifications/preferences

export async function updatePreferences(
  userId: string,
  body: UpdatePreferencesBody,
): Promise<{ webPushEnabled: boolean; emailEnabled: boolean; inAppEnabled: boolean }> {
  const [prefs] = await db
    .insert(notificationPreferences)
    .values({ userId, ...body })
    .onConflictDoUpdate({
      target: notificationPreferences.userId,
      set: { ...body, updatedAt: new Date() },
    })
    .returning({
      webPushEnabled: notificationPreferences.webPushEnabled,
      emailEnabled: notificationPreferences.emailEnabled,
      inAppEnabled: notificationPreferences.inAppEnabled,
    });

  return prefs!;
}

// ---------------------------------------------------------------------------
// POST /notifications/push/subscribe

export async function subscribePush(
  userId: string,
  body: SubscribePushBody,
): Promise<{ subscriptionId: string; endpoint: string }> {
  const now = new Date();
  const [row] = await db
    .insert(pushSubscriptions)
    .values({
      userId,
      endpoint: body.endpoint,
      p256dhKey: body.keys.p256dh,
      authSecret: body.keys.auth,
      lastUsedAt: now,
    })
    .onConflictDoUpdate({
      target: pushSubscriptions.endpoint,
      set: {
        userId,
        isActive: true,
        p256dhKey: body.keys.p256dh,
        authSecret: body.keys.auth,
        lastUsedAt: now,
        updatedAt: now,
      },
    })
    .returning({ id: pushSubscriptions.id, endpoint: pushSubscriptions.endpoint });

  return { subscriptionId: row!.id, endpoint: row!.endpoint };
}

// ---------------------------------------------------------------------------
// DELETE /notifications/push/unsubscribe

export async function unsubscribePush(
  userId: string,
  body: UnsubscribePushBody,
): Promise<{ updated: number }> {
  const updated = await db
    .update(pushSubscriptions)
    .set({ isActive: false, updatedAt: new Date() })
    .where(and(eq(pushSubscriptions.userId, userId), eq(pushSubscriptions.endpoint, body.endpoint)))
    .returning({ id: pushSubscriptions.id });

  return { updated: updated.length };
}
