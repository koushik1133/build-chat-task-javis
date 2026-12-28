-- Workspace payment accounts: each workspace's customers pay into its own account.

CREATE TABLE IF NOT EXISTS payment_accounts (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  provider TEXT NOT NULL,
  mode TEXT NOT NULL,
  account_ref TEXT,
  display_name TEXT NOT NULL,
  country TEXT,
  credentials TEXT,
  webhook_secret TEXT,
  status TEXT NOT NULL,
  last_checked_at TIMESTAMPTZ,
  last_check_ok BOOLEAN,
  last_error TEXT,
  last_event_at TIMESTAMPTZ,
  last_event_type TEXT,
  created_by TEXT,
  disconnected_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ DEFAULT NOW(),
  updated_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE INDEX ASYNC IF NOT EXISTS idx_payment_accounts_user ON payment_accounts (user_id, created_at);

CREATE TABLE IF NOT EXISTS payment_account_settings (
  user_id TEXT PRIMARY KEY,
  active_account_id TEXT,
  updated_by TEXT,
  updated_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS payment_links (
  token_hash TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  invoice_id TEXT NOT NULL,
  amount_minor BIGINT,
  created_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE INDEX ASYNC IF NOT EXISTS idx_payment_links_user ON payment_links (user_id, created_at);

CREATE TABLE IF NOT EXISTS payment_objects (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  payment_account_id TEXT NOT NULL,
  object_id TEXT NOT NULL,
  target_kind TEXT NOT NULL,
  target_id TEXT NOT NULL,
  created_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE UNIQUE INDEX ASYNC IF NOT EXISTS uq_payment_objects_object ON payment_objects (payment_account_id, object_id);

CREATE INDEX ASYNC IF NOT EXISTS idx_payment_objects_user ON payment_objects (user_id, created_at);

CREATE TABLE IF NOT EXISTS payment_charges (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  charge_key TEXT NOT NULL,
  payment_account_id TEXT,
  provider TEXT NOT NULL,
  source_kind TEXT NOT NULL,
  source_id TEXT NOT NULL,
  invoice_id TEXT,
  payment_ref TEXT NOT NULL,
  amount_minor BIGINT NOT NULL,
  currency TEXT NOT NULL,
  description TEXT,
  status TEXT NOT NULL,
  provider_ref TEXT,
  error TEXT,
  attempts INTEGER NOT NULL,
  claimed_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ DEFAULT NOW(),
  updated_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE UNIQUE INDEX ASYNC IF NOT EXISTS uq_payment_charges_key ON payment_charges (user_id, charge_key);

CREATE INDEX ASYNC IF NOT EXISTS idx_payment_charges_invoice ON payment_charges (user_id, invoice_id);

CREATE INDEX ASYNC IF NOT EXISTS idx_payment_charges_status ON payment_charges (status, updated_at);

CREATE TABLE IF NOT EXISTS payment_refunds (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  refund_key TEXT NOT NULL,
  payment_account_id TEXT,
  provider TEXT NOT NULL,
  source_kind TEXT NOT NULL,
  source_id TEXT NOT NULL,
  invoice_id TEXT,
  provider_ref TEXT NOT NULL,
  refund_ref TEXT,
  amount_minor BIGINT NOT NULL,
  currency TEXT NOT NULL,
  reason TEXT,
  origin TEXT NOT NULL,
  status TEXT NOT NULL,
  error TEXT,
  attempts INTEGER NOT NULL,
  claimed_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ DEFAULT NOW(),
  updated_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE UNIQUE INDEX ASYNC IF NOT EXISTS uq_payment_refunds_key ON payment_refunds (user_id, refund_key);

CREATE INDEX ASYNC IF NOT EXISTS idx_payment_refunds_ref ON payment_refunds (payment_account_id, refund_ref);

CREATE INDEX ASYNC IF NOT EXISTS idx_payment_refunds_status ON payment_refunds (status, updated_at);

CREATE TABLE IF NOT EXISTS payment_disputes (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  payment_account_id TEXT NOT NULL,
  provider TEXT NOT NULL,
  dispute_ref TEXT NOT NULL,
  object_id TEXT,
  target_kind TEXT NOT NULL,
  target_id TEXT NOT NULL,
  invoice_id TEXT,
  amount_minor BIGINT NOT NULL,
  currency TEXT NOT NULL,
  reason TEXT,
  status TEXT NOT NULL,
  due_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ DEFAULT NOW(),
  updated_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE UNIQUE INDEX ASYNC IF NOT EXISTS uq_payment_disputes_ref ON payment_disputes (payment_account_id, dispute_ref);

CREATE INDEX ASYNC IF NOT EXISTS idx_payment_disputes_user ON payment_disputes (user_id, created_at);

CREATE TABLE IF NOT EXISTS payment_setups (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  payment_account_id TEXT NOT NULL,
  provider TEXT NOT NULL,
  purpose TEXT NOT NULL,
  target_id TEXT NOT NULL,
  contact_id TEXT NOT NULL,
  customer_ref TEXT NOT NULL,
  setup_ref TEXT,
  data TEXT,
  status TEXT NOT NULL,
  error TEXT,
  claimed_at TIMESTAMPTZ,
  completed_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE UNIQUE INDEX ASYNC IF NOT EXISTS uq_payment_setups_ref ON payment_setups (payment_account_id, setup_ref);

CREATE INDEX ASYNC IF NOT EXISTS idx_payment_setups_target ON payment_setups (user_id, purpose, target_id);

CREATE INDEX ASYNC IF NOT EXISTS idx_payment_setups_status ON payment_setups (status, created_at);

CREATE TABLE IF NOT EXISTS payment_holds (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  dedupe_key TEXT NOT NULL,
  invoice_id TEXT,
  payment_id TEXT,
  charge_id TEXT,
  contact_id TEXT,
  amount_minor BIGINT NOT NULL,
  currency TEXT NOT NULL,
  status TEXT NOT NULL,
  reason TEXT NOT NULL,
  resolution_ref TEXT,
  resolved_by TEXT,
  resolved_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ DEFAULT NOW(),
  updated_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE UNIQUE INDEX ASYNC IF NOT EXISTS uq_payment_holds_key ON payment_holds (user_id, dedupe_key);

CREATE INDEX ASYNC IF NOT EXISTS idx_payment_holds_invoice ON payment_holds (user_id, invoice_id);

CREATE INDEX ASYNC IF NOT EXISTS idx_payment_holds_status ON payment_holds (user_id, status, created_at);

ALTER TABLE invoice_payments ADD COLUMN IF NOT EXISTS payment_account_id TEXT;

ALTER TABLE deposits ADD COLUMN IF NOT EXISTS payment_account_id TEXT;

ALTER TABLE saved_payment_methods ADD COLUMN IF NOT EXISTS payment_account_id TEXT;

ALTER TABLE customer_subscriptions ADD COLUMN IF NOT EXISTS payment_account_id TEXT;

ALTER TABLE fund_donations ADD COLUMN IF NOT EXISTS payment_account_id TEXT;

ALTER TABLE fund_recurring_gifts ADD COLUMN IF NOT EXISTS payment_account_id TEXT;

ALTER TABLE payment_events ADD COLUMN IF NOT EXISTS payment_account_id TEXT;
