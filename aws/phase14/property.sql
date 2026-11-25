-- Property, rentals and stays (Phase 14). Aurora DSQL compatible: no foreign keys, TEXT ids, JSON as TEXT, money in minor units.

CREATE TABLE IF NOT EXISTS prop_properties (
  id                      TEXT PRIMARY KEY,
  user_id                 TEXT NOT NULL,
  name                    TEXT NOT NULL,
  kind                    TEXT NOT NULL DEFAULT 'residential',
  address                 TEXT,
  description             TEXT,
  amenities               TEXT,
  currency                TEXT NOT NULL DEFAULT 'USD',
  timezone                TEXT NOT NULL DEFAULT 'UTC',
  mgmt_fee_bp             INTEGER NOT NULL DEFAULT 0,
  maintenance_limit_minor BIGINT NOT NULL DEFAULT 0,
  status                  TEXT NOT NULL DEFAULT 'active',
  owners_version          INTEGER NOT NULL DEFAULT 0,
  created_by              TEXT,
  created_at              TIMESTAMPTZ DEFAULT NOW(),
  updated_at              TIMESTAMPTZ DEFAULT NOW()
);
CREATE INDEX ASYNC IF NOT EXISTS idx_prop_properties_user ON prop_properties (user_id, status, created_at);

CREATE TABLE IF NOT EXISTS prop_units (
  id                   TEXT PRIMARY KEY,
  user_id              TEXT NOT NULL,
  property_id          TEXT NOT NULL,
  name                 TEXT NOT NULL,
  slug                 TEXT NOT NULL,
  kind                 TEXT NOT NULL DEFAULT 'apartment',
  bedrooms             INTEGER NOT NULL DEFAULT 0,
  bathrooms            INTEGER NOT NULL DEFAULT 0,
  size_sqm             INTEGER,
  max_guests           INTEGER NOT NULL DEFAULT 2,
  amenities            TEXT,
  description          TEXT,
  currency             TEXT NOT NULL DEFAULT 'USD',
  rent_minor           BIGINT NOT NULL DEFAULT 0,
  deposit_minor        BIGINT NOT NULL DEFAULT 0,
  listed               BOOLEAN NOT NULL DEFAULT FALSE,
  available_from       DATE,
  stays_enabled        BOOLEAN NOT NULL DEFAULT FALSE,
  nightly_minor        BIGINT NOT NULL DEFAULT 0,
  weekend_minor        BIGINT NOT NULL DEFAULT 0,
  cleaning_minor       BIGINT NOT NULL DEFAULT 0,
  stay_tax_bp          INTEGER NOT NULL DEFAULT 0,
  guest_levy_minor     BIGINT NOT NULL DEFAULT 0,
  min_nights           INTEGER NOT NULL DEFAULT 1,
  max_nights           INTEGER NOT NULL DEFAULT 30,
  length_rules         TEXT,
  cancellation_policy  TEXT NOT NULL DEFAULT 'moderate',
  checkin_time         TEXT NOT NULL DEFAULT '15:00',
  checkout_time        TEXT NOT NULL DEFAULT '11:00',
  checkin_instructions TEXT,
  ics_token_hash       TEXT,
  occupancy_version    INTEGER NOT NULL DEFAULT 0,
  status               TEXT NOT NULL DEFAULT 'active',
  created_at           TIMESTAMPTZ DEFAULT NOW(),
  updated_at           TIMESTAMPTZ DEFAULT NOW()
);
CREATE UNIQUE INDEX ASYNC IF NOT EXISTS uq_prop_units_slug ON prop_units (user_id, slug);
CREATE INDEX ASYNC IF NOT EXISTS idx_prop_units_property ON prop_units (user_id, property_id);
CREATE INDEX ASYNC IF NOT EXISTS idx_prop_units_ics ON prop_units (ics_token_hash);

