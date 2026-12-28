-- Phase 15: website enquiries become customers (lead inbox).
--
-- Links an enquiry (site_leads) to the customer record (crm_contacts) it was turned into, so the inbox can show
-- "Customer" with a link to their history and a second click never creates a duplicate. NULL until converted.
-- No foreign key (DSQL): the link is checked in code against crm_contacts.user_id. Idempotent; run each statement alone.

ALTER TABLE site_leads ADD COLUMN IF NOT EXISTS contact_id TEXT;

CREATE INDEX ASYNC IF NOT EXISTS idx_site_leads_contact ON site_leads (user_id, contact_id);
