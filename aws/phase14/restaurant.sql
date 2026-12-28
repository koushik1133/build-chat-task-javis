-- Phase 14: hospitality (restaurants, cafes and bars). Aurora DSQL compatible: TEXT ids, JSON as TEXT,
-- money in minor units, no foreign keys, triggers, sequences or partial indexes, one statement per block.

CREATE TABLE IF NOT EXISTS rest_settings (
  user_id     TEXT PRIMARY KEY,
  data        TEXT NOT NULL DEFAULT '{}',
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS rest_areas (
  id          TEXT PRIMARY KEY,
  user_id     TEXT NOT NULL,
  name        TEXT NOT NULL,
  sort        INTEGER NOT NULL DEFAULT 0,
  active      BOOLEAN NOT NULL DEFAULT TRUE,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX ASYNC IF NOT EXISTS idx_rest_areas_user ON rest_areas (user_id, sort);

-- status: free | seated | ordered | bill | cleaning (reserved is derived from upcoming reservations)
CREATE TABLE IF NOT EXISTS rest_tables (
  id          TEXT PRIMARY KEY,
  user_id     TEXT NOT NULL,
  area_id     TEXT,
  name        TEXT NOT NULL,
  seats       INTEGER NOT NULL DEFAULT 2,
  min_party   INTEGER NOT NULL DEFAULT 1,
  online      BOOLEAN NOT NULL DEFAULT TRUE,
  sort        INTEGER NOT NULL DEFAULT 0,
  active      BOOLEAN NOT NULL DEFAULT TRUE,
  status      TEXT NOT NULL DEFAULT 'free',
  tab_id      TEXT,
  status_at   TIMESTAMPTZ,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX ASYNC IF NOT EXISTS idx_rest_tables_user ON rest_tables (user_id, sort);

-- Tables that may be pushed together, as one bookable unit.
CREATE TABLE IF NOT EXISTS rest_combos (
  id          TEXT PRIMARY KEY,
  user_id     TEXT NOT NULL,
  name        TEXT NOT NULL,
  table_ids   TEXT NOT NULL DEFAULT '[]',
  seats       INTEGER NOT NULL DEFAULT 4,
  min_party   INTEGER NOT NULL DEFAULT 1,
  online      BOOLEAN NOT NULL DEFAULT TRUE,
  active      BOOLEAN NOT NULL DEFAULT TRUE,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX ASYNC IF NOT EXISTS idx_rest_combos_user ON rest_combos (user_id);

CREATE TABLE IF NOT EXISTS rest_stations (
  id          TEXT PRIMARY KEY,
  user_id     TEXT NOT NULL,
  name        TEXT NOT NULL,
  sort        INTEGER NOT NULL DEFAULT 0,
  active      BOOLEAN NOT NULL DEFAULT TRUE,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX ASYNC IF NOT EXISTS idx_rest_stations_user ON rest_stations (user_id, sort);

CREATE TABLE IF NOT EXISTS rest_menus (
  id          TEXT PRIMARY KEY,
  user_id     TEXT NOT NULL,
  name        TEXT NOT NULL,
  days        TEXT NOT NULL DEFAULT '[0,1,2,3,4,5,6]',
  start_min   INTEGER NOT NULL DEFAULT 0,
  end_min     INTEGER NOT NULL DEFAULT 1440,
  qr          BOOLEAN NOT NULL DEFAULT TRUE,
  sort        INTEGER NOT NULL DEFAULT 0,
  active      BOOLEAN NOT NULL DEFAULT TRUE,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX ASYNC IF NOT EXISTS idx_rest_menus_user ON rest_menus (user_id, sort);

CREATE TABLE IF NOT EXISTS rest_sections (
  id          TEXT PRIMARY KEY,
  user_id     TEXT NOT NULL,
  menu_id     TEXT NOT NULL,
  name        TEXT NOT NULL,
  sort        INTEGER NOT NULL DEFAULT 0,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX ASYNC IF NOT EXISTS idx_rest_sections_menu ON rest_sections (user_id, menu_id, sort);

-- price_minor NULL = the product's own price.
CREATE TABLE IF NOT EXISTS rest_items (
  id                 TEXT PRIMARY KEY,
  user_id            TEXT NOT NULL,
  section_id         TEXT NOT NULL,
  product_id         TEXT NOT NULL,
  name               TEXT NOT NULL,
  description        TEXT,
  price_minor        BIGINT,
  happy_price_minor  BIGINT,
  station_id         TEXT,
  course             INTEGER NOT NULL DEFAULT 1,
  allergens          TEXT NOT NULL DEFAULT '[]',
  dietary            TEXT NOT NULL DEFAULT '[]',
  group_ids          TEXT NOT NULL DEFAULT '[]',
  sold_out           BOOLEAN NOT NULL DEFAULT FALSE,
  sort               INTEGER NOT NULL DEFAULT 0,
  active             BOOLEAN NOT NULL DEFAULT TRUE,
  created_at         TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at         TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX ASYNC IF NOT EXISTS idx_rest_items_section ON rest_items (user_id, section_id, sort);

-- options JSON: [{id,name,price_minor,product_id,sold_out}]
CREATE TABLE IF NOT EXISTS rest_modifier_groups (
  id          TEXT PRIMARY KEY,
  user_id     TEXT NOT NULL,
  name        TEXT NOT NULL,
  required    BOOLEAN NOT NULL DEFAULT FALSE,
  min_choices INTEGER NOT NULL DEFAULT 0,
  max_choices INTEGER NOT NULL DEFAULT 1,
  options     TEXT NOT NULL DEFAULT '[]',
  sort        INTEGER NOT NULL DEFAULT 0,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX ASYNC IF NOT EXISTS idx_rest_modifier_groups_user ON rest_modifier_groups (user_id, sort);

-- An item's happy_price_minor wins; otherwise percent_off applies to the listed sections.
CREATE TABLE IF NOT EXISTS rest_happy_hours (
  id           TEXT PRIMARY KEY,
  user_id      TEXT NOT NULL,
  name         TEXT NOT NULL,
  days         TEXT NOT NULL DEFAULT '[0,1,2,3,4,5,6]',
  start_min    INTEGER NOT NULL DEFAULT 0,
  end_min      INTEGER NOT NULL DEFAULT 0,
  percent_off  INTEGER NOT NULL DEFAULT 0,
  section_ids  TEXT NOT NULL DEFAULT '[]',
  active       BOOLEAN NOT NULL DEFAULT TRUE,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at   TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX ASYNC IF NOT EXISTS idx_rest_happy_hours_user ON rest_happy_hours (user_id);

-- status: pending_deposit | booked | confirmed | seated | completed | cancelled | no_show | expired
-- deposit_status: none | due | paid | refunding | refunded | forfeited | applied
CREATE TABLE IF NOT EXISTS rest_reservations (
  id                  TEXT PRIMARY KEY,
  user_id             TEXT NOT NULL,
  status              TEXT NOT NULL DEFAULT 'booked',
  source              TEXT NOT NULL DEFAULT 'staff',
  name                TEXT NOT NULL,
  email               TEXT,
  phone               TEXT,
  contact_id          TEXT,
  party               INTEGER NOT NULL,
  starts_at           TIMESTAMPTZ NOT NULL,
  ends_at             TIMESTAMPTZ NOT NULL,
  table_ids           TEXT NOT NULL DEFAULT '[]',
  note                TEXT,
  staff_note          TEXT,
  client_uuid         TEXT NOT NULL,
  pacing_key          TEXT,
  tab_id              TEXT,
  deposit_status      TEXT NOT NULL DEFAULT 'none',
  deposit_minor       BIGINT NOT NULL DEFAULT 0,
  currency            TEXT,
  deposit_invoice_id  TEXT,
  deposit_card_id     TEXT,
  hold_expires_at     TIMESTAMPTZ,
  reminder_sent_at    TIMESTAMPTZ,
  confirmed_at        TIMESTAMPTZ,
  seated_at           TIMESTAMPTZ,
  cancelled_at        TIMESTAMPTZ,
  cancel_reason       TEXT,
  created_by          TEXT,
  created_at          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at          TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX ASYNC IF NOT EXISTS uq_rest_reservations_client ON rest_reservations (user_id, client_uuid);

CREATE INDEX ASYNC IF NOT EXISTS idx_rest_reservations_start ON rest_reservations (user_id, starts_at);

CREATE INDEX ASYNC IF NOT EXISTS idx_rest_reservations_created ON rest_reservations (user_id, created_at, id);

CREATE INDEX ASYNC IF NOT EXISTS idx_rest_reservations_status ON rest_reservations (status, starts_at);

CREATE INDEX ASYNC IF NOT EXISTS idx_rest_reservations_invoice ON rest_reservations (user_id, deposit_invoice_id);

-- One row per table per 15 minutes held. The unique index is what makes double seating impossible.
CREATE TABLE IF NOT EXISTS rest_table_claims (
  id          TEXT PRIMARY KEY,
  user_id     TEXT NOT NULL,
  table_id    TEXT NOT NULL,
  bucket      BIGINT NOT NULL,
  owner_kind  TEXT NOT NULL,
  owner_id    TEXT NOT NULL,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX ASYNC IF NOT EXISTS uq_rest_table_claims ON rest_table_claims (user_id, table_id, bucket);

CREATE INDEX ASYNC IF NOT EXISTS idx_rest_table_claims_owner ON rest_table_claims (user_id, owner_id);

CREATE INDEX ASYNC IF NOT EXISTS idx_rest_table_claims_bucket ON rest_table_claims (bucket);

-- Covers already booked to arrive in a 15 minute slot (kitchen pacing).
CREATE TABLE IF NOT EXISTS rest_pacing (
  id          TEXT PRIMARY KEY,
  user_id     TEXT NOT NULL,
  slot_key    TEXT NOT NULL,
  covers      INTEGER NOT NULL DEFAULT 0,
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX ASYNC IF NOT EXISTS uq_rest_pacing ON rest_pacing (user_id, slot_key);

-- status: waiting | ready | seated | left
CREATE TABLE IF NOT EXISTS rest_waitlist (
  id             TEXT PRIMARY KEY,
  user_id        TEXT NOT NULL,
  name           TEXT NOT NULL,
  phone          TEXT,
  party          INTEGER NOT NULL,
  quoted_min     INTEGER NOT NULL DEFAULT 0,
  note           TEXT,
  status         TEXT NOT NULL DEFAULT 'waiting',
  notified_at    TIMESTAMPTZ,
  seated_at      TIMESTAMPTZ,
  tab_id         TEXT,
  created_by     TEXT,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at     TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX ASYNC IF NOT EXISTS idx_rest_waitlist_user ON rest_waitlist (user_id, status, created_at);

-- kind: dine_in | takeaway | delivery; status: open | closed | merged | void
CREATE TABLE IF NOT EXISTS rest_tabs (
  id                  TEXT PRIMARY KEY,
  user_id             TEXT NOT NULL,
  number              TEXT NOT NULL,
  kind                TEXT NOT NULL DEFAULT 'dine_in',
  status              TEXT NOT NULL DEFAULT 'open',
  version             INTEGER NOT NULL DEFAULT 1,
  table_ids           TEXT NOT NULL DEFAULT '[]',
  covers              INTEGER NOT NULL DEFAULT 1,
  register_id         TEXT,
  currency            TEXT NOT NULL,
  contact_id          TEXT,
  reservation_id      TEXT,
  customer_name       TEXT,
  customer_phone      TEXT,
  customer_address    TEXT,
  promised_at         TIMESTAMPTZ,
  delivery_fee_minor  BIGINT NOT NULL DEFAULT 0,
  fulfil_status       TEXT,
  note                TEXT,
  merged_into         TEXT,
  client_uuid         TEXT NOT NULL,
  opened_by           TEXT,
  opened_at           TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  bill_at             TIMESTAMPTZ,
  closed_at           TIMESTAMPTZ,
  created_at          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at          TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX ASYNC IF NOT EXISTS uq_rest_tabs_client ON rest_tabs (user_id, client_uuid);

CREATE INDEX ASYNC IF NOT EXISTS idx_rest_tabs_status ON rest_tabs (user_id, status, opened_at);

CREATE INDEX ASYNC IF NOT EXISTS idx_rest_tabs_created ON rest_tabs (user_id, created_at, id);

-- status: held | fired | ready | served | void
CREATE TABLE IF NOT EXISTS rest_tab_items (
  id            TEXT PRIMARY KEY,
  user_id       TEXT NOT NULL,
  tab_id        TEXT NOT NULL,
  item_id       TEXT,
  product_id    TEXT,
  name          TEXT NOT NULL,
  qty           INTEGER NOT NULL,
  list_minor    BIGINT NOT NULL DEFAULT 0,
  unit_minor    BIGINT NOT NULL DEFAULT 0,
  modifiers     TEXT NOT NULL DEFAULT '[]',
  seat          INTEGER,
  course        INTEGER NOT NULL DEFAULT 1,
  station_id    TEXT,
  status        TEXT NOT NULL DEFAULT 'held',
  ticket_id     TEXT,
  bill_id       TEXT,
  note          TEXT,
  source        TEXT NOT NULL DEFAULT 'staff',
  client_key    TEXT,
  void_reason   TEXT,
  voided_by     TEXT,
  voided_at     TIMESTAMPTZ,
  fired_at      TIMESTAMPTZ,
  ready_at      TIMESTAMPTZ,
  created_by    TEXT,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at    TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX ASYNC IF NOT EXISTS uq_rest_tab_items_client ON rest_tab_items (user_id, client_key);

CREATE INDEX ASYNC IF NOT EXISTS idx_rest_tab_items_tab ON rest_tab_items (user_id, tab_id);

CREATE INDEX ASYNC IF NOT EXISTS idx_rest_tab_items_ticket ON rest_tab_items (user_id, ticket_id);

CREATE INDEX ASYNC IF NOT EXISTS idx_rest_tab_items_bill ON rest_tab_items (user_id, bill_id);

-- A bill is paid by exactly one POS sale: the bill id is the sale's client_uuid. status: open | paying | paid | void
CREATE TABLE IF NOT EXISTS rest_bills (
  id           TEXT PRIMARY KEY,
  user_id      TEXT NOT NULL,
  tab_id       TEXT NOT NULL,
  label        TEXT NOT NULL,
  seat         INTEGER,
  parts        INTEGER NOT NULL DEFAULT 1,
  status       TEXT NOT NULL DEFAULT 'open',
  sale_id      TEXT,
  total_minor  BIGINT NOT NULL DEFAULT 0,
  tip_minor    BIGINT NOT NULL DEFAULT 0,
  currency     TEXT NOT NULL,
  paying_at    TIMESTAMPTZ,
  paid_at      TIMESTAMPTZ,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at   TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX ASYNC IF NOT EXISTS idx_rest_bills_tab ON rest_bills (user_id, tab_id);

CREATE INDEX ASYNC IF NOT EXISTS idx_rest_bills_paid ON rest_bills (user_id, paid_at);

-- Orders guests place from the table QR code. lines JSON keeps the server price at the time. status: pending | accepting | accepted | rejected
CREATE TABLE IF NOT EXISTS rest_guest_orders (
  id           TEXT PRIMARY KEY,
  user_id      TEXT NOT NULL,
  table_id     TEXT NOT NULL,
  tab_id       TEXT,
  status       TEXT NOT NULL DEFAULT 'pending',
  guest_name   TEXT,
  note         TEXT,
  lines        TEXT NOT NULL DEFAULT '[]',
  total_minor  BIGINT NOT NULL DEFAULT 0,
  currency     TEXT NOT NULL,
  client_uuid  TEXT NOT NULL,
  decided_by   TEXT,
  decided_at   TIMESTAMPTZ,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at   TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX ASYNC IF NOT EXISTS uq_rest_guest_orders_client ON rest_guest_orders (user_id, client_uuid);

CREATE INDEX ASYNC IF NOT EXISTS idx_rest_guest_orders_status ON rest_guest_orders (user_id, status, created_at);

-- status: open | done
CREATE TABLE IF NOT EXISTS rest_tickets (
  id          TEXT PRIMARY KEY,
  user_id     TEXT NOT NULL,
  tab_id      TEXT NOT NULL,
  station_id  TEXT,
  course      INTEGER NOT NULL DEFAULT 1,
  status      TEXT NOT NULL DEFAULT 'open',
  recalls     INTEGER NOT NULL DEFAULT 0,
  fired_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  bumped_at   TIMESTAMPTZ,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX ASYNC IF NOT EXISTS idx_rest_tickets_status ON rest_tickets (user_id, status, fired_at);

CREATE INDEX ASYNC IF NOT EXISTS idx_rest_tickets_tab ON rest_tickets (user_id, tab_id);

-- Kitchen screens. The link token lives hashed in share_tokens (kind kitchen); pin_hash is scrypt.
CREATE TABLE IF NOT EXISTS rest_kitchen_links (
  id           TEXT PRIMARY KEY,
  user_id      TEXT NOT NULL,
  name         TEXT NOT NULL,
  station_ids  TEXT NOT NULL DEFAULT '[]',
  pin_hash     TEXT,
  pin_failed   INTEGER NOT NULL DEFAULT 0,
  locked_until TIMESTAMPTZ,
  revoked_at   TIMESTAMPTZ,
  created_by   TEXT,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at   TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX ASYNC IF NOT EXISTS idx_rest_kitchen_links_user ON rest_kitchen_links (user_id);
