-- Shop, stock and purchasing (Phase 15). Aurora DSQL compatible: no foreign keys, TEXT ids, JSON as TEXT,
-- ADD COLUMN takes only a name and a type (defaults are set in code), one index per statement, ASYNC indexes.
-- Idempotent: safe to run twice. The lead merges this file into aws/migrations.sql.
--
-- supplier_debit_notes   goods returned to a supplier from a received purchase order, and the credit that lowers what
--                        is owed. items is a JSON array of lines {product_id, description, qty, unit_minor,
--                        tax_rate_bp, tax_rate_id?}; the totals are minor units in the purchase order's currency.
--                        applied_minor is how much of total_minor has been taken off a bill (bill_id); the rest is
--                        credit still held with the supplier and is applied to the order's bill when one exists.
--                        request_key makes a double click or a retry return the note already made.
-- supplier_bills.credited_minor   debit notes applied to the bill: outstanding = total - paid - credited. NULL = 0.
-- purchase_orders.closed_short_at / closed_short_note   the order was closed with part of it never delivered
--                        (status becomes received so nothing more can be received against it). NULL = not closed short.
-- idx_orders_status_created, idx_invoices_status_sent   the abandoned-checkout sweep and the credit-sale stock sweep
--                        look across all workspaces by status and time.

CREATE TABLE IF NOT EXISTS supplier_debit_notes (
  id                 TEXT PRIMARY KEY,
  user_id            TEXT NOT NULL,
  supplier_id        TEXT NOT NULL,
  purchase_order_id  TEXT NOT NULL,
  bill_id            TEXT,
  number             TEXT NOT NULL,
  status             TEXT NOT NULL DEFAULT 'issued',
  reason             TEXT,
  items              TEXT NOT NULL DEFAULT '[]',
  subtotal_minor     BIGINT NOT NULL DEFAULT 0,
  tax_minor          BIGINT NOT NULL DEFAULT 0,
  total_minor        BIGINT NOT NULL DEFAULT 0,
  applied_minor      BIGINT NOT NULL DEFAULT 0,
  currency           TEXT NOT NULL,
  location_id        TEXT,
  request_key        TEXT,
  created_by         TEXT,
  created_at         TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at         TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX ASYNC IF NOT EXISTS idx_debit_notes_po ON supplier_debit_notes (user_id, purchase_order_id);

CREATE INDEX ASYNC IF NOT EXISTS idx_debit_notes_supplier ON supplier_debit_notes (user_id, supplier_id, created_at);

CREATE UNIQUE INDEX ASYNC IF NOT EXISTS uq_debit_notes_request ON supplier_debit_notes (user_id, request_key);

ALTER TABLE supplier_bills ADD COLUMN IF NOT EXISTS credited_minor BIGINT;

ALTER TABLE purchase_orders ADD COLUMN IF NOT EXISTS closed_short_at TIMESTAMPTZ;

ALTER TABLE purchase_orders ADD COLUMN IF NOT EXISTS closed_short_note TEXT;

CREATE INDEX ASYNC IF NOT EXISTS idx_orders_status_created ON orders (status, created_at);

CREATE INDEX ASYNC IF NOT EXISTS idx_invoices_status_sent ON invoices (status, sent_at);
