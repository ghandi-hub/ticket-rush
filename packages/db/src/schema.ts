// Drizzle schema for TicketRush. Canonical source: docs/05_DATABASE.md.
// 18 tables, 14 PostgreSQL enums. All PKs UUID, all timestamps TIMESTAMPTZ.

import { sql } from 'drizzle-orm';
import {
  bigint,
  boolean,
  char,
  check,
  index,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
  varchar,
} from 'drizzle-orm/pg-core';

// ---------------------------------------------------------------------------
// Enums (docs/05_DATABASE.md §3)

export const userRole = pgEnum('user_role', ['USER', 'ADMIN']);
export const eventStatus = pgEnum('event_status', [
  'DRAFT',
  'PUBLISHED',
  'QUEUE_OPEN',
  'ON_SALE',
  'SOLD_OUT',
  'CLOSED',
  'CANCELLED',
]);
export const categorySeatingType = pgEnum('category_seating_type', [
  'SEATED',
  'GENERAL_ADMISSION',
]);
export const seatStatus = pgEnum('seat_status', ['AVAILABLE', 'LOCKED', 'SOLD', 'BLOCKED']);
export const queueEntryStatus = pgEnum('queue_entry_status', [
  'WAITING',
  'ADMITTED',
  'EXPIRED',
  'COMPLETED',
  'LEFT',
  'CANCELLED',
]);
export const admissionStatus = pgEnum('admission_status', [
  'ACTIVE',
  'CONSUMED',
  'EXPIRED',
  'REVOKED',
]);
export const reservationStatus = pgEnum('reservation_status', [
  'ACTIVE',
  'CHECKOUT_IN_PROGRESS',
  'CONFIRMED',
  'EXPIRED',
  'CANCELLED',
]);
export const orderStatus = pgEnum('order_status', [
  'PENDING_PAYMENT',
  'PAID',
  'TICKETS_ISSUED',
  'FAILED',
  'CANCELLED',
  'REFUNDED',
]);
export const paymentStatus = pgEnum('payment_status', [
  'INITIATED',
  'PROCESSING',
  'SUCCEEDED',
  'FAILED',
  'EXPIRED',
  'REFUNDED',
]);
export const ticketStatus = pgEnum('ticket_status', ['ISSUED', 'CHECKED_IN', 'VOIDED']);
export const idempotencyStatus = pgEnum('idempotency_status', [
  'IN_PROGRESS',
  'COMPLETED',
  'FAILED',
]);
export const outboxStatus = pgEnum('outbox_status', ['PENDING', 'PUBLISHED', 'FAILED']);
export const notificationChannel = pgEnum('notification_channel', [
  'IN_APP',
  'SOCKET_IO',
  'WEB_PUSH',
  'EMAIL',
]);
export const notificationStatus = pgEnum('notification_status', [
  'PENDING',
  'SENT',
  'DELIVERED',
  'READ',
  'FAILED',
]);

// ---------------------------------------------------------------------------
// 4.1 users

export const users = pgTable(
  'users',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    email: varchar('email', { length: 255 }).notNull(),
    fullName: varchar('full_name', { length: 120 }).notNull(),
    passwordHash: text('password_hash').notNull(),
    role: userRole('role').notNull().default('USER'),
    isActive: boolean('is_active').notNull().default(true),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
    deletedAt: timestamp('deleted_at', { withTimezone: true }),
  },
  (t) => [
    uniqueIndex('idx_users_email_lower').on(sql`LOWER(${t.email})`).where(sql`${t.deletedAt} IS NULL`),
    check('users_full_name_min_len', sql`char_length(trim(${t.fullName})) >= 2`),
  ],
);

// ---------------------------------------------------------------------------
// 4.2 sessions

export const sessions = pgTable(
  'sessions',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    tokenHash: char('token_hash', { length: 64 }).notNull(),
    ipAddress: varchar('ip_address', { length: 45 }),
    userAgent: text('user_agent'),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    revokedAt: timestamp('revoked_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('idx_sessions_token_hash').on(t.tokenHash),
    index('idx_sessions_user_id').on(t.userId),
    index('idx_sessions_expires_at').on(t.expiresAt),
  ],
);

// ---------------------------------------------------------------------------
// 4.3 events

