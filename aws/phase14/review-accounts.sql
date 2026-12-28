-- Phase 14 review: account findings.

-- Authenticators that were added through this app after a step up. The auth server also accepts factors enrolled straight
-- from a browser session, so a factor only counts once it has an 'active' row here.
CREATE TABLE IF NOT EXISTS account_factors (
  factor_id     TEXT PRIMARY KEY,
  user_id       TEXT NOT NULL,
  status        TEXT NOT NULL DEFAULT 'pending',
  created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  confirmed_at  TIMESTAMPTZ
);

CREATE INDEX ASYNC IF NOT EXISTS idx_account_factors_user ON account_factors (user_id, status);

-- When this session proved the second factor through this app.
ALTER TABLE account_sessions ADD COLUMN IF NOT EXISTS second_factor_at TIMESTAMPTZ;

-- Sign out everywhere: also refuses sessions this app had not seen yet.
ALTER TABLE account_security ADD COLUMN IF NOT EXISTS signed_out_before TIMESTAMPTZ;

ALTER TABLE account_security ADD COLUMN IF NOT EXISTS signed_out_except TEXT;
