-- Phase 13 lane D: fundraising (campaigns, designations, donations, recurring gifts, pledges, peer pages, matching, receipts, Gift Aid)
CREATE TABLE IF NOT EXISTS fund_settings (
  user_id                  TEXT PRIMARY KEY,
  receipt_country          TEXT NOT NULL DEFAULT 'OTHER',
  legal_name               TEXT,
  registration_number      TEXT,
  tax_id                   TEXT,
  registration_valid_until TEXT,
  address                  TEXT,
  signatory_name           TEXT,
  receipt_prefix           TEXT NOT NULL DEFAULT 'RCPT',
  legal_text               TEXT,
  fee_pct_bp               INTEGER NOT NULL DEFAULT 290,
  fee_fixed_minor          INTEGER NOT NULL DEFAULT 30,
  gift_aid_enabled         BOOLEAN NOT NULL DEFAULT FALSE,
  hmrc_charity_ref         TEXT,
  annual_receipts          BOOLEAN NOT NULL DEFAULT TRUE,
  per_gift_receipts        BOOLEAN NOT NULL DEFAULT TRUE,
  thank_you_json           TEXT,
  created_at               TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at               TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS fund_designations (
  id           TEXT PRIMARY KEY,
  user_id      TEXT NOT NULL,
  name         TEXT NOT NULL,
  code         TEXT,
  description  TEXT,
  restricted   BOOLEAN NOT NULL DEFAULT FALSE,
  active       BOOLEAN NOT NULL DEFAULT TRUE,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at   TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX ASYNC IF NOT EXISTS idx_fund_designations_user ON fund_designations (user_id, active);

CREATE TABLE IF NOT EXISTS fund_campaigns (
  id                 TEXT PRIMARY KEY,
  user_id            TEXT NOT NULL,
  slug               TEXT NOT NULL,
  title              TEXT NOT NULL,
  summary            TEXT,
  story_md           TEXT,
  cover_url          TEXT,
  goal_minor         BIGINT NOT NULL DEFAULT 0,
  currency           TEXT NOT NULL DEFAULT 'USD',
  starts_at          TIMESTAMPTZ,
  ends_at            TIMESTAMPTZ,
  status             TEXT NOT NULL DEFAULT 'draft',
  suggested_amounts  TEXT NOT NULL DEFAULT '[]',
  allow_custom       BOOLEAN NOT NULL DEFAULT TRUE,
  min_amount_minor   INTEGER NOT NULL DEFAULT 100,
  recurring_options  TEXT NOT NULL DEFAULT '[]',
  allow_cover_fees   BOOLEAN NOT NULL DEFAULT TRUE,
  default_cover_fees BOOLEAN NOT NULL DEFAULT TRUE,
  allow_tribute      BOOLEAN NOT NULL DEFAULT TRUE,
  allow_peer_pages   BOOLEAN NOT NULL DEFAULT FALSE,
  fund_ids           TEXT NOT NULL DEFAULT '[]',
  default_fund_id    TEXT,
  thank_you_subject  TEXT,
  thank_you_body     TEXT,
  goal_reached_at    TIMESTAMPTZ,
  created_by         TEXT,
  created_at         TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at         TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX ASYNC IF NOT EXISTS uq_fund_campaigns_slug ON fund_campaigns (user_id, slug);

CREATE INDEX ASYNC IF NOT EXISTS idx_fund_campaigns_user_status ON fund_campaigns (user_id, status, created_at);

CREATE TABLE IF NOT EXISTS fund_pages (
  id                 TEXT PRIMARY KEY,
  user_id            TEXT NOT NULL,
  campaign_id        TEXT NOT NULL,
  slug               TEXT NOT NULL,
  title              TEXT NOT NULL,
  story_md           TEXT,
  goal_minor         BIGINT NOT NULL DEFAULT 0,
  owner_name         TEXT NOT NULL,
  owner_email        TEXT NOT NULL,
  contact_id         TEXT,
  status             TEXT NOT NULL DEFAULT 'pending',
  verify_token_hash  TEXT,
  verify_expires_at  TIMESTAMPTZ,
  verified_at        TIMESTAMPTZ,
  created_at         TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at         TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX ASYNC IF NOT EXISTS uq_fund_pages_slug ON fund_pages (campaign_id, slug);

CREATE INDEX ASYNC IF NOT EXISTS idx_fund_pages_user_campaign ON fund_pages (user_id, campaign_id, status);

CREATE INDEX ASYNC IF NOT EXISTS idx_fund_pages_token ON fund_pages (verify_token_hash);

CREATE TABLE IF NOT EXISTS fund_donations (
  id                    TEXT PRIMARY KEY,
  user_id               TEXT NOT NULL,
  campaign_id           TEXT,
  fund_id               TEXT,
  page_id               TEXT,
  pledge_id             TEXT,
  recurring_gift_id     TEXT,
  contact_id            TEXT,
  donor_name            TEXT,
  donor_email           TEXT,
  amount_minor          BIGINT NOT NULL,
  fee_minor             BIGINT NOT NULL DEFAULT 0,
  fee_covered           BOOLEAN NOT NULL DEFAULT FALSE,
  total_minor           BIGINT NOT NULL,
  net_minor             BIGINT NOT NULL,
  currency              TEXT NOT NULL,
  method                TEXT NOT NULL DEFAULT 'card',
  provider              TEXT,
  provider_ref          TEXT,
  status                TEXT NOT NULL DEFAULT 'pending',
  source                TEXT NOT NULL DEFAULT 'web',
  anonymous             BOOLEAN NOT NULL DEFAULT FALSE,
  message               TEXT,
  tribute_kind          TEXT,
  tribute_name          TEXT,
  tribute_notify_email  TEXT,
  tribute_message       TEXT,
  tribute_notified_at   TIMESTAMPTZ,
  gift_aid              BOOLEAN NOT NULL DEFAULT FALSE,
  gift_aid_title        TEXT,
  gift_aid_first_name   TEXT,
  gift_aid_last_name    TEXT,
  gift_aid_house        TEXT,
  gift_aid_address      TEXT,
  gift_aid_postcode     TEXT,
  gift_aid_declared_at  TIMESTAMPTZ,
  gift_aid_claim_id     TEXT,
  donor_tax_id          TEXT,
  idempotency_key       TEXT NOT NULL,
  attempt               INTEGER NOT NULL DEFAULT 0,
  error                 TEXT,
  received_at           TIMESTAMPTZ,
  refunded_at           TIMESTAMPTZ,
  refund_ref            TEXT,
  finalized_at          TIMESTAMPTZ,
  created_at            TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at            TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX ASYNC IF NOT EXISTS uq_fund_donations_idem ON fund_donations (user_id, idempotency_key);

CREATE INDEX ASYNC IF NOT EXISTS idx_fund_donations_user_created ON fund_donations (user_id, created_at, id);

CREATE INDEX ASYNC IF NOT EXISTS idx_fund_donations_campaign ON fund_donations (user_id, campaign_id, status);

CREATE INDEX ASYNC IF NOT EXISTS idx_fund_donations_contact ON fund_donations (user_id, contact_id, status);

CREATE INDEX ASYNC IF NOT EXISTS idx_fund_donations_page ON fund_donations (user_id, page_id, status);

CREATE INDEX ASYNC IF NOT EXISTS idx_fund_donations_recurring ON fund_donations (user_id, recurring_gift_id);

CREATE INDEX ASYNC IF NOT EXISTS idx_fund_donations_pledge ON fund_donations (user_id, pledge_id);

CREATE INDEX ASYNC IF NOT EXISTS idx_fund_donations_gift_aid ON fund_donations (user_id, gift_aid, gift_aid_claim_id);

CREATE TABLE IF NOT EXISTS fund_recurring_gifts (
  id                 TEXT PRIMARY KEY,
  user_id            TEXT NOT NULL,
  contact_id         TEXT NOT NULL,
  campaign_id        TEXT,
  fund_id            TEXT,
  page_id            TEXT,
  amount_minor       BIGINT NOT NULL,
  cover_fees         BOOLEAN NOT NULL DEFAULT FALSE,
  currency           TEXT NOT NULL,
  interval           TEXT NOT NULL DEFAULT 'month',
  anchor_day         INTEGER,
  status             TEXT NOT NULL DEFAULT 'active',
  provider           TEXT,
  customer_ref       TEXT,
  payment_ref        TEXT,
  next_charge_at     TIMESTAMPTZ,
  period_start       TIMESTAMPTZ,
  failed_attempts    INTEGER NOT NULL DEFAULT 0,
  last_failure_at    TIMESTAMPTZ,
  last_error         TEXT,
  lease_until        TIMESTAMPTZ,
  gift_aid           BOOLEAN NOT NULL DEFAULT FALSE,
  donation_template  TEXT,
  manage_token_hash  TEXT,
  started_at         TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  cancelled_at       TIMESTAMPTZ,
  created_at         TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at         TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX ASYNC IF NOT EXISTS idx_fund_recurring_user_status ON fund_recurring_gifts (user_id, status, created_at);

CREATE INDEX ASYNC IF NOT EXISTS idx_fund_recurring_due ON fund_recurring_gifts (status, next_charge_at);

CREATE INDEX ASYNC IF NOT EXISTS idx_fund_recurring_token ON fund_recurring_gifts (manage_token_hash);

CREATE TABLE IF NOT EXISTS fund_pledges (
  id                 TEXT PRIMARY KEY,
  user_id            TEXT NOT NULL,
  contact_id         TEXT NOT NULL,
  campaign_id        TEXT,
  fund_id            TEXT,
  total_minor        BIGINT NOT NULL,
  currency           TEXT NOT NULL,
  schedule           TEXT NOT NULL DEFAULT 'one_time',
  installments       INTEGER NOT NULL DEFAULT 1,
  start_date         TIMESTAMPTZ NOT NULL,
  next_due_at        TIMESTAMPTZ,
  fulfilled_minor    BIGINT NOT NULL DEFAULT 0,
  status             TEXT NOT NULL DEFAULT 'open',
  notes              TEXT,
  last_reminded_at   TIMESTAMPTZ,
  created_by         TEXT,
  created_at         TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at         TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX ASYNC IF NOT EXISTS idx_fund_pledges_user_status ON fund_pledges (user_id, status, created_at);

CREATE INDEX ASYNC IF NOT EXISTS idx_fund_pledges_due ON fund_pledges (status, next_due_at);

CREATE TABLE IF NOT EXISTS fund_matches (
  id             TEXT PRIMARY KEY,
  user_id        TEXT NOT NULL,
  campaign_id    TEXT NOT NULL,
  sponsor_name   TEXT NOT NULL,
  ratio_bp       INTEGER NOT NULL DEFAULT 10000,
  cap_minor      BIGINT NOT NULL,
  matched_minor  BIGINT NOT NULL DEFAULT 0,
  currency       TEXT NOT NULL,
  starts_at      TIMESTAMPTZ,
  ends_at        TIMESTAMPTZ,
  status         TEXT NOT NULL DEFAULT 'active',
  sort           INTEGER NOT NULL DEFAULT 0,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at     TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX ASYNC IF NOT EXISTS idx_fund_matches_campaign ON fund_matches (user_id, campaign_id, status);

CREATE TABLE IF NOT EXISTS fund_match_allocations (
  id            TEXT PRIMARY KEY,
  user_id       TEXT NOT NULL,
  match_id      TEXT NOT NULL,
  donation_id   TEXT NOT NULL,
  campaign_id   TEXT NOT NULL,
  amount_minor  BIGINT NOT NULL,
  reversed      BOOLEAN NOT NULL DEFAULT FALSE,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX ASYNC IF NOT EXISTS uq_fund_match_alloc ON fund_match_allocations (match_id, donation_id);

CREATE INDEX ASYNC IF NOT EXISTS idx_fund_match_alloc_campaign ON fund_match_allocations (user_id, campaign_id);

CREATE TABLE IF NOT EXISTS fund_receipts (
  id               TEXT PRIMARY KEY,
  user_id          TEXT NOT NULL,
  number           TEXT NOT NULL,
  kind             TEXT NOT NULL DEFAULT 'single',
  issue_key        TEXT NOT NULL,
  donation_id      TEXT,
  contact_id       TEXT,
  tax_year         INTEGER NOT NULL,
  amount_minor     BIGINT NOT NULL,
  currency         TEXT NOT NULL,
  country          TEXT NOT NULL,
  donor_snapshot   TEXT NOT NULL,
  legal_text       TEXT NOT NULL,
  gift_count       INTEGER NOT NULL DEFAULT 1,
  status           TEXT NOT NULL DEFAULT 'issued',
  replaces_id      TEXT,
  replaced_by_id   TEXT,
  void_reason      TEXT,
  token_hash       TEXT,
  pdf_hash         TEXT,
  emailed_at       TIMESTAMPTZ,
  issued_at        TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  voided_at        TIMESTAMPTZ,
  created_at       TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX ASYNC IF NOT EXISTS uq_fund_receipts_number ON fund_receipts (user_id, number);

CREATE UNIQUE INDEX ASYNC IF NOT EXISTS uq_fund_receipts_issue_key ON fund_receipts (user_id, issue_key);

CREATE INDEX ASYNC IF NOT EXISTS idx_fund_receipts_user_created ON fund_receipts (user_id, created_at, id);

CREATE INDEX ASYNC IF NOT EXISTS idx_fund_receipts_donation ON fund_receipts (user_id, donation_id);

CREATE INDEX ASYNC IF NOT EXISTS idx_fund_receipts_token ON fund_receipts (token_hash);

CREATE TABLE IF NOT EXISTS fund_gift_aid_claims (
  id                 TEXT PRIMARY KEY,
  user_id            TEXT NOT NULL,
  period_start       TIMESTAMPTZ,
  period_end         TIMESTAMPTZ,
  donation_count     INTEGER NOT NULL DEFAULT 0,
  total_minor        BIGINT NOT NULL DEFAULT 0,
  claim_value_minor  BIGINT NOT NULL DEFAULT 0,
  status             TEXT NOT NULL DEFAULT 'draft',
  csv_hash           TEXT,
  submitted_at       TIMESTAMPTZ,
  created_by         TEXT,
  created_at         TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX ASYNC IF NOT EXISTS idx_fund_gift_aid_claims_user ON fund_gift_aid_claims (user_id, created_at);

CREATE TABLE IF NOT EXISTS fund_donors (
  user_id            TEXT NOT NULL,
  contact_id         TEXT NOT NULL,
  currency           TEXT NOT NULL,
  lifetime_minor     BIGINT NOT NULL DEFAULT 0,
  legacy_minor       BIGINT NOT NULL DEFAULT 0,
  legacy_last_at     TIMESTAMPTZ,
  gift_count         INTEGER NOT NULL DEFAULT 0,
  gifts_12m          INTEGER NOT NULL DEFAULT 0,
  largest_minor      BIGINT NOT NULL DEFAULT 0,
  first_gift_at      TIMESTAMPTZ,
  last_gift_at       TIMESTAMPTZ,
  recurring_active   BOOLEAN NOT NULL DEFAULT FALSE,
  segment            TEXT NOT NULL DEFAULT 'new',
  rfm                TEXT,
  updated_at         TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (user_id, contact_id)
);

CREATE INDEX ASYNC IF NOT EXISTS idx_fund_donors_segment ON fund_donors (user_id, segment, lifetime_minor);
