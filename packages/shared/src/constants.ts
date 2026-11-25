// Canonical enum constants mirroring PostgreSQL enums (docs/05_DATABASE.md §3).
// Values must match the CREATE TYPE statements in 0001_enums.sql exactly.

export const USER_ROLE = ['USER', 'ADMIN'] as const;
export type UserRole = (typeof USER_ROLE)[number];

export const EVENT_STATUS = [
  'DRAFT',
  'PUBLISHED',
  'QUEUE_OPEN',
  'ON_SALE',
  'SOLD_OUT',
  'CLOSED',
  'CANCELLED',
] as const;
export type EventStatus = (typeof EVENT_STATUS)[number];

export const CATEGORY_SEATING_TYPE = ['SEATED', 'GENERAL_ADMISSION'] as const;
export type CategorySeatingType = (typeof CATEGORY_SEATING_TYPE)[number];

export const SEAT_STATUS = ['AVAILABLE', 'LOCKED', 'SOLD', 'BLOCKED'] as const;
export type SeatStatus = (typeof SEAT_STATUS)[number];

export const QUEUE_ENTRY_STATUS = [
  'WAITING',
  'ADMITTED',
  'EXPIRED',
  'COMPLETED',
  'LEFT',
  'CANCELLED',
] as const;
export type QueueEntryStatus = (typeof QUEUE_ENTRY_STATUS)[number];

export const ADMISSION_STATUS = ['ACTIVE', 'CONSUMED', 'EXPIRED', 'REVOKED'] as const;
export type AdmissionStatus = (typeof ADMISSION_STATUS)[number];

export const RESERVATION_STATUS = [
  'ACTIVE',
  'CHECKOUT_IN_PROGRESS',
  'CONFIRMED',
  'EXPIRED',
  'CANCELLED',
] as const;
export type ReservationStatus = (typeof RESERVATION_STATUS)[number];

export const ORDER_STATUS = [
  'PENDING_PAYMENT',
  'PAID',
  'TICKETS_ISSUED',
  'FAILED',
  'CANCELLED',
  'REFUNDED',
] as const;
export type OrderStatus = (typeof ORDER_STATUS)[number];

export const PAYMENT_STATUS = [
  'INITIATED',
  'PROCESSING',
  'SUCCEEDED',
  'FAILED',
  'EXPIRED',
  'REFUNDED',
] as const;
export type PaymentStatus = (typeof PAYMENT_STATUS)[number];

export const TICKET_STATUS = ['ISSUED', 'CHECKED_IN', 'VOIDED'] as const;
export type TicketStatus = (typeof TICKET_STATUS)[number];

export const IDEMPOTENCY_STATUS = ['IN_PROGRESS', 'COMPLETED', 'FAILED'] as const;
export type IdempotencyStatus = (typeof IDEMPOTENCY_STATUS)[number];

export const OUTBOX_STATUS = ['PENDING', 'PUBLISHED', 'FAILED'] as const;
export type OutboxStatus = (typeof OUTBOX_STATUS)[number];

export const NOTIFICATION_CHANNEL = ['IN_APP', 'SOCKET_IO', 'WEB_PUSH', 'EMAIL'] as const;
export type NotificationChannel = (typeof NOTIFICATION_CHANNEL)[number];

export const NOTIFICATION_STATUS = ['PENDING', 'SENT', 'DELIVERED', 'READ', 'FAILED'] as const;
export type NotificationStatus = (typeof NOTIFICATION_STATUS)[number];

export const PAYMENT_SIMULATION_MODE = ['SUCCEEDED', 'FAILED', 'DELAYED_SUCCESS'] as const;
export type PaymentSimulationMode = (typeof PAYMENT_SIMULATION_MODE)[number];

// ---------------------------------------------------------------------------
// State machine allowed transitions (docs/08_STATE_MACHINES.md).
// Any transition not listed here is INVALID and must be rejected with 422
// INVALID_STATE_TRANSITION.

export const EVENT_TRANSITIONS: Record<EventStatus, readonly EventStatus[]> = {
  DRAFT: ['PUBLISHED', 'CANCELLED'],
  PUBLISHED: ['QUEUE_OPEN', 'ON_SALE', 'CANCELLED'],
  QUEUE_OPEN: ['ON_SALE', 'CANCELLED'],
  ON_SALE: ['SOLD_OUT', 'CLOSED', 'CANCELLED'],
  SOLD_OUT: ['ON_SALE', 'CLOSED'],
  CLOSED: [],
  CANCELLED: [],
};

export const QUEUE_ENTRY_TRANSITIONS: Record<QueueEntryStatus, readonly QueueEntryStatus[]> = {
  WAITING: ['ADMITTED', 'LEFT', 'CANCELLED'],
  ADMITTED: ['COMPLETED', 'EXPIRED', 'LEFT', 'CANCELLED'],
  EXPIRED: [],
  COMPLETED: [],
  LEFT: [],
  CANCELLED: [],
};

export const ADMISSION_TRANSITIONS: Record<AdmissionStatus, readonly AdmissionStatus[]> = {
  ACTIVE: ['CONSUMED', 'EXPIRED', 'REVOKED'],
  CONSUMED: [],
  EXPIRED: [],
  REVOKED: [],
};

export const SEAT_TRANSITIONS: Record<SeatStatus, readonly SeatStatus[]> = {
  AVAILABLE: ['BLOCKED', 'LOCKED'],
  BLOCKED: ['AVAILABLE'],
  LOCKED: ['SOLD', 'AVAILABLE'],
  SOLD: ['AVAILABLE'],
};

export const RESERVATION_TRANSITIONS: Record<ReservationStatus, readonly ReservationStatus[]> = {
  ACTIVE: ['CHECKOUT_IN_PROGRESS', 'CANCELLED', 'EXPIRED'],
  CHECKOUT_IN_PROGRESS: ['CONFIRMED', 'CANCELLED', 'EXPIRED'],
  CONFIRMED: [],
  CANCELLED: [],
  EXPIRED: [],
};

export const ORDER_TRANSITIONS: Record<OrderStatus, readonly OrderStatus[]> = {
  PENDING_PAYMENT: ['PAID', 'CANCELLED', 'FAILED'],
  PAID: ['TICKETS_ISSUED', 'REFUNDED'],
  TICKETS_ISSUED: ['REFUNDED'],
  FAILED: [],
  CANCELLED: [],
  REFUNDED: [],
};

export const PAYMENT_TRANSITIONS: Record<PaymentStatus, readonly PaymentStatus[]> = {
  INITIATED: ['PROCESSING'],
  PROCESSING: ['SUCCEEDED', 'FAILED', 'EXPIRED'],
  SUCCEEDED: ['REFUNDED'],
  FAILED: [],
  EXPIRED: [],
  REFUNDED: [],
};

export const TICKET_TRANSITIONS: Record<TicketStatus, readonly TicketStatus[]> = {
  ISSUED: ['CHECKED_IN', 'VOIDED'],
  CHECKED_IN: [],
  VOIDED: [],
};

export function isTransitionAllowed<T extends string>(
  transitions: Record<T, readonly T[]>,
  from: T,
  to: T,
): boolean {
  return transitions[from]?.includes(to) ?? false;
}
