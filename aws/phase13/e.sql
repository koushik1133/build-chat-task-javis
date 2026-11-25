-- Phase 13 · Lane E — employee spend: expense claims, mileage, per diem, approvals, reimbursements, card matching.
-- Aurora DSQL rules: no FKs, TEXT ids, JSON as TEXT, money as minor units + ISO currency, one statement per block.

-- Per-org spend policy. `config` is the full policy document (validated in src/lib/spend/policy.ts).
CREATE TABLE IF NOT EXISTS expense_policies (
  id          TEXT PRIMARY KEY,
  user_id     TEXT NOT NULL,
  name        TEXT NOT NULL,
  currency    TEXT NOT NULL,
  config      TEXT NOT NULL,
  updated_by  TEXT,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX ASYNC IF NOT EXISTS uq_expense_policies_user ON expense_policies (user_id);

-- A claim (expense report): container for items, one claimant (staff profile and/or app user).
CREATE TABLE IF NOT EXISTS expense_claims (
  id                 TEXT PRIMARY KEY,
  user_id            TEXT NOT NULL,
  staff_id           TEXT,
  claimant_user_id   TEXT,
  title              TEXT NOT NULL,
  period_start       DATE,
  period_end         DATE,
  status             TEXT NOT NULL,          -- draft|submitted|approved|rejected|paid
  currency           TEXT NOT NULL,
  total_minor        BIGINT NOT NULL DEFAULT 0,
  approved_minor     BIGINT NOT NULL DEFAULT 0,
  reimbursable_minor BIGINT NOT NULL DEFAULT 0,
  tax_minor          BIGINT NOT NULL DEFAULT 0,
  item_count         INTEGER NOT NULL DEFAULT 0,
  flag_count         INTEGER NOT NULL DEFAULT 0,
  approval_stage     TEXT,                   -- manager|escalation|finance (while submitted)
  approval_level     INTEGER NOT NULL DEFAULT 0,
  approver_user_ids  TEXT,                   -- JSON array; empty = anyone who may edit billing
  stage_entered_at   TIMESTAMPTZ,
  escalated_at       TIMESTAMPTZ,
  reimbursement_id   TEXT,
  source             TEXT NOT NULL DEFAULT 'app',   -- app|crew|agent
  notes              TEXT,
  submitted_at       TIMESTAMPTZ,
  approved_at        TIMESTAMPTZ,
  rejected_at        TIMESTAMPTZ,
  paid_at            TIMESTAMPTZ,
  posted_at          TIMESTAMPTZ,
  last_reminded_at   TIMESTAMPTZ,
  created_by         TEXT,
  created_at         TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at         TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX ASYNC IF NOT EXISTS idx_expense_claims_user_status ON expense_claims (user_id, status, updated_at);

CREATE INDEX ASYNC IF NOT EXISTS idx_expense_claims_staff ON expense_claims (user_id, staff_id, created_at);

CREATE INDEX ASYNC IF NOT EXISTS idx_expense_claims_claimant ON expense_claims (user_id, claimant_user_id, created_at);

CREATE INDEX ASYNC IF NOT EXISTS idx_expense_claims_reimbursement ON expense_claims (user_id, reimbursement_id);

-- Lines of a claim: receipts, mileage and per diem. Amounts are in the claim currency; the original is kept.
CREATE TABLE IF NOT EXISTS expense_claim_items (
  id                     TEXT PRIMARY KEY,
  user_id                TEXT NOT NULL,
  claim_id               TEXT NOT NULL,
  kind                   TEXT NOT NULL,      -- expense|mileage|per_diem
  spent_on               DATE NOT NULL,
  merchant               TEXT,
  category               TEXT NOT NULL,
  amount_minor           BIGINT NOT NULL,
  tax_minor              BIGINT NOT NULL DEFAULT 0,
  original_amount_minor  BIGINT NOT NULL,
  original_currency      TEXT NOT NULL,
  fx_rate                TEXT,
  receipt_attachment_id  TEXT,
  notes                  TEXT,
  billable               BOOLEAN NOT NULL DEFAULT FALSE,
  contact_id             TEXT,
  project_id             TEXT,
  paid_by                TEXT NOT NULL DEFAULT 'personal',  -- personal|company_card
  mileage_from           TEXT,
  mileage_to             TEXT,
  distance               NUMERIC(12,2),
  distance_unit          TEXT,
  vehicle                TEXT,
  destination            TEXT,
  days                   NUMERIC(6,2),
  violations             TEXT,               -- JSON array of {code, severity, message}
  dup_key                TEXT,
  status                 TEXT NOT NULL DEFAULT 'pending',   -- pending|approved|rejected
  rejection_reason       TEXT,
  card_txn_id            TEXT,
  expense_id             TEXT,
  ocr                    TEXT,               -- JSON: extracted suggestions + source (never trusted)
  created_at             TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at             TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX ASYNC IF NOT EXISTS idx_expense_claim_items_claim ON expense_claim_items (user_id, claim_id, spent_on);

CREATE INDEX ASYNC IF NOT EXISTS idx_expense_claim_items_dup ON expense_claim_items (user_id, dup_key);

CREATE INDEX ASYNC IF NOT EXISTS idx_expense_claim_items_day ON expense_claim_items (user_id, spent_on, category);

-- Approval trail: one row per decision (approve / reject / partial / escalate / return).
CREATE TABLE IF NOT EXISTS expense_claim_approvals (
  id                 TEXT PRIMARY KEY,
  user_id            TEXT NOT NULL,
  claim_id           TEXT NOT NULL,
  stage              TEXT NOT NULL,
  level              INTEGER NOT NULL DEFAULT 0,
  approver_user_id   TEXT,
  decision           TEXT NOT NULL,
  comment            TEXT,
  rejected_item_ids  TEXT,
  amount_minor       BIGINT NOT NULL DEFAULT 0,
  created_at         TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX ASYNC IF NOT EXISTS idx_expense_claim_approvals_claim ON expense_claim_approvals (user_id, claim_id, created_at);

-- Reimbursement batches (payouts) — bank transfer, payroll or cash.
CREATE TABLE IF NOT EXISTS expense_reimbursements (
  id           TEXT PRIMARY KEY,
  user_id      TEXT NOT NULL,
  method       TEXT NOT NULL,          -- bank_transfer|payroll|cash
  status       TEXT NOT NULL,          -- scheduled|paid
  currency     TEXT NOT NULL,
  total_minor  BIGINT NOT NULL DEFAULT 0,
  claim_count  INTEGER NOT NULL DEFAULT 0,
  reference    TEXT,
  paid_at      TIMESTAMPTZ,
  created_by   TEXT,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at   TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX ASYNC IF NOT EXISTS idx_expense_reimbursements_user ON expense_reimbursements (user_id, status, created_at);

-- Corporate card statement lines (CSV import) matched against claim items.
CREATE TABLE IF NOT EXISTS expense_card_transactions (
  id               TEXT PRIMARY KEY,
  user_id          TEXT NOT NULL,
  import_batch     TEXT NOT NULL,
  card_last4       TEXT,
  posted_on        DATE NOT NULL,
  merchant         TEXT NOT NULL,
  amount_minor     BIGINT NOT NULL,
  currency         TEXT NOT NULL,
  description      TEXT,
  status           TEXT NOT NULL,      -- unmatched|matched|ignored
  matched_item_id  TEXT,
  match_score      INTEGER,
  dedupe_key       TEXT NOT NULL,
  created_at       TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at       TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX ASYNC IF NOT EXISTS uq_expense_card_transactions_dedupe ON expense_card_transactions (user_id, dedupe_key);

CREATE INDEX ASYNC IF NOT EXISTS idx_expense_card_transactions_status ON expense_card_transactions (user_id, status, posted_on);

-- Line manager of a staff profile (another staff profile id). Claims route to the manager's login first.
ALTER TABLE staff_profiles ADD COLUMN IF NOT EXISTS manager_id TEXT;