CREATE TABLE IF NOT EXISTS prop_owners (
  id          TEXT PRIMARY KEY,
  user_id     TEXT NOT NULL,
  contact_id  TEXT,
  name        TEXT NOT NULL,
  email       TEXT,
  phone       TEXT,
  notes       TEXT,
  archived_at TIMESTAMPTZ,
  created_at  TIMESTAMPTZ DEFAULT NOW(),
  updated_at  TIMESTAMPTZ DEFAULT NOW()
);
CREATE INDEX ASYNC IF NOT EXISTS idx_prop_owners_user ON prop_owners (user_id, created_at);

CREATE TABLE IF NOT EXISTS prop_ownerships (
  id          TEXT PRIMARY KEY,
  user_id     TEXT NOT NULL,
  property_id TEXT NOT NULL,
  owner_id    TEXT NOT NULL,
  share_bp    INTEGER NOT NULL,
  created_at  TIMESTAMPTZ DEFAULT NOW()
);
CREATE UNIQUE INDEX ASYNC IF NOT EXISTS uq_prop_ownerships ON prop_ownerships (user_id, property_id, owner_id);

CREATE TABLE IF NOT EXISTS prop_applications (
  id              TEXT PRIMARY KEY,
  user_id         TEXT NOT NULL,
  unit_id         TEXT NOT NULL,
  kind            TEXT NOT NULL DEFAULT 'enquiry',
  status          TEXT NOT NULL DEFAULT 'new',
  contact_id      TEXT,
  full_name       TEXT NOT NULL,
  email           TEXT NOT NULL,
  phone           TEXT,
  message         TEXT,
  move_in_date    DATE,
  household_size  INTEGER,
  employment      TEXT,
  income_minor    BIGINT,
  consent_text    TEXT,
  consent_at      TIMESTAMPTZ,
  decided_by      TEXT,
  decided_at      TIMESTAMPTZ,
  decision_reason TEXT,
  lease_id        TEXT,
  created_at      TIMESTAMPTZ DEFAULT NOW(),
  updated_at      TIMESTAMPTZ DEFAULT NOW()
);
CREATE INDEX ASYNC IF NOT EXISTS idx_prop_applications_user ON prop_applications (user_id, status, created_at);
CREATE INDEX ASYNC IF NOT EXISTS idx_prop_applications_unit ON prop_applications (user_id, unit_id);

CREATE TABLE IF NOT EXISTS prop_leases (
  id               TEXT PRIMARY KEY,
  user_id          TEXT NOT NULL,
  number           TEXT NOT NULL,
  property_id      TEXT NOT NULL,
  unit_id          TEXT NOT NULL,
  contact_id       TEXT NOT NULL,
  application_id   TEXT,
  status           TEXT NOT NULL DEFAULT 'draft',
  start_date       DATE NOT NULL,
  end_date         DATE,
  frequency        TEXT NOT NULL DEFAULT 'monthly',
  rent_day         INTEGER NOT NULL DEFAULT 1,
  rent_minor       BIGINT NOT NULL,
  deposit_minor    BIGINT NOT NULL DEFAULT 0,
  currency         TEXT NOT NULL,
  late_fee_kind    TEXT NOT NULL DEFAULT 'none',
  late_fee_minor   BIGINT NOT NULL DEFAULT 0,
  late_fee_bp      INTEGER NOT NULL DEFAULT 0,
  late_grace_days  INTEGER NOT NULL DEFAULT 5,
  notice_days      INTEGER NOT NULL DEFAULT 30,
  notice_by        TEXT,
  notice_given_on  DATE,
  auto_send        BOOLEAN NOT NULL DEFAULT TRUE,
  contract_id      TEXT,
  renewed_from_id  TEXT,
  renewal_reminded_at TIMESTAMPTZ,
  billed_through   DATE,
  notes            TEXT,
  activated_at     TIMESTAMPTZ,
  ended_at         TIMESTAMPTZ,
  created_by       TEXT,
  created_at       TIMESTAMPTZ DEFAULT NOW(),
  updated_at       TIMESTAMPTZ DEFAULT NOW()
);
CREATE INDEX ASYNC IF NOT EXISTS idx_prop_leases_user ON prop_leases (user_id, status, created_at);
CREATE INDEX ASYNC IF NOT EXISTS idx_prop_leases_unit ON prop_leases (user_id, unit_id, status);
CREATE INDEX ASYNC IF NOT EXISTS idx_prop_leases_contact ON prop_leases (user_id, contact_id);
CREATE INDEX ASYNC IF NOT EXISTS idx_prop_leases_status ON prop_leases (status, end_date);

