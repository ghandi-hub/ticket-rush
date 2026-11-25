// Tickets JSON schemas (docs/06_API_SPEC.md §8).

export const listTicketsQueryJsonSchema = {
  type: 'object',
  properties: {
    page: { type: 'integer', minimum: 1, default: 1 },
    limit: { type: 'integer', minimum: 1, maximum: 50, default: 10 },
    eventId: { type: 'string', format: 'uuid' },
    status: { type: 'string', enum: ['ISSUED', 'CHECKED_IN', 'VOIDED'] },
  },
} as const;

export const ticketIdParamsJsonSchema = {
  type: 'object',
  required: ['ticketId'],
  properties: { ticketId: { type: 'string', format: 'uuid' } },
} as const;

export const downloadQueryJsonSchema = {
  type: 'object',
  properties: { format: { type: 'string', enum: ['json', 'html'], default: 'json' } },
} as const;

export const checkInBodyJsonSchema = {
  type: 'object',
  additionalProperties: false,
  properties: { qrPayload: { type: 'string', maxLength: 500 } },
} as const;

export interface ListTicketsQuery {
  page: number;
  limit: number;
  eventId?: string;
  status?: 'ISSUED' | 'CHECKED_IN' | 'VOIDED';
}

export interface DownloadQuery {
  format?: 'json' | 'html';
}

export interface CheckInInput {
  qrPayload?: string;
}
