-- Phase 13 lane C: contract lifecycle management (contracts, versions, clause library,
-- contract templates, approval rules + chains, obligations/key dates, saved views)

CREATE TABLE IF NOT EXISTS contracts (
  id                   TEXT PRIMARY KEY,
  user_id              TEXT NOT NULL,
  number               TEXT NOT NULL,                        -- CTR-000001 (doc_counters kind 'contract')
  title                TEXT NOT NULL,
  counterparty_kind    TEXT NOT NULL,                        -- customer|supplier|partner|employee
  counterparty_id      TEXT,                                 -- crm_contacts / suppliers / staff_profiles id
  counterparty_name    TEXT,
  counterparty_email   TEXT,
  owner_user_id        TEXT,                                 -- workspace member responsible
  contract_type        TEXT NOT NULL DEFAULT 'other',        -- msa|nda|sow|lease|service_agreement|vendor|other
  status               TEXT NOT NULL DEFAULT 'draft',        -- draft|in_review|approved|sent|signed|active|expired|terminated|renewed
  approval_status      TEXT NOT NULL DEFAULT 'none',         -- none|pending|approved|rejected|not_required
  approval_round       INTEGER NOT NULL DEFAULT 0,
  value_minor          BIGINT NOT NULL DEFAULT 0,
  currency             TEXT NOT NULL DEFAULT 'USD',
  billing_kind         TEXT,                                 -- schedule|membership
  billing_ref_id       TEXT,                                 -- invoice_schedules.id / customer_subscriptions.id
  start_date           DATE,
  end_date             DATE,
  auto_renew           BOOLEAN NOT NULL DEFAULT FALSE,
  renewal_term_months  INTEGER,
  notice_period_days   INTEGER,
  governing_law        TEXT,
  document_id          TEXT,                                 -- documents.id (current version)
  parent_id            TEXT,                                 -- MSA for SOWs / amendments
  quote_id             TEXT,                                 -- originating accepted quote
  template_id          TEXT,                                 -- contract_templates.id
  tags                 TEXT NOT NULL DEFAULT '[]',           -- JSON array of strings
  notes                TEXT,
  current_version      INTEGER NOT NULL DEFAULT 0,
  renewal_count        INTEGER NOT NULL DEFAULT 0,
  signed_at            TIMESTAMPTZ,
  activated_at         TIMESTAMPTZ,
  expired_at           TIMESTAMPTZ,
  terminated_at        TIMESTAMPTZ,
  termination_reason   TEXT,
  created_by           TEXT,
  created_at           TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at           TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX ASYNC IF NOT EXISTS idx_contracts_user_created ON contracts (user_id, created_at, id);

CREATE INDEX ASYNC IF NOT EXISTS idx_contracts_user_status ON contracts (user_id, status);

CREATE INDEX ASYNC IF NOT EXISTS idx_contracts_user_end ON contracts (user_id, end_date);

CREATE INDEX ASYNC IF NOT EXISTS idx_contracts_counterparty ON contracts (user_id, counterparty_kind, counterparty_id);

CREATE INDEX ASYNC IF NOT EXISTS idx_contracts_status_end ON contracts (status, end_date);

CREATE INDEX ASYNC IF NOT EXISTS idx_contracts_document ON contracts (user_id, document_id);

CREATE TABLE IF NOT EXISTS contract_versions (
  id               TEXT PRIMARY KEY,
  user_id          TEXT NOT NULL,
  contract_id      TEXT NOT NULL,
  version          INTEGER NOT NULL,
  change_kind      TEXT NOT NULL,                            -- draft|sent|amendment|renewal
  document_id      TEXT,
  body_md          TEXT,                                     -- snapshot of the document body
  body_hash        TEXT,                                     -- sha256 of body_md
  redline_summary  TEXT,                                     -- human-readable diff vs the previous version
  start_date       DATE,
  end_date         DATE,
  value_minor      BIGINT,
  created_by       TEXT,
  created_at       TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX ASYNC IF NOT EXISTS uq_contract_versions_contract ON contract_versions (contract_id, version);

CREATE INDEX ASYNC IF NOT EXISTS idx_contract_versions_user ON contract_versions (user_id, contract_id);

CREATE TABLE IF NOT EXISTS contract_clauses (
  id                  TEXT PRIMARY KEY,
  user_id             TEXT NOT NULL,
  title               TEXT NOT NULL,
  category            TEXT NOT NULL DEFAULT 'general',
  body_md             TEXT NOT NULL,
  fallback_positions  TEXT NOT NULL DEFAULT '[]',            -- JSON array of acceptable alternative wordings
  approved            BOOLEAN NOT NULL DEFAULT FALSE,
  archived_at         TIMESTAMPTZ,
  created_by          TEXT,
  created_at          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at          TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX ASYNC IF NOT EXISTS idx_contract_clauses_user ON contract_clauses (user_id, category, title);

CREATE TABLE IF NOT EXISTS contract_templates (
  id                    TEXT PRIMARY KEY,
  user_id               TEXT NOT NULL,
  name                  TEXT NOT NULL,
  contract_type         TEXT NOT NULL DEFAULT 'other',
  intro_md              TEXT NOT NULL DEFAULT '',
  clause_ids            TEXT NOT NULL DEFAULT '[]',          -- JSON ordered array of contract_clauses.id
  document_template_id  TEXT,                                -- optional document_templates.id used as the preamble
  fields                TEXT NOT NULL DEFAULT '[]',          -- JSON MergeField[] (custom merge fields)
  created_by            TEXT,
  created_at            TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at            TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX ASYNC IF NOT EXISTS idx_contract_templates_user ON contract_templates (user_id, name);

CREATE TABLE IF NOT EXISTS contract_approval_rules (
  id                 TEXT PRIMARY KEY,
  user_id            TEXT NOT NULL,
  name               TEXT NOT NULL,
  priority           INTEGER NOT NULL DEFAULT 100,           -- lower wins
  contract_types     TEXT NOT NULL DEFAULT '[]',             -- JSON array; empty = any type
  min_value_minor    BIGINT,
  max_value_minor    BIGINT,
  currency           TEXT,                                   -- NULL = any currency
  approver_user_ids  TEXT NOT NULL DEFAULT '[]',             -- JSON ordered array of member user ids (sequential)
  active             BOOLEAN NOT NULL DEFAULT TRUE,
  created_at         TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at         TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX ASYNC IF NOT EXISTS idx_contract_approval_rules_user ON contract_approval_rules (user_id, active, priority);

CREATE TABLE IF NOT EXISTS contract_approvals (
  id                TEXT PRIMARY KEY,
  user_id           TEXT NOT NULL,
  contract_id       TEXT NOT NULL,
  rule_id           TEXT,
  round             INTEGER NOT NULL,
  step_index        INTEGER NOT NULL,
  approver_user_id  TEXT NOT NULL,
  status            TEXT NOT NULL,                           -- waiting|pending|approved|rejected|skipped
  comment           TEXT,
  decided_by        TEXT,
  decided_at        TIMESTAMPTZ,
  created_at        TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX ASYNC IF NOT EXISTS uq_contract_approvals_step ON contract_approvals (contract_id, round, step_index);

CREATE INDEX ASYNC IF NOT EXISTS idx_contract_approvals_queue ON contract_approvals (user_id, approver_user_id, status);

CREATE TABLE IF NOT EXISTS contract_obligations (
  id                  TEXT PRIMARY KEY,
  user_id             TEXT NOT NULL,
  contract_id         TEXT NOT NULL,
  kind                TEXT NOT NULL,                         -- payment_terms|sla|deliverable|renewal|notice|expiry|other
  title               TEXT NOT NULL,
  detail              TEXT,
  due_date            DATE,
  remind_days_before  INTEGER NOT NULL DEFAULT 14,
  status              TEXT NOT NULL DEFAULT 'open',          -- open|done|waived
  source              TEXT NOT NULL DEFAULT 'manual',        -- manual|extracted|system
  owner_user_id       TEXT,
  reminded_at         TIMESTAMPTZ,
  task_id             TEXT,
  created_at          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at          TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX ASYNC IF NOT EXISTS idx_contract_obligations_contract ON contract_obligations (user_id, contract_id);

CREATE INDEX ASYNC IF NOT EXISTS idx_contract_obligations_due ON contract_obligations (status, due_date);

CREATE TABLE IF NOT EXISTS contract_saved_views (
  id              TEXT PRIMARY KEY,
  user_id         TEXT NOT NULL,
  member_user_id  TEXT NOT NULL,
  name            TEXT NOT NULL,
  filters         TEXT NOT NULL DEFAULT '{}',                -- JSON ContractFilters
  created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX ASYNC IF NOT EXISTS idx_contract_saved_views_member ON contract_saved_views (user_id, member_user_id);
