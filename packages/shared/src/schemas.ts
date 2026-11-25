// Zod schemas for API payloads (validated against 06_API_SPEC.md).
// Zod 4. Import as `z` from 'zod'.

import { z } from 'zod';
import {
  CATEGORY_SEATING_TYPE,
  PAYMENT_SIMULATION_MODE,
} from './constants.js';

// ---------------------------------------------------------------------------
// Primitives

export const uuidSchema = z.string().uuid();

export const emailSchema = z
  .string()
  .trim()
  .toLowerCase()
  .max(255)
  .email();

export const passwordSchema = z
  .string()
  .min(8, 'Password must be at least 8 characters')
  .max(128)
  .regex(/[a-zA-Z]/, 'Password must contain a letter')
  .regex(/[0-9]/, 'Password must contain a digit');

export const fullNameSchema = z
  .string()
  .trim()
  .min(2)
  .max(120);

export const isoDateTimeSchema = z.string().datetime({ offset: true });

export const idempotencyKeySchema = z.string().uuid();

export const paginationQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(20),
});

// ---------------------------------------------------------------------------
// Auth

export const registerSchema = z.object({
  email: emailSchema,
  fullName: fullNameSchema,
  password: passwordSchema,
});

export const loginSchema = z.object({
  email: emailSchema,
  password: z.string().min(1).max(128),
});

// ---------------------------------------------------------------------------
// Events & categories

export const eventStatusSchema = z.enum([
  'DRAFT',
  'PUBLISHED',
  'QUEUE_OPEN',
  'ON_SALE',
  'SOLD_OUT',
  'CLOSED',
  'CANCELLED',
]);

export const eventCreateSchema = z
  .object({
    slug: z
      .string()
      .trim()
      .min(3)
      .max(160)
      .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, 'Slug must be lowercase kebab-case'),
    title: z.string().trim().min(3).max(200),
    description: z.string().max(10000).default(''),
    venueName: z.string().trim().min(2).max(200),
    venueAddress: z.string().max(2000).default(''),
    bannerUrl: z.string().url().max(2000).optional(),
    eventStartAt: isoDateTimeSchema,
    eventEndAt: isoDateTimeSchema,
    queueOpenAt: isoDateTimeSchema,
    saleStartAt: isoDateTimeSchema,
    saleEndAt: isoDateTimeSchema,
    waitingRoomEnabled: z.boolean().default(true),
    admissionRatePerMinute: z.number().int().min(1).max(10000).default(60),
    maxActiveAdmissions: z.number().int().min(1).max(5000).default(100),
    admissionWindowSeconds: z.number().int().min(60).max(3600).default(900),
    reservationTtlSeconds: z.number().int().min(60).max(1800).default(600),
    maxTicketsPerUser: z.number().int().min(1).max(10).default(4),
  })
  .superRefine((v, ctx) => {
    if (new Date(v.eventEndAt) <= new Date(v.eventStartAt)) {
      ctx.addIssue({ code: 'custom', path: ['eventEndAt'], message: 'eventEndAt must be after eventStartAt' });
    }
    if (new Date(v.saleStartAt) < new Date(v.queueOpenAt)) {
      ctx.addIssue({ code: 'custom', path: ['saleStartAt'], message: 'saleStartAt must be at queueOpenAt or later' });
    }
    if (new Date(v.saleEndAt) <= new Date(v.saleStartAt)) {
      ctx.addIssue({ code: 'custom', path: ['saleEndAt'], message: 'saleEndAt must be after saleStartAt' });
    }
  });

export const eventUpdateSchema = eventCreateSchema.partial();

export const categoryCreateSchema = z.object({
  name: z.string().trim().min(1).max(120),
  description: z.string().max(2000).default(''),
  seatingType: z.enum(CATEGORY_SEATING_TYPE).default('SEATED'),
  priceAmount: z.number().int().min(0).max(1_000_000_000_000),
  currency: z.string().length(3).default('IDR'),
  totalQuantity: z.number().int().min(1).max(1_000_000),
  maxPerUser: z.number().int().min(1).max(10).default(4),
  sortOrder: z.number().int().default(0),
});

