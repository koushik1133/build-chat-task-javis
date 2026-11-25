-- Day-before booking reminder: the start time a reminder was sent for (a moved booking gets a new one).
ALTER TABLE bookings ADD COLUMN IF NOT EXISTS reminded_for TIMESTAMPTZ;

-- Upcoming bookings across workspaces, soonest first.
CREATE INDEX ASYNC IF NOT EXISTS idx_bookings_status_starts ON bookings (status, starts_at);

-- Rent credited after notice was given in the middle of a billed period.
ALTER TABLE prop_charges ADD COLUMN IF NOT EXISTS credited_minor BIGINT;

-- Refund when a paid hire is cancelled: refunding | refunded | failed | none, what came back, and what the business keeps.
ALTER TABLE hire_bookings ADD COLUMN IF NOT EXISTS refund_status TEXT;

ALTER TABLE hire_bookings ADD COLUMN IF NOT EXISTS refund_minor BIGINT;

ALTER TABLE hire_bookings ADD COLUMN IF NOT EXISTS kept_minor BIGINT;

-- The bank feed transaction a line typed in from a CSV stands for.
ALTER TABLE bank_lines ADD COLUMN IF NOT EXISTS feed_hash TEXT;
