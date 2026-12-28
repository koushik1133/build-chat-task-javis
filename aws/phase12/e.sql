-- Phase 12 · Lane E — globalization (contact language, signed-document locale)

-- Preferred language of a contact (supported UI locale code: en, es, hi, fr, de, pt, ar, id, ja, zh).
-- Drives the language of emails/SMS/PDFs sent to them and of their public pages. NULL = org default.
ALTER TABLE crm_contacts ADD COLUMN IF NOT EXISTS language TEXT;

-- Locale the quote PDF was rendered in when it was accepted, so the fingerprinted
-- document can be re-rendered byte-for-byte later. NULL = en (all earlier acceptances).
ALTER TABLE quote_acceptances ADD COLUMN IF NOT EXISTS doc_locale TEXT;
