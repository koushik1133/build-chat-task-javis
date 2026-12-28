-- Phase 12 lane A: built-in bookkeeping (double-entry general ledger, bank reconciliation, period close).
-- DSQL rules: no FKs, JSON as TEXT, CREATE INDEX ASYNC, one DDL per statement.

CREATE TABLE IF NOT EXISTS ledger_settings (
  user_id         TEXT PRIMARY KEY,
  enabled         BOOLEAN NOT NULL DEFAULT FALSE,    -- org setting bookkeeping_enabled
  base_currency   TEXT NOT NULL DEFAULT 'USD',       -- reporting currency of the books
  start_date      DATE,                              -- sources dated before this are not posted
  enabled_at      TIMESTAMPTZ,
  enabled_by      TEXT,
  last_sweep_at   TIMESTAMPTZ,
  updated_at      TIMESTAMPTZ DEFAULT NOW()
);

CREATE INDEX ASYNC IF NOT EXISTS idx_ledger_settings_sweep ON ledger_settings (enabled, last_sweep_at);

CREATE TABLE IF NOT EXISTS ledger_cursors (
  name TEXT PRIMARY KEY,
  last_event_at TIMESTAMPTZ,
  last_event_id TEXT,
  updated_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS ledger_accounts (
  id           TEXT PRIMARY KEY,
  user_id      TEXT NOT NULL,
  code         TEXT NOT NULL,
  name         TEXT NOT NULL,
  type         TEXT NOT NULL,                        -- asset|liability|equity|income|expense
  subtype      TEXT NOT NULL DEFAULT 'other',        -- bank|receivable|payable|tax_payable|tax_receivable|inventory|cogs|revenue|deferred_revenue|gift_card_liability|loyalty_liability|payroll|rounding|fx_gain_loss|retained_earnings|other
  currency     TEXT,
  is_system    BOOLEAN NOT NULL DEFAULT FALSE,
  system_key   TEXT,                                 -- stable role used by the posting rules (ar, bank, revenue, ...)
  archived_at  TIMESTAMPTZ,
  created_at   TIMESTAMPTZ DEFAULT NOW()
);

CREATE UNIQUE INDEX ASYNC IF NOT EXISTS uq_ledger_accounts_code ON ledger_accounts (user_id, code);

CREATE TABLE IF NOT EXISTS journal_entries (
  id               TEXT PRIMARY KEY,
  user_id          TEXT NOT NULL,
  number           INTEGER NOT NULL,                 -- per-org counter (doc_counters kind journal_entry)
  entry_date       DATE NOT NULL,
  memo             TEXT,
  source_kind      TEXT NOT NULL,                    -- manual|invoice|payment|refund|credit_note|expense|bill|bill_payment|stock|gift_card|payroll|bank_line|bank_transfer|reversal
  source_id        TEXT NOT NULL,
  source_event_id  TEXT NOT NULL DEFAULT '',
  status           TEXT NOT NULL DEFAULT 'draft',    -- draft|posted|reversed
  reverses_id      TEXT,
  period_key       TEXT NOT NULL,                    -- YYYY-MM
  currency         TEXT NOT NULL,
  fx_rate          TEXT NOT NULL DEFAULT '1',        -- 1 entry currency = fx_rate base currency
  created_by       TEXT,
  created_at       TIMESTAMPTZ DEFAULT NOW(),
  posted_at        TIMESTAMPTZ
);

CREATE UNIQUE INDEX ASYNC IF NOT EXISTS uq_journal_entries_source ON journal_entries (user_id, source_kind, source_id, source_event_id);

CREATE INDEX ASYNC IF NOT EXISTS idx_journal_entries_date ON journal_entries (user_id, entry_date, number);

CREATE INDEX ASYNC IF NOT EXISTS idx_journal_entries_period ON journal_entries (user_id, period_key, status);

CREATE TABLE IF NOT EXISTS journal_lines (
  id                 TEXT PRIMARY KEY,
  user_id            TEXT NOT NULL,
  entry_id           TEXT NOT NULL,
  account_id         TEXT NOT NULL,
  debit_minor        BIGINT NOT NULL DEFAULT 0,
  credit_minor       BIGINT NOT NULL DEFAULT 0,
  currency           TEXT NOT NULL,
  base_debit_minor   BIGINT NOT NULL DEFAULT 0,      -- org reporting currency
  base_credit_minor  BIGINT NOT NULL DEFAULT 0,
  contact_id         TEXT,
  tax_rate_id        TEXT,
  memo               TEXT,
  line_no            INTEGER NOT NULL DEFAULT 0
);

CREATE INDEX ASYNC IF NOT EXISTS idx_journal_lines_entry ON journal_lines (user_id, entry_id, line_no);

CREATE INDEX ASYNC IF NOT EXISTS idx_journal_lines_account ON journal_lines (user_id, account_id);

CREATE TABLE IF NOT EXISTS ledger_periods (
  user_id     TEXT NOT NULL,
  period_key  TEXT NOT NULL,                         -- YYYY-MM
  status      TEXT NOT NULL DEFAULT 'open',          -- open|closed
  closed_at   TIMESTAMPTZ,
  closed_by   TEXT,
  PRIMARY KEY (user_id, period_key)
);

CREATE TABLE IF NOT EXISTS bank_statements (
  id             TEXT PRIMARY KEY,
  user_id        TEXT NOT NULL,
  account_id     TEXT NOT NULL,
  filename       TEXT,
  imported_at    TIMESTAMPTZ DEFAULT NOW(),
  opening_minor  BIGINT,
  closing_minor  BIGINT,
  currency       TEXT NOT NULL,
  reconciled_at  TIMESTAMPTZ,
  reconciled_by  TEXT
);

CREATE INDEX ASYNC IF NOT EXISTS idx_bank_statements_account ON bank_statements (user_id, account_id, imported_at);

CREATE TABLE IF NOT EXISTS bank_lines (
  id                TEXT PRIMARY KEY,
  user_id           TEXT NOT NULL,
  statement_id      TEXT NOT NULL,
  account_id        TEXT NOT NULL,
  posted_at         DATE NOT NULL,
  description       TEXT,
  amount_minor      BIGINT NOT NULL,                 -- positive = money in, negative = money out
  reference         TEXT,
  match_status      TEXT NOT NULL DEFAULT 'unmatched', -- unmatched|matched|excluded
  matched_entry_id  TEXT,
  transfer_entry_id TEXT,                            -- clearing -> bank transfer posted by the match
  locked            BOOLEAN NOT NULL DEFAULT FALSE,  -- set when the statement is reconciled
  hash              TEXT NOT NULL,
  created_at        TIMESTAMPTZ DEFAULT NOW()
);

CREATE UNIQUE INDEX ASYNC IF NOT EXISTS uq_bank_lines_hash ON bank_lines (user_id, account_id, hash);

CREATE INDEX ASYNC IF NOT EXISTS idx_bank_lines_statement ON bank_lines (user_id, statement_id, posted_at);

CREATE INDEX ASYNC IF NOT EXISTS idx_bank_lines_status ON bank_lines (user_id, match_status, posted_at);

CREATE INDEX ASYNC IF NOT EXISTS idx_bank_lines_entry ON bank_lines (user_id, matched_entry_id);

CREATE TABLE IF NOT EXISTS budgets (
  id            TEXT PRIMARY KEY,
  user_id       TEXT NOT NULL,
  account_id    TEXT NOT NULL,
  period_key    TEXT NOT NULL,                       -- YYYY-MM
  amount_minor  BIGINT NOT NULL DEFAULT 0,           -- base currency
  updated_at    TIMESTAMPTZ DEFAULT NOW()
);

CREATE UNIQUE INDEX ASYNC IF NOT EXISTS uq_budgets_account_period ON budgets (user_id, account_id, period_key);
