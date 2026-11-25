// Notifications job handlers (M11-T2, docs/12_NOTIFICATIONS.md §5).
import { Queue } from 'bullmq';
import { and, eq } from 'drizzle-orm';
import {
  db,
  notificationPreferences,
  notifications,
  pushSubscriptions,
  users,
} from '@ticketrush/db';
import {
  QUEUE_NAMES,
  createQueueConnection,
  defaultJobOptions,
  DispatchNotificationPayloadSchema,
  SendEmailPayloadSchema,
  SendWebPushPayloadSchema,
} from '@ticketrush/queue';
import type {
  DispatchNotificationPayload,
  SendEmailPayload,
  SendWebPushPayload,
} from '@ticketrush/queue';
import {
  hasEmailTemplate,
  renderTemplate,
  sendEmail as sendEmailNotification,
  sendWebPushNotification,
} from '@ticketrush/notifications';
import type { NotificationEventType } from '@ticketrush/notifications';
import { notificationsSentTotal } from '@ticketrush/shared';

const REDIS_URL = process.env.REDIS_URL ?? 'redis://localhost:6379';

// Lazy singleton: dispatch-notification enqueues send-web-push / send-email
// sub-jobs onto the same notifications queue.
let notificationsQueue: Queue | null = null;
function getNotificationsQueue(): Queue {
  if (!notificationsQueue) {
    notificationsQueue = new Queue(QUEUE_NAMES.NOTIFICATIONS, {
      connection: createQueueConnection(REDIS_URL),
    });
  }
  return notificationsQueue;
}

// Missing preferences row behaves like schema defaults (all enabled).
const DEFAULT_PREFERENCES = {
  webPushEnabled: true,
  emailEnabled: true,
  inAppEnabled: true,
};

// Events eligible for the NO_ACTIVE_PUSH_SUBSCRIPTION email fallback log.
const PUSH_FALLBACK_ELIGIBLE = new Set(['QUEUE_ADMITTED', 'TICKET_ISSUED']);

export async function dispatchNotification(
  data: DispatchNotificationPayload,
): Promise<{ notificationId?: string; duplicate?: boolean; pushJobs: number; emailQueued: boolean }> {
  const parsed = DispatchNotificationPayloadSchema.parse(data);

  // Dedupe by dedupeKey (unique column).
  const existing = await db
    .select({ id: notifications.id })
    .from(notifications)
    .where(eq(notifications.dedupeKey, parsed.dedupeKey))
    .limit(1);
  if (existing.length > 0) {
    return { duplicate: true, pushJobs: 0, emailQueued: false };
  }

  // Render in-app + email template.
  const rendered = renderTemplate(parsed.eventType as NotificationEventType, parsed.data);

  // 1. Always store in-app notification.
  const inserted = await db
    .insert(notifications)
    .values({
      userId: parsed.userId,
      eventType: parsed.eventType,
      dedupeKey: parsed.dedupeKey,
      title: rendered.title,
      body: rendered.body,
      actionUrl: rendered.actionUrl,
      metadata: parsed.data,
      status: 'DELIVERED',
    })
    .returning({ id: notifications.id });
  const notificationId = inserted[0]!.id;
  notificationsSentTotal.inc({ channel: 'in_app', event_type: parsed.eventType, outcome: 'sent' });

  // 2. Load preferences (missing row = defaults).
  const [prefs] = await db
    .select()
    .from(notificationPreferences)
    .where(eq(notificationPreferences.userId, parsed.userId))
    .limit(1);
  const webPushEnabled = prefs?.webPushEnabled ?? DEFAULT_PREFERENCES.webPushEnabled;
  const emailEnabled = prefs?.emailEnabled ?? DEFAULT_PREFERENCES.emailEnabled;

  const pushPayload = {
    notificationId,
    userId: parsed.userId,
    eventType: parsed.eventType,
    title: rendered.title,
    body: rendered.body,
    actionUrl: rendered.actionUrl,
    correlationId: parsed.correlationId,
  };

  // 3. Web push: one job per active subscription.
  let pushJobs = 0;
  if (webPushEnabled) {
    const subscriptions = await db
      .select({ id: pushSubscriptions.id })
      .from(pushSubscriptions)
      .where(and(eq(pushSubscriptions.userId, parsed.userId), eq(pushSubscriptions.isActive, true)));

    const queue = getNotificationsQueue();
    for (const subscription of subscriptions) {
      const payload: SendWebPushPayload = {
        ...pushPayload,
        subscriptionId: subscription.id,
      };
      SendWebPushPayloadSchema.parse(payload);
      await queue.add(
        'send-web-push',
        payload,
        { jobId: `push-${notificationId}-${subscription.id}`, ...defaultJobOptions(QUEUE_NAMES.NOTIFICATIONS) },
      );
      pushJobs += 1;
    }

    if (
      subscriptions.length === 0 &&
      emailEnabled &&
      PUSH_FALLBACK_ELIGIBLE.has(parsed.eventType)
    ) {
      console.warn(
        JSON.stringify({
          fallbackReason: 'NO_ACTIVE_PUSH_SUBSCRIPTION',
          eventType: parsed.eventType,
          userId: parsed.userId,
          notificationId,
          correlationId: parsed.correlationId,
        }),
      );
    }
  }

  // 4. Email fallback for events with an email template.
  let emailQueued = false;
  if (emailEnabled && hasEmailTemplate(parsed.eventType as NotificationEventType)) {
    const [user] = await db
      .select({ email: users.email })
      .from(users)
      .where(eq(users.id, parsed.userId))
      .limit(1);
    if (user) {
      const payload: SendEmailPayload = {
        notificationId,
        userId: parsed.userId,
        toEmail: user.email,
        templateName: parsed.eventType,
        templateData: parsed.data,
        correlationId: parsed.correlationId,
      };
      SendEmailPayloadSchema.parse(payload);
      await getNotificationsQueue().add(
        'send-email',
        payload,
        { jobId: `email-${notificationId}`, ...defaultJobOptions(QUEUE_NAMES.NOTIFICATIONS) },
      );
      emailQueued = true;
    }
  }

  // TODO(M12): emit in-app notification via Socket.IO.
  return { notificationId, pushJobs, emailQueued };
}