export const events = pgTable(
  'events',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    slug: varchar('slug', { length: 160 }).notNull().unique(),
    title: varchar('title', { length: 200 }).notNull(),
    description: text('description').notNull().default(''),
    venueName: varchar('venue_name', { length: 200 }).notNull(),
    venueAddress: text('venue_address').notNull().default(''),
    bannerUrl: text('banner_url'),
    eventStartAt: timestamp('event_start_at', { withTimezone: true }).notNull(),
    eventEndAt: timestamp('event_end_at', { withTimezone: true }).notNull(),
    queueOpenAt: timestamp('queue_open_at', { withTimezone: true }).notNull(),
    saleStartAt: timestamp('sale_start_at', { withTimezone: true }).notNull(),
    saleEndAt: timestamp('sale_end_at', { withTimezone: true }).notNull(),
    status: eventStatus('status').notNull().default('DRAFT'),
    waitingRoomEnabled: boolean('waiting_room_enabled').notNull().default(true),
    admissionRatePerMinute: integer('admission_rate_per_minute').notNull().default(60),
    maxActiveAdmissions: integer('max_active_admissions').notNull().default(100),
    admissionWindowSeconds: integer('admission_window_seconds').notNull().default(900),
    reservationTtlSeconds: integer('reservation_ttl_seconds').notNull().default(600),
    maxTicketsPerUser: integer('max_tickets_per_user').notNull().default(4),
    lastQueueNumber: bigint('last_queue_number', { mode: 'number' }).notNull().default(0),
    createdBy: uuid('created_by')
      .notNull()
      .references(() => users.id),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
    deletedAt: timestamp('deleted_at', { withTimezone: true }),
  },
  (t) => [
    index('idx_events_status_start').on(t.status, t.eventStartAt).where(sql`${t.deletedAt} IS NULL`),
    check('events_end_after_start', sql`${t.eventEndAt} > ${t.eventStartAt}`),
    check('events_sale_start_after_queue_open', sql`${t.saleStartAt} >= ${t.queueOpenAt}`),
    check('events_sale_end_after_sale_start', sql`${t.saleEndAt} > ${t.saleStartAt}`),
    check('events_admission_rate_range', sql`${t.admissionRatePerMinute} >= 1 AND ${t.admissionRatePerMinute} <= 10000`),
    check('events_max_active_admissions_range', sql`${t.maxActiveAdmissions} >= 1 AND ${t.maxActiveAdmissions} <= 5000`),
    check('events_admission_window_range', sql`${t.admissionWindowSeconds} >= 60 AND ${t.admissionWindowSeconds} <= 3600`),
    check('events_reservation_ttl_range', sql`${t.reservationTtlSeconds} >= 60 AND ${t.reservationTtlSeconds} <= 1800`),
    check('events_max_tickets_per_user_range', sql`${t.maxTicketsPerUser} >= 1 AND ${t.maxTicketsPerUser} <= 10`),
    check('events_last_queue_number_nonneg', sql`${t.lastQueueNumber} >= 0`),
  ],
);

// ---------------------------------------------------------------------------
// 4.4 ticket_categories

export const ticketCategories = pgTable(
  'ticket_categories',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    eventId: uuid('event_id')
      .notNull()
      .references(() => events.id, { onDelete: 'cascade' }),
    name: varchar('name', { length: 120 }).notNull(),
    description: text('description').notNull().default(''),
    seatingType: categorySeatingType('seating_type').notNull().default('SEATED'),
    priceAmount: bigint('price_amount', { mode: 'number' }).notNull(),
    currency: varchar('currency', { length: 3 }).notNull().default('IDR'),
    totalQuantity: integer('total_quantity').notNull(),
    availableQuantity: integer('available_quantity').notNull(),
    maxPerUser: integer('max_per_user').notNull().default(4),
    sortOrder: integer('sort_order').notNull().default(0),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('idx_categories_event_name').on(t.eventId, t.name),
    index('idx_categories_event_id').on(t.eventId, t.sortOrder),
    check('categories_price_nonneg', sql`${t.priceAmount} >= 0`),
    check('categories_total_quantity_positive', sql`${t.totalQuantity} > 0`),
    check('categories_available_range', sql`${t.availableQuantity} >= 0 AND ${t.availableQuantity} <= ${t.totalQuantity}`),
    check('categories_max_per_user_positive', sql`${t.maxPerUser} >= 1`),
  ],
);

// ---------------------------------------------------------------------------
// 4.5 seats

