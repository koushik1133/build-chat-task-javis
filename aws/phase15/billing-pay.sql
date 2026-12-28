-- Getting paid and billing (Phase 15). Aurora DSQL compatible: no foreign keys, TEXT ids, JSON as TEXT,
-- ADD COLUMN takes only a name and a type (defaults are set in code). Idempotent: safe to run twice.
-- The lead merges this file into aws/migrations.sql.
--
-- invoice_payments.method            the way a payment taken outside the payment provider was made, as the person
--                                    picked it: cash, bank_transfer, cheque, card_machine, upi or other. The
--                                    `provider` column keeps the books' view (cash, bank or manual), so the money
--                                    lands in the bank account and a refund is handed back by hand.
-- invoice_payments.reference         what the person typed with it (cheque number, bank reference). Display only;
--                                    the double click guard is `provider_ref`.
-- invoice_payments.receipt_sent_at   when the receipt email was queued. Claimed with a conditional UPDATE
--                                    (... WHERE receipt_sent_at IS NULL) so a repeated provider event or a double
--                                    click sends one receipt. NULL = none sent.
-- crm_contacts.receipt_emails_opt_out  TRUE = never email this customer a payment receipt. NULL = receipts go out.
--
-- Every code path that reads these columns falls back to the old column list until this has been applied.

ALTER TABLE invoice_payments ADD COLUMN IF NOT EXISTS method TEXT;

ALTER TABLE invoice_payments ADD COLUMN IF NOT EXISTS reference TEXT;

ALTER TABLE invoice_payments ADD COLUMN IF NOT EXISTS receipt_sent_at TIMESTAMPTZ;

ALTER TABLE crm_contacts ADD COLUMN IF NOT EXISTS receipt_emails_opt_out BOOLEAN;
