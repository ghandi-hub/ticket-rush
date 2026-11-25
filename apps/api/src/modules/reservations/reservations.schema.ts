// Reservation JSON schemas (docs/06_API_SPEC.md §6).
import { ApiError } from '@ticketrush/shared';

export const createReservationBodyJsonSchema = {
  type: 'object',
  required: ['eventId', 'items'],
  additionalProperties: false,
  properties: {
    eventId: { type: 'string', format: 'uuid' },
    items: {
      type: 'array',
      minItems: 1,
      items: {
        type: 'object',
        required: ['categoryId'],
        additionalProperties: false,
        properties: {
          categoryId: { type: 'string', format: 'uuid' },
          seatIds: {
            type: 'array',
            minItems: 1,
            uniqueItems: true,
            items: { type: 'string', format: 'uuid' },
          },
          quantity: { type: 'integer', minimum: 1 },
        },
      },
    },
  },
} as const;

export const reservationIdParamsJsonSchema = {
  type: 'object',
  required: ['reservationId'],
  properties: { reservationId: { type: 'string', format: 'uuid' } },
} as const;

// ---------------------------------------------------------------------------
// Parsed input types + cross-field validation (SEATED vs GENERAL_ADMISSION).

export interface ReservationItemInput {
  categoryId: string;
  seatIds?: string[];
  quantity?: number;
}

export interface CreateReservationInput {
  eventId: string;
  items: ReservationItemInput[];
}

/** Enforce SEATED => seatIds only; GENERAL_ADMISSION => quantity only. */
export function validateReservationInput(body: CreateReservationInput): void {
  for (const item of body.items) {
    const hasSeatIds = Array.isArray(item.seatIds) && item.seatIds.length > 0;
    const hasQuantity = typeof item.quantity === 'number';
    if (hasSeatIds && hasQuantity) {
      throw ApiError.validation('Provide either seatIds or quantity, not both');
    }
    if (!hasSeatIds && !hasQuantity) {
      throw ApiError.validation('seatIds (SEATED) or quantity (GENERAL_ADMISSION) is required');
    }
  }
}
