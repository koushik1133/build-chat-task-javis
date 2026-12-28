-- Phase 15: AI Studio rebuild (site specification and hosted publishing).
--
-- `spec` holds the validated site specification as JSON text (NULL = an older free-form HTML site, which keeps working
-- from `html`). `published_*` is the copy visitors see at /w/<published_slug>, separate from the draft in `html`.
-- Slug uniqueness is enforced by the index. Idempotent; run each statement alone.

ALTER TABLE sites ADD COLUMN IF NOT EXISTS spec TEXT;

ALTER TABLE site_revisions ADD COLUMN IF NOT EXISTS spec TEXT;

ALTER TABLE sites ADD COLUMN IF NOT EXISTS published_slug TEXT;

ALTER TABLE sites ADD COLUMN IF NOT EXISTS published_html TEXT;

ALTER TABLE sites ADD COLUMN IF NOT EXISTS published_at TIMESTAMPTZ;

CREATE UNIQUE INDEX ASYNC IF NOT EXISTS uq_sites_published_slug ON sites (published_slug);
