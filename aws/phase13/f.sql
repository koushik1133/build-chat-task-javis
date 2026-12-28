-- Phase 13 lane F: events and ticketing (events, ticket types, holds, orders with channel 'events', tickets, check-in, transfers)
-- DSQL rules: no FKs, no triggers, JSON as TEXT, CREATE INDEX ASYNC, one statement per block, no DEFAULT on ADD COLUMN.

CREATE TABLE IF NOT EXISTS ticketed_events (
  id               TEXT PRIMARY KEY,
  user_id          TEXT NOT NULL,
  slug             TEXT NOT NULL,                       -- unique per org; public URL /events/<org>/<slug>
  title            TEXT NOT NULL,
  summary          TEXT,
  description_md   TEXT,
  kind             TEXT NOT NULL DEFAULT 'meetup',      -- conference|workshop|concert|meetup|webinar|other
  cover_url        TEXT,
  location_kind    TEXT NOT NULL DEFAULT 'venue',       -- venue|online|hybrid
  venue_name       TEXT,
  venue_address    TEXT,
  map_url          TEXT,
  online_url       TEXT,                                -- join URL, revealed only on valid tickets
  timezone         TEXT NOT NULL DEFAULT 'UTC',
  starts_at        TIMESTAMPTZ NOT NULL,
  ends_at          TIMESTAMPTZ NOT NULL,
  status           TEXT NOT NULL DEFAULT 'draft',       -- draft|published|cancelled|completed
  visibility       TEXT NOT NULL DEFAULT 'public',      -- public|unlisted
  capacity         INTEGER,                             -- NULL = only ticket-type quantities limit sales
  seats_taken      INTEGER NOT NULL DEFAULT 0,          -- held + sold seats (conditional increment guards capacity)
  currency         TEXT NOT NULL DEFAULT 'USD',
  organiser_name   TEXT,
  organiser_email  TEXT,
  organiser_phone  TEXT,
  refund_policy    TEXT,
  agenda           TEXT,                                -- JSON [{id,title,starts_at,ends_at,speaker,description}]
  questions        TEXT,                                -- JSON per-attendee questions [{id,label,type,required,options}]
  survey_id        TEXT,                                -- engagement survey sent after the event
  hold_minutes     INTEGER,
  reminder_sent_at TIMESTAMPTZ,
  survey_sent_at   TIMESTAMPTZ,
  published_at     TIMESTAMPTZ,
  cancelled_at     TIMESTAMPTZ,
  cancel_reason    TEXT,
  completed_at     TIMESTAMPTZ,
  created_by       TEXT,
  created_at       TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at       TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX ASYNC IF NOT EXISTS uq_ticketed_events_slug ON ticketed_events (user_id, slug);

CREATE INDEX ASYNC IF NOT EXISTS idx_ticketed_events_user_start ON ticketed_events (user_id, status, starts_at);

CREATE INDEX ASYNC IF NOT EXISTS idx_ticketed_events_status_start ON ticketed_events (status, starts_at);

CREATE TABLE IF NOT EXISTS ticket_types (
  id               TEXT PRIMARY KEY,
  user_id          TEXT NOT NULL,
  event_id         TEXT NOT NULL,
  name             TEXT NOT NULL,
  description      TEXT,
  pricing          TEXT NOT NULL DEFAULT 'fixed',       -- fixed|pwyw (pay what you want / donation)
  price_minor      BIGINT NOT NULL DEFAULT 0,           -- fixed price, or suggested amount for pwyw
  min_price_minor  BIGINT,                              -- pwyw floor
  currency         TEXT NOT NULL DEFAULT 'USD',
  tax_rate_id      TEXT,
  quantity         INTEGER,                             -- NULL = unlimited (event capacity still applies)
  remaining        INTEGER,                             -- conditional decrement on hold; NULL when unlimited
  sales_start      TIMESTAMPTZ,
  sales_end        TIMESTAMPTZ,
  min_per_order    INTEGER NOT NULL DEFAULT 1,
  max_per_order    INTEGER NOT NULL DEFAULT 10,
  hidden           BOOLEAN NOT NULL DEFAULT FALSE,      -- only offered with the access code
  access_code_hash TEXT,
  tier_group       TEXT,                                -- early-bird ladder: lowest tier_rank on sale wins
  tier_rank        INTEGER NOT NULL DEFAULT 0,
  sort             INTEGER NOT NULL DEFAULT 0,
  active           BOOLEAN NOT NULL DEFAULT TRUE,
  created_at       TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at       TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX ASYNC IF NOT EXISTS idx_ticket_types_event ON ticket_types (user_id, event_id, sort);

CREATE TABLE IF NOT EXISTS ticket_holds (
  id          TEXT PRIMARY KEY,
  user_id     TEXT NOT NULL,
  event_id    TEXT NOT NULL,
  token_hash  TEXT NOT NULL,                            -- sha256 of the cart token held by the buyer
  status      TEXT NOT NULL DEFAULT 'active',           -- active|ordered|converted|released|expired
  lines       TEXT NOT NULL DEFAULT '[]',               -- JSON [{ticket_type_id,name,qty,unit_minor}]
  seats       INTEGER NOT NULL DEFAULT 0,
  expires_at  TIMESTAMPTZ NOT NULL,
  order_id    TEXT,
  buyer_email TEXT,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX ASYNC IF NOT EXISTS uq_ticket_holds_token ON ticket_holds (token_hash);

CREATE INDEX ASYNC IF NOT EXISTS idx_ticket_holds_expiry ON ticket_holds (status, expires_at);

CREATE INDEX ASYNC IF NOT EXISTS idx_ticket_holds_event ON ticket_holds (user_id, event_id, status);

CREATE INDEX ASYNC IF NOT EXISTS idx_ticket_holds_order ON ticket_holds (user_id, order_id);

CREATE TABLE IF NOT EXISTS ticket_order_lines (
  id             TEXT PRIMARY KEY,
  user_id        TEXT NOT NULL,
  order_id       TEXT NOT NULL,                         -- orders.id (channel 'events')
  event_id       TEXT NOT NULL,
  hold_id        TEXT,
  ticket_type_id TEXT NOT NULL,
  name           TEXT NOT NULL,
  qty            INTEGER NOT NULL,
  unit_minor     BIGINT NOT NULL DEFAULT 0,
  currency       TEXT NOT NULL DEFAULT 'USD',
  attendees      TEXT NOT NULL DEFAULT '[]',            -- JSON per seat [{name,email,answers}]
  created_at     TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX ASYNC IF NOT EXISTS idx_ticket_order_lines_order ON ticket_order_lines (user_id, order_id);

CREATE INDEX ASYNC IF NOT EXISTS idx_ticket_order_lines_event ON ticket_order_lines (user_id, event_id);

CREATE TABLE IF NOT EXISTS event_tickets (
  id                 TEXT PRIMARY KEY,
  user_id            TEXT NOT NULL,
  event_id           TEXT NOT NULL,
  ticket_type_id     TEXT NOT NULL,
  order_id           TEXT NOT NULL,
  line_id            TEXT NOT NULL,
  seat_no            INTEGER NOT NULL,
  code               TEXT NOT NULL,                     -- unique human code, also inside the signed QR payload
  holder_name        TEXT NOT NULL,
  holder_email       TEXT NOT NULL,
  answers            TEXT,                              -- JSON {question_id: answer}
  contact_id         TEXT,
  status             TEXT NOT NULL DEFAULT 'valid',     -- valid|checked_in|refunded|transferred|void
  price_minor        BIGINT NOT NULL DEFAULT 0,
  currency           TEXT NOT NULL DEFAULT 'USD',
  refunded_minor     BIGINT NOT NULL DEFAULT 0,
  checked_in_at      TIMESTAMPTZ,
  checked_in_gate    TEXT,
  checked_in_link_id TEXT,
  transfer_count     INTEGER NOT NULL DEFAULT 0,          -- a transfer closes this row (status transferred) and issues the seat again with +1
  created_at         TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at         TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX ASYNC IF NOT EXISTS uq_event_tickets_code ON event_tickets (code);

CREATE UNIQUE INDEX ASYNC IF NOT EXISTS uq_event_tickets_seat ON event_tickets (line_id, seat_no, transfer_count);

CREATE INDEX ASYNC IF NOT EXISTS idx_event_tickets_event ON event_tickets (user_id, event_id, status);

CREATE INDEX ASYNC IF NOT EXISTS idx_event_tickets_order ON event_tickets (user_id, order_id);

CREATE INDEX ASYNC IF NOT EXISTS idx_event_tickets_holder ON event_tickets (user_id, holder_email);

CREATE TABLE IF NOT EXISTS ticket_checkin_links (
  id           TEXT PRIMARY KEY,
  user_id      TEXT NOT NULL,
  event_id     TEXT NOT NULL,
  label        TEXT NOT NULL,
  gate         TEXT,
  created_by   TEXT,
  revoked_at   TIMESTAMPTZ,
  last_used_at TIMESTAMPTZ,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX ASYNC IF NOT EXISTS idx_ticket_checkin_links_event ON ticket_checkin_links (user_id, event_id);

CREATE TABLE IF NOT EXISTS ticket_checkins (
  id             TEXT PRIMARY KEY,
  user_id        TEXT NOT NULL,
  event_id       TEXT NOT NULL,
  ticket_id      TEXT,
  link_id        TEXT,
  gate           TEXT,
  result         TEXT NOT NULL,                         -- ok|duplicate|invalid|refunded|void|wrong_event|undone
  code           TEXT,
  client_scan_id TEXT,                                  -- offline queue idempotency key
  scanned_at     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  created_at     TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX ASYNC IF NOT EXISTS idx_ticket_checkins_event ON ticket_checkins (user_id, event_id, created_at);

CREATE UNIQUE INDEX ASYNC IF NOT EXISTS uq_ticket_checkins_client ON ticket_checkins (link_id, client_scan_id);

CREATE TABLE IF NOT EXISTS ticket_transfers (
  id         TEXT PRIMARY KEY,
  user_id    TEXT NOT NULL,
  ticket_id  TEXT NOT NULL,
  event_id   TEXT NOT NULL,
  from_name  TEXT,
  from_email TEXT,
  to_name    TEXT NOT NULL,
  to_email   TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX ASYNC IF NOT EXISTS idx_ticket_transfers_ticket ON ticket_transfers (user_id, ticket_id);

ALTER TABLE orders ADD COLUMN IF NOT EXISTS channel TEXT;
