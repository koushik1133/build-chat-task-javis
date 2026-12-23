
-- Phase 16: product options (size, colour and so on). Safe to run twice.
-- A product with options keeps its choices in `options`. Each combination is a product of its own that points at it
-- through `parent_id` and records its choices in `option_values`, so its price, barcode and stock are its own.
ALTER TABLE products ADD COLUMN IF NOT EXISTS parent_id TEXT;
ALTER TABLE products ADD COLUMN IF NOT EXISTS options TEXT;
ALTER TABLE products ADD COLUMN IF NOT EXISTS option_values TEXT;
CREATE INDEX ASYNC IF NOT EXISTS idx_products_user_parent ON products (user_id, parent_id);
