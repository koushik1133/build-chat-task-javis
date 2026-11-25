-- Reputation and flexible payments (deposits, payment plans, cards on file).

CREATE TABLE IF NOT EXISTS reputation_settings (
  user_id TEXT PRIMARY KEY,
  low_rating_threshold INTEGER NOT NULL,
  alerts_enabled BOOLEAN NOT NULL,
  public_review_url TEXT,
  wall_enabled BOOLEAN NOT NULL,
  reply_tone TEXT,
  reply_signature TEXT,
  updated_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS review_sources (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  kind TEXT NOT NULL,
  name TEXT NOT NULL,
  status TEXT NOT NULL,
  account_ref TEXT,
  location_ref TEXT,
  auth TEXT,
  public_url TEXT,
  sync_cursor TEXT,
  next_sync_at TIMESTAMPTZ,
  last_sync_at TIMESTAMPTZ,
  last_error TEXT,
  created_at TIMESTAMPTZ DEFAULT NOW(),
  updated_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE INDEX ASYNC IF NOT EXISTS idx_review_sources_user ON review_sources (user_id, created_at);

CREATE INDEX ASYNC IF NOT EXISTS idx_review_sources_due ON review_sources (status, next_sync_at);

CREATE TABLE IF NOT EXISTS reputation_reviews (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  source_id TEXT NOT NULL,
  source_kind TEXT NOT NULL,
  external_key TEXT NOT NULL,
  external_id TEXT,
  author_name TEXT NOT NULL,
  rating INTEGER NOT NULL,
  body TEXT,
  reviewed_at TIMESTAMPTZ NOT NULL,
  contact_id TEXT,
  state TEXT NOT NULL,
  reply_status TEXT NOT NULL,
  reply_draft TEXT,
  reply_text TEXT,
  reply_by_ai BOOLEAN,
  reply_approved_by TEXT,
  reply_posted_at TIMESTAMPTZ,
  reply_claimed_at TIMESTAMPTZ,
  reply_error TEXT,
  alert_state TEXT,
  ticket_id TEXT,
  show_on_wall BOOLEAN NOT NULL,
  created_at TIMESTAMPTZ DEFAULT NOW(),
  updated_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE UNIQUE INDEX ASYNC IF NOT EXISTS uq_reputation_reviews_key ON reputation_reviews (user_id, external_key);

CREATE INDEX ASYNC IF NOT EXISTS idx_reputation_reviews_user ON reputation_reviews (user_id, reviewed_at);

CREATE INDEX ASYNC IF NOT EXISTS idx_reputation_reviews_source ON reputation_reviews (source_id, reviewed_at);

CREATE TABLE IF NOT EXISTS review_campaigns (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  name TEXT NOT NULL,
  trigger_event TEXT NOT NULL,
  channel TEXT NOT NULL,
  delay_hours INTEGER NOT NULL,
  frequency_cap_days INTEGER NOT NULL,
  public_url TEXT,
  active BOOLEAN NOT NULL,
  activated_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ DEFAULT NOW(),
  updated_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE INDEX ASYNC IF NOT EXISTS idx_review_campaigns_user ON review_campaigns (user_id, created_at);

CREATE TABLE IF NOT EXISTS review_requests (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  campaign_id TEXT NOT NULL,
  contact_id TEXT,
  entity_kind TEXT NOT NULL,
  entity_id TEXT NOT NULL,
  channel TEXT NOT NULL,
  status TEXT NOT NULL,
  skip_reason TEXT,
  send_after TIMESTAMPTZ NOT NULL,
  sent_at TIMESTAMPTZ,
  opened_at TIMESTAMPTZ,
  clicked_at TIMESTAMPTZ,
  feedback_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE UNIQUE INDEX ASYNC IF NOT EXISTS uq_review_requests_entity ON review_requests (user_id, campaign_id, entity_kind, entity_id);

CREATE INDEX ASYNC IF NOT EXISTS idx_review_requests_due ON review_requests (status, send_after);

CREATE INDEX ASYNC IF NOT EXISTS idx_review_requests_user ON review_requests (user_id, created_at);

CREATE TABLE IF NOT EXISTS review_request_caps (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  contact_id TEXT NOT NULL,
  last_sent_at TIMESTAMPTZ
);

CREATE UNIQUE INDEX ASYNC IF NOT EXISTS uq_review_request_caps ON review_request_caps (user_id, contact_id);

CREATE TABLE IF NOT EXISTS review_feedback (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  request_id TEXT NOT NULL,
  contact_id TEXT,
  message TEXT NOT NULL,
  ticket_id TEXT,
  created_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE UNIQUE INDEX ASYNC IF NOT EXISTS uq_review_feedback_request ON review_feedback (request_id);

CREATE INDEX ASYNC IF NOT EXISTS idx_review_feedback_user ON review_feedback (user_id, created_at);

CREATE TABLE IF NOT EXISTS payment_rules (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  target_kind TEXT NOT NULL,
  target_id TEXT NOT NULL,
  deposit_mode TEXT NOT NULL,
  percent_bp INTEGER,
  amount_minor BIGINT,
  refundable BOOLEAN NOT NULL,
  cutoff_hours INTEGER NOT NULL,
  hold_minutes INTEGER NOT NULL,
  card_on_file BOOLEAN NOT NULL,
  max_charge_minor BIGINT,
  created_at TIMESTAMPTZ DEFAULT NOW(),
  updated_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE UNIQUE INDEX ASYNC IF NOT EXISTS uq_payment_rules_target ON payment_rules (user_id, target_kind, target_id);

CREATE TABLE IF NOT EXISTS deposits (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  contact_id TEXT,
  dedupe_key TEXT NOT NULL,
  source_kind TEXT NOT NULL,
  source_id TEXT,
  invoice_id TEXT,
  label TEXT NOT NULL,
  amount_minor BIGINT NOT NULL,
  currency TEXT NOT NULL,
  status TEXT NOT NULL,
  applied_minor BIGINT NOT NULL,
  refunded_minor BIGINT NOT NULL,
  forfeited_minor BIGINT NOT NULL,
  refundable BOOLEAN NOT NULL,
  cutoff_hours INTEGER NOT NULL,
  expires_at TIMESTAMPTZ,
  provider TEXT,
  provider_ref TEXT,
  paid_at TIMESTAMPTZ,
  op_minor BIGINT,
  op_ref TEXT,
  op_invoice_id TEXT,
  op_at TIMESTAMPTZ,
  created_by TEXT,
  created_at TIMESTAMPTZ DEFAULT NOW(),
  updated_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE UNIQUE INDEX ASYNC IF NOT EXISTS uq_deposits_dedupe ON deposits (user_id, dedupe_key);

CREATE INDEX ASYNC IF NOT EXISTS idx_deposits_user ON deposits (user_id, created_at);

CREATE INDEX ASYNC IF NOT EXISTS idx_deposits_source ON deposits (user_id, source_kind, source_id);

CREATE INDEX ASYNC IF NOT EXISTS idx_deposits_invoice ON deposits (user_id, invoice_id);

CREATE INDEX ASYNC IF NOT EXISTS idx_deposits_status ON deposits (status, expires_at);

CREATE INDEX ASYNC IF NOT EXISTS idx_deposits_provider_ref ON deposits (provider, provider_ref);

CREATE TABLE IF NOT EXISTS deposit_movements (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  deposit_id TEXT NOT NULL,
  kind TEXT NOT NULL,
  ref_key TEXT NOT NULL,
  amount_minor BIGINT NOT NULL,
  currency TEXT NOT NULL,
  provider TEXT,
  provider_ref TEXT,
  invoice_id TEXT,
  note TEXT,
  actor TEXT,
  created_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE UNIQUE INDEX ASYNC IF NOT EXISTS uq_deposit_movements_ref ON deposit_movements (deposit_id, ref_key);

CREATE INDEX ASYNC IF NOT EXISTS idx_deposit_movements_user ON deposit_movements (user_id, created_at);

CREATE TABLE IF NOT EXISTS saved_payment_methods (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  contact_id TEXT NOT NULL,
  purpose TEXT NOT NULL,
  booking_id TEXT,
  status TEXT NOT NULL,
  provider TEXT,
  payment_ref TEXT,
  label TEXT,
  purpose_text TEXT,
  currency TEXT NOT NULL,
  max_charge_minor BIGINT NOT NULL,
  charged_minor BIGINT NOT NULL,
  consent_text TEXT,
  consent_at TIMESTAMPTZ,
  consent_ip TEXT,
  consent_ua TEXT,
  created_by TEXT,
  removed_at TIMESTAMPTZ,
  removed_by TEXT,
  created_at TIMESTAMPTZ DEFAULT NOW(),
  updated_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE INDEX ASYNC IF NOT EXISTS idx_saved_payment_methods_contact ON saved_payment_methods (user_id, contact_id, status);

CREATE INDEX ASYNC IF NOT EXISTS idx_saved_payment_methods_booking ON saved_payment_methods (user_id, booking_id);

CREATE TABLE IF NOT EXISTS card_charges (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  method_id TEXT NOT NULL,
  contact_id TEXT NOT NULL,
  booking_id TEXT,
  invoice_id TEXT,
  kind TEXT NOT NULL,
  dedupe_key TEXT NOT NULL,
  amount_minor BIGINT NOT NULL,
  currency TEXT NOT NULL,
  reason TEXT NOT NULL,
  status TEXT NOT NULL,
  attempts INTEGER NOT NULL,
  provider_ref TEXT,
  error TEXT,
  created_by TEXT,
  claimed_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ DEFAULT NOW(),
  updated_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE UNIQUE INDEX ASYNC IF NOT EXISTS uq_card_charges_dedupe ON card_charges (user_id, dedupe_key);

CREATE INDEX ASYNC IF NOT EXISTS idx_card_charges_user ON card_charges (user_id, created_at);

CREATE INDEX ASYNC IF NOT EXISTS idx_card_charges_status ON card_charges (status, claimed_at);

CREATE TABLE IF NOT EXISTS payment_plans (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  invoice_id TEXT NOT NULL,
  contact_id TEXT,
  open_key TEXT NOT NULL,
  status TEXT NOT NULL,
  total_minor BIGINT NOT NULL,
  currency TEXT NOT NULL,
  base_paid_minor BIGINT NOT NULL,
  instalment_count INTEGER NOT NULL,
  interval_unit TEXT NOT NULL,
  method_id TEXT,
  autopay BOOLEAN NOT NULL,
  consent_text TEXT,
  consent_at TIMESTAMPTZ,
  consent_ip TEXT,
  consent_ua TEXT,
  next_action_at TIMESTAMPTZ,
  lock_until TIMESTAMPTZ,
  lock_ref TEXT,
  payoff_attempt INTEGER NOT NULL,
  created_by TEXT,
  completed_at TIMESTAMPTZ,
  cancelled_at TIMESTAMPTZ,
  cancel_reason TEXT,
  created_at TIMESTAMPTZ DEFAULT NOW(),
  updated_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE UNIQUE INDEX ASYNC IF NOT EXISTS uq_payment_plans_open ON payment_plans (user_id, open_key);

CREATE INDEX ASYNC IF NOT EXISTS idx_payment_plans_user ON payment_plans (user_id, created_at);

CREATE INDEX ASYNC IF NOT EXISTS idx_payment_plans_invoice ON payment_plans (invoice_id);

CREATE INDEX ASYNC IF NOT EXISTS idx_payment_plans_due ON payment_plans (status, next_action_at);

CREATE TABLE IF NOT EXISTS payment_plan_instalments (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  plan_id TEXT NOT NULL,
  seq INTEGER NOT NULL,
  due_at TIMESTAMPTZ NOT NULL,
  amount_minor BIGINT NOT NULL,
  currency TEXT NOT NULL,
  status TEXT NOT NULL,
  attempts INTEGER NOT NULL,
  charge_minor BIGINT,
  provider_ref TEXT,
  error TEXT,
  paid_at TIMESTAMPTZ,
  reminded_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ DEFAULT NOW(),
  updated_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE UNIQUE INDEX ASYNC IF NOT EXISTS uq_payment_plan_instalments_seq ON payment_plan_instalments (plan_id, seq);

CREATE INDEX ASYNC IF NOT EXISTS idx_payment_plan_instalments_user ON payment_plan_instalments (user_id, due_at);