CREATE TABLE IF NOT EXISTS prop_inspections (
  id               TEXT PRIMARY KEY,
  user_id          TEXT NOT NULL,
  unit_id          TEXT NOT NULL,
  lease_id         TEXT,
  kind             TEXT NOT NULL,
  status           TEXT NOT NULL DEFAULT 'draft',
  scheduled_on     DATE,
  items            TEXT,
  notes            TEXT,
  staff_signature  TEXT,
  tenant_signature TEXT,
  completed_at     TIMESTAMPTZ,
  created_by       TEXT,
  created_at       TIMESTAMPTZ DEFAULT NOW(),
  updated_at       TIMESTAMPTZ DEFAULT NOW()
);
CREATE INDEX ASYNC IF NOT EXISTS idx_prop_inspections_unit ON prop_inspections (user_id, unit_id, created_at);
CREATE INDEX ASYNC IF NOT EXISTS idx_prop_inspections_lease ON prop_inspections (user_id, lease_id);

CREATE TABLE IF NOT EXISTS prop_charges (
  id               TEXT PRIMARY KEY,
  user_id          TEXT NOT NULL,
  lease_id         TEXT NOT NULL,
  property_id      TEXT NOT NULL,
  unit_id          TEXT NOT NULL,
  contact_id       TEXT NOT NULL,
  kind             TEXT NOT NULL,
  period_key       TEXT NOT NULL,
  period_start     DATE,
  period_end       DATE,
  due_date         DATE NOT NULL,
  description      TEXT,
  amount_minor     BIGINT NOT NULL,
  currency         TEXT NOT NULL,
  status           TEXT NOT NULL DEFAULT 'scheduled',
  invoice_id       TEXT,
  source_charge_id TEXT,
  late_fee_checked_at TIMESTAMPTZ,
  created_at       TIMESTAMPTZ DEFAULT NOW(),
  updated_at       TIMESTAMPTZ DEFAULT NOW()
);
CREATE UNIQUE INDEX ASYNC IF NOT EXISTS uq_prop_charges_period ON prop_charges (user_id, lease_id, kind, period_key);
CREATE INDEX ASYNC IF NOT EXISTS idx_prop_charges_due ON prop_charges (user_id, status, due_date);
CREATE INDEX ASYNC IF NOT EXISTS idx_prop_charges_invoice ON prop_charges (invoice_id);
CREATE INDEX ASYNC IF NOT EXISTS idx_prop_charges_sweep ON prop_charges (status, due_date);

CREATE TABLE IF NOT EXISTS prop_deposits (
  id             TEXT PRIMARY KEY,
  user_id        TEXT NOT NULL,
  ref_kind       TEXT NOT NULL,
  ref_id         TEXT NOT NULL,
  contact_id     TEXT,
  currency       TEXT NOT NULL,
  required_minor BIGINT NOT NULL,
  received_minor BIGINT NOT NULL DEFAULT 0,
  released_minor BIGINT NOT NULL DEFAULT 0,
  invoice_id     TEXT,
  created_at     TIMESTAMPTZ DEFAULT NOW(),
  updated_at     TIMESTAMPTZ DEFAULT NOW()
);
CREATE UNIQUE INDEX ASYNC IF NOT EXISTS uq_prop_deposits_ref ON prop_deposits (user_id, ref_kind, ref_id);
CREATE INDEX ASYNC IF NOT EXISTS idx_prop_deposits_invoice ON prop_deposits (invoice_id);