export async function sendWebPush(
  data: SendWebPushPayload,
): Promise<{ delivered: boolean; skipped?: boolean }> {
  const parsed = SendWebPushPayloadSchema.parse(data);

  const [subscription] = await db
    .select()
    .from(pushSubscriptions)
    .where(eq(pushSubscriptions.id, parsed.subscriptionId))
    .limit(1);
  if (!subscription || !subscription.isActive) {
    return { delivered: false, skipped: true };
  }

  let result;
  try {
    result = await sendWebPushNotification(
      {
        endpoint: subscription.endpoint,
        p256dhKey: subscription.p256dhKey,
        authSecret: subscription.authSecret,
      },
      { title: parsed.title, body: parsed.body, actionUrl: parsed.actionUrl },
    );
  } catch (err) {
    // 429/5xx: rethrow so BullMQ retries (max 5 attempts on this queue).
    throw err;
  }

  if (result.gone) {
    // 404/410: subscription is gone permanently; deactivate, no retry.
    await db
      .update(pushSubscriptions)
      .set({ isActive: false, updatedAt: new Date() })
      .where(eq(pushSubscriptions.id, parsed.subscriptionId));
    notificationsSentTotal.inc({ channel: 'web_push', event_type: parsed.eventType, outcome: 'subscription_gone' });
    return { delivered: false };
  }

  await db
    .update(pushSubscriptions)
    .set({ lastUsedAt: new Date(), updatedAt: new Date() })
    .where(eq(pushSubscriptions.id, parsed.subscriptionId));

  notificationsSentTotal.inc({
    channel: 'web_push',
    event_type: parsed.eventType,
    outcome: result.delivered ? 'sent' : 'failed',
  });
  return { delivered: result.delivered };
}

export async function sendEmail(
  data: SendEmailPayload,
): Promise<{ messageId?: string; skipped?: boolean }> {
  const parsed = SendEmailPayloadSchema.parse(data);

  // Re-render with the template name + data carried in the job payload.
  const rendered = renderTemplate(
    parsed.templateName as NotificationEventType,
    parsed.templateData,
  );

  const result = await sendEmailNotification(parsed.toEmail, rendered.email);
  if (result.skipped) {
    return { skipped: true };
  }
  notificationsSentTotal.inc({
    channel: 'email',
    event_type: parsed.templateName,
    outcome: 'sent',
  });
  return { messageId: result.messageId };
}