export const bulkSeatGenerateSchema = z.object({
  categoryId: uuidSchema,
  section: z.string().trim().min(1).max(40),
  rowLabels: z.array(z.string().trim().min(1).max(16)).min(1).max(200),
  seatsPerRow: z.number().int().min(1).max(1000),
});

// ---------------------------------------------------------------------------
// Waiting room & reservations

export const queueJoinSchema = z.object({
  eventId: uuidSchema,
});

export const reservationCreateSchema = z
  .object({
    eventId: uuidSchema,
    admissionToken: z.string().min(32).max(128).optional(),
    items: z
      .array(
        z
          .object({
            categoryId: uuidSchema,
            seatIds: z.array(uuidSchema).max(10).optional(),
            quantity: z.number().int().min(1).max(10).default(1),
          })
          .superRefine((v, ctx) => {
            if (v.seatIds && v.seatIds.length !== v.quantity) {
              ctx.addIssue({
                code: 'custom',
                path: ['seatIds'],
                message: 'seatIds length must match quantity',
              });
            }
          }),
      )
      .min(1)
      .max(10),
  })
  .superRefine((v, ctx) => {
    const total = v.items.reduce(
      (sum, it) => sum + (it.seatIds ? it.seatIds.length : it.quantity),
      0,
    );
    if (total > 10) {
      ctx.addIssue({ code: 'custom', path: ['items'], message: 'Maximum 10 tickets per reservation' });
    }
  });

// ---------------------------------------------------------------------------
// Orders & payments

export const checkoutSchema = z.object({
  reservationId: uuidSchema,
});

export const paymentSimulateSchema = z.object({
  orderId: uuidSchema,
  mode: z.enum(PAYMENT_SIMULATION_MODE),
});

export const paymentRefundSchema = z.object({
  paymentId: uuidSchema,
  reason: z.string().trim().min(3).max(500).optional(),
});

// ---------------------------------------------------------------------------
// Tickets

export const ticketQrPayloadSchema = z
  .string()
  .regex(/^v1:[0-9a-fA-F-]{36}:[^:]+:[0-9a-fA-F-]{36}:[0-9a-f]{64}$/);

export const checkInSchema = z.object({
  qrPayload: ticketQrPayloadSchema,
});

// ---------------------------------------------------------------------------
// Outbox & notifications

export const outboxEventInsertSchema = z.object({
  aggregateType: z.string().trim().min(1).max(64),
  aggregateId: uuidSchema,
  eventType: z.string().trim().min(1).max(80),
  payload: z.record(z.string(), z.unknown()),
  correlationId: z.string().trim().min(1).max(64),
});

export const notificationInsertSchema = z.object({
  userId: uuidSchema,
  eventType: z.string().trim().min(1).max(64),
  dedupeKey: z.string().trim().min(1).max(160),
  title: z.string().trim().min(1).max(160),
  body: z.string().min(1),
  actionUrl: z.string().max(2000).optional(),
  metadata: z.record(z.string(), z.unknown()).default({}),
});

export type RegisterInput = z.infer<typeof registerSchema>;
export type LoginInput = z.infer<typeof loginSchema>;
export type EventCreateInput = z.infer<typeof eventCreateSchema>;
export type CategoryCreateInput = z.infer<typeof categoryCreateSchema>;
export type BulkSeatGenerateInput = z.infer<typeof bulkSeatGenerateSchema>;
export type ReservationCreateInput = z.infer<typeof reservationCreateSchema>;
export type CheckoutInput = z.infer<typeof checkoutSchema>;
export type PaymentSimulateInput = z.infer<typeof paymentSimulateSchema>;
