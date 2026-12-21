-- Phase 15: members, classes and rentals.
-- Idempotent. Aurora DSQL compatible: no foreign keys, TEXT ids, JSON stored as TEXT,
-- ADD COLUMN takes only a name and a type (defaults are set in code), one CREATE INDEX ASYNC per statement.
--
--  1. A session pack sold with an invoice can wait for payment before its credits work (hold_until_paid).
--  2. A class can be limited to, or made free or cheaper for, members of chosen plans (class_access_rules);
--     a seat remembers the membership that covered it.
--  3. A customer can be enrolled once for a whole repeating class (class_enrolments); the sessions they were
--     seated in are claimed one row each in class_enrolment_seats so seating twice is impossible.

-- 1. Packs: credits are usable only once the pack's invoice is paid, unless the owner releases them.
--    NULL or FALSE = usable at once (every pack sold before this change); TRUE = waits for payment.
ALTER TABLE session_packs ADD COLUMN IF NOT EXISTS hold_until_paid BOOLEAN;

-- 2. Who may book a class and what a membership gives.
CREATE TABLE IF NOT EXISTS class_access_rules (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  booking_type_id TEXT NOT NULL,
  mode TEXT NOT NULL,                 -- open|members_only|members_free|members_discount
  plan_ids TEXT,                      -- JSON array of membership_plans.id; empty or NULL = any plan
  discount_bp INTEGER,                -- members_discount: basis points off the class price
  updated_by TEXT,
  created_at TIMESTAMPTZ DEFAULT NOW(),
  updated_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE UNIQUE INDEX ASYNC IF NOT EXISTS uq_class_access_rules_type ON class_access_rules (user_id, booking_type_id);

ALTER TABLE class_bookings ADD COLUMN IF NOT EXISTS subscription_id TEXT;

ALTER TABLE class_bookings ADD COLUMN IF NOT EXISTS member_discount_bp INTEGER;

ALTER TABLE class_bookings ADD COLUMN IF NOT EXISTS enrolment_id TEXT;

-- 3. Term or course enrolment on a repeating class (recurrences.kind = 'class').
CREATE TABLE IF NOT EXISTS class_enrolments (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  recurrence_id TEXT NOT NULL,
  contact_id TEXT NOT NULL,
  name TEXT NOT NULL,
  email TEXT,
  phone TEXT,
  from_at TIMESTAMPTZ,                -- NULL = from the first session still to come
  to_at TIMESTAMPTZ,                  -- NULL = to the end of the series
  status TEXT NOT NULL,               -- active|ended
  note TEXT,
  created_by TEXT,
  ended_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ DEFAULT NOW(),
  updated_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE INDEX ASYNC IF NOT EXISTS idx_class_enrolments_recurrence ON class_enrolments (user_id, recurrence_id, status);

CREATE INDEX ASYNC IF NOT EXISTS idx_class_enrolments_contact ON class_enrolments (user_id, contact_id, status);

CREATE TABLE IF NOT EXISTS class_enrolment_seats (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  enrolment_id TEXT NOT NULL,
  session_id TEXT NOT NULL,
  seat_id TEXT,
  created_at TIMESTAMPTZ DEFAULT NOW()
);

-- The claim: one row per (enrolment, session). A second worker's INSERT ... ON CONFLICT DO NOTHING returns no row.
CREATE UNIQUE INDEX ASYNC IF NOT EXISTS uq_class_enrolment_seats ON class_enrolment_seats (enrolment_id, session_id);

CREATE INDEX ASYNC IF NOT EXISTS idx_class_enrolment_seats_session ON class_enrolment_seats (user_id, session_id);
