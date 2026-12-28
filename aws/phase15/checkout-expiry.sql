-- When the provider's checkout page opened from a pay link stops taking payment (JSON: which checkout, and when).
-- Kept so a second press of Pay asks for the same expiry, and so gets the same checkout back.
ALTER TABLE payment_links ADD COLUMN IF NOT EXISTS checkout_expiry TEXT;
