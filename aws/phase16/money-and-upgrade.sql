-- Phase 16: money fixes and the upgrade of an older database. Safe to run twice.

-- Columns an older database is missing. These plain forms replace earlier statements that carried a default,
-- which the database engine does not accept when a column is added to a table that already exists.
ALTER TABLE site_leads ADD COLUMN IF NOT EXISTS status TEXT;
ALTER TABLE user_integrations ADD COLUMN IF NOT EXISTS whatsapp_provider TEXT;
ALTER TABLE user_integrations ADD COLUMN IF NOT EXISTS messaging_auto_reply BOOLEAN;
ALTER TABLE ai_budgets ADD COLUMN IF NOT EXISTS credits_enforced BOOLEAN;
ALTER TABLE organizations ADD COLUMN IF NOT EXISTS kind TEXT;

-- The older tool could not add the enquiry status column on the hosted service, yet recorded its index as made.
-- Naming the schema gives this statement its own record, so the index is built where it is missing.
CREATE INDEX ASYNC IF NOT EXISTS idx_site_leads_status ON public.site_leads (status);

-- Website enquiries saved before the status column existed are new ones.
UPDATE site_leads SET status = 'new' WHERE id IN (SELECT id FROM site_leads WHERE status IS NULL LIMIT 3000);

-- The part of a payment given back as store credit (it is counted in refunded_minor as well).
ALTER TABLE invoice_payments ADD COLUMN IF NOT EXISTS store_credit_minor BIGINT;

-- When a membership changed how often it is billed, its billing dates are counted from this moment.
ALTER TABLE customer_subscriptions ADD COLUMN IF NOT EXISTS billing_anchor_at TIMESTAMPTZ;

-- A plan payment that was taken but changed nothing, kept so it can be refunded or applied.
ALTER TABLE plan_invoices ADD COLUMN IF NOT EXISTS unapplied_reason TEXT;
ALTER TABLE plan_invoices ADD COLUMN IF NOT EXISTS unapplied_at TIMESTAMPTZ;

-- Only online orders placed with this set are cancelled for not being paid in time. Orders placed before it
-- existed are left for the shop to check, because some of them were paid outside the app.
ALTER TABLE orders ADD COLUMN IF NOT EXISTS auto_expire BOOLEAN;

-- Appointments whose jobs are already finished are finished too. Nothing is billed by this.
UPDATE bookings SET status = 'completed', updated_at = NOW()
 WHERE id IN (
   SELECT b.id FROM bookings b
    WHERE b.status = 'confirmed'
      AND EXISTS (SELECT 1 FROM service_jobs j WHERE j.booking_id = b.id AND j.user_id = b.user_id AND j.status IN ('completed', 'invoiced'))
      AND NOT EXISTS (SELECT 1 FROM service_jobs o WHERE o.booking_id = b.id AND o.user_id = b.user_id AND o.status NOT IN ('completed', 'invoiced', 'cancelled'))
    LIMIT 3000
 );
