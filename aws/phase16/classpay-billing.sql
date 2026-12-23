-- Phase 16: paying for classes online, and automatic billing for rent and tuition. Safe to run twice.

-- A class place that is paid for online. The id is the class booking. The place is held while `awaiting`;
-- if the money does not arrive by hold_expires_at it is given back. The refund terms are copied here when the
-- place is booked, so a later change of the rule does not change what this customer was told.
CREATE TABLE IF NOT EXISTS class_payments (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  session_id TEXT NOT NULL,
  invoice_id TEXT NOT NULL,
  due_minor BIGINT NOT NULL,
  currency TEXT NOT NULL,
  refundable BOOLEAN NOT NULL,
  cutoff_hours INTEGER NOT NULL,
  status TEXT NOT NULL,               -- awaiting|paid|released|cancelled|kept|refunding|refunded|refund_failed
  hold_expires_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ DEFAULT NOW(),
  updated_at TIMESTAMPTZ DEFAULT NOW()
);
CREATE INDEX ASYNC IF NOT EXISTS idx_class_payments_invoice ON class_payments (user_id, invoice_id);
CREATE INDEX ASYNC IF NOT EXISTS idx_class_payments_session ON class_payments (user_id, session_id);
CREATE INDEX ASYNC IF NOT EXISTS idx_class_payments_hold ON class_payments (status, hold_expires_at);

-- Automatic rent invoices per tenancy. NULL or TRUE = on (every tenancy made before this change).
-- auto_bill_from is set when billing is switched back on: nothing due before that day is billed.
ALTER TABLE prop_leases ADD COLUMN IF NOT EXISTS auto_bill BOOLEAN;
ALTER TABLE prop_leases ADD COLUMN IF NOT EXISTS auto_bill_from DATE;

-- Automatic tuition billing for one enrolment in a repeating class. The id is the enrolment.
CREATE TABLE IF NOT EXISTS class_tuition (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  recurrence_id TEXT NOT NULL,
  contact_id TEXT NOT NULL,
  amount_minor BIGINT NOT NULL,
  currency TEXT NOT NULL,
  frequency TEXT NOT NULL,            -- weekly|monthly
  bill_day INTEGER NOT NULL,
  start_date DATE NOT NULL,
  late_fee_kind TEXT NOT NULL,        -- none|fixed|percent
  late_fee_minor BIGINT NOT NULL,
  late_fee_bp INTEGER NOT NULL,
  late_grace_days INTEGER NOT NULL,
  auto_send BOOLEAN NOT NULL,
  status TEXT NOT NULL,               -- on|off
  created_at TIMESTAMPTZ DEFAULT NOW(),
  updated_at TIMESTAMPTZ DEFAULT NOW()
);
CREATE INDEX ASYNC IF NOT EXISTS idx_class_tuition_due ON class_tuition (status, updated_at);
CREATE INDEX ASYNC IF NOT EXISTS idx_class_tuition_series ON class_tuition (user_id, recurrence_id);

-- One row per tuition period and per late fee. The id is made from the class, the customer and the period,
-- so the primary key is what keeps a period from being billed twice.
CREATE TABLE IF NOT EXISTS class_tuition_charges (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  enrolment_id TEXT NOT NULL,
  recurrence_id TEXT NOT NULL,
  contact_id TEXT NOT NULL,
  kind TEXT NOT NULL,                 -- tuition|late_fee
  period_key TEXT NOT NULL,
  period_start DATE,
  period_end DATE,
  due_date DATE NOT NULL,
  description TEXT,
  amount_minor BIGINT NOT NULL,
  currency TEXT NOT NULL,
  status TEXT NOT NULL,               -- scheduled|invoicing|invoiced
  invoice_id TEXT,
  late_fee_checked_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ DEFAULT NOW(),
  updated_at TIMESTAMPTZ DEFAULT NOW()
);
CREATE INDEX ASYNC IF NOT EXISTS idx_class_tuition_charges_person ON class_tuition_charges (user_id, recurrence_id, contact_id);
CREATE INDEX ASYNC IF NOT EXISTS idx_class_tuition_charges_open ON class_tuition_charges (status, due_date);