export const seats = pgTable(
  'seats',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    eventId: uuid('event_id')
      .notNull()
      .references(() => events.id, { onDelete: 'cascade' }),
    categoryId: uuid('category_id')
      .notNull()
      .references(() => ticketCategories.id, { onDelete: 'cascade' }),
    section: varchar('section', { length: 40 }).notNull(),
    rowLabel: varchar('row_label', { length: 16 }).notNull(),
    seatNumber: integer('seat_number').notNull(),
    label: varchar('label', { length: 64 }).notNull(),
    status: seatStatus('status').notNull().default('AVAILABLE'),
    lockedByReservationId: uuid('locked_by_reservation_id'),
    lockedUntil: timestamp('locked_until', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('idx_seats_position').on(t.eventId, t.section, t.rowLabel, t.seatNumber),
    index('idx_seats_event_cat_status').on(t.eventId, t.categoryId, t.status),
    index('idx_seats_locked_reservation')
      .on(t.lockedByReservationId)
      .where(sql`${t.lockedByReservationId} IS NOT NULL`),
    check('seats_seat_number_positive', sql`${t.seatNumber} > 0`),
  ],
);

// ---------------------------------------------------------------------------
// 4.6 queue_entries

export const queueEntries = pgTable(
  'queue_entries',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    eventId: uuid('event_id')
      .notNull()
      .references(() => events.id, { onDelete: 'cascade' }),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    queueNumber: bigint('queue_number', { mode: 'number' }).notNull(),
    queueToken: char('queue_token', { length: 64 }).notNull(),
    status: queueEntryStatus('status').notNull().default('WAITING'),
    joinedAt: timestamp('joined_at', { withTimezone: true }).notNull().defaultNow(),
    lastHeartbeatAt: timestamp('last_heartbeat_at', { withTimezone: true }).notNull().defaultNow(),
    admittedAt: timestamp('admitted_at', { withTimezone: true }),
    completedAt: timestamp('completed_at', { withTimezone: true }),
    leftAt: timestamp('left_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('idx_queue_event_number').on(t.eventId, t.queueNumber),
    uniqueIndex('idx_queue_token').on(t.queueToken),
    uniqueIndex('idx_queue_active_user_event')
      .on(t.eventId, t.userId)
      .where(sql`${t.status} IN ('WAITING', 'ADMITTED')`),
    index('idx_queue_fifo').on(t.eventId, t.status, t.queueNumber),
  ],
);

// ---------------------------------------------------------------------------
// 4.7 queue_admissions

export const queueAdmissions = pgTable(
  'queue_admissions',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    queueEntryId: uuid('queue_entry_id')
      .notNull()
      .unique()
      .references(() => queueEntries.id, { onDelete: 'cascade' }),
    eventId: uuid('event_id')
      .notNull()
      .references(() => events.id, { onDelete: 'cascade' }),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    tokenHash: char('token_hash', { length: 64 }).notNull().unique(),
    tokenEncrypted: text('token_encrypted'),
    status: admissionStatus('status').notNull().default('ACTIVE'),
    admittedAt: timestamp('admitted_at', { withTimezone: true }).notNull().defaultNow(),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    consumedAt: timestamp('consumed_at', { withTimezone: true }),
    revokedAt: timestamp('revoked_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index('idx_admissions_event_status_exp').on(t.eventId, t.status, t.expiresAt),
    index('idx_admissions_user_event').on(t.userId, t.eventId, t.status),
  ],
);

// ---------------------------------------------------------------------------
// 4.8 reservations

export const reservations = pgTable(
  'reservations',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    eventId: uuid('event_id')
      .notNull()
      .references(() => events.id),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id),
    admissionId: uuid('admission_id').references(() => queueAdmissions.id),
    status: reservationStatus('status').notNull().default('ACTIVE'),
    totalQuantity: integer('total_quantity').notNull(),
    totalAmount: bigint('total_amount', { mode: 'number' }).notNull(),
    currency: varchar('currency', { length: 3 }).notNull().default('IDR'),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    expiringNotifiedAt: timestamp('expiring_notified_at', { withTimezone: true }),
    confirmedAt: timestamp('confirmed_at', { withTimezone: true }),
    cancelledAt: timestamp('cancelled_at', { withTimezone: true }),
    expiredAt: timestamp('expired_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index('idx_reservations_exp_sweep')
      .on(t.status, t.expiresAt)
      .where(sql`${t.status} IN ('ACTIVE', 'CHECKOUT_IN_PROGRESS')`),
    index('idx_reservations_user_event').on(t.userId, t.eventId, t.status),
    check('reservations_total_quantity_positive', sql`${t.totalQuantity} > 0`),
    check('reservations_total_amount_nonneg', sql`${t.totalAmount} >= 0`),
  ],
);

