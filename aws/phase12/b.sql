-- Phase 12 lane B: point of sale (registers, cash sessions, sales, tenders, refunds)

CREATE TABLE IF NOT EXISTS pos_registers (
  id                     TEXT PRIMARY KEY,
  user_id                TEXT NOT NULL,
  location_id            TEXT,                               -- locations.id; NULL = org default / legacy single stock
  name                   TEXT NOT NULL,
  receipt_header         TEXT,
  receipt_footer         TEXT,
  default_tax_inclusive  BOOLEAN NOT NULL DEFAULT FALSE,
  currency               TEXT NOT NULL DEFAULT 'USD',
  settings               TEXT NOT NULL DEFAULT '{}',         -- JSON: quick keys, tip presets, rounding, oversell, thresholds
  active                 BOOLEAN NOT NULL DEFAULT TRUE,
  created_at             TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at             TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX ASYNC IF NOT EXISTS idx_pos_registers_user ON pos_registers (user_id, created_at);

CREATE TABLE IF NOT EXISTS pos_sessions (
  id                   TEXT PRIMARY KEY,
  user_id              TEXT NOT NULL,
  register_id          TEXT NOT NULL,
  open_key             TEXT NOT NULL,                        -- 'open' while open, the session id once closed (one open session per register)
  opened_by            TEXT,
  opened_at            TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  opening_float_minor  BIGINT NOT NULL DEFAULT 0,
  closed_by            TEXT,
  closed_at            TIMESTAMPTZ,
  counted_cash_minor   BIGINT,
  expected_cash_minor  BIGINT,
  variance_minor       BIGINT,
  status               TEXT NOT NULL DEFAULT 'open',         -- open|closed
  notes                TEXT,
  z_report             TEXT                                  -- JSON snapshot taken at close
);

CREATE UNIQUE INDEX ASYNC IF NOT EXISTS uq_pos_sessions_open ON pos_sessions (user_id, register_id, open_key);

CREATE INDEX ASYNC IF NOT EXISTS idx_pos_sessions_user ON pos_sessions (user_id, opened_at);

CREATE TABLE IF NOT EXISTS pos_sales (
  id               TEXT PRIMARY KEY,
  user_id          TEXT NOT NULL,
  register_id      TEXT NOT NULL,
  session_id       TEXT,
  number           TEXT,                                     -- POS-000001; assigned on completion
  order_id         TEXT,                                     -- orders.id (channel 'pos')
  contact_id       TEXT,
  staff_id         TEXT,
  status           TEXT NOT NULL DEFAULT 'parked',           -- parked|processing|completed|voided|refunded|partially_refunded
  items            TEXT NOT NULL DEFAULT '[]',               -- JSON priced lines
  cart             TEXT,                                     -- JSON cart input (parked sales)
  discounts        TEXT,                                     -- JSON vouchers / loyalty applied
  tax_breakdown    TEXT,
  subtotal_minor   BIGINT NOT NULL DEFAULT 0,
  discount_minor   BIGINT NOT NULL DEFAULT 0,
  tax_minor        BIGINT NOT NULL DEFAULT 0,
  tip_minor        BIGINT NOT NULL DEFAULT 0,
  rounding_minor   BIGINT NOT NULL DEFAULT 0,
  total_minor      BIGINT NOT NULL DEFAULT 0,
  refunded_minor   BIGINT NOT NULL DEFAULT 0,
  currency         TEXT NOT NULL DEFAULT 'USD',
  client_uuid      TEXT NOT NULL,                            -- offline idempotency key (unique per org)
  note             TEXT,
  created_by       TEXT,
  created_at       TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  completed_at     TIMESTAMPTZ,
  voided_at        TIMESTAMPTZ,
  updated_at       TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX ASYNC IF NOT EXISTS uq_pos_sales_client_uuid ON pos_sales (user_id, client_uuid);

CREATE INDEX ASYNC IF NOT EXISTS idx_pos_sales_user_created ON pos_sales (user_id, created_at, id);

CREATE INDEX ASYNC IF NOT EXISTS idx_pos_sales_session ON pos_sales (user_id, session_id);

CREATE INDEX ASYNC IF NOT EXISTS idx_pos_sales_order ON pos_sales (user_id, order_id);

CREATE TABLE IF NOT EXISTS pos_payments (
  id              TEXT PRIMARY KEY,
  user_id         TEXT NOT NULL,
  sale_id         TEXT NOT NULL,
  session_id      TEXT,
  method          TEXT NOT NULL,                             -- cash|card|gift_card|store_credit|voucher|loyalty|external|split
  amount_minor    BIGINT NOT NULL DEFAULT 0,
  tendered_minor  BIGINT,
  change_minor    BIGINT NOT NULL DEFAULT 0,
  refunded_minor  BIGINT NOT NULL DEFAULT 0,
  provider        TEXT,
  provider_ref    TEXT,
  status          TEXT NOT NULL DEFAULT 'succeeded',         -- succeeded|voided|refunded|partially_refunded
  created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX ASYNC IF NOT EXISTS idx_pos_payments_sale ON pos_payments (user_id, sale_id);

CREATE INDEX ASYNC IF NOT EXISTS idx_pos_payments_session ON pos_payments (user_id, session_id);

CREATE TABLE IF NOT EXISTS pos_cash_movements (
  id            TEXT PRIMARY KEY,
  user_id       TEXT NOT NULL,
  session_id    TEXT NOT NULL,
  kind          TEXT NOT NULL,                               -- pay_in|pay_out|drop
  amount_minor  BIGINT NOT NULL,
  reason        TEXT,
  created_by    TEXT,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX ASYNC IF NOT EXISTS idx_pos_cash_movements_session ON pos_cash_movements (user_id, session_id);

CREATE TABLE IF NOT EXISTS pos_refunds (
  id            TEXT PRIMARY KEY,
  user_id       TEXT NOT NULL,
  sale_id       TEXT NOT NULL,
  session_id    TEXT,                                        -- session whose drawer paid the cash part
  items         TEXT NOT NULL DEFAULT '[]',                  -- JSON [{line, qty, amount_minor, restocked}]
  tenders       TEXT NOT NULL DEFAULT '[]',                  -- JSON [{payment_id, method, amount_minor, ref}]
  amount_minor  BIGINT NOT NULL DEFAULT 0,
  tax_minor     BIGINT NOT NULL DEFAULT 0,
  cash_minor    BIGINT NOT NULL DEFAULT 0,
  restock       BOOLEAN NOT NULL DEFAULT FALSE,
  reason        TEXT,
  staff_id      TEXT,
  created_by    TEXT,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX ASYNC IF NOT EXISTS idx_pos_refunds_sale ON pos_refunds (user_id, sale_id);

CREATE INDEX ASYNC IF NOT EXISTS idx_pos_refunds_session ON pos_refunds (user_id, session_id);

ALTER TABLE products ADD COLUMN IF NOT EXISTS barcode TEXT;

ALTER TABLE products ADD COLUMN IF NOT EXISTS pos_quick_key BOOLEAN;

ALTER TABLE products ADD COLUMN IF NOT EXISTS pos_category TEXT;

CREATE INDEX ASYNC IF NOT EXISTS idx_products_barcode ON products (user_id, barcode);

ALTER TABLE orders ADD COLUMN IF NOT EXISTS channel TEXT;

ALTER TABLE staff_profiles ADD COLUMN IF NOT EXISTS pos_pin_hash TEXT;

ALTER TABLE staff_profiles ADD COLUMN IF NOT EXISTS pos_pin_failed INTEGER;

ALTER TABLE staff_profiles ADD COLUMN IF NOT EXISTS pos_pin_locked_until TIMESTAMPTZ;

ALTER TABLE staff_profiles ADD COLUMN IF NOT EXISTS pos_manager BOOLEAN;
