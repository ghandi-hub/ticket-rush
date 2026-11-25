import { renderTemplate } from './templates.js';

export type NotificationEventType =
  | 'QUEUE_ADMITTED'
  | 'RESERVATION_EXPIRING'
  | 'RESERVATION_EXPIRED'
  | 'PAYMENT_SUCCEEDED'
  | 'PAYMENT_FAILED'
  | 'TICKET_ISSUED';

export interface RenderedNotification {
  title: string;
  body: string;
  actionUrl: string;
  email: {
    subject: string;
    html: string;
    text: string;
  };
}

export interface WebPushSubscription {
  endpoint: string;
  p256dhKey: string;
  authSecret: string;
}

export interface WebPushPayload {
  title: string;
  body: string;
  actionUrl: string;
}

export interface WebPushResult {
  delivered: boolean;
  gone?: boolean;
}

export interface EmailTemplate {
  subject: string;
  html: string;
  text: string;
}

export interface EmailResult {
  messageId?: string;
  skipped?: boolean;
}

export { renderTemplate, hasEmailTemplate } from './templates.js';

export async function sendWebPushNotification(
  subscription: WebPushSubscription,
  payload: WebPushPayload,
): Promise<WebPushResult> {
  const { VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY, VAPID_SUBJECT } = process.env;
  if (!VAPID_PUBLIC_KEY || !VAPID_PRIVATE_KEY || !VAPID_SUBJECT) {
    throw new Error(
      'Missing VAPID configuration: VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY and VAPID_SUBJECT must be set',
    );
  }

  const webpush = await import('web-push');
  const webpushApi = (
    webpush as unknown as { default: typeof import('web-push') }
  ).default;
  webpushApi.setVapidDetails(VAPID_SUBJECT, VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY);

  try {
    await webpushApi.sendNotification(
      {
        endpoint: subscription.endpoint,
        keys: {
          p256dh: subscription.p256dhKey,
          auth: subscription.authSecret,
        },
      },
      JSON.stringify(payload),
    );
    return { delivered: true };
  } catch (err) {
    const statusCode = (err as { statusCode?: number }).statusCode;
    if (statusCode === 404 || statusCode === 410) {
      return { delivered: false, gone: true };
    }
    throw err;
  }
}

export async function sendEmail(to: string, template: EmailTemplate): Promise<EmailResult> {
  const smtpHost = process.env.SMTP_HOST;
  if (!smtpHost) {
    return { skipped: true };
  }

  const nodemailer = await import('nodemailer');
  const transport = nodemailer.createTransport({
    host: smtpHost,
    port: Number(process.env.SMTP_PORT ?? 1025),
    secure: process.env.SMTP_SECURE === 'true',
    auth:
      process.env.SMTP_USER && process.env.SMTP_PASS
        ? { user: process.env.SMTP_USER, pass: process.env.SMTP_PASS }
        : undefined,
  });

  const info = await transport.sendMail({
    from: process.env.EMAIL_FROM ?? 'TicketRush <no-reply@ticketrush.local>',
    to,
    subject: template.subject,
    html: template.html,
    text: template.text,
  });

  return { messageId: info.messageId };
}
