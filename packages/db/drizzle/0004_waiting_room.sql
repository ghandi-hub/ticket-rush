-- 0004_waiting_room.sql: queue_entries, queue_admissions.

CREATE TABLE queue_entries (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  event_id UUID NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  queue_number BIGINT NOT NULL,
  queue_token CHAR(64) NOT NULL,
  status queue_entry_status NOT NULL DEFAULT 'WAITING',
  joined_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  last_heartbeat_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  admitted_at TIMESTAMPTZ NULL,
  completed_at TIMESTAMPTZ NULL,
  left_at TIMESTAMPTZ NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX idx_queue_event_number ON queue_entries (event_id, queue_number);
CREATE UNIQUE INDEX idx_queue_token ON queue_entries (queue_token);
CREATE UNIQUE INDEX idx_queue_active_user_event ON queue_entries (event_id, user_id) WHERE status IN ('WAITING', 'ADMITTED');
CREATE INDEX idx_queue_fifo ON queue_entries (event_id, status, queue_number ASC);

CREATE TABLE queue_admissions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  queue_entry_id UUID NOT NULL UNIQUE REFERENCES queue_entries(id) ON DELETE CASCADE,
  event_id UUID NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token_hash CHAR(64) NOT NULL UNIQUE,
  token_encrypted TEXT NULL,
  status admission_status NOT NULL DEFAULT 'ACTIVE',
  admitted_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  expires_at TIMESTAMPTZ NOT NULL,
  consumed_at TIMESTAMPTZ NULL,
  revoked_at TIMESTAMPTZ NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX idx_admissions_event_status_exp ON queue_admissions (event_id, status, expires_at);
CREATE INDEX idx_admissions_user_event ON queue_admissions (user_id, event_id, status);
