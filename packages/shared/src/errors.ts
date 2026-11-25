// Centralized error codes + ApiError (matches 06_API_SPEC.md error envelope).

export const ERROR_CODES = {
  // Generic
  VALIDATION_ERROR: 'VALIDATION_ERROR',
  UNAUTHORIZED: 'UNAUTHORIZED',
  FORBIDDEN: 'FORBIDDEN',
  NOT_FOUND: 'NOT_FOUND',
  CONFLICT: 'CONFLICT',
  INTERNAL_ERROR: 'INTERNAL_ERROR',
  RATE_LIMITED: 'RATE_LIMITED',

  // Auth
  INVALID_CREDENTIALS: 'INVALID_CREDENTIALS',
  ACCOUNT_INACTIVE: 'ACCOUNT_INACTIVE',
  SESSION_EXPIRED: 'SESSION_EXPIRED',
  EMAIL_ALREADY_REGISTERED: 'EMAIL_ALREADY_REGISTERED',

  // Events & inventory
  INVALID_STATE_TRANSITION: 'INVALID_STATE_TRANSITION',
  EVENT_NOT_ON_SALE: 'EVENT_NOT_ON_SALE',
  INSUFFICIENT_INVENTORY: 'INSUFFICIENT_INVENTORY',
  SEAT_UNAVAILABLE: 'SEAT_UNAVAILABLE',
  SEAT_ALREADY_LOCKED: 'SEAT_ALREADY_LOCKED',
  USER_TICKET_LIMIT_EXCEEDED: 'USER_TICKET_LIMIT_EXCEEDED',
  ADMISSION_REQUIRED: 'ADMISSION_REQUIRED',
  LOCK_TIMEOUT: 'LOCK_TIMEOUT',

  // Waiting room / admission
  QUEUE_ALREADY_JOINED: 'QUEUE_ALREADY_JOINED',
  QUEUE_NOT_FOUND: 'QUEUE_NOT_FOUND',
  ADMISSION_INVALID: 'ADMISSION_INVALID',
  ADMISSION_EXPIRED: 'ADMISSION_EXPIRED',
  ADMISSION_LIMIT_REACHED: 'ADMISSION_LIMIT_REACHED',

  // Reservations / orders
  RESERVATION_EXPIRED: 'RESERVATION_EXPIRED',
  RESERVATION_NOT_FOUND: 'RESERVATION_NOT_FOUND',
  MAX_TICKETS_PER_USER: 'MAX_TICKETS_PER_USER',
  ORDER_NOT_FOUND: 'ORDER_NOT_FOUND',
  ORDER_NOT_PAYABLE: 'ORDER_NOT_PAYABLE',
  PAYMENT_NOT_REFUNDABLE: 'PAYMENT_NOT_REFUNDABLE',

  // Tickets
  TICKET_NOT_FOUND: 'TICKET_NOT_FOUND',
  TICKET_ALREADY_CHECKED_IN: 'TICKET_ALREADY_CHECKED_IN',
  TICKET_VOIDED: 'TICKET_VOIDED',
  INVALID_QR_PAYLOAD: 'INVALID_QR_PAYLOAD',
  INVALID_QR: 'INVALID_QR',

  // Idempotency
  IDEMPOTENCY_KEY_REUSED: 'IDEMPOTENCY_KEY_REUSED',
  IDEMPOTENCY_CONFLICT: 'IDEMPOTENCY_CONFLICT',
  IDEMPOTENCY_PAYLOAD_MISMATCH: 'IDEMPOTENCY_PAYLOAD_MISMATCH',
} as const;

export type ErrorCode = (typeof ERROR_CODES)[keyof typeof ERROR_CODES];

export interface ApiErrorBody {
  error: {
    code: ErrorCode | string;
    message: string;
    details?: unknown;
  };
}

export class ApiError extends Error {
  readonly statusCode: number;
  readonly code: string;
  readonly details?: unknown;

  constructor(statusCode: number, code: string, message: string, details?: unknown) {
    super(message);
    this.name = 'ApiError';
    this.statusCode = statusCode;
    this.code = code;
    this.details = details;
  }

  toBody(): ApiErrorBody {
    return {
      error: {
        code: this.code,
        message: this.message,
        ...(this.details !== undefined ? { details: this.details } : {}),
      },
    };
  }

  static validation(message: string, details?: unknown): ApiError {
    return new ApiError(400, ERROR_CODES.VALIDATION_ERROR, message, details);
  }

  static unauthorized(message = 'Authentication required'): ApiError {
    return new ApiError(401, ERROR_CODES.UNAUTHORIZED, message);
  }

  static forbidden(message = 'Insufficient permissions'): ApiError {
    return new ApiError(403, ERROR_CODES.FORBIDDEN, message);
  }

  static notFound(message = 'Resource not found'): ApiError {
    return new ApiError(404, ERROR_CODES.NOT_FOUND, message);
  }

  static conflict(message: string, code = ERROR_CODES.CONFLICT, details?: unknown): ApiError {
    return new ApiError(409, code, message, details);
  }

  static invalidStateTransition(
    entity: string,
    from: string,
    to: string,
  ): ApiError {
    return new ApiError(
      422,
      ERROR_CODES.INVALID_STATE_TRANSITION,
      `Invalid state transition for ${entity}: ${from} -> ${to}`,
      { entity, from, to },
    );
  }
}
