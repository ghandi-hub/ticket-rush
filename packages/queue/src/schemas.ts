// Job payload schemas (docs/11_ASYNC_JOBS.md §5).
import { z } from 'zod';

// admit-batch: payload not specified in doc; minimal inferred shape, all optional.
export const AdmitBatchPayloadSchema = z.object({
  eventId: z.string().uuid().optional(),
  correlationId: z.string().optional(),
});

// expire-admissions: intentionally empty.
export const ExpireAdmissionsPayloadSchema = z.object({}).loose();

// issue-tickets
export const IssueTicketsPayloadSchema = z.object({
  orderId: z.string().uuid(),
  eventId: z.string().uuid(),
  userId: z.string().uuid(),
  correlationId: z.string(),
});

// expire-reservation
export const ExpireReservationPayloadSchema = z.object({
  reservationId: z.string().uuid(),
  eventId: z.string().uuid(),
  userId: z.string().uuid(),
  correlationId: z.string(),
});

// dispatch-notification
export const DispatchNotificationPayloadSchema = z.object({
  eventType: z.enum([
    'QUEUE_ADMITTED',
    'RESERVATION_EXPIRING',
    'RESERVATION_EXPIRED',
    'PAYMENT_SUCCEEDED',
    'PAYMENT_FAILED',
    'TICKET_ISSUED',
  ]),
  userId: z.string().uuid(),
  dedupeKey: z.string().min(1),
  data: z.record(z.string(), z.unknown()),
  correlationId: z.string(),
});

// send-web-push
export const SendWebPushPayloadSchema = z.object({
  notificationId: z.string().uuid(),
  subscriptionId: z.string().uuid(),
  userId: z.string().uuid(),
  title: z.string(),
  body: z.string(),
  actionUrl: z.string(),
  correlationId: z.string(),
  // Carried for Prometheus labelling (docs/17 §3.2 notifications_sent_total).
  eventType: z.string().optional(),
});

// send-email
export const SendEmailPayloadSchema = z.object({
  notificationId: z.string().uuid(),
  userId: z.string().uuid(),
  toEmail: z.string().email(),
  templateName: z.string(),
  templateData: z.record(z.string(), z.unknown()),
  correlationId: z.string(),
});

// cleanup-idempotency-keys / cleanup-old-outbox / cleanup-expired-sessions
export const CleanupPayloadSchema = z.object({}).loose();

export type AdmitBatchPayload = z.infer<typeof AdmitBatchPayloadSchema>;
export type ExpireAdmissionsPayload = z.infer<typeof ExpireAdmissionsPayloadSchema>;
export type IssueTicketsPayload = z.infer<typeof IssueTicketsPayloadSchema>;
export type ExpireReservationPayload = z.infer<typeof ExpireReservationPayloadSchema>;
export type DispatchNotificationPayload = z.infer<typeof DispatchNotificationPayloadSchema>;
export type SendWebPushPayload = z.infer<typeof SendWebPushPayloadSchema>;
export type SendEmailPayload = z.infer<typeof SendEmailPayloadSchema>;
export type CleanupPayload = z.infer<typeof CleanupPayloadSchema>;

// Legacy aliases used by existing workers (M6/M9 naming kept for compatibility).
export type AdmitBatchJobData = AdmitBatchPayload;
export type ExpireAdmissionsJobData = Record<string, never>;
export type IssueTicketsJobData = IssueTicketsPayload;
export type SweepUnissuedJobData = Record<string, never>;
