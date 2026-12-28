-- Phase 14, security: account security, time clock and bank feeds, money and access review findings.

-- Account security: two step sign in, sessions and devices, step up, org policy. In the account_* tables user_id is the
-- person's own auth id (never an org); org_security_policies and two_step_reset_requests key on the org data id.

-- Mirror of the person's second factor plus the shared guess counter for codes.
CREATE TABLE IF NOT EXISTS account_security (
  user_id              TEXT PRIMARY KEY,
  two_step_enabled_at  TIMESTAMPTZ,
  failed_count         INTEGER NOT NULL DEFAULT 0,
  window_start         TIMESTAMPTZ,
  updated_at           TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS account_recovery_codes (
  id          TEXT PRIMARY KEY,
  user_id     TEXT NOT NULL,
  code_hash   TEXT NOT NULL,
  used_at     TIMESTAMPTZ,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX ASYNC IF NOT EXISTS uq_account_recovery_codes ON account_recovery_codes (user_id, code_hash);

-- One row per sign in. session_id is the auth provider's session id (an id, not a credential).
CREATE TABLE IF NOT EXISTS account_sessions (
  session_id      TEXT PRIMARY KEY,
  user_id         TEXT NOT NULL,
  device_id       TEXT,
  label           TEXT,
  ip_prefix       TEXT,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  last_seen_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  revoked_at      TIMESTAMPTZ,
  recovery_until  TIMESTAMPTZ,
  step_up_until   TIMESTAMPTZ
);

CREATE INDEX ASYNC IF NOT EXISTS idx_account_sessions_user ON account_sessions (user_id, last_seen_at);

-- Devices this person has signed in from. id = hash(user, device cookie).
CREATE TABLE IF NOT EXISTS account_devices (
  id             TEXT PRIMARY KEY,
  user_id        TEXT NOT NULL,
  label          TEXT,
  first_seen_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  last_seen_at   TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX ASYNC IF NOT EXISTS idx_account_devices_user ON account_devices (user_id);

-- Emailed confirmation codes (hash only), one live code per session.
CREATE TABLE IF NOT EXISTS account_step_up_codes (
  session_id  TEXT PRIMARY KEY,
  user_id     TEXT NOT NULL,
  code_hash   TEXT NOT NULL,
  attempts    INTEGER NOT NULL DEFAULT 0,
  expires_at  TIMESTAMPTZ NOT NULL,
  used_at     TIMESTAMPTZ,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS org_security_policies (
  user_id           TEXT PRIMARY KEY,
  require_two_step  BOOLEAN NOT NULL DEFAULT FALSE,
  grace_until       TIMESTAMPTZ,
  accept_sso        BOOLEAN NOT NULL DEFAULT FALSE,
  updated_by        TEXT,
  updated_at        TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- A person who lost their second factor asks one workspace for help after proving the first factor.
CREATE TABLE IF NOT EXISTS two_step_reset_requests (
  id              TEXT PRIMARY KEY,
  user_id         TEXT NOT NULL,
  member_user_id  TEXT NOT NULL,
  member_email    TEXT,
  status          TEXT NOT NULL DEFAULT 'pending',
  expires_at      TIMESTAMPTZ NOT NULL,
  decided_by      TEXT,
  decided_at      TIMESTAMPTZ,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX ASYNC IF NOT EXISTS idx_two_step_reset_requests_org ON two_step_reset_requests (user_id, status);

CREATE INDEX ASYNC IF NOT EXISTS idx_two_step_reset_requests_member ON two_step_reset_requests (member_user_id, status);

-- Time clock, pay runs and bank feeds. DSQL rules: no FKs, no triggers, JSON as TEXT, CREATE INDEX ASYNC, no DEFAULT on ADD COLUMN.

-- One row per org: how people may clock in. `pay_seq` is bumped inside pay run approval so two overlapping runs cannot both be approved.
CREATE TABLE IF NOT EXISTS time_clock_settings (
  user_id            TEXT PRIMARY KEY,
  crew_pin_required  BOOLEAN NOT NULL DEFAULT FALSE,
  location_mode      TEXT NOT NULL DEFAULT 'off',        -- off|flag|require
  location_notice    TEXT,
  sites              TEXT NOT NULL DEFAULT '[]',         -- JSON [{label, lat, lng, radius_m}]
  paid_breaks        BOOLEAN NOT NULL DEFAULT FALSE,
  max_shift_hours    INTEGER NOT NULL DEFAULT 16,
  pay_seq            BIGINT NOT NULL DEFAULT 0,
  updated_at         TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Shared clock-in devices. Only the sha256 of the link token is stored.
CREATE TABLE IF NOT EXISTS time_clock_kiosks (
  id            TEXT PRIMARY KEY,
  user_id       TEXT NOT NULL,
  name          TEXT NOT NULL,
  site_label    TEXT,
  token_hash    TEXT NOT NULL,
  created_by    TEXT,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  last_seen_at  TIMESTAMPTZ,
  revoked_at    TIMESTAMPTZ
);

CREATE UNIQUE INDEX ASYNC IF NOT EXISTS uq_time_clock_kiosks_token ON time_clock_kiosks (token_hash);

CREATE INDEX ASYNC IF NOT EXISTS idx_time_clock_kiosks_user ON time_clock_kiosks (user_id, created_at);

-- Clock PINs (salted scrypt). id = staff profile id.
CREATE TABLE IF NOT EXISTS time_clock_pins (
  id            TEXT PRIMARY KEY,
  user_id       TEXT NOT NULL,
  pin_hash      TEXT NOT NULL,
  failed        INTEGER NOT NULL DEFAULT 0,
  locked_until  TIMESTAMPTZ,
  set_by        TEXT,
  updated_at    TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX ASYNC IF NOT EXISTS idx_time_clock_pins_user ON time_clock_pins (user_id);

-- Claim row per person: attendance_id is set while the person is on the clock. id = <data id>|<staff id>.
CREATE TABLE IF NOT EXISTS time_clock_open (
  id             TEXT PRIMARY KEY,
  user_id        TEXT NOT NULL,
  staff_id       TEXT NOT NULL,
  attendance_id  TEXT,
  updated_at     TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX ASYNC IF NOT EXISTS idx_time_clock_open_user ON time_clock_open (user_id);

CREATE TABLE IF NOT EXISTS attendance_breaks (
  id             TEXT PRIMARY KEY,
  user_id        TEXT NOT NULL,
  attendance_id  TEXT NOT NULL,
  staff_id       TEXT NOT NULL,
  started_at     TIMESTAMPTZ NOT NULL,
  ended_at       TIMESTAMPTZ,
  minutes        INTEGER,
  paid           BOOLEAN NOT NULL DEFAULT FALSE,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX ASYNC IF NOT EXISTS idx_attendance_breaks_att ON attendance_breaks (user_id, attendance_id);

-- Location consent per person and notice version. Coordinates are never stored.
CREATE TABLE IF NOT EXISTS time_clock_consents (
  id              TEXT PRIMARY KEY,
  user_id         TEXT NOT NULL,
  staff_id        TEXT NOT NULL,
  notice_hash     TEXT NOT NULL,
  agreed_at       TIMESTAMPTZ NOT NULL,
  withdrawn_at    TIMESTAMPTZ,
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX ASYNC IF NOT EXISTS idx_time_clock_consents_user ON time_clock_consents (user_id, staff_id);

-- Missed punch fixes: asked for by the worker, decided by a manager.
CREATE TABLE IF NOT EXISTS attendance_fixes (
  id              TEXT PRIMARY KEY,
  user_id         TEXT NOT NULL,
  staff_id        TEXT NOT NULL,
  attendance_id   TEXT,
  clock_in        TIMESTAMPTZ,
  clock_out       TIMESTAMPTZ,
  break_minutes   INTEGER,
  reason          TEXT NOT NULL,
  status          TEXT NOT NULL DEFAULT 'pending',       -- pending|approved|rejected
  source          TEXT NOT NULL DEFAULT 'manual',        -- crew|kiosk|self|manual
  requested_by    TEXT,
  before          TEXT,                                  -- JSON of the row before the fix
  decided_by      TEXT,
  decided_at      TIMESTAMPTZ,
  decision_note   TEXT,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX ASYNC IF NOT EXISTS idx_attendance_fixes_user ON attendance_fixes (user_id, status, created_at);

CREATE INDEX ASYNC IF NOT EXISTS idx_attendance_fixes_staff ON attendance_fixes (user_id, staff_id, created_at);

ALTER TABLE attendance ADD COLUMN IF NOT EXISTS open_break_id TEXT;

ALTER TABLE attendance ADD COLUMN IF NOT EXISTS kiosk_id TEXT;

ALTER TABLE attendance ADD COLUMN IF NOT EXISTS in_location TEXT;

ALTER TABLE attendance ADD COLUMN IF NOT EXISTS out_location TEXT;

ALTER TABLE attendance ADD COLUMN IF NOT EXISTS missed_flagged_at TIMESTAMPTZ;

-- Pay runs: a frozen copy of the payroll export. Gross pay records only, no tax or deduction maths.
CREATE TABLE IF NOT EXISTS pay_runs (
  id            TEXT PRIMARY KEY,
  user_id       TEXT NOT NULL,
  number        INTEGER NOT NULL,
  period_from   DATE NOT NULL,
  period_to     DATE NOT NULL,
  pay_date      DATE,
  timezone      TEXT NOT NULL,
  status        TEXT NOT NULL DEFAULT 'draft',           -- draft|approved
  totals        TEXT NOT NULL DEFAULT '{}',              -- JSON {currency: gross_minor}
  note          TEXT,
  created_by    TEXT,
  approved_by   TEXT,
  approved_at   TIMESTAMPTZ,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at    TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX ASYNC IF NOT EXISTS idx_pay_runs_user ON pay_runs (user_id, status, period_from);

CREATE TABLE IF NOT EXISTS pay_run_lines (
  id                  TEXT PRIMARY KEY,
  user_id             TEXT NOT NULL,
  run_id              TEXT NOT NULL,
  staff_id            TEXT NOT NULL,
  display_name        TEXT NOT NULL,
  role_title          TEXT,
  employment_type     TEXT,
  currency            TEXT NOT NULL,
  hourly_rate_minor   BIGINT NOT NULL DEFAULT 0,
  regular_hours       TEXT NOT NULL DEFAULT '0',
  overtime_hours      TEXT NOT NULL DEFAULT '0',
  paid_leave_hours    TEXT NOT NULL DEFAULT '0',
  unpaid_leave_hours  TEXT NOT NULL DEFAULT '0',
  gross_minor         BIGINT NOT NULL DEFAULT 0,
  reimbursement_minor BIGINT NOT NULL DEFAULT 0,
  created_at          TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX ASYNC IF NOT EXISTS uq_pay_run_lines_staff ON pay_run_lines (run_id, staff_id);

CREATE INDEX ASYNC IF NOT EXISTS idx_pay_run_lines_staff ON pay_run_lines (user_id, staff_id, created_at);

-- Bank feeds: one login at a bank (token encrypted at rest) and the accounts behind it.
CREATE TABLE IF NOT EXISTS bank_feed_links (
  id                TEXT PRIMARY KEY,
  user_id           TEXT NOT NULL,
  provider          TEXT NOT NULL,
  institution_name  TEXT NOT NULL,
  token_enc         TEXT,
  status            TEXT NOT NULL DEFAULT 'active',      -- active|reauth|disconnected
  last_error        TEXT,
  created_by        TEXT,
  created_at        TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at        TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX ASYNC IF NOT EXISTS idx_bank_feed_links_user ON bank_feed_links (user_id, status);

CREATE TABLE IF NOT EXISTS bank_feed_accounts (
  id              TEXT PRIMARY KEY,
  user_id         TEXT NOT NULL,
  link_id         TEXT NOT NULL,
  external_id     TEXT NOT NULL,
  name            TEXT NOT NULL,
  mask            TEXT,
  currency        TEXT NOT NULL,
  account_id      TEXT,                                  -- ledger account the lines go to
  active_key      TEXT,                                  -- <ledger account id> while mapped, NULL otherwise
  start_date      DATE,
  auto_match      BOOLEAN NOT NULL DEFAULT TRUE,
  cursor          TEXT,
  status          TEXT NOT NULL DEFAULT 'unmapped',      -- unmapped|active|paused|disconnected
  lease_until     TIMESTAMPTZ,
  next_sync_at    TIMESTAMPTZ,
  last_synced_at  TIMESTAMPTZ,
  last_error      TEXT,
  failures        INTEGER NOT NULL DEFAULT 0,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX ASYNC IF NOT EXISTS uq_bank_feed_accounts_active ON bank_feed_accounts (user_id, active_key);

CREATE UNIQUE INDEX ASYNC IF NOT EXISTS uq_bank_feed_accounts_ext ON bank_feed_accounts (link_id, external_id);

CREATE INDEX ASYNC IF NOT EXISTS idx_bank_feed_accounts_due ON bank_feed_accounts (status, next_sync_at);

ALTER TABLE bank_statements ADD COLUMN IF NOT EXISTS feed_account_id TEXT;

ALTER TABLE bank_statements ADD COLUMN IF NOT EXISTS feed_month TEXT;

-- Phase 14 security review: money findings.
-- amount_scale: NULL = written before amounts were stored in each currency's own minor units (hundredths);
-- otherwise the number of minor digits the row's amounts use (0, 2 or 3).
ALTER TABLE fund_campaigns ADD COLUMN IF NOT EXISTS amount_scale INTEGER;

ALTER TABLE fund_matches ADD COLUMN IF NOT EXISTS amount_scale INTEGER;

ALTER TABLE fund_pledges ADD COLUMN IF NOT EXISTS amount_scale INTEGER;

ALTER TABLE fund_donations ADD COLUMN IF NOT EXISTS amount_scale INTEGER;

ALTER TABLE fund_settings ADD COLUMN IF NOT EXISTS amount_scale INTEGER;

ALTER TABLE job_postings ADD COLUMN IF NOT EXISTS amount_scale INTEGER;

ALTER TABLE job_offers ADD COLUMN IF NOT EXISTS amount_scale INTEGER;

ALTER TABLE expense_claims ADD COLUMN IF NOT EXISTS amount_scale INTEGER;

ALTER TABLE expense_reimbursements ADD COLUMN IF NOT EXISTS amount_scale INTEGER;

ALTER TABLE expense_card_transactions ADD COLUMN IF NOT EXISTS amount_scale INTEGER;

ALTER TABLE expense_policies ADD COLUMN IF NOT EXISTS amount_scale INTEGER;

-- Which claim line an expense came from: decides whether the books credit the bank or the employee.
ALTER TABLE expenses ADD COLUMN IF NOT EXISTS claim_item_id TEXT;

CREATE INDEX ASYNC IF NOT EXISTS idx_expense_claim_items_expense ON expense_claim_items (user_id, expense_id);

-- Phase 14 security: access findings (class booking confirmation, careers details, ticket hold caps).

-- Emailed confirmation of a public class booking. kind 'seat' books a pay-first seat, 'credit' puts a credit on a seat already booked.
CREATE TABLE IF NOT EXISTS class_confirmations (
  id            TEXT PRIMARY KEY,
  user_id       TEXT NOT NULL,
  session_id    TEXT NOT NULL,
  kind          TEXT NOT NULL,
  seat_id       TEXT,
  name          TEXT NOT NULL,
  email         TEXT NOT NULL,
  phone         TEXT,
  marketing     BOOLEAN,
  token_hash    TEXT NOT NULL,
  status        TEXT NOT NULL,
  expires_at    TIMESTAMPTZ NOT NULL,
  confirmed_at  TIMESTAMPTZ,
  created_at    TIMESTAMPTZ NOT NULL
);

CREATE UNIQUE INDEX ASYNC IF NOT EXISTS uq_class_confirmations_token ON class_confirmations (token_hash);

CREATE INDEX ASYNC IF NOT EXISTS idx_class_confirmations_owner ON class_confirmations (user_id, expires_at);

CREATE INDEX ASYNC IF NOT EXISTS idx_class_confirmations_email ON class_confirmations (user_id, email);

-- What a public applicant typed when it differs from the candidate on file (JSON, unverified).
ALTER TABLE job_applications ADD COLUMN IF NOT EXISTS submitted_details TEXT;

-- Hash of (workspace, event, client address) that took the hold.
ALTER TABLE ticket_holds ADD COLUMN IF NOT EXISTS client_key TEXT;

CREATE INDEX ASYNC IF NOT EXISTS idx_ticket_holds_client ON ticket_holds (client_key, status);

-- One row per client and event: every hold writes it, so two holds by one client can never count past each other.
CREATE TABLE IF NOT EXISTS ticket_hold_clients (
  id          TEXT PRIMARY KEY,
  user_id     TEXT NOT NULL,
  event_id    TEXT NOT NULL,
  touched_at  TIMESTAMPTZ NOT NULL
);

CREATE INDEX ASYNC IF NOT EXISTS idx_ticket_hold_clients_owner ON ticket_hold_clients (user_id, touched_at);
