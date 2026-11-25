-- 0005_reservations_orders_tickets.sql: reservations, reservation_items,
-- seats FK to reservations, orders, payments, tickets.

CREATE TABLE reservations (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  event_id UUID NOT NULL REFERENCES events(id),
  user_id UUID NOT NULL REFERENCES users(id),
  admission_id UUID NULL REFERENCES queue_admissions(id),
  status reservation_status NOT NULL DEFAULT 'ACTIVE',
  total_quantity INTEGER NOT NULL,
  total_amount BIGINT NOT NULL,
  currency VARCHAR(3) NOT NULL DEFAULT 'IDR',
  expires_at TIMESTAMPTZ NOT NULL,
  expiring_notified_at TIMESTAMPTZ NULL,
  confirmed_at TIMESTAMPTZ NULL,
  cancelled_at TIMESTAMPTZ NULL,
  expired_at TIMESTAMPTZ NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT reservations_total_quantity_positive CHECK (total_quantity > 0),
  CONSTRAINT reservations_total_amount_nonneg CHECK (total_amount >= 0)
);

CREATE INDEX idx_reservations_exp_sweep ON reservations (status, expires_at) WHERE status IN ('ACTIVE', 'CHECKOUT_IN_PROGRESS');
CREATE INDEX idx_reservations_user_event ON reservations (user_id, event_id, status);

ALTER TABLE seats ADD CONSTRAINT fk_seats_locked_reservation
  FOREIGN KEY (locked_by_reservation_id) REFERENCES reservations(id) ON DELETE SET NULL;

CREATE TABLE reservation_items (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  reservation_id UUID NOT NULL REFERENCES reservations(id) ON DELETE CASCADE,
  category_id UUID NOT NULL REFERENCES ticket_categories(id),
  seat_id UUID NULL REFERENCES seats(id),
  quantity INTEGER NOT NULL DEFAULT 1,
  unit_price BIGINT NOT NULL,
  subtotal_amount BIGINT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT res_items_quantity_positive CHECK (quantity > 0),
  CONSTRAINT res_items_unit_price_nonneg CHECK (unit_price >= 0),
  CONSTRAINT res_items_subtotal_matches CHECK (subtotal_amount = unit_price * quantity),
  CONSTRAINT idx_res_items_seat UNIQUE (reservation_id, seat_id)
);

CREATE INDEX idx_res_items_reservation ON reservation_items (reservation_id);

CREATE TABLE orders (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  order_number VARCHAR(32) NOT NULL UNIQUE,
  reservation_id UUID NOT NULL UNIQUE REFERENCES reservations(id),
  event_id UUID NOT NULL REFERENCES events(id),
  user_id UUID NOT NULL REFERENCES users(id),
  status order_status NOT NULL DEFAULT 'PENDING_PAYMENT',
  total_quantity INTEGER NOT NULL,
  total_amount BIGINT NOT NULL,
  currency VARCHAR(3) NOT NULL DEFAULT 'IDR',
  paid_at TIMESTAMPTZ NULL,
  tickets_issued_at TIMESTAMPTZ NULL,
  cancelled_at TIMESTAMPTZ NULL,
  refunded_at TIMESTAMPTZ NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT orders_total_quantity_positive CHECK (total_quantity > 0),
  CONSTRAINT orders_total_amount_nonneg CHECK (total_amount >= 0)
);

CREATE INDEX idx_orders_user_created ON orders (user_id, created_at DESC);
CREATE INDEX idx_orders_event_status ON orders (event_id, status);

CREATE TABLE payments (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id UUID NOT NULL REFERENCES orders(id),
  user_id UUID NOT NULL REFERENCES users(id),
  payment_reference VARCHAR(64) NOT NULL UNIQUE,
  amount BIGINT NOT NULL,
  currency VARCHAR(3) NOT NULL DEFAULT 'IDR',
  simulation_mode VARCHAR(32) NOT NULL,
  status payment_status NOT NULL DEFAULT 'INITIATED',
  failure_reason TEXT NULL,
  processed_at TIMESTAMPTZ NULL,
  refunded_at TIMESTAMPTZ NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT payments_amount_nonneg CHECK (amount >= 0)
);

CREATE UNIQUE INDEX idx_payments_one_succeeded_per_order ON payments (order_id) WHERE status = 'SUCCEEDED';
CREATE INDEX idx_payments_order_id ON payments (order_id);

CREATE TABLE tickets (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  ticket_code VARCHAR(32) NOT NULL UNIQUE,
  order_id UUID NOT NULL REFERENCES orders(id),
  event_id UUID NOT NULL REFERENCES events(id),
  category_id UUID NOT NULL REFERENCES ticket_categories(id),
  seat_id UUID NULL REFERENCES seats(id),
  user_id UUID NOT NULL REFERENCES users(id),
  item_sequence INTEGER NOT NULL,
  attendee_name VARCHAR(120) NOT NULL,
  qr_payload TEXT NOT NULL,
  status ticket_status NOT NULL DEFAULT 'ISSUED',
  issued_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  checked_in_at TIMESTAMPTZ NULL,
  voided_at TIMESTAMPTZ NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX idx_tickets_order_sequence ON tickets (order_id, item_sequence);
CREATE UNIQUE INDEX idx_tickets_active_seat ON tickets (seat_id) WHERE seat_id IS NOT NULL AND status IN ('ISSUED', 'CHECKED_IN');
CREATE INDEX idx_tickets_user_id ON tickets (user_id, issued_at DESC);