CREATE TABLE IF NOT EXISTS prop_deposit_entries (
  id           TEXT PRIMARY KEY,
  user_id      TEXT NOT NULL,
  deposit_id   TEXT NOT NULL,
  kind         TEXT NOT NULL,
  status       TEXT NOT NULL DEFAULT 'pending',
  amount_minor BIGINT NOT NULL,
  currency     TEXT NOT NULL,
  method       TEXT NOT NULL,
  reference    TEXT,
  invoice_id   TEXT,
  note         TEXT,
  created_by   TEXT,
  created_at   TIMESTAMPTZ DEFAULT NOW(),
  updated_at   TIMESTAMPTZ DEFAULT NOW()
);
CREATE INDEX ASYNC IF NOT EXISTS idx_prop_deposit_entries ON prop_deposit_entries (user_id, deposit_id, created_at);
CREATE INDEX ASYNC IF NOT EXISTS idx_prop_deposit_entries_updated ON prop_deposit_entries (user_id, updated_at);

CREATE TABLE IF NOT EXISTS prop_owner_statements (
  id              TEXT PRIMARY KEY,
  user_id         TEXT NOT NULL,
  owner_id        TEXT NOT NULL,
  property_id     TEXT NOT NULL,
  period_key      TEXT NOT NULL,
  currency        TEXT NOT NULL,
  share_bp        INTEGER NOT NULL,
  collected_minor BIGINT NOT NULL DEFAULT 0,
  fee_minor       BIGINT NOT NULL DEFAULT 0,
  costs_minor     BIGINT NOT NULL DEFAULT 0,
  net_minor       BIGINT NOT NULL DEFAULT 0,
  opening_minor   BIGINT NOT NULL DEFAULT 0,
  payable_minor   BIGINT NOT NULL DEFAULT 0,
  lines           TEXT,
  status          TEXT NOT NULL DEFAULT 'final',
  created_by      TEXT,
  created_at      TIMESTAMPTZ DEFAULT NOW(),
  updated_at      TIMESTAMPTZ DEFAULT NOW()
);
CREATE UNIQUE INDEX ASYNC IF NOT EXISTS uq_prop_owner_statements ON prop_owner_statements (user_id, owner_id, property_id, period_key);
CREATE INDEX ASYNC IF NOT EXISTS idx_prop_owner_statements_user ON prop_owner_statements (user_id, updated_at);

CREATE TABLE IF NOT EXISTS prop_payouts (
  id           TEXT PRIMARY KEY,
  user_id      TEXT NOT NULL,
  statement_id TEXT NOT NULL,
  owner_id     TEXT NOT NULL,
  amount_minor BIGINT NOT NULL,
  currency     TEXT NOT NULL,
  method       TEXT NOT NULL,
  reference    TEXT,
  paid_on      DATE NOT NULL,
  created_by   TEXT,
  created_at   TIMESTAMPTZ DEFAULT NOW()
);
CREATE UNIQUE INDEX ASYNC IF NOT EXISTS uq_prop_payouts_statement ON prop_payouts (statement_id);
CREATE INDEX ASYNC IF NOT EXISTS idx_prop_payouts_user ON prop_payouts (user_id, created_at);