// ---------------------------------------------------------------------------
// 4.9 reservation_items

export const reservationItems = pgTable(
  'reservation_items',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    reservationId: uuid('reservation_id')
      .notNull()
      .references(() => reservations.id, { onDelete: 'cascade' }),
    categoryId: uuid('category_id')
      .notNull()
      .references(() => ticketCategories.id),
    seatId: uuid('seat_id').references(() => seats.id),
    quantity: integer('quantity').notNull().default(1),
    unitPrice: bigint('unit_price', { mode: 'number' }).notNull(),
    subtotalAmount: bigint('subtotal_amount', { mode: 'number' }).notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('idx_res_items_seat').on(t.reservationId, t.seatId),
    index('idx_res_items_reservation').on(t.reservationId),
    check('res_items_quantity_positive', sql`${t.quantity} > 0`),
    check('res_items_unit_price_nonneg', sql`${t.unitPrice} >= 0`),
    check('res_items_subtotal_matches', sql`${t.subtotalAmount} = ${t.unitPrice} * ${t.quantity}`),
  ],
);

// ---------------------------------------------------------------------------
// 4.10 orders

export const orders = pgTable(
  'orders',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    orderNumber: varchar('order_number', { length: 32 }).notNull().unique(),
    reservationId: uuid('reservation_id')
      .notNull()
      .unique()
      .references(() => reservations.id),
    eventId: uuid('event_id')
      .notNull()
      .references(() => events.id),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id),
    status: orderStatus('status').notNull().default('PENDING_PAYMENT'),
    totalQuantity: integer('total_quantity').notNull(),
    totalAmount: bigint('total_amount', { mode: 'number' }).notNull(),
    currency: varchar('currency', { length: 3 }).notNull().default('IDR'),
    paidAt: timestamp('paid_at', { withTimezone: true }),
    ticketsIssuedAt: timestamp('tickets_issued_at', { withTimezone: true }),
    cancelledAt: timestamp('cancelled_at', { withTimezone: true }),
    refundedAt: timestamp('refunded_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index('idx_orders_user_created').on(t.userId, t.createdAt.desc()),
    index('idx_orders_event_status').on(t.eventId, t.status),
    check('orders_total_quantity_positive', sql`${t.totalQuantity} > 0`),
    check('orders_total_amount_nonneg', sql`${t.totalAmount} >= 0`),
  ],
);

// ---------------------------------------------------------------------------
// 4.11 payments

export const payments = pgTable(
  'payments',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    orderId: uuid('order_id')
      .notNull()
      .references(() => orders.id),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id),
    paymentReference: varchar('payment_reference', { length: 64 }).notNull().unique(),
    amount: bigint('amount', { mode: 'number' }).notNull(),
    currency: varchar('currency', { length: 3 }).notNull().default('IDR'),
    simulationMode: varchar('simulation_mode', { length: 32 }).notNull(),
    status: paymentStatus('status').notNull().default('INITIATED'),
    failureReason: text('failure_reason'),
    processedAt: timestamp('processed_at', { withTimezone: true }),
    refundedAt: timestamp('refunded_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('idx_payments_one_succeeded_per_order')
      .on(t.orderId)
      .where(sql`${t.status} = 'SUCCEEDED'`),
    index('idx_payments_order_id').on(t.orderId),
    check('payments_amount_nonneg', sql`${t.amount} >= 0`),
  ],
);

// ---------------------------------------------------------------------------
// 4.12 tickets

export const tickets = pgTable(
  'tickets',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    ticketCode: varchar('ticket_code', { length: 32 }).notNull().unique(),
    orderId: uuid('order_id')
      .notNull()
      .references(() => orders.id),
    eventId: uuid('event_id')
      .notNull()
      .references(() => events.id),
    categoryId: uuid('category_id')
      .notNull()
      .references(() => ticketCategories.id),
    seatId: uuid('seat_id').references(() => seats.id),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id),
    itemSequence: integer('item_sequence').notNull(),
    attendeeName: varchar('attendee_name', { length: 120 }).notNull(),
    qrPayload: text('qr_payload').notNull(),
    status: ticketStatus('status').notNull().default('ISSUED'),
    issuedAt: timestamp('issued_at', { withTimezone: true }).notNull().defaultNow(),
    checkedInAt: timestamp('checked_in_at', { withTimezone: true }),
    voidedAt: timestamp('voided_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('idx_tickets_order_sequence').on(t.orderId, t.itemSequence),
    uniqueIndex('idx_tickets_active_seat')
      .on(t.seatId)
      .where(sql`${t.seatId} IS NOT NULL AND ${t.status} IN ('ISSUED', 'CHECKED_IN')`),
    index('idx_tickets_user_id').on(t.userId, t.issuedAt.desc()),
  ],
);

