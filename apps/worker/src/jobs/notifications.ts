import { eq } from 'drizzle-orm';
import { db, notifications, pushSubscriptions } from '@ticketrush/db';
import { DispatchNotificationPayloadSchema, SendWebPushPayloadSchema, SendEmailPayloadSchema } from '@ticketrush/queue';
import type { DispatchNotificationPayload } from '@ticketrush/queue';

type DispatchData = DispatchNotificationPayload;

const NOTIFICATION_TEMPLATES: Record<string, (data: Record<string, unknown>) => { title: string; body: string; actionUrl: string }> = {
  QUEUE_ADMITTED: (data) => ({
    title: 'Kamu sudah masuk!',
    body: 'Kamu diadmit ke event. Segera lanjutkan pemilihan tiket.',
    actionUrl: `/events/${data.eventId}/select`,
  }),
  RESERVATION_EXPIRING: (data) => ({
    title: 'Reservasi hampir kedaluwarsa',
    body: 'Selesaikan pembayaran sebelum waktu habis.',
    actionUrl: `/checkout/${data.reservationId}`,
  }),
  RESERVATION_EXPIRED: (data) => ({
    title: 'Reservasi kedaluwarsa',
    body: 'Reservasi kamu telah kedaluwarsa.',
    actionUrl: `/events/${data.eventId}`,
  }),
  PAYMENT_SUCCEEDED: () => ({
    title: 'Pembayaran berhasil',
    body: 'Pembayaran berhasil. E-ticket sedang diterbitkan.',
    actionUrl: '/tickets',
  }),
  PAYMENT_FAILED: (data) => ({
    title: 'Pembayaran gagal',
    body: 'Pembayaran gagal. Coba lagi sebelum reservasi kedaluwarsa.',
    actionUrl: `/payment/${data.orderId}`,
  }),
  TICKET_ISSUED: () => ({
    title: 'E-ticket siap!',
    body: 'E-ticket kamu sudah diterbitkan.',
    actionUrl: '/tickets',
  }),
};

export async function dispatchNotification(data: DispatchNotificationPayload): Promise<{ duplicate?: boolean; id?: string }> {
  const parsed = DispatchNotificationPayloadSchema.parse(data);

  const existing = await db
    .select({ id: notifications.id })
    .from(notifications)
    .where(eq(notifications.dedupeKey, parsed.dedupeKey))
    .limit(1);
  if (existing.length > 0) {
    return { duplicate: true };
  }

  const templateFn = NOTIFICATION_TEMPLATES[parsed.eventType];
  let title: string = parsed.eventType;
  let body = '';
  let actionUrl = '';
  if (templateFn) {
    const rendered = templateFn(parsed.data);
    title = rendered.title;
    body = rendered.body;
    actionUrl = rendered.actionUrl;
  }

  const inserted = await db
    .insert(notifications)
    .values({
      userId: parsed.userId,
      eventType: parsed.eventType,
      dedupeKey: parsed.dedupeKey,
      title,
      body,
      actionUrl,
      metadata: parsed.data,
      status: 'DELIVERED',
    })
    .returning({ id: notifications.id });

  return { id: inserted[0]!.id };
}

export async function sendWebPush(data: { notificationId: string; subscriptionId: string; userId: string; title: string; body: string; actionUrl: string; correlationId: string }): Promise<{ sent: boolean; stub: boolean; skipped?: boolean }> {
  const parsed = SendWebPushPayloadSchema.parse(data);

  const [subscription] = await db
    .select()
    .from(pushSubscriptions)
    .where(eq(pushSubscriptions.id, parsed.subscriptionId))
    .limit(1);
  if (!subscription || !subscription.isActive) {
    return { sent: false, stub: true, skipped: true };
  }

  // TODO: implement web-push sending; handle 404/410 by deactivating subscription
  // WEB PUSH SENDING IS STUBBED for now (no web-push package yet)
  console.log(`[web-push] would send to subscription ${parsed.subscriptionId}: ${parsed.title}`);

  await db
    .update(pushSubscriptions)
    .set({ lastUsedAt: new Date(), updatedAt: new Date() })
    .where(eq(pushSubscriptions.id, parsed.subscriptionId));

  return { sent: false, stub: true };
}

export async function sendEmail(data: { notificationId: string; userId: string; toEmail: string; templateName: string; templateData: Record<string, unknown>; correlationId: string }): Promise<{ sent: boolean; stub: boolean }> {
  const parsed = SendEmailPayloadSchema.parse(data);

  const smtpHost = process.env.SMTP_HOST;
  if (smtpHost) {
    // TODO: implement nodemailer integration once installed
    try {
      const nodemailer = require('nodemailer');
      const transporter = nodemailer.createTransport({ host: smtpHost });
      await transporter.sendMail({
        from: process.env.SMTP_FROM ?? 'noreply@ticketrush.local',
        to: parsed.toEmail,
        subject: parsed.templateName,
        text: JSON.stringify(parsed.templateData),
      });
      return { sent: true, stub: false };
    } catch (err) {
      console.warn(`[email] nodemailer not available, stubbing: ${(err as Error).message}`);
    }
  }

  console.log(`[email] would send to ${parsed.toEmail}: template ${parsed.templateName}`);
  // TODO: install nodemailer in worker dependencies and implement sendEmail
  return { sent: false, stub: true };
}