CREATE TABLE IF NOT EXISTS prop_maintenance (
  id              TEXT PRIMARY KEY,
  user_id         TEXT NOT NULL,
  property_id     TEXT NOT NULL,
  unit_id         TEXT,
  lease_id        TEXT,
  contact_id      TEXT,
  title           TEXT NOT NULL,
  description     TEXT,
  category        TEXT NOT NULL DEFAULT 'general',
  priority        TEXT NOT NULL DEFAULT 'normal',
  status          TEXT NOT NULL DEFAULT 'new',
  source          TEXT NOT NULL DEFAULT 'staff',
  ticket_id       TEXT,
  job_id          TEXT,
  supplier_id     TEXT,
  staff_id        TEXT,
  estimate_minor  BIGINT NOT NULL DEFAULT 0,
  approved_minor  BIGINT NOT NULL DEFAULT 0,
  approval_status TEXT NOT NULL DEFAULT 'not_required',
  approval_by     TEXT,
  approval_at     TIMESTAMPTZ,
  cost_minor      BIGINT NOT NULL DEFAULT 0,
  currency        TEXT NOT NULL,
  bill_to         TEXT NOT NULL DEFAULT 'owner',
  expense_id      TEXT,
  charge_id       TEXT,
  completed_at    TIMESTAMPTZ,
  created_by      TEXT,
  created_at      TIMESTAMPTZ DEFAULT NOW(),
  updated_at      TIMESTAMPTZ DEFAULT NOW()
);
CREATE INDEX ASYNC IF NOT EXISTS idx_prop_maintenance_user ON prop_maintenance (user_id, status, created_at);
CREATE INDEX ASYNC IF NOT EXISTS idx_prop_maintenance_property ON prop_maintenance (user_id, property_id, completed_at);
CREATE INDEX ASYNC IF NOT EXISTS idx_prop_maintenance_contact ON prop_maintenance (user_id, contact_id);

CREATE TABLE IF NOT EXISTS prop_rate_rules (
  id            TEXT PRIMARY KEY,
  user_id       TEXT NOT NULL,
  unit_id       TEXT NOT NULL,
  name          TEXT NOT NULL,
  starts_on     DATE NOT NULL,
  ends_on       DATE NOT NULL,
  nightly_minor BIGINT NOT NULL,
  weekend_minor BIGINT,
  min_nights    INTEGER,
  created_at    TIMESTAMPTZ DEFAULT NOW()
);
CREATE INDEX ASYNC IF NOT EXISTS idx_prop_rate_rules_unit ON prop_rate_rules (user_id, unit_id, starts_on);

CREATE TABLE IF NOT EXISTS prop_stays (
  id                   TEXT PRIMARY KEY,
  user_id              TEXT NOT NULL,
  code                 TEXT NOT NULL,
  property_id          TEXT NOT NULL,
  unit_id              TEXT NOT NULL,
  contact_id           TEXT,
  status               TEXT NOT NULL,
  source               TEXT NOT NULL DEFAULT 'direct',
  guest_name           TEXT NOT NULL,
  guest_email          TEXT NOT NULL,
  guest_phone          TEXT,
  guests               INTEGER NOT NULL DEFAULT 1,
  check_in             DATE NOT NULL,
  check_out            DATE NOT NULL,
  nights               INTEGER NOT NULL,
  quote                TEXT,
  currency             TEXT NOT NULL,
  total_minor          BIGINT NOT NULL,
  invoice_id           TEXT,
  policy               TEXT NOT NULL,
  notes                TEXT,
  hold_expires_at      TIMESTAMPTZ,
  confirmed_at         TIMESTAMPTZ,
  checked_in_at        TIMESTAMPTZ,
  checked_out_at       TIMESTAMPTZ,
  cancelled_at         TIMESTAMPTZ,
  refund_minor         BIGINT NOT NULL DEFAULT 0,
  refund_status        TEXT,
  instructions_sent_at TIMESTAMPTZ,
  created_at           TIMESTAMPTZ DEFAULT NOW(),
  updated_at           TIMESTAMPTZ DEFAULT NOW()
);
CREATE UNIQUE INDEX ASYNC IF NOT EXISTS uq_prop_stays_code ON prop_stays (user_id, code);
CREATE INDEX ASYNC IF NOT EXISTS idx_prop_stays_user ON prop_stays (user_id, status, check_in);
CREATE INDEX ASYNC IF NOT EXISTS idx_prop_stays_unit ON prop_stays (user_id, unit_id, check_in);
CREATE INDEX ASYNC IF NOT EXISTS idx_prop_stays_invoice ON prop_stays (invoice_id);
CREATE INDEX ASYNC IF NOT EXISTS idx_prop_stays_hold ON prop_stays (status, hold_expires_at);

