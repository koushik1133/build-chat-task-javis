

-- Phase 16: wrong tries are counted on an emailed verification code, which locks after five.
-- Safe to run twice.

ALTER TABLE user_integrations ADD COLUMN IF NOT EXISTS email_verify_attempts INTEGER;
