-- Jobs and appointments (Phase 15). Aurora DSQL compatible: no foreign keys, TEXT ids, JSON as TEXT,
-- ADD COLUMN takes only a name and a type (defaults are set in code). Idempotent: safe to run twice.
-- The lead merges this file into aws/migrations.sql.
--
-- bookings.invoice_id    the invoice raised for the finished appointment. Claimed with a conditional
--                        UPDATE (... WHERE invoice_id IS NULL, or = the voided one) so one appointment
--                        is never billed twice. NULL = not invoiced yet.
-- bookings.site_address  where a home-visit appointment happens, JSON text
--                        {line1, line2, city, state, postal_code, country}. Becomes the job's site address.
-- booking_types.home_visit  TRUE when the public booking page must ask the customer for an address.

ALTER TABLE bookings ADD COLUMN IF NOT EXISTS invoice_id TEXT;

ALTER TABLE bookings ADD COLUMN IF NOT EXISTS site_address TEXT;

ALTER TABLE booking_types ADD COLUMN IF NOT EXISTS home_visit BOOLEAN;
