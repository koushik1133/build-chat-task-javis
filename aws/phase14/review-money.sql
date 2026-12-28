-- Money review: webhook events that died half way are run again, and table deposits larger than the bill go back.

ALTER TABLE payment_events ADD COLUMN IF NOT EXISTS state TEXT;

CREATE TABLE IF NOT EXISTS rest_deposit_returns (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  reservation_id TEXT NOT NULL,
  open_key TEXT NOT NULL,
  invoice_id TEXT NOT NULL,
  card_id TEXT NOT NULL,
  payment_id TEXT,
  amount_minor BIGINT NOT NULL,
  currency TEXT NOT NULL,
  status TEXT NOT NULL,
  gift_ref TEXT,
  refund_ref TEXT,
  error TEXT,
  attempts INTEGER NOT NULL,
  claimed_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ DEFAULT NOW(),
  updated_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE UNIQUE INDEX ASYNC IF NOT EXISTS uq_rest_deposit_returns_open ON rest_deposit_returns (user_id, open_key);

CREATE INDEX ASYNC IF NOT EXISTS idx_rest_deposit_returns_status ON rest_deposit_returns (status, updated_at);

CREATE INDEX ASYNC IF NOT EXISTS idx_rest_deposit_returns_reservation ON rest_deposit_returns (user_id, reservation_id);

CREATE INDEX ASYNC IF NOT EXISTS idx_rest_reservations_deposit ON rest_reservations (deposit_status, updated_at);
