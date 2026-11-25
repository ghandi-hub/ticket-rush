// Orders & payments JSON schemas (docs/06_API_SPEC.md §7).

export const checkoutBodyJsonSchema = {
  type: 'object',
  required: ['reservationId'],
  additionalProperties: false,
  properties: { reservationId: { type: 'string', format: 'uuid' } },
} as const;

export const orderIdParamsJsonSchema = {
  type: 'object',
  required: ['orderId'],
  properties: { orderId: { type: 'string', format: 'uuid' } },
} as const;

export const paymentIdParamsJsonSchema = {
  type: 'object',
  required: ['paymentId'],
  properties: { paymentId: { type: 'string', format: 'uuid' } },
} as const;

export const simulatePaymentBodyJsonSchema = {
  type: 'object',
  required: ['orderId', 'simulationMode'],
  additionalProperties: false,
  properties: {
    orderId: { type: 'string', format: 'uuid' },
    simulationMode: { type: 'string', enum: ['SUCCEEDED', 'FAILED', 'DELAYED_SUCCESS'] },
  },
} as const;

export const refundSimulateBodyJsonSchema = {
  type: 'object',
  required: ['reason'],
  additionalProperties: false,
  properties: { reason: { type: 'string', minLength: 5, maxLength: 200 } },
} as const;

export const listOrdersQueryJsonSchema = {
  type: 'object',
  properties: {
    page: { type: 'integer', minimum: 1, default: 1 },
    limit: { type: 'integer', minimum: 1, maximum: 50, default: 10 },
    status: {
      type: 'string',
      enum: [
        'PENDING_PAYMENT',
        'PAID',
        'TICKETS_ISSUED',
        'FAILED',
        'CANCELLED',
        'REFUNDED',
      ],
    },
  },
} as const;

export const adminListOrdersQueryJsonSchema = {
  type: 'object',
  properties: {
    page: { type: 'integer', minimum: 1, default: 1 },
    limit: { type: 'integer', minimum: 1, maximum: 50, default: 10 },
    status: {
      type: 'string',
      enum: [
        'PENDING_PAYMENT',
        'PAID',
        'TICKETS_ISSUED',
        'FAILED',
        'CANCELLED',
        'REFUNDED',
      ],
    },
    eventId: { type: 'string', format: 'uuid' },
  },
} as const;

export interface CheckoutInput {
  reservationId: string;
}

export interface SimulatePaymentInput {
  orderId: string;
  simulationMode: 'SUCCEEDED' | 'FAILED' | 'DELAYED_SUCCESS';
}

export interface RefundSimulateInput {
  reason: string;
}

export interface ListOrdersQuery {
  page: number;
  limit: number;
  status?:
    | 'PENDING_PAYMENT'
    | 'PAID'
    | 'TICKETS_ISSUED'
    | 'FAILED'
    | 'CANCELLED'
    | 'REFUNDED';
}

export interface AdminListOrdersQuery extends ListOrdersQuery {
  eventId?: string;
}