// ---------------------------------------------------------------------------
// 4.13 idempotency_keys

export const idempotencyKeys = pgTable(
  'idempotency_keys',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    scope: varchar('scope', { length: 80 }).notNull(),
    idempotencyKey: varchar('idempotency_key', { length: 64 }).notNull(),
    requestHash: char('request_hash', { length: 64 }).notNull(),
    status: idempotencyStatus('status').notNull().default('IN_PROGRESS'),
    responseStatus: integer('response_status'),
    responseBody: jsonb('response_body'),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('idx_idempotency_unique').on(t.userId, t.scope, t.idempotencyKey),
    index('idx_idempotency_expires').on(t.expiresAt),
  ],
);

// ---------------------------------------------------------------------------
// 4.14 outbox_events

export const outboxEvents = pgTable(
  'outbox_events',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    aggregateType: varchar('aggregate_type', { length: 64 }).notNull(),
    aggregateId: uuid('aggregate_id').notNull(),
    eventType: varchar('event_type', { length: 80 }).notNull(),
    payload: jsonb('payload').notNull(),
    correlationId: varchar('correlation_id', { length: 64 }).notNull(),
    status: outboxStatus('status').notNull().default('PENDING'),
    retryCount: integer('retry_count').notNull().default(0),
    nextAttemptAt: timestamp('next_attempt_at', { withTimezone: true }).notNull().defaultNow(),
    publishedAt: timestamp('published_at', { withTimezone: true }),
    lastError: text('last_error'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index('idx_outbox_pending')
      .on(t.status, t.nextAttemptAt, t.createdAt)
      .where(sql`${t.status} = 'PENDING'`),
  ],
);

// ---------------------------------------------------------------------------
// 4.15 notifications

export const notifications = pgTable(
  'notifications',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    eventType: varchar('event_type', { length: 64 }).notNull(),
    dedupeKey: varchar('dedupe_key', { length: 160 }).notNull().unique(),
    title: varchar('title', { length: 160 }).notNull(),
    body: text('body').notNull(),
    actionUrl: text('action_url'),
    metadata: jsonb('metadata').notNull().default({}),
    status: notificationStatus('status').notNull().default('DELIVERED'),
    readAt: timestamp('read_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index('idx_notifications_user_unread').on(t.userId, t.readAt, t.createdAt.desc())],
);

// ---------------------------------------------------------------------------
// 4.16 push_subscriptions

export const pushSubscriptions = pgTable(
  'push_subscriptions',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    endpoint: text('endpoint').notNull().unique(),
    p256dhKey: text('p256dh_key').notNull(),
    authSecret: text('auth_secret').notNull(),
    userAgent: text('user_agent'),
    isActive: boolean('is_active').notNull().default(true),
    lastUsedAt: timestamp('last_used_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index('idx_push_subs_user_active').on(t.userId).where(sql`${t.isActive} = TRUE`),
  ],
);

// ---------------------------------------------------------------------------
// 4.17 notification_preferences

export const notificationPreferences = pgTable('notification_preferences', {
  userId: uuid('user_id')
    .primaryKey()
    .references(() => users.id, { onDelete: 'cascade' }),
  webPushEnabled: boolean('web_push_enabled').notNull().default(true),
  emailEnabled: boolean('email_enabled').notNull().default(true),
  inAppEnabled: boolean('in_app_enabled').notNull().default(true),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

// ---------------------------------------------------------------------------
// 4.18 audit_logs

export const auditLogs = pgTable(
  'audit_logs',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    actorUserId: uuid('actor_user_id').references(() => users.id),
    action: varchar('action', { length: 80 }).notNull(),
    entityType: varchar('entity_type', { length: 64 }).notNull(),
    entityId: uuid('entity_id').notNull(),
    beforeState: jsonb('before_state'),
    afterState: jsonb('after_state'),
    requestId: varchar('request_id', { length: 64 }),
    ipAddress: varchar('ip_address', { length: 45 }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index('idx_audit_entity').on(t.entityType, t.entityId, t.createdAt.desc())],
);
