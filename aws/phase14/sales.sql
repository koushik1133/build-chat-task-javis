-- Sales intake and pipeline: forms, lead scoring, deals, commissions, missed call text back.

CREATE TABLE IF NOT EXISTS forms (
  id          TEXT PRIMARY KEY,
  user_id     TEXT NOT NULL,
  name        TEXT NOT NULL,
  slug        TEXT NOT NULL,
  status      TEXT NOT NULL DEFAULT 'draft',   -- draft|published|archived
  definition  TEXT NOT NULL DEFAULT '{}',      -- JSON {title, intro, submit_label, steps:[{title, fields:[]}]}
  settings    TEXT NOT NULL DEFAULT '{}',      -- JSON {thanks, redirect_url, notify, actions, tags}
  created_by  TEXT,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX ASYNC IF NOT EXISTS uq_forms_user_slug ON forms (user_id, slug);

CREATE INDEX ASYNC IF NOT EXISTS idx_forms_user_created ON forms (user_id, created_at);

CREATE TABLE IF NOT EXISTS form_stats (
  user_id      TEXT NOT NULL,
  form_id      TEXT NOT NULL,
  day          TEXT NOT NULL,                  -- YYYY-MM-DD (UTC)
  views        INTEGER NOT NULL DEFAULT 0,
  starts       INTEGER NOT NULL DEFAULT 0,
  submissions  INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (form_id, day)
);

CREATE INDEX ASYNC IF NOT EXISTS idx_form_stats_user ON form_stats (user_id, form_id);

CREATE TABLE IF NOT EXISTS form_submissions (
  id               TEXT PRIMARY KEY,
  user_id          TEXT NOT NULL,
  form_id          TEXT NOT NULL,
  submit_key       TEXT NOT NULL,              -- client idempotency key
  contact_id       TEXT,
  contact_created  BOOLEAN NOT NULL DEFAULT FALSE,
  email            TEXT,
  answers          TEXT NOT NULL DEFAULT '{}', -- JSON {field key: value}
  utm              TEXT NOT NULL DEFAULT '{}', -- JSON {param: value}
  status           TEXT NOT NULL DEFAULT 'new', -- new|reviewed|spam
  actions_status   TEXT NOT NULL DEFAULT 'pending', -- pending|done|failed
  actions_claimed_at TIMESTAMPTZ,
  actions_attempts INTEGER NOT NULL DEFAULT 0,
  result           TEXT NOT NULL DEFAULT '{}', -- JSON {step: {state, id}}
  created_at       TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX ASYNC IF NOT EXISTS uq_form_submissions_key ON form_submissions (form_id, submit_key);

CREATE INDEX ASYNC IF NOT EXISTS idx_form_submissions_form ON form_submissions (user_id, form_id, created_at);

CREATE INDEX ASYNC IF NOT EXISTS idx_form_submissions_contact ON form_submissions (user_id, contact_id);

CREATE INDEX ASYNC IF NOT EXISTS idx_form_submissions_actions ON form_submissions (actions_status, created_at);

-- One contact per address arriving through forms, even when two submissions land together.
CREATE TABLE IF NOT EXISTS form_contact_keys (
  user_id     TEXT NOT NULL,
  key_hash    TEXT NOT NULL,                   -- sha256 of the normalised email or phone
  contact_id  TEXT NOT NULL,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (user_id, key_hash)
);

CREATE INDEX ASYNC IF NOT EXISTS idx_form_contact_keys_contact ON form_contact_keys (user_id, contact_id);

-- Per-org settings, one row per kind: scoring | missed_call.
CREATE TABLE IF NOT EXISTS sales_settings (
  user_id     TEXT NOT NULL,
  kind        TEXT NOT NULL,
  config      TEXT NOT NULL DEFAULT '{}',
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (user_id, kind)
);

CREATE TABLE IF NOT EXISTS lead_score_rules (
  id              TEXT PRIMARY KEY,
  user_id         TEXT NOT NULL,
  label           TEXT NOT NULL,
  kind            TEXT NOT NULL,               -- fit|activity
  signal          TEXT NOT NULL,               -- fit: contact field; activity: signal name
  op              TEXT,                        -- fit only
  value           TEXT,
  points          INTEGER NOT NULL DEFAULT 0,
  half_life_days  INTEGER,                     -- activity: NULL = never decays
  max_points      INTEGER,                     -- activity: cap (absolute)
  active          BOOLEAN NOT NULL DEFAULT TRUE,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX ASYNC IF NOT EXISTS idx_lead_score_rules_user ON lead_score_rules (user_id, created_at);

CREATE TABLE IF NOT EXISTS lead_scores (
  id              TEXT PRIMARY KEY,
  user_id         TEXT NOT NULL,
  contact_id      TEXT NOT NULL,
  score           INTEGER NOT NULL DEFAULT 0,
  fit_score       INTEGER NOT NULL DEFAULT 0,
  activity_score  INTEGER NOT NULL DEFAULT 0,
  band            TEXT NOT NULL DEFAULT 'cold', -- cold|warm|qualified
  breakdown       TEXT NOT NULL DEFAULT '[]',
  qualified_at    TIMESTAMPTZ,
  owner_user_id   TEXT,
  assigned_at     TIMESTAMPTZ,
  computed_at     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX ASYNC IF NOT EXISTS uq_lead_scores_contact ON lead_scores (user_id, contact_id);

CREATE INDEX ASYNC IF NOT EXISTS idx_lead_scores_user_score ON lead_scores (user_id, score);

CREATE INDEX ASYNC IF NOT EXISTS idx_lead_scores_computed ON lead_scores (user_id, computed_at);

-- Round robin memory: who was last given a lead, and when.
CREATE TABLE IF NOT EXISTS lead_rotation (
  user_id           TEXT NOT NULL,
  member_user_id    TEXT NOT NULL,
  last_assigned_at  TIMESTAMPTZ NOT NULL,
  assigned_count    INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (user_id, member_user_id)
);

CREATE TABLE IF NOT EXISTS sales_pipelines (
  id           TEXT PRIMARY KEY,
  user_id      TEXT NOT NULL,
  name         TEXT NOT NULL,
  stages       TEXT NOT NULL DEFAULT '[]',     -- JSON [{id, name, probability, kind}]
  is_default   BOOLEAN NOT NULL DEFAULT FALSE,
  seed_key     TEXT,                           -- 'default' for the starter pipeline (created once)
  archived_at  TIMESTAMPTZ,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at   TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX ASYNC IF NOT EXISTS uq_sales_pipelines_seed ON sales_pipelines (user_id, seed_key);

CREATE TABLE IF NOT EXISTS sales_deals (
  id                    TEXT PRIMARY KEY,
  user_id               TEXT NOT NULL,
  pipeline_id           TEXT NOT NULL,
  stage_id              TEXT NOT NULL,
  title                 TEXT NOT NULL,
  contact_id            TEXT,
  value_minor           BIGINT NOT NULL DEFAULT 0,
  currency              TEXT NOT NULL DEFAULT 'USD',
  expected_close        DATE,
  owner_user_id         TEXT,
  status                TEXT NOT NULL DEFAULT 'open', -- open|won|lost
  lost_reason           TEXT,
  probability_override  INTEGER,
  source                TEXT NOT NULL DEFAULT 'manual', -- manual|form|agent|api
  source_id             TEXT,
  next_step             TEXT,
  next_step_at          TIMESTAMPTZ,
  stage_entered_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  closed_at             TIMESTAMPTZ,
  quote_claim_at        TIMESTAMPTZ,
  version               INTEGER NOT NULL DEFAULT 1,
  created_by            TEXT,
  deleted_at            TIMESTAMPTZ,
  created_at            TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at            TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX ASYNC IF NOT EXISTS idx_sales_deals_user_status ON sales_deals (user_id, status, created_at);

CREATE INDEX ASYNC IF NOT EXISTS idx_sales_deals_pipeline ON sales_deals (user_id, pipeline_id, stage_id);

CREATE INDEX ASYNC IF NOT EXISTS idx_sales_deals_contact ON sales_deals (user_id, contact_id);

CREATE TABLE IF NOT EXISTS sales_deal_history (
  id               TEXT PRIMARY KEY,
  user_id          TEXT NOT NULL,
  deal_id          TEXT NOT NULL,
  from_stage       TEXT,
  to_stage         TEXT NOT NULL,
  from_status      TEXT,
  to_status        TEXT NOT NULL,
  seconds_in_stage BIGINT,
  actor_id         TEXT,
  note             TEXT,
  created_at       TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX ASYNC IF NOT EXISTS idx_sales_deal_history_deal ON sales_deal_history (user_id, deal_id, created_at);

CREATE TABLE IF NOT EXISTS sales_deal_activities (
  id          TEXT PRIMARY KEY,
  user_id     TEXT NOT NULL,
  deal_id     TEXT NOT NULL,
  kind        TEXT NOT NULL DEFAULT 'note',    -- note|call|email|meeting|todo
  title       TEXT NOT NULL,
  body        TEXT,
  due_at      TIMESTAMPTZ,
  done_at     TIMESTAMPTZ,
  actor_id    TEXT,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX ASYNC IF NOT EXISTS idx_sales_deal_activities_deal ON sales_deal_activities (user_id, deal_id, created_at);

-- Quotes and invoices that belong to a deal. A document belongs to one deal at most.
CREATE TABLE IF NOT EXISTS sales_deal_links (
  id                TEXT PRIMARY KEY,
  user_id           TEXT NOT NULL,
  deal_id           TEXT NOT NULL,
  kind              TEXT NOT NULL,             -- quote|invoice
  ref_id            TEXT NOT NULL,
  credited_user_id  TEXT,                      -- frozen when commission is first earned
  created_at        TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX ASYNC IF NOT EXISTS uq_sales_deal_links_ref ON sales_deal_links (user_id, kind, ref_id);

CREATE INDEX ASYNC IF NOT EXISTS idx_sales_deal_links_deal ON sales_deal_links (user_id, deal_id);

CREATE TABLE IF NOT EXISTS sales_commission_plans (
  id           TEXT PRIMARY KEY,
  user_id      TEXT NOT NULL,
  name         TEXT NOT NULL,
  kind         TEXT NOT NULL DEFAULT 'percent', -- percent|tiered
  basis        TEXT NOT NULL DEFAULT 'net',     -- net (before tax)|gross
  rate_bp      INTEGER NOT NULL DEFAULT 0,
  tiers        TEXT NOT NULL DEFAULT '[]',      -- JSON [{from_minor, rate_bp}] marginal
  tier_period  TEXT NOT NULL DEFAULT 'month',   -- month|quarter|year
  currency     TEXT,                            -- required for tiered plans
  active       BOOLEAN NOT NULL DEFAULT TRUE,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at   TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX ASYNC IF NOT EXISTS idx_sales_commission_plans_user ON sales_commission_plans (user_id, created_at);

CREATE TABLE IF NOT EXISTS sales_commission_assignments (
  id              TEXT PRIMARY KEY,
  user_id         TEXT NOT NULL,
  plan_id         TEXT NOT NULL,
  member_user_id  TEXT NOT NULL,
  starts_on       DATE NOT NULL,
  ends_on         DATE,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX ASYNC IF NOT EXISTS uq_sales_commission_assignments ON sales_commission_assignments (plan_id, member_user_id);

CREATE INDEX ASYNC IF NOT EXISTS idx_sales_commission_assignments_user ON sales_commission_assignments (user_id, member_user_id);

-- Earned (positive) and clawed back (negative) bases. amount_minor is set when a statement is approved.
CREATE TABLE IF NOT EXISTS sales_commission_entries (
  id              TEXT PRIMARY KEY,
  user_id         TEXT NOT NULL,
  source_key      TEXT NOT NULL,               -- earn:<invoice>:<plan> | claw:<invoice>:<plan>:<n>
  kind            TEXT NOT NULL,               -- earn|clawback
  ref_entry_id    TEXT,                        -- clawback: the earn entry
  plan_id         TEXT NOT NULL,
  member_user_id  TEXT NOT NULL,
  invoice_id      TEXT NOT NULL,
  deal_id         TEXT,
  base_minor      BIGINT NOT NULL,
  currency        TEXT NOT NULL,
  period_key      TEXT NOT NULL,               -- YYYY-MM
  amount_minor    BIGINT,
  statement_id    TEXT,
  earned_at       TIMESTAMPTZ NOT NULL,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX ASYNC IF NOT EXISTS uq_sales_commission_entries_source ON sales_commission_entries (user_id, source_key);

CREATE INDEX ASYNC IF NOT EXISTS idx_sales_commission_entries_member ON sales_commission_entries (user_id, member_user_id, period_key);

CREATE INDEX ASYNC IF NOT EXISTS idx_sales_commission_entries_statement ON sales_commission_entries (statement_id);

CREATE TABLE IF NOT EXISTS sales_commission_statements (
  id              TEXT PRIMARY KEY,
  user_id         TEXT NOT NULL,
  member_user_id  TEXT NOT NULL,
  period_key      TEXT NOT NULL,
  currency        TEXT NOT NULL,
  total_minor     BIGINT NOT NULL,
  entry_count     INTEGER NOT NULL DEFAULT 0,
  status          TEXT NOT NULL DEFAULT 'approved', -- approved|paid
  approved_by     TEXT,
  approved_at     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  paid_by         TEXT,
  paid_at         TIMESTAMPTZ,
  payment_ref     TEXT,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX ASYNC IF NOT EXISTS uq_sales_commission_statements ON sales_commission_statements (user_id, member_user_id, period_key, currency);

CREATE INDEX ASYNC IF NOT EXISTS idx_sales_commission_statements_user ON sales_commission_statements (user_id, updated_at);

-- Inbound calls we answered, so the status callback knows whether the caller got help.
CREATE TABLE IF NOT EXISTS missed_calls (
  id             TEXT PRIMARY KEY,
  user_id        TEXT NOT NULL,
  call_sid       TEXT NOT NULL,
  from_number    TEXT NOT NULL,
  to_number      TEXT,
  helped         BOOLEAN NOT NULL DEFAULT FALSE,
  call_status    TEXT,
  outcome        TEXT,                         -- NULL while ringing; helped|texted|simulated|failed|skipped:<why>
  message        TEXT,
  conversation_id TEXT,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at     TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX ASYNC IF NOT EXISTS uq_missed_calls_sid ON missed_calls (call_sid);

CREATE INDEX ASYNC IF NOT EXISTS idx_missed_calls_user ON missed_calls (user_id, created_at);

CREATE TABLE IF NOT EXISTS missed_call_windows (
  user_id       TEXT NOT NULL,
  phone         TEXT NOT NULL,
  last_text_at  TIMESTAMPTZ NOT NULL,
  PRIMARY KEY (user_id, phone)
);