CREATE TABLE IF NOT EXISTS prop_stay_nights (
  id         TEXT PRIMARY KEY,
  user_id    TEXT NOT NULL,
  unit_id    TEXT NOT NULL,
  night      DATE NOT NULL,
  stay_id    TEXT NOT NULL,
  created_at TIMESTAMPTZ DEFAULT NOW()
);
CREATE UNIQUE INDEX ASYNC IF NOT EXISTS uq_prop_stay_nights ON prop_stay_nights (unit_id, night);
CREATE INDEX ASYNC IF NOT EXISTS idx_prop_stay_nights_stay ON prop_stay_nights (user_id, stay_id);

CREATE TABLE IF NOT EXISTS prop_stay_guests (
  id              TEXT PRIMARY KEY,
  user_id         TEXT NOT NULL,
  stay_id         TEXT NOT NULL,
  full_name       TEXT NOT NULL,
  nationality     TEXT,
  date_of_birth   DATE,
  document_type   TEXT,
  document_last4  TEXT,
  is_lead         BOOLEAN NOT NULL DEFAULT FALSE,
  created_at      TIMESTAMPTZ DEFAULT NOW()
);
CREATE INDEX ASYNC IF NOT EXISTS idx_prop_stay_guests ON prop_stay_guests (user_id, stay_id);

CREATE TABLE IF NOT EXISTS prop_ics_feeds (
  id             TEXT PRIMARY KEY,
  user_id        TEXT NOT NULL,
  unit_id        TEXT NOT NULL,
  name           TEXT NOT NULL,
  url_enc        TEXT NOT NULL,
  url_host       TEXT NOT NULL,
  active         BOOLEAN NOT NULL DEFAULT TRUE,
  last_synced_at TIMESTAMPTZ,
  last_error     TEXT,
  created_at     TIMESTAMPTZ DEFAULT NOW()
);
CREATE INDEX ASYNC IF NOT EXISTS idx_prop_ics_feeds_unit ON prop_ics_feeds (user_id, unit_id);
CREATE INDEX ASYNC IF NOT EXISTS idx_prop_ics_feeds_due ON prop_ics_feeds (active, last_synced_at);

CREATE TABLE IF NOT EXISTS prop_blocks (
  id         TEXT PRIMARY KEY,
  user_id    TEXT NOT NULL,
  unit_id    TEXT NOT NULL,
  feed_id    TEXT,
  reason     TEXT NOT NULL,
  summary    TEXT,
  starts_on  DATE NOT NULL,
  ends_on    DATE NOT NULL,
  created_by TEXT,
  created_at TIMESTAMPTZ DEFAULT NOW()
);
CREATE INDEX ASYNC IF NOT EXISTS idx_prop_blocks_unit ON prop_blocks (user_id, unit_id, starts_on);
CREATE INDEX ASYNC IF NOT EXISTS idx_prop_blocks_feed ON prop_blocks (user_id, feed_id);

CREATE TABLE IF NOT EXISTS prop_housekeeping (
  id           TEXT PRIMARY KEY,
  user_id      TEXT NOT NULL,
  unit_id      TEXT NOT NULL,
  stay_id      TEXT,
  dedupe_key   TEXT NOT NULL,
  due_on       DATE NOT NULL,
  status       TEXT NOT NULL DEFAULT 'todo',
  staff_id     TEXT,
  notes        TEXT,
  completed_at TIMESTAMPTZ,
  created_at   TIMESTAMPTZ DEFAULT NOW(),
  updated_at   TIMESTAMPTZ DEFAULT NOW()
);
CREATE UNIQUE INDEX ASYNC IF NOT EXISTS uq_prop_housekeeping ON prop_housekeeping (user_id, dedupe_key);
CREATE INDEX ASYNC IF NOT EXISTS idx_prop_housekeeping_due ON prop_housekeeping (user_id, status, due_on);

