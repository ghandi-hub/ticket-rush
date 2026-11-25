// Events module schemas: reuse shared Zod schemas, add request JSON schemas.
import { z } from 'zod';
import {
  bulkSeatGenerateSchema as sharedBulkSeatGenerateSchema,
  categoryCreateSchema,
  eventCreateSchema,
  eventUpdateSchema,
  EVENT_STATUS,
  uuidSchema,
} from '@ticketrush/shared';

export { categoryCreateSchema, eventCreateSchema, eventUpdateSchema };

// API spec (06_API_SPEC.md §10) uses `rows`; shared schema uses `rowLabels`.
export const bulkSeatGenerateSchema = sharedBulkSeatGenerateSchema.extend({
  rowLabels: z.undefined().optional(),
  rows: z.array(z.string().trim().min(1).max(16)).min(1).max(200),
}).transform((v) => ({ ...v, rowLabels: v.rows }));

export const eventStatusBodySchema = z.object({
  status: z.enum(EVENT_STATUS),
});

export const categoryUpdateSchema = z.object({
  name: z.string().trim().min(1).max(120).optional(),
  description: z.string().max(2000).optional(),
  seatingType: z.enum(['SEATED', 'GENERAL_ADMISSION']).optional(),
  priceAmount: z.number().int().min(0).max(1_000_000_000_000).optional(),
  maxPerUser: z.number().int().min(1).max(10).optional(),
  totalQuantity: z.number().int().min(1).max(1_000_000).optional(),
  sortOrder: z.number().int().optional(),
});

export const seatStatusBodySchema = z.object({
  status: z.enum(['AVAILABLE', 'BLOCKED']),
});

export const listEventsQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
  status: z.enum(['PUBLISHED', 'QUEUE_OPEN', 'ON_SALE', 'SOLD_OUT']).optional(),
  q: z.string().trim().min(1).max(200).optional(),
  sortBy: z.enum(['event_start_at', 'created_at']).default('event_start_at'),
  sortOrder: z.enum(['asc', 'desc']).default('asc'),
});

export const listSeatsQuerySchema = z.object({
  categoryId: uuidSchema.optional(),
  section: z.string().trim().min(1).max(40).optional(),
});

export type ListEventsQuery = z.infer<typeof listEventsQuerySchema>;
export type BulkSeatGenerateInput = z.infer<typeof bulkSeatGenerateSchema>;
export type CategoryUpdateInput = z.infer<typeof categoryUpdateSchema>;

// JSON schemas for Fastify/OpenAPI request validation.
export const createEventBodyJsonSchema = {
  type: 'object',
  required: ['slug', 'title', 'venueName', 'eventStartAt', 'eventEndAt', 'queueOpenAt', 'saleStartAt', 'saleEndAt'],
  properties: {
    slug: { type: 'string', minLength: 3, maxLength: 160 },
    title: { type: 'string', minLength: 3, maxLength: 200 },
    description: { type: 'string' },
    venueName: { type: 'string', minLength: 2, maxLength: 200 },
    venueAddress: { type: 'string' },
    bannerUrl: { type: 'string' },
    eventStartAt: { type: 'string', format: 'date-time' },
    eventEndAt: { type: 'string', format: 'date-time' },
    queueOpenAt: { type: 'string', format: 'date-time' },
    saleStartAt: { type: 'string', format: 'date-time' },
    saleEndAt: { type: 'string', format: 'date-time' },
    waitingRoomEnabled: { type: 'boolean' },
    admissionRatePerMinute: { type: 'integer' },
    maxActiveAdmissions: { type: 'integer' },
    admissionWindowSeconds: { type: 'integer' },
    reservationTtlSeconds: { type: 'integer' },
    maxTicketsPerUser: { type: 'integer' },
  },
} as const;

export const updateEventBodyJsonSchema = {
  type: 'object',
  properties: createEventBodyJsonSchema.properties,
} as const;

export const statusBodyJsonSchema = {
  type: 'object',
  required: ['status'],
  properties: { status: { type: 'string', enum: EVENT_STATUS } },
} as const;

export const categoryBodyJsonSchema = {
  type: 'object',
  required: ['name', 'priceAmount', 'totalQuantity'],
  properties: {
    name: { type: 'string', minLength: 1, maxLength: 120 },
    description: { type: 'string' },
    seatingType: { type: 'string', enum: ['SEATED', 'GENERAL_ADMISSION'] },
    priceAmount: { type: 'integer', minimum: 0 },
    currency: { type: 'string', minLength: 3, maxLength: 3 },
    totalQuantity: { type: 'integer', minimum: 1 },
    maxPerUser: { type: 'integer', minimum: 1 },
    sortOrder: { type: 'integer' },
  },
} as const;

export const seatsBulkBodyJsonSchema = {
  type: 'object',
  required: ['categoryId', 'section', 'rows', 'seatsPerRow'],
  properties: {
    categoryId: { type: 'string', format: 'uuid' },
    section: { type: 'string', minLength: 1, maxLength: 40 },
    rows: { type: 'array', items: { type: 'string' }, minItems: 1 },
    seatsPerRow: { type: 'integer', minimum: 1 },
  },
} as const;

export const seatStatusBodyJsonSchema = {
  type: 'object',
  required: ['status'],
  properties: { status: { type: 'string', enum: ['AVAILABLE', 'BLOCKED'] } },
} as const;
