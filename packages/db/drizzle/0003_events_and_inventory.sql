-- 0003_events_and_inventory.sql: events, ticket_categories, seats.
-- FK seats.locked_by_reservation_id added later in 0005 (depends on reservations).

CREATE TABLE events (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  slug VARCHAR(160) NOT NULL UNIQUE,
  title VARCHAR(200) NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  venue_name VARCHAR(200) NOT NULL,
  venue_address TEXT NOT NULL DEFAULT '',
  banner_url TEXT NULL,
  event_start_at TIMESTAMPTZ NOT NULL,
  event_end_at TIMESTAMPTZ NOT NULL,
  queue_open_at TIMESTAMPTZ NOT NULL,
  sale_start_at TIMESTAMPTZ NOT NULL,
  sale_end_at TIMESTAMPTZ NOT NULL,
  status event_status NOT NULL DEFAULT 'DRAFT',
  waiting_room_enabled BOOLEAN NOT NULL DEFAULT TRUE,
  admission_rate_per_minute INTEGER NOT NULL DEFAULT 60,
  max_active_admissions INTEGER NOT NULL DEFAULT 100,
  admission_window_seconds INTEGER NOT NULL DEFAULT 900,
  reservation_ttl_seconds INTEGER NOT NULL DEFAULT 600,
  max_tickets_per_user INTEGER NOT NULL DEFAULT 4,
  last_queue_number BIGINT NOT NULL DEFAULT 0,
  created_by UUID NOT NULL REFERENCES users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  deleted_at TIMESTAMPTZ NULL,
  CONSTRAINT events_end_after_start CHECK (event_end_at > event_start_at),
  CONSTRAINT events_sale_start_after_queue_open CHECK (sale_start_at >= queue_open_at),
  CONSTRAINT events_sale_end_after_sale_start CHECK (sale_end_at > sale_start_at),
  CONSTRAINT events_admission_rate_range CHECK (admission_rate_per_minute >= 1 AND admission_rate_per_minute <= 10000),
  CONSTRAINT events_max_active_admissions_range CHECK (max_active_admissions >= 1 AND max_active_admissions <= 5000),
  CONSTRAINT events_admission_window_range CHECK (admission_window_seconds >= 60 AND admission_window_seconds <= 3600),
  CONSTRAINT events_reservation_ttl_range CHECK (reservation_ttl_seconds >= 60 AND reservation_ttl_seconds <= 1800),
  CONSTRAINT events_max_tickets_per_user_range CHECK (max_tickets_per_user >= 1 AND max_tickets_per_user <= 10),
  CONSTRAINT events_last_queue_number_nonneg CHECK (last_queue_number >= 0)
);

CREATE INDEX idx_events_status_start ON events (status, event_start_at) WHERE deleted_at IS NULL;

CREATE TABLE ticket_categories (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  event_id UUID NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  name VARCHAR(120) NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  seating_type category_seating_type NOT NULL DEFAULT 'SEATED',
  price_amount BIGINT NOT NULL,
  currency VARCHAR(3) NOT NULL DEFAULT 'IDR',
  total_quantity INTEGER NOT NULL,
  available_quantity INTEGER NOT NULL,
  max_per_user INTEGER NOT NULL DEFAULT 4,
  sort_order INTEGER NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT categories_price_nonneg CHECK (price_amount >= 0),
  CONSTRAINT categories_total_quantity_positive CHECK (total_quantity > 0),
  CONSTRAINT categories_available_range CHECK (available_quantity >= 0 AND available_quantity <= total_quantity),
  CONSTRAINT categories_max_per_user_positive CHECK (max_per_user >= 1),
  CONSTRAINT idx_categories_event_name UNIQUE (event_id, name)
);

CREATE INDEX idx_categories_event_id ON ticket_categories (event_id, sort_order);

CREATE TABLE seats (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  event_id UUID NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  category_id UUID NOT NULL REFERENCES ticket_categories(id) ON DELETE CASCADE,
  section VARCHAR(40) NOT NULL,
  row_label VARCHAR(16) NOT NULL,
  seat_number INTEGER NOT NULL,
  label VARCHAR(64) NOT NULL,
  status seat_status NOT NULL DEFAULT 'AVAILABLE',
  locked_by_reservation_id UUID NULL,
  locked_until TIMESTAMPTZ NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT seats_seat_number_positive CHECK (seat_number > 0),
  CONSTRAINT idx_seats_position UNIQUE (event_id, section, row_label, seat_number)
);

CREATE INDEX idx_seats_event_cat_status ON seats (event_id, category_id, status);
CREATE INDEX idx_seats_locked_reservation ON seats (locked_by_reservation_id) WHERE locked_by_reservation_id IS NOT NULL;
