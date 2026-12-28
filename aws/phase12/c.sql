-- Phase 12 lane C: scheduling 2.0 (resources, staff assignment, classes, waitlist, session packs,
-- recurring appointments) and field service (service jobs, checklists, dispatch).
-- DSQL rules: no FKs, JSON as TEXT, TEXT ids, one statement per block, ASYNC indexes, bare ADD COLUMN.

CREATE TABLE IF NOT EXISTS resources (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  kind TEXT NOT NULL,                 -- room|equipment|vehicle|other
  name TEXT NOT NULL,
  location_id TEXT,                   -- inventory_locations.id (optional; a vehicle's van stock lives here)
  capacity INTEGER NOT NULL,
  active BOOLEAN NOT NULL,
  created_at TIMESTAMPTZ NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL
);

CREATE INDEX ASYNC IF NOT EXISTS idx_resources_user ON resources (user_id, active, name);

CREATE TABLE IF NOT EXISTS booking_type_resources (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  booking_type_id TEXT NOT NULL,
  resource_id TEXT NOT NULL,
  required BOOLEAN NOT NULL,
  created_at TIMESTAMPTZ NOT NULL
);

CREATE UNIQUE INDEX ASYNC IF NOT EXISTS uq_booking_type_resources ON booking_type_resources (user_id, booking_type_id, resource_id);

ALTER TABLE booking_types ADD COLUMN IF NOT EXISTS staff_mode TEXT;

ALTER TABLE booking_types ADD COLUMN IF NOT EXISTS staff_ids TEXT;

ALTER TABLE booking_types ADD COLUMN IF NOT EXISTS capacity INTEGER;

ALTER TABLE booking_types ADD COLUMN IF NOT EXISTS deposit_minor INTEGER;

ALTER TABLE booking_types ADD COLUMN IF NOT EXISTS requires_payment BOOLEAN;

ALTER TABLE booking_types ADD COLUMN IF NOT EXISTS no_show_fee_minor INTEGER;

ALTER TABLE bookings ADD COLUMN IF NOT EXISTS staff_id TEXT;

ALTER TABLE bookings ADD COLUMN IF NOT EXISTS series_id TEXT;

CREATE INDEX ASYNC IF NOT EXISTS idx_bookings_staff ON bookings (user_id, staff_id, starts_at);

CREATE INDEX ASYNC IF NOT EXISTS idx_bookings_series ON bookings (user_id, series_id, starts_at);

-- A resource held for a time window by a booking, class session or service job.
CREATE TABLE IF NOT EXISTS resource_allocations (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  resource_id TEXT NOT NULL,
  ref_kind TEXT NOT NULL,             -- booking|session|job
  ref_id TEXT NOT NULL,
  starts_at TIMESTAMPTZ NOT NULL,
  ends_at TIMESTAMPTZ NOT NULL,
  created_at TIMESTAMPTZ NOT NULL
);

CREATE INDEX ASYNC IF NOT EXISTS idx_resource_allocations_window ON resource_allocations (user_id, resource_id, starts_at);

CREATE INDEX ASYNC IF NOT EXISTS idx_resource_allocations_ref ON resource_allocations (user_id, ref_kind, ref_id);

-- Weekly / fortnightly / monthly rule for class timetables and one customer's appointment series.
CREATE TABLE IF NOT EXISTS recurrences (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  kind TEXT NOT NULL,                 -- class|appointment
  booking_type_id TEXT,
  contact_id TEXT,
  freq TEXT NOT NULL,                 -- weekly|fortnightly|monthly
  weekdays TEXT NOT NULL,             -- JSON array of 0-6 (Sunday = 0)
  start_date TEXT NOT NULL,           -- YYYY-MM-DD in timezone
  start_minute INTEGER NOT NULL,      -- minutes from local midnight
  duration_minutes INTEGER NOT NULL,
  until_date TEXT,
  occurrence_count INTEGER,
  timezone TEXT NOT NULL,
  staff_id TEXT,
  resource_id TEXT,
  capacity INTEGER,
  status TEXT NOT NULL,               -- active|cancelled
  created_at TIMESTAMPTZ NOT NULL
);

CREATE INDEX ASYNC IF NOT EXISTS idx_recurrences_user ON recurrences (user_id, kind, created_at);

CREATE TABLE IF NOT EXISTS class_sessions (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  booking_type_id TEXT NOT NULL,
  starts_at TIMESTAMPTZ NOT NULL,
  ends_at TIMESTAMPTZ NOT NULL,
  staff_id TEXT,
  resource_id TEXT,
  capacity INTEGER NOT NULL,
  booked_count INTEGER NOT NULL,
  waitlist_count INTEGER NOT NULL,
  status TEXT NOT NULL,               -- scheduled|cancelled|completed
  recurrence_id TEXT,
  reminder_sent_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL
);

CREATE INDEX ASYNC IF NOT EXISTS idx_class_sessions_user_start ON class_sessions (user_id, starts_at);

CREATE INDEX ASYNC IF NOT EXISTS idx_class_sessions_type ON class_sessions (user_id, booking_type_id, starts_at);

CREATE INDEX ASYNC IF NOT EXISTS idx_class_sessions_status_start ON class_sessions (status, starts_at);

-- One seat in a class session.
CREATE TABLE IF NOT EXISTS class_bookings (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  session_id TEXT NOT NULL,
  contact_id TEXT,
  name TEXT NOT NULL,
  email TEXT,
  phone TEXT,
  status TEXT NOT NULL,               -- booked|cancelled|attended|no_show
  pack_id TEXT,                       -- session_packs.id when a credit paid for the seat
  cancel_token_hash TEXT,
  source TEXT NOT NULL,               -- manual|public|agent|waitlist
  checked_in_at TIMESTAMPTZ,
  fee_invoice_id TEXT,
  created_at TIMESTAMPTZ NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL
);

CREATE INDEX ASYNC IF NOT EXISTS idx_class_bookings_session ON class_bookings (user_id, session_id, status);

CREATE INDEX ASYNC IF NOT EXISTS idx_class_bookings_contact ON class_bookings (user_id, contact_id, created_at);

CREATE INDEX ASYNC IF NOT EXISTS idx_class_bookings_cancel ON class_bookings (cancel_token_hash);

CREATE TABLE IF NOT EXISTS waitlist_entries (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  session_id TEXT,
  booking_type_id TEXT,
  window_from TIMESTAMPTZ,
  window_to TIMESTAMPTZ,
  contact_id TEXT,
  name TEXT NOT NULL,
  email TEXT,
  phone TEXT,
  position INTEGER NOT NULL,
  status TEXT NOT NULL,               -- waiting|offered|claimed|expired|cancelled
  offer_expires_at TIMESTAMPTZ,
  token_hash TEXT,
  created_at TIMESTAMPTZ NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL
);

CREATE INDEX ASYNC IF NOT EXISTS idx_waitlist_session ON waitlist_entries (user_id, session_id, status, position);

CREATE INDEX ASYNC IF NOT EXISTS idx_waitlist_token ON waitlist_entries (token_hash);

CREATE INDEX ASYNC IF NOT EXISTS idx_waitlist_offer_expiry ON waitlist_entries (status, offer_expires_at);

CREATE TABLE IF NOT EXISTS session_packs (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  contact_id TEXT NOT NULL,
  booking_type_id TEXT,               -- NULL = any class / booking type
  name TEXT NOT NULL,
  total INTEGER NOT NULL,
  remaining INTEGER NOT NULL,
  expires_at TIMESTAMPTZ,
  invoice_id TEXT,
  product_id TEXT,
  created_at TIMESTAMPTZ NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL
);

CREATE INDEX ASYNC IF NOT EXISTS idx_session_packs_contact ON session_packs (user_id, contact_id, created_at);

CREATE TABLE IF NOT EXISTS job_checklist_templates (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  name TEXT NOT NULL,
  items TEXT NOT NULL,                -- JSON array of { label, required }
  active BOOLEAN NOT NULL,
  created_at TIMESTAMPTZ NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL
);

CREATE INDEX ASYNC IF NOT EXISTS idx_job_checklist_templates_user ON job_checklist_templates (user_id, name);

CREATE TABLE IF NOT EXISTS service_jobs (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  number TEXT NOT NULL,               -- JOB-000001
  contact_id TEXT,
  site_address TEXT,                  -- JSON { line1, line2, city, state, postal_code, country }
  lat DOUBLE PRECISION,
  lng DOUBLE PRECISION,
  record_id TEXT,
  project_id TEXT,
  booking_id TEXT,
  quote_id TEXT,
  ticket_id TEXT,
  title TEXT NOT NULL,
  description TEXT,
  priority TEXT NOT NULL,             -- low|normal|high|urgent
  status TEXT NOT NULL,               -- unscheduled|scheduled|en_route|on_site|completed|cancelled|invoiced
  scheduled_start TIMESTAMPTZ,
  scheduled_end TIMESTAMPTZ,
  assigned_staff_ids TEXT NOT NULL,   -- JSON array of staff_profiles.id
  resource_id TEXT,                   -- vehicle; parts are consumed from its location
  route_order INTEGER,
  checklist TEXT NOT NULL,            -- JSON array of { id, label, required, done, notes, photo_ids }
  parts TEXT NOT NULL,                -- JSON array of { product_id, qty }
  labour_minutes INTEGER NOT NULL,
  customer_signature TEXT,            -- JSON { name, svg_path, signed_at, ip, typed }
  en_route_at TIMESTAMPTZ,
  on_site_at TIMESTAMPTZ,
  completed_at TIMESTAMPTZ,
  cancelled_at TIMESTAMPTZ,
  invoice_id TEXT,
  report_attachment_id TEXT,
  reminder_sent_at TIMESTAMPTZ,
  created_by TEXT,
  created_at TIMESTAMPTZ NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL
);

CREATE INDEX ASYNC IF NOT EXISTS idx_service_jobs_user_created ON service_jobs (user_id, created_at, id);

CREATE INDEX ASYNC IF NOT EXISTS idx_service_jobs_user_status ON service_jobs (user_id, status, scheduled_start);

CREATE INDEX ASYNC IF NOT EXISTS idx_service_jobs_schedule ON service_jobs (status, scheduled_start);

CREATE UNIQUE INDEX ASYNC IF NOT EXISTS uq_service_jobs_number ON service_jobs (user_id, number);

-- Timeline of a job (status changes with timestamps, notes, assignments).
CREATE TABLE IF NOT EXISTS service_job_events (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  job_id TEXT NOT NULL,
  kind TEXT NOT NULL,                 -- created|scheduled|assigned|status|note|checklist|parts|signature|invoiced|report
  note TEXT,
  actor TEXT,
  data TEXT,
  created_at TIMESTAMPTZ NOT NULL
);

CREATE INDEX ASYNC IF NOT EXISTS idx_service_job_events_job ON service_job_events (user_id, job_id, created_at);