CREATE TABLE IF NOT EXISTS hire_items (
  id               TEXT PRIMARY KEY,
  user_id          TEXT NOT NULL,
  kind             TEXT NOT NULL DEFAULT 'equipment',
  name             TEXT NOT NULL,
  registration     TEXT,
  description      TEXT,
  product_id       TEXT,
  qty              INTEGER NOT NULL DEFAULT 1,
  currency         TEXT NOT NULL,
  hourly_minor     BIGINT NOT NULL DEFAULT 0,
  daily_minor      BIGINT NOT NULL DEFAULT 0,
  deposit_minor    BIGINT NOT NULL DEFAULT 0,
  tax_bp           INTEGER NOT NULL DEFAULT 0,
  usage_unit       TEXT,
  included_per_day INTEGER NOT NULL DEFAULT 0,
  overage_minor    BIGINT NOT NULL DEFAULT 0,
  late_hourly_minor BIGINT NOT NULL DEFAULT 0,
  buffer_minutes   INTEGER NOT NULL DEFAULT 0,
  current_reading  BIGINT NOT NULL DEFAULT 0,
  version          INTEGER NOT NULL DEFAULT 0,
  status           TEXT NOT NULL DEFAULT 'active',
  created_at       TIMESTAMPTZ DEFAULT NOW(),
  updated_at       TIMESTAMPTZ DEFAULT NOW()
);
CREATE INDEX ASYNC IF NOT EXISTS idx_hire_items_user ON hire_items (user_id, status, created_at);
CREATE UNIQUE INDEX ASYNC IF NOT EXISTS uq_hire_items_product ON hire_items (user_id, product_id);

CREATE TABLE IF NOT EXISTS hire_bookings (
  id               TEXT PRIMARY KEY,
  user_id          TEXT NOT NULL,
  number           TEXT NOT NULL,
  item_id          TEXT NOT NULL,
  qty              INTEGER NOT NULL DEFAULT 1,
  contact_id       TEXT,
  customer_name    TEXT NOT NULL,
  customer_email   TEXT,
  customer_phone   TEXT,
  status           TEXT NOT NULL DEFAULT 'reserved',
  starts_at        TIMESTAMPTZ NOT NULL,
  ends_at          TIMESTAMPTZ NOT NULL,
  quote            TEXT,
  currency         TEXT NOT NULL,
  total_minor      BIGINT NOT NULL DEFAULT 0,
  invoice_id       TEXT,
  final_invoice_id TEXT,
  deposit_id       TEXT,
  checkout_id      TEXT,
  out_at           TIMESTAMPTZ,
  out_reading      BIGINT,
  out_condition    TEXT,
  in_at            TIMESTAMPTZ,
  in_reading       BIGINT,
  in_condition     TEXT,
  extra_minor      BIGINT NOT NULL DEFAULT 0,
  damage_minor     BIGINT NOT NULL DEFAULT 0,
  notes            TEXT,
  created_by       TEXT,
  created_at       TIMESTAMPTZ DEFAULT NOW(),
  updated_at       TIMESTAMPTZ DEFAULT NOW()
);
CREATE INDEX ASYNC IF NOT EXISTS idx_hire_bookings_user ON hire_bookings (user_id, status, starts_at);
CREATE INDEX ASYNC IF NOT EXISTS idx_hire_bookings_item ON hire_bookings (user_id, item_id, starts_at);
CREATE INDEX ASYNC IF NOT EXISTS idx_hire_bookings_contact ON hire_bookings (user_id, contact_id);
