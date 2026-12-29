-- Javis production migrations
-- Run these line-by-line in Aurora DSQL for an existing database.
-- DSQL is happiest with one DDL statement per transaction.

-- ── agents: editable templates / prompts ─────────────────────────────────────
ALTER TABLE agents ADD COLUMN IF NOT EXISTS system_prompt TEXT;
ALTER TABLE agents ADD COLUMN IF NOT EXISTS template_id TEXT;

-- ── automations: Kanban + scheduled workflows ────────────────────────────────
ALTER TABLE automations ADD COLUMN IF NOT EXISTS kanban_label TEXT;
ALTER TABLE automations ADD COLUMN IF NOT EXISTS action_config TEXT;
ALTER TABLE automations ADD COLUMN IF NOT EXISTS last_result TEXT;
ALTER TABLE automations ADD COLUMN IF NOT EXISTS schedule_time TEXT;
ALTER TABLE automations ADD COLUMN IF NOT EXISTS schedule_timezone TEXT;
ALTER TABLE automations ADD COLUMN IF NOT EXISTS schedule_days TEXT;
ALTER TABLE automations ADD COLUMN IF NOT EXISTS last_scheduled_date TEXT;

-- ── production board: richer cards ───────────────────────────────────────────
ALTER TABLE production_tasks ADD COLUMN IF NOT EXISTS description TEXT;
ALTER TABLE production_tasks ADD COLUMN IF NOT EXISTS due_date DATE;
ALTER TABLE production_tasks ADD COLUMN IF NOT EXISTS tags TEXT;
ALTER TABLE production_tasks ADD COLUMN IF NOT EXISTS assignee TEXT;
ALTER TABLE production_tasks ADD COLUMN IF NOT EXISTS automation TEXT;
ALTER TABLE production_tasks ADD COLUMN IF NOT EXISTS approved_at TIMESTAMP;

-- ── user integrations: verified email delivery ───────────────────────────────
ALTER TABLE user_integrations ADD COLUMN IF NOT EXISTS slack_channel_name TEXT;
ALTER TABLE user_integrations ADD COLUMN IF NOT EXISTS slack_connected_at TIMESTAMP;
ALTER TABLE user_integrations ADD COLUMN IF NOT EXISTS email_default_to TEXT;
ALTER TABLE user_integrations ADD COLUMN IF NOT EXISTS email_from_name TEXT;
ALTER TABLE user_integrations ADD COLUMN IF NOT EXISTS email_connected_at TIMESTAMP;
ALTER TABLE user_integrations ADD COLUMN IF NOT EXISTS email_verified BOOLEAN;
ALTER TABLE user_integrations ADD COLUMN IF NOT EXISTS email_pending TEXT;
ALTER TABLE user_integrations ADD COLUMN IF NOT EXISTS email_verify_code TEXT;
ALTER TABLE user_integrations ADD COLUMN IF NOT EXISTS email_verify_expires TIMESTAMP;
ALTER TABLE user_integrations ADD COLUMN IF NOT EXISTS updated_at TIMESTAMP;

-- ── build/site analytics support ─────────────────────────────────────────────
ALTER TABLE files ADD COLUMN IF NOT EXISTS storage_path TEXT;
ALTER TABLE files ADD COLUMN IF NOT EXISTS chunk_count INTEGER;

-- Backfill defaults for nullable columns added above.
UPDATE automations SET action_config = '{}' WHERE action_config IS NULL;
UPDATE automations SET schedule_timezone = 'America/Chicago' WHERE schedule_timezone IS NULL AND schedule_time IS NOT NULL;
UPDATE automations SET schedule_days = 'daily' WHERE schedule_days IS NULL AND schedule_time IS NOT NULL;
UPDATE production_tasks SET tags = '[]' WHERE tags IS NULL;
UPDATE user_integrations SET email_verified = FALSE WHERE email_verified IS NULL;
UPDATE user_integrations SET updated_at = NOW() WHERE updated_at IS NULL;
UPDATE files SET chunk_count = 0 WHERE chunk_count IS NULL;
-- ─────────────────────────────────────────────────────────────────────────────
-- Javis — Social Media Employee Module migration
-- Run via: node scripts/run-migrations.mjs  (after appending to migrations.sql)
-- DSQL: one DDL per transaction, no foreign keys, JSON stored as TEXT
-- ─────────────────────────────────────────────────────────────────────────────

-- ── social_brands: brand profile for social media generation ─────────────────
CREATE TABLE IF NOT EXISTS social_brands (
  id            TEXT PRIMARY KEY,
  user_id       TEXT NOT NULL,
  name          TEXT NOT NULL,
  website       TEXT,
  industry      TEXT,
  products      TEXT,
  tone          TEXT DEFAULT 'professional',
  brand_colors  TEXT,
  target_audience TEXT,
  posting_frequency TEXT DEFAULT 'daily',
  created_at    TIMESTAMP DEFAULT NOW(),
  updated_at    TIMESTAMP DEFAULT NOW()
);

CREATE INDEX ASYNC IF NOT EXISTS social_brands_user_id ON social_brands(user_id);

-- ── social_accounts: connected social platform accounts ──────────────────────
CREATE TABLE IF NOT EXISTS social_accounts (
  id            TEXT PRIMARY KEY,
  user_id       TEXT NOT NULL,
  brand_id      TEXT,
  platform      TEXT NOT NULL,
  handle        TEXT NOT NULL,
  display_name  TEXT,
  avatar_url    TEXT,
  connected     BOOLEAN DEFAULT TRUE,
  access_token  TEXT,
  refresh_token TEXT,
  expires_at    TIMESTAMP,
  created_at    TIMESTAMP DEFAULT NOW()
);

CREATE INDEX ASYNC IF NOT EXISTS social_accounts_user_id ON social_accounts(user_id);

-- ── social_posts: generated + scheduled + published posts ────────────────────
CREATE TABLE IF NOT EXISTS social_posts (
  id            TEXT PRIMARY KEY,
  user_id       TEXT NOT NULL,
  brand_id      TEXT,
  platform      TEXT NOT NULL,
  content_type  TEXT NOT NULL DEFAULT 'post',
  caption       TEXT NOT NULL,
  image_url     TEXT,
  image_prompt  TEXT,
  hashtags      TEXT,
  scheduled_at  TIMESTAMP,
  published_at  TIMESTAMP,
  status        TEXT NOT NULL DEFAULT 'draft',
  engagement    TEXT,
  notes         TEXT,
  created_at    TIMESTAMP DEFAULT NOW(),
  updated_at    TIMESTAMP DEFAULT NOW()
);

CREATE INDEX ASYNC IF NOT EXISTS social_posts_user_id ON social_posts(user_id);
CREATE INDEX ASYNC IF NOT EXISTS social_posts_status ON social_posts(status);
CREATE INDEX ASYNC IF NOT EXISTS social_posts_scheduled_at ON social_posts(scheduled_at);

-- ── social_ideas: AI-researched trend ideas and content bank ─────────────────
CREATE TABLE IF NOT EXISTS social_ideas (
  id            TEXT PRIMARY KEY,
  user_id       TEXT NOT NULL,
  brand_id      TEXT,
  title         TEXT NOT NULL,
  description   TEXT,
  platform      TEXT,
  content_type  TEXT,
  trend_score   INTEGER DEFAULT 0,
  used          BOOLEAN DEFAULT FALSE,
  created_at    TIMESTAMP DEFAULT NOW()
);

CREATE INDEX ASYNC IF NOT EXISTS social_ideas_user_id ON social_ideas(user_id);
-- ─────────────────────────────────────────────────────────────────────────────
-- Javis — Agency & Consultancy Operations Module Migration
-- Tables for managing client projects, employees, daily standups, AI proposals, and audits
-- ─────────────────────────────────────────────────────────────────────────────

-- ── agency_clients: client business profiles ────────────────────────────────
CREATE TABLE IF NOT EXISTS agency_clients (
  id            TEXT PRIMARY KEY,
  user_id       TEXT NOT NULL,
  company_name  TEXT NOT NULL,
  contact_person TEXT,
  email         TEXT,
  industry      TEXT,
  website       TEXT,
  total_spend   INTEGER DEFAULT 0,
  status        TEXT DEFAULT 'active',
  created_at    TIMESTAMP DEFAULT NOW(),
  updated_at    TIMESTAMP DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS agency_clients_user_id ON agency_clients(user_id);

-- ── agency_employees: consultancy developer & team roster ────────────────────
CREATE TABLE IF NOT EXISTS agency_employees (
  id            TEXT PRIMARY KEY,
  user_id       TEXT NOT NULL,
  name          TEXT NOT NULL,
  email         TEXT,
  role          TEXT NOT NULL,
  skills        TEXT,
  slack_handle  TEXT,
  active_projects INTEGER DEFAULT 0,
  created_at    TIMESTAMP DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS agency_employees_user_id ON agency_employees(user_id);

-- ── agency_projects: custom software & AI builds for clients ─────────────────
CREATE TABLE IF NOT EXISTS agency_projects (
  id            TEXT PRIMARY KEY,
  user_id       TEXT NOT NULL,
  client_id     TEXT,
  title         TEXT NOT NULL,
  project_type  TEXT NOT NULL, -- 'website', 'ai_agent', 'chatbot', 'automation', 'mobile_app'
  assigned_employee_id TEXT,
  assigned_employee_name TEXT,
  status        TEXT DEFAULT 'intake', -- 'intake', 'proposal', 'in_progress', 'in_review', 'delivered'
  progress_pct  INTEGER DEFAULT 0,
  budget        INTEGER DEFAULT 0,
  deadline      TIMESTAMP,
  deliverable_link TEXT,
  repo_url      TEXT,
  created_at    TIMESTAMP DEFAULT NOW(),
  updated_at    TIMESTAMP DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS agency_projects_user_id ON agency_projects(user_id);
CREATE INDEX IF NOT EXISTS agency_projects_status ON agency_projects(status);

-- ── agency_daily_standups: employee daily logs & AI risk analysis ─────────────
CREATE TABLE IF NOT EXISTS agency_daily_standups (
  id            TEXT PRIMARY KEY,
  user_id       TEXT NOT NULL,
  employee_id   TEXT NOT NULL,
  employee_name TEXT NOT NULL,
  project_id    TEXT,
  project_title TEXT,
  tasks_today   TEXT NOT NULL,
  plan_tomorrow TEXT,
  blockers      TEXT,
  risk_level    TEXT DEFAULT 'low', -- 'low', 'medium', 'high'
  ai_summary    TEXT,
  created_at    TIMESTAMP DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS agency_standups_user_id ON agency_daily_standups(user_id);
CREATE INDEX IF NOT EXISTS agency_standups_risk ON agency_daily_standups(risk_level);

-- ── agency_proposals: AI generated project proposals & technical specs ───────
CREATE TABLE IF NOT EXISTS agency_proposals (
  id            TEXT PRIMARY KEY,
  user_id       TEXT NOT NULL,
  client_name   TEXT NOT NULL,
  project_type  TEXT NOT NULL,
  raw_requirements TEXT NOT NULL,
  technical_spec TEXT,
  architecture  TEXT,
  milestones    TEXT, -- JSON string array
  cost_estimate INTEGER DEFAULT 0,
  estimated_days INTEGER DEFAULT 14,
  status        TEXT DEFAULT 'draft', -- 'draft', 'sent', 'approved', 'rejected'
  created_at    TIMESTAMP DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS agency_proposals_user_id ON agency_proposals(user_id);

-- ── agency_client_audits: AI Transformation & Tech Stack Audits ──────────────
CREATE TABLE IF NOT EXISTS agency_client_audits (
  id            TEXT PRIMARY KEY,
  user_id       TEXT NOT NULL,
  client_name   TEXT NOT NULL,
  industry      TEXT,
  current_tech  TEXT,
  ai_readiness_score INTEGER DEFAULT 50, -- 0 to 100
  recommended_agents TEXT, -- JSON array
  estimated_roi TEXT,
  audit_report  TEXT,
  created_at    TIMESTAMP DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS agency_client_audits_user_id ON agency_client_audits(user_id);

-- ═══════════════════════════════════════════════════════════════════════════
-- Domain expansion module (CRM, verticals, feature requests)
-- ═══════════════════════════════════════════════════════════════════════════

-- ─── KernelHub Universal Domain Expansion Migration ──────────────────────────
-- DSQL constraints: one DDL per transaction, no FK constraints, JSON as TEXT
-- Run each CREATE TABLE statement individually in separate transactions.

-- 1. User domain preferences (tracks which domain was selected during onboarding)
CREATE TABLE IF NOT EXISTS user_domain_preferences (
  id          TEXT        NOT NULL DEFAULT gen_random_uuid()::text,
  user_id     TEXT        NOT NULL,
  domain      TEXT        NOT NULL, -- 'agency' | 'healthcare' | 'education' | 'legal' | 'finance' | 'realestate' | 'ecommerce' | 'nonprofit' | 'business'
  features    TEXT        NOT NULL DEFAULT '[]', -- JSON array of enabled feature keys
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (id)
);

-- 2. Feature requests (global "Request a Feature" submissions)
CREATE TABLE IF NOT EXISTS domain_feature_requests (
  id           TEXT        NOT NULL DEFAULT gen_random_uuid()::text,
  user_id      TEXT        NOT NULL,
  domain       TEXT        NOT NULL DEFAULT 'general',
  title        TEXT        NOT NULL,
  description  TEXT        NOT NULL,
  category     TEXT        NOT NULL DEFAULT 'feature', -- 'feature' | 'integration' | 'improvement' | 'bug'
  status       TEXT        NOT NULL DEFAULT 'open',    -- 'open' | 'reviewing' | 'planned' | 'done'
  upvotes      INTEGER     NOT NULL DEFAULT 0,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (id)
);

-- 3. Universal CRM contacts
CREATE TABLE IF NOT EXISTS crm_contacts (
  id            TEXT        NOT NULL DEFAULT gen_random_uuid()::text,
  user_id       TEXT        NOT NULL,
  domain        TEXT        NOT NULL DEFAULT 'general',
  full_name     TEXT        NOT NULL,
  email         TEXT,
  phone         TEXT,
  company       TEXT,
  role          TEXT,
  tags          TEXT        NOT NULL DEFAULT '[]', -- JSON array
  lifecycle     TEXT        NOT NULL DEFAULT 'lead', -- 'lead' | 'prospect' | 'customer' | 'churned' | 'donor' | 'patient' | 'student'
  notes         TEXT,
  last_contact  TIMESTAMPTZ,
  deal_value    NUMERIC(12,2) DEFAULT 0,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (id)
);

-- 4. CRM activities log
CREATE TABLE IF NOT EXISTS crm_activities (
  id          TEXT        NOT NULL DEFAULT gen_random_uuid()::text,
  user_id     TEXT        NOT NULL,
  contact_id  TEXT        NOT NULL,
  type        TEXT        NOT NULL DEFAULT 'note', -- 'note' | 'call' | 'email' | 'meeting' | 'deal'
  title       TEXT        NOT NULL,
  body        TEXT,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (id)
);

-- 5. Healthcare: Patient Intake Records
CREATE TABLE IF NOT EXISTS healthcare_patients (
  id              TEXT        NOT NULL DEFAULT gen_random_uuid()::text,
  user_id         TEXT        NOT NULL,
  full_name       TEXT        NOT NULL,
  dob             TEXT,
  contact_email   TEXT,
  contact_phone   TEXT,
  chief_complaint TEXT,
  medical_history TEXT,
  medications     TEXT,
  allergies       TEXT,
  hipaa_consent   BOOLEAN     NOT NULL DEFAULT false,
  ai_summary      TEXT,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (id)
);

-- 6. Education: Study Plans
CREATE TABLE IF NOT EXISTS education_study_plans (
  id           TEXT        NOT NULL DEFAULT gen_random_uuid()::text,
  user_id      TEXT        NOT NULL,
  subject      TEXT        NOT NULL,
  goal         TEXT        NOT NULL,
  duration_weeks INTEGER   NOT NULL DEFAULT 8,
  schedule     TEXT        NOT NULL DEFAULT '{}', -- JSON object
  ai_plan      TEXT,
  progress_pct INTEGER     NOT NULL DEFAULT 0,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (id)
);

-- 7. Legal: Case Files
CREATE TABLE IF NOT EXISTS legal_cases (
  id           TEXT        NOT NULL DEFAULT gen_random_uuid()::text,
  user_id      TEXT        NOT NULL,
  case_name    TEXT        NOT NULL,
  client_name  TEXT        NOT NULL,
  case_type    TEXT        NOT NULL DEFAULT 'civil', -- 'civil' | 'criminal' | 'corporate' | 'ip' | 'family'
  status       TEXT        NOT NULL DEFAULT 'active', -- 'active' | 'on_hold' | 'closed' | 'won' | 'settled'
  timeline     TEXT        NOT NULL DEFAULT '[]', -- JSON array of events
  billing_log  TEXT        NOT NULL DEFAULT '[]', -- JSON array
  ai_summary   TEXT,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (id)
);

-- 8. Finance: Portfolio Items
CREATE TABLE IF NOT EXISTS finance_portfolios (
  id           TEXT        NOT NULL DEFAULT gen_random_uuid()::text,
  user_id      TEXT        NOT NULL,
  name         TEXT        NOT NULL,
  asset_type   TEXT        NOT NULL DEFAULT 'stock', -- 'stock' | 'crypto' | 'real_estate' | 'bond' | 'startup'
  ticker       TEXT,
  quantity     NUMERIC(18,8) DEFAULT 0,
  buy_price    NUMERIC(18,4) DEFAULT 0,
  current_price NUMERIC(18,4) DEFAULT 0,
  notes        TEXT,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (id)
);

-- 9. Real Estate: Property Listings
CREATE TABLE IF NOT EXISTS realestate_properties (
  id           TEXT        NOT NULL DEFAULT gen_random_uuid()::text,
  user_id      TEXT        NOT NULL,
  address      TEXT        NOT NULL,
  city         TEXT,
  state        TEXT,
  property_type TEXT       NOT NULL DEFAULT 'residential', -- 'residential' | 'commercial' | 'land' | 'rental'
  price        NUMERIC(14,2) DEFAULT 0,
  status       TEXT        NOT NULL DEFAULT 'active', -- 'active' | 'pending' | 'sold' | 'rented'
  bedrooms     INTEGER,
  bathrooms    NUMERIC(4,1),
  sqft         INTEGER,
  ai_description TEXT,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (id)
);

-- 10. E-commerce: Products
CREATE TABLE IF NOT EXISTS ecommerce_products (
  id              TEXT        NOT NULL DEFAULT gen_random_uuid()::text,
  user_id         TEXT        NOT NULL,
  name            TEXT        NOT NULL,
  category        TEXT,
  sku             TEXT,
  price           NUMERIC(12,2) DEFAULT 0,
  stock_count     INTEGER     NOT NULL DEFAULT 0,
  stock_threshold INTEGER     NOT NULL DEFAULT 5, -- alert threshold
  ai_description  TEXT,
  review_summary  TEXT,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (id)
);

-- 11. Non-profit: Donor records
CREATE TABLE IF NOT EXISTS nonprofit_donors (
  id           TEXT        NOT NULL DEFAULT gen_random_uuid()::text,
  user_id      TEXT        NOT NULL,
  full_name    TEXT        NOT NULL,
  email        TEXT,
  phone        TEXT,
  total_donated NUMERIC(14,2) DEFAULT 0,
  last_donation TIMESTAMPTZ,
  cause_tags   TEXT        NOT NULL DEFAULT '[]', -- JSON
  status       TEXT        NOT NULL DEFAULT 'active',
  notes        TEXT,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (id)
);

-- 12. Business/Startups: Investor tracker
CREATE TABLE IF NOT EXISTS business_investors (
  id            TEXT        NOT NULL DEFAULT gen_random_uuid()::text,
  user_id       TEXT        NOT NULL,
  investor_name TEXT        NOT NULL,
  firm          TEXT,
  email         TEXT,
  check_size    TEXT,        -- e.g. "$25k-$250k"
  focus_areas   TEXT,        -- e.g. "B2B SaaS, AI"
  stage         TEXT        NOT NULL DEFAULT 'contacted', -- 'identified' | 'contacted' | 'meeting' | 'term_sheet' | 'closed' | 'passed'
  notes         TEXT,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (id)
);

-- ═══════════════════════════════════════════════════════════════════════════
-- Feature expansions: agent swarms, lead enrichment, messaging, corrections
-- (previously stranded in supabase/migrations/005 — this is DSQL DDL)
-- ═══════════════════════════════════════════════════════════════════════════

-- ═══════════════════════════════════════════════════════════
-- Migration 005: Feature Expansions
-- Multi-Agent Swarms, Lead Outreach, WhatsApp/SMS, Self-Learning
-- Run each statement separately (DSQL: one DDL per transaction)
-- ═══════════════════════════════════════════════════════════

-- ─── Feature 1: Multi-Agent Swarm Builder ───────────────────

CREATE TABLE IF NOT EXISTS agent_swarms (
  id          TEXT PRIMARY KEY DEFAULT gen_random_uuid()::text,
  user_id     TEXT NOT NULL,
  name        TEXT NOT NULL,
  description TEXT,
  nodes       TEXT NOT NULL DEFAULT '[]',  -- JSON: [{agentId, order, customPrompt}]
  created_at  TIMESTAMPTZ DEFAULT NOW(),
  updated_at  TIMESTAMPTZ DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS agent_swarm_runs (
  id           TEXT PRIMARY KEY DEFAULT gen_random_uuid()::text,
  swarm_id     TEXT NOT NULL,              -- references agent_swarms.id (no FK in DSQL)
  user_id      TEXT NOT NULL,
  status       TEXT DEFAULT 'running',    -- running | complete | failed
  steps        TEXT DEFAULT '[]',          -- JSON: [{agentId, agentName, prompt, output, duration_ms, ts}]
  created_at   TIMESTAMPTZ DEFAULT NOW(),
  completed_at TIMESTAMPTZ
);

CREATE INDEX ASYNC IF NOT EXISTS idx_agent_swarms_user ON agent_swarms (user_id);
CREATE INDEX ASYNC IF NOT EXISTS idx_agent_swarm_runs_user ON agent_swarm_runs (user_id);
CREATE INDEX ASYNC IF NOT EXISTS idx_agent_swarm_runs_swarm ON agent_swarm_runs (swarm_id);

-- ─── Feature 2: Lead Enrichment Columns ─────────────────────
-- Add enrichment columns to site_leads
-- (Run each ALTER separately)

ALTER TABLE site_leads ADD COLUMN IF NOT EXISTS user_id           TEXT;
ALTER TABLE site_leads ADD COLUMN IF NOT EXISTS research_summary  TEXT;
ALTER TABLE site_leads ADD COLUMN IF NOT EXISTS draft_email_subject TEXT;
ALTER TABLE site_leads ADD COLUMN IF NOT EXISTS draft_email_body  TEXT;
ALTER TABLE site_leads ADD COLUMN IF NOT EXISTS status            TEXT DEFAULT 'new';
ALTER TABLE site_leads ADD COLUMN IF NOT EXISTS sent_at           TIMESTAMPTZ;
ALTER TABLE site_leads ADD COLUMN IF NOT EXISTS enriched_at       TIMESTAMPTZ;
ALTER TABLE site_leads ADD COLUMN IF NOT EXISTS follow_up_at      TIMESTAMPTZ;

CREATE INDEX ASYNC IF NOT EXISTS idx_site_leads_user   ON site_leads (user_id);
CREATE INDEX ASYNC IF NOT EXISTS idx_site_leads_status ON site_leads (status);

-- ─── Feature 4: Messaging / WhatsApp / SMS ───────────────────

ALTER TABLE user_integrations ADD COLUMN IF NOT EXISTS whatsapp_provider    TEXT DEFAULT 'twilio_sandbox';
ALTER TABLE user_integrations ADD COLUMN IF NOT EXISTS whatsapp_phone_id    TEXT;
ALTER TABLE user_integrations ADD COLUMN IF NOT EXISTS whatsapp_access_token TEXT;
ALTER TABLE user_integrations ADD COLUMN IF NOT EXISTS twilio_sid            TEXT;
ALTER TABLE user_integrations ADD COLUMN IF NOT EXISTS twilio_auth_token     TEXT;
ALTER TABLE user_integrations ADD COLUMN IF NOT EXISTS twilio_from_number    TEXT;
ALTER TABLE user_integrations ADD COLUMN IF NOT EXISTS messaging_auto_reply  BOOLEAN DEFAULT false;

CREATE TABLE IF NOT EXISTS messaging_conversations (
  id          TEXT PRIMARY KEY DEFAULT gen_random_uuid()::text,
  user_id     TEXT NOT NULL,
  channel     TEXT NOT NULL,              -- 'whatsapp' | 'sms'
  from_number TEXT NOT NULL,
  messages    TEXT DEFAULT '[]',          -- JSON: [{role, content, ts}]
  created_at  TIMESTAMPTZ DEFAULT NOW(),
  updated_at  TIMESTAMPTZ DEFAULT NOW()
);

CREATE INDEX ASYNC IF NOT EXISTS idx_messaging_conv_user ON messaging_conversations (user_id);

-- ─── Feature 5: Self-Learning Corrections ───────────────────

CREATE TABLE IF NOT EXISTS agent_corrections (
  id             TEXT PRIMARY KEY DEFAULT gen_random_uuid()::text,
  user_id        TEXT NOT NULL,
  agent_id       TEXT NOT NULL,           -- references agents.id (no FK in DSQL)
  original_text  TEXT NOT NULL,
  corrected_text TEXT NOT NULL,
  context        TEXT,                   -- optional: what kind of task was this for
  created_at     TIMESTAMPTZ DEFAULT NOW()
);

CREATE INDEX ASYNC IF NOT EXISTS idx_corrections_agent ON agent_corrections (agent_id);
CREATE INDEX ASYNC IF NOT EXISTS idx_corrections_user  ON agent_corrections (user_id);

-- ── agent_swarm_runs: columns the swarm runner writes ────────────────────────
ALTER TABLE agent_swarm_runs ADD COLUMN IF NOT EXISTS started_at TIMESTAMPTZ;
ALTER TABLE agent_swarm_runs ADD COLUMN IF NOT EXISTS final_output TEXT;

-- ═══════════════════════════════════════════════════════════════════════════
-- Ads module — Meta Ads + Google Ads unified reporting
-- ═══════════════════════════════════════════════════════════════════════════

-- Tokens are stored encrypted (AES-256-GCM) via src/lib/secure-store.ts.
CREATE TABLE IF NOT EXISTS ad_accounts (
  id                  TEXT PRIMARY KEY,
  user_id             TEXT NOT NULL,
  platform            TEXT NOT NULL,           -- 'meta_ads' | 'google_ads'
  account_id          TEXT NOT NULL,
  account_name        TEXT,
  access_token_enc    TEXT,
  developer_token_enc TEXT,
  login_customer_id   TEXT,
  connected           BOOLEAN DEFAULT TRUE,
  last_synced_at      TIMESTAMPTZ,
  last_sync_error     TEXT,
  created_at          TIMESTAMPTZ DEFAULT NOW(),
  updated_at          TIMESTAMPTZ DEFAULT NOW()
);

CREATE INDEX ASYNC IF NOT EXISTS idx_ad_accounts_user ON ad_accounts (user_id);

-- stat_key = <account_id>:<ad_id>:<date> keeps re-syncs idempotent.
CREATE TABLE IF NOT EXISTS ad_stats (
  id               TEXT PRIMARY KEY,
  user_id          TEXT NOT NULL,
  ad_account_id    TEXT NOT NULL,
  stat_key         TEXT NOT NULL,
  platform         TEXT NOT NULL,
  campaign_id      TEXT,
  campaign_name    TEXT,
  ad_set_id        TEXT,
  ad_id            TEXT,
  ad_name          TEXT,
  stat_date        DATE NOT NULL,
  impressions      BIGINT DEFAULT 0,
  reach            BIGINT DEFAULT 0,
  frequency        DOUBLE PRECISION DEFAULT 0,
  clicks           BIGINT DEFAULT 0,
  spend            DOUBLE PRECISION DEFAULT 0,
  conversions      DOUBLE PRECISION DEFAULT 0,
  conversion_value DOUBLE PRECISION DEFAULT 0,
  video_plays      BIGINT DEFAULT 0,
  thru_plays       BIGINT DEFAULT 0,
  created_at       TIMESTAMPTZ DEFAULT NOW()
);

CREATE UNIQUE INDEX ASYNC IF NOT EXISTS idx_ad_stats_key ON ad_stats (user_id, stat_key);
CREATE INDEX ASYNC IF NOT EXISTS idx_ad_stats_user_date ON ad_stats (user_id, stat_date);

-- ── domain_feature_request_votes: one upvote per user per request ────────────
CREATE TABLE IF NOT EXISTS domain_feature_request_votes (
  id         TEXT PRIMARY KEY,
  request_id TEXT NOT NULL,
  user_id    TEXT NOT NULL,
  created_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE UNIQUE INDEX ASYNC IF NOT EXISTS idx_feature_votes_unique
  ON domain_feature_request_votes (request_id, user_id);

-- ── social publishing: per-user upload-post profile + platform post ids ──────
ALTER TABLE user_integrations ADD COLUMN IF NOT EXISTS upload_post_profile TEXT;
ALTER TABLE social_posts ADD COLUMN IF NOT EXISTS platform_post_id TEXT;
ALTER TABLE social_posts ADD COLUMN IF NOT EXISTS publish_error TEXT;

-- ── channel nav + per-channel pages: both queries filter (user_id, platform) ──
CREATE INDEX ASYNC IF NOT EXISTS idx_social_accounts_user_platform
  ON social_accounts (user_id, platform);
CREATE INDEX ASYNC IF NOT EXISTS idx_social_posts_user_platform
  ON social_posts (user_id, platform);

-- ── schema_migrations: lets the runner skip statements it already applied ────
CREATE TABLE IF NOT EXISTS schema_migrations (
  hash       TEXT PRIMARY KEY,
  applied_at TIMESTAMPTZ DEFAULT NOW()
);

-- ═══════════════════════════════════════════════════════════════════════════
-- Phase 1 — autonomous agent runtime
-- ═══════════════════════════════════════════════════════════════════════════

-- ── agents: runtime configuration ────────────────────────────────────────────
ALTER TABLE agents ADD COLUMN IF NOT EXISTS tools TEXT;              -- JSON array of tool names (NULL = all)
ALTER TABLE agents ADD COLUMN IF NOT EXISTS model TEXT;
ALTER TABLE agents ADD COLUMN IF NOT EXISTS autonomy_level TEXT;     -- draft | approve | auto
ALTER TABLE agents ADD COLUMN IF NOT EXISTS max_steps INTEGER;
UPDATE agents SET autonomy_level = 'approve' WHERE autonomy_level IS NULL;

-- ── agent_runs: lifecycle + cost ─────────────────────────────────────────────
ALTER TABLE agent_runs ADD COLUMN IF NOT EXISTS status TEXT;         -- queued|running|awaiting_approval|done|failed|cancelled
ALTER TABLE agent_runs ADD COLUMN IF NOT EXISTS trigger_kind TEXT;
ALTER TABLE agent_runs ADD COLUMN IF NOT EXISTS trigger_ref TEXT;
ALTER TABLE agent_runs ADD COLUMN IF NOT EXISTS error TEXT;
ALTER TABLE agent_runs ADD COLUMN IF NOT EXISTS tokens_in INTEGER;
ALTER TABLE agent_runs ADD COLUMN IF NOT EXISTS tokens_out INTEGER;
ALTER TABLE agent_runs ADD COLUMN IF NOT EXISTS cost_micros BIGINT;
ALTER TABLE agent_runs ADD COLUMN IF NOT EXISTS started_at TIMESTAMPTZ;
ALTER TABLE agent_runs ADD COLUMN IF NOT EXISTS finished_at TIMESTAMPTZ;
ALTER TABLE agent_runs ADD COLUMN IF NOT EXISTS attempt INTEGER;
UPDATE agent_runs SET status = 'done' WHERE status IS NULL;
CREATE INDEX ASYNC IF NOT EXISTS idx_agent_runs_user_status ON agent_runs (user_id, status);

-- ── agent_run_steps: every LLM turn, tool call and approval, in order ────────
CREATE TABLE IF NOT EXISTS agent_run_steps (
  id         TEXT PRIMARY KEY,
  run_id     TEXT NOT NULL,
  user_id    TEXT NOT NULL,
  idx        INTEGER NOT NULL,
  kind       TEXT NOT NULL,          -- llm | tool | approval | note
  name       TEXT,
  input      TEXT,
  output     TEXT,
  tokens     INTEGER,
  ms         INTEGER,
  created_at TIMESTAMPTZ DEFAULT NOW()
);
CREATE INDEX ASYNC IF NOT EXISTS idx_agent_run_steps_run ON agent_run_steps (run_id, idx);

-- ── agent_jobs: durable work queue (claim-by-UPDATE, lease reclaim, DLQ) ─────
CREATE TABLE IF NOT EXISTS agent_jobs (
  id           TEXT PRIMARY KEY,
  user_id      TEXT NOT NULL,
  kind         TEXT NOT NULL,        -- run | resume | playbook | outbox
  payload      TEXT NOT NULL,
  status       TEXT NOT NULL,        -- queued | running | done | failed | dead
  attempts     INTEGER DEFAULT 0,
  max_attempts INTEGER DEFAULT 3,
  run_after    TIMESTAMPTZ NOT NULL,
  locked_at    TIMESTAMPTZ,
  locked_by    TEXT,
  last_error   TEXT,
  created_at   TIMESTAMPTZ DEFAULT NOW()
);
CREATE INDEX ASYNC IF NOT EXISTS idx_agent_jobs_due ON agent_jobs (status, run_after);
CREATE INDEX ASYNC IF NOT EXISTS idx_agent_jobs_user ON agent_jobs (user_id, created_at);

-- ── agent_triggers: schedule / event / webhook / inbound ─────────────────────
CREATE TABLE IF NOT EXISTS agent_triggers (
  id           TEXT PRIMARY KEY,
  user_id      TEXT NOT NULL,
  agent_id     TEXT NOT NULL,
  kind         TEXT NOT NULL,        -- schedule | event | webhook | inbound
  cron_expr    TEXT,
  timezone     TEXT,
  event_type   TEXT,
  secret_hash  TEXT,                 -- webhook token, hashed
  config       TEXT,                 -- JSON: prompt override, filters
  enabled      BOOLEAN DEFAULT TRUE,
  next_run_at  TIMESTAMPTZ,
  last_run_at  TIMESTAMPTZ,
  created_at   TIMESTAMPTZ DEFAULT NOW()
);
CREATE INDEX ASYNC IF NOT EXISTS idx_agent_triggers_user ON agent_triggers (user_id);
CREATE INDEX ASYNC IF NOT EXISTS idx_agent_triggers_due ON agent_triggers (kind, enabled, next_run_at);
CREATE INDEX ASYNC IF NOT EXISTS idx_agent_triggers_event ON agent_triggers (user_id, event_type);

-- ── events: append-only business event log ───────────────────────────────────
CREATE TABLE IF NOT EXISTS events (
  id         TEXT PRIMARY KEY,
  user_id    TEXT NOT NULL,
  type       TEXT NOT NULL,
  entity     TEXT NOT NULL,
  entity_id  TEXT NOT NULL,
  data       TEXT,
  created_at TIMESTAMPTZ DEFAULT NOW()
);
CREATE INDEX ASYNC IF NOT EXISTS idx_events_user_type ON events (user_id, type, created_at);

-- ── approvals: human-in-the-loop inbox for gated tool calls ──────────────────
CREATE TABLE IF NOT EXISTS approvals (
  id         TEXT PRIMARY KEY,
  user_id    TEXT NOT NULL,
  run_id     TEXT,
  agent_id   TEXT,
  tool_name  TEXT NOT NULL,
  input      TEXT,
  preview    TEXT,
  status     TEXT NOT NULL,          -- pending | approved | rejected | expired
  decided_by TEXT,
  decided_at TIMESTAMPTZ,
  expires_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ DEFAULT NOW()
);
CREATE INDEX ASYNC IF NOT EXISTS idx_approvals_user_status ON approvals (user_id, status, created_at);

-- ── ai_usage / ai_budgets: metering, caps and model governance ───────────────
CREATE TABLE IF NOT EXISTS ai_usage (
  id                TEXT PRIMARY KEY,
  user_id           TEXT NOT NULL,
  run_id            TEXT,
  feature           TEXT NOT NULL,   -- agent | copilot | chat | playbook | receptionist | generate
  provider          TEXT NOT NULL,
  model             TEXT NOT NULL,
  prompt_tokens     INTEGER DEFAULT 0,
  completion_tokens INTEGER DEFAULT 0,
  cost_micros       BIGINT DEFAULT 0,
  created_at        TIMESTAMPTZ DEFAULT NOW()
);
CREATE INDEX ASYNC IF NOT EXISTS idx_ai_usage_user_time ON ai_usage (user_id, created_at);

CREATE TABLE IF NOT EXISTS ai_budgets (
  user_id           TEXT PRIMARY KEY,
  monthly_cap_micros BIGINT,
  hard_stop         BOOLEAN DEFAULT TRUE,
  model_allowlist   TEXT,             -- JSON array of provider ids / model names
  updated_at        TIMESTAMPTZ DEFAULT NOW()
);

-- ── playbook_runs: dedupe / cooldown for proactive workflows ─────────────────
CREATE TABLE IF NOT EXISTS playbook_runs (
  id          TEXT PRIMARY KEY,
  user_id     TEXT NOT NULL,
  playbook_id TEXT NOT NULL,
  entity_id   TEXT,
  run_id      TEXT,
  status      TEXT,
  created_at  TIMESTAMPTZ DEFAULT NOW()
);
CREATE INDEX ASYNC IF NOT EXISTS idx_playbook_runs_key ON playbook_runs (user_id, playbook_id, entity_id, created_at);

-- ── api_keys: MCP / public API access ────────────────────────────────────────
CREATE TABLE IF NOT EXISTS api_keys (
  id           TEXT PRIMARY KEY,
  user_id      TEXT NOT NULL,
  name         TEXT NOT NULL,
  key_hash     TEXT NOT NULL,
  key_prefix   TEXT NOT NULL,        -- first 8 chars, for display
  scopes       TEXT,                 -- JSON array
  last_used_at TIMESTAMPTZ,
  created_at   TIMESTAMPTZ DEFAULT NOW(),
  revoked_at   TIMESTAMPTZ
);
CREATE INDEX ASYNC IF NOT EXISTS idx_api_keys_hash ON api_keys (key_hash);
CREATE INDEX ASYNC IF NOT EXISTS idx_api_keys_user ON api_keys (user_id);

-- ── playbook_settings: per-user enable/disable of proactive playbooks ────────
CREATE TABLE IF NOT EXISTS playbook_settings (
  user_id     TEXT NOT NULL,
  playbook_id TEXT NOT NULL,
  enabled     BOOLEAN DEFAULT TRUE,
  updated_at  TIMESTAMPTZ DEFAULT NOW(),
  PRIMARY KEY (user_id, playbook_id)
);

-- ═══════════════════════════════════════════════════════════════════════════
-- PHASE 2 — organizations, roles, audit, outbox, money, portal, booking
-- Scoping model: every organization has an owner_user_id. Existing tables stay
-- keyed by user_id; a member of an org reads/writes rows where
-- user_id = organizations.owner_user_id (see src/lib/auth/scope.ts).
-- ═══════════════════════════════════════════════════════════════════════════

-- ── organizations ─────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS organizations (
  id             TEXT PRIMARY KEY,
  name           TEXT NOT NULL,
  slug           TEXT NOT NULL,
  owner_user_id  TEXT NOT NULL,
  settings       TEXT,                -- JSON: branding, currency, locale, timezone
  created_at     TIMESTAMPTZ DEFAULT NOW(),
  updated_at     TIMESTAMPTZ DEFAULT NOW()
);
CREATE UNIQUE INDEX ASYNC IF NOT EXISTS idx_organizations_slug ON organizations (slug);
CREATE UNIQUE INDEX ASYNC IF NOT EXISTS idx_organizations_owner ON organizations (owner_user_id);

-- ── memberships: users ↔ organizations with a role ───────────────────────────
CREATE TABLE IF NOT EXISTS memberships (
  id                TEXT PRIMARY KEY,
  org_id            TEXT NOT NULL,
  user_id           TEXT,                       -- NULL until an invite is accepted
  role              TEXT NOT NULL DEFAULT 'member',  -- owner|admin|manager|member|viewer
  status            TEXT NOT NULL DEFAULT 'active',  -- active|invited|removed
  invited_email     TEXT,
  invite_token_hash TEXT,
  invited_by        TEXT,
  created_at        TIMESTAMPTZ DEFAULT NOW(),
  accepted_at       TIMESTAMPTZ,
  updated_at        TIMESTAMPTZ DEFAULT NOW()
);
CREATE INDEX ASYNC IF NOT EXISTS idx_memberships_org ON memberships (org_id, status);
CREATE INDEX ASYNC IF NOT EXISTS idx_memberships_user ON memberships (user_id, status);
CREATE INDEX ASYNC IF NOT EXISTS idx_memberships_invite ON memberships (invite_token_hash);

-- ── role_area_overrides: per-org customisation of the role × area matrix ─────
CREATE TABLE IF NOT EXISTS role_area_overrides (
  org_id     TEXT NOT NULL,
  role       TEXT NOT NULL,
  area       TEXT NOT NULL,
  can_view   BOOLEAN DEFAULT TRUE,
  can_edit   BOOLEAN DEFAULT FALSE,
  updated_at TIMESTAMPTZ DEFAULT NOW(),
  PRIMARY KEY (org_id, role, area)
);

-- ==== PHASE 2 LANE B: audit + soft delete + outbox ====

-- ── audit_log: who changed what (diff is JSON {field: [old, new]}) ──────────
CREATE TABLE IF NOT EXISTS audit_log (
  id          TEXT PRIMARY KEY,
  user_id     TEXT NOT NULL,            -- org data id (organizations.owner_user_id)
  actor_id    TEXT,
  actor_email TEXT,
  action      TEXT NOT NULL,            -- create|update|delete|restore|…
  entity      TEXT NOT NULL,
  entity_id   TEXT,
  diff        TEXT,                     -- JSON {field: [old, new]}
  ip          TEXT,
  user_agent  TEXT,
  created_at  TIMESTAMPTZ DEFAULT NOW()
);
CREATE INDEX ASYNC IF NOT EXISTS idx_audit_log_user_created ON audit_log (user_id, created_at);
CREATE INDEX ASYNC IF NOT EXISTS idx_audit_log_user_entity ON audit_log (user_id, entity, entity_id);

-- ── soft delete: deleted_at on the main entity tables ───────────────────────
ALTER TABLE crm_contacts ADD COLUMN IF NOT EXISTS deleted_at TIMESTAMPTZ;
ALTER TABLE tasks ADD COLUMN IF NOT EXISTS deleted_at TIMESTAMPTZ;
ALTER TABLE production_tasks ADD COLUMN IF NOT EXISTS deleted_at TIMESTAMPTZ;
ALTER TABLE sites ADD COLUMN IF NOT EXISTS deleted_at TIMESTAMPTZ;
ALTER TABLE agents ADD COLUMN IF NOT EXISTS deleted_at TIMESTAMPTZ;

-- ── notification_outbox: every outbound message, live or simulated ──────────
CREATE TABLE IF NOT EXISTS notification_outbox (
  id           TEXT PRIMARY KEY,
  user_id      TEXT NOT NULL,           -- org data id
  channel      TEXT NOT NULL,           -- email|sms|whatsapp|in_app|webhook
  recipient    TEXT NOT NULL,
  subject      TEXT,
  body         TEXT,
  data         TEXT,                    -- JSON
  status       TEXT NOT NULL DEFAULT 'queued',  -- queued|sent|simulated|failed|read
  attempts     INTEGER DEFAULT 0,
  error        TEXT,
  scheduled_at TIMESTAMPTZ DEFAULT NOW(),
  sent_at      TIMESTAMPTZ,
  read_at      TIMESTAMPTZ,
  created_at   TIMESTAMPTZ DEFAULT NOW()
);
CREATE INDEX ASYNC IF NOT EXISTS idx_notification_outbox_due ON notification_outbox (status, scheduled_at);
CREATE INDEX ASYNC IF NOT EXISTS idx_notification_outbox_user ON notification_outbox (user_id, channel, status);

-- ==== PHASE 2 LANE C: payments, quotes, invoices ====

-- ── quotes ──────────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS quotes (
  id               TEXT PRIMARY KEY,
  user_id          TEXT NOT NULL,            -- org data id
  contact_id       TEXT,
  number           TEXT NOT NULL,            -- Q-000001
  status           TEXT NOT NULL DEFAULT 'draft', -- draft|sent|viewed|accepted|declined|expired
  currency         TEXT NOT NULL DEFAULT 'USD',
  subtotal_minor   BIGINT NOT NULL DEFAULT 0,
  tax_minor        BIGINT NOT NULL DEFAULT 0,
  total_minor      BIGINT NOT NULL DEFAULT 0,
  valid_until      TIMESTAMPTZ,
  terms_version    TEXT,
  terms_text       TEXT,
  notes            TEXT,
  current_version  INTEGER NOT NULL DEFAULT 1,
  created_at       TIMESTAMPTZ DEFAULT NOW(),
  updated_at       TIMESTAMPTZ DEFAULT NOW(),
  sent_at          TIMESTAMPTZ,
  accepted_at      TIMESTAMPTZ
);
CREATE INDEX ASYNC IF NOT EXISTS idx_quotes_user_created ON quotes (user_id, created_at);
CREATE INDEX ASYNC IF NOT EXISTS idx_quotes_user_contact ON quotes (user_id, contact_id);

-- ── quote_versions: append-only line-item snapshots ─────────────────────────
CREATE TABLE IF NOT EXISTS quote_versions (
  id              TEXT PRIMARY KEY,
  quote_id        TEXT NOT NULL,
  version         INTEGER NOT NULL,
  items           TEXT NOT NULL DEFAULT '[]', -- JSON [{description, qty, unit_minor, tax_rate_bp}]
  subtotal_minor  BIGINT NOT NULL DEFAULT 0,
  tax_minor       BIGINT NOT NULL DEFAULT 0,
  total_minor     BIGINT NOT NULL DEFAULT 0,
  created_at      TIMESTAMPTZ DEFAULT NOW()
);
CREATE INDEX ASYNC IF NOT EXISTS idx_quote_versions_quote ON quote_versions (quote_id, version);

-- ── quote_acceptances: OTP + consent snapshot ───────────────────────────────
CREATE TABLE IF NOT EXISTS quote_acceptances (
  id                     TEXT PRIMARY KEY,
  quote_id               TEXT NOT NULL,
  version                INTEGER NOT NULL,
  otp_hash               TEXT,
  otp_expires_at         TIMESTAMPTZ,
  otp_attempts           INTEGER NOT NULL DEFAULT 0,
  accepted_at            TIMESTAMPTZ,
  accepted_name          TEXT,
  accepted_email         TEXT,
  consent_terms_version  TEXT,
  consent_terms_text     TEXT,
  ip                     TEXT,
  user_agent             TEXT,
  created_at             TIMESTAMPTZ DEFAULT NOW()
);
CREATE INDEX ASYNC IF NOT EXISTS idx_quote_acceptances_quote ON quote_acceptances (quote_id, created_at);

-- ── invoices ────────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS invoices (
  id              TEXT PRIMARY KEY,
  user_id         TEXT NOT NULL,
  contact_id      TEXT,
  quote_id        TEXT,
  number          TEXT NOT NULL,             -- INV-000001
  status          TEXT NOT NULL DEFAULT 'draft', -- draft|sent|partially_paid|paid|void|overdue
  currency        TEXT NOT NULL DEFAULT 'USD',
  subtotal_minor  BIGINT NOT NULL DEFAULT 0,
  tax_minor       BIGINT NOT NULL DEFAULT 0,
  total_minor     BIGINT NOT NULL DEFAULT 0,
  paid_minor      BIGINT NOT NULL DEFAULT 0,
  due_at          TIMESTAMPTZ,
  items           TEXT NOT NULL DEFAULT '[]', -- JSON
  notes           TEXT,
  created_at      TIMESTAMPTZ DEFAULT NOW(),
  updated_at      TIMESTAMPTZ DEFAULT NOW(),
  sent_at         TIMESTAMPTZ,
  paid_at         TIMESTAMPTZ
);
CREATE INDEX ASYNC IF NOT EXISTS idx_invoices_user_created ON invoices (user_id, created_at);
CREATE INDEX ASYNC IF NOT EXISTS idx_invoices_user_status ON invoices (user_id, status);
CREATE INDEX ASYNC IF NOT EXISTS idx_invoices_quote ON invoices (quote_id);

-- ── invoice_payments ────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS invoice_payments (
  id            TEXT PRIMARY KEY,
  invoice_id    TEXT NOT NULL,
  provider      TEXT NOT NULL,
  provider_ref  TEXT,
  amount_minor  BIGINT NOT NULL,
  currency      TEXT NOT NULL,
  status        TEXT NOT NULL DEFAULT 'succeeded', -- succeeded|failed
  created_at    TIMESTAMPTZ DEFAULT NOW()
);
CREATE INDEX ASYNC IF NOT EXISTS idx_invoice_payments_invoice ON invoice_payments (invoice_id, created_at);

-- ── payment_events: webhook idempotency ledger ──────────────────────────────
CREATE TABLE IF NOT EXISTS payment_events (
  id                 TEXT PRIMARY KEY,
  provider           TEXT NOT NULL,
  provider_event_id  TEXT NOT NULL,
  payload            TEXT,
  processed_at       TIMESTAMPTZ DEFAULT NOW()
);
CREATE UNIQUE INDEX ASYNC IF NOT EXISTS idx_payment_events_provider_event ON payment_events (provider, provider_event_id);

-- ── doc_counters: per-org document numbering ────────────────────────────────
CREATE TABLE IF NOT EXISTS doc_counters (
  user_id     TEXT NOT NULL,
  kind        TEXT NOT NULL,      -- quote|invoice
  next_value  INTEGER NOT NULL DEFAULT 1,
  PRIMARY KEY (user_id, kind)
);

-- ── share_tokens: public links for quotes / invoices / pay pages ────────────
CREATE TABLE IF NOT EXISTS share_tokens (
  id              TEXT PRIMARY KEY,
  user_id         TEXT NOT NULL,
  kind            TEXT NOT NULL,       -- quote|invoice|pay|portal
  entity_id       TEXT NOT NULL,
  token_hash      TEXT NOT NULL,       -- sha256(token)
  expires_at      TIMESTAMPTZ,
  revoked_at      TIMESTAMPTZ,
  created_at      TIMESTAMPTZ DEFAULT NOW(),
  last_viewed_at  TIMESTAMPTZ
);
CREATE UNIQUE INDEX ASYNC IF NOT EXISTS idx_share_tokens_hash ON share_tokens (token_hash);
CREATE INDEX ASYNC IF NOT EXISTS idx_share_tokens_entity ON share_tokens (kind, entity_id);


-- ==== PHASE 2 LANE D: calendar, booking, client portal ====

-- ── calendars: one or more per org; rules are in the calendar's timezone ────
CREATE TABLE IF NOT EXISTS calendars (
  id         TEXT PRIMARY KEY,
  user_id    TEXT NOT NULL,                 -- org data id
  name       TEXT NOT NULL,
  timezone   TEXT NOT NULL DEFAULT 'UTC',
  color      TEXT,
  created_at TIMESTAMPTZ DEFAULT NOW()
);
CREATE INDEX ASYNC IF NOT EXISTS idx_calendars_user ON calendars (user_id);

-- ── availability_rules: weekly recurring windows (minutes from local midnight)
CREATE TABLE IF NOT EXISTS availability_rules (
  id           TEXT PRIMARY KEY,
  calendar_id  TEXT NOT NULL,
  weekday      INTEGER NOT NULL,            -- 0=Sunday … 6=Saturday
  start_minute INTEGER NOT NULL,
  end_minute   INTEGER NOT NULL,
  created_at   TIMESTAMPTZ DEFAULT NOW()
);
CREATE INDEX ASYNC IF NOT EXISTS idx_availability_rules_calendar ON availability_rules (calendar_id, weekday);

-- ── booking_types: public bookable services ─────────────────────────────────
CREATE TABLE IF NOT EXISTS booking_types (
  id                 TEXT PRIMARY KEY,
  user_id            TEXT NOT NULL,
  calendar_id        TEXT NOT NULL,
  slug               TEXT NOT NULL,
  name               TEXT NOT NULL,
  description        TEXT,
  duration_minutes   INTEGER NOT NULL DEFAULT 30,
  buffer_before      INTEGER NOT NULL DEFAULT 0,
  buffer_after       INTEGER NOT NULL DEFAULT 0,
  min_notice_minutes INTEGER NOT NULL DEFAULT 60,
  max_days_ahead     INTEGER NOT NULL DEFAULT 30,
  price_minor        INTEGER,
  currency           TEXT,
  active             BOOLEAN NOT NULL DEFAULT TRUE,
  created_at         TIMESTAMPTZ DEFAULT NOW()
);
CREATE UNIQUE INDEX ASYNC IF NOT EXISTS idx_booking_types_user_slug ON booking_types (user_id, slug);
CREATE INDEX ASYNC IF NOT EXISTS idx_booking_types_calendar ON booking_types (calendar_id);

-- ── bookings ─────────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS bookings (
  id                TEXT PRIMARY KEY,
  user_id           TEXT NOT NULL,
  calendar_id       TEXT NOT NULL,
  booking_type_id   TEXT,
  contact_id        TEXT,
  name              TEXT NOT NULL,
  email             TEXT,
  phone             TEXT,
  starts_at         TIMESTAMPTZ NOT NULL,
  ends_at           TIMESTAMPTZ NOT NULL,
  status            TEXT NOT NULL DEFAULT 'confirmed',  -- confirmed|cancelled|completed|no_show
  notes             TEXT,
  source            TEXT NOT NULL DEFAULT 'manual',     -- manual|public|agent|portal
  cancel_token_hash TEXT,
  created_at        TIMESTAMPTZ DEFAULT NOW(),
  updated_at        TIMESTAMPTZ DEFAULT NOW()
);
CREATE INDEX ASYNC IF NOT EXISTS idx_bookings_calendar_starts ON bookings (calendar_id, starts_at);
CREATE INDEX ASYNC IF NOT EXISTS idx_bookings_user_starts ON bookings (user_id, starts_at);
CREATE INDEX ASYNC IF NOT EXISTS idx_bookings_contact ON bookings (contact_id);
CREATE INDEX ASYNC IF NOT EXISTS idx_bookings_cancel_token ON bookings (cancel_token_hash);

-- ── calendar_blocks: ad-hoc unavailability ──────────────────────────────────
CREATE TABLE IF NOT EXISTS calendar_blocks (
  id          TEXT PRIMARY KEY,
  calendar_id TEXT NOT NULL,
  starts_at   TIMESTAMPTZ NOT NULL,
  ends_at     TIMESTAMPTZ NOT NULL,
  reason      TEXT
);
CREATE INDEX ASYNC IF NOT EXISTS idx_calendar_blocks_calendar_starts ON calendar_blocks (calendar_id, starts_at);

-- ==== PHASE 2 LANE E: security ====
-- Per-site CORS allow-list for the public lead/widget endpoints.
-- JSON array or comma-separated origins, e.g. '["https://acme.com"]'. NULL = use PUBLIC_WIDGET_ORIGINS env.
ALTER TABLE sites ADD COLUMN IF NOT EXISTS allowed_origins TEXT;

-- ==== PHASE 3 LANE A ====
-- Phase 3 / Lane A: configurable records + workflow primitive
CREATE TABLE IF NOT EXISTS record_types (
  id             TEXT        NOT NULL DEFAULT gen_random_uuid()::text,
  user_id        TEXT        NOT NULL,
  slug           TEXT        NOT NULL,
  name           TEXT        NOT NULL,
  icon           TEXT,
  description    TEXT,
  fields         TEXT        NOT NULL DEFAULT '[]', -- JSON array of field defs
  stages         TEXT        NOT NULL DEFAULT '[]', -- JSON array of {key,label,color}
  views          TEXT        NOT NULL DEFAULT '{}', -- JSON
  copilot_prompt TEXT,
  pack_slug      TEXT,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (id)
);

CREATE UNIQUE INDEX ASYNC IF NOT EXISTS record_types_user_slug ON record_types(user_id, slug);

CREATE TABLE IF NOT EXISTS records (
  id           TEXT        NOT NULL DEFAULT gen_random_uuid()::text,
  user_id      TEXT        NOT NULL,
  type_id      TEXT        NOT NULL,
  title        TEXT        NOT NULL,
  stage        TEXT        NOT NULL,
  data         TEXT        NOT NULL DEFAULT '{}', -- JSON object keyed by field key
  summary      TEXT,
  contact_id   TEXT,
  amount_minor BIGINT,
  currency     TEXT,
  due_at       TIMESTAMPTZ,
  assigned_to  TEXT,
  deleted_at   TIMESTAMPTZ,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (id)
);

CREATE INDEX ASYNC IF NOT EXISTS records_user_type_stage ON records(user_id, type_id, stage);

CREATE INDEX ASYNC IF NOT EXISTS records_user_type_updated ON records(user_id, type_id, updated_at);

CREATE TABLE IF NOT EXISTS record_activity (
  id         TEXT        NOT NULL DEFAULT gen_random_uuid()::text,
  user_id    TEXT        NOT NULL,
  record_id  TEXT        NOT NULL,
  actor_id   TEXT,
  kind       TEXT        NOT NULL DEFAULT 'comment', -- created|moved|updated|comment|linked
  body       TEXT,
  diff       TEXT, -- JSON
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (id)
);

CREATE INDEX ASYNC IF NOT EXISTS record_activity_record ON record_activity(user_id, record_id, created_at);

CREATE TABLE IF NOT EXISTS record_links (
  id          TEXT        NOT NULL DEFAULT gen_random_uuid()::text,
  user_id     TEXT        NOT NULL,
  record_id   TEXT        NOT NULL,
  target_kind TEXT        NOT NULL, -- contact|task|quote|invoice|booking|record
  target_id   TEXT        NOT NULL,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (id)
);

CREATE INDEX ASYNC IF NOT EXISTS record_links_record ON record_links(user_id, record_id);


-- ==== PHASE 3 LANE B ====
-- ── Phase 3 / Lane B: Helpdesk (tickets + SLAs) and Knowledge base ───────────

CREATE TABLE IF NOT EXISTS sla_policies (
  id                      TEXT PRIMARY KEY DEFAULT gen_random_uuid()::text,
  user_id                 TEXT NOT NULL,
  name                    TEXT NOT NULL,
  first_response_minutes  INTEGER NOT NULL DEFAULT 60,
  resolution_minutes      INTEGER NOT NULL DEFAULT 1440,
  business_hours_only     BOOLEAN NOT NULL DEFAULT FALSE,
  priority_overrides      TEXT,                -- JSON: { "urgent": { "first_response_minutes": 15, "resolution_minutes": 240 } }
  is_default              BOOLEAN NOT NULL DEFAULT FALSE,
  created_at              TIMESTAMPTZ DEFAULT NOW()
);
CREATE INDEX ASYNC IF NOT EXISTS idx_sla_policies_user ON sla_policies (user_id);

CREATE TABLE IF NOT EXISTS tickets (
  id                       TEXT PRIMARY KEY DEFAULT gen_random_uuid()::text,
  user_id                  TEXT NOT NULL,
  number                   INTEGER NOT NULL,
  subject                  TEXT NOT NULL,
  status                   TEXT NOT NULL DEFAULT 'open',      -- open|pending|resolved|closed
  priority                 TEXT NOT NULL DEFAULT 'normal',    -- low|normal|high|urgent
  source                   TEXT NOT NULL DEFAULT 'manual',    -- portal|widget|email|sms|whatsapp|manual|agent
  contact_id               TEXT,
  requester_email          TEXT,
  requester_name           TEXT,
  assigned_to              TEXT,
  sla_policy_id            TEXT,
  first_response_due_at    TIMESTAMPTZ,
  resolution_due_at        TIMESTAMPTZ,
  first_responded_at       TIMESTAMPTZ,
  resolved_at              TIMESTAMPTZ,
  breached_first_response  BOOLEAN NOT NULL DEFAULT FALSE,
  breached_resolution      BOOLEAN NOT NULL DEFAULT FALSE,
  escalated_at             TIMESTAMPTZ,
  tags                     TEXT NOT NULL DEFAULT '[]',        -- JSON array
  conversation_id          TEXT,
  created_at               TIMESTAMPTZ DEFAULT NOW(),
  updated_at               TIMESTAMPTZ DEFAULT NOW()
);
CREATE INDEX ASYNC IF NOT EXISTS idx_tickets_user_status ON tickets (user_id, status);
CREATE INDEX ASYNC IF NOT EXISTS idx_tickets_user_resolution_due ON tickets (user_id, resolution_due_at);
CREATE INDEX ASYNC IF NOT EXISTS idx_tickets_user_contact ON tickets (user_id, contact_id);

CREATE TABLE IF NOT EXISTS ticket_messages (
  id           TEXT PRIMARY KEY DEFAULT gen_random_uuid()::text,
  user_id      TEXT NOT NULL,
  ticket_id    TEXT NOT NULL,
  author_kind  TEXT NOT NULL,                    -- agent|customer|ai|system
  author_id    TEXT,
  body         TEXT NOT NULL,
  is_internal  BOOLEAN NOT NULL DEFAULT FALSE,
  created_at   TIMESTAMPTZ DEFAULT NOW()
);
CREATE INDEX ASYNC IF NOT EXISTS idx_ticket_messages_ticket ON ticket_messages (ticket_id, created_at);

CREATE TABLE IF NOT EXISTS ticket_counters (
  user_id      TEXT PRIMARY KEY,
  next_number  INTEGER NOT NULL DEFAULT 1
);

CREATE TABLE IF NOT EXISTS kb_articles (
  id                 TEXT PRIMARY KEY DEFAULT gen_random_uuid()::text,
  user_id            TEXT NOT NULL,
  slug               TEXT NOT NULL,
  title              TEXT NOT NULL,
  body_md            TEXT NOT NULL DEFAULT '',
  excerpt            TEXT,
  category           TEXT,
  tags               TEXT NOT NULL DEFAULT '[]',   -- JSON array
  status             TEXT NOT NULL DEFAULT 'draft', -- draft|published
  is_public          BOOLEAN NOT NULL DEFAULT FALSE,
  views              INTEGER NOT NULL DEFAULT 0,
  source_ticket_ids  TEXT NOT NULL DEFAULT '[]',   -- JSON array
  created_at         TIMESTAMPTZ DEFAULT NOW(),
  updated_at         TIMESTAMPTZ DEFAULT NOW(),
  published_at       TIMESTAMPTZ
);
CREATE UNIQUE INDEX ASYNC IF NOT EXISTS idx_kb_articles_user_slug ON kb_articles (user_id, slug);
CREATE INDEX ASYNC IF NOT EXISTS idx_kb_articles_user_status ON kb_articles (user_id, status);

CREATE TABLE IF NOT EXISTS kb_categories (
  id       TEXT PRIMARY KEY DEFAULT gen_random_uuid()::text,
  user_id  TEXT NOT NULL,
  slug     TEXT NOT NULL,
  name     TEXT NOT NULL,
  sort     INTEGER NOT NULL DEFAULT 0
);
CREATE UNIQUE INDEX ASYNC IF NOT EXISTS idx_kb_categories_user_slug ON kb_categories (user_id, slug);

-- Ticket numbers are unique per org; public help center lists only published+public rows.
CREATE UNIQUE INDEX ASYNC IF NOT EXISTS idx_tickets_user_number ON tickets (user_id, number);
CREATE INDEX ASYNC IF NOT EXISTS idx_tickets_user_first_response_due ON tickets (user_id, first_response_due_at);
CREATE INDEX ASYNC IF NOT EXISTS idx_kb_articles_user_public ON kb_articles (user_id, is_public, status);
CREATE INDEX ASYNC IF NOT EXISTS idx_kb_categories_user_sort ON kb_categories (user_id, sort);


-- ==== PHASE 3 LANE C ====
-- ==== PHASE 3 LANE C: inventory / pricebook, expenses, time, change orders ====
-- DSQL rules: no FKs, JSON stored as TEXT, CREATE INDEX ASYNC, one DDL per statement.
-- All tables are keyed by user_id = organizations.owner_user_id (requireScope().dataId).

-- ── products: pricebook + stock ──────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS products (
  id               TEXT PRIMARY KEY,
  user_id          TEXT NOT NULL,
  sku              TEXT,
  name             TEXT NOT NULL,
  description      TEXT,
  kind             TEXT NOT NULL DEFAULT 'product',   -- product|service|rental
  unit             TEXT NOT NULL DEFAULT 'each',
  unit_price_minor BIGINT NOT NULL DEFAULT 0,
  cost_minor       BIGINT NOT NULL DEFAULT 0,
  currency         TEXT NOT NULL DEFAULT 'USD',
  tax_rate_bp      INTEGER NOT NULL DEFAULT 0,
  track_stock      BOOLEAN NOT NULL DEFAULT FALSE,
  stock_on_hand    INTEGER NOT NULL DEFAULT 0,
  stock_reserved   INTEGER NOT NULL DEFAULT 0,
  reorder_point    INTEGER NOT NULL DEFAULT 0,
  active           BOOLEAN NOT NULL DEFAULT TRUE,
  deleted_at       TIMESTAMPTZ,
  created_at       TIMESTAMPTZ DEFAULT NOW(),
  updated_at       TIMESTAMPTZ DEFAULT NOW()
);
CREATE UNIQUE INDEX ASYNC IF NOT EXISTS idx_products_user_sku ON products (user_id, sku);
CREATE INDEX ASYNC IF NOT EXISTS idx_products_user_name ON products (user_id, name);
CREATE INDEX ASYNC IF NOT EXISTS idx_products_user_kind ON products (user_id, kind);

-- ── stock_movements: append-only ledger ─────────────────────────────────────
CREATE TABLE IF NOT EXISTS stock_movements (
  id          TEXT PRIMARY KEY,
  user_id     TEXT NOT NULL,
  product_id  TEXT NOT NULL,
  kind        TEXT NOT NULL,            -- receive|reserve|release|consume|adjust|checkout|checkin
  qty         INTEGER NOT NULL,         -- signed for adjust; positive otherwise
  ref_kind    TEXT,                     -- quote|invoice|booking|record|checkout|manual
  ref_id      TEXT,
  note        TEXT,
  created_by  TEXT,
  created_at  TIMESTAMPTZ DEFAULT NOW()
);
CREATE INDEX ASYNC IF NOT EXISTS idx_stock_movements_product ON stock_movements (user_id, product_id, created_at);
CREATE INDEX ASYNC IF NOT EXISTS idx_stock_movements_ref ON stock_movements (user_id, ref_kind, ref_id);

-- ── equipment_checkouts: rentals / kit out on a job ─────────────────────────
CREATE TABLE IF NOT EXISTS equipment_checkouts (
  id              TEXT PRIMARY KEY,
  user_id         TEXT NOT NULL,
  product_id      TEXT NOT NULL,
  qty             INTEGER NOT NULL DEFAULT 1,
  checked_out_to  TEXT,                 -- member id, contact name, or free text
  ref_kind        TEXT,
  ref_id          TEXT,
  due_back_at     TIMESTAMPTZ,
  returned_at     TIMESTAMPTZ,
  created_at      TIMESTAMPTZ DEFAULT NOW()
);
CREATE INDEX ASYNC IF NOT EXISTS idx_equipment_checkouts_user ON equipment_checkouts (user_id, returned_at, due_back_at);
CREATE INDEX ASYNC IF NOT EXISTS idx_equipment_checkouts_product ON equipment_checkouts (user_id, product_id);

-- ── expenses ────────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS expenses (
  id            TEXT PRIMARY KEY,
  user_id       TEXT NOT NULL,
  category      TEXT NOT NULL DEFAULT 'general',
  vendor        TEXT,
  description   TEXT,
  amount_minor  BIGINT NOT NULL DEFAULT 0,
  currency      TEXT NOT NULL DEFAULT 'USD',
  tax_minor     BIGINT NOT NULL DEFAULT 0,
  spent_at      TIMESTAMPTZ DEFAULT NOW(),
  receipt_url   TEXT,
  ref_kind      TEXT,                   -- quote|invoice|booking|record|...
  ref_id        TEXT,
  billable      BOOLEAN NOT NULL DEFAULT FALSE,
  invoice_id    TEXT,                   -- set once billed through /api/invoices/[id]/billables
  created_by    TEXT,
  created_at    TIMESTAMPTZ DEFAULT NOW()
);
CREATE INDEX ASYNC IF NOT EXISTS idx_expenses_user_spent ON expenses (user_id, spent_at);
CREATE INDEX ASYNC IF NOT EXISTS idx_expenses_user_ref ON expenses (user_id, ref_kind, ref_id);
CREATE INDEX ASYNC IF NOT EXISTS idx_expenses_invoice ON expenses (invoice_id);

-- ── time_entries ────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS time_entries (
  id           TEXT PRIMARY KEY,
  user_id      TEXT NOT NULL,
  member_id    TEXT,                    -- actor user id (memberships.user_id)
  ref_kind     TEXT,
  ref_id       TEXT,
  description  TEXT,
  started_at   TIMESTAMPTZ NOT NULL,
  ended_at     TIMESTAMPTZ,             -- NULL while the timer runs
  minutes      INTEGER,                 -- NULL while the timer runs
  rate_minor   BIGINT NOT NULL DEFAULT 0, -- per hour
  currency     TEXT NOT NULL DEFAULT 'USD',
  billable     BOOLEAN NOT NULL DEFAULT TRUE,
  invoice_id   TEXT,
  created_at   TIMESTAMPTZ DEFAULT NOW()
);
CREATE INDEX ASYNC IF NOT EXISTS idx_time_entries_user_started ON time_entries (user_id, started_at);
CREATE INDEX ASYNC IF NOT EXISTS idx_time_entries_user_ref ON time_entries (user_id, ref_kind, ref_id);
CREATE INDEX ASYNC IF NOT EXISTS idx_time_entries_member_open ON time_entries (user_id, member_id, ended_at);

-- ── change_orders ───────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS change_orders (
  id           TEXT PRIMARY KEY,
  user_id      TEXT NOT NULL,
  quote_id     TEXT,
  invoice_id   TEXT,
  number       INTEGER NOT NULL,
  title        TEXT NOT NULL,
  description  TEXT,
  items        TEXT NOT NULL DEFAULT '[]', -- JSON [{description, qty, unit_minor, tax_rate_bp, product_id?}]
  delta_minor  BIGINT NOT NULL DEFAULT 0,  -- total of items (may be negative for credits)
  currency     TEXT NOT NULL DEFAULT 'USD',
  status       TEXT NOT NULL DEFAULT 'draft', -- draft|sent|accepted|rejected
  accepted_at  TIMESTAMPTZ,
  created_at   TIMESTAMPTZ DEFAULT NOW(),
  updated_at   TIMESTAMPTZ DEFAULT NOW()
);
CREATE INDEX ASYNC IF NOT EXISTS idx_change_orders_user_created ON change_orders (user_id, created_at);
CREATE INDEX ASYNC IF NOT EXISTS idx_change_orders_quote ON change_orders (user_id, quote_id);
CREATE INDEX ASYNC IF NOT EXISTS idx_change_orders_invoice ON change_orders (user_id, invoice_id);

-- ── co_counters: per-org change-order numbering ─────────────────────────────
CREATE TABLE IF NOT EXISTS co_counters (
  user_id      TEXT PRIMARY KEY,
  next_number  INTEGER NOT NULL DEFAULT 1
);


-- ==== PHASE 3 LANE D ====
-- Phase 3 / Lane D: CSV import jobs, web push subscriptions, crew links
-- DSQL: one DDL per transaction, CREATE INDEX ASYNC only, no foreign keys.

-- ── import_jobs: one row per CSV import (dry runs included) ──────────────────
CREATE TABLE IF NOT EXISTS import_jobs (
  id            TEXT        NOT NULL DEFAULT gen_random_uuid()::text,
  user_id       TEXT        NOT NULL,            -- org data id
  actor_id      TEXT,                            -- signed-in user who ran it
  target        TEXT        NOT NULL,            -- crm_contacts|leads|tasks|products|expenses
  status        TEXT        NOT NULL DEFAULT 'done', -- dry_run|done|failed
  dry_run       BOOLEAN     NOT NULL DEFAULT FALSE,
  row_count     INTEGER     NOT NULL DEFAULT 0,
  inserted      INTEGER     NOT NULL DEFAULT 0,
  skipped       INTEGER     NOT NULL DEFAULT 0,
  error_count   INTEGER     NOT NULL DEFAULT 0,
  mapping       TEXT        NOT NULL DEFAULT '{}', -- JSON {field: header}
  errors        TEXT        NOT NULL DEFAULT '[]', -- JSON array (first 50)
  file_name     TEXT,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (id)
);

CREATE INDEX ASYNC IF NOT EXISTS import_jobs_user_created ON import_jobs(user_id, created_at);

-- ── push_subscriptions: Web Push endpoints per device ────────────────────────
CREATE TABLE IF NOT EXISTS push_subscriptions (
  id          TEXT        NOT NULL DEFAULT gen_random_uuid()::text,
  user_id     TEXT        NOT NULL,              -- org data id (deliverPushForUser key)
  member_id   TEXT,                              -- signed-in user who subscribed
  endpoint    TEXT        NOT NULL,
  keys        TEXT        NOT NULL,              -- JSON {p256dh, auth}
  user_agent  TEXT,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (id)
);

CREATE UNIQUE INDEX ASYNC IF NOT EXISTS push_subscriptions_endpoint ON push_subscriptions(endpoint);

CREATE INDEX ASYNC IF NOT EXISTS push_subscriptions_user ON push_subscriptions(user_id);

-- ── crew links reuse share_tokens (kind = 'crew'); add a human label ─────────
ALTER TABLE share_tokens ADD COLUMN IF NOT EXISTS label TEXT;


-- ==== PHASE 3 LANE E ====
-- ── Phase 3 / Lane E: white-label org branding ──────────────────────────────
-- One row per org, keyed by the org's data id (owner_user_id) like every other
-- module table. Org locale / currency / timezone live in organizations.settings
-- (JSON TEXT) and need no migration.

CREATE TABLE IF NOT EXISTS org_branding (
  user_id        TEXT PRIMARY KEY,
  brand_name     TEXT,
  logo_url       TEXT,
  primary_color  TEXT,                 -- #rrggbb
  accent_color   TEXT,                 -- #rrggbb
  email_footer   TEXT,
  custom_domain  TEXT,
  support_email  TEXT,
  favicon_url    TEXT,
  updated_at     TIMESTAMPTZ NOT NULL DEFAULT NOW()
);


-- ==== PHASE 4 LANE A ====
-- Phase 4 / Lane A: public REST API v1 + outbound webhooks
-- DSQL rules: no FKs, JSON as TEXT, CREATE INDEX ASYNC, one DDL per transaction.

-- Idempotency store for POST /api/v1/* with an `Idempotency-Key` header.
-- Rows older than 24h are ignored and lazily deleted.
CREATE TABLE IF NOT EXISTS api_idempotency (
  id            TEXT        NOT NULL DEFAULT gen_random_uuid()::text,
  user_id       TEXT        NOT NULL,
  key           TEXT        NOT NULL,
  request_hash  TEXT        NOT NULL,           -- sha256(method + path + body)
  status        TEXT        NOT NULL DEFAULT 'pending', -- pending|completed
  response_json TEXT,                           -- {"status":201,"body":{...}}
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (id)
);

CREATE UNIQUE INDEX ASYNC IF NOT EXISTS api_idempotency_user_key ON api_idempotency(user_id, key);

CREATE INDEX ASYNC IF NOT EXISTS api_idempotency_created ON api_idempotency(created_at);

-- Outbound webhook subscriptions (one row per endpoint).
CREATE TABLE IF NOT EXISTS webhook_subscriptions (
  id              TEXT        NOT NULL DEFAULT gen_random_uuid()::text,
  user_id         TEXT        NOT NULL,          -- org data id (owner_user_id)
  url             TEXT        NOT NULL,
  secret          TEXT        NOT NULL,          -- "v1:…" encrypted (secure-store) or "plain:…"
  event_types     TEXT        NOT NULL DEFAULT '["*"]', -- JSON array; "*" = everything
  active          BOOLEAN     NOT NULL DEFAULT TRUE,
  description     TEXT,
  created_by      TEXT,                          -- user id or "api_key:<id>"
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  last_success_at TIMESTAMPTZ,
  last_failure_at TIMESTAMPTZ,
  failure_count   INTEGER     NOT NULL DEFAULT 0, -- consecutive failures; 20 auto-disables
  PRIMARY KEY (id)
);

CREATE INDEX ASYNC IF NOT EXISTS webhook_subscriptions_user ON webhook_subscriptions(user_id, active);

-- One delivery attempt record per (subscription, event). Retried in place.
CREATE TABLE IF NOT EXISTS webhook_deliveries (
  id              TEXT        NOT NULL DEFAULT gen_random_uuid()::text,
  user_id         TEXT        NOT NULL,
  subscription_id TEXT        NOT NULL,
  event_id        TEXT,                          -- events.id (NULL for test pings)
  event_type      TEXT        NOT NULL,
  payload         TEXT        NOT NULL,          -- JSON body exactly as signed/sent
  status          TEXT        NOT NULL DEFAULT 'queued', -- queued|delivering|delivered|failed|dead
  attempts        INTEGER     NOT NULL DEFAULT 0,
  next_attempt_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  response_status INTEGER,
  response_ms     INTEGER,
  error           TEXT,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  delivered_at    TIMESTAMPTZ,
  PRIMARY KEY (id)
);

CREATE INDEX ASYNC IF NOT EXISTS webhook_deliveries_due ON webhook_deliveries(status, next_attempt_at);

CREATE INDEX ASYNC IF NOT EXISTS webhook_deliveries_sub ON webhook_deliveries(subscription_id, created_at);

CREATE INDEX ASYNC IF NOT EXISTS webhook_deliveries_user ON webhook_deliveries(user_id, created_at);

-- Fan-out watermark: the last `events` row turned into deliveries.
CREATE TABLE IF NOT EXISTS webhook_cursors (
  name               TEXT        NOT NULL,       -- 'events'
  last_event_at      TIMESTAMPTZ,
  last_event_id      TEXT,
  updated_at         TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (name)
);

-- Keyset pagination for the public API reads (created_at DESC, id DESC).
CREATE INDEX ASYNC IF NOT EXISTS crm_contacts_user_created ON crm_contacts(user_id, created_at, id);

CREATE INDEX ASYNC IF NOT EXISTS events_user_created_id ON events(user_id, created_at, id);


-- ==== PHASE 4 LANE B ====
-- ── Phase 4 / Lane B: AI credits, outcome pricing, eval harness, corrections-as-memory ──
-- DSQL dialect: TEXT ids, no FKs, CREATE INDEX ASYNC, no partial indexes.

-- ── Credits ──────────────────────────────────────────────────────────────────

-- One row per user; `balance` is the single source of truth for the current
-- balance. Writers update it with `WHERE balance = <expected>` (optimistic
-- concurrency) and only then append the ledger row, so two parallel charges
-- can never both read the same starting balance and both win.
CREATE TABLE IF NOT EXISTS ai_credit_accounts (
  user_id     TEXT PRIMARY KEY,
  balance     BIGINT NOT NULL DEFAULT 0,          -- credits; 1 credit = 1/1000 USD
  updated_at  TIMESTAMPTZ DEFAULT NOW()
);

-- Append-only ledger. `credits` is signed (purchases/grants positive, usage/
-- outcome negative); `balance_after` is the account balance once this row
-- was applied, so the history is auditable without replaying it.
CREATE TABLE IF NOT EXISTS ai_credit_ledger (
  id             TEXT PRIMARY KEY,
  user_id        TEXT NOT NULL,
  kind           TEXT NOT NULL,                    -- purchase|grant|usage|outcome|refund|adjustment
  credits        BIGINT NOT NULL,
  balance_after  BIGINT NOT NULL,
  ref_kind       TEXT,                             -- usage|run|purchase|signup|manual
  ref_id         TEXT,
  note           TEXT,
  created_at     TIMESTAMPTZ DEFAULT NOW()
);
CREATE INDEX ASYNC IF NOT EXISTS idx_ai_credit_ledger_user ON ai_credit_ledger (user_id, created_at);
-- Idempotency: one ledger row per (kind, ref). Outcome charges key on the run
-- id, purchases on the purchase id, the free grant on the user id.
CREATE UNIQUE INDEX ASYNC IF NOT EXISTS idx_ai_credit_ledger_ref ON ai_credit_ledger (user_id, kind, ref_kind, ref_id);

-- Credit pack purchases. The pack catalog itself lives in code
-- (src/lib/credits/packs.ts). `token_hash` is the sha256 of the public
-- checkout token used by /p/credits/<token>, mirroring share_tokens.
CREATE TABLE IF NOT EXISTS ai_credit_purchases (
  id            TEXT PRIMARY KEY,
  user_id       TEXT NOT NULL,
  pack_id       TEXT NOT NULL,
  credits       BIGINT NOT NULL,
  amount_minor  BIGINT NOT NULL,
  currency      TEXT NOT NULL DEFAULT 'USD',
  provider      TEXT NOT NULL,                     -- simulated|stripe|razorpay
  provider_ref  TEXT,
  status        TEXT NOT NULL DEFAULT 'pending',   -- pending|paid|failed
  token_hash    TEXT,
  created_at    TIMESTAMPTZ DEFAULT NOW(),
  paid_at       TIMESTAMPTZ
);
CREATE INDEX ASYNC IF NOT EXISTS idx_ai_credit_purchases_user ON ai_credit_purchases (user_id, created_at);
CREATE INDEX ASYNC IF NOT EXISTS idx_ai_credit_purchases_ref ON ai_credit_purchases (provider, provider_ref);
CREATE UNIQUE INDEX ASYNC IF NOT EXISTS idx_ai_credit_purchases_token ON ai_credit_purchases (token_hash);

-- Enforcement toggle: when on, model calls stop once the balance is exhausted.
ALTER TABLE ai_budgets ADD COLUMN IF NOT EXISTS credits_enforced BOOLEAN DEFAULT FALSE;

-- Outcome pricing: charge `outcome_price_credits` once per run that ends with
-- `outcome_event` (an events-bus type such as booking.created) having fired.
ALTER TABLE agents ADD COLUMN IF NOT EXISTS outcome_event TEXT;
ALTER TABLE agents ADD COLUMN IF NOT EXISTS outcome_price_credits BIGINT;

-- ── Evaluation harness ───────────────────────────────────────────────────────

CREATE TABLE IF NOT EXISTS agent_evals (
  id          TEXT PRIMARY KEY DEFAULT gen_random_uuid()::text,
  user_id     TEXT NOT NULL,
  agent_id    TEXT NOT NULL,                       -- agents.id (uuid as text)
  name        TEXT NOT NULL,
  cases       TEXT NOT NULL DEFAULT '[]',          -- JSON [{ input, expected, rubric }]
  created_at  TIMESTAMPTZ DEFAULT NOW(),
  updated_at  TIMESTAMPTZ DEFAULT NOW()
);
CREATE INDEX ASYNC IF NOT EXISTS idx_agent_evals_agent ON agent_evals (user_id, agent_id, created_at);

CREATE TABLE IF NOT EXISTS agent_eval_runs (
  id           TEXT PRIMARY KEY DEFAULT gen_random_uuid()::text,
  user_id      TEXT NOT NULL,
  eval_id      TEXT NOT NULL,
  agent_id     TEXT NOT NULL,
  status       TEXT NOT NULL DEFAULT 'queued',     -- queued|running|done|failed
  score        INTEGER,                            -- 0..100 mean across cases
  results      TEXT,                               -- JSON [{ idx, input, expected, output, score, reasons, transcript, cost_micros }]
  model        TEXT,
  cost_micros  BIGINT DEFAULT 0,
  error        TEXT,
  created_at   TIMESTAMPTZ DEFAULT NOW(),
  finished_at  TIMESTAMPTZ
);
CREATE INDEX ASYNC IF NOT EXISTS idx_agent_eval_runs_eval ON agent_eval_runs (user_id, eval_id, created_at);

-- ── Corrections-as-memory ────────────────────────────────────────────────────
-- `agent_corrections` already exists (original_text / corrected_text / context);
-- extend it with provenance and the vector reference.
ALTER TABLE agent_corrections ADD COLUMN IF NOT EXISTS run_id TEXT;
ALTER TABLE agent_corrections ADD COLUMN IF NOT EXISTS step_id TEXT;
ALTER TABLE agent_corrections ADD COLUMN IF NOT EXISTS note TEXT;
ALTER TABLE agent_corrections ADD COLUMN IF NOT EXISTS embedding_ref TEXT;   -- pinecone file id: corr:<id>


-- ==== PHASE 4 LANE C ====
-- ==== PHASE 4 LANE C: marketplace, e-sign / PDF fingerprints, quote lifecycle ====
-- DSQL rules: no FKs, JSON stored as TEXT, CREATE INDEX ASYNC, one DDL per statement,
-- no DEFAULT on ADD COLUMN (the app fills values).
-- All tables are keyed by user_id = organizations.owner_user_id (requireScope().dataId).

-- ── marketplace_listings: portable agents / playbooks / automations / record packs ──
CREATE TABLE IF NOT EXISTS marketplace_listings (
  id             TEXT PRIMARY KEY,
  user_id        TEXT NOT NULL,                 -- publisher org data id
  kind           TEXT NOT NULL,                 -- agent|playbook|automation|pack
  slug           TEXT NOT NULL,
  title          TEXT NOT NULL,
  summary        TEXT,
  description_md TEXT,
  category       TEXT,
  tags           TEXT NOT NULL DEFAULT '[]',    -- JSON array of strings
  definition     TEXT NOT NULL DEFAULT '{}',    -- JSON: the portable spec (see src/lib/marketplace/types.ts)
  version        INTEGER NOT NULL DEFAULT 1,
  visibility     TEXT NOT NULL DEFAULT 'private', -- private|org|public
  install_count  INTEGER NOT NULL DEFAULT 0,
  rating_sum     INTEGER NOT NULL DEFAULT 0,
  rating_count   INTEGER NOT NULL DEFAULT 0,
  created_at     TIMESTAMPTZ DEFAULT NOW(),
  updated_at     TIMESTAMPTZ DEFAULT NOW(),
  published_at   TIMESTAMPTZ
);
CREATE UNIQUE INDEX ASYNC IF NOT EXISTS idx_marketplace_listings_user_slug ON marketplace_listings (user_id, slug);
CREATE INDEX ASYNC IF NOT EXISTS idx_marketplace_listings_visibility ON marketplace_listings (visibility, kind, published_at);
CREATE INDEX ASYNC IF NOT EXISTS idx_marketplace_listings_user ON marketplace_listings (user_id, updated_at);

-- ── marketplace_installs: which org installed what (idempotent per listing+version) ──
CREATE TABLE IF NOT EXISTS marketplace_installs (
  id                     TEXT PRIMARY KEY,
  user_id                TEXT NOT NULL,         -- installing org data id
  listing_id             TEXT NOT NULL,         -- marketplace_listings.id or a builtin:* id
  version                INTEGER NOT NULL DEFAULT 1,
  installed_entity_kind  TEXT NOT NULL,         -- agent|playbook|automation|pack
  installed_entity_id    TEXT NOT NULL,
  created_at             TIMESTAMPTZ DEFAULT NOW()
);
CREATE INDEX ASYNC IF NOT EXISTS idx_marketplace_installs_user_listing ON marketplace_installs (user_id, listing_id, version);

-- ── marketplace_reviews ─────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS marketplace_reviews (
  id          TEXT PRIMARY KEY,
  user_id     TEXT NOT NULL,                    -- reviewing org data id
  listing_id  TEXT NOT NULL,
  rating      INTEGER NOT NULL,                 -- 1..5
  body        TEXT,
  created_at  TIMESTAMPTZ DEFAULT NOW()
);
CREATE INDEX ASYNC IF NOT EXISTS idx_marketplace_reviews_listing ON marketplace_reviews (listing_id, created_at);
CREATE UNIQUE INDEX ASYNC IF NOT EXISTS idx_marketplace_reviews_user_listing ON marketplace_reviews (user_id, listing_id);

-- ── e-sign: typed signature + document fingerprints on acceptances ──────────
ALTER TABLE quote_acceptances ADD COLUMN IF NOT EXISTS signature_text TEXT;
ALTER TABLE quote_acceptances ADD COLUMN IF NOT EXISTS document_hash TEXT;         -- sha256 of the unsigned PDF bytes
ALTER TABLE quote_acceptances ADD COLUMN IF NOT EXISTS signed_document_hash TEXT;  -- sha256 of the stamped PDF bytes

-- ── quote lifecycle: decline / expiry bookkeeping ───────────────────────────
ALTER TABLE quotes ADD COLUMN IF NOT EXISTS declined_at TIMESTAMPTZ;
ALTER TABLE quotes ADD COLUMN IF NOT EXISTS decline_reason TEXT;
ALTER TABLE quotes ADD COLUMN IF NOT EXISTS expired_at TIMESTAMPTZ;
CREATE INDEX ASYNC IF NOT EXISTS idx_quotes_status_valid_until ON quotes (status, valid_until);


-- ==== PHASE 4 LANE D ====
-- ── Phase 4 / Lane D: email inbox sync + outbound voice campaigns ────────────
-- DSQL: one DDL per statement, no FKs, JSON as TEXT, CREATE INDEX ASYNC.

-- Mail accounts (OAuth / simulated). `auth` is encrypted via src/lib/secure-store.ts.
CREATE TABLE IF NOT EXISTS mail_accounts (
  id            TEXT PRIMARY KEY DEFAULT gen_random_uuid()::text,
  user_id       TEXT NOT NULL,
  provider      TEXT NOT NULL,                 -- gmail | outlook | imap | simulated
  email         TEXT NOT NULL,
  display_name  TEXT,
  auth          TEXT,                          -- encrypted JSON: {access_token, refresh_token, expires_at} or imap creds
  sync_cursor   TEXT,                          -- Gmail historyId / Graph deltaLink / IMAP uidnext
  status        TEXT NOT NULL DEFAULT 'connected', -- connected | error | disabled
  last_sync_at  TIMESTAMPTZ,
  last_error    TEXT,
  created_at    TIMESTAMPTZ DEFAULT NOW()
);
CREATE INDEX ASYNC IF NOT EXISTS idx_mail_accounts_user ON mail_accounts (user_id);

CREATE TABLE IF NOT EXISTS mail_messages (
  id                  TEXT PRIMARY KEY DEFAULT gen_random_uuid()::text,
  user_id             TEXT NOT NULL,
  account_id          TEXT NOT NULL,
  provider_message_id TEXT NOT NULL,
  thread_id           TEXT,
  conversation_id     TEXT,                    -- messaging_conversations.id
  direction           TEXT NOT NULL DEFAULT 'in', -- in | out
  from_addr           TEXT,
  to_addrs            TEXT NOT NULL DEFAULT '[]', -- JSON array of addresses
  subject             TEXT,
  snippet             TEXT,
  body_text           TEXT,
  body_html           TEXT,
  received_at         TIMESTAMPTZ,
  is_read             BOOLEAN NOT NULL DEFAULT FALSE,
  labels              TEXT NOT NULL DEFAULT '[]', -- JSON array
  created_at          TIMESTAMPTZ DEFAULT NOW()
);
CREATE UNIQUE INDEX ASYNC IF NOT EXISTS uq_mail_messages_account_provider ON mail_messages (account_id, provider_message_id);
CREATE INDEX ASYNC IF NOT EXISTS idx_mail_messages_user_received ON mail_messages (user_id, received_at);
CREATE INDEX ASYNC IF NOT EXISTS idx_mail_messages_conversation ON mail_messages (conversation_id);

-- Email threads map onto the unified inbox; these columns let a thread be found again.
ALTER TABLE messaging_conversations ADD COLUMN IF NOT EXISTS thread_key TEXT;
ALTER TABLE messaging_conversations ADD COLUMN IF NOT EXISTS contact_id TEXT;
CREATE INDEX ASYNC IF NOT EXISTS idx_messaging_conv_thread ON messaging_conversations (user_id, thread_key);

-- Outbound voice campaigns
CREATE TABLE IF NOT EXISTS voice_campaigns (
  id            TEXT PRIMARY KEY DEFAULT gen_random_uuid()::text,
  user_id       TEXT NOT NULL,
  name          TEXT NOT NULL,
  script        TEXT NOT NULL,                 -- supports {{first_name}} {{full_name}} {{company}}
  voice         TEXT NOT NULL DEFAULT 'Polly.Joanna',
  status        TEXT NOT NULL DEFAULT 'draft', -- draft | scheduled | running | paused | done
  schedule_at   TIMESTAMPTZ,
  window_start  TEXT NOT NULL DEFAULT '09:00', -- HH:MM local to `timezone`
  window_end    TEXT NOT NULL DEFAULT '18:00',
  timezone      TEXT NOT NULL DEFAULT 'UTC',
  max_attempts  INTEGER NOT NULL DEFAULT 2,
  created_by    TEXT,
  created_at    TIMESTAMPTZ DEFAULT NOW(),
  updated_at    TIMESTAMPTZ DEFAULT NOW()
);
CREATE INDEX ASYNC IF NOT EXISTS idx_voice_campaigns_user_status ON voice_campaigns (user_id, status);

CREATE TABLE IF NOT EXISTS voice_campaign_targets (
  id              TEXT PRIMARY KEY DEFAULT gen_random_uuid()::text,
  user_id         TEXT NOT NULL,
  campaign_id     TEXT NOT NULL,
  contact_id      TEXT,
  phone           TEXT NOT NULL,
  first_name      TEXT,
  status          TEXT NOT NULL DEFAULT 'queued', -- queued | calling | answered | voicemail | no_answer | failed | opted_out | done
  attempts        INTEGER NOT NULL DEFAULT 0,
  last_attempt_at TIMESTAMPTZ,
  call_sid        TEXT,
  outcome         TEXT,                        -- JSON: {digits, answered_by, duration_s, simulated, ...}
  created_at      TIMESTAMPTZ DEFAULT NOW()
);
CREATE INDEX ASYNC IF NOT EXISTS idx_voice_targets_campaign_status ON voice_campaign_targets (campaign_id, status);
CREATE INDEX ASYNC IF NOT EXISTS idx_voice_targets_user ON voice_campaign_targets (user_id);

CREATE TABLE IF NOT EXISTS voice_calls (
  id            TEXT PRIMARY KEY DEFAULT gen_random_uuid()::text,
  user_id       TEXT NOT NULL,
  campaign_id   TEXT,
  target_id     TEXT,
  call_sid      TEXT,
  direction     TEXT NOT NULL DEFAULT 'outbound',
  status        TEXT NOT NULL DEFAULT 'queued', -- queued | in_progress | completed | no_answer | busy | failed | simulated
  duration_s    INTEGER,
  recording_url TEXT,
  transcript    TEXT,
  created_at    TIMESTAMPTZ DEFAULT NOW()
);
CREATE INDEX ASYNC IF NOT EXISTS idx_voice_calls_user_created ON voice_calls (user_id, created_at);
CREATE INDEX ASYNC IF NOT EXISTS idx_voice_calls_campaign ON voice_calls (campaign_id);

-- Do-not-call / do-not-contact list
CREATE TABLE IF NOT EXISTS contact_optouts (
  id          TEXT PRIMARY KEY DEFAULT gen_random_uuid()::text,
  user_id     TEXT NOT NULL,
  contact_id  TEXT,
  phone       TEXT,
  email       TEXT,
  channel     TEXT NOT NULL DEFAULT 'voice',  -- voice | sms | email | all
  reason      TEXT,
  created_at  TIMESTAMPTZ DEFAULT NOW()
);
CREATE INDEX ASYNC IF NOT EXISTS idx_contact_optouts_user_phone ON contact_optouts (user_id, phone);


-- ==== PHASE 4 LANE E ====
-- ==== PHASE 4 LANE E: agency mode, SCIM 2.0 / SSO readiness, optimization AI ====
-- DSQL rules: no FKs, JSON stored as TEXT, CREATE INDEX ASYNC, one DDL per statement.

-- ── organizations: agency hierarchy ─────────────────────────────────────────
-- kind: standard | agency | client. A client org is owned by an agency org
-- (parent_org_id) and its owner_user_id is a synthetic data id equal to the
-- client org's own id (see src/lib/agency/orgs.ts). archived_at soft-deletes.
ALTER TABLE organizations ADD COLUMN IF NOT EXISTS parent_org_id TEXT;
ALTER TABLE organizations ADD COLUMN IF NOT EXISTS kind TEXT DEFAULT 'standard';
ALTER TABLE organizations ADD COLUMN IF NOT EXISTS archived_at TIMESTAMPTZ;
CREATE INDEX ASYNC IF NOT EXISTS idx_organizations_parent ON organizations (parent_org_id);

-- ── scim_tokens: bearer tokens for the SCIM 2.0 provisioning endpoint ───────
-- user_id is the org data id (organizations.owner_user_id). Only the SHA-256
-- of the token is stored; the plaintext is shown once at creation.
CREATE TABLE IF NOT EXISTS scim_tokens (
  id           TEXT PRIMARY KEY,
  user_id      TEXT NOT NULL,
  name         TEXT NOT NULL,
  token_hash   TEXT NOT NULL,
  created_at   TIMESTAMPTZ DEFAULT NOW(),
  last_used_at TIMESTAMPTZ,
  revoked_at   TIMESTAMPTZ
);
CREATE UNIQUE INDEX ASYNC IF NOT EXISTS idx_scim_tokens_hash ON scim_tokens (token_hash);
CREATE INDEX ASYNC IF NOT EXISTS idx_scim_tokens_user ON scim_tokens (user_id, revoked_at);

-- ── sso_domains: email domain → Supabase SAML provider id ───────────────────
CREATE TABLE IF NOT EXISTS sso_domains (
  id          TEXT PRIMARY KEY,
  user_id     TEXT NOT NULL,
  domain      TEXT NOT NULL,
  provider_id TEXT,
  created_at  TIMESTAMPTZ DEFAULT NOW()
);
CREATE UNIQUE INDEX ASYNC IF NOT EXISTS idx_sso_domains_domain ON sso_domains (domain);
CREATE INDEX ASYNC IF NOT EXISTS idx_sso_domains_user ON sso_domains (user_id);


-- ==== PHASE 5 LANE A ====
-- Phase 5 / Lane A: platform hardening
-- DSQL rules: no FKs, no triggers, JSON as TEXT, CREATE INDEX ASYNC, one statement per block, no DEFAULT on ADD COLUMN.

-- Shared fixed-window rate limiter (RATE_LIMIT_STORE=db). Pruned by pruneRateLimits().
CREATE TABLE IF NOT EXISTS rate_limits (
  key          TEXT PRIMARY KEY,
  count        INTEGER NOT NULL DEFAULT 0,
  window_start TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at   TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX ASYNC IF NOT EXISTS idx_rate_limits_updated ON rate_limits (updated_at);

-- Quote OTP challenges now carry a purpose (accept | decline) so codes are not interchangeable.
ALTER TABLE quote_acceptances ADD COLUMN IF NOT EXISTS purpose TEXT;

-- SSO domain DNS verification (TXT record _kernelhub-verification.<domain> or apex).
ALTER TABLE sso_domains ADD COLUMN IF NOT EXISTS verification_token TEXT;

ALTER TABLE sso_domains ADD COLUMN IF NOT EXISTS verified_at TIMESTAMPTZ;

ALTER TABLE sso_domains ADD COLUMN IF NOT EXISTS last_verify_error TEXT;

-- Deduplicated application errors (fingerprint = sha1(route + first line of message)).
CREATE TABLE IF NOT EXISTS app_errors (
  id          TEXT PRIMARY KEY,
  user_id     TEXT,
  route       TEXT NOT NULL,
  method      TEXT,
  status      INTEGER,
  message     TEXT NOT NULL,
  stack       TEXT,
  fingerprint TEXT NOT NULL,
  count       INTEGER NOT NULL DEFAULT 1,
  first_seen  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  last_seen   TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX ASYNC IF NOT EXISTS idx_app_errors_fingerprint ON app_errors (fingerprint);

CREATE INDEX ASYNC IF NOT EXISTS idx_app_errors_last_seen ON app_errors (last_seen);

-- Small key/value state for the system health page (cron last tick etc.). `value` is JSON TEXT.
CREATE TABLE IF NOT EXISTS system_state (
  key        TEXT PRIMARY KEY,
  value      TEXT,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);


-- ==== PHASE 5 LANE B ====
-- Phase 5 / Lane B: accounting live sync (QuickBooks Online, Xero, simulated).
-- Aurora DSQL: no FKs, no triggers, no sequences; JSON as TEXT; one statement per block.

CREATE TABLE IF NOT EXISTS accounting_connections (
  id            TEXT PRIMARY KEY DEFAULT gen_random_uuid()::text,
  user_id       TEXT NOT NULL,                    -- org data id
  provider      TEXT NOT NULL,                    -- quickbooks | xero | simulated
  auth          TEXT,                             -- encrypted JSON {access_token, refresh_token, expires_at}
  realm_id      TEXT,                             -- QBO company (realmId)
  tenant_id     TEXT,                             -- Xero tenant id
  company_name  TEXT,
  status        TEXT NOT NULL DEFAULT 'connected', -- connected | error | disabled
  sync_cursor   TEXT,                             -- pull watermark (ISO timestamp)
  last_sync_at  TIMESTAMPTZ,
  last_error    TEXT,
  settings      TEXT NOT NULL DEFAULT '{}',       -- JSON account mappings
  created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX ASYNC IF NOT EXISTS idx_accounting_connections_user ON accounting_connections (user_id);

CREATE TABLE IF NOT EXISTS accounting_links (
  id                TEXT PRIMARY KEY DEFAULT gen_random_uuid()::text,
  user_id           TEXT NOT NULL,
  connection_id     TEXT NOT NULL,
  entity_kind       TEXT NOT NULL,                -- contact | invoice | payment | expense | product
  entity_id         TEXT NOT NULL,
  remote_id         TEXT,
  remote_updated_at TIMESTAMPTZ,
  remote_meta       TEXT,                         -- JSON: {syncToken} (QBO) etc.
  last_pushed_at    TIMESTAMPTZ,
  last_pulled_at    TIMESTAMPTZ,
  hash              TEXT,                         -- sha256 of the last pushed payload
  error             TEXT,
  created_at        TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX ASYNC IF NOT EXISTS uq_accounting_links_entity ON accounting_links (connection_id, entity_kind, entity_id);

CREATE INDEX ASYNC IF NOT EXISTS idx_accounting_links_remote ON accounting_links (connection_id, entity_kind, remote_id);

CREATE INDEX ASYNC IF NOT EXISTS idx_accounting_links_user_kind ON accounting_links (user_id, entity_kind);

CREATE TABLE IF NOT EXISTS accounting_sync_log (
  id            TEXT PRIMARY KEY DEFAULT gen_random_uuid()::text,
  user_id       TEXT NOT NULL,
  connection_id TEXT NOT NULL,
  direction     TEXT NOT NULL,                    -- push | pull
  entity_kind   TEXT,
  entity_id     TEXT,
  remote_id     TEXT,
  status        TEXT NOT NULL,                    -- ok | error | skipped
  message       TEXT,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX ASYNC IF NOT EXISTS idx_accounting_sync_log_conn ON accounting_sync_log (connection_id, created_at);

CREATE TABLE IF NOT EXISTS accounting_cursors (
  name          TEXT PRIMARY KEY,                 -- 'events'
  last_event_at TIMESTAMPTZ,
  last_event_id TEXT,
  updated_at    TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS accounting_sim_objects (
  id            TEXT PRIMARY KEY DEFAULT gen_random_uuid()::text,
  user_id       TEXT NOT NULL,
  connection_id TEXT NOT NULL,
  kind          TEXT NOT NULL,                    -- Customer | Invoice | Payment | Purchase | Item
  remote_id     TEXT NOT NULL,
  source        TEXT NOT NULL DEFAULT 'push',     -- push (we sent it) | remote (created in the "accounting system")
  payload       TEXT NOT NULL,                    -- JSON exactly as it would be sent
  created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at    TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX ASYNC IF NOT EXISTS idx_accounting_sim_conn ON accounting_sim_objects (connection_id, kind, created_at);


-- ==== PHASE 5 LANE C ====
-- Phase 5 / Lane C: home dashboard, onboarding, demo data
-- DSQL rules: no FKs, no triggers, JSON as TEXT, CREATE INDEX ASYNC, one statement per block, no DEFAULT on ADD COLUMN.

-- Registry of rows created by the demo seeder so "Clear sample data" removes only those rows.
-- entity = contact|quote|invoice|booking|ticket|task|record|product|expense|time_entry|outbox|booking_type
CREATE TABLE IF NOT EXISTS demo_seed_rows (
  id         TEXT PRIMARY KEY,
  user_id    TEXT NOT NULL,
  entity     TEXT NOT NULL,
  entity_id  TEXT NOT NULL,
  created_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE INDEX ASYNC IF NOT EXISTS idx_demo_seed_rows_user ON demo_seed_rows (user_id, entity);


-- ==== PHASE 5 LANE D ====
-- Phase 5 / Lane D: privacy, compliance, data lifecycle (DPDP / GDPR controls)
-- DSQL rules: no FKs, no triggers, no sequences, JSON as TEXT, ids TEXT PK,
-- CREATE INDEX ASYNC, one statement per block, no DEFAULT on ADD COLUMN.

-- Consent ledger: append-only, one row per grant/withdrawal per purpose.
-- Current state is derived (latest row wins), never stored as a boolean.
-- subject_kind 'tombstone' rows carry sha256(email|phone) in subject_id so an
-- erased subject's opt-out stays effective after their PII is gone.
CREATE TABLE IF NOT EXISTS consent_records (
  id            TEXT        NOT NULL DEFAULT gen_random_uuid()::text,
  user_id       TEXT        NOT NULL,            -- org data id (owner_user_id)
  subject_kind  TEXT        NOT NULL,            -- contact|lead|member|tombstone
  subject_id    TEXT        NOT NULL,
  purpose       TEXT        NOT NULL,            -- marketing_email|marketing_sms|marketing_voice|transactional|analytics|portal
  status        TEXT        NOT NULL,            -- granted|withdrawn
  source        TEXT        NOT NULL DEFAULT 'manual', -- form|portal|import|manual|api
  evidence      TEXT,                            -- JSON {ip, ua, text_version, notice_version, text}
  occurred_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (id)
);

CREATE INDEX ASYNC IF NOT EXISTS consent_records_subject ON consent_records(user_id, subject_kind, subject_id, purpose, occurred_at);

-- Versioned privacy notices. Rows are never updated: publishing creates a new version.
CREATE TABLE IF NOT EXISTS privacy_notices (
  id            TEXT        NOT NULL DEFAULT gen_random_uuid()::text,
  user_id       TEXT        NOT NULL,
  version       INTEGER     NOT NULL,
  locale        TEXT        NOT NULL DEFAULT 'en',
  body_md       TEXT        NOT NULL,
  published_at  TIMESTAMPTZ,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (id)
);

CREATE INDEX ASYNC IF NOT EXISTS privacy_notices_user_version ON privacy_notices(user_id, locale, version);

-- Data subject requests (access / erasure / correction / portability / nomination).
CREATE TABLE IF NOT EXISTS dsr_requests (
  id                 TEXT        NOT NULL DEFAULT gen_random_uuid()::text,
  user_id            TEXT        NOT NULL,
  subject_kind       TEXT        NOT NULL,       -- contact|lead
  subject_id         TEXT        NOT NULL,
  subject_email      TEXT,
  kind               TEXT        NOT NULL,       -- access|erasure|correction|portability|nomination
  status             TEXT        NOT NULL DEFAULT 'received', -- received|verifying|in_progress|completed|rejected
  source             TEXT        NOT NULL DEFAULT 'staff',    -- staff|portal|api|agent
  requested_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  due_at             TIMESTAMPTZ NOT NULL,
  verified_at        TIMESTAMPTZ,
  completed_at       TIMESTAMPTZ,
  handled_by         TEXT,
  notes              TEXT,
  export_token_hash  TEXT,                       -- sha256 of the verification OTP (same pattern as quote acceptance)
  otp_expires_at     TIMESTAMPTZ,
  otp_attempts       INTEGER     NOT NULL DEFAULT 0,
  reminded_at        TIMESTAMPTZ,                -- due-soon reminder sent
  result             TEXT,                       -- JSON summary of erasure / export fulfilment
  created_at         TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (id)
);

CREATE INDEX ASYNC IF NOT EXISTS dsr_requests_user_status ON dsr_requests(user_id, status, due_at);

CREATE INDEX ASYNC IF NOT EXISTS dsr_requests_subject ON dsr_requests(user_id, subject_kind, subject_id);

-- Retention policies: one row per (org, entity_kind).
CREATE TABLE IF NOT EXISTS retention_policies (
  id            TEXT        NOT NULL DEFAULT gen_random_uuid()::text,
  user_id       TEXT        NOT NULL,
  entity_kind   TEXT        NOT NULL,            -- tickets_closed|mail_bodies|leads_resolved|voice_recordings|outbox|audit_log
  keep_days     INTEGER     NOT NULL,
  action        TEXT        NOT NULL DEFAULT 'anonymize', -- anonymize|delete|archive
  enabled       BOOLEAN     NOT NULL DEFAULT FALSE,
  last_run_at   TIMESTAMPTZ,
  last_affected INTEGER,
  updated_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (id)
);

CREATE UNIQUE INDEX ASYNC IF NOT EXISTS retention_policies_user_kind ON retention_policies(user_id, entity_kind);

-- Breach / security incident log with the 72-hour authority-notification clock.
CREATE TABLE IF NOT EXISTS security_incidents (
  id                     TEXT        NOT NULL DEFAULT gen_random_uuid()::text,
  user_id                TEXT        NOT NULL,
  title                  TEXT        NOT NULL,
  description            TEXT,
  severity               TEXT        NOT NULL DEFAULT 'medium', -- low|medium|high|critical
  status                 TEXT        NOT NULL DEFAULT 'open',   -- open|contained|notified|closed
  detected_at            TIMESTAMPTZ NOT NULL,
  contained_at           TIMESTAMPTZ,
  notified_authority_at  TIMESTAMPTZ,
  notified_subjects_at   TIMESTAMPTZ,
  affected_count         INTEGER,
  created_by             TEXT,
  created_at             TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at             TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (id)
);

CREATE INDEX ASYNC IF NOT EXISTS security_incidents_user ON security_incidents(user_id, status, detected_at);

-- Consent checkbox text shown on the site's lead widget / booking forms.
ALTER TABLE sites ADD COLUMN IF NOT EXISTS consent_text TEXT;

-- Voice campaigns skip contacts without marketing_voice consent unless FALSE (NULL = TRUE).
ALTER TABLE voice_campaigns ADD COLUMN IF NOT EXISTS require_consent BOOLEAN;


-- ==== PHASE 5 REVIEW ====
CREATE UNIQUE INDEX ASYNC IF NOT EXISTS uq_invoice_payments_provider_ref ON invoice_payments (invoice_id, provider, provider_ref) WHERE provider_ref IS NOT NULL;

-- ==== PHASE 6 LANE A ====
-- Phase 6 / Lane A: billing depth (tax engine, dunning, recurring invoices, credit notes & refunds, statements, FX, OTP recipient binding)
-- DSQL rules: no FKs, no triggers, JSON as TEXT, CREATE INDEX ASYNC, one statement per block, no DEFAULT on ADD COLUMN.

-- ── tax_rates: per-org tax catalogue (rate_bp = basis points, 1000 = 10%) ────
CREATE TABLE IF NOT EXISTS tax_rates (
  id            TEXT PRIMARY KEY,
  user_id       TEXT NOT NULL,
  name          TEXT NOT NULL,
  rate_bp       INTEGER NOT NULL DEFAULT 0,
  kind          TEXT NOT NULL DEFAULT 'other',   -- vat|gst|sales|other
  jurisdiction  TEXT,
  compound      BOOLEAN NOT NULL DEFAULT FALSE,
  is_default    BOOLEAN NOT NULL DEFAULT FALSE,
  active        BOOLEAN NOT NULL DEFAULT TRUE,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX ASYNC IF NOT EXISTS idx_tax_rates_user ON tax_rates (user_id, active, created_at);

-- Contacts: tax number + billing address (JSON TEXT) + reminder opt-out.
ALTER TABLE crm_contacts ADD COLUMN IF NOT EXISTS tax_number TEXT;

ALTER TABLE crm_contacts ADD COLUMN IF NOT EXISTS billing_address TEXT;

ALTER TABLE crm_contacts ADD COLUMN IF NOT EXISTS invoice_reminders_opt_out BOOLEAN;

-- Quotes / invoices store the tax breakdown by rate (JSON TEXT).
ALTER TABLE quotes ADD COLUMN IF NOT EXISTS tax_breakdown TEXT;

ALTER TABLE invoices ADD COLUMN IF NOT EXISTS tax_breakdown TEXT;

-- Payment terms + dunning counters (due_at already exists on invoices).
ALTER TABLE invoices ADD COLUMN IF NOT EXISTS terms_days INTEGER;

ALTER TABLE invoices ADD COLUMN IF NOT EXISTS reminder_count INTEGER;

ALTER TABLE invoices ADD COLUMN IF NOT EXISTS last_reminder_at TIMESTAMPTZ;

ALTER TABLE invoices ADD COLUMN IF NOT EXISTS schedule_id TEXT;

CREATE INDEX ASYNC IF NOT EXISTS idx_invoices_user_due ON invoices (user_id, status, due_at);

-- Refunds live on the payment row.
ALTER TABLE invoice_payments ADD COLUMN IF NOT EXISTS refunded_minor BIGINT;

ALTER TABLE invoice_payments ADD COLUMN IF NOT EXISTS refunded_at TIMESTAMPTZ;

ALTER TABLE invoice_payments ADD COLUMN IF NOT EXISTS refund_ref TEXT;

-- ── invoice_schedules: recurring invoices ────────────────────────────────────
CREATE TABLE IF NOT EXISTS invoice_schedules (
  id              TEXT PRIMARY KEY,
  user_id         TEXT NOT NULL,
  contact_id      TEXT,
  name            TEXT NOT NULL,
  items           TEXT NOT NULL DEFAULT '[]',   -- JSON line items
  currency        TEXT NOT NULL DEFAULT 'USD',
  interval        TEXT NOT NULL DEFAULT 'monthly', -- weekly|monthly|quarterly|yearly
  interval_count  INTEGER NOT NULL DEFAULT 1,
  day_of_month    INTEGER,
  next_run_at     TIMESTAMPTZ NOT NULL,
  end_at          TIMESTAMPTZ,
  auto_send       BOOLEAN NOT NULL DEFAULT FALSE,
  terms_days      INTEGER,
  notes           TEXT,
  status          TEXT NOT NULL DEFAULT 'active', -- active|paused|ended
  last_invoice_id TEXT,
  last_run_at     TIMESTAMPTZ,
  run_count       INTEGER NOT NULL DEFAULT 0,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX ASYNC IF NOT EXISTS idx_invoice_schedules_user ON invoice_schedules (user_id, created_at);

CREATE INDEX ASYNC IF NOT EXISTS idx_invoice_schedules_due ON invoice_schedules (status, next_run_at);

-- ── credit_notes ─────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS credit_notes (
  id              TEXT PRIMARY KEY,
  user_id         TEXT NOT NULL,
  invoice_id      TEXT,
  contact_id      TEXT,
  number          TEXT NOT NULL,                 -- CN-000001
  items           TEXT NOT NULL DEFAULT '[]',
  subtotal_minor  BIGINT NOT NULL DEFAULT 0,
  tax_minor       BIGINT NOT NULL DEFAULT 0,
  total_minor     BIGINT NOT NULL DEFAULT 0,
  tax_breakdown   TEXT,
  currency        TEXT NOT NULL DEFAULT 'USD',
  reason          TEXT,
  status          TEXT NOT NULL DEFAULT 'draft',  -- draft|issued|applied|refunded
  issued_at       TIMESTAMPTZ,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX ASYNC IF NOT EXISTS idx_credit_notes_user ON credit_notes (user_id, created_at);

CREATE INDEX ASYNC IF NOT EXISTS idx_credit_notes_invoice ON credit_notes (invoice_id);

-- ── fx_rates: manual exchange rates (rate stored as decimal text) ────────────
CREATE TABLE IF NOT EXISTS fx_rates (
  id         TEXT PRIMARY KEY,
  user_id    TEXT NOT NULL,
  base       TEXT NOT NULL,
  quote      TEXT NOT NULL,
  rate       TEXT NOT NULL,
  as_of      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX ASYNC IF NOT EXISTS idx_fx_rates_user_pair ON fx_rates (user_id, base, quote, as_of);

-- Share tokens can be bound to the recipient email (OTP must match).
ALTER TABLE share_tokens ADD COLUMN IF NOT EXISTS recipient TEXT;


-- ==== PHASE 6 LANE D ====
-- Phase 6 / Lane D — performance & scale: composite indexes + web_vitals.
-- DSQL rules: no FKs, no triggers, JSON as TEXT, CREATE INDEX ASYNC, one statement per block, no DEFAULT on ADD COLUMN.
-- Every index below matches a `WHERE user_id = $1 … ORDER BY …` list query; the query shape is documented in docs/PERFORMANCE.md.

-- tasks: GET /api/tasks keyset (user_id, created_at DESC, id DESC)
CREATE INDEX ASYNC IF NOT EXISTS idx_tasks_user_created_id ON tasks (user_id, created_at, id);

-- tickets: GET /api/helpdesk/tickets?cursor= keyset (user_id, created_at DESC, id DESC)
CREATE INDEX ASYNC IF NOT EXISTS idx_tickets_user_created_id ON tickets (user_id, created_at, id);

-- tickets: status filter + keyset (user_id, status, created_at)
CREATE INDEX ASYNC IF NOT EXISTS idx_tickets_user_status_created ON tickets (user_id, status, created_at);

-- tickets: default "priority" ordering falls back to updated_at within a user
CREATE INDEX ASYNC IF NOT EXISTS idx_tickets_user_updated ON tickets (user_id, updated_at);

-- records: GET /api/records/[type]?cursor= keyset (user_id, type_id, created_at DESC, id DESC)
CREATE INDEX ASYNC IF NOT EXISTS idx_records_user_type_created_id ON records (user_id, type_id, created_at, id);

-- products: GET /api/products?cursor= keyset (user_id, created_at DESC, id DESC)
CREATE INDEX ASYNC IF NOT EXISTS idx_products_user_created_id ON products (user_id, created_at, id);

-- expenses: GET /api/expenses?cursor= keyset (user_id, created_at DESC, id DESC)
CREATE INDEX ASYNC IF NOT EXISTS idx_expenses_user_created_id ON expenses (user_id, created_at, id);

-- time_entries: GET /api/time?cursor= keyset (user_id, created_at DESC, id DESC)
CREATE INDEX ASYNC IF NOT EXISTS idx_time_entries_user_created_id ON time_entries (user_id, created_at, id);

-- crm_contacts: default list ordering before a cursor is supplied (user_id, updated_at DESC)
CREATE INDEX ASYNC IF NOT EXISTS idx_crm_contacts_user_updated ON crm_contacts (user_id, updated_at);

-- crm_contacts: lifecycle filter + keyset
CREATE INDEX ASYNC IF NOT EXISTS idx_crm_contacts_user_lifecycle_created ON crm_contacts (user_id, lifecycle, created_at);

-- audit_log: GET /api/audit keyset incl. tie-break id
CREATE INDEX ASYNC IF NOT EXISTS idx_audit_log_user_created_id ON audit_log (user_id, created_at, id);

-- audit_log: entity filter + timeline
CREATE INDEX ASYNC IF NOT EXISTS idx_audit_log_user_entity_created ON audit_log (user_id, entity, created_at);

-- notification_outbox: GET /api/notifications/outbox timeline (user_id, created_at DESC, id DESC)
CREATE INDEX ASYNC IF NOT EXISTS idx_notification_outbox_user_created_id ON notification_outbox (user_id, created_at, id);

-- notification_outbox: bell query (user_id, channel='in_app', status='sent', read_at IS NULL) ordered by created_at
CREATE INDEX ASYNC IF NOT EXISTS idx_notification_outbox_user_channel_status_created ON notification_outbox (user_id, channel, status, created_at);

-- ai_credit_ledger: GET /api/ai/credits ledger keyset tie-break
CREATE INDEX ASYNC IF NOT EXISTS idx_ai_credit_ledger_user_created_id ON ai_credit_ledger (user_id, created_at, id);

-- memberships: requireScope() org switch lookup (user_id, org_id) — was only (user_id, status)
CREATE INDEX ASYNC IF NOT EXISTS idx_memberships_user_org ON memberships (user_id, org_id);

-- role_area_overrides: effectivePermissions() (org_id, role)
CREATE INDEX ASYNC IF NOT EXISTS idx_role_area_overrides_org_role ON role_area_overrides (org_id, role);

-- social_accounts: buildChannelNav() GROUP BY platform over connected accounts
CREATE INDEX ASYNC IF NOT EXISTS idx_social_accounts_user_connected ON social_accounts (user_id, connected, platform);

-- bookings: GET /api/bookings range scan with status filter
CREATE INDEX ASYNC IF NOT EXISTS idx_bookings_user_status_starts ON bookings (user_id, status, starts_at);

-- web_vitals: anonymous Core Web Vitals samples (no PII; global aggregate, not tenant-scoped)
CREATE TABLE IF NOT EXISTS web_vitals (
  id              TEXT PRIMARY KEY,
  path            TEXT NOT NULL,
  name            TEXT NOT NULL,
  value           DOUBLE PRECISION NOT NULL,
  rating          TEXT NOT NULL,
  navigation_type TEXT,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- web_vitals: p75-by-route aggregation window
CREATE INDEX ASYNC IF NOT EXISTS idx_web_vitals_path_name_created ON web_vitals (path, name, created_at);

-- web_vitals: retention prune
CREATE INDEX ASYNC IF NOT EXISTS idx_web_vitals_created ON web_vitals (created_at);


-- ==== PHASE 6 LANE E ====
-- Phase 6 lane E: embeddable widgets (web chat sessions + per-site widget config)

CREATE TABLE IF NOT EXISTS chat_sessions (
  id                 TEXT PRIMARY KEY,
  user_id            TEXT NOT NULL,
  site_id            TEXT NOT NULL,
  visitor_id         TEXT,
  session_token_hash TEXT NOT NULL,
  conversation_id    TEXT,
  contact_id         TEXT,
  lead_id            TEXT,
  status             TEXT NOT NULL DEFAULT 'open',   -- open | handed_off | closed
  page_url           TEXT,
  user_agent         TEXT,
  ip_hash            TEXT,
  expires_at         TIMESTAMPTZ NOT NULL,
  started_at         TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  last_seen_at       TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  closed_at          TIMESTAMPTZ
);

CREATE INDEX ASYNC IF NOT EXISTS idx_chat_sessions_user_status ON chat_sessions (user_id, status, last_seen_at);

CREATE INDEX ASYNC IF NOT EXISTS idx_chat_sessions_token ON chat_sessions (session_token_hash);

CREATE INDEX ASYNC IF NOT EXISTS idx_chat_sessions_conversation ON chat_sessions (conversation_id);

ALTER TABLE sites ADD COLUMN IF NOT EXISTS widget_config TEXT;


-- ==== PHASE 7 LANE A ====
-- Phase 7 / Lane A: procurement (suppliers, purchase orders, receiving, supplier bills, bill payments)
-- DSQL rules: no FKs, no triggers, JSON as TEXT, CREATE INDEX ASYNC, one statement per block, no DEFAULT on ADD COLUMN.

-- ── suppliers ────────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS suppliers (
  id                  TEXT PRIMARY KEY,
  user_id             TEXT NOT NULL,
  name                TEXT NOT NULL,
  email               TEXT,
  phone               TEXT,
  tax_number          TEXT,
  address             TEXT,                       -- JSON {line1,line2,city,region,postal_code,country} or plain text
  payment_terms_days  INTEGER NOT NULL DEFAULT 30,
  currency            TEXT NOT NULL DEFAULT 'USD',
  notes               TEXT,
  active              BOOLEAN NOT NULL DEFAULT TRUE,
  deleted_at          TIMESTAMPTZ,
  created_at          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at          TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX ASYNC IF NOT EXISTS idx_suppliers_user ON suppliers (user_id, deleted_at, name);

CREATE INDEX ASYNC IF NOT EXISTS idx_suppliers_user_created ON suppliers (user_id, created_at);

-- ── purchase_orders ──────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS purchase_orders (
  id              TEXT PRIMARY KEY,
  user_id         TEXT NOT NULL,
  supplier_id     TEXT NOT NULL,
  number          TEXT NOT NULL,                  -- PO-000001 via doc_counters kind purchase_order
  status          TEXT NOT NULL DEFAULT 'draft',  -- draft|sent|partially_received|received|cancelled
  items           TEXT NOT NULL DEFAULT '[]',     -- JSON [{description, qty, unit_minor, product_id, tax_rate_bp, tax_rate_id}]
  subtotal_minor  BIGINT NOT NULL DEFAULT 0,
  tax_minor       BIGINT NOT NULL DEFAULT 0,
  total_minor     BIGINT NOT NULL DEFAULT 0,
  currency        TEXT NOT NULL DEFAULT 'USD',
  expected_at     TIMESTAMPTZ,
  notes           TEXT,
  sent_at         TIMESTAMPTZ,
  received_at     TIMESTAMPTZ,
  created_by      TEXT,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX ASYNC IF NOT EXISTS idx_purchase_orders_user_created ON purchase_orders (user_id, created_at);

CREATE INDEX ASYNC IF NOT EXISTS idx_purchase_orders_user_status ON purchase_orders (user_id, status, created_at);

CREATE INDEX ASYNC IF NOT EXISTS idx_purchase_orders_supplier ON purchase_orders (user_id, supplier_id);

-- ── po_receipts: one row per goods receipt against a PO ──────────────────────
CREATE TABLE IF NOT EXISTS po_receipts (
  id                 TEXT PRIMARY KEY,
  user_id            TEXT NOT NULL,
  purchase_order_id  TEXT NOT NULL,
  received_at        TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  lines              TEXT NOT NULL DEFAULT '[]',  -- JSON [{product_id, qty}]
  note               TEXT,
  created_by         TEXT,
  created_at         TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX ASYNC IF NOT EXISTS idx_po_receipts_po ON po_receipts (user_id, purchase_order_id, received_at);

-- ── supplier_bills (accounts payable) ────────────────────────────────────────
CREATE TABLE IF NOT EXISTS supplier_bills (
  id                 TEXT PRIMARY KEY,
  user_id            TEXT NOT NULL,
  supplier_id        TEXT NOT NULL,
  purchase_order_id  TEXT,
  number             TEXT NOT NULL,               -- BILL-000001 via doc_counters kind supplier_bill
  supplier_ref       TEXT,                        -- the supplier's own invoice number
  status             TEXT NOT NULL DEFAULT 'draft', -- draft|open|partially_paid|paid|void
  items              TEXT NOT NULL DEFAULT '[]',
  subtotal_minor     BIGINT NOT NULL DEFAULT 0,
  tax_minor          BIGINT NOT NULL DEFAULT 0,
  total_minor        BIGINT NOT NULL DEFAULT 0,
  currency           TEXT NOT NULL DEFAULT 'USD',
  issued_at          TIMESTAMPTZ,
  due_at             TIMESTAMPTZ,
  paid_minor         BIGINT NOT NULL DEFAULT 0,
  paid_at            TIMESTAMPTZ,
  notes              TEXT,
  created_at         TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at         TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX ASYNC IF NOT EXISTS idx_supplier_bills_user_created ON supplier_bills (user_id, created_at);

CREATE INDEX ASYNC IF NOT EXISTS idx_supplier_bills_user_status_due ON supplier_bills (user_id, status, due_at);

CREATE INDEX ASYNC IF NOT EXISTS idx_supplier_bills_supplier ON supplier_bills (user_id, supplier_id);

CREATE INDEX ASYNC IF NOT EXISTS idx_supplier_bills_po ON supplier_bills (user_id, purchase_order_id);

-- ── bill_payments ────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS bill_payments (
  id            TEXT PRIMARY KEY,
  user_id       TEXT NOT NULL,
  bill_id       TEXT NOT NULL,
  amount_minor  BIGINT NOT NULL,
  currency      TEXT NOT NULL DEFAULT 'USD',
  paid_at       TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  method        TEXT,                             -- bank|card|cash|cheque|other
  ref           TEXT,
  note          TEXT,
  expense_id    TEXT,                             -- the expenses row this payment created
  created_by    TEXT,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX ASYNC IF NOT EXISTS idx_bill_payments_bill ON bill_payments (user_id, bill_id, paid_at);

-- ── products: preferred supplier + last purchase cost ────────────────────────
ALTER TABLE products ADD COLUMN IF NOT EXISTS preferred_supplier_id TEXT;

ALTER TABLE products ADD COLUMN IF NOT EXISTS last_cost_minor BIGINT;

CREATE INDEX ASYNC IF NOT EXISTS idx_products_preferred_supplier ON products (user_id, preferred_supplier_id);


-- ==== PHASE 7 LANE B ====
-- Phase 7 / Lane B: workforce (staff profiles, shifts/rota, swaps, leave, balances, attendance, payroll export)
-- DSQL rules: no FKs, no triggers, JSON as TEXT, CREATE INDEX ASYNC, one statement per block, no DEFAULT on ADD COLUMN.

-- ── staff_profiles: a person on the rota. May have no login (field crew); membership_id links to a seat when they do.
CREATE TABLE IF NOT EXISTS staff_profiles (
  id               TEXT PRIMARY KEY,
  user_id          TEXT NOT NULL,
  membership_id    TEXT,
  display_name     TEXT NOT NULL,
  email            TEXT,
  phone            TEXT,
  role_title       TEXT,
  employment_type  TEXT NOT NULL DEFAULT 'full_time',   -- full_time|part_time|contractor
  hourly_rate_minor BIGINT NOT NULL DEFAULT 0,
  currency         TEXT NOT NULL DEFAULT 'USD',
  weekly_hours     INTEGER NOT NULL DEFAULT 40,
  skills           TEXT,                                 -- JSON array of strings
  location         TEXT,
  start_date       DATE,
  end_date         DATE,
  active           BOOLEAN NOT NULL DEFAULT TRUE,
  created_at       TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at       TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX ASYNC IF NOT EXISTS idx_staff_profiles_user ON staff_profiles (user_id, active, display_name);

CREATE INDEX ASYNC IF NOT EXISTS idx_staff_profiles_membership ON staff_profiles (user_id, membership_id);

-- ── shifts: one scheduled block of work. staff_id NULL = open/unfilled shift.
CREATE TABLE IF NOT EXISTS shifts (
  id             TEXT PRIMARY KEY,
  user_id        TEXT NOT NULL,
  staff_id       TEXT,
  role_title     TEXT,
  starts_at      TIMESTAMPTZ NOT NULL,
  ends_at        TIMESTAMPTZ NOT NULL,
  break_minutes  INTEGER NOT NULL DEFAULT 0,
  location       TEXT,
  notes          TEXT,
  status         TEXT NOT NULL DEFAULT 'draft',        -- draft|published|confirmed|swapped|cancelled
  published_at   TIMESTAMPTZ,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at     TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX ASYNC IF NOT EXISTS idx_shifts_user_start ON shifts (user_id, starts_at);

CREATE INDEX ASYNC IF NOT EXISTS idx_shifts_user_staff_start ON shifts (user_id, staff_id, starts_at);

-- ── shift_swaps: a request to hand a shift to a colleague.
CREATE TABLE IF NOT EXISTS shift_swaps (
  id             TEXT PRIMARY KEY,
  user_id        TEXT NOT NULL,
  shift_id       TEXT NOT NULL,
  from_staff_id  TEXT NOT NULL,
  to_staff_id    TEXT NOT NULL,
  status         TEXT NOT NULL DEFAULT 'requested',    -- requested|approved|rejected
  note           TEXT,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  decided_at     TIMESTAMPTZ
);

CREATE INDEX ASYNC IF NOT EXISTS idx_shift_swaps_user_status ON shift_swaps (user_id, status, created_at);

CREATE INDEX ASYNC IF NOT EXISTS idx_shift_swaps_shift ON shift_swaps (user_id, shift_id);

-- ── leave_requests
CREATE TABLE IF NOT EXISTS leave_requests (
  id          TEXT PRIMARY KEY,
  user_id     TEXT NOT NULL,
  staff_id    TEXT NOT NULL,
  kind        TEXT NOT NULL DEFAULT 'vacation',       -- vacation|sick|unpaid|other
  starts_on   DATE NOT NULL,
  ends_on     DATE NOT NULL,
  hours       INTEGER NOT NULL DEFAULT 0,
  status      TEXT NOT NULL DEFAULT 'pending',        -- pending|approved|rejected|cancelled
  note        TEXT,
  decided_by  TEXT,
  decided_at  TIMESTAMPTZ,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX ASYNC IF NOT EXISTS idx_leave_requests_user_status ON leave_requests (user_id, status, starts_on);

CREATE INDEX ASYNC IF NOT EXISTS idx_leave_requests_staff ON leave_requests (user_id, staff_id, starts_on);

-- ── leave_balances: per staff / kind / year allotment and usage (hours).
CREATE TABLE IF NOT EXISTS leave_balances (
  user_id         TEXT NOT NULL,
  staff_id        TEXT NOT NULL,
  kind            TEXT NOT NULL,
  year            INTEGER NOT NULL,
  allotted_hours  INTEGER NOT NULL DEFAULT 0,
  used_hours      INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (user_id, staff_id, kind, year)
);

-- ── attendance: actual clock in/out, from crew links, manual entry or a shift confirmation.
CREATE TABLE IF NOT EXISTS attendance (
  id          TEXT PRIMARY KEY,
  user_id     TEXT NOT NULL,
  staff_id    TEXT NOT NULL,
  shift_id    TEXT,
  clock_in    TIMESTAMPTZ NOT NULL,
  clock_out   TIMESTAMPTZ,
  source      TEXT NOT NULL DEFAULT 'manual',        -- crew|manual|shift
  minutes     INTEGER,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX ASYNC IF NOT EXISTS idx_attendance_user_in ON attendance (user_id, clock_in);

CREATE INDEX ASYNC IF NOT EXISTS idx_attendance_staff_open ON attendance (user_id, staff_id, clock_out);

-- ── links into existing tables
ALTER TABLE time_entries ADD COLUMN IF NOT EXISTS staff_id TEXT;

ALTER TABLE share_tokens ADD COLUMN IF NOT EXISTS staff_id TEXT;


-- ==== PHASE 7 LANE C ====
-- Phase 7 / Lane C: automations v2 (event-driven workflows with conditions, tool steps, templates, run history)
-- DSQL rules: no FKs, no triggers, JSON as TEXT, CREATE INDEX ASYNC, one statement per block, no DEFAULT on ADD COLUMN.

-- ── automations: v2 columns (legacy trigger_event/action_type rows keep working through legacyToV2) ──
ALTER TABLE automations ADD COLUMN IF NOT EXISTS trigger_type TEXT;

ALTER TABLE automations ADD COLUMN IF NOT EXISTS trigger_config TEXT;

ALTER TABLE automations ADD COLUMN IF NOT EXISTS conditions TEXT;

ALTER TABLE automations ADD COLUMN IF NOT EXISTS steps TEXT;

ALTER TABLE automations ADD COLUMN IF NOT EXISTS version INTEGER;

ALTER TABLE automations ADD COLUMN IF NOT EXISTS enabled BOOLEAN;

ALTER TABLE automations ADD COLUMN IF NOT EXISTS autonomy TEXT;

ALTER TABLE automations ADD COLUMN IF NOT EXISTS description TEXT;

ALTER TABLE automations ADD COLUMN IF NOT EXISTS template_key TEXT;

ALTER TABLE automations ADD COLUMN IF NOT EXISTS last_run_at TIMESTAMPTZ;

ALTER TABLE automations ADD COLUMN IF NOT EXISTS last_error TEXT;

ALTER TABLE automations ADD COLUMN IF NOT EXISTS error_count INTEGER;

ALTER TABLE automations ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ;

UPDATE automations SET enabled = (status = 'active') WHERE enabled IS NULL;

UPDATE automations SET version = 1 WHERE version IS NULL;

UPDATE automations SET error_count = 0 WHERE error_count IS NULL;

CREATE INDEX ASYNC IF NOT EXISTS idx_automations_user_trigger ON automations (user_id, trigger_type, enabled);

-- ── automation_runs: one row per (automation × trigger event) ─────────────────
CREATE TABLE IF NOT EXISTS automation_runs (
  id               TEXT PRIMARY KEY,
  user_id          TEXT NOT NULL,
  automation_id    TEXT NOT NULL,
  trigger_event_id TEXT,
  status           TEXT NOT NULL DEFAULT 'queued',   -- queued|running|waiting|done|failed|skipped
  context          TEXT,                             -- JSON {event, entity, org, steps}
  step_results     TEXT,                             -- JSON array of step outcomes
  step_index       INTEGER NOT NULL DEFAULT 0,
  approval_id      TEXT,
  error            TEXT,
  attempt          INTEGER NOT NULL DEFAULT 1,
  started_at       TIMESTAMPTZ,
  finished_at      TIMESTAMPTZ,
  resume_at        TIMESTAMPTZ,
  created_at       TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX ASYNC IF NOT EXISTS idx_automation_runs_user_auto ON automation_runs (user_id, automation_id, created_at);

CREATE INDEX ASYNC IF NOT EXISTS idx_automation_runs_status_resume ON automation_runs (status, resume_at, created_at);

CREATE INDEX ASYNC IF NOT EXISTS idx_automation_runs_approval ON automation_runs (approval_id);

CREATE UNIQUE INDEX ASYNC IF NOT EXISTS idx_automation_runs_auto_event ON automation_runs (automation_id, trigger_event_id);

-- ── automation_cursors: fan-out watermark (same pattern as webhook_cursors) ────
CREATE TABLE IF NOT EXISTS automation_cursors (
  name          TEXT PRIMARY KEY,
  last_event_at TIMESTAMPTZ,
  last_event_id TEXT,
  updated_at    TIMESTAMPTZ NOT NULL DEFAULT NOW()
);


-- ==== PHASE 7 LANE D ====
-- Phase 7 / Lane D: report builder, saved reports, schedules, dashboards, notification preferences
-- DSQL rules: no FKs, no triggers, JSON as TEXT, CREATE INDEX ASYNC, one statement per block, no DEFAULT on ADD COLUMN.

-- ── saved_reports: a report spec (dataset, filters, group-bys, measures) + chart config ──
CREATE TABLE IF NOT EXISTS saved_reports (
  id           TEXT PRIMARY KEY,
  user_id      TEXT NOT NULL,
  name         TEXT NOT NULL,
  description  TEXT,
  spec         TEXT NOT NULL,                 -- JSON ReportSpec
  chart        TEXT,                          -- JSON {type: table|bar|line|pie|kpi, x, y, series}
  visibility   TEXT NOT NULL DEFAULT 'org',   -- private|org
  created_by   TEXT,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at   TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX ASYNC IF NOT EXISTS idx_saved_reports_user ON saved_reports (user_id, updated_at);

-- ── report_schedules: deliver a saved report on a cadence ──
CREATE TABLE IF NOT EXISTS report_schedules (
  id            TEXT PRIMARY KEY,
  user_id       TEXT NOT NULL,
  report_id     TEXT NOT NULL,
  cadence       TEXT NOT NULL DEFAULT 'weekly',  -- daily|weekly|monthly
  hour          INTEGER NOT NULL DEFAULT 8,      -- 0-23 in the org timezone
  weekday       INTEGER,                         -- 0 (Sun) - 6, weekly only
  day_of_month  INTEGER,                         -- 1-28, monthly only
  recipients    TEXT NOT NULL DEFAULT '[]',      -- JSON string[] of emails
  format        TEXT NOT NULL DEFAULT 'inline',  -- csv|pdf|inline
  enabled       BOOLEAN NOT NULL DEFAULT TRUE,
  last_sent_at  TIMESTAMPTZ,
  next_run_at   TIMESTAMPTZ,
  created_by    TEXT,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at    TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX ASYNC IF NOT EXISTS idx_report_schedules_due ON report_schedules (enabled, next_run_at);

CREATE INDEX ASYNC IF NOT EXISTS idx_report_schedules_user ON report_schedules (user_id, report_id);

-- ── dashboards: grid of report cards + built-in KPI tiles, optionally the default for a role ──
CREATE TABLE IF NOT EXISTS dashboards (
  id          TEXT PRIMARY KEY,
  user_id     TEXT NOT NULL,
  name        TEXT NOT NULL,
  role        TEXT,                              -- owner|admin|manager|member|viewer or NULL (personal)
  layout      TEXT NOT NULL DEFAULT '[]',        -- JSON [{report_id|builtin, w, h, x, y}]
  is_default  BOOLEAN NOT NULL DEFAULT FALSE,
  created_by  TEXT,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX ASYNC IF NOT EXISTS idx_dashboards_user_role ON dashboards (user_id, role, is_default);

-- ── notification_preferences: per member channel matrix, digest cadence and quiet hours ──
CREATE TABLE IF NOT EXISTS notification_preferences (
  id              TEXT PRIMARY KEY,
  user_id         TEXT NOT NULL,                -- org data id
  member_user_id  TEXT NOT NULL,                -- the member these prefs belong to
  email           TEXT,                         -- digest recipient (captured from the session when saved)
  channel_prefs   TEXT NOT NULL DEFAULT '{}',   -- JSON {category: {in_app, email, push, sms}}
  digest          TEXT NOT NULL DEFAULT 'off',  -- daily|weekly|off
  digest_hour     INTEGER NOT NULL DEFAULT 8,
  digest_weekday  INTEGER,                      -- 0-6, weekly only
  quiet_hours     TEXT,                         -- JSON {start: "22:00", end: "07:00"}
  last_digest_at  TIMESTAMPTZ,
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX ASYNC IF NOT EXISTS idx_notification_preferences_member ON notification_preferences (user_id, member_user_id);


-- ==== PHASE 7 LANE E ====
-- Phase 7 / Lane E: attachments on any entity, document templates, generic e-sign documents + signers.
-- DSQL rules: no FKs, no triggers, JSON as TEXT, CREATE INDEX ASYNC, one statement per block, no DEFAULT on ADD COLUMN.

-- ── attachments: files attached to any entity (private storage; soft delete) ──
CREATE TABLE IF NOT EXISTS attachments (
  id            TEXT PRIMARY KEY,
  user_id       TEXT NOT NULL,
  entity_kind   TEXT NOT NULL,              -- contact|lead|quote|invoice|ticket|record|booking|task|product|purchase_order|document
  entity_id     TEXT NOT NULL,
  file_name     TEXT NOT NULL,
  content_type  TEXT NOT NULL,
  size_bytes    BIGINT NOT NULL DEFAULT 0,
  storage_path  TEXT NOT NULL,
  sha256        TEXT NOT NULL,
  uploaded_by   TEXT,
  visibility    TEXT NOT NULL DEFAULT 'internal', -- internal|portal
  created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  deleted_at    TIMESTAMPTZ
);

CREATE INDEX ASYNC IF NOT EXISTS idx_attachments_entity ON attachments (user_id, entity_kind, entity_id, created_at);

-- ── document_templates: markdown bodies with {{merge.fields}} ──
CREATE TABLE IF NOT EXISTS document_templates (
  id                 TEXT PRIMARY KEY,
  user_id            TEXT NOT NULL,
  name               TEXT NOT NULL,
  kind               TEXT NOT NULL DEFAULT 'other', -- contract|proposal|nda|letter|form|other
  body_md            TEXT NOT NULL DEFAULT '',
  fields             TEXT,                           -- JSON [{key,label,source}]
  requires_signature BOOLEAN NOT NULL DEFAULT TRUE,
  signer_roles       TEXT,                           -- JSON ["client","company"]
  version            INTEGER NOT NULL DEFAULT 1,
  starter_slug       TEXT,                           -- set when installed from a built-in starter
  created_at         TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at         TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX ASYNC IF NOT EXISTS idx_document_templates_user ON document_templates (user_id, created_at);

-- ── documents: rendered instances sent for signature ──
CREATE TABLE IF NOT EXISTS documents (
  id               TEXT PRIMARY KEY,
  user_id          TEXT NOT NULL,
  template_id      TEXT,
  title            TEXT NOT NULL,
  kind             TEXT NOT NULL DEFAULT 'other',
  body_md          TEXT NOT NULL DEFAULT '',
  merge_data       TEXT,                             -- JSON
  status           TEXT NOT NULL DEFAULT 'draft',    -- draft|sent|viewed|signed|declined|expired|void
  signing_order    TEXT NOT NULL DEFAULT 'parallel', -- sequential|parallel
  contact_id       TEXT,
  record_id        TEXT,
  quote_id         TEXT,
  pdf_hash         TEXT,
  signed_pdf_hash  TEXT,
  sent_at          TIMESTAMPTZ,
  viewed_at        TIMESTAMPTZ,
  completed_at     TIMESTAMPTZ,
  expires_at       TIMESTAMPTZ,
  created_by       TEXT,
  created_at       TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at       TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX ASYNC IF NOT EXISTS idx_documents_user_status ON documents (user_id, status, created_at);

CREATE INDEX ASYNC IF NOT EXISTS idx_documents_contact ON documents (user_id, contact_id);

CREATE INDEX ASYNC IF NOT EXISTS idx_documents_expiry ON documents (status, expires_at);

-- ── document_signers: one row per signer; OTP challenge + consent snapshot ──
CREATE TABLE IF NOT EXISTS document_signers (
  id              TEXT PRIMARY KEY,
  user_id         TEXT NOT NULL,
  document_id     TEXT NOT NULL,
  name            TEXT NOT NULL,
  email           TEXT NOT NULL,
  role            TEXT,
  order_index     INTEGER NOT NULL DEFAULT 0,
  status          TEXT NOT NULL DEFAULT 'pending', -- pending|viewed|signed|declined
  signed_at       TIMESTAMPTZ,
  signature_text  TEXT,
  ip              TEXT,
  user_agent      TEXT,
  consent_text    TEXT,
  otp_hash        TEXT,
  otp_expires_at  TIMESTAMPTZ,
  otp_attempts    INTEGER NOT NULL DEFAULT 0,
  share_token_id  TEXT,
  decline_reason  TEXT,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX ASYNC IF NOT EXISTS idx_document_signers_doc ON document_signers (document_id, order_index);

CREATE INDEX ASYNC IF NOT EXISTS idx_document_signers_user ON document_signers (user_id, email);


-- ==== PHASE 8 LANE A ====
-- Phase 8 / Lane A: review-gap closures.
-- DSQL rules: no FKs, no triggers, JSON as TEXT, CREATE INDEX ASYNC, one statement per block, no DEFAULT on ADD COLUMN.

-- ── tasks: due date, assignee, priority (home overdue tile + API v1 + Projects) ──
ALTER TABLE tasks ADD COLUMN IF NOT EXISTS due_at TIMESTAMPTZ;

ALTER TABLE tasks ADD COLUMN IF NOT EXISTS assignee_id TEXT;

ALTER TABLE tasks ADD COLUMN IF NOT EXISTS priority TEXT;

CREATE INDEX ASYNC IF NOT EXISTS idx_tasks_user_done_due ON tasks (user_id, done, due_at);

CREATE INDEX ASYNC IF NOT EXISTS idx_tasks_user_assignee ON tasks (user_id, assignee_id);

-- ── shifts: idempotent upcoming-shift reminders ──
ALTER TABLE shifts ADD COLUMN IF NOT EXISTS reminded_at TIMESTAMPTZ;


-- ==== PHASE 8 LANE B ====
-- Phase 8 / Lane B: public storefront, carts, orders
-- DSQL rules: no FKs, no triggers, JSON as TEXT, CREATE INDEX ASYNC, one statement per block, no DEFAULT on ADD COLUMN.

-- ── storefronts: one per org (user_id = org owner / data id) ────────────────
CREATE TABLE IF NOT EXISTS storefronts (
  user_id             TEXT PRIMARY KEY,
  enabled             BOOLEAN NOT NULL DEFAULT FALSE,
  slug                TEXT NOT NULL,                  -- defaults to organizations.slug
  title               TEXT,
  intro_md            TEXT,
  currency            TEXT NOT NULL DEFAULT 'USD',
  collect_shipping    BOOLEAN NOT NULL DEFAULT FALSE,
  shipping_flat_minor BIGINT NOT NULL DEFAULT 0,
  pickup_enabled      BOOLEAN NOT NULL DEFAULT TRUE,
  terms_md            TEXT,
  settings            TEXT,                           -- JSON {max_qty_per_line, cart_ttl_hours, ...}
  created_at          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at          TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX ASYNC IF NOT EXISTS idx_storefronts_slug ON storefronts (slug);

-- ── storefront_products: which pricebook products are listed publicly ───────
CREATE TABLE IF NOT EXISTS storefront_products (
  id              TEXT PRIMARY KEY,
  user_id         TEXT NOT NULL,
  product_id      TEXT NOT NULL,
  visible         BOOLEAN NOT NULL DEFAULT FALSE,
  sort            INTEGER NOT NULL DEFAULT 0,
  description_md  TEXT,
  image_url       TEXT,                               -- absolute URL or attachments id (entity_kind product, visibility portal)
  created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX ASYNC IF NOT EXISTS uq_storefront_products_product ON storefront_products (user_id, product_id);

CREATE INDEX ASYNC IF NOT EXISTS idx_storefront_products_visible ON storefront_products (user_id, visible, sort);

-- ── carts: anonymous shopper carts (token hashed, cookie kh_cart_<slug>) ────
CREATE TABLE IF NOT EXISTS carts (
  id          TEXT PRIMARY KEY,
  user_id     TEXT NOT NULL,
  token_hash  TEXT NOT NULL,
  items       TEXT NOT NULL DEFAULT '[]',             -- JSON [{product_id, qty}]
  email       TEXT,
  reminded_at TIMESTAMPTZ,                            -- abandoned-cart sweep marker (idempotency)
  order_id    TEXT,                                   -- set once checked out
  created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  expires_at  TIMESTAMPTZ NOT NULL
);

CREATE UNIQUE INDEX ASYNC IF NOT EXISTS uq_carts_token ON carts (token_hash);

CREATE INDEX ASYNC IF NOT EXISTS idx_carts_user_updated ON carts (user_id, updated_at);

CREATE INDEX ASYNC IF NOT EXISTS idx_carts_abandoned ON carts (reminded_at, order_id, updated_at);

-- ── orders ──────────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS orders (
  id                TEXT PRIMARY KEY,
  user_id           TEXT NOT NULL,
  number            TEXT NOT NULL,                    -- ORD-000001 via doc_counters kind order
  status            TEXT NOT NULL DEFAULT 'pending_payment', -- pending_payment|paid|fulfilled|cancelled|refunded
  customer_name     TEXT NOT NULL,
  customer_email    TEXT NOT NULL,
  customer_phone    TEXT,
  shipping_address  TEXT,                             -- JSON {line1,line2,city,region,postal_code,country} or null (pickup)
  items             TEXT NOT NULL DEFAULT '[]',       -- JSON LineItem[] (+ product_id, name)
  subtotal_minor    BIGINT NOT NULL DEFAULT 0,
  tax_minor         BIGINT NOT NULL DEFAULT 0,
  shipping_minor    BIGINT NOT NULL DEFAULT 0,
  total_minor       BIGINT NOT NULL DEFAULT 0,
  currency          TEXT NOT NULL DEFAULT 'USD',
  tax_breakdown     TEXT,                             -- JSON TaxBreakdownRow[]
  contact_id        TEXT,
  invoice_id        TEXT,
  cart_id           TEXT,
  payment_ref       TEXT,
  consent_marketing BOOLEAN NOT NULL DEFAULT FALSE,
  notes             TEXT,
  paid_at           TIMESTAMPTZ,
  fulfilled_at      TIMESTAMPTZ,
  cancelled_at      TIMESTAMPTZ,
  created_at        TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at        TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX ASYNC IF NOT EXISTS idx_orders_user_created ON orders (user_id, created_at);

CREATE INDEX ASYNC IF NOT EXISTS idx_orders_user_status ON orders (user_id, status, created_at);

CREATE INDEX ASYNC IF NOT EXISTS idx_orders_invoice ON orders (invoice_id);

CREATE INDEX ASYNC IF NOT EXISTS idx_orders_user_email ON orders (user_id, customer_email);


-- ==== PHASE 8 LANE C ====
-- Phase 8 / Lane C: projects (milestones, tasks with assignees/due dates, budgets vs actuals, timeline)
-- DSQL rules: no FKs, no triggers, JSON as TEXT, CREATE INDEX ASYNC, one statement per block, no DEFAULT on ADD COLUMN.
-- Lane A owns tasks.due_at / tasks.assignee_id / tasks.priority (not repeated here).

-- ── projects ─────────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS projects (
  id                TEXT PRIMARY KEY,
  user_id           TEXT NOT NULL,
  name              TEXT NOT NULL,
  code              TEXT,                           -- short label, e.g. PRJ-001
  description_md    TEXT,
  contact_id        TEXT,
  quote_id          TEXT,
  status            TEXT NOT NULL DEFAULT 'planning', -- planning|active|on_hold|done|cancelled
  starts_on         DATE,
  due_on            DATE,
  budget_minor      BIGINT NOT NULL DEFAULT 0,
  currency          TEXT NOT NULL DEFAULT 'USD',
  billing_mode      TEXT NOT NULL DEFAULT 'none',   -- fixed|hourly|none
  hourly_rate_minor BIGINT NOT NULL DEFAULT 0,
  owner_member_id   TEXT,                           -- membership user id of the project owner
  color             TEXT,
  archived_at       TIMESTAMPTZ,
  created_at        TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at        TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX ASYNC IF NOT EXISTS idx_projects_user_status ON projects (user_id, status, archived_at, due_on);

CREATE INDEX ASYNC IF NOT EXISTS idx_projects_user_created ON projects (user_id, created_at, id);

CREATE INDEX ASYNC IF NOT EXISTS idx_projects_quote ON projects (user_id, quote_id);

-- ── project_milestones ───────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS project_milestones (
  id           TEXT PRIMARY KEY,
  user_id      TEXT NOT NULL,
  project_id   TEXT NOT NULL,
  name         TEXT NOT NULL,
  due_on       DATE,
  status       TEXT NOT NULL DEFAULT 'open',        -- open|done
  sort         INTEGER NOT NULL DEFAULT 0,
  completed_at TIMESTAMPTZ,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX ASYNC IF NOT EXISTS idx_project_milestones_project ON project_milestones (user_id, project_id, sort);

CREATE INDEX ASYNC IF NOT EXISTS idx_project_milestones_due ON project_milestones (user_id, status, due_on);

-- ── project_members ──────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS project_members (
  id             TEXT PRIMARY KEY,
  user_id        TEXT NOT NULL,
  project_id     TEXT NOT NULL,
  member_user_id TEXT,                              -- org membership user id (nullable)
  staff_id       TEXT,                              -- workforce staff profile (nullable)
  role           TEXT NOT NULL DEFAULT 'member',    -- lead|member|viewer
  created_at     TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX ASYNC IF NOT EXISTS idx_project_members_project ON project_members (user_id, project_id);

CREATE INDEX ASYNC IF NOT EXISTS idx_project_members_member ON project_members (user_id, member_user_id);

-- ── tasks: project linkage, planning fields, overdue bookkeeping ─────────────
ALTER TABLE tasks ADD COLUMN IF NOT EXISTS project_id TEXT;

ALTER TABLE tasks ADD COLUMN IF NOT EXISTS milestone_id TEXT;

ALTER TABLE tasks ADD COLUMN IF NOT EXISTS estimate_minutes INTEGER;

ALTER TABLE tasks ADD COLUMN IF NOT EXISTS sort INTEGER;

ALTER TABLE tasks ADD COLUMN IF NOT EXISTS depends_on TEXT;

ALTER TABLE tasks ADD COLUMN IF NOT EXISTS overdue_notified_at TIMESTAMPTZ;

CREATE INDEX ASYNC IF NOT EXISTS idx_tasks_project ON tasks (user_id, project_id, done);

CREATE INDEX ASYNC IF NOT EXISTS idx_tasks_overdue_sweep ON tasks (done, due_at, overdue_notified_at);

-- ── time_entries / expenses: direct project linkage (ref_kind='project' is kept too) ──
ALTER TABLE time_entries ADD COLUMN IF NOT EXISTS project_id TEXT;

CREATE INDEX ASYNC IF NOT EXISTS idx_time_entries_project ON time_entries (user_id, project_id);

ALTER TABLE expenses ADD COLUMN IF NOT EXISTS project_id TEXT;

CREATE INDEX ASYNC IF NOT EXISTS idx_expenses_project ON expenses (user_id, project_id);


-- ==== PHASE 8 LANE D ====
-- Phase 8 / Lane D: marketing — audiences, templates, campaigns, recipients, sequences, link clicks.
-- Aurora DSQL dialect: no FKs, no triggers, no sequences; JSON as TEXT; one statement per block.

CREATE TABLE IF NOT EXISTS audiences (
  id           TEXT PRIMARY KEY DEFAULT gen_random_uuid()::text,
  user_id      TEXT NOT NULL,
  name         TEXT NOT NULL,
  definition   TEXT NOT NULL DEFAULT '{}',   -- JSON {lifecycle[], tags[], q, consent_purpose, has_email, has_phone, last_activity_days, record_type, stage}
  is_dynamic   BOOLEAN NOT NULL DEFAULT TRUE,
  size_cache   INTEGER,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at   TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX ASYNC IF NOT EXISTS idx_audiences_user ON audiences (user_id, created_at);

CREATE TABLE IF NOT EXISTS email_templates (
  id           TEXT PRIMARY KEY DEFAULT gen_random_uuid()::text,
  user_id      TEXT NOT NULL,
  name         TEXT NOT NULL,
  subject      TEXT NOT NULL DEFAULT '',
  preheader    TEXT,
  body_md      TEXT NOT NULL DEFAULT '',      -- markdown + {{merge}} fields
  category     TEXT NOT NULL DEFAULT 'general',
  created_at   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at   TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX ASYNC IF NOT EXISTS idx_email_templates_user ON email_templates (user_id, created_at);

CREATE TABLE IF NOT EXISTS campaigns (
  id                 TEXT PRIMARY KEY DEFAULT gen_random_uuid()::text,
  user_id            TEXT NOT NULL,
  name               TEXT NOT NULL,
  channel            TEXT NOT NULL DEFAULT 'email',   -- email | sms
  audience_id        TEXT,
  template_id        TEXT,
  subject            TEXT,
  preheader          TEXT,
  body_md            TEXT NOT NULL DEFAULT '',
  from_name          TEXT,
  reply_to           TEXT,
  status             TEXT NOT NULL DEFAULT 'draft',   -- draft | scheduled | sending | sent | paused | cancelled
  schedule_at        TIMESTAMPTZ,
  sent_count         INTEGER NOT NULL DEFAULT 0,
  delivered_count    INTEGER NOT NULL DEFAULT 0,
  opened_count       INTEGER NOT NULL DEFAULT 0,
  clicked_count      INTEGER NOT NULL DEFAULT 0,
  bounced_count      INTEGER NOT NULL DEFAULT 0,
  unsubscribed_count INTEGER NOT NULL DEFAULT 0,
  skipped_count      INTEGER NOT NULL DEFAULT 0,
  created_by         TEXT,
  created_at         TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at         TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  started_at         TIMESTAMPTZ,
  finished_at        TIMESTAMPTZ
);

CREATE INDEX ASYNC IF NOT EXISTS idx_campaigns_user_status ON campaigns (user_id, status, created_at);

CREATE TABLE IF NOT EXISTS campaign_recipients (
  id           TEXT PRIMARY KEY DEFAULT gen_random_uuid()::text,
  user_id      TEXT NOT NULL,
  campaign_id  TEXT NOT NULL,
  contact_id   TEXT NOT NULL,
  email        TEXT,
  phone        TEXT,
  status       TEXT NOT NULL DEFAULT 'queued',  -- queued | skipped_no_consent | sent | delivered | bounced | failed | unsubscribed
  outbox_id    TEXT,
  sent_at      TIMESTAMPTZ,
  opened_at    TIMESTAMPTZ,
  clicked_at   TIMESTAMPTZ,
  error        TEXT,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (campaign_id, contact_id)
);

CREATE INDEX ASYNC IF NOT EXISTS idx_campaign_recipients_campaign_status ON campaign_recipients (campaign_id, status, created_at);

CREATE INDEX ASYNC IF NOT EXISTS idx_campaign_recipients_user ON campaign_recipients (user_id, status);

CREATE TABLE IF NOT EXISTS sequences (
  id              TEXT PRIMARY KEY DEFAULT gen_random_uuid()::text,
  user_id         TEXT NOT NULL,
  name            TEXT NOT NULL,
  trigger         TEXT NOT NULL DEFAULT 'manual',   -- manual | audience_join | event
  trigger_config  TEXT NOT NULL DEFAULT '{}',       -- JSON {audience_id?, event_type?}
  steps           TEXT NOT NULL DEFAULT '[]',       -- JSON [{delay_hours, channel, template_id?, subject?, body_md?}]
  status          TEXT NOT NULL DEFAULT 'active',   -- active | paused
  created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX ASYNC IF NOT EXISTS idx_sequences_user ON sequences (user_id, status);

CREATE TABLE IF NOT EXISTS sequence_enrollments (
  id             TEXT PRIMARY KEY DEFAULT gen_random_uuid()::text,
  user_id        TEXT NOT NULL,
  sequence_id    TEXT NOT NULL,
  contact_id     TEXT NOT NULL,
  step_index     INTEGER NOT NULL DEFAULT 0,
  next_at        TIMESTAMPTZ,
  status         TEXT NOT NULL DEFAULT 'active',    -- active | done | exited
  exited_reason  TEXT,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (sequence_id, contact_id)
);

CREATE INDEX ASYNC IF NOT EXISTS idx_sequence_enrollments_due ON sequence_enrollments (status, next_at);

CREATE INDEX ASYNC IF NOT EXISTS idx_sequence_enrollments_user_seq ON sequence_enrollments (user_id, sequence_id, created_at);

CREATE TABLE IF NOT EXISTS link_clicks (
  id            TEXT PRIMARY KEY DEFAULT gen_random_uuid()::text,
  user_id       TEXT NOT NULL,
  campaign_id   TEXT NOT NULL,
  recipient_id  TEXT NOT NULL,
  url           TEXT NOT NULL,
  clicked_at    TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX ASYNC IF NOT EXISTS idx_link_clicks_campaign ON link_clicks (campaign_id, clicked_at);


-- ==== PHASE 9 LANE A ====
ALTER TABLE agent_runs ADD COLUMN IF NOT EXISTS principal_role TEXT;
ALTER TABLE agent_runs ADD COLUMN IF NOT EXISTS principal_permissions TEXT;
ALTER TABLE sequence_enrollments ADD COLUMN IF NOT EXISTS last_step_sent_index INTEGER;
ALTER TABLE sequence_enrollments ADD COLUMN IF NOT EXISTS last_step_sent_at TIMESTAMPTZ;


-- ==== PHASE 9 LANE B ====
-- Phase 9 lane B: customer portal 2.0 — portal messaging

CREATE TABLE IF NOT EXISTS portal_messages (
  id               TEXT PRIMARY KEY,
  user_id          TEXT NOT NULL,
  contact_id       TEXT NOT NULL,
  direction        TEXT NOT NULL,            -- in (from contact) | out (from staff)
  body             TEXT NOT NULL,
  author_member_id TEXT,                     -- staff member user id for direction = out
  read_at          TIMESTAMPTZ,              -- in: read by staff; out: read by contact
  created_at       TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX ASYNC IF NOT EXISTS idx_portal_messages_contact ON portal_messages (user_id, contact_id, created_at, id);

CREATE INDEX ASYNC IF NOT EXISTS idx_portal_messages_unread ON portal_messages (user_id, direction, read_at, created_at);


-- ==== PHASE 9 LANE C ====
-- ==== PHASE 9 LANE C: calendar two-way sync + chat-app notifications ====

CREATE TABLE IF NOT EXISTS calendar_connections (
  id                   TEXT PRIMARY KEY,
  user_id              TEXT NOT NULL,
  provider             TEXT NOT NULL,                  -- google|outlook|simulated
  account_email        TEXT NOT NULL,
  auth                 TEXT,                           -- encrypted JSON (secure-store); NULL for simulated
  external_calendar_id TEXT,
  sync_cursor          TEXT,
  status               TEXT NOT NULL DEFAULT 'connected', -- connected|error|disabled
  last_sync_at         TIMESTAMPTZ,
  last_error           TEXT,
  settings             TEXT NOT NULL DEFAULT '{}',     -- JSON {push_bookings, pull_busy, calendar_id}
  created_at           TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX ASYNC IF NOT EXISTS idx_calendar_connections_user ON calendar_connections (user_id, created_at);

CREATE TABLE IF NOT EXISTS calendar_event_links (
  id               TEXT PRIMARY KEY,
  user_id          TEXT NOT NULL,
  connection_id    TEXT NOT NULL,
  booking_id       TEXT NOT NULL,
  external_event_id TEXT NOT NULL,
  etag             TEXT,
  last_pushed_at   TIMESTAMPTZ
);

CREATE UNIQUE INDEX ASYNC IF NOT EXISTS idx_calendar_event_links_conn_booking ON calendar_event_links (connection_id, booking_id);

CREATE TABLE IF NOT EXISTS external_busy (
  id                TEXT PRIMARY KEY,
  user_id           TEXT NOT NULL,
  connection_id     TEXT NOT NULL,
  external_event_id TEXT NOT NULL,
  starts_at         TIMESTAMPTZ NOT NULL,
  ends_at           TIMESTAMPTZ NOT NULL,
  summary_hash      TEXT,
  updated_at        TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX ASYNC IF NOT EXISTS idx_external_busy_conn_event ON external_busy (connection_id, external_event_id);

CREATE INDEX ASYNC IF NOT EXISTS idx_external_busy_user_range ON external_busy (user_id, starts_at);

CREATE TABLE IF NOT EXISTS calsync_sim_events (
  id            TEXT PRIMARY KEY,
  connection_id TEXT NOT NULL,
  calendar_id   TEXT NOT NULL,
  title         TEXT,
  starts_at     TIMESTAMPTZ NOT NULL,
  ends_at       TIMESTAMPTZ NOT NULL,
  updated_at    TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX ASYNC IF NOT EXISTS idx_calsync_sim_events_conn ON calsync_sim_events (connection_id, calendar_id);

CREATE TABLE IF NOT EXISTS calsync_cursors (
  name          TEXT PRIMARY KEY,
  last_event_at TIMESTAMPTZ,
  last_event_id TEXT,
  updated_at    TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS chat_integrations (
  id             TEXT PRIMARY KEY,
  user_id        TEXT NOT NULL,
  provider       TEXT NOT NULL,                        -- slack|teams|discord|webhook
  name           TEXT NOT NULL,
  webhook_url_enc TEXT NOT NULL,
  channel_label  TEXT,
  events         TEXT NOT NULL DEFAULT '[]',           -- JSON array of event type patterns
  enabled        BOOLEAN NOT NULL DEFAULT TRUE,
  last_status    TEXT,
  last_error     TEXT,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX ASYNC IF NOT EXISTS idx_chat_integrations_user ON chat_integrations (user_id, created_at);

CREATE TABLE IF NOT EXISTS chat_cursors (
  name          TEXT PRIMARY KEY,
  last_event_at TIMESTAMPTZ,
  last_event_id TEXT,
  updated_at    TIMESTAMPTZ NOT NULL DEFAULT NOW()
);


-- ==== PHASE 9 LANE D ====
-- Phase 9 lane D: workspace snapshots (portable configuration templates) + application registry.
-- One statement per block (Aurora DSQL). No foreign keys.

CREATE TABLE IF NOT EXISTS snapshots (
  id            TEXT PRIMARY KEY,
  user_id       TEXT NOT NULL,
  name          TEXT NOT NULL,
  description   TEXT,
  sections      TEXT NOT NULL DEFAULT '[]',   -- JSON array of section keys included
  payload       TEXT NOT NULL,                -- the snapshot JSON document (schema: 1)
  sha256        TEXT NOT NULL,
  size_bytes    INTEGER NOT NULL DEFAULT 0,
  source_org_id TEXT,
  visibility    TEXT NOT NULL DEFAULT 'private', -- private | agency
  created_by    TEXT,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX ASYNC IF NOT EXISTS snapshots_user_created_idx ON snapshots (user_id, created_at DESC);

CREATE INDEX ASYNC IF NOT EXISTS snapshots_user_visibility_idx ON snapshots (user_id, visibility);

CREATE TABLE IF NOT EXISTS snapshot_applications (
  id          TEXT PRIMARY KEY,
  user_id     TEXT NOT NULL,                  -- target workspace data id
  snapshot_id TEXT,
  applied_by  TEXT,
  mode        TEXT NOT NULL DEFAULT 'skip_existing',
  plan        TEXT,                           -- JSON plan summary
  result      TEXT,                           -- JSON result summary (+ errors)
  status      TEXT NOT NULL DEFAULT 'applied', -- applied | partial | failed
  created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX ASYNC IF NOT EXISTS snapshot_applications_user_created_idx ON snapshot_applications (user_id, created_at DESC);

CREATE TABLE IF NOT EXISTS snapshot_objects (
  id           TEXT PRIMARY KEY,
  user_id      TEXT NOT NULL,
  section      TEXT NOT NULL,
  natural_key  TEXT NOT NULL,
  object_id    TEXT NOT NULL,
  snapshot_sha TEXT,
  item_sha     TEXT,
  applied_at   TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX ASYNC IF NOT EXISTS snapshot_objects_key_uniq ON snapshot_objects (user_id, section, natural_key);


-- ==== PHASE 9 LANE E ====
-- Phase 9 lane E: AI cost controls (per-feature caps, daily cap, token ceiling, fallback model)
ALTER TABLE ai_budgets ADD COLUMN IF NOT EXISTS feature_caps TEXT;
ALTER TABLE ai_budgets ADD COLUMN IF NOT EXISTS daily_cap_micros BIGINT;
ALTER TABLE ai_budgets ADD COLUMN IF NOT EXISTS max_tokens_per_call INTEGER;
ALTER TABLE ai_budgets ADD COLUMN IF NOT EXISTS fallback_model TEXT;


-- ==== PHASE 10 LANE A ====
-- Phase 10 / Lane A: Aurora DSQL compatibility corrections.
-- DSQL rules: no FKs, no triggers, JSON as TEXT, CREATE INDEX ASYNC, one statement per block, no DEFAULT on ADD COLUMN.
-- Already-applied statements are hash-tracked and never edited in place; the corrections below supersede them.

-- ── invoice_payments: replace the partial unique index with a total one ──────
-- ref_key = provider_ref when present, otherwise the row id (so NULL provider_refs never collide).
-- Written by recordPayment / createPayLink in src/lib/money/invoices.ts. Legacy rows keep ref_key NULL
-- (NULLs are distinct in a unique index) and remain protected by the application-level lookup.
ALTER TABLE invoice_payments ADD COLUMN IF NOT EXISTS ref_key TEXT;

DROP INDEX IF EXISTS uq_invoice_payments_provider_ref;

CREATE UNIQUE INDEX ASYNC IF NOT EXISTS uq_invoice_payments_ref_key ON invoice_payments (invoice_id, provider, ref_key);

-- ── agency indexes created without ASYNC in the original migration ───────────
CREATE INDEX ASYNC IF NOT EXISTS agency_clients_user_id ON agency_clients(user_id);

CREATE INDEX ASYNC IF NOT EXISTS agency_employees_user_id ON agency_employees(user_id);

CREATE INDEX ASYNC IF NOT EXISTS agency_projects_user_id ON agency_projects(user_id);

CREATE INDEX ASYNC IF NOT EXISTS agency_projects_status ON agency_projects(status);

CREATE INDEX ASYNC IF NOT EXISTS agency_standups_user_id ON agency_daily_standups(user_id);

CREATE INDEX ASYNC IF NOT EXISTS agency_standups_risk ON agency_daily_standups(risk_level);

CREATE INDEX ASYNC IF NOT EXISTS agency_proposals_user_id ON agency_proposals(user_id);

CREATE INDEX ASYNC IF NOT EXISTS agency_client_audits_user_id ON agency_client_audits(user_id);


-- ==== PHASE 10 LANE B ====
-- Phase 10 lane B: KernelHub subscription plans, entitlements, seats, usage.

CREATE TABLE IF NOT EXISTS subscriptions (
  user_id                   TEXT PRIMARY KEY,                 -- org data id
  plan_key                  TEXT NOT NULL,                    -- free|starter|growth|scale|enterprise
  status                    TEXT NOT NULL DEFAULT 'trialing', -- trialing|active|past_due|cancelled|paused
  billing_interval          TEXT NOT NULL DEFAULT 'month',    -- month|year
  currency                  TEXT NOT NULL DEFAULT 'USD',
  seats_purchased           INTEGER NOT NULL DEFAULT 1,
  trial_ends_at             TIMESTAMPTZ,
  current_period_start      TIMESTAMPTZ,
  current_period_end        TIMESTAMPTZ,
  cancel_at_period_end      BOOLEAN NOT NULL DEFAULT FALSE,
  provider                  TEXT,
  provider_customer_ref     TEXT,
  provider_subscription_ref TEXT,
  pending_plan_key          TEXT,                             -- scheduled downgrade, applied at renewal
  pending_interval          TEXT,
  pending_seats             INTEGER,
  created_at                TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at                TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX ASYNC IF NOT EXISTS idx_subscriptions_due ON subscriptions (status, current_period_end);

CREATE TABLE IF NOT EXISTS plan_invoices (
  id               TEXT PRIMARY KEY,
  user_id          TEXT NOT NULL,
  subscription_id  TEXT NOT NULL,                             -- = subscriptions.user_id
  kind             TEXT NOT NULL DEFAULT 'subscribe',         -- subscribe|upgrade|seats|renewal
  plan_key         TEXT NOT NULL,
  billing_interval TEXT NOT NULL DEFAULT 'month',
  seats            INTEGER NOT NULL DEFAULT 1,
  period_start     TIMESTAMPTZ,
  period_end       TIMESTAMPTZ,
  amount_minor     BIGINT NOT NULL DEFAULT 0,
  currency         TEXT NOT NULL DEFAULT 'USD',
  status           TEXT NOT NULL DEFAULT 'open',              -- open|paid|void|failed
  provider         TEXT,
  provider_ref     TEXT,
  token_hash       TEXT,
  paid_at          TIMESTAMPTZ,
  pdf_hash         TEXT,
  created_at       TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX ASYNC IF NOT EXISTS idx_plan_invoices_user ON plan_invoices (user_id, created_at);

CREATE INDEX ASYNC IF NOT EXISTS idx_plan_invoices_token ON plan_invoices (token_hash);

CREATE TABLE IF NOT EXISTS usage_counters (
  user_id      TEXT NOT NULL,
  metric       TEXT NOT NULL,
  period_start DATE NOT NULL,
  value        BIGINT NOT NULL DEFAULT 0,
  updated_at   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (user_id, metric, period_start)
);

CREATE TABLE IF NOT EXISTS plan_overrides (
  user_id      TEXT PRIMARY KEY,
  entitlements TEXT NOT NULL DEFAULT '{}',                    -- JSON {plan_key?, limits?, features?}
  reason       TEXT,
  created_by   TEXT,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT NOW()
);


-- ==== PHASE 10 LANE C ====
-- Phase 10 lane C: alerting (rules + events)

CREATE TABLE IF NOT EXISTS alert_rules (
  id            TEXT PRIMARY KEY,
  user_id       TEXT,                                  -- org data id; NULL = platform rule (operator)
  key           TEXT NOT NULL,                         -- stable rule key, e.g. outbox_failed
  name          TEXT NOT NULL,
  condition     TEXT NOT NULL,                         -- JSON {metric, op, threshold, window_min}
  channel_ids   TEXT NOT NULL DEFAULT '[]',            -- JSON array: chat_integrations ids or "email:<address>"
  enabled       BOOLEAN NOT NULL DEFAULT FALSE,
  last_fired_at TIMESTAMPTZ,
  last_eval_at  TIMESTAMPTZ,
  cooldown_min  INTEGER NOT NULL DEFAULT 60,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX ASYNC IF NOT EXISTS idx_alert_rules_user ON alert_rules (user_id, key);

CREATE INDEX ASYNC IF NOT EXISTS idx_alert_rules_enabled ON alert_rules (enabled, last_eval_at);

CREATE TABLE IF NOT EXISTS alert_events (
  id          TEXT PRIMARY KEY,
  user_id     TEXT,
  rule_id     TEXT NOT NULL,
  fired_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  resolved_at TIMESTAMPTZ,
  value       DOUBLE PRECISION,
  message     TEXT
);

CREATE INDEX ASYNC IF NOT EXISTS idx_alert_events_user ON alert_events (user_id, fired_at);

CREATE INDEX ASYNC IF NOT EXISTS idx_alert_events_rule ON alert_events (rule_id, resolved_at);


-- ==== PHASE 10 LANE E ====
-- Phase 10 lane E: power-user UX (recent items, favourites, inbox snooze)

CREATE TABLE IF NOT EXISTS recent_items (
  id              TEXT PRIMARY KEY,
  user_id         TEXT NOT NULL,            -- org data id
  member_user_id  TEXT NOT NULL,            -- the member who opened it
  kind            TEXT NOT NULL,
  entity_id       TEXT NOT NULL,
  title           TEXT NOT NULL,
  href            TEXT NOT NULL,
  opened_at       TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Unique per org as well: page recents key on the href, which repeats across a member's orgs.
DROP INDEX IF EXISTS idx_recent_items_member_entity;
CREATE UNIQUE INDEX ASYNC IF NOT EXISTS idx_recent_items_org_member_entity ON recent_items (user_id, member_user_id, kind, entity_id);

CREATE INDEX ASYNC IF NOT EXISTS idx_recent_items_member_opened ON recent_items (user_id, member_user_id, opened_at);

CREATE TABLE IF NOT EXISTS favorites (
  id              TEXT PRIMARY KEY,
  user_id         TEXT NOT NULL,            -- org data id
  member_user_id  TEXT NOT NULL,
  kind            TEXT NOT NULL,            -- page | contact | order | ...
  entity_id       TEXT,                     -- NULL for pinned pages
  label           TEXT NOT NULL,
  href            TEXT NOT NULL,
  sort            INTEGER NOT NULL DEFAULT 0,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX ASYNC IF NOT EXISTS idx_favorites_member ON favorites (user_id, member_user_id, sort);

ALTER TABLE notification_outbox ADD COLUMN IF NOT EXISTS snoozed_until TIMESTAMPTZ;


-- ==== PHASE 11 LANE A ====
-- Phase 11 lane A: multi-location inventory, transfers and stock counts.
-- DSQL rules: no FKs, JSON as TEXT, CREATE INDEX ASYNC, one DDL per statement.

CREATE TABLE IF NOT EXISTS locations (
  id          TEXT PRIMARY KEY,
  user_id     TEXT NOT NULL,
  name        TEXT NOT NULL,
  code        TEXT,
  kind        TEXT NOT NULL DEFAULT 'warehouse',   -- store|warehouse|van|virtual
  address     TEXT,                                 -- JSON
  active      BOOLEAN NOT NULL DEFAULT TRUE,
  is_default  BOOLEAN NOT NULL DEFAULT FALSE,
  created_at  TIMESTAMPTZ DEFAULT NOW(),
  updated_at  TIMESTAMPTZ DEFAULT NOW()
);

CREATE INDEX ASYNC IF NOT EXISTS idx_locations_user ON locations (user_id, active);

CREATE TABLE IF NOT EXISTS stock_levels (
  user_id        TEXT NOT NULL,
  product_id     TEXT NOT NULL,
  location_id    TEXT NOT NULL,
  on_hand        INTEGER NOT NULL DEFAULT 0,
  reserved       INTEGER NOT NULL DEFAULT 0,
  reorder_point  INTEGER,                           -- per-location override (NULL = none)
  updated_at     TIMESTAMPTZ DEFAULT NOW(),
  PRIMARY KEY (user_id, product_id, location_id)
);

CREATE INDEX ASYNC IF NOT EXISTS idx_stock_levels_location ON stock_levels (user_id, location_id);

ALTER TABLE stock_movements ADD COLUMN IF NOT EXISTS location_id TEXT;

ALTER TABLE stock_movements ADD COLUMN IF NOT EXISTS transfer_id TEXT;

CREATE TABLE IF NOT EXISTS stock_transfers (
  id                TEXT PRIMARY KEY,
  user_id           TEXT NOT NULL,
  number            TEXT NOT NULL,                  -- TRF-000001 via doc_counters kind transfer
  from_location_id  TEXT NOT NULL,
  to_location_id    TEXT NOT NULL,
  status            TEXT NOT NULL DEFAULT 'draft',  -- draft|in_transit|received|cancelled
  note              TEXT,
  created_by        TEXT,
  shipped_at        TIMESTAMPTZ,
  received_at       TIMESTAMPTZ,
  created_at        TIMESTAMPTZ DEFAULT NOW(),
  updated_at        TIMESTAMPTZ DEFAULT NOW()
);

CREATE INDEX ASYNC IF NOT EXISTS idx_stock_transfers_user ON stock_transfers (user_id, status, created_at);

CREATE TABLE IF NOT EXISTS stock_transfer_lines (
  id            TEXT PRIMARY KEY,
  user_id       TEXT NOT NULL,
  transfer_id   TEXT NOT NULL,
  product_id    TEXT NOT NULL,
  qty           INTEGER NOT NULL,
  received_qty  INTEGER NOT NULL DEFAULT 0
);

CREATE INDEX ASYNC IF NOT EXISTS idx_stock_transfer_lines_transfer ON stock_transfer_lines (user_id, transfer_id);

CREATE TABLE IF NOT EXISTS stock_counts (
  id           TEXT PRIMARY KEY,
  user_id      TEXT NOT NULL,
  location_id  TEXT NOT NULL,
  status       TEXT NOT NULL DEFAULT 'open',        -- open|counted|applied
  created_by   TEXT,
  created_at   TIMESTAMPTZ DEFAULT NOW(),
  applied_at   TIMESTAMPTZ
);

CREATE INDEX ASYNC IF NOT EXISTS idx_stock_counts_user ON stock_counts (user_id, created_at);

CREATE TABLE IF NOT EXISTS stock_count_lines (
  id            TEXT PRIMARY KEY,
  user_id       TEXT NOT NULL,
  count_id      TEXT NOT NULL,
  product_id    TEXT NOT NULL,
  expected_qty  INTEGER NOT NULL DEFAULT 0,
  counted_qty   INTEGER
);

CREATE INDEX ASYNC IF NOT EXISTS idx_stock_count_lines_count ON stock_count_lines (user_id, count_id);

ALTER TABLE storefronts ADD COLUMN IF NOT EXISTS fulfil_location_id TEXT;


-- ==== PHASE 11 LANE B ====
-- ==== PHASE 11 LANE B: customer subscriptions & memberships ====
CREATE TABLE IF NOT EXISTS membership_plans (
  id              TEXT PRIMARY KEY,
  user_id         TEXT NOT NULL,
  slug            TEXT NOT NULL,
  name            TEXT NOT NULL,
  description_md  TEXT,
  amount_minor    BIGINT NOT NULL DEFAULT 0,
  currency        TEXT NOT NULL DEFAULT 'USD',
  interval        TEXT NOT NULL DEFAULT 'month',      -- week|month|quarter|year
  interval_count  INTEGER NOT NULL DEFAULT 1,
  trial_days      INTEGER NOT NULL DEFAULT 0,
  setup_fee_minor BIGINT NOT NULL DEFAULT 0,
  tax_rate_id     TEXT,
  product_id      TEXT,
  max_members     INTEGER,
  allow_pause     BOOLEAN NOT NULL DEFAULT TRUE,
  allow_quantity  BOOLEAN NOT NULL DEFAULT FALSE,
  benefits        TEXT,                                -- JSON [{label}]
  visibility      TEXT NOT NULL DEFAULT 'public',      -- public|private
  active          BOOLEAN NOT NULL DEFAULT TRUE,
  sort            INTEGER NOT NULL DEFAULT 0,
  created_at      TIMESTAMPTZ DEFAULT NOW(),
  updated_at      TIMESTAMPTZ DEFAULT NOW()
);
CREATE UNIQUE INDEX ASYNC IF NOT EXISTS uq_membership_plans_user_slug ON membership_plans (user_id, slug);
CREATE INDEX ASYNC IF NOT EXISTS idx_membership_plans_user_sort ON membership_plans (user_id, sort);

CREATE TABLE IF NOT EXISTS customer_subscriptions (
  id                    TEXT PRIMARY KEY,
  user_id               TEXT NOT NULL,
  plan_id               TEXT NOT NULL,
  contact_id            TEXT NOT NULL,
  status                TEXT NOT NULL,                 -- incomplete|trialing|active|past_due|paused|cancelled|expired
  quantity              INTEGER NOT NULL,
  start_at              TIMESTAMPTZ NOT NULL,
  trial_ends_at         TIMESTAMPTZ,
  current_period_start  TIMESTAMPTZ,
  current_period_end    TIMESTAMPTZ,
  next_charge_at        TIMESTAMPTZ,
  cancel_at_period_end  BOOLEAN NOT NULL DEFAULT FALSE,
  cancelled_at          TIMESTAMPTZ,
  pause_until           TIMESTAMPTZ,
  payment_ref           TEXT,
  provider              TEXT,
  failed_attempts       INTEGER NOT NULL DEFAULT 0,
  last_failure_at       TIMESTAMPTZ,
  last_invoice_id       TEXT,
  pending_adjustment_minor BIGINT NOT NULL DEFAULT 0,
  trial_reminder_at     TIMESTAMPTZ,
  join_token_hash       TEXT,
  created_at            TIMESTAMPTZ DEFAULT NOW(),
  updated_at            TIMESTAMPTZ DEFAULT NOW()
);
CREATE INDEX ASYNC IF NOT EXISTS idx_customer_subs_user_status ON customer_subscriptions (user_id, status);
CREATE INDEX ASYNC IF NOT EXISTS idx_customer_subs_contact ON customer_subscriptions (user_id, contact_id);
CREATE INDEX ASYNC IF NOT EXISTS idx_customer_subs_plan ON customer_subscriptions (plan_id);
CREATE INDEX ASYNC IF NOT EXISTS idx_customer_subs_due ON customer_subscriptions (next_charge_at);

CREATE TABLE IF NOT EXISTS subscription_charges (
  id               TEXT PRIMARY KEY,
  user_id          TEXT NOT NULL,
  subscription_id  TEXT NOT NULL,
  invoice_id       TEXT,
  period_start     TIMESTAMPTZ NOT NULL,
  period_end       TIMESTAMPTZ NOT NULL,
  amount_minor     BIGINT NOT NULL DEFAULT 0,
  currency         TEXT NOT NULL DEFAULT 'USD',
  status           TEXT NOT NULL DEFAULT 'pending',    -- pending|paid|failed|void
  attempt          INTEGER NOT NULL DEFAULT 0,
  provider_ref     TEXT,
  error            TEXT,
  created_at       TIMESTAMPTZ DEFAULT NOW()
);
CREATE UNIQUE INDEX ASYNC IF NOT EXISTS uq_subscription_charges_period ON subscription_charges (subscription_id, period_start);
CREATE INDEX ASYNC IF NOT EXISTS idx_subscription_charges_invoice ON subscription_charges (invoice_id);
CREATE INDEX ASYNC IF NOT EXISTS idx_subscription_charges_user ON subscription_charges (user_id, created_at);


-- ==== PHASE 11 LANE C ====
-- Phase 11 lane C: shipping, tracking and returns

CREATE TABLE IF NOT EXISTS shipping_connections (
  id               TEXT PRIMARY KEY,
  user_id          TEXT NOT NULL,
  provider         TEXT NOT NULL,                        -- easypost | shippo (simulated needs no row)
  auth             TEXT,                                 -- secure-store encrypted JSON {api_key}
  ship_from        TEXT,                                 -- JSON address
  default_package  TEXT,                                 -- JSON {weight_grams,length_cm,width_cm,height_cm}
  status           TEXT NOT NULL DEFAULT 'active',       -- active|disabled
  created_at       TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX ASYNC IF NOT EXISTS idx_shipping_connections_user_provider ON shipping_connections (user_id, provider);

CREATE TABLE IF NOT EXISTS shipping_rules (
  id          TEXT PRIMARY KEY,
  user_id     TEXT NOT NULL,
  name        TEXT NOT NULL,
  kind        TEXT NOT NULL,                             -- flat|weight_tiers|free_over|carrier_calculated
  config      TEXT NOT NULL DEFAULT '{}',                -- JSON per kind
  countries   TEXT NOT NULL DEFAULT '[]',                -- JSON array of ISO-2 / names; empty = everywhere
  active      BOOLEAN NOT NULL DEFAULT TRUE,
  sort        INTEGER NOT NULL DEFAULT 0,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX ASYNC IF NOT EXISTS idx_shipping_rules_user ON shipping_rules (user_id, sort);

CREATE TABLE IF NOT EXISTS shipments (
  id                     TEXT PRIMARY KEY,
  user_id                TEXT NOT NULL,
  order_id               TEXT,
  return_id              TEXT,
  status                 TEXT NOT NULL DEFAULT 'draft',  -- draft|label_purchased|in_transit|out_for_delivery|delivered|exception|returned|void
  carrier                TEXT,
  service                TEXT,
  rate_minor             BIGINT NOT NULL DEFAULT 0,
  currency               TEXT NOT NULL DEFAULT 'USD',
  tracking_number        TEXT,
  tracking_url           TEXT,
  label_url_or_attachment_id TEXT,
  weight_grams           INTEGER,
  dimensions             TEXT,                           -- JSON {length_cm,width_cm,height_cm}
  to_address             TEXT,
  from_address           TEXT,
  items                  TEXT NOT NULL DEFAULT '[]',     -- JSON [{product_id,description,qty}]
  insured_minor          BIGINT NOT NULL DEFAULT 0,
  provider_ref           TEXT,
  purchased_at           TIMESTAMPTZ,
  delivered_at           TIMESTAMPTZ,
  created_at             TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at             TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX ASYNC IF NOT EXISTS idx_shipments_user_created ON shipments (user_id, created_at);

CREATE INDEX ASYNC IF NOT EXISTS idx_shipments_order ON shipments (user_id, order_id);

CREATE UNIQUE INDEX ASYNC IF NOT EXISTS idx_shipments_tracking ON shipments (user_id, carrier, tracking_number);

CREATE TABLE IF NOT EXISTS shipment_events (
  id           TEXT PRIMARY KEY,
  user_id      TEXT NOT NULL,
  shipment_id  TEXT NOT NULL,
  status       TEXT NOT NULL,
  description  TEXT,
  location     TEXT,
  occurred_at  TIMESTAMPTZ NOT NULL,
  raw_hash     TEXT
);

CREATE UNIQUE INDEX ASYNC IF NOT EXISTS idx_shipment_events_unique ON shipment_events (shipment_id, occurred_at, status);

CREATE INDEX ASYNC IF NOT EXISTS idx_shipment_events_user ON shipment_events (user_id, shipment_id);

CREATE TABLE IF NOT EXISTS return_requests (
  id          TEXT PRIMARY KEY,
  user_id     TEXT NOT NULL,
  order_id    TEXT NOT NULL,
  contact_id  TEXT,
  status      TEXT NOT NULL DEFAULT 'requested',         -- requested|approved|rejected|label_sent|received|refunded|closed
  reason      TEXT,
  items       TEXT NOT NULL DEFAULT '[]',                -- JSON [{product_id,description,qty}]
  resolution  TEXT NOT NULL DEFAULT 'refund',            -- refund|exchange|store_credit
  notes       TEXT,
  refund_minor BIGINT NOT NULL DEFAULT 0,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX ASYNC IF NOT EXISTS idx_return_requests_user ON return_requests (user_id, created_at);

CREATE INDEX ASYNC IF NOT EXISTS idx_return_requests_order ON return_requests (user_id, order_id);

ALTER TABLE products ADD COLUMN IF NOT EXISTS weight_grams INTEGER;

ALTER TABLE products ADD COLUMN IF NOT EXISTS hs_code TEXT;

ALTER TABLE orders ADD COLUMN IF NOT EXISTS shipping_method TEXT;

ALTER TABLE orders ADD COLUMN IF NOT EXISTS shipping_quote TEXT;

ALTER TABLE storefronts ADD COLUMN IF NOT EXISTS return_window_days INTEGER;


-- ==== PHASE 11 LANE D ====
-- Phase 11 lane D: country tax compliance (GST / VAT / US sales tax, e-invoicing, filings)
CREATE TABLE IF NOT EXISTS tax_profiles (
  user_id             TEXT PRIMARY KEY,
  regime              TEXT NOT NULL DEFAULT 'generic',
  country             TEXT,
  state_province      TEXT,
  registration_number TEXT,
  registration_type   TEXT NOT NULL DEFAULT 'regular',
  filing_frequency    TEXT NOT NULL DEFAULT 'quarterly',
  e_invoicing_enabled BOOLEAN NOT NULL DEFAULT FALSE,
  settings            TEXT NOT NULL DEFAULT '{}',
  updated_at          TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE crm_contacts ADD COLUMN IF NOT EXISTS tax_country TEXT;

ALTER TABLE crm_contacts ADD COLUMN IF NOT EXISTS tax_state TEXT;

ALTER TABLE crm_contacts ADD COLUMN IF NOT EXISTS tax_registration_type TEXT;

ALTER TABLE products ADD COLUMN IF NOT EXISTS hsn_sac_code TEXT;

ALTER TABLE products ADD COLUMN IF NOT EXISTS tax_category TEXT;

ALTER TABLE quotes ADD COLUMN IF NOT EXISTS place_of_supply TEXT;

ALTER TABLE quotes ADD COLUMN IF NOT EXISTS reverse_charge BOOLEAN;

ALTER TABLE quotes ADD COLUMN IF NOT EXISTS tax_regime TEXT;

ALTER TABLE invoices ADD COLUMN IF NOT EXISTS place_of_supply TEXT;

ALTER TABLE invoices ADD COLUMN IF NOT EXISTS reverse_charge BOOLEAN;

ALTER TABLE invoices ADD COLUMN IF NOT EXISTS tax_regime TEXT;

ALTER TABLE invoices ADD COLUMN IF NOT EXISTS e_invoice_ref TEXT;

ALTER TABLE invoices ADD COLUMN IF NOT EXISTS e_invoice_status TEXT;

CREATE TABLE IF NOT EXISTS tax_filings (
  id            TEXT PRIMARY KEY,
  user_id       TEXT NOT NULL,
  regime        TEXT NOT NULL,
  period_start  TIMESTAMPTZ NOT NULL,
  period_end    TIMESTAMPTZ NOT NULL,
  status        TEXT NOT NULL DEFAULT 'draft',
  totals        TEXT NOT NULL DEFAULT '{}',
  report_hash   TEXT,
  filed_ref     TEXT,
  filed_at      TIMESTAMPTZ,
  notes         TEXT,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX ASYNC IF NOT EXISTS idx_tax_filings_user_period ON tax_filings (user_id, period_start);

CREATE TABLE IF NOT EXISTS e_invoices (
  id            TEXT PRIMARY KEY,
  user_id       TEXT NOT NULL,
  invoice_id    TEXT NOT NULL,
  format        TEXT NOT NULL,
  status        TEXT NOT NULL DEFAULT 'draft',
  payload       TEXT,
  payload_hash  TEXT,
  provider_ref  TEXT,
  error         TEXT,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at    TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX ASYNC IF NOT EXISTS uq_e_invoices_invoice_format ON e_invoices (invoice_id, format);

CREATE INDEX ASYNC IF NOT EXISTS idx_e_invoices_user_created ON e_invoices (user_id, created_at);

CREATE TABLE IF NOT EXISTS tax_exemptions (
  id              TEXT PRIMARY KEY,
  user_id         TEXT NOT NULL,
  contact_id      TEXT NOT NULL,
  jurisdiction    TEXT NOT NULL,
  certificate_ref TEXT,
  expires_at      TIMESTAMPTZ,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX ASYNC IF NOT EXISTS idx_tax_exemptions_user_contact ON tax_exemptions (user_id, contact_id);


-- ==== PHASE 11 LANE E ====
-- Phase 11 / Lane E: customer engagement (surveys, reviews, loyalty, gift cards, vouchers, referrals).
-- DSQL rules: no FKs/triggers, JSON as TEXT, CREATE INDEX ASYNC, one statement per block.

CREATE TABLE IF NOT EXISTS surveys (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  name TEXT NOT NULL,
  kind TEXT NOT NULL,
  questions TEXT NOT NULL,
  trigger_event TEXT,
  delay_hours INTEGER NOT NULL,
  channel TEXT NOT NULL,
  active BOOLEAN NOT NULL,
  thank_you_md TEXT,
  public_review_prompt BOOLEAN NOT NULL,
  review_url TEXT,
  created_at TIMESTAMPTZ DEFAULT NOW(),
  updated_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE INDEX ASYNC IF NOT EXISTS idx_surveys_user ON surveys (user_id, active);

CREATE TABLE IF NOT EXISTS survey_requests (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  survey_id TEXT NOT NULL,
  contact_id TEXT,
  entity_kind TEXT NOT NULL,
  entity_id TEXT NOT NULL,
  token_hash TEXT NOT NULL,
  status TEXT NOT NULL,
  send_after TIMESTAMPTZ,
  sent_at TIMESTAMPTZ,
  completed_at TIMESTAMPTZ,
  expires_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE UNIQUE INDEX ASYNC IF NOT EXISTS uq_survey_requests_entity ON survey_requests (survey_id, entity_kind, entity_id);

CREATE INDEX ASYNC IF NOT EXISTS idx_survey_requests_due ON survey_requests (status, send_after);

CREATE INDEX ASYNC IF NOT EXISTS idx_survey_requests_user ON survey_requests (user_id, created_at);

CREATE TABLE IF NOT EXISTS survey_responses (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  survey_id TEXT NOT NULL,
  request_id TEXT NOT NULL,
  contact_id TEXT,
  score INTEGER,
  answers TEXT NOT NULL,
  comment TEXT,
  public BOOLEAN NOT NULL,
  created_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE UNIQUE INDEX ASYNC IF NOT EXISTS uq_survey_responses_request ON survey_responses (request_id);

CREATE INDEX ASYNC IF NOT EXISTS idx_survey_responses_user ON survey_responses (user_id, created_at);

CREATE INDEX ASYNC IF NOT EXISTS idx_survey_responses_survey ON survey_responses (survey_id, created_at);

CREATE TABLE IF NOT EXISTS testimonials (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  response_id TEXT NOT NULL,
  quote TEXT NOT NULL,
  author_name TEXT NOT NULL,
  rating INTEGER,
  featured BOOLEAN NOT NULL,
  published BOOLEAN NOT NULL,
  created_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE UNIQUE INDEX ASYNC IF NOT EXISTS uq_testimonials_response ON testimonials (user_id, response_id);

CREATE INDEX ASYNC IF NOT EXISTS idx_testimonials_user ON testimonials (user_id, published, created_at);

CREATE TABLE IF NOT EXISTS engagement_cursors (
  name TEXT PRIMARY KEY,
  last_event_at TIMESTAMPTZ,
  last_event_id TEXT,
  updated_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS loyalty_programs (
  user_id TEXT PRIMARY KEY,
  enabled BOOLEAN NOT NULL,
  earn_points INTEGER NOT NULL,
  per_minor INTEGER NOT NULL,
  redeem_value_minor_per_point INTEGER NOT NULL,
  tiers TEXT NOT NULL,
  expiry_months INTEGER,
  min_redeem_points INTEGER NOT NULL,
  max_redeem_pct_bp INTEGER NOT NULL,
  updated_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS loyalty_accounts (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  contact_id TEXT NOT NULL,
  balance BIGINT NOT NULL,
  lifetime_points BIGINT NOT NULL,
  tier TEXT,
  updated_at TIMESTAMPTZ DEFAULT NOW(),
  created_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE UNIQUE INDEX ASYNC IF NOT EXISTS uq_loyalty_accounts_contact ON loyalty_accounts (user_id, contact_id);

CREATE TABLE IF NOT EXISTS loyalty_ledger (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  account_id TEXT NOT NULL,
  kind TEXT NOT NULL,
  points BIGINT NOT NULL,
  balance_after BIGINT NOT NULL,
  ref_kind TEXT,
  ref_id TEXT,
  note TEXT,
  created_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE UNIQUE INDEX ASYNC IF NOT EXISTS uq_loyalty_ledger_ref ON loyalty_ledger (user_id, kind, ref_kind, ref_id);

CREATE INDEX ASYNC IF NOT EXISTS idx_loyalty_ledger_account ON loyalty_ledger (account_id, created_at);

CREATE TABLE IF NOT EXISTS gift_cards (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  code_hash TEXT NOT NULL,
  code_last4 TEXT NOT NULL,
  initial_minor BIGINT NOT NULL,
  balance_minor BIGINT NOT NULL,
  currency TEXT NOT NULL,
  status TEXT NOT NULL,
  purchaser_contact_id TEXT,
  recipient_email TEXT,
  message TEXT,
  expires_at TIMESTAMPTZ,
  issued_via TEXT NOT NULL,
  order_id TEXT,
  created_at TIMESTAMPTZ DEFAULT NOW(),
  updated_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE UNIQUE INDEX ASYNC IF NOT EXISTS uq_gift_cards_code ON gift_cards (user_id, code_hash);

CREATE INDEX ASYNC IF NOT EXISTS idx_gift_cards_user ON gift_cards (user_id, created_at);

CREATE TABLE IF NOT EXISTS gift_card_ledger (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  gift_card_id TEXT NOT NULL,
  kind TEXT NOT NULL,
  amount_minor BIGINT NOT NULL,
  balance_after BIGINT NOT NULL,
  ref_kind TEXT,
  ref_id TEXT,
  created_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE UNIQUE INDEX ASYNC IF NOT EXISTS uq_gift_card_ledger_ref ON gift_card_ledger (user_id, kind, ref_kind, ref_id);

CREATE INDEX ASYNC IF NOT EXISTS idx_gift_card_ledger_card ON gift_card_ledger (gift_card_id, created_at);

CREATE TABLE IF NOT EXISTS vouchers (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  code_upper TEXT NOT NULL,
  name TEXT NOT NULL,
  kind TEXT NOT NULL,
  value INTEGER NOT NULL,
  currency TEXT,
  min_subtotal_minor BIGINT NOT NULL,
  max_uses INTEGER,
  per_contact_limit INTEGER,
  used_count INTEGER NOT NULL,
  starts_at TIMESTAMPTZ,
  ends_at TIMESTAMPTZ,
  applies_to TEXT NOT NULL,
  applies_config TEXT,
  stackable BOOLEAN NOT NULL,
  active BOOLEAN NOT NULL,
  created_at TIMESTAMPTZ DEFAULT NOW(),
  updated_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE UNIQUE INDEX ASYNC IF NOT EXISTS uq_vouchers_code ON vouchers (user_id, code_upper);

CREATE TABLE IF NOT EXISTS voucher_redemptions (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  voucher_id TEXT NOT NULL,
  contact_id TEXT,
  entity_kind TEXT NOT NULL,
  entity_id TEXT NOT NULL,
  amount_minor BIGINT NOT NULL,
  created_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE UNIQUE INDEX ASYNC IF NOT EXISTS uq_voucher_redemptions_entity ON voucher_redemptions (voucher_id, entity_kind, entity_id);

CREATE INDEX ASYNC IF NOT EXISTS idx_voucher_redemptions_contact ON voucher_redemptions (voucher_id, contact_id);

CREATE TABLE IF NOT EXISTS referral_codes (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  contact_id TEXT NOT NULL,
  code TEXT NOT NULL,
  created_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE UNIQUE INDEX ASYNC IF NOT EXISTS uq_referral_codes_code ON referral_codes (user_id, code);

CREATE UNIQUE INDEX ASYNC IF NOT EXISTS uq_referral_codes_contact ON referral_codes (user_id, contact_id);

CREATE TABLE IF NOT EXISTS referrals (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  referrer_contact_id TEXT NOT NULL,
  code TEXT NOT NULL,
  referee_contact_id TEXT,
  status TEXT NOT NULL,
  reward_points INTEGER NOT NULL,
  reward_voucher_id TEXT,
  qualified_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE UNIQUE INDEX ASYNC IF NOT EXISTS uq_referrals_referee ON referrals (user_id, referee_contact_id);

CREATE INDEX ASYNC IF NOT EXISTS idx_referrals_referrer ON referrals (user_id, referrer_contact_id, created_at);

ALTER TABLE products ADD COLUMN IF NOT EXISTS is_gift_card BOOLEAN;


-- ==== PHASE 12: a ====
-- Phase 12 lane A: built-in bookkeeping (double-entry general ledger, bank reconciliation, period close).
-- DSQL rules: no FKs, JSON as TEXT, CREATE INDEX ASYNC, one DDL per statement.

CREATE TABLE IF NOT EXISTS ledger_settings (
  user_id         TEXT PRIMARY KEY,
  enabled         BOOLEAN NOT NULL DEFAULT FALSE,    -- org setting bookkeeping_enabled
  base_currency   TEXT NOT NULL DEFAULT 'USD',       -- reporting currency of the books
  start_date      DATE,                              -- sources dated before this are not posted
  enabled_at      TIMESTAMPTZ,
  enabled_by      TEXT,
  last_sweep_at   TIMESTAMPTZ,
  updated_at      TIMESTAMPTZ DEFAULT NOW()
);

CREATE INDEX ASYNC IF NOT EXISTS idx_ledger_settings_sweep ON ledger_settings (enabled, last_sweep_at);

CREATE TABLE IF NOT EXISTS ledger_cursors (
  name TEXT PRIMARY KEY,
  last_event_at TIMESTAMPTZ,
  last_event_id TEXT,
  updated_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS ledger_accounts (
  id           TEXT PRIMARY KEY,
  user_id      TEXT NOT NULL,
  code         TEXT NOT NULL,
  name         TEXT NOT NULL,
  type         TEXT NOT NULL,                        -- asset|liability|equity|income|expense
  subtype      TEXT NOT NULL DEFAULT 'other',        -- bank|receivable|payable|tax_payable|tax_receivable|inventory|cogs|revenue|deferred_revenue|gift_card_liability|loyalty_liability|payroll|rounding|fx_gain_loss|retained_earnings|other
  currency     TEXT,
  is_system    BOOLEAN NOT NULL DEFAULT FALSE,
  system_key   TEXT,                                 -- stable role used by the posting rules (ar, bank, revenue, ...)
  archived_at  TIMESTAMPTZ,
  created_at   TIMESTAMPTZ DEFAULT NOW()
);

CREATE UNIQUE INDEX ASYNC IF NOT EXISTS uq_ledger_accounts_code ON ledger_accounts (user_id, code);

CREATE TABLE IF NOT EXISTS journal_entries (
  id               TEXT PRIMARY KEY,
  user_id          TEXT NOT NULL,
  number           INTEGER NOT NULL,                 -- per-org counter (doc_counters kind journal_entry)
  entry_date       DATE NOT NULL,
  memo             TEXT,
  source_kind      TEXT NOT NULL,                    -- manual|invoice|payment|refund|credit_note|expense|bill|bill_payment|stock|gift_card|payroll|bank_line|bank_transfer|reversal
  source_id        TEXT NOT NULL,
  source_event_id  TEXT NOT NULL DEFAULT '',
  status           TEXT NOT NULL DEFAULT 'draft',    -- draft|posted|reversed
  reverses_id      TEXT,
  period_key       TEXT NOT NULL,                    -- YYYY-MM
  currency         TEXT NOT NULL,
  fx_rate          TEXT NOT NULL DEFAULT '1',        -- 1 entry currency = fx_rate base currency
  created_by       TEXT,
  created_at       TIMESTAMPTZ DEFAULT NOW(),
  posted_at        TIMESTAMPTZ
);

CREATE UNIQUE INDEX ASYNC IF NOT EXISTS uq_journal_entries_source ON journal_entries (user_id, source_kind, source_id, source_event_id);

CREATE INDEX ASYNC IF NOT EXISTS idx_journal_entries_date ON journal_entries (user_id, entry_date, number);

CREATE INDEX ASYNC IF NOT EXISTS idx_journal_entries_period ON journal_entries (user_id, period_key, status);

CREATE TABLE IF NOT EXISTS journal_lines (
  id                 TEXT PRIMARY KEY,
  user_id            TEXT NOT NULL,
  entry_id           TEXT NOT NULL,
  account_id         TEXT NOT NULL,
  debit_minor        BIGINT NOT NULL DEFAULT 0,
  credit_minor       BIGINT NOT NULL DEFAULT 0,
  currency           TEXT NOT NULL,
  base_debit_minor   BIGINT NOT NULL DEFAULT 0,      -- org reporting currency
  base_credit_minor  BIGINT NOT NULL DEFAULT 0,
  contact_id         TEXT,
  tax_rate_id        TEXT,
  memo               TEXT,
  line_no            INTEGER NOT NULL DEFAULT 0
);

CREATE INDEX ASYNC IF NOT EXISTS idx_journal_lines_entry ON journal_lines (user_id, entry_id, line_no);

CREATE INDEX ASYNC IF NOT EXISTS idx_journal_lines_account ON journal_lines (user_id, account_id);

CREATE TABLE IF NOT EXISTS ledger_periods (
  user_id     TEXT NOT NULL,
  period_key  TEXT NOT NULL,                         -- YYYY-MM
  status      TEXT NOT NULL DEFAULT 'open',          -- open|closed
  closed_at   TIMESTAMPTZ,
  closed_by   TEXT,
  PRIMARY KEY (user_id, period_key)
);

CREATE TABLE IF NOT EXISTS bank_statements (
  id             TEXT PRIMARY KEY,
  user_id        TEXT NOT NULL,
  account_id     TEXT NOT NULL,
  filename       TEXT,
  imported_at    TIMESTAMPTZ DEFAULT NOW(),
  opening_minor  BIGINT,
  closing_minor  BIGINT,
  currency       TEXT NOT NULL,
  reconciled_at  TIMESTAMPTZ,
  reconciled_by  TEXT
);

CREATE INDEX ASYNC IF NOT EXISTS idx_bank_statements_account ON bank_statements (user_id, account_id, imported_at);

CREATE TABLE IF NOT EXISTS bank_lines (
  id                TEXT PRIMARY KEY,
  user_id           TEXT NOT NULL,
  statement_id      TEXT NOT NULL,
  account_id        TEXT NOT NULL,
  posted_at         DATE NOT NULL,
  description       TEXT,
  amount_minor      BIGINT NOT NULL,                 -- positive = money in, negative = money out
  reference         TEXT,
  match_status      TEXT NOT NULL DEFAULT 'unmatched', -- unmatched|matched|excluded
  matched_entry_id  TEXT,
  transfer_entry_id TEXT,                            -- clearing -> bank transfer posted by the match
  locked            BOOLEAN NOT NULL DEFAULT FALSE,  -- set when the statement is reconciled
  hash              TEXT NOT NULL,
  created_at        TIMESTAMPTZ DEFAULT NOW()
);

CREATE UNIQUE INDEX ASYNC IF NOT EXISTS uq_bank_lines_hash ON bank_lines (user_id, account_id, hash);

CREATE INDEX ASYNC IF NOT EXISTS idx_bank_lines_statement ON bank_lines (user_id, statement_id, posted_at);

CREATE INDEX ASYNC IF NOT EXISTS idx_bank_lines_status ON bank_lines (user_id, match_status, posted_at);

CREATE INDEX ASYNC IF NOT EXISTS idx_bank_lines_entry ON bank_lines (user_id, matched_entry_id);

CREATE TABLE IF NOT EXISTS budgets (
  id            TEXT PRIMARY KEY,
  user_id       TEXT NOT NULL,
  account_id    TEXT NOT NULL,
  period_key    TEXT NOT NULL,                       -- YYYY-MM
  amount_minor  BIGINT NOT NULL DEFAULT 0,           -- base currency
  updated_at    TIMESTAMPTZ DEFAULT NOW()
);

CREATE UNIQUE INDEX ASYNC IF NOT EXISTS uq_budgets_account_period ON budgets (user_id, account_id, period_key);


-- ==== PHASE 12: b ====
-- Phase 12 lane B: point of sale (registers, cash sessions, sales, tenders, refunds)

CREATE TABLE IF NOT EXISTS pos_registers (
  id                     TEXT PRIMARY KEY,
  user_id                TEXT NOT NULL,
  location_id            TEXT,                               -- locations.id; NULL = org default / legacy single stock
  name                   TEXT NOT NULL,
  receipt_header         TEXT,
  receipt_footer         TEXT,
  default_tax_inclusive  BOOLEAN NOT NULL DEFAULT FALSE,
  currency               TEXT NOT NULL DEFAULT 'USD',
  settings               TEXT NOT NULL DEFAULT '{}',         -- JSON: quick keys, tip presets, rounding, oversell, thresholds
  active                 BOOLEAN NOT NULL DEFAULT TRUE,
  created_at             TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at             TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX ASYNC IF NOT EXISTS idx_pos_registers_user ON pos_registers (user_id, created_at);

CREATE TABLE IF NOT EXISTS pos_sessions (
  id                   TEXT PRIMARY KEY,
  user_id              TEXT NOT NULL,
  register_id          TEXT NOT NULL,
  open_key             TEXT NOT NULL,                        -- 'open' while open, the session id once closed (one open session per register)
  opened_by            TEXT,
  opened_at            TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  opening_float_minor  BIGINT NOT NULL DEFAULT 0,
  closed_by            TEXT,
  closed_at            TIMESTAMPTZ,
  counted_cash_minor   BIGINT,
  expected_cash_minor  BIGINT,
  variance_minor       BIGINT,
  status               TEXT NOT NULL DEFAULT 'open',         -- open|closed
  notes                TEXT,
  z_report             TEXT                                  -- JSON snapshot taken at close
);

CREATE UNIQUE INDEX ASYNC IF NOT EXISTS uq_pos_sessions_open ON pos_sessions (user_id, register_id, open_key);

CREATE INDEX ASYNC IF NOT EXISTS idx_pos_sessions_user ON pos_sessions (user_id, opened_at);

CREATE TABLE IF NOT EXISTS pos_sales (
  id               TEXT PRIMARY KEY,
  user_id          TEXT NOT NULL,
  register_id      TEXT NOT NULL,
  session_id       TEXT,
  number           TEXT,                                     -- POS-000001; assigned on completion
  order_id         TEXT,                                     -- orders.id (channel 'pos')
  contact_id       TEXT,
  staff_id         TEXT,
  status           TEXT NOT NULL DEFAULT 'parked',           -- parked|processing|completed|voided|refunded|partially_refunded
  items            TEXT NOT NULL DEFAULT '[]',               -- JSON priced lines
  cart             TEXT,                                     -- JSON cart input (parked sales)
  discounts        TEXT,                                     -- JSON vouchers / loyalty applied
  tax_breakdown    TEXT,
  subtotal_minor   BIGINT NOT NULL DEFAULT 0,
  discount_minor   BIGINT NOT NULL DEFAULT 0,
  tax_minor        BIGINT NOT NULL DEFAULT 0,
  tip_minor        BIGINT NOT NULL DEFAULT 0,
  rounding_minor   BIGINT NOT NULL DEFAULT 0,
  total_minor      BIGINT NOT NULL DEFAULT 0,
  refunded_minor   BIGINT NOT NULL DEFAULT 0,
  currency         TEXT NOT NULL DEFAULT 'USD',
  client_uuid      TEXT NOT NULL,                            -- offline idempotency key (unique per org)
  note             TEXT,
  created_by       TEXT,
  created_at       TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  completed_at     TIMESTAMPTZ,
  voided_at        TIMESTAMPTZ,
  updated_at       TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX ASYNC IF NOT EXISTS uq_pos_sales_client_uuid ON pos_sales (user_id, client_uuid);

CREATE INDEX ASYNC IF NOT EXISTS idx_pos_sales_user_created ON pos_sales (user_id, created_at, id);

CREATE INDEX ASYNC IF NOT EXISTS idx_pos_sales_session ON pos_sales (user_id, session_id);

CREATE INDEX ASYNC IF NOT EXISTS idx_pos_sales_order ON pos_sales (user_id, order_id);

CREATE TABLE IF NOT EXISTS pos_payments (
  id              TEXT PRIMARY KEY,
  user_id         TEXT NOT NULL,
  sale_id         TEXT NOT NULL,
  session_id      TEXT,
  method          TEXT NOT NULL,                             -- cash|card|gift_card|store_credit|voucher|loyalty|external|split
  amount_minor    BIGINT NOT NULL DEFAULT 0,
  tendered_minor  BIGINT,
  change_minor    BIGINT NOT NULL DEFAULT 0,
  refunded_minor  BIGINT NOT NULL DEFAULT 0,
  provider        TEXT,
  provider_ref    TEXT,
  status          TEXT NOT NULL DEFAULT 'succeeded',         -- succeeded|voided|refunded|partially_refunded
  created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX ASYNC IF NOT EXISTS idx_pos_payments_sale ON pos_payments (user_id, sale_id);

CREATE INDEX ASYNC IF NOT EXISTS idx_pos_payments_session ON pos_payments (user_id, session_id);

CREATE TABLE IF NOT EXISTS pos_cash_movements (
  id            TEXT PRIMARY KEY,
  user_id       TEXT NOT NULL,
  session_id    TEXT NOT NULL,
  kind          TEXT NOT NULL,                               -- pay_in|pay_out|drop
  amount_minor  BIGINT NOT NULL,
  reason        TEXT,
  created_by    TEXT,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX ASYNC IF NOT EXISTS idx_pos_cash_movements_session ON pos_cash_movements (user_id, session_id);

CREATE TABLE IF NOT EXISTS pos_refunds (
  id            TEXT PRIMARY KEY,
  user_id       TEXT NOT NULL,
  sale_id       TEXT NOT NULL,
  session_id    TEXT,                                        -- session whose drawer paid the cash part
  items         TEXT NOT NULL DEFAULT '[]',                  -- JSON [{line, qty, amount_minor, restocked}]
  tenders       TEXT NOT NULL DEFAULT '[]',                  -- JSON [{payment_id, method, amount_minor, ref}]
  amount_minor  BIGINT NOT NULL DEFAULT 0,
  tax_minor     BIGINT NOT NULL DEFAULT 0,
  cash_minor    BIGINT NOT NULL DEFAULT 0,
  restock       BOOLEAN NOT NULL DEFAULT FALSE,
  reason        TEXT,
  staff_id      TEXT,
  created_by    TEXT,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX ASYNC IF NOT EXISTS idx_pos_refunds_sale ON pos_refunds (user_id, sale_id);

CREATE INDEX ASYNC IF NOT EXISTS idx_pos_refunds_session ON pos_refunds (user_id, session_id);

ALTER TABLE products ADD COLUMN IF NOT EXISTS barcode TEXT;

ALTER TABLE products ADD COLUMN IF NOT EXISTS pos_quick_key BOOLEAN;

ALTER TABLE products ADD COLUMN IF NOT EXISTS pos_category TEXT;

CREATE INDEX ASYNC IF NOT EXISTS idx_products_barcode ON products (user_id, barcode);

ALTER TABLE orders ADD COLUMN IF NOT EXISTS channel TEXT;

ALTER TABLE staff_profiles ADD COLUMN IF NOT EXISTS pos_pin_hash TEXT;

ALTER TABLE staff_profiles ADD COLUMN IF NOT EXISTS pos_pin_failed INTEGER;

ALTER TABLE staff_profiles ADD COLUMN IF NOT EXISTS pos_pin_locked_until TIMESTAMPTZ;

ALTER TABLE staff_profiles ADD COLUMN IF NOT EXISTS pos_manager BOOLEAN;


-- ==== PHASE 12: c ====
-- Phase 12 lane C: scheduling 2.0 (resources, staff assignment, classes, waitlist, session packs,
-- recurring appointments) and field service (service jobs, checklists, dispatch).
-- DSQL rules: no FKs, JSON as TEXT, TEXT ids, one statement per block, ASYNC indexes, bare ADD COLUMN.

CREATE TABLE IF NOT EXISTS resources (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  kind TEXT NOT NULL,                 -- room|equipment|vehicle|other
  name TEXT NOT NULL,
  location_id TEXT,                   -- inventory_locations.id (optional; a vehicle's van stock lives here)
  capacity INTEGER NOT NULL,
  active BOOLEAN NOT NULL,
  created_at TIMESTAMPTZ NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL
);

CREATE INDEX ASYNC IF NOT EXISTS idx_resources_user ON resources (user_id, active, name);

CREATE TABLE IF NOT EXISTS booking_type_resources (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  booking_type_id TEXT NOT NULL,
  resource_id TEXT NOT NULL,
  required BOOLEAN NOT NULL,
  created_at TIMESTAMPTZ NOT NULL
);

CREATE UNIQUE INDEX ASYNC IF NOT EXISTS uq_booking_type_resources ON booking_type_resources (user_id, booking_type_id, resource_id);

ALTER TABLE booking_types ADD COLUMN IF NOT EXISTS staff_mode TEXT;

ALTER TABLE booking_types ADD COLUMN IF NOT EXISTS staff_ids TEXT;

ALTER TABLE booking_types ADD COLUMN IF NOT EXISTS capacity INTEGER;

ALTER TABLE booking_types ADD COLUMN IF NOT EXISTS deposit_minor INTEGER;

ALTER TABLE booking_types ADD COLUMN IF NOT EXISTS requires_payment BOOLEAN;

ALTER TABLE booking_types ADD COLUMN IF NOT EXISTS no_show_fee_minor INTEGER;

ALTER TABLE bookings ADD COLUMN IF NOT EXISTS staff_id TEXT;

ALTER TABLE bookings ADD COLUMN IF NOT EXISTS series_id TEXT;

CREATE INDEX ASYNC IF NOT EXISTS idx_bookings_staff ON bookings (user_id, staff_id, starts_at);

CREATE INDEX ASYNC IF NOT EXISTS idx_bookings_series ON bookings (user_id, series_id, starts_at);

-- A resource held for a time window by a booking, class session or service job.
CREATE TABLE IF NOT EXISTS resource_allocations (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  resource_id TEXT NOT NULL,
  ref_kind TEXT NOT NULL,             -- booking|session|job
  ref_id TEXT NOT NULL,
  starts_at TIMESTAMPTZ NOT NULL,
  ends_at TIMESTAMPTZ NOT NULL,
  created_at TIMESTAMPTZ NOT NULL
);

CREATE INDEX ASYNC IF NOT EXISTS idx_resource_allocations_window ON resource_allocations (user_id, resource_id, starts_at);

CREATE INDEX ASYNC IF NOT EXISTS idx_resource_allocations_ref ON resource_allocations (user_id, ref_kind, ref_id);

-- Weekly / fortnightly / monthly rule for class timetables and one customer's appointment series.
CREATE TABLE IF NOT EXISTS recurrences (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  kind TEXT NOT NULL,                 -- class|appointment
  booking_type_id TEXT,
  contact_id TEXT,
  freq TEXT NOT NULL,                 -- weekly|fortnightly|monthly
  weekdays TEXT NOT NULL,             -- JSON array of 0-6 (Sunday = 0)
  start_date TEXT NOT NULL,           -- YYYY-MM-DD in timezone
  start_minute INTEGER NOT NULL,      -- minutes from local midnight
  duration_minutes INTEGER NOT NULL,
  until_date TEXT,
  occurrence_count INTEGER,
  timezone TEXT NOT NULL,
  staff_id TEXT,
  resource_id TEXT,
  capacity INTEGER,
  status TEXT NOT NULL,               -- active|cancelled
  created_at TIMESTAMPTZ NOT NULL
);

CREATE INDEX ASYNC IF NOT EXISTS idx_recurrences_user ON recurrences (user_id, kind, created_at);

CREATE TABLE IF NOT EXISTS class_sessions (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  booking_type_id TEXT NOT NULL,
  starts_at TIMESTAMPTZ NOT NULL,
  ends_at TIMESTAMPTZ NOT NULL,
  staff_id TEXT,
  resource_id TEXT,
  capacity INTEGER NOT NULL,
  booked_count INTEGER NOT NULL,
  waitlist_count INTEGER NOT NULL,
  status TEXT NOT NULL,               -- scheduled|cancelled|completed
  recurrence_id TEXT,
  reminder_sent_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL
);

CREATE INDEX ASYNC IF NOT EXISTS idx_class_sessions_user_start ON class_sessions (user_id, starts_at);

CREATE INDEX ASYNC IF NOT EXISTS idx_class_sessions_type ON class_sessions (user_id, booking_type_id, starts_at);

CREATE INDEX ASYNC IF NOT EXISTS idx_class_sessions_status_start ON class_sessions (status, starts_at);

-- One seat in a class session.
CREATE TABLE IF NOT EXISTS class_bookings (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  session_id TEXT NOT NULL,
  contact_id TEXT,
  name TEXT NOT NULL,
  email TEXT,
  phone TEXT,
  status TEXT NOT NULL,               -- booked|cancelled|attended|no_show
  pack_id TEXT,                       -- session_packs.id when a credit paid for the seat
  cancel_token_hash TEXT,
  source TEXT NOT NULL,               -- manual|public|agent|waitlist
  checked_in_at TIMESTAMPTZ,
  fee_invoice_id TEXT,
  created_at TIMESTAMPTZ NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL
);

CREATE INDEX ASYNC IF NOT EXISTS idx_class_bookings_session ON class_bookings (user_id, session_id, status);

CREATE INDEX ASYNC IF NOT EXISTS idx_class_bookings_contact ON class_bookings (user_id, contact_id, created_at);

CREATE INDEX ASYNC IF NOT EXISTS idx_class_bookings_cancel ON class_bookings (cancel_token_hash);

CREATE TABLE IF NOT EXISTS waitlist_entries (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  session_id TEXT,
  booking_type_id TEXT,
  window_from TIMESTAMPTZ,
  window_to TIMESTAMPTZ,
  contact_id TEXT,
  name TEXT NOT NULL,
  email TEXT,
  phone TEXT,
  position INTEGER NOT NULL,
  status TEXT NOT NULL,               -- waiting|offered|claimed|expired|cancelled
  offer_expires_at TIMESTAMPTZ,
  token_hash TEXT,
  created_at TIMESTAMPTZ NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL
);

CREATE INDEX ASYNC IF NOT EXISTS idx_waitlist_session ON waitlist_entries (user_id, session_id, status, position);

CREATE INDEX ASYNC IF NOT EXISTS idx_waitlist_token ON waitlist_entries (token_hash);

CREATE INDEX ASYNC IF NOT EXISTS idx_waitlist_offer_expiry ON waitlist_entries (status, offer_expires_at);

CREATE TABLE IF NOT EXISTS session_packs (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  contact_id TEXT NOT NULL,
  booking_type_id TEXT,               -- NULL = any class / booking type
  name TEXT NOT NULL,
  total INTEGER NOT NULL,
  remaining INTEGER NOT NULL,
  expires_at TIMESTAMPTZ,
  invoice_id TEXT,
  product_id TEXT,
  created_at TIMESTAMPTZ NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL
);

CREATE INDEX ASYNC IF NOT EXISTS idx_session_packs_contact ON session_packs (user_id, contact_id, created_at);

CREATE TABLE IF NOT EXISTS job_checklist_templates (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  name TEXT NOT NULL,
  items TEXT NOT NULL,                -- JSON array of { label, required }
  active BOOLEAN NOT NULL,
  created_at TIMESTAMPTZ NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL
);

CREATE INDEX ASYNC IF NOT EXISTS idx_job_checklist_templates_user ON job_checklist_templates (user_id, name);

CREATE TABLE IF NOT EXISTS service_jobs (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  number TEXT NOT NULL,               -- JOB-000001
  contact_id TEXT,
  site_address TEXT,                  -- JSON { line1, line2, city, state, postal_code, country }
  lat DOUBLE PRECISION,
  lng DOUBLE PRECISION,
  record_id TEXT,
  project_id TEXT,
  booking_id TEXT,
  quote_id TEXT,
  ticket_id TEXT,
  title TEXT NOT NULL,
  description TEXT,
  priority TEXT NOT NULL,             -- low|normal|high|urgent
  status TEXT NOT NULL,               -- unscheduled|scheduled|en_route|on_site|completed|cancelled|invoiced
  scheduled_start TIMESTAMPTZ,
  scheduled_end TIMESTAMPTZ,
  assigned_staff_ids TEXT NOT NULL,   -- JSON array of staff_profiles.id
  resource_id TEXT,                   -- vehicle; parts are consumed from its location
  route_order INTEGER,
  checklist TEXT NOT NULL,            -- JSON array of { id, label, required, done, notes, photo_ids }
  parts TEXT NOT NULL,                -- JSON array of { product_id, qty }
  labour_minutes INTEGER NOT NULL,
  customer_signature TEXT,            -- JSON { name, svg_path, signed_at, ip, typed }
  en_route_at TIMESTAMPTZ,
  on_site_at TIMESTAMPTZ,
  completed_at TIMESTAMPTZ,
  cancelled_at TIMESTAMPTZ,
  invoice_id TEXT,
  report_attachment_id TEXT,
  reminder_sent_at TIMESTAMPTZ,
  created_by TEXT,
  created_at TIMESTAMPTZ NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL
);

CREATE INDEX ASYNC IF NOT EXISTS idx_service_jobs_user_created ON service_jobs (user_id, created_at, id);

CREATE INDEX ASYNC IF NOT EXISTS idx_service_jobs_user_status ON service_jobs (user_id, status, scheduled_start);

CREATE INDEX ASYNC IF NOT EXISTS idx_service_jobs_schedule ON service_jobs (status, scheduled_start);

CREATE UNIQUE INDEX ASYNC IF NOT EXISTS uq_service_jobs_number ON service_jobs (user_id, number);

-- Timeline of a job (status changes with timestamps, notes, assignments).
CREATE TABLE IF NOT EXISTS service_job_events (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  job_id TEXT NOT NULL,
  kind TEXT NOT NULL,                 -- created|scheduled|assigned|status|note|checklist|parts|signature|invoiced|report
  note TEXT,
  actor TEXT,
  data TEXT,
  created_at TIMESTAMPTZ NOT NULL
);

CREATE INDEX ASYNC IF NOT EXISTS idx_service_job_events_job ON service_job_events (user_id, job_id, created_at);


-- ==== PHASE 12: d ====
-- Phase 12 lane D: light manufacturing (BOMs, production orders, kitting, lots) and the asset register
ALTER TABLE products ADD COLUMN IF NOT EXISTS is_kit BOOLEAN;

ALTER TABLE products ADD COLUMN IF NOT EXISTS tracking TEXT;

CREATE TABLE IF NOT EXISTS boms (
  id          TEXT PRIMARY KEY,
  user_id     TEXT NOT NULL,
  product_id  TEXT NOT NULL,
  version     INTEGER NOT NULL DEFAULT 1,
  name        TEXT NOT NULL,
  status      TEXT NOT NULL DEFAULT 'draft',
  kind        TEXT NOT NULL DEFAULT 'standard',
  output_qty  INTEGER NOT NULL DEFAULT 1,
  yield_pct   NUMERIC(6,2) NOT NULL DEFAULT 100,
  notes       TEXT,
  created_by  TEXT,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX ASYNC IF NOT EXISTS idx_boms_user_product ON boms (user_id, product_id, status);

CREATE INDEX ASYNC IF NOT EXISTS idx_boms_user_created_id ON boms (user_id, created_at, id);

CREATE TABLE IF NOT EXISTS bom_lines (
  id                    TEXT PRIMARY KEY,
  user_id               TEXT NOT NULL,
  bom_id                TEXT NOT NULL,
  component_product_id  TEXT NOT NULL,
  qty                   NUMERIC(18,4) NOT NULL DEFAULT 1,
  unit                  TEXT,
  scrap_pct             NUMERIC(6,2) NOT NULL DEFAULT 0,
  optional              BOOLEAN NOT NULL DEFAULT FALSE,
  sort                  INTEGER NOT NULL DEFAULT 0,
  created_at            TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX ASYNC IF NOT EXISTS idx_bom_lines_bom ON bom_lines (user_id, bom_id);

CREATE INDEX ASYNC IF NOT EXISTS idx_bom_lines_component ON bom_lines (user_id, component_product_id);

CREATE TABLE IF NOT EXISTS bom_operations (
  id                 TEXT PRIMARY KEY,
  user_id            TEXT NOT NULL,
  bom_id             TEXT NOT NULL,
  seq                INTEGER NOT NULL DEFAULT 10,
  name               TEXT NOT NULL,
  work_center        TEXT,
  setup_min          INTEGER NOT NULL DEFAULT 0,
  run_min_per_unit   NUMERIC(10,2) NOT NULL DEFAULT 0,
  labour_rate_minor  BIGINT NOT NULL DEFAULT 0,
  instructions       TEXT,
  created_at         TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX ASYNC IF NOT EXISTS idx_bom_operations_bom ON bom_operations (user_id, bom_id);

CREATE TABLE IF NOT EXISTS production_orders (
  id                    TEXT PRIMARY KEY,
  user_id               TEXT NOT NULL,
  number                TEXT NOT NULL,
  product_id            TEXT NOT NULL,
  bom_id                TEXT NOT NULL,
  bom_snapshot          TEXT NOT NULL DEFAULT '{}',
  qty_planned           INTEGER NOT NULL,
  qty_completed         INTEGER NOT NULL DEFAULT 0,
  qty_scrapped          INTEGER NOT NULL DEFAULT 0,
  location_id           TEXT,
  status                TEXT NOT NULL DEFAULT 'draft',
  due_at                TIMESTAMPTZ,
  started_at            TIMESTAMPTZ,
  completed_at          TIMESTAMPTZ,
  source_kind           TEXT NOT NULL DEFAULT 'manual',
  source_id             TEXT,
  assigned_staff_ids    TEXT NOT NULL DEFAULT '[]',
  notes                 TEXT,
  currency              TEXT NOT NULL DEFAULT 'USD',
  material_cost_minor   BIGINT NOT NULL DEFAULT 0,
  labour_cost_minor     BIGINT NOT NULL DEFAULT 0,
  overhead_cost_minor   BIGINT NOT NULL DEFAULT 0,
  cost_absorbed_minor   BIGINT NOT NULL DEFAULT 0,
  created_by            TEXT,
  created_at            TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at            TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX ASYNC IF NOT EXISTS uq_production_orders_number ON production_orders (user_id, number);

CREATE INDEX ASYNC IF NOT EXISTS idx_production_orders_status ON production_orders (user_id, status, due_at);

CREATE INDEX ASYNC IF NOT EXISTS idx_production_orders_product ON production_orders (user_id, product_id);

CREATE INDEX ASYNC IF NOT EXISTS idx_production_orders_created_id ON production_orders (user_id, created_at, id);

CREATE TABLE IF NOT EXISTS production_consumptions (
  id                    TEXT PRIMARY KEY,
  user_id               TEXT NOT NULL,
  order_id              TEXT NOT NULL,
  component_product_id  TEXT NOT NULL,
  qty_planned           INTEGER NOT NULL DEFAULT 0,
  qty_reserved          INTEGER NOT NULL DEFAULT 0,
  qty_issued            INTEGER NOT NULL DEFAULT 0,
  cost_minor            BIGINT NOT NULL DEFAULT 0,
  std_cost_minor        BIGINT NOT NULL DEFAULT 0,
  optional              BOOLEAN NOT NULL DEFAULT FALSE,
  created_at            TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at            TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX ASYNC IF NOT EXISTS uq_production_consumptions_component ON production_consumptions (user_id, order_id, component_product_id);

CREATE INDEX ASYNC IF NOT EXISTS idx_production_consumptions_product ON production_consumptions (user_id, component_product_id);

CREATE TABLE IF NOT EXISTS production_operation_logs (
  id             TEXT PRIMARY KEY,
  user_id        TEXT NOT NULL,
  order_id       TEXT NOT NULL,
  seq            INTEGER NOT NULL DEFAULT 10,
  name           TEXT,
  staff_id       TEXT,
  started_at     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  ended_at       TIMESTAMPTZ,
  minutes        INTEGER,
  qty_good       INTEGER NOT NULL DEFAULT 0,
  qty_scrap      INTEGER NOT NULL DEFAULT 0,
  rate_minor     BIGINT NOT NULL DEFAULT 0,
  time_entry_id  TEXT,
  created_by     TEXT,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX ASYNC IF NOT EXISTS idx_production_operation_logs_order ON production_operation_logs (user_id, order_id, seq);

CREATE INDEX ASYNC IF NOT EXISTS idx_production_operation_logs_staff ON production_operation_logs (user_id, staff_id, started_at);

CREATE TABLE IF NOT EXISTS stock_lots (
  id           TEXT PRIMARY KEY,
  user_id      TEXT NOT NULL,
  product_id   TEXT NOT NULL,
  location_id  TEXT,
  lot_code     TEXT NOT NULL,
  expires_at   TIMESTAMPTZ,
  qty_on_hand  INTEGER NOT NULL DEFAULT 0,
  qty_initial  INTEGER NOT NULL DEFAULT 0,
  cost_minor   BIGINT NOT NULL DEFAULT 0,
  received_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  source_kind  TEXT,
  source_id    TEXT,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX ASYNC IF NOT EXISTS idx_stock_lots_product ON stock_lots (user_id, product_id, location_id);

CREATE INDEX ASYNC IF NOT EXISTS idx_stock_lots_code ON stock_lots (user_id, lot_code);

CREATE INDEX ASYNC IF NOT EXISTS idx_stock_lots_source ON stock_lots (user_id, source_kind, source_id);

CREATE TABLE IF NOT EXISTS stock_lot_moves (
  id          TEXT PRIMARY KEY,
  user_id     TEXT NOT NULL,
  lot_id      TEXT NOT NULL,
  product_id  TEXT NOT NULL,
  kind        TEXT NOT NULL,
  qty         INTEGER NOT NULL,
  ref_kind    TEXT,
  ref_id      TEXT,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX ASYNC IF NOT EXISTS idx_stock_lot_moves_lot ON stock_lot_moves (user_id, lot_id);

CREATE INDEX ASYNC IF NOT EXISTS idx_stock_lot_moves_ref ON stock_lot_moves (user_id, ref_kind, ref_id);

CREATE TABLE IF NOT EXISTS assets (
  id                       TEXT PRIMARY KEY,
  user_id                  TEXT NOT NULL,
  code                     TEXT NOT NULL,
  name                     TEXT NOT NULL,
  category                 TEXT,
  serial_number            TEXT,
  location_id              TEXT,
  assigned_staff_id        TEXT,
  purchase_date            DATE,
  cost_minor               BIGINT NOT NULL DEFAULT 0,
  currency                 TEXT NOT NULL DEFAULT 'USD',
  salvage_minor            BIGINT NOT NULL DEFAULT 0,
  useful_life_months       INTEGER NOT NULL DEFAULT 60,
  method                   TEXT NOT NULL DEFAULT 'straight_line',
  status                   TEXT NOT NULL DEFAULT 'in_service',
  disposed_at              TIMESTAMPTZ,
  disposal_proceeds_minor  BIGINT,
  supplier_bill_id         TEXT,
  attachment_ids           TEXT NOT NULL DEFAULT '[]',
  notes                    TEXT,
  created_by               TEXT,
  created_at               TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at               TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX ASYNC IF NOT EXISTS idx_assets_user_status ON assets (user_id, status);

CREATE INDEX ASYNC IF NOT EXISTS idx_assets_user_created_id ON assets (user_id, created_at, id);

CREATE UNIQUE INDEX ASYNC IF NOT EXISTS uq_assets_code ON assets (user_id, code);

CREATE TABLE IF NOT EXISTS asset_maintenance (
  id             TEXT PRIMARY KEY,
  user_id        TEXT NOT NULL,
  asset_id       TEXT NOT NULL,
  kind           TEXT NOT NULL DEFAULT 'preventive',
  title          TEXT,
  due_at         TIMESTAMPTZ,
  done_at        TIMESTAMPTZ,
  interval_days  INTEGER,
  meter_reading  NUMERIC(14,2),
  cost_minor     BIGINT NOT NULL DEFAULT 0,
  notes          TEXT,
  ref_kind       TEXT,
  ref_id         TEXT,
  reminded_at    TIMESTAMPTZ,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at     TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX ASYNC IF NOT EXISTS idx_asset_maintenance_asset ON asset_maintenance (user_id, asset_id, due_at);

CREATE INDEX ASYNC IF NOT EXISTS idx_asset_maintenance_due ON asset_maintenance (user_id, done_at, due_at);

CREATE TABLE IF NOT EXISTS asset_depreciation (
  id                 TEXT PRIMARY KEY,
  user_id            TEXT NOT NULL,
  asset_id           TEXT NOT NULL,
  period_key         TEXT NOT NULL,
  amount_minor       BIGINT NOT NULL,
  accumulated_minor  BIGINT NOT NULL,
  currency           TEXT NOT NULL DEFAULT 'USD',
  created_at         TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX ASYNC IF NOT EXISTS uq_asset_depreciation_period ON asset_depreciation (user_id, asset_id, period_key);

CREATE INDEX ASYNC IF NOT EXISTS idx_asset_depreciation_period ON asset_depreciation (user_id, period_key);


-- ==== PHASE 12: e ====
-- Phase 12 · Lane E — globalization (contact language, signed-document locale)

-- Preferred language of a contact (supported UI locale code: en, es, hi, fr, de, pt, ar, id, ja, zh).
-- Drives the language of emails/SMS/PDFs sent to them and of their public pages. NULL = org default.
ALTER TABLE crm_contacts ADD COLUMN IF NOT EXISTS language TEXT;

-- Locale the quote PDF was rendered in when it was accepted, so the fingerprinted
-- document can be re-rendered byte-for-byte later. NULL = en (all earlier acceptances).
ALTER TABLE quote_acceptances ADD COLUMN IF NOT EXISTS doc_locale TEXT;


-- ==== PHASE 13: a ====
-- Phase 13 lane A: learning platform (courses, lessons, quizzes, enrollments, progress, assignments, certificates, cohorts).
-- DSQL rules: no FKs/triggers/sequences, JSON as TEXT, CREATE INDEX ASYNC, one statement per block.

CREATE TABLE IF NOT EXISTS courses (
  id                    TEXT PRIMARY KEY,
  user_id               TEXT NOT NULL,
  slug                  TEXT NOT NULL,
  title                 TEXT NOT NULL,
  summary               TEXT,
  description_md        TEXT,
  cover_attachment_id   TEXT,
  status                TEXT NOT NULL DEFAULT 'draft',      -- draft|published|archived
  visibility            TEXT NOT NULL DEFAULT 'public',     -- public|members|internal
  product_id            TEXT,                               -- paid when set (price lives on the product)
  membership_plan_ids   TEXT,                               -- JSON array of membership_plans.id granting access
  allow_self_enroll     BOOLEAN NOT NULL DEFAULT TRUE,      -- free public courses: learners can enrol themselves
  certificate_enabled   BOOLEAN NOT NULL DEFAULT TRUE,
  certificate_title     TEXT,
  level                 TEXT,
  sort                  INTEGER NOT NULL DEFAULT 0,
  published_at          TIMESTAMPTZ,
  created_by            TEXT,
  created_at            TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at            TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX ASYNC IF NOT EXISTS uq_courses_user_slug ON courses (user_id, slug);

CREATE INDEX ASYNC IF NOT EXISTS idx_courses_user_status ON courses (user_id, status, sort);

CREATE INDEX ASYNC IF NOT EXISTS idx_courses_user_product ON courses (user_id, product_id);

CREATE TABLE IF NOT EXISTS course_sections (
  id          TEXT PRIMARY KEY,
  user_id     TEXT NOT NULL,
  course_id   TEXT NOT NULL,
  title       TEXT NOT NULL,
  sort        INTEGER NOT NULL DEFAULT 0,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX ASYNC IF NOT EXISTS idx_course_sections_course ON course_sections (user_id, course_id, sort);

CREATE TABLE IF NOT EXISTS lessons (
  id             TEXT PRIMARY KEY,
  user_id        TEXT NOT NULL,
  course_id      TEXT NOT NULL,
  section_id     TEXT NOT NULL,
  title          TEXT NOT NULL,
  kind           TEXT NOT NULL DEFAULT 'text',     -- text|video_url|file|quiz|assignment
  body_md        TEXT,
  video_url      TEXT,                             -- https only; youtube/vimeo/loom/.mp4 allowlist
  attachment_id  TEXT,                             -- kind=file
  duration_min   INTEGER NOT NULL DEFAULT 0,
  drip_days      INTEGER NOT NULL DEFAULT 0,       -- days after enrolment (or cohort start) the lesson unlocks
  is_preview     BOOLEAN NOT NULL DEFAULT FALSE,   -- visible on the public landing page
  sort           INTEGER NOT NULL DEFAULT 0,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at     TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX ASYNC IF NOT EXISTS idx_lessons_course ON lessons (user_id, course_id, sort);

CREATE INDEX ASYNC IF NOT EXISTS idx_lessons_section ON lessons (user_id, section_id, sort);

CREATE TABLE IF NOT EXISTS quizzes (
  id              TEXT PRIMARY KEY,
  user_id         TEXT NOT NULL,
  course_id       TEXT NOT NULL,
  lesson_id       TEXT NOT NULL,
  pass_pct        INTEGER NOT NULL DEFAULT 70,
  attempts_limit  INTEGER,                         -- NULL = unlimited
  randomize       BOOLEAN NOT NULL DEFAULT FALSE,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX ASYNC IF NOT EXISTS uq_quizzes_lesson ON quizzes (user_id, lesson_id);

CREATE TABLE IF NOT EXISTS quiz_questions (
  id           TEXT PRIMARY KEY,
  user_id      TEXT NOT NULL,
  quiz_id      TEXT NOT NULL,
  kind         TEXT NOT NULL DEFAULT 'single',     -- single|multi|true_false|short
  prompt       TEXT NOT NULL,
  options      TEXT,                               -- JSON [{id,text}]
  correct      TEXT,                               -- JSON: option ids, ["true"|"false"], or accepted short answers
  points       INTEGER NOT NULL DEFAULT 1,
  explanation  TEXT,
  sort         INTEGER NOT NULL DEFAULT 0,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX ASYNC IF NOT EXISTS idx_quiz_questions_quiz ON quiz_questions (user_id, quiz_id, sort);

CREATE TABLE IF NOT EXISTS course_cohorts (
  id          TEXT PRIMARY KEY,
  user_id     TEXT NOT NULL,
  course_id   TEXT NOT NULL,
  name        TEXT NOT NULL,
  start_date  DATE NOT NULL,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX ASYNC IF NOT EXISTS idx_course_cohorts_course ON course_cohorts (user_id, course_id, start_date);

CREATE TABLE IF NOT EXISTS course_enrollments (
  id                TEXT PRIMARY KEY,
  user_id           TEXT NOT NULL,
  course_id         TEXT NOT NULL,
  contact_id        TEXT,
  staff_id          TEXT,
  learner_key       TEXT NOT NULL,                 -- contact:<id> | staff:<id> (one enrolment per learner per course)
  source            TEXT NOT NULL DEFAULT 'manual', -- purchase|membership|manual|invite|self
  source_ref        TEXT,
  cohort_id         TEXT,
  status            TEXT NOT NULL DEFAULT 'active', -- active|completed|revoked
  progress_pct      INTEGER NOT NULL DEFAULT 0,
  enrolled_at       TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  started_at        TIMESTAMPTZ,
  completed_at      TIMESTAMPTZ,
  last_activity_at  TIMESTAMPTZ,
  drip_checked_at   TIMESTAMPTZ,
  created_at        TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at        TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX ASYNC IF NOT EXISTS uq_course_enrollments_learner ON course_enrollments (user_id, course_id, learner_key);

CREATE INDEX ASYNC IF NOT EXISTS idx_course_enrollments_course ON course_enrollments (user_id, course_id, status);

CREATE INDEX ASYNC IF NOT EXISTS idx_course_enrollments_contact ON course_enrollments (user_id, contact_id);

CREATE INDEX ASYNC IF NOT EXISTS idx_course_enrollments_staff ON course_enrollments (user_id, staff_id);

CREATE INDEX ASYNC IF NOT EXISTS idx_course_enrollments_drip ON course_enrollments (status, drip_checked_at);

CREATE TABLE IF NOT EXISTS lesson_progress (
  user_id        TEXT NOT NULL,
  enrollment_id  TEXT NOT NULL,
  lesson_id      TEXT NOT NULL,
  course_id      TEXT NOT NULL,
  status         TEXT NOT NULL DEFAULT 'started',  -- started|completed
  started_at     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  completed_at   TIMESTAMPTZ,
  PRIMARY KEY (user_id, enrollment_id, lesson_id)
);

CREATE INDEX ASYNC IF NOT EXISTS idx_lesson_progress_course ON lesson_progress (user_id, course_id, lesson_id);

CREATE TABLE IF NOT EXISTS quiz_attempts (
  id             TEXT PRIMARY KEY,
  user_id        TEXT NOT NULL,
  enrollment_id  TEXT NOT NULL,
  quiz_id        TEXT NOT NULL,
  lesson_id      TEXT NOT NULL,
  course_id      TEXT NOT NULL,
  attempt_no     INTEGER NOT NULL,
  answers        TEXT NOT NULL,                    -- JSON {question_id: string[] | string}
  results        TEXT,                             -- JSON per-question grading
  score_points   INTEGER NOT NULL DEFAULT 0,
  max_points     INTEGER NOT NULL DEFAULT 0,
  score_pct      INTEGER NOT NULL DEFAULT 0,
  passed         BOOLEAN NOT NULL DEFAULT FALSE,
  graded_at      TIMESTAMPTZ,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX ASYNC IF NOT EXISTS uq_quiz_attempts_no ON quiz_attempts (user_id, enrollment_id, quiz_id, attempt_no);

CREATE INDEX ASYNC IF NOT EXISTS idx_quiz_attempts_quiz ON quiz_attempts (user_id, quiz_id, created_at);

CREATE TABLE IF NOT EXISTS assignment_submissions (
  id             TEXT PRIMARY KEY,
  user_id        TEXT NOT NULL,
  enrollment_id  TEXT NOT NULL,
  lesson_id      TEXT NOT NULL,
  course_id      TEXT NOT NULL,
  body_md        TEXT,
  attachment_id  TEXT,
  status         TEXT NOT NULL DEFAULT 'submitted', -- submitted|passed|needs_revision
  grade_pct      INTEGER,
  feedback       TEXT,
  graded_by      TEXT,
  graded_at      TIMESTAMPTZ,
  submitted_at   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at     TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX ASYNC IF NOT EXISTS idx_assignment_submissions_queue ON assignment_submissions (user_id, status, submitted_at);

CREATE INDEX ASYNC IF NOT EXISTS idx_assignment_submissions_enrollment ON assignment_submissions (user_id, enrollment_id, lesson_id);

CREATE TABLE IF NOT EXISTS course_certificates (
  id                 TEXT PRIMARY KEY,
  user_id            TEXT NOT NULL,
  enrollment_id      TEXT NOT NULL,
  course_id          TEXT NOT NULL,
  contact_id         TEXT,
  staff_id           TEXT,
  number             TEXT NOT NULL,
  verification_code  TEXT NOT NULL,
  learner_name       TEXT NOT NULL,
  course_title       TEXT NOT NULL,
  issued_at          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  revoked_at         TIMESTAMPTZ
);

CREATE UNIQUE INDEX ASYNC IF NOT EXISTS uq_course_certificates_enrollment ON course_certificates (user_id, enrollment_id);

CREATE UNIQUE INDEX ASYNC IF NOT EXISTS uq_course_certificates_code ON course_certificates (verification_code);

CREATE TABLE IF NOT EXISTS learning_drip_notices (
  user_id        TEXT NOT NULL,
  enrollment_id  TEXT NOT NULL,
  lesson_id      TEXT NOT NULL,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (user_id, enrollment_id, lesson_id)
);

CREATE TABLE IF NOT EXISTS learning_cursors (
  name           TEXT PRIMARY KEY,
  last_event_at  TIMESTAMPTZ,
  last_event_id  TEXT,
  updated_at     TIMESTAMPTZ DEFAULT NOW()
);


-- ==== PHASE 13: b ====
-- ==== PHASE 13 LANE B: recruiting (postings, candidates, pipeline, interviews, scorecards, offers) + people ops ====
-- DSQL rules: no FKs, JSON as TEXT, CREATE INDEX ASYNC, one DDL per statement, no DEFAULT on ADD COLUMN.

CREATE TABLE IF NOT EXISTS job_postings (
  id                     TEXT PRIMARY KEY,
  user_id                TEXT NOT NULL,
  slug                   TEXT NOT NULL,
  title                  TEXT NOT NULL,
  department             TEXT,
  location               TEXT,
  employment_type        TEXT NOT NULL DEFAULT 'full_time',   -- full_time|part_time|contract|temporary|internship
  remote                 BOOLEAN NOT NULL DEFAULT FALSE,
  salary_min_minor       BIGINT,
  salary_max_minor       BIGINT,
  salary_currency        TEXT,
  salary_period          TEXT,                                -- year|month|hour
  description_md         TEXT NOT NULL DEFAULT '',
  status                 TEXT NOT NULL DEFAULT 'draft',       -- draft|open|closed
  is_public              BOOLEAN NOT NULL DEFAULT TRUE,
  form_fields            TEXT NOT NULL DEFAULT '[]',          -- JSON [{key,label,type,required,options?}]
  stages                 TEXT NOT NULL DEFAULT '[]',          -- JSON [{key,label}] (pipeline order)
  hiring_manager_id      TEXT,                                -- auth user id
  interviewer_ids        TEXT NOT NULL DEFAULT '[]',          -- JSON user ids (default panel)
  booking_type_id        TEXT,                                -- self-schedule interviews
  offer_template_id      TEXT,                                -- document template
  onboarding_template_id TEXT,                                -- checklist template applied at hire
  scorecard_criteria     TEXT NOT NULL DEFAULT '[]',          -- JSON [{key,label}]
  created_by             TEXT,
  opened_at              TIMESTAMPTZ,
  closed_at              TIMESTAMPTZ,
  created_at             TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at             TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX ASYNC IF NOT EXISTS uq_job_postings_slug ON job_postings (user_id, slug);

CREATE INDEX ASYNC IF NOT EXISTS idx_job_postings_status ON job_postings (user_id, status, created_at);

CREATE TABLE IF NOT EXISTS candidates (
  id                TEXT PRIMARY KEY,
  user_id           TEXT NOT NULL,
  full_name         TEXT NOT NULL,
  email             TEXT NOT NULL,                             -- lowercased; dedupe key per org
  phone             TEXT,
  location          TEXT,
  links             TEXT NOT NULL DEFAULT '[]',                -- JSON string[]
  source            TEXT NOT NULL DEFAULT 'careers',           -- careers|manual|referral|import|api
  tags              TEXT NOT NULL DEFAULT '[]',
  consent_at        TIMESTAMPTZ,
  hired_at          TIMESTAMPTZ,
  erased_at         TIMESTAMPTZ,
  last_activity_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  created_at        TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at        TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX ASYNC IF NOT EXISTS uq_candidates_email ON candidates (user_id, email);

CREATE INDEX ASYNC IF NOT EXISTS idx_candidates_activity ON candidates (user_id, last_activity_at);

CREATE TABLE IF NOT EXISTS job_applications (
  id                TEXT PRIMARY KEY,
  user_id           TEXT NOT NULL,
  posting_id        TEXT NOT NULL,
  candidate_id      TEXT NOT NULL,
  stage             TEXT NOT NULL DEFAULT 'applied',
  status            TEXT NOT NULL DEFAULT 'active',            -- active|rejected|hired|withdrawn
  rejection_reason  TEXT,
  rejection_note    TEXT,
  answers           TEXT NOT NULL DEFAULT '{}',                -- JSON (form field answers)
  cover_letter      TEXT,
  cv_attachment_id  TEXT,
  cv_text           TEXT,                                      -- extracted CV text (untrusted)
  source            TEXT NOT NULL DEFAULT 'careers',
  ai_summary        TEXT,                                      -- JSON draft (never auto-acts)
  ai_summary_at     TIMESTAMPTZ,
  stage_changed_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  created_at        TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at        TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX ASYNC IF NOT EXISTS uq_job_applications_pair ON job_applications (user_id, posting_id, candidate_id);

CREATE INDEX ASYNC IF NOT EXISTS idx_job_applications_posting ON job_applications (user_id, posting_id, stage);

CREATE INDEX ASYNC IF NOT EXISTS idx_job_applications_candidate ON job_applications (user_id, candidate_id);

CREATE TABLE IF NOT EXISTS application_events (
  id              TEXT PRIMARY KEY,
  user_id         TEXT NOT NULL,
  application_id  TEXT NOT NULL,
  kind            TEXT NOT NULL,                               -- applied|stage|rejected|note|interview|scorecard|offer|hired|email|ai
  actor_id        TEXT,
  data            TEXT NOT NULL DEFAULT '{}',
  created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX ASYNC IF NOT EXISTS idx_application_events_app ON application_events (user_id, application_id, created_at);

CREATE TABLE IF NOT EXISTS interviews (
  id                TEXT PRIMARY KEY,
  user_id           TEXT NOT NULL,
  application_id    TEXT NOT NULL,
  title             TEXT NOT NULL,
  mode              TEXT NOT NULL DEFAULT 'fixed',             -- self_schedule|proposed|fixed
  booking_type_id   TEXT,
  booking_id        TEXT,
  proposed_slots    TEXT NOT NULL DEFAULT '[]',                -- JSON ISO strings
  scheduled_at      TIMESTAMPTZ,
  duration_minutes  INTEGER NOT NULL DEFAULT 45,
  location          TEXT,
  interviewer_ids   TEXT NOT NULL DEFAULT '[]',                -- JSON user ids
  status            TEXT NOT NULL DEFAULT 'invited',           -- invited|scheduled|completed|cancelled
  invited_at        TIMESTAMPTZ,
  created_by        TEXT,
  created_at        TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at        TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX ASYNC IF NOT EXISTS idx_interviews_app ON interviews (user_id, application_id);

CREATE INDEX ASYNC IF NOT EXISTS idx_interviews_status ON interviews (user_id, status, scheduled_at);

CREATE TABLE IF NOT EXISTS scorecards (
  id              TEXT PRIMARY KEY,
  user_id         TEXT NOT NULL,
  application_id  TEXT NOT NULL,
  interview_key   TEXT NOT NULL DEFAULT 'general',             -- interview id or 'general'
  interviewer_id  TEXT NOT NULL,                               -- auth user id
  ratings         TEXT NOT NULL DEFAULT '[]',                  -- JSON [{key,label,rating,note}]
  recommendation  TEXT,                                        -- strong_no|no|yes|strong_yes
  notes           TEXT,
  status          TEXT NOT NULL DEFAULT 'draft',               -- draft|submitted
  submitted_at    TIMESTAMPTZ,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX ASYNC IF NOT EXISTS uq_scorecards_author ON scorecards (user_id, application_id, interview_key, interviewer_id);

CREATE TABLE IF NOT EXISTS job_offers (
  id              TEXT PRIMARY KEY,
  user_id         TEXT NOT NULL,
  application_id  TEXT NOT NULL,
  document_id     TEXT,
  status          TEXT NOT NULL DEFAULT 'draft',               -- draft|sent|accepted|declined|void
  title           TEXT NOT NULL,
  start_date      DATE,
  salary_minor    BIGINT,
  currency        TEXT,
  salary_period   TEXT,
  sent_at         TIMESTAMPTZ,
  accepted_at     TIMESTAMPTZ,
  declined_at     TIMESTAMPTZ,
  hired_staff_id  TEXT,
  invite_role     TEXT,                                        -- member|manager|viewer → team invite at hire (NULL = none)
  created_by      TEXT,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX ASYNC IF NOT EXISTS idx_job_offers_app ON job_offers (user_id, application_id);

CREATE INDEX ASYNC IF NOT EXISTS idx_job_offers_status ON job_offers (user_id, status);

CREATE TABLE IF NOT EXISTS checklist_templates (
  id          TEXT PRIMARY KEY,
  user_id     TEXT NOT NULL,
  kind        TEXT NOT NULL DEFAULT 'onboarding',              -- onboarding|offboarding
  name        TEXT NOT NULL,
  tasks       TEXT NOT NULL DEFAULT '[]',                      -- JSON [{title,assignee,due_offset_days}]
  is_default  BOOLEAN NOT NULL DEFAULT FALSE,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX ASYNC IF NOT EXISTS idx_checklist_templates_user ON checklist_templates (user_id, kind);

CREATE TABLE IF NOT EXISTS people_checklists (
  id            TEXT PRIMARY KEY,
  user_id       TEXT NOT NULL,
  kind          TEXT NOT NULL,                                 -- onboarding|offboarding
  template_id   TEXT,
  staff_id      TEXT NOT NULL,
  title         TEXT NOT NULL,
  anchor_date   DATE NOT NULL,                                 -- start date (onboarding) / last day (offboarding)
  status        TEXT NOT NULL DEFAULT 'open',                  -- open|completed|cancelled
  source_offer_id TEXT,
  created_by    TEXT,
  completed_at  TIMESTAMPTZ,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX ASYNC IF NOT EXISTS idx_people_checklists_staff ON people_checklists (user_id, staff_id);

CREATE INDEX ASYNC IF NOT EXISTS idx_people_checklists_status ON people_checklists (user_id, status, kind);

CREATE TABLE IF NOT EXISTS checklist_tasks (
  id                TEXT PRIMARY KEY,
  user_id           TEXT NOT NULL,
  checklist_id      TEXT NOT NULL,
  position          INTEGER NOT NULL DEFAULT 0,
  title             TEXT NOT NULL,
  assignee          TEXT NOT NULL DEFAULT 'manager',           -- staff|manager|it|hr
  assignee_user_id  TEXT,
  due_on            DATE,
  done_at           TIMESTAMPTZ,
  done_by           TEXT,
  created_at        TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX ASYNC IF NOT EXISTS idx_checklist_tasks_list ON checklist_tasks (user_id, checklist_id, position);

CREATE INDEX ASYNC IF NOT EXISTS idx_checklist_tasks_assignee ON checklist_tasks (user_id, assignee_user_id, done_at);

CREATE TABLE IF NOT EXISTS review_cycles (
  id            TEXT PRIMARY KEY,
  user_id       TEXT NOT NULL,
  name          TEXT NOT NULL,
  period_start  DATE,
  period_end    DATE,
  status        TEXT NOT NULL DEFAULT 'draft',                 -- draft|active|closed
  rating_scale  INTEGER NOT NULL DEFAULT 5,                    -- 3|4|5|10
  questions     TEXT NOT NULL DEFAULT '[]',                    -- JSON [{key,label}]
  include_self  BOOLEAN NOT NULL DEFAULT TRUE,
  include_peer  BOOLEAN NOT NULL DEFAULT FALSE,
  due_on        DATE,
  created_by    TEXT,
  launched_at   TIMESTAMPTZ,
  closed_at     TIMESTAMPTZ,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at    TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX ASYNC IF NOT EXISTS idx_review_cycles_user ON review_cycles (user_id, status);

CREATE TABLE IF NOT EXISTS performance_reviews (
  id                TEXT PRIMARY KEY,
  user_id           TEXT NOT NULL,
  cycle_id          TEXT NOT NULL,
  subject_staff_id  TEXT NOT NULL,
  subject_user_id   TEXT,                                      -- auth user behind the staff profile (if any)
  reviewer_user_id  TEXT NOT NULL,
  kind              TEXT NOT NULL,                             -- self|manager|peer
  status            TEXT NOT NULL DEFAULT 'pending',           -- pending|submitted
  answers           TEXT NOT NULL DEFAULT '{}',
  rating            INTEGER,
  submitted_at      TIMESTAMPTZ,
  created_at        TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at        TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX ASYNC IF NOT EXISTS uq_performance_reviews_slot ON performance_reviews (user_id, cycle_id, subject_staff_id, reviewer_user_id, kind);

CREATE INDEX ASYNC IF NOT EXISTS idx_performance_reviews_reviewer ON performance_reviews (user_id, reviewer_user_id, status);

CREATE TABLE IF NOT EXISTS people_goals (
  id              TEXT PRIMARY KEY,
  user_id         TEXT NOT NULL,
  staff_id        TEXT,                                        -- null = team/company objective
  owner_user_id   TEXT,
  parent_id       TEXT,                                        -- key result → objective
  cycle_id        TEXT,
  kind            TEXT NOT NULL DEFAULT 'goal',                -- goal|objective|key_result
  title           TEXT NOT NULL,
  description     TEXT,
  start_value     DOUBLE PRECISION,
  target_value    DOUBLE PRECISION,
  current_value   DOUBLE PRECISION,
  unit            TEXT,
  progress        INTEGER NOT NULL DEFAULT 0,                  -- 0..100
  status          TEXT NOT NULL DEFAULT 'on_track',            -- on_track|at_risk|off_track|done
  due_on          DATE,
  created_by      TEXT,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX ASYNC IF NOT EXISTS idx_people_goals_staff ON people_goals (user_id, staff_id);

CREATE INDEX ASYNC IF NOT EXISTS idx_people_goals_parent ON people_goals (user_id, parent_id);

CREATE TABLE IF NOT EXISTS one_on_ones (
  id               TEXT PRIMARY KEY,
  user_id          TEXT NOT NULL,
  manager_user_id  TEXT NOT NULL,
  report_user_id   TEXT NOT NULL,
  staff_id         TEXT,
  held_on          DATE NOT NULL,
  title            TEXT,
  agenda           TEXT,
  notes            TEXT,                                       -- private to the two participants (+ owners/admins)
  action_items     TEXT NOT NULL DEFAULT '[]',                 -- JSON [{text,done}]
  created_by       TEXT,
  created_at       TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at       TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX ASYNC IF NOT EXISTS idx_one_on_ones_manager ON one_on_ones (user_id, manager_user_id, held_on);

CREATE INDEX ASYNC IF NOT EXISTS idx_one_on_ones_report ON one_on_ones (user_id, report_user_id, held_on);

CREATE TABLE IF NOT EXISTS employee_documents (
  id                TEXT PRIMARY KEY,
  user_id           TEXT NOT NULL,
  staff_id          TEXT NOT NULL,
  kind              TEXT NOT NULL DEFAULT 'other',             -- contract|id|tax|certificate|policy|other
  title             TEXT NOT NULL,
  attachment_id     TEXT NOT NULL,
  employee_visible  BOOLEAN NOT NULL DEFAULT FALSE,
  expires_on        DATE,
  uploaded_by       TEXT,
  created_at        TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX ASYNC IF NOT EXISTS idx_employee_documents_staff ON employee_documents (user_id, staff_id);

ALTER TABLE staff_profiles ADD COLUMN IF NOT EXISTS manager_id TEXT;

ALTER TABLE staff_profiles ADD COLUMN IF NOT EXISTS department TEXT;

CREATE INDEX ASYNC IF NOT EXISTS idx_staff_profiles_manager ON staff_profiles (user_id, manager_id);


-- ==== PHASE 13: c ====
-- Phase 13 lane C: contract lifecycle management (contracts, versions, clause library,
-- contract templates, approval rules + chains, obligations/key dates, saved views)

CREATE TABLE IF NOT EXISTS contracts (
  id                   TEXT PRIMARY KEY,
  user_id              TEXT NOT NULL,
  number               TEXT NOT NULL,                        -- CTR-000001 (doc_counters kind 'contract')
  title                TEXT NOT NULL,
  counterparty_kind    TEXT NOT NULL,                        -- customer|supplier|partner|employee
  counterparty_id      TEXT,                                 -- crm_contacts / suppliers / staff_profiles id
  counterparty_name    TEXT,
  counterparty_email   TEXT,
  owner_user_id        TEXT,                                 -- workspace member responsible
  contract_type        TEXT NOT NULL DEFAULT 'other',        -- msa|nda|sow|lease|service_agreement|vendor|other
  status               TEXT NOT NULL DEFAULT 'draft',        -- draft|in_review|approved|sent|signed|active|expired|terminated|renewed
  approval_status      TEXT NOT NULL DEFAULT 'none',         -- none|pending|approved|rejected|not_required
  approval_round       INTEGER NOT NULL DEFAULT 0,
  value_minor          BIGINT NOT NULL DEFAULT 0,
  currency             TEXT NOT NULL DEFAULT 'USD',
  billing_kind         TEXT,                                 -- schedule|membership
  billing_ref_id       TEXT,                                 -- invoice_schedules.id / customer_subscriptions.id
  start_date           DATE,
  end_date             DATE,
  auto_renew           BOOLEAN NOT NULL DEFAULT FALSE,
  renewal_term_months  INTEGER,
  notice_period_days   INTEGER,
  governing_law        TEXT,
  document_id          TEXT,                                 -- documents.id (current version)
  parent_id            TEXT,                                 -- MSA for SOWs / amendments
  quote_id             TEXT,                                 -- originating accepted quote
  template_id          TEXT,                                 -- contract_templates.id
  tags                 TEXT NOT NULL DEFAULT '[]',           -- JSON array of strings
  notes                TEXT,
  current_version      INTEGER NOT NULL DEFAULT 0,
  renewal_count        INTEGER NOT NULL DEFAULT 0,
  signed_at            TIMESTAMPTZ,
  activated_at         TIMESTAMPTZ,
  expired_at           TIMESTAMPTZ,
  terminated_at        TIMESTAMPTZ,
  termination_reason   TEXT,
  created_by           TEXT,
  created_at           TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at           TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX ASYNC IF NOT EXISTS idx_contracts_user_created ON contracts (user_id, created_at, id);

CREATE INDEX ASYNC IF NOT EXISTS idx_contracts_user_status ON contracts (user_id, status);

CREATE INDEX ASYNC IF NOT EXISTS idx_contracts_user_end ON contracts (user_id, end_date);

CREATE INDEX ASYNC IF NOT EXISTS idx_contracts_counterparty ON contracts (user_id, counterparty_kind, counterparty_id);

CREATE INDEX ASYNC IF NOT EXISTS idx_contracts_status_end ON contracts (status, end_date);

CREATE INDEX ASYNC IF NOT EXISTS idx_contracts_document ON contracts (user_id, document_id);

CREATE TABLE IF NOT EXISTS contract_versions (
  id               TEXT PRIMARY KEY,
  user_id          TEXT NOT NULL,
  contract_id      TEXT NOT NULL,
  version          INTEGER NOT NULL,
  change_kind      TEXT NOT NULL,                            -- draft|sent|amendment|renewal
  document_id      TEXT,
  body_md          TEXT,                                     -- snapshot of the document body
  body_hash        TEXT,                                     -- sha256 of body_md
  redline_summary  TEXT,                                     -- human-readable diff vs the previous version
  start_date       DATE,
  end_date         DATE,
  value_minor      BIGINT,
  created_by       TEXT,
  created_at       TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX ASYNC IF NOT EXISTS uq_contract_versions_contract ON contract_versions (contract_id, version);

CREATE INDEX ASYNC IF NOT EXISTS idx_contract_versions_user ON contract_versions (user_id, contract_id);

CREATE TABLE IF NOT EXISTS contract_clauses (
  id                  TEXT PRIMARY KEY,
  user_id             TEXT NOT NULL,
  title               TEXT NOT NULL,
  category            TEXT NOT NULL DEFAULT 'general',
  body_md             TEXT NOT NULL,
  fallback_positions  TEXT NOT NULL DEFAULT '[]',            -- JSON array of acceptable alternative wordings
  approved            BOOLEAN NOT NULL DEFAULT FALSE,
  archived_at         TIMESTAMPTZ,
  created_by          TEXT,
  created_at          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at          TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX ASYNC IF NOT EXISTS idx_contract_clauses_user ON contract_clauses (user_id, category, title);

CREATE TABLE IF NOT EXISTS contract_templates (
  id                    TEXT PRIMARY KEY,
  user_id               TEXT NOT NULL,
  name                  TEXT NOT NULL,
  contract_type         TEXT NOT NULL DEFAULT 'other',
  intro_md              TEXT NOT NULL DEFAULT '',
  clause_ids            TEXT NOT NULL DEFAULT '[]',          -- JSON ordered array of contract_clauses.id
  document_template_id  TEXT,                                -- optional document_templates.id used as the preamble
  fields                TEXT NOT NULL DEFAULT '[]',          -- JSON MergeField[] (custom merge fields)
  created_by            TEXT,
  created_at            TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at            TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX ASYNC IF NOT EXISTS idx_contract_templates_user ON contract_templates (user_id, name);

CREATE TABLE IF NOT EXISTS contract_approval_rules (
  id                 TEXT PRIMARY KEY,
  user_id            TEXT NOT NULL,
  name               TEXT NOT NULL,
  priority           INTEGER NOT NULL DEFAULT 100,           -- lower wins
  contract_types     TEXT NOT NULL DEFAULT '[]',             -- JSON array; empty = any type
  min_value_minor    BIGINT,
  max_value_minor    BIGINT,
  currency           TEXT,                                   -- NULL = any currency
  approver_user_ids  TEXT NOT NULL DEFAULT '[]',             -- JSON ordered array of member user ids (sequential)
  active             BOOLEAN NOT NULL DEFAULT TRUE,
  created_at         TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at         TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX ASYNC IF NOT EXISTS idx_contract_approval_rules_user ON contract_approval_rules (user_id, active, priority);

CREATE TABLE IF NOT EXISTS contract_approvals (
  id                TEXT PRIMARY KEY,
  user_id           TEXT NOT NULL,
  contract_id       TEXT NOT NULL,
  rule_id           TEXT,
  round             INTEGER NOT NULL,
  step_index        INTEGER NOT NULL,
  approver_user_id  TEXT NOT NULL,
  status            TEXT NOT NULL,                           -- waiting|pending|approved|rejected|skipped
  comment           TEXT,
  decided_by        TEXT,
  decided_at        TIMESTAMPTZ,
  created_at        TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX ASYNC IF NOT EXISTS uq_contract_approvals_step ON contract_approvals (contract_id, round, step_index);

CREATE INDEX ASYNC IF NOT EXISTS idx_contract_approvals_queue ON contract_approvals (user_id, approver_user_id, status);

CREATE TABLE IF NOT EXISTS contract_obligations (
  id                  TEXT PRIMARY KEY,
  user_id             TEXT NOT NULL,
  contract_id         TEXT NOT NULL,
  kind                TEXT NOT NULL,                         -- payment_terms|sla|deliverable|renewal|notice|expiry|other
  title               TEXT NOT NULL,
  detail              TEXT,
  due_date            DATE,
  remind_days_before  INTEGER NOT NULL DEFAULT 14,
  status              TEXT NOT NULL DEFAULT 'open',          -- open|done|waived
  source              TEXT NOT NULL DEFAULT 'manual',        -- manual|extracted|system
  owner_user_id       TEXT,
  reminded_at         TIMESTAMPTZ,
  task_id             TEXT,
  created_at          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at          TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX ASYNC IF NOT EXISTS idx_contract_obligations_contract ON contract_obligations (user_id, contract_id);

CREATE INDEX ASYNC IF NOT EXISTS idx_contract_obligations_due ON contract_obligations (status, due_date);

CREATE TABLE IF NOT EXISTS contract_saved_views (
  id              TEXT PRIMARY KEY,
  user_id         TEXT NOT NULL,
  member_user_id  TEXT NOT NULL,
  name            TEXT NOT NULL,
  filters         TEXT NOT NULL DEFAULT '{}',                -- JSON ContractFilters
  created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX ASYNC IF NOT EXISTS idx_contract_saved_views_member ON contract_saved_views (user_id, member_user_id);


-- ==== PHASE 13: d ====
-- Phase 13 lane D: fundraising (campaigns, designations, donations, recurring gifts, pledges, peer pages, matching, receipts, Gift Aid)
CREATE TABLE IF NOT EXISTS fund_settings (
  user_id                  TEXT PRIMARY KEY,
  receipt_country          TEXT NOT NULL DEFAULT 'OTHER',
  legal_name               TEXT,
  registration_number      TEXT,
  tax_id                   TEXT,
  registration_valid_until TEXT,
  address                  TEXT,
  signatory_name           TEXT,
  receipt_prefix           TEXT NOT NULL DEFAULT 'RCPT',
  legal_text               TEXT,
  fee_pct_bp               INTEGER NOT NULL DEFAULT 290,
  fee_fixed_minor          INTEGER NOT NULL DEFAULT 30,
  gift_aid_enabled         BOOLEAN NOT NULL DEFAULT FALSE,
  hmrc_charity_ref         TEXT,
  annual_receipts          BOOLEAN NOT NULL DEFAULT TRUE,
  per_gift_receipts        BOOLEAN NOT NULL DEFAULT TRUE,
  thank_you_json           TEXT,
  created_at               TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at               TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS fund_designations (
  id           TEXT PRIMARY KEY,
  user_id      TEXT NOT NULL,
  name         TEXT NOT NULL,
  code         TEXT,
  description  TEXT,
  restricted   BOOLEAN NOT NULL DEFAULT FALSE,
  active       BOOLEAN NOT NULL DEFAULT TRUE,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at   TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX ASYNC IF NOT EXISTS idx_fund_designations_user ON fund_designations (user_id, active);

CREATE TABLE IF NOT EXISTS fund_campaigns (
  id                 TEXT PRIMARY KEY,
  user_id            TEXT NOT NULL,
  slug               TEXT NOT NULL,
  title              TEXT NOT NULL,
  summary            TEXT,
  story_md           TEXT,
  cover_url          TEXT,
  goal_minor         BIGINT NOT NULL DEFAULT 0,
  currency           TEXT NOT NULL DEFAULT 'USD',
  starts_at          TIMESTAMPTZ,
  ends_at            TIMESTAMPTZ,
  status             TEXT NOT NULL DEFAULT 'draft',
  suggested_amounts  TEXT NOT NULL DEFAULT '[]',
  allow_custom       BOOLEAN NOT NULL DEFAULT TRUE,
  min_amount_minor   INTEGER NOT NULL DEFAULT 100,
  recurring_options  TEXT NOT NULL DEFAULT '[]',
  allow_cover_fees   BOOLEAN NOT NULL DEFAULT TRUE,
  default_cover_fees BOOLEAN NOT NULL DEFAULT TRUE,
  allow_tribute      BOOLEAN NOT NULL DEFAULT TRUE,
  allow_peer_pages   BOOLEAN NOT NULL DEFAULT FALSE,
  fund_ids           TEXT NOT NULL DEFAULT '[]',
  default_fund_id    TEXT,
  thank_you_subject  TEXT,
  thank_you_body     TEXT,
  goal_reached_at    TIMESTAMPTZ,
  created_by         TEXT,
  created_at         TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at         TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX ASYNC IF NOT EXISTS uq_fund_campaigns_slug ON fund_campaigns (user_id, slug);

CREATE INDEX ASYNC IF NOT EXISTS idx_fund_campaigns_user_status ON fund_campaigns (user_id, status, created_at);

CREATE TABLE IF NOT EXISTS fund_pages (
  id                 TEXT PRIMARY KEY,
  user_id            TEXT NOT NULL,
  campaign_id        TEXT NOT NULL,
  slug               TEXT NOT NULL,
  title              TEXT NOT NULL,
  story_md           TEXT,
  goal_minor         BIGINT NOT NULL DEFAULT 0,
  owner_name         TEXT NOT NULL,
  owner_email        TEXT NOT NULL,
  contact_id         TEXT,
  status             TEXT NOT NULL DEFAULT 'pending',
  verify_token_hash  TEXT,
  verify_expires_at  TIMESTAMPTZ,
  verified_at        TIMESTAMPTZ,
  created_at         TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at         TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX ASYNC IF NOT EXISTS uq_fund_pages_slug ON fund_pages (campaign_id, slug);

CREATE INDEX ASYNC IF NOT EXISTS idx_fund_pages_user_campaign ON fund_pages (user_id, campaign_id, status);

CREATE INDEX ASYNC IF NOT EXISTS idx_fund_pages_token ON fund_pages (verify_token_hash);

CREATE TABLE IF NOT EXISTS fund_donations (
  id                    TEXT PRIMARY KEY,
  user_id               TEXT NOT NULL,
  campaign_id           TEXT,
  fund_id               TEXT,
  page_id               TEXT,
  pledge_id             TEXT,
  recurring_gift_id     TEXT,
  contact_id            TEXT,
  donor_name            TEXT,
  donor_email           TEXT,
  amount_minor          BIGINT NOT NULL,
  fee_minor             BIGINT NOT NULL DEFAULT 0,
  fee_covered           BOOLEAN NOT NULL DEFAULT FALSE,
  total_minor           BIGINT NOT NULL,
  net_minor             BIGINT NOT NULL,
  currency              TEXT NOT NULL,
  method                TEXT NOT NULL DEFAULT 'card',
  provider              TEXT,
  provider_ref          TEXT,
  status                TEXT NOT NULL DEFAULT 'pending',
  source                TEXT NOT NULL DEFAULT 'web',
  anonymous             BOOLEAN NOT NULL DEFAULT FALSE,
  message               TEXT,
  tribute_kind          TEXT,
  tribute_name          TEXT,
  tribute_notify_email  TEXT,
  tribute_message       TEXT,
  tribute_notified_at   TIMESTAMPTZ,
  gift_aid              BOOLEAN NOT NULL DEFAULT FALSE,
  gift_aid_title        TEXT,
  gift_aid_first_name   TEXT,
  gift_aid_last_name    TEXT,
  gift_aid_house        TEXT,
  gift_aid_address      TEXT,
  gift_aid_postcode     TEXT,
  gift_aid_declared_at  TIMESTAMPTZ,
  gift_aid_claim_id     TEXT,
  donor_tax_id          TEXT,
  idempotency_key       TEXT NOT NULL,
  attempt               INTEGER NOT NULL DEFAULT 0,
  error                 TEXT,
  received_at           TIMESTAMPTZ,
  refunded_at           TIMESTAMPTZ,
  refund_ref            TEXT,
  finalized_at          TIMESTAMPTZ,
  created_at            TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at            TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX ASYNC IF NOT EXISTS uq_fund_donations_idem ON fund_donations (user_id, idempotency_key);

CREATE INDEX ASYNC IF NOT EXISTS idx_fund_donations_user_created ON fund_donations (user_id, created_at, id);

CREATE INDEX ASYNC IF NOT EXISTS idx_fund_donations_campaign ON fund_donations (user_id, campaign_id, status);

CREATE INDEX ASYNC IF NOT EXISTS idx_fund_donations_contact ON fund_donations (user_id, contact_id, status);

CREATE INDEX ASYNC IF NOT EXISTS idx_fund_donations_page ON fund_donations (user_id, page_id, status);

CREATE INDEX ASYNC IF NOT EXISTS idx_fund_donations_recurring ON fund_donations (user_id, recurring_gift_id);

CREATE INDEX ASYNC IF NOT EXISTS idx_fund_donations_pledge ON fund_donations (user_id, pledge_id);

CREATE INDEX ASYNC IF NOT EXISTS idx_fund_donations_gift_aid ON fund_donations (user_id, gift_aid, gift_aid_claim_id);

CREATE TABLE IF NOT EXISTS fund_recurring_gifts (
  id                 TEXT PRIMARY KEY,
  user_id            TEXT NOT NULL,
  contact_id         TEXT NOT NULL,
  campaign_id        TEXT,
  fund_id            TEXT,
  page_id            TEXT,
  amount_minor       BIGINT NOT NULL,
  cover_fees         BOOLEAN NOT NULL DEFAULT FALSE,
  currency           TEXT NOT NULL,
  interval           TEXT NOT NULL DEFAULT 'month',
  anchor_day         INTEGER,
  status             TEXT NOT NULL DEFAULT 'active',
  provider           TEXT,
  customer_ref       TEXT,
  payment_ref        TEXT,
  next_charge_at     TIMESTAMPTZ,
  period_start       TIMESTAMPTZ,
  failed_attempts    INTEGER NOT NULL DEFAULT 0,
  last_failure_at    TIMESTAMPTZ,
  last_error         TEXT,
  lease_until        TIMESTAMPTZ,
  gift_aid           BOOLEAN NOT NULL DEFAULT FALSE,
  donation_template  TEXT,
  manage_token_hash  TEXT,
  started_at         TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  cancelled_at       TIMESTAMPTZ,
  created_at         TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at         TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX ASYNC IF NOT EXISTS idx_fund_recurring_user_status ON fund_recurring_gifts (user_id, status, created_at);

CREATE INDEX ASYNC IF NOT EXISTS idx_fund_recurring_due ON fund_recurring_gifts (status, next_charge_at);

CREATE INDEX ASYNC IF NOT EXISTS idx_fund_recurring_token ON fund_recurring_gifts (manage_token_hash);

CREATE TABLE IF NOT EXISTS fund_pledges (
  id                 TEXT PRIMARY KEY,
  user_id            TEXT NOT NULL,
  contact_id         TEXT NOT NULL,
  campaign_id        TEXT,
  fund_id            TEXT,
  total_minor        BIGINT NOT NULL,
  currency           TEXT NOT NULL,
  schedule           TEXT NOT NULL DEFAULT 'one_time',
  installments       INTEGER NOT NULL DEFAULT 1,
  start_date         TIMESTAMPTZ NOT NULL,
  next_due_at        TIMESTAMPTZ,
  fulfilled_minor    BIGINT NOT NULL DEFAULT 0,
  status             TEXT NOT NULL DEFAULT 'open',
  notes              TEXT,
  last_reminded_at   TIMESTAMPTZ,
  created_by         TEXT,
  created_at         TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at         TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX ASYNC IF NOT EXISTS idx_fund_pledges_user_status ON fund_pledges (user_id, status, created_at);

CREATE INDEX ASYNC IF NOT EXISTS idx_fund_pledges_due ON fund_pledges (status, next_due_at);

CREATE TABLE IF NOT EXISTS fund_matches (
  id             TEXT PRIMARY KEY,
  user_id        TEXT NOT NULL,
  campaign_id    TEXT NOT NULL,
  sponsor_name   TEXT NOT NULL,
  ratio_bp       INTEGER NOT NULL DEFAULT 10000,
  cap_minor      BIGINT NOT NULL,
  matched_minor  BIGINT NOT NULL DEFAULT 0,
  currency       TEXT NOT NULL,
  starts_at      TIMESTAMPTZ,
  ends_at        TIMESTAMPTZ,
  status         TEXT NOT NULL DEFAULT 'active',
  sort           INTEGER NOT NULL DEFAULT 0,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at     TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX ASYNC IF NOT EXISTS idx_fund_matches_campaign ON fund_matches (user_id, campaign_id, status);

CREATE TABLE IF NOT EXISTS fund_match_allocations (
  id            TEXT PRIMARY KEY,
  user_id       TEXT NOT NULL,
  match_id      TEXT NOT NULL,
  donation_id   TEXT NOT NULL,
  campaign_id   TEXT NOT NULL,
  amount_minor  BIGINT NOT NULL,
  reversed      BOOLEAN NOT NULL DEFAULT FALSE,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX ASYNC IF NOT EXISTS uq_fund_match_alloc ON fund_match_allocations (match_id, donation_id);

CREATE INDEX ASYNC IF NOT EXISTS idx_fund_match_alloc_campaign ON fund_match_allocations (user_id, campaign_id);

CREATE TABLE IF NOT EXISTS fund_receipts (
  id               TEXT PRIMARY KEY,
  user_id          TEXT NOT NULL,
  number           TEXT NOT NULL,
  kind             TEXT NOT NULL DEFAULT 'single',
  issue_key        TEXT NOT NULL,
  donation_id      TEXT,
  contact_id       TEXT,
  tax_year         INTEGER NOT NULL,
  amount_minor     BIGINT NOT NULL,
  currency         TEXT NOT NULL,
  country          TEXT NOT NULL,
  donor_snapshot   TEXT NOT NULL,
  legal_text       TEXT NOT NULL,
  gift_count       INTEGER NOT NULL DEFAULT 1,
  status           TEXT NOT NULL DEFAULT 'issued',
  replaces_id      TEXT,
  replaced_by_id   TEXT,
  void_reason      TEXT,
  token_hash       TEXT,
  pdf_hash         TEXT,
  emailed_at       TIMESTAMPTZ,
  issued_at        TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  voided_at        TIMESTAMPTZ,
  created_at       TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX ASYNC IF NOT EXISTS uq_fund_receipts_number ON fund_receipts (user_id, number);

CREATE UNIQUE INDEX ASYNC IF NOT EXISTS uq_fund_receipts_issue_key ON fund_receipts (user_id, issue_key);

CREATE INDEX ASYNC IF NOT EXISTS idx_fund_receipts_user_created ON fund_receipts (user_id, created_at, id);

CREATE INDEX ASYNC IF NOT EXISTS idx_fund_receipts_donation ON fund_receipts (user_id, donation_id);

CREATE INDEX ASYNC IF NOT EXISTS idx_fund_receipts_token ON fund_receipts (token_hash);

CREATE TABLE IF NOT EXISTS fund_gift_aid_claims (
  id                 TEXT PRIMARY KEY,
  user_id            TEXT NOT NULL,
  period_start       TIMESTAMPTZ,
  period_end         TIMESTAMPTZ,
  donation_count     INTEGER NOT NULL DEFAULT 0,
  total_minor        BIGINT NOT NULL DEFAULT 0,
  claim_value_minor  BIGINT NOT NULL DEFAULT 0,
  status             TEXT NOT NULL DEFAULT 'draft',
  csv_hash           TEXT,
  submitted_at       TIMESTAMPTZ,
  created_by         TEXT,
  created_at         TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX ASYNC IF NOT EXISTS idx_fund_gift_aid_claims_user ON fund_gift_aid_claims (user_id, created_at);

CREATE TABLE IF NOT EXISTS fund_donors (
  user_id            TEXT NOT NULL,
  contact_id         TEXT NOT NULL,
  currency           TEXT NOT NULL,
  lifetime_minor     BIGINT NOT NULL DEFAULT 0,
  legacy_minor       BIGINT NOT NULL DEFAULT 0,
  legacy_last_at     TIMESTAMPTZ,
  gift_count         INTEGER NOT NULL DEFAULT 0,
  gifts_12m          INTEGER NOT NULL DEFAULT 0,
  largest_minor      BIGINT NOT NULL DEFAULT 0,
  first_gift_at      TIMESTAMPTZ,
  last_gift_at       TIMESTAMPTZ,
  recurring_active   BOOLEAN NOT NULL DEFAULT FALSE,
  segment            TEXT NOT NULL DEFAULT 'new',
  rfm                TEXT,
  updated_at         TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (user_id, contact_id)
);

CREATE INDEX ASYNC IF NOT EXISTS idx_fund_donors_segment ON fund_donors (user_id, segment, lifetime_minor);


-- ==== PHASE 13: e ====
-- Phase 13 · Lane E — employee spend: expense claims, mileage, per diem, approvals, reimbursements, card matching.
-- Aurora DSQL rules: no FKs, TEXT ids, JSON as TEXT, money as minor units + ISO currency, one statement per block.

-- Per-org spend policy. `config` is the full policy document (validated in src/lib/spend/policy.ts).
CREATE TABLE IF NOT EXISTS expense_policies (
  id          TEXT PRIMARY KEY,
  user_id     TEXT NOT NULL,
  name        TEXT NOT NULL,
  currency    TEXT NOT NULL,
  config      TEXT NOT NULL,
  updated_by  TEXT,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX ASYNC IF NOT EXISTS uq_expense_policies_user ON expense_policies (user_id);

-- A claim (expense report): container for items, one claimant (staff profile and/or app user).
CREATE TABLE IF NOT EXISTS expense_claims (
  id                 TEXT PRIMARY KEY,
  user_id            TEXT NOT NULL,
  staff_id           TEXT,
  claimant_user_id   TEXT,
  title              TEXT NOT NULL,
  period_start       DATE,
  period_end         DATE,
  status             TEXT NOT NULL,          -- draft|submitted|approved|rejected|paid
  currency           TEXT NOT NULL,
  total_minor        BIGINT NOT NULL DEFAULT 0,
  approved_minor     BIGINT NOT NULL DEFAULT 0,
  reimbursable_minor BIGINT NOT NULL DEFAULT 0,
  tax_minor          BIGINT NOT NULL DEFAULT 0,
  item_count         INTEGER NOT NULL DEFAULT 0,
  flag_count         INTEGER NOT NULL DEFAULT 0,
  approval_stage     TEXT,                   -- manager|escalation|finance (while submitted)
  approval_level     INTEGER NOT NULL DEFAULT 0,
  approver_user_ids  TEXT,                   -- JSON array; empty = anyone who may edit billing
  stage_entered_at   TIMESTAMPTZ,
  escalated_at       TIMESTAMPTZ,
  reimbursement_id   TEXT,
  source             TEXT NOT NULL DEFAULT 'app',   -- app|crew|agent
  notes              TEXT,
  submitted_at       TIMESTAMPTZ,
  approved_at        TIMESTAMPTZ,
  rejected_at        TIMESTAMPTZ,
  paid_at            TIMESTAMPTZ,
  posted_at          TIMESTAMPTZ,
  last_reminded_at   TIMESTAMPTZ,
  created_by         TEXT,
  created_at         TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at         TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX ASYNC IF NOT EXISTS idx_expense_claims_user_status ON expense_claims (user_id, status, updated_at);

CREATE INDEX ASYNC IF NOT EXISTS idx_expense_claims_staff ON expense_claims (user_id, staff_id, created_at);

CREATE INDEX ASYNC IF NOT EXISTS idx_expense_claims_claimant ON expense_claims (user_id, claimant_user_id, created_at);

CREATE INDEX ASYNC IF NOT EXISTS idx_expense_claims_reimbursement ON expense_claims (user_id, reimbursement_id);

-- Lines of a claim: receipts, mileage and per diem. Amounts are in the claim currency; the original is kept.
CREATE TABLE IF NOT EXISTS expense_claim_items (
  id                     TEXT PRIMARY KEY,
  user_id                TEXT NOT NULL,
  claim_id               TEXT NOT NULL,
  kind                   TEXT NOT NULL,      -- expense|mileage|per_diem
  spent_on               DATE NOT NULL,
  merchant               TEXT,
  category               TEXT NOT NULL,
  amount_minor           BIGINT NOT NULL,
  tax_minor              BIGINT NOT NULL DEFAULT 0,
  original_amount_minor  BIGINT NOT NULL,
  original_currency      TEXT NOT NULL,
  fx_rate                TEXT,
  receipt_attachment_id  TEXT,
  notes                  TEXT,
  billable               BOOLEAN NOT NULL DEFAULT FALSE,
  contact_id             TEXT,
  project_id             TEXT,
  paid_by                TEXT NOT NULL DEFAULT 'personal',  -- personal|company_card
  mileage_from           TEXT,
  mileage_to             TEXT,
  distance               NUMERIC(12,2),
  distance_unit          TEXT,
  vehicle                TEXT,
  destination            TEXT,
  days                   NUMERIC(6,2),
  violations             TEXT,               -- JSON array of {code, severity, message}
  dup_key                TEXT,
  status                 TEXT NOT NULL DEFAULT 'pending',   -- pending|approved|rejected
  rejection_reason       TEXT,
  card_txn_id            TEXT,
  expense_id             TEXT,
  ocr                    TEXT,               -- JSON: extracted suggestions + source (never trusted)
  created_at             TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at             TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX ASYNC IF NOT EXISTS idx_expense_claim_items_claim ON expense_claim_items (user_id, claim_id, spent_on);

CREATE INDEX ASYNC IF NOT EXISTS idx_expense_claim_items_dup ON expense_claim_items (user_id, dup_key);

CREATE INDEX ASYNC IF NOT EXISTS idx_expense_claim_items_day ON expense_claim_items (user_id, spent_on, category);

-- Approval trail: one row per decision (approve / reject / partial / escalate / return).
CREATE TABLE IF NOT EXISTS expense_claim_approvals (
  id                 TEXT PRIMARY KEY,
  user_id            TEXT NOT NULL,
  claim_id           TEXT NOT NULL,
  stage              TEXT NOT NULL,
  level              INTEGER NOT NULL DEFAULT 0,
  approver_user_id   TEXT,
  decision           TEXT NOT NULL,
  comment            TEXT,
  rejected_item_ids  TEXT,
  amount_minor       BIGINT NOT NULL DEFAULT 0,
  created_at         TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX ASYNC IF NOT EXISTS idx_expense_claim_approvals_claim ON expense_claim_approvals (user_id, claim_id, created_at);

-- Reimbursement batches (payouts) — bank transfer, payroll or cash.
CREATE TABLE IF NOT EXISTS expense_reimbursements (
  id           TEXT PRIMARY KEY,
  user_id      TEXT NOT NULL,
  method       TEXT NOT NULL,          -- bank_transfer|payroll|cash
  status       TEXT NOT NULL,          -- scheduled|paid
  currency     TEXT NOT NULL,
  total_minor  BIGINT NOT NULL DEFAULT 0,
  claim_count  INTEGER NOT NULL DEFAULT 0,
  reference    TEXT,
  paid_at      TIMESTAMPTZ,
  created_by   TEXT,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at   TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX ASYNC IF NOT EXISTS idx_expense_reimbursements_user ON expense_reimbursements (user_id, status, created_at);

-- Corporate card statement lines (CSV import) matched against claim items.
CREATE TABLE IF NOT EXISTS expense_card_transactions (
  id               TEXT PRIMARY KEY,
  user_id          TEXT NOT NULL,
  import_batch     TEXT NOT NULL,
  card_last4       TEXT,
  posted_on        DATE NOT NULL,
  merchant         TEXT NOT NULL,
  amount_minor     BIGINT NOT NULL,
  currency         TEXT NOT NULL,
  description      TEXT,
  status           TEXT NOT NULL,      -- unmatched|matched|ignored
  matched_item_id  TEXT,
  match_score      INTEGER,
  dedupe_key       TEXT NOT NULL,
  created_at       TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at       TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX ASYNC IF NOT EXISTS uq_expense_card_transactions_dedupe ON expense_card_transactions (user_id, dedupe_key);

CREATE INDEX ASYNC IF NOT EXISTS idx_expense_card_transactions_status ON expense_card_transactions (user_id, status, posted_on);

-- Line manager of a staff profile (another staff profile id). Claims route to the manager's login first.
-- (column already added above)


-- ==== PHASE 13: f ====
-- Phase 13 lane F: events and ticketing (events, ticket types, holds, orders with channel 'events', tickets, check-in, transfers)
-- DSQL rules: no FKs, no triggers, JSON as TEXT, CREATE INDEX ASYNC, one statement per block, no DEFAULT on ADD COLUMN.

CREATE TABLE IF NOT EXISTS ticketed_events (
  id               TEXT PRIMARY KEY,
  user_id          TEXT NOT NULL,
  slug             TEXT NOT NULL,                       -- unique per org; public URL /events/<org>/<slug>
  title            TEXT NOT NULL,
  summary          TEXT,
  description_md   TEXT,
  kind             TEXT NOT NULL DEFAULT 'meetup',      -- conference|workshop|concert|meetup|webinar|other
  cover_url        TEXT,
  location_kind    TEXT NOT NULL DEFAULT 'venue',       -- venue|online|hybrid
  venue_name       TEXT,
  venue_address    TEXT,
  map_url          TEXT,
  online_url       TEXT,                                -- join URL, revealed only on valid tickets
  timezone         TEXT NOT NULL DEFAULT 'UTC',
  starts_at        TIMESTAMPTZ NOT NULL,
  ends_at          TIMESTAMPTZ NOT NULL,
  status           TEXT NOT NULL DEFAULT 'draft',       -- draft|published|cancelled|completed
  visibility       TEXT NOT NULL DEFAULT 'public',      -- public|unlisted
  capacity         INTEGER,                             -- NULL = only ticket-type quantities limit sales
  seats_taken      INTEGER NOT NULL DEFAULT 0,          -- held + sold seats (conditional increment guards capacity)
  currency         TEXT NOT NULL DEFAULT 'USD',
  organiser_name   TEXT,
  organiser_email  TEXT,
  organiser_phone  TEXT,
  refund_policy    TEXT,
  agenda           TEXT,                                -- JSON [{id,title,starts_at,ends_at,speaker,description}]
  questions        TEXT,                                -- JSON per-attendee questions [{id,label,type,required,options}]
  survey_id        TEXT,                                -- engagement survey sent after the event
  hold_minutes     INTEGER,
  reminder_sent_at TIMESTAMPTZ,
  survey_sent_at   TIMESTAMPTZ,
  published_at     TIMESTAMPTZ,
  cancelled_at     TIMESTAMPTZ,
  cancel_reason    TEXT,
  completed_at     TIMESTAMPTZ,
  created_by       TEXT,
  created_at       TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at       TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX ASYNC IF NOT EXISTS uq_ticketed_events_slug ON ticketed_events (user_id, slug);

CREATE INDEX ASYNC IF NOT EXISTS idx_ticketed_events_user_start ON ticketed_events (user_id, status, starts_at);

CREATE INDEX ASYNC IF NOT EXISTS idx_ticketed_events_status_start ON ticketed_events (status, starts_at);

CREATE TABLE IF NOT EXISTS ticket_types (
  id               TEXT PRIMARY KEY,
  user_id          TEXT NOT NULL,
  event_id         TEXT NOT NULL,
  name             TEXT NOT NULL,
  description      TEXT,
  pricing          TEXT NOT NULL DEFAULT 'fixed',       -- fixed|pwyw (pay what you want / donation)
  price_minor      BIGINT NOT NULL DEFAULT 0,           -- fixed price, or suggested amount for pwyw
  min_price_minor  BIGINT,                              -- pwyw floor
  currency         TEXT NOT NULL DEFAULT 'USD',
  tax_rate_id      TEXT,
  quantity         INTEGER,                             -- NULL = unlimited (event capacity still applies)
  remaining        INTEGER,                             -- conditional decrement on hold; NULL when unlimited
  sales_start      TIMESTAMPTZ,
  sales_end        TIMESTAMPTZ,
  min_per_order    INTEGER NOT NULL DEFAULT 1,
  max_per_order    INTEGER NOT NULL DEFAULT 10,
  hidden           BOOLEAN NOT NULL DEFAULT FALSE,      -- only offered with the access code
  access_code_hash TEXT,
  tier_group       TEXT,                                -- early-bird ladder: lowest tier_rank on sale wins
  tier_rank        INTEGER NOT NULL DEFAULT 0,
  sort             INTEGER NOT NULL DEFAULT 0,
  active           BOOLEAN NOT NULL DEFAULT TRUE,
  created_at       TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at       TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX ASYNC IF NOT EXISTS idx_ticket_types_event ON ticket_types (user_id, event_id, sort);

CREATE TABLE IF NOT EXISTS ticket_holds (
  id          TEXT PRIMARY KEY,
  user_id     TEXT NOT NULL,
  event_id    TEXT NOT NULL,
  token_hash  TEXT NOT NULL,                            -- sha256 of the cart token held by the buyer
  status      TEXT NOT NULL DEFAULT 'active',           -- active|ordered|converted|released|expired
  lines       TEXT NOT NULL DEFAULT '[]',               -- JSON [{ticket_type_id,name,qty,unit_minor}]
  seats       INTEGER NOT NULL DEFAULT 0,
  expires_at  TIMESTAMPTZ NOT NULL,
  order_id    TEXT,
  buyer_email TEXT,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX ASYNC IF NOT EXISTS uq_ticket_holds_token ON ticket_holds (token_hash);

CREATE INDEX ASYNC IF NOT EXISTS idx_ticket_holds_expiry ON ticket_holds (status, expires_at);

CREATE INDEX ASYNC IF NOT EXISTS idx_ticket_holds_event ON ticket_holds (user_id, event_id, status);

CREATE INDEX ASYNC IF NOT EXISTS idx_ticket_holds_order ON ticket_holds (user_id, order_id);

CREATE TABLE IF NOT EXISTS ticket_order_lines (
  id             TEXT PRIMARY KEY,
  user_id        TEXT NOT NULL,
  order_id       TEXT NOT NULL,                         -- orders.id (channel 'events')
  event_id       TEXT NOT NULL,
  hold_id        TEXT,
  ticket_type_id TEXT NOT NULL,
  name           TEXT NOT NULL,
  qty            INTEGER NOT NULL,
  unit_minor     BIGINT NOT NULL DEFAULT 0,
  currency       TEXT NOT NULL DEFAULT 'USD',
  attendees      TEXT NOT NULL DEFAULT '[]',            -- JSON per seat [{name,email,answers}]
  created_at     TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX ASYNC IF NOT EXISTS idx_ticket_order_lines_order ON ticket_order_lines (user_id, order_id);

CREATE INDEX ASYNC IF NOT EXISTS idx_ticket_order_lines_event ON ticket_order_lines (user_id, event_id);

CREATE TABLE IF NOT EXISTS event_tickets (
  id                 TEXT PRIMARY KEY,
  user_id            TEXT NOT NULL,
  event_id           TEXT NOT NULL,
  ticket_type_id     TEXT NOT NULL,
  order_id           TEXT NOT NULL,
  line_id            TEXT NOT NULL,
  seat_no            INTEGER NOT NULL,
  code               TEXT NOT NULL,                     -- unique human code, also inside the signed QR payload
  holder_name        TEXT NOT NULL,
  holder_email       TEXT NOT NULL,
  answers            TEXT,                              -- JSON {question_id: answer}
  contact_id         TEXT,
  status             TEXT NOT NULL DEFAULT 'valid',     -- valid|checked_in|refunded|transferred|void
  price_minor        BIGINT NOT NULL DEFAULT 0,
  currency           TEXT NOT NULL DEFAULT 'USD',
  refunded_minor     BIGINT NOT NULL DEFAULT 0,
  checked_in_at      TIMESTAMPTZ,
  checked_in_gate    TEXT,
  checked_in_link_id TEXT,
  transfer_count     INTEGER NOT NULL DEFAULT 0,          -- a transfer closes this row (status transferred) and issues the seat again with +1
  created_at         TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at         TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX ASYNC IF NOT EXISTS uq_event_tickets_code ON event_tickets (code);

CREATE UNIQUE INDEX ASYNC IF NOT EXISTS uq_event_tickets_seat ON event_tickets (line_id, seat_no, transfer_count);

CREATE INDEX ASYNC IF NOT EXISTS idx_event_tickets_event ON event_tickets (user_id, event_id, status);

CREATE INDEX ASYNC IF NOT EXISTS idx_event_tickets_order ON event_tickets (user_id, order_id);

CREATE INDEX ASYNC IF NOT EXISTS idx_event_tickets_holder ON event_tickets (user_id, holder_email);

CREATE TABLE IF NOT EXISTS ticket_checkin_links (
  id           TEXT PRIMARY KEY,
  user_id      TEXT NOT NULL,
  event_id     TEXT NOT NULL,
  label        TEXT NOT NULL,
  gate         TEXT,
  created_by   TEXT,
  revoked_at   TIMESTAMPTZ,
  last_used_at TIMESTAMPTZ,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX ASYNC IF NOT EXISTS idx_ticket_checkin_links_event ON ticket_checkin_links (user_id, event_id);

CREATE TABLE IF NOT EXISTS ticket_checkins (
  id             TEXT PRIMARY KEY,
  user_id        TEXT NOT NULL,
  event_id       TEXT NOT NULL,
  ticket_id      TEXT,
  link_id        TEXT,
  gate           TEXT,
  result         TEXT NOT NULL,                         -- ok|duplicate|invalid|refunded|void|wrong_event|undone
  code           TEXT,
  client_scan_id TEXT,                                  -- offline queue idempotency key
  scanned_at     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  created_at     TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX ASYNC IF NOT EXISTS idx_ticket_checkins_event ON ticket_checkins (user_id, event_id, created_at);

CREATE UNIQUE INDEX ASYNC IF NOT EXISTS uq_ticket_checkins_client ON ticket_checkins (link_id, client_scan_id);

CREATE TABLE IF NOT EXISTS ticket_transfers (
  id         TEXT PRIMARY KEY,
  user_id    TEXT NOT NULL,
  ticket_id  TEXT NOT NULL,
  event_id   TEXT NOT NULL,
  from_name  TEXT,
  from_email TEXT,
  to_name    TEXT NOT NULL,
  to_email   TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX ASYNC IF NOT EXISTS idx_ticket_transfers_ticket ON ticket_transfers (user_id, ticket_id);

-- (column already added above)


-- ==== PHASE 14: sales ====
-- Sales intake and pipeline: forms, lead scoring, deals, commissions, missed call text back.

CREATE TABLE IF NOT EXISTS forms (
  id          TEXT PRIMARY KEY,
  user_id     TEXT NOT NULL,
  name        TEXT NOT NULL,
  slug        TEXT NOT NULL,
  status      TEXT NOT NULL DEFAULT 'draft',   -- draft|published|archived
  definition  TEXT NOT NULL DEFAULT '{}',      -- JSON {title, intro, submit_label, steps:[{title, fields:[]}]}
  settings    TEXT NOT NULL DEFAULT '{}',      -- JSON {thanks, redirect_url, notify, actions, tags}
  created_by  TEXT,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX ASYNC IF NOT EXISTS uq_forms_user_slug ON forms (user_id, slug);

CREATE INDEX ASYNC IF NOT EXISTS idx_forms_user_created ON forms (user_id, created_at);

CREATE TABLE IF NOT EXISTS form_stats (
  user_id      TEXT NOT NULL,
  form_id      TEXT NOT NULL,
  day          TEXT NOT NULL,                  -- YYYY-MM-DD (UTC)
  views        INTEGER NOT NULL DEFAULT 0,
  starts       INTEGER NOT NULL DEFAULT 0,
  submissions  INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (form_id, day)
);

CREATE INDEX ASYNC IF NOT EXISTS idx_form_stats_user ON form_stats (user_id, form_id);

CREATE TABLE IF NOT EXISTS form_submissions (
  id               TEXT PRIMARY KEY,
  user_id          TEXT NOT NULL,
  form_id          TEXT NOT NULL,
  submit_key       TEXT NOT NULL,              -- client idempotency key
  contact_id       TEXT,
  contact_created  BOOLEAN NOT NULL DEFAULT FALSE,
  email            TEXT,
  answers          TEXT NOT NULL DEFAULT '{}', -- JSON {field key: value}
  utm              TEXT NOT NULL DEFAULT '{}', -- JSON {param: value}
  status           TEXT NOT NULL DEFAULT 'new', -- new|reviewed|spam
  actions_status   TEXT NOT NULL DEFAULT 'pending', -- pending|done|failed
  actions_claimed_at TIMESTAMPTZ,
  actions_attempts INTEGER NOT NULL DEFAULT 0,
  result           TEXT NOT NULL DEFAULT '{}', -- JSON {step: {state, id}}
  created_at       TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX ASYNC IF NOT EXISTS uq_form_submissions_key ON form_submissions (form_id, submit_key);

CREATE INDEX ASYNC IF NOT EXISTS idx_form_submissions_form ON form_submissions (user_id, form_id, created_at);

CREATE INDEX ASYNC IF NOT EXISTS idx_form_submissions_contact ON form_submissions (user_id, contact_id);

CREATE INDEX ASYNC IF NOT EXISTS idx_form_submissions_actions ON form_submissions (actions_status, created_at);

-- One contact per address arriving through forms, even when two submissions land together.
CREATE TABLE IF NOT EXISTS form_contact_keys (
  user_id     TEXT NOT NULL,
  key_hash    TEXT NOT NULL,                   -- sha256 of the normalised email or phone
  contact_id  TEXT NOT NULL,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (user_id, key_hash)
);

CREATE INDEX ASYNC IF NOT EXISTS idx_form_contact_keys_contact ON form_contact_keys (user_id, contact_id);

-- Per-org settings, one row per kind: scoring | missed_call.
CREATE TABLE IF NOT EXISTS sales_settings (
  user_id     TEXT NOT NULL,
  kind        TEXT NOT NULL,
  config      TEXT NOT NULL DEFAULT '{}',
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (user_id, kind)
);

CREATE TABLE IF NOT EXISTS lead_score_rules (
  id              TEXT PRIMARY KEY,
  user_id         TEXT NOT NULL,
  label           TEXT NOT NULL,
  kind            TEXT NOT NULL,               -- fit|activity
  signal          TEXT NOT NULL,               -- fit: contact field; activity: signal name
  op              TEXT,                        -- fit only
  value           TEXT,
  points          INTEGER NOT NULL DEFAULT 0,
  half_life_days  INTEGER,                     -- activity: NULL = never decays
  max_points      INTEGER,                     -- activity: cap (absolute)
  active          BOOLEAN NOT NULL DEFAULT TRUE,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX ASYNC IF NOT EXISTS idx_lead_score_rules_user ON lead_score_rules (user_id, created_at);

CREATE TABLE IF NOT EXISTS lead_scores (
  id              TEXT PRIMARY KEY,
  user_id         TEXT NOT NULL,
  contact_id      TEXT NOT NULL,
  score           INTEGER NOT NULL DEFAULT 0,
  fit_score       INTEGER NOT NULL DEFAULT 0,
  activity_score  INTEGER NOT NULL DEFAULT 0,
  band            TEXT NOT NULL DEFAULT 'cold', -- cold|warm|qualified
  breakdown       TEXT NOT NULL DEFAULT '[]',
  qualified_at    TIMESTAMPTZ,
  owner_user_id   TEXT,
  assigned_at     TIMESTAMPTZ,
  computed_at     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX ASYNC IF NOT EXISTS uq_lead_scores_contact ON lead_scores (user_id, contact_id);

CREATE INDEX ASYNC IF NOT EXISTS idx_lead_scores_user_score ON lead_scores (user_id, score);

CREATE INDEX ASYNC IF NOT EXISTS idx_lead_scores_computed ON lead_scores (user_id, computed_at);

-- Round robin memory: who was last given a lead, and when.
CREATE TABLE IF NOT EXISTS lead_rotation (
  user_id           TEXT NOT NULL,
  member_user_id    TEXT NOT NULL,
  last_assigned_at  TIMESTAMPTZ NOT NULL,
  assigned_count    INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (user_id, member_user_id)
);

CREATE TABLE IF NOT EXISTS sales_pipelines (
  id           TEXT PRIMARY KEY,
  user_id      TEXT NOT NULL,
  name         TEXT NOT NULL,
  stages       TEXT NOT NULL DEFAULT '[]',     -- JSON [{id, name, probability, kind}]
  is_default   BOOLEAN NOT NULL DEFAULT FALSE,
  seed_key     TEXT,                           -- 'default' for the starter pipeline (created once)
  archived_at  TIMESTAMPTZ,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at   TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX ASYNC IF NOT EXISTS uq_sales_pipelines_seed ON sales_pipelines (user_id, seed_key);

CREATE TABLE IF NOT EXISTS sales_deals (
  id                    TEXT PRIMARY KEY,
  user_id               TEXT NOT NULL,
  pipeline_id           TEXT NOT NULL,
  stage_id              TEXT NOT NULL,
  title                 TEXT NOT NULL,
  contact_id            TEXT,
  value_minor           BIGINT NOT NULL DEFAULT 0,
  currency              TEXT NOT NULL DEFAULT 'USD',
  expected_close        DATE,
  owner_user_id         TEXT,
  status                TEXT NOT NULL DEFAULT 'open', -- open|won|lost
  lost_reason           TEXT,
  probability_override  INTEGER,
  source                TEXT NOT NULL DEFAULT 'manual', -- manual|form|agent|api
  source_id             TEXT,
  next_step             TEXT,
  next_step_at          TIMESTAMPTZ,
  stage_entered_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  closed_at             TIMESTAMPTZ,
  quote_claim_at        TIMESTAMPTZ,
  version               INTEGER NOT NULL DEFAULT 1,
  created_by            TEXT,
  deleted_at            TIMESTAMPTZ,
  created_at            TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at            TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX ASYNC IF NOT EXISTS idx_sales_deals_user_status ON sales_deals (user_id, status, created_at);

CREATE INDEX ASYNC IF NOT EXISTS idx_sales_deals_pipeline ON sales_deals (user_id, pipeline_id, stage_id);

CREATE INDEX ASYNC IF NOT EXISTS idx_sales_deals_contact ON sales_deals (user_id, contact_id);

CREATE TABLE IF NOT EXISTS sales_deal_history (
  id               TEXT PRIMARY KEY,
  user_id          TEXT NOT NULL,
  deal_id          TEXT NOT NULL,
  from_stage       TEXT,
  to_stage         TEXT NOT NULL,
  from_status      TEXT,
  to_status        TEXT NOT NULL,
  seconds_in_stage BIGINT,
  actor_id         TEXT,
  note             TEXT,
  created_at       TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX ASYNC IF NOT EXISTS idx_sales_deal_history_deal ON sales_deal_history (user_id, deal_id, created_at);

CREATE TABLE IF NOT EXISTS sales_deal_activities (
  id          TEXT PRIMARY KEY,
  user_id     TEXT NOT NULL,
  deal_id     TEXT NOT NULL,
  kind        TEXT NOT NULL DEFAULT 'note',    -- note|call|email|meeting|todo
  title       TEXT NOT NULL,
  body        TEXT,
  due_at      TIMESTAMPTZ,
  done_at     TIMESTAMPTZ,
  actor_id    TEXT,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX ASYNC IF NOT EXISTS idx_sales_deal_activities_deal ON sales_deal_activities (user_id, deal_id, created_at);

-- Quotes and invoices that belong to a deal. A document belongs to one deal at most.
CREATE TABLE IF NOT EXISTS sales_deal_links (
  id                TEXT PRIMARY KEY,
  user_id           TEXT NOT NULL,
  deal_id           TEXT NOT NULL,
  kind              TEXT NOT NULL,             -- quote|invoice
  ref_id            TEXT NOT NULL,
  credited_user_id  TEXT,                      -- frozen when commission is first earned
  created_at        TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX ASYNC IF NOT EXISTS uq_sales_deal_links_ref ON sales_deal_links (user_id, kind, ref_id);

CREATE INDEX ASYNC IF NOT EXISTS idx_sales_deal_links_deal ON sales_deal_links (user_id, deal_id);

CREATE TABLE IF NOT EXISTS sales_commission_plans (
  id           TEXT PRIMARY KEY,
  user_id      TEXT NOT NULL,
  name         TEXT NOT NULL,
  kind         TEXT NOT NULL DEFAULT 'percent', -- percent|tiered
  basis        TEXT NOT NULL DEFAULT 'net',     -- net (before tax)|gross
  rate_bp      INTEGER NOT NULL DEFAULT 0,
  tiers        TEXT NOT NULL DEFAULT '[]',      -- JSON [{from_minor, rate_bp}] marginal
  tier_period  TEXT NOT NULL DEFAULT 'month',   -- month|quarter|year
  currency     TEXT,                            -- required for tiered plans
  active       BOOLEAN NOT NULL DEFAULT TRUE,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at   TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX ASYNC IF NOT EXISTS idx_sales_commission_plans_user ON sales_commission_plans (user_id, created_at);

CREATE TABLE IF NOT EXISTS sales_commission_assignments (
  id              TEXT PRIMARY KEY,
  user_id         TEXT NOT NULL,
  plan_id         TEXT NOT NULL,
  member_user_id  TEXT NOT NULL,
  starts_on       DATE NOT NULL,
  ends_on         DATE,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX ASYNC IF NOT EXISTS uq_sales_commission_assignments ON sales_commission_assignments (plan_id, member_user_id);

CREATE INDEX ASYNC IF NOT EXISTS idx_sales_commission_assignments_user ON sales_commission_assignments (user_id, member_user_id);

-- Earned (positive) and clawed back (negative) bases. amount_minor is set when a statement is approved.
CREATE TABLE IF NOT EXISTS sales_commission_entries (
  id              TEXT PRIMARY KEY,
  user_id         TEXT NOT NULL,
  source_key      TEXT NOT NULL,               -- earn:<invoice>:<plan> | claw:<invoice>:<plan>:<n>
  kind            TEXT NOT NULL,               -- earn|clawback
  ref_entry_id    TEXT,                        -- clawback: the earn entry
  plan_id         TEXT NOT NULL,
  member_user_id  TEXT NOT NULL,
  invoice_id      TEXT NOT NULL,
  deal_id         TEXT,
  base_minor      BIGINT NOT NULL,
  currency        TEXT NOT NULL,
  period_key      TEXT NOT NULL,               -- YYYY-MM
  amount_minor    BIGINT,
  statement_id    TEXT,
  earned_at       TIMESTAMPTZ NOT NULL,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX ASYNC IF NOT EXISTS uq_sales_commission_entries_source ON sales_commission_entries (user_id, source_key);

CREATE INDEX ASYNC IF NOT EXISTS idx_sales_commission_entries_member ON sales_commission_entries (user_id, member_user_id, period_key);

CREATE INDEX ASYNC IF NOT EXISTS idx_sales_commission_entries_statement ON sales_commission_entries (statement_id);

CREATE TABLE IF NOT EXISTS sales_commission_statements (
  id              TEXT PRIMARY KEY,
  user_id         TEXT NOT NULL,
  member_user_id  TEXT NOT NULL,
  period_key      TEXT NOT NULL,
  currency        TEXT NOT NULL,
  total_minor     BIGINT NOT NULL,
  entry_count     INTEGER NOT NULL DEFAULT 0,
  status          TEXT NOT NULL DEFAULT 'approved', -- approved|paid
  approved_by     TEXT,
  approved_at     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  paid_by         TEXT,
  paid_at         TIMESTAMPTZ,
  payment_ref     TEXT,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX ASYNC IF NOT EXISTS uq_sales_commission_statements ON sales_commission_statements (user_id, member_user_id, period_key, currency);

CREATE INDEX ASYNC IF NOT EXISTS idx_sales_commission_statements_user ON sales_commission_statements (user_id, updated_at);

-- Inbound calls we answered, so the status callback knows whether the caller got help.
CREATE TABLE IF NOT EXISTS missed_calls (
  id             TEXT PRIMARY KEY,
  user_id        TEXT NOT NULL,
  call_sid       TEXT NOT NULL,
  from_number    TEXT NOT NULL,
  to_number      TEXT,
  helped         BOOLEAN NOT NULL DEFAULT FALSE,
  call_status    TEXT,
  outcome        TEXT,                         -- NULL while ringing; helped|texted|simulated|failed|skipped:<why>
  message        TEXT,
  conversation_id TEXT,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at     TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX ASYNC IF NOT EXISTS uq_missed_calls_sid ON missed_calls (call_sid);

CREATE INDEX ASYNC IF NOT EXISTS idx_missed_calls_user ON missed_calls (user_id, created_at);

CREATE TABLE IF NOT EXISTS missed_call_windows (
  user_id       TEXT NOT NULL,
  phone         TEXT NOT NULL,
  last_text_at  TIMESTAMPTZ NOT NULL,
  PRIMARY KEY (user_id, phone)
);


-- ==== PHASE 14: reputation ====
-- Reputation and flexible payments (deposits, payment plans, cards on file).

CREATE TABLE IF NOT EXISTS reputation_settings (
  user_id TEXT PRIMARY KEY,
  low_rating_threshold INTEGER NOT NULL,
  alerts_enabled BOOLEAN NOT NULL,
  public_review_url TEXT,
  wall_enabled BOOLEAN NOT NULL,
  reply_tone TEXT,
  reply_signature TEXT,
  updated_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS review_sources (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  kind TEXT NOT NULL,
  name TEXT NOT NULL,
  status TEXT NOT NULL,
  account_ref TEXT,
  location_ref TEXT,
  auth TEXT,
  public_url TEXT,
  sync_cursor TEXT,
  next_sync_at TIMESTAMPTZ,
  last_sync_at TIMESTAMPTZ,
  last_error TEXT,
  created_at TIMESTAMPTZ DEFAULT NOW(),
  updated_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE INDEX ASYNC IF NOT EXISTS idx_review_sources_user ON review_sources (user_id, created_at);

CREATE INDEX ASYNC IF NOT EXISTS idx_review_sources_due ON review_sources (status, next_sync_at);

CREATE TABLE IF NOT EXISTS reputation_reviews (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  source_id TEXT NOT NULL,
  source_kind TEXT NOT NULL,
  external_key TEXT NOT NULL,
  external_id TEXT,
  author_name TEXT NOT NULL,
  rating INTEGER NOT NULL,
  body TEXT,
  reviewed_at TIMESTAMPTZ NOT NULL,
  contact_id TEXT,
  state TEXT NOT NULL,
  reply_status TEXT NOT NULL,
  reply_draft TEXT,
  reply_text TEXT,
  reply_by_ai BOOLEAN,
  reply_approved_by TEXT,
  reply_posted_at TIMESTAMPTZ,
  reply_claimed_at TIMESTAMPTZ,
  reply_error TEXT,
  alert_state TEXT,
  ticket_id TEXT,
  show_on_wall BOOLEAN NOT NULL,
  created_at TIMESTAMPTZ DEFAULT NOW(),
  updated_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE UNIQUE INDEX ASYNC IF NOT EXISTS uq_reputation_reviews_key ON reputation_reviews (user_id, external_key);

CREATE INDEX ASYNC IF NOT EXISTS idx_reputation_reviews_user ON reputation_reviews (user_id, reviewed_at);

CREATE INDEX ASYNC IF NOT EXISTS idx_reputation_reviews_source ON reputation_reviews (source_id, reviewed_at);

CREATE TABLE IF NOT EXISTS review_campaigns (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  name TEXT NOT NULL,
  trigger_event TEXT NOT NULL,
  channel TEXT NOT NULL,
  delay_hours INTEGER NOT NULL,
  frequency_cap_days INTEGER NOT NULL,
  public_url TEXT,
  active BOOLEAN NOT NULL,
  activated_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ DEFAULT NOW(),
  updated_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE INDEX ASYNC IF NOT EXISTS idx_review_campaigns_user ON review_campaigns (user_id, created_at);

CREATE TABLE IF NOT EXISTS review_requests (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  campaign_id TEXT NOT NULL,
  contact_id TEXT,
  entity_kind TEXT NOT NULL,
  entity_id TEXT NOT NULL,
  channel TEXT NOT NULL,
  status TEXT NOT NULL,
  skip_reason TEXT,
  send_after TIMESTAMPTZ NOT NULL,
  sent_at TIMESTAMPTZ,
  opened_at TIMESTAMPTZ,
  clicked_at TIMESTAMPTZ,
  feedback_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE UNIQUE INDEX ASYNC IF NOT EXISTS uq_review_requests_entity ON review_requests (user_id, campaign_id, entity_kind, entity_id);

CREATE INDEX ASYNC IF NOT EXISTS idx_review_requests_due ON review_requests (status, send_after);

CREATE INDEX ASYNC IF NOT EXISTS idx_review_requests_user ON review_requests (user_id, created_at);

CREATE TABLE IF NOT EXISTS review_request_caps (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  contact_id TEXT NOT NULL,
  last_sent_at TIMESTAMPTZ
);

CREATE UNIQUE INDEX ASYNC IF NOT EXISTS uq_review_request_caps ON review_request_caps (user_id, contact_id);

CREATE TABLE IF NOT EXISTS review_feedback (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  request_id TEXT NOT NULL,
  contact_id TEXT,
  message TEXT NOT NULL,
  ticket_id TEXT,
  created_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE UNIQUE INDEX ASYNC IF NOT EXISTS uq_review_feedback_request ON review_feedback (request_id);

CREATE INDEX ASYNC IF NOT EXISTS idx_review_feedback_user ON review_feedback (user_id, created_at);

CREATE TABLE IF NOT EXISTS payment_rules (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  target_kind TEXT NOT NULL,
  target_id TEXT NOT NULL,
  deposit_mode TEXT NOT NULL,
  percent_bp INTEGER,
  amount_minor BIGINT,
  refundable BOOLEAN NOT NULL,
  cutoff_hours INTEGER NOT NULL,
  hold_minutes INTEGER NOT NULL,
  card_on_file BOOLEAN NOT NULL,
  max_charge_minor BIGINT,
  created_at TIMESTAMPTZ DEFAULT NOW(),
  updated_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE UNIQUE INDEX ASYNC IF NOT EXISTS uq_payment_rules_target ON payment_rules (user_id, target_kind, target_id);

CREATE TABLE IF NOT EXISTS deposits (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  contact_id TEXT,
  dedupe_key TEXT NOT NULL,
  source_kind TEXT NOT NULL,
  source_id TEXT,
  invoice_id TEXT,
  label TEXT NOT NULL,
  amount_minor BIGINT NOT NULL,
  currency TEXT NOT NULL,
  status TEXT NOT NULL,
  applied_minor BIGINT NOT NULL,
  refunded_minor BIGINT NOT NULL,
  forfeited_minor BIGINT NOT NULL,
  refundable BOOLEAN NOT NULL,
  cutoff_hours INTEGER NOT NULL,
  expires_at TIMESTAMPTZ,
  provider TEXT,
  provider_ref TEXT,
  paid_at TIMESTAMPTZ,
  op_minor BIGINT,
  op_ref TEXT,
  op_invoice_id TEXT,
  op_at TIMESTAMPTZ,
  created_by TEXT,
  created_at TIMESTAMPTZ DEFAULT NOW(),
  updated_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE UNIQUE INDEX ASYNC IF NOT EXISTS uq_deposits_dedupe ON deposits (user_id, dedupe_key);

CREATE INDEX ASYNC IF NOT EXISTS idx_deposits_user ON deposits (user_id, created_at);

CREATE INDEX ASYNC IF NOT EXISTS idx_deposits_source ON deposits (user_id, source_kind, source_id);

CREATE INDEX ASYNC IF NOT EXISTS idx_deposits_invoice ON deposits (user_id, invoice_id);

CREATE INDEX ASYNC IF NOT EXISTS idx_deposits_status ON deposits (status, expires_at);

CREATE INDEX ASYNC IF NOT EXISTS idx_deposits_provider_ref ON deposits (provider, provider_ref);

CREATE TABLE IF NOT EXISTS deposit_movements (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  deposit_id TEXT NOT NULL,
  kind TEXT NOT NULL,
  ref_key TEXT NOT NULL,
  amount_minor BIGINT NOT NULL,
  currency TEXT NOT NULL,
  provider TEXT,
  provider_ref TEXT,
  invoice_id TEXT,
  note TEXT,
  actor TEXT,
  created_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE UNIQUE INDEX ASYNC IF NOT EXISTS uq_deposit_movements_ref ON deposit_movements (deposit_id, ref_key);

CREATE INDEX ASYNC IF NOT EXISTS idx_deposit_movements_user ON deposit_movements (user_id, created_at);

CREATE TABLE IF NOT EXISTS saved_payment_methods (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  contact_id TEXT NOT NULL,
  purpose TEXT NOT NULL,
  booking_id TEXT,
  status TEXT NOT NULL,
  provider TEXT,
  payment_ref TEXT,
  label TEXT,
  purpose_text TEXT,
  currency TEXT NOT NULL,
  max_charge_minor BIGINT NOT NULL,
  charged_minor BIGINT NOT NULL,
  consent_text TEXT,
  consent_at TIMESTAMPTZ,
  consent_ip TEXT,
  consent_ua TEXT,
  created_by TEXT,
  removed_at TIMESTAMPTZ,
  removed_by TEXT,
  created_at TIMESTAMPTZ DEFAULT NOW(),
  updated_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE INDEX ASYNC IF NOT EXISTS idx_saved_payment_methods_contact ON saved_payment_methods (user_id, contact_id, status);

CREATE INDEX ASYNC IF NOT EXISTS idx_saved_payment_methods_booking ON saved_payment_methods (user_id, booking_id);

CREATE TABLE IF NOT EXISTS card_charges (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  method_id TEXT NOT NULL,
  contact_id TEXT NOT NULL,
  booking_id TEXT,
  invoice_id TEXT,
  kind TEXT NOT NULL,
  dedupe_key TEXT NOT NULL,
  amount_minor BIGINT NOT NULL,
  currency TEXT NOT NULL,
  reason TEXT NOT NULL,
  status TEXT NOT NULL,
  attempts INTEGER NOT NULL,
  provider_ref TEXT,
  error TEXT,
  created_by TEXT,
  claimed_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ DEFAULT NOW(),
  updated_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE UNIQUE INDEX ASYNC IF NOT EXISTS uq_card_charges_dedupe ON card_charges (user_id, dedupe_key);

CREATE INDEX ASYNC IF NOT EXISTS idx_card_charges_user ON card_charges (user_id, created_at);

CREATE INDEX ASYNC IF NOT EXISTS idx_card_charges_status ON card_charges (status, claimed_at);

CREATE TABLE IF NOT EXISTS payment_plans (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  invoice_id TEXT NOT NULL,
  contact_id TEXT,
  open_key TEXT NOT NULL,
  status TEXT NOT NULL,
  total_minor BIGINT NOT NULL,
  currency TEXT NOT NULL,
  base_paid_minor BIGINT NOT NULL,
  instalment_count INTEGER NOT NULL,
  interval_unit TEXT NOT NULL,
  method_id TEXT,
  autopay BOOLEAN NOT NULL,
  consent_text TEXT,
  consent_at TIMESTAMPTZ,
  consent_ip TEXT,
  consent_ua TEXT,
  next_action_at TIMESTAMPTZ,
  lock_until TIMESTAMPTZ,
  lock_ref TEXT,
  payoff_attempt INTEGER NOT NULL,
  created_by TEXT,
  completed_at TIMESTAMPTZ,
  cancelled_at TIMESTAMPTZ,
  cancel_reason TEXT,
  created_at TIMESTAMPTZ DEFAULT NOW(),
  updated_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE UNIQUE INDEX ASYNC IF NOT EXISTS uq_payment_plans_open ON payment_plans (user_id, open_key);

CREATE INDEX ASYNC IF NOT EXISTS idx_payment_plans_user ON payment_plans (user_id, created_at);

CREATE INDEX ASYNC IF NOT EXISTS idx_payment_plans_invoice ON payment_plans (invoice_id);

CREATE INDEX ASYNC IF NOT EXISTS idx_payment_plans_due ON payment_plans (status, next_action_at);

CREATE TABLE IF NOT EXISTS payment_plan_instalments (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  plan_id TEXT NOT NULL,
  seq INTEGER NOT NULL,
  due_at TIMESTAMPTZ NOT NULL,
  amount_minor BIGINT NOT NULL,
  currency TEXT NOT NULL,
  status TEXT NOT NULL,
  attempts INTEGER NOT NULL,
  charge_minor BIGINT,
  provider_ref TEXT,
  error TEXT,
  paid_at TIMESTAMPTZ,
  reminded_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ DEFAULT NOW(),
  updated_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE UNIQUE INDEX ASYNC IF NOT EXISTS uq_payment_plan_instalments_seq ON payment_plan_instalments (plan_id, seq);

CREATE INDEX ASYNC IF NOT EXISTS idx_payment_plan_instalments_user ON payment_plan_instalments (user_id, due_at);


-- ==== PHASE 14: restaurant ====
-- Phase 14: hospitality (restaurants, cafes and bars). Aurora DSQL compatible: TEXT ids, JSON as TEXT,
-- money in minor units, no foreign keys, triggers, sequences or partial indexes, one statement per block.

CREATE TABLE IF NOT EXISTS rest_settings (
  user_id     TEXT PRIMARY KEY,
  data        TEXT NOT NULL DEFAULT '{}',
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS rest_areas (
  id          TEXT PRIMARY KEY,
  user_id     TEXT NOT NULL,
  name        TEXT NOT NULL,
  sort        INTEGER NOT NULL DEFAULT 0,
  active      BOOLEAN NOT NULL DEFAULT TRUE,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX ASYNC IF NOT EXISTS idx_rest_areas_user ON rest_areas (user_id, sort);

-- status: free | seated | ordered | bill | cleaning (reserved is derived from upcoming reservations)
CREATE TABLE IF NOT EXISTS rest_tables (
  id          TEXT PRIMARY KEY,
  user_id     TEXT NOT NULL,
  area_id     TEXT,
  name        TEXT NOT NULL,
  seats       INTEGER NOT NULL DEFAULT 2,
  min_party   INTEGER NOT NULL DEFAULT 1,
  online      BOOLEAN NOT NULL DEFAULT TRUE,
  sort        INTEGER NOT NULL DEFAULT 0,
  active      BOOLEAN NOT NULL DEFAULT TRUE,
  status      TEXT NOT NULL DEFAULT 'free',
  tab_id      TEXT,
  status_at   TIMESTAMPTZ,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX ASYNC IF NOT EXISTS idx_rest_tables_user ON rest_tables (user_id, sort);

-- Tables that may be pushed together, as one bookable unit.
CREATE TABLE IF NOT EXISTS rest_combos (
  id          TEXT PRIMARY KEY,
  user_id     TEXT NOT NULL,
  name        TEXT NOT NULL,
  table_ids   TEXT NOT NULL DEFAULT '[]',
  seats       INTEGER NOT NULL DEFAULT 4,
  min_party   INTEGER NOT NULL DEFAULT 1,
  online      BOOLEAN NOT NULL DEFAULT TRUE,
  active      BOOLEAN NOT NULL DEFAULT TRUE,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX ASYNC IF NOT EXISTS idx_rest_combos_user ON rest_combos (user_id);

CREATE TABLE IF NOT EXISTS rest_stations (
  id          TEXT PRIMARY KEY,
  user_id     TEXT NOT NULL,
  name        TEXT NOT NULL,
  sort        INTEGER NOT NULL DEFAULT 0,
  active      BOOLEAN NOT NULL DEFAULT TRUE,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX ASYNC IF NOT EXISTS idx_rest_stations_user ON rest_stations (user_id, sort);

CREATE TABLE IF NOT EXISTS rest_menus (
  id          TEXT PRIMARY KEY,
  user_id     TEXT NOT NULL,
  name        TEXT NOT NULL,
  days        TEXT NOT NULL DEFAULT '[0,1,2,3,4,5,6]',
  start_min   INTEGER NOT NULL DEFAULT 0,
  end_min     INTEGER NOT NULL DEFAULT 1440,
  qr          BOOLEAN NOT NULL DEFAULT TRUE,
  sort        INTEGER NOT NULL DEFAULT 0,
  active      BOOLEAN NOT NULL DEFAULT TRUE,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX ASYNC IF NOT EXISTS idx_rest_menus_user ON rest_menus (user_id, sort);

CREATE TABLE IF NOT EXISTS rest_sections (
  id          TEXT PRIMARY KEY,
  user_id     TEXT NOT NULL,
  menu_id     TEXT NOT NULL,
  name        TEXT NOT NULL,
  sort        INTEGER NOT NULL DEFAULT 0,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX ASYNC IF NOT EXISTS idx_rest_sections_menu ON rest_sections (user_id, menu_id, sort);

-- price_minor NULL = the product's own price.
CREATE TABLE IF NOT EXISTS rest_items (
  id                 TEXT PRIMARY KEY,
  user_id            TEXT NOT NULL,
  section_id         TEXT NOT NULL,
  product_id         TEXT NOT NULL,
  name               TEXT NOT NULL,
  description        TEXT,
  price_minor        BIGINT,
  happy_price_minor  BIGINT,
  station_id         TEXT,
  course             INTEGER NOT NULL DEFAULT 1,
  allergens          TEXT NOT NULL DEFAULT '[]',
  dietary            TEXT NOT NULL DEFAULT '[]',
  group_ids          TEXT NOT NULL DEFAULT '[]',
  sold_out           BOOLEAN NOT NULL DEFAULT FALSE,
  sort               INTEGER NOT NULL DEFAULT 0,
  active             BOOLEAN NOT NULL DEFAULT TRUE,
  created_at         TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at         TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX ASYNC IF NOT EXISTS idx_rest_items_section ON rest_items (user_id, section_id, sort);

-- options JSON: [{id,name,price_minor,product_id,sold_out}]
CREATE TABLE IF NOT EXISTS rest_modifier_groups (
  id          TEXT PRIMARY KEY,
  user_id     TEXT NOT NULL,
  name        TEXT NOT NULL,
  required    BOOLEAN NOT NULL DEFAULT FALSE,
  min_choices INTEGER NOT NULL DEFAULT 0,
  max_choices INTEGER NOT NULL DEFAULT 1,
  options     TEXT NOT NULL DEFAULT '[]',
  sort        INTEGER NOT NULL DEFAULT 0,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX ASYNC IF NOT EXISTS idx_rest_modifier_groups_user ON rest_modifier_groups (user_id, sort);

-- An item's happy_price_minor wins; otherwise percent_off applies to the listed sections.
CREATE TABLE IF NOT EXISTS rest_happy_hours (
  id           TEXT PRIMARY KEY,
  user_id      TEXT NOT NULL,
  name         TEXT NOT NULL,
  days         TEXT NOT NULL DEFAULT '[0,1,2,3,4,5,6]',
  start_min    INTEGER NOT NULL DEFAULT 0,
  end_min      INTEGER NOT NULL DEFAULT 0,
  percent_off  INTEGER NOT NULL DEFAULT 0,
  section_ids  TEXT NOT NULL DEFAULT '[]',
  active       BOOLEAN NOT NULL DEFAULT TRUE,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at   TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX ASYNC IF NOT EXISTS idx_rest_happy_hours_user ON rest_happy_hours (user_id);

-- status: pending_deposit | booked | confirmed | seated | completed | cancelled | no_show | expired
-- deposit_status: none | due | paid | refunding | refunded | forfeited | applied
CREATE TABLE IF NOT EXISTS rest_reservations (
  id                  TEXT PRIMARY KEY,
  user_id             TEXT NOT NULL,
  status              TEXT NOT NULL DEFAULT 'booked',
  source              TEXT NOT NULL DEFAULT 'staff',
  name                TEXT NOT NULL,
  email               TEXT,
  phone               TEXT,
  contact_id          TEXT,
  party               INTEGER NOT NULL,
  starts_at           TIMESTAMPTZ NOT NULL,
  ends_at             TIMESTAMPTZ NOT NULL,
  table_ids           TEXT NOT NULL DEFAULT '[]',
  note                TEXT,
  staff_note          TEXT,
  client_uuid         TEXT NOT NULL,
  pacing_key          TEXT,
  tab_id              TEXT,
  deposit_status      TEXT NOT NULL DEFAULT 'none',
  deposit_minor       BIGINT NOT NULL DEFAULT 0,
  currency            TEXT,
  deposit_invoice_id  TEXT,
  deposit_card_id     TEXT,
  hold_expires_at     TIMESTAMPTZ,
  reminder_sent_at    TIMESTAMPTZ,
  confirmed_at        TIMESTAMPTZ,
  seated_at           TIMESTAMPTZ,
  cancelled_at        TIMESTAMPTZ,
  cancel_reason       TEXT,
  created_by          TEXT,
  created_at          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at          TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX ASYNC IF NOT EXISTS uq_rest_reservations_client ON rest_reservations (user_id, client_uuid);

CREATE INDEX ASYNC IF NOT EXISTS idx_rest_reservations_start ON rest_reservations (user_id, starts_at);

CREATE INDEX ASYNC IF NOT EXISTS idx_rest_reservations_created ON rest_reservations (user_id, created_at, id);

CREATE INDEX ASYNC IF NOT EXISTS idx_rest_reservations_status ON rest_reservations (status, starts_at);

CREATE INDEX ASYNC IF NOT EXISTS idx_rest_reservations_invoice ON rest_reservations (user_id, deposit_invoice_id);

-- One row per table per 15 minutes held. The unique index is what makes double seating impossible.
CREATE TABLE IF NOT EXISTS rest_table_claims (
  id          TEXT PRIMARY KEY,
  user_id     TEXT NOT NULL,
  table_id    TEXT NOT NULL,
  bucket      BIGINT NOT NULL,
  owner_kind  TEXT NOT NULL,
  owner_id    TEXT NOT NULL,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX ASYNC IF NOT EXISTS uq_rest_table_claims ON rest_table_claims (user_id, table_id, bucket);

CREATE INDEX ASYNC IF NOT EXISTS idx_rest_table_claims_owner ON rest_table_claims (user_id, owner_id);

CREATE INDEX ASYNC IF NOT EXISTS idx_rest_table_claims_bucket ON rest_table_claims (bucket);

-- Covers already booked to arrive in a 15 minute slot (kitchen pacing).
CREATE TABLE IF NOT EXISTS rest_pacing (
  id          TEXT PRIMARY KEY,
  user_id     TEXT NOT NULL,
  slot_key    TEXT NOT NULL,
  covers      INTEGER NOT NULL DEFAULT 0,
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX ASYNC IF NOT EXISTS uq_rest_pacing ON rest_pacing (user_id, slot_key);

-- status: waiting | ready | seated | left
CREATE TABLE IF NOT EXISTS rest_waitlist (
  id             TEXT PRIMARY KEY,
  user_id        TEXT NOT NULL,
  name           TEXT NOT NULL,
  phone          TEXT,
  party          INTEGER NOT NULL,
  quoted_min     INTEGER NOT NULL DEFAULT 0,
  note           TEXT,
  status         TEXT NOT NULL DEFAULT 'waiting',
  notified_at    TIMESTAMPTZ,
  seated_at      TIMESTAMPTZ,
  tab_id         TEXT,
  created_by     TEXT,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at     TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX ASYNC IF NOT EXISTS idx_rest_waitlist_user ON rest_waitlist (user_id, status, created_at);

-- kind: dine_in | takeaway | delivery; status: open | closed | merged | void
CREATE TABLE IF NOT EXISTS rest_tabs (
  id                  TEXT PRIMARY KEY,
  user_id             TEXT NOT NULL,
  number              TEXT NOT NULL,
  kind                TEXT NOT NULL DEFAULT 'dine_in',
  status              TEXT NOT NULL DEFAULT 'open',
  version             INTEGER NOT NULL DEFAULT 1,
  table_ids           TEXT NOT NULL DEFAULT '[]',
  covers              INTEGER NOT NULL DEFAULT 1,
  register_id         TEXT,
  currency            TEXT NOT NULL,
  contact_id          TEXT,
  reservation_id      TEXT,
  customer_name       TEXT,
  customer_phone      TEXT,
  customer_address    TEXT,
  promised_at         TIMESTAMPTZ,
  delivery_fee_minor  BIGINT NOT NULL DEFAULT 0,
  fulfil_status       TEXT,
  note                TEXT,
  merged_into         TEXT,
  client_uuid         TEXT NOT NULL,
  opened_by           TEXT,
  opened_at           TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  bill_at             TIMESTAMPTZ,
  closed_at           TIMESTAMPTZ,
  created_at          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at          TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX ASYNC IF NOT EXISTS uq_rest_tabs_client ON rest_tabs (user_id, client_uuid);

CREATE INDEX ASYNC IF NOT EXISTS idx_rest_tabs_status ON rest_tabs (user_id, status, opened_at);

CREATE INDEX ASYNC IF NOT EXISTS idx_rest_tabs_created ON rest_tabs (user_id, created_at, id);

-- status: held | fired | ready | served | void
CREATE TABLE IF NOT EXISTS rest_tab_items (
  id            TEXT PRIMARY KEY,
  user_id       TEXT NOT NULL,
  tab_id        TEXT NOT NULL,
  item_id       TEXT,
  product_id    TEXT,
  name          TEXT NOT NULL,
  qty           INTEGER NOT NULL,
  list_minor    BIGINT NOT NULL DEFAULT 0,
  unit_minor    BIGINT NOT NULL DEFAULT 0,
  modifiers     TEXT NOT NULL DEFAULT '[]',
  seat          INTEGER,
  course        INTEGER NOT NULL DEFAULT 1,
  station_id    TEXT,
  status        TEXT NOT NULL DEFAULT 'held',
  ticket_id     TEXT,
  bill_id       TEXT,
  note          TEXT,
  source        TEXT NOT NULL DEFAULT 'staff',
  client_key    TEXT,
  void_reason   TEXT,
  voided_by     TEXT,
  voided_at     TIMESTAMPTZ,
  fired_at      TIMESTAMPTZ,
  ready_at      TIMESTAMPTZ,
  created_by    TEXT,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at    TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX ASYNC IF NOT EXISTS uq_rest_tab_items_client ON rest_tab_items (user_id, client_key);

CREATE INDEX ASYNC IF NOT EXISTS idx_rest_tab_items_tab ON rest_tab_items (user_id, tab_id);

CREATE INDEX ASYNC IF NOT EXISTS idx_rest_tab_items_ticket ON rest_tab_items (user_id, ticket_id);

CREATE INDEX ASYNC IF NOT EXISTS idx_rest_tab_items_bill ON rest_tab_items (user_id, bill_id);

-- A bill is paid by exactly one POS sale: the bill id is the sale's client_uuid. status: open | paying | paid | void
CREATE TABLE IF NOT EXISTS rest_bills (
  id           TEXT PRIMARY KEY,
  user_id      TEXT NOT NULL,
  tab_id       TEXT NOT NULL,
  label        TEXT NOT NULL,
  seat         INTEGER,
  parts        INTEGER NOT NULL DEFAULT 1,
  status       TEXT NOT NULL DEFAULT 'open',
  sale_id      TEXT,
  total_minor  BIGINT NOT NULL DEFAULT 0,
  tip_minor    BIGINT NOT NULL DEFAULT 0,
  currency     TEXT NOT NULL,
  paying_at    TIMESTAMPTZ,
  paid_at      TIMESTAMPTZ,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at   TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX ASYNC IF NOT EXISTS idx_rest_bills_tab ON rest_bills (user_id, tab_id);

CREATE INDEX ASYNC IF NOT EXISTS idx_rest_bills_paid ON rest_bills (user_id, paid_at);

-- Orders guests place from the table QR code. lines JSON keeps the server price at the time. status: pending | accepting | accepted | rejected
CREATE TABLE IF NOT EXISTS rest_guest_orders (
  id           TEXT PRIMARY KEY,
  user_id      TEXT NOT NULL,
  table_id     TEXT NOT NULL,
  tab_id       TEXT,
  status       TEXT NOT NULL DEFAULT 'pending',
  guest_name   TEXT,
  note         TEXT,
  lines        TEXT NOT NULL DEFAULT '[]',
  total_minor  BIGINT NOT NULL DEFAULT 0,
  currency     TEXT NOT NULL,
  client_uuid  TEXT NOT NULL,
  decided_by   TEXT,
  decided_at   TIMESTAMPTZ,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at   TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX ASYNC IF NOT EXISTS uq_rest_guest_orders_client ON rest_guest_orders (user_id, client_uuid);

CREATE INDEX ASYNC IF NOT EXISTS idx_rest_guest_orders_status ON rest_guest_orders (user_id, status, created_at);

-- status: open | done
CREATE TABLE IF NOT EXISTS rest_tickets (
  id          TEXT PRIMARY KEY,
  user_id     TEXT NOT NULL,
  tab_id      TEXT NOT NULL,
  station_id  TEXT,
  course      INTEGER NOT NULL DEFAULT 1,
  status      TEXT NOT NULL DEFAULT 'open',
  recalls     INTEGER NOT NULL DEFAULT 0,
  fired_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  bumped_at   TIMESTAMPTZ,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX ASYNC IF NOT EXISTS idx_rest_tickets_status ON rest_tickets (user_id, status, fired_at);

CREATE INDEX ASYNC IF NOT EXISTS idx_rest_tickets_tab ON rest_tickets (user_id, tab_id);

-- Kitchen screens. The link token lives hashed in share_tokens (kind kitchen); pin_hash is scrypt.
CREATE TABLE IF NOT EXISTS rest_kitchen_links (
  id           TEXT PRIMARY KEY,
  user_id      TEXT NOT NULL,
  name         TEXT NOT NULL,
  station_ids  TEXT NOT NULL DEFAULT '[]',
  pin_hash     TEXT,
  pin_failed   INTEGER NOT NULL DEFAULT 0,
  locked_until TIMESTAMPTZ,
  revoked_at   TIMESTAMPTZ,
  created_by   TEXT,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at   TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX ASYNC IF NOT EXISTS idx_rest_kitchen_links_user ON rest_kitchen_links (user_id);


-- ==== PHASE 14: property ====
-- Property, rentals and stays (Phase 14). Aurora DSQL compatible: no foreign keys, TEXT ids, JSON as TEXT, money in minor units.

CREATE TABLE IF NOT EXISTS prop_properties (
  id                      TEXT PRIMARY KEY,
  user_id                 TEXT NOT NULL,
  name                    TEXT NOT NULL,
  kind                    TEXT NOT NULL DEFAULT 'residential',
  address                 TEXT,
  description             TEXT,
  amenities               TEXT,
  currency                TEXT NOT NULL DEFAULT 'USD',
  timezone                TEXT NOT NULL DEFAULT 'UTC',
  mgmt_fee_bp             INTEGER NOT NULL DEFAULT 0,
  maintenance_limit_minor BIGINT NOT NULL DEFAULT 0,
  status                  TEXT NOT NULL DEFAULT 'active',
  owners_version          INTEGER NOT NULL DEFAULT 0,
  created_by              TEXT,
  created_at              TIMESTAMPTZ DEFAULT NOW(),
  updated_at              TIMESTAMPTZ DEFAULT NOW()
);

CREATE INDEX ASYNC IF NOT EXISTS idx_prop_properties_user ON prop_properties (user_id, status, created_at);

CREATE TABLE IF NOT EXISTS prop_units (
  id                   TEXT PRIMARY KEY,
  user_id              TEXT NOT NULL,
  property_id          TEXT NOT NULL,
  name                 TEXT NOT NULL,
  slug                 TEXT NOT NULL,
  kind                 TEXT NOT NULL DEFAULT 'apartment',
  bedrooms             INTEGER NOT NULL DEFAULT 0,
  bathrooms            INTEGER NOT NULL DEFAULT 0,
  size_sqm             INTEGER,
  max_guests           INTEGER NOT NULL DEFAULT 2,
  amenities            TEXT,
  description          TEXT,
  currency             TEXT NOT NULL DEFAULT 'USD',
  rent_minor           BIGINT NOT NULL DEFAULT 0,
  deposit_minor        BIGINT NOT NULL DEFAULT 0,
  listed               BOOLEAN NOT NULL DEFAULT FALSE,
  available_from       DATE,
  stays_enabled        BOOLEAN NOT NULL DEFAULT FALSE,
  nightly_minor        BIGINT NOT NULL DEFAULT 0,
  weekend_minor        BIGINT NOT NULL DEFAULT 0,
  cleaning_minor       BIGINT NOT NULL DEFAULT 0,
  stay_tax_bp          INTEGER NOT NULL DEFAULT 0,
  guest_levy_minor     BIGINT NOT NULL DEFAULT 0,
  min_nights           INTEGER NOT NULL DEFAULT 1,
  max_nights           INTEGER NOT NULL DEFAULT 30,
  length_rules         TEXT,
  cancellation_policy  TEXT NOT NULL DEFAULT 'moderate',
  checkin_time         TEXT NOT NULL DEFAULT '15:00',
  checkout_time        TEXT NOT NULL DEFAULT '11:00',
  checkin_instructions TEXT,
  ics_token_hash       TEXT,
  occupancy_version    INTEGER NOT NULL DEFAULT 0,
  status               TEXT NOT NULL DEFAULT 'active',
  created_at           TIMESTAMPTZ DEFAULT NOW(),
  updated_at           TIMESTAMPTZ DEFAULT NOW()
);

CREATE UNIQUE INDEX ASYNC IF NOT EXISTS uq_prop_units_slug ON prop_units (user_id, slug);

CREATE INDEX ASYNC IF NOT EXISTS idx_prop_units_property ON prop_units (user_id, property_id);

CREATE INDEX ASYNC IF NOT EXISTS idx_prop_units_ics ON prop_units (ics_token_hash);

CREATE TABLE IF NOT EXISTS prop_owners (
  id          TEXT PRIMARY KEY,
  user_id     TEXT NOT NULL,
  contact_id  TEXT,
  name        TEXT NOT NULL,
  email       TEXT,
  phone       TEXT,
  notes       TEXT,
  archived_at TIMESTAMPTZ,
  created_at  TIMESTAMPTZ DEFAULT NOW(),
  updated_at  TIMESTAMPTZ DEFAULT NOW()
);

CREATE INDEX ASYNC IF NOT EXISTS idx_prop_owners_user ON prop_owners (user_id, created_at);

CREATE TABLE IF NOT EXISTS prop_ownerships (
  id          TEXT PRIMARY KEY,
  user_id     TEXT NOT NULL,
  property_id TEXT NOT NULL,
  owner_id    TEXT NOT NULL,
  share_bp    INTEGER NOT NULL,
  created_at  TIMESTAMPTZ DEFAULT NOW()
);

CREATE UNIQUE INDEX ASYNC IF NOT EXISTS uq_prop_ownerships ON prop_ownerships (user_id, property_id, owner_id);

CREATE TABLE IF NOT EXISTS prop_applications (
  id              TEXT PRIMARY KEY,
  user_id         TEXT NOT NULL,
  unit_id         TEXT NOT NULL,
  kind            TEXT NOT NULL DEFAULT 'enquiry',
  status          TEXT NOT NULL DEFAULT 'new',
  contact_id      TEXT,
  full_name       TEXT NOT NULL,
  email           TEXT NOT NULL,
  phone           TEXT,
  message         TEXT,
  move_in_date    DATE,
  household_size  INTEGER,
  employment      TEXT,
  income_minor    BIGINT,
  consent_text    TEXT,
  consent_at      TIMESTAMPTZ,
  decided_by      TEXT,
  decided_at      TIMESTAMPTZ,
  decision_reason TEXT,
  lease_id        TEXT,
  created_at      TIMESTAMPTZ DEFAULT NOW(),
  updated_at      TIMESTAMPTZ DEFAULT NOW()
);

CREATE INDEX ASYNC IF NOT EXISTS idx_prop_applications_user ON prop_applications (user_id, status, created_at);

CREATE INDEX ASYNC IF NOT EXISTS idx_prop_applications_unit ON prop_applications (user_id, unit_id);

CREATE TABLE IF NOT EXISTS prop_leases (
  id               TEXT PRIMARY KEY,
  user_id          TEXT NOT NULL,
  number           TEXT NOT NULL,
  property_id      TEXT NOT NULL,
  unit_id          TEXT NOT NULL,
  contact_id       TEXT NOT NULL,
  application_id   TEXT,
  status           TEXT NOT NULL DEFAULT 'draft',
  start_date       DATE NOT NULL,
  end_date         DATE,
  frequency        TEXT NOT NULL DEFAULT 'monthly',
  rent_day         INTEGER NOT NULL DEFAULT 1,
  rent_minor       BIGINT NOT NULL,
  deposit_minor    BIGINT NOT NULL DEFAULT 0,
  currency         TEXT NOT NULL,
  late_fee_kind    TEXT NOT NULL DEFAULT 'none',
  late_fee_minor   BIGINT NOT NULL DEFAULT 0,
  late_fee_bp      INTEGER NOT NULL DEFAULT 0,
  late_grace_days  INTEGER NOT NULL DEFAULT 5,
  notice_days      INTEGER NOT NULL DEFAULT 30,
  notice_by        TEXT,
  notice_given_on  DATE,
  auto_send        BOOLEAN NOT NULL DEFAULT TRUE,
  contract_id      TEXT,
  renewed_from_id  TEXT,
  renewal_reminded_at TIMESTAMPTZ,
  billed_through   DATE,
  notes            TEXT,
  activated_at     TIMESTAMPTZ,
  ended_at         TIMESTAMPTZ,
  created_by       TEXT,
  created_at       TIMESTAMPTZ DEFAULT NOW(),
  updated_at       TIMESTAMPTZ DEFAULT NOW()
);

CREATE INDEX ASYNC IF NOT EXISTS idx_prop_leases_user ON prop_leases (user_id, status, created_at);

CREATE INDEX ASYNC IF NOT EXISTS idx_prop_leases_unit ON prop_leases (user_id, unit_id, status);

CREATE INDEX ASYNC IF NOT EXISTS idx_prop_leases_contact ON prop_leases (user_id, contact_id);

CREATE INDEX ASYNC IF NOT EXISTS idx_prop_leases_status ON prop_leases (status, end_date);

CREATE TABLE IF NOT EXISTS prop_inspections (
  id               TEXT PRIMARY KEY,
  user_id          TEXT NOT NULL,
  unit_id          TEXT NOT NULL,
  lease_id         TEXT,
  kind             TEXT NOT NULL,
  status           TEXT NOT NULL DEFAULT 'draft',
  scheduled_on     DATE,
  items            TEXT,
  notes            TEXT,
  staff_signature  TEXT,
  tenant_signature TEXT,
  completed_at     TIMESTAMPTZ,
  created_by       TEXT,
  created_at       TIMESTAMPTZ DEFAULT NOW(),
  updated_at       TIMESTAMPTZ DEFAULT NOW()
);

CREATE INDEX ASYNC IF NOT EXISTS idx_prop_inspections_unit ON prop_inspections (user_id, unit_id, created_at);

CREATE INDEX ASYNC IF NOT EXISTS idx_prop_inspections_lease ON prop_inspections (user_id, lease_id);

CREATE TABLE IF NOT EXISTS prop_charges (
  id               TEXT PRIMARY KEY,
  user_id          TEXT NOT NULL,
  lease_id         TEXT NOT NULL,
  property_id      TEXT NOT NULL,
  unit_id          TEXT NOT NULL,
  contact_id       TEXT NOT NULL,
  kind             TEXT NOT NULL,
  period_key       TEXT NOT NULL,
  period_start     DATE,
  period_end       DATE,
  due_date         DATE NOT NULL,
  description      TEXT,
  amount_minor     BIGINT NOT NULL,
  currency         TEXT NOT NULL,
  status           TEXT NOT NULL DEFAULT 'scheduled',
  invoice_id       TEXT,
  source_charge_id TEXT,
  late_fee_checked_at TIMESTAMPTZ,
  created_at       TIMESTAMPTZ DEFAULT NOW(),
  updated_at       TIMESTAMPTZ DEFAULT NOW()
);

CREATE UNIQUE INDEX ASYNC IF NOT EXISTS uq_prop_charges_period ON prop_charges (user_id, lease_id, kind, period_key);

CREATE INDEX ASYNC IF NOT EXISTS idx_prop_charges_due ON prop_charges (user_id, status, due_date);

CREATE INDEX ASYNC IF NOT EXISTS idx_prop_charges_invoice ON prop_charges (invoice_id);

CREATE INDEX ASYNC IF NOT EXISTS idx_prop_charges_sweep ON prop_charges (status, due_date);

CREATE TABLE IF NOT EXISTS prop_deposits (
  id             TEXT PRIMARY KEY,
  user_id        TEXT NOT NULL,
  ref_kind       TEXT NOT NULL,
  ref_id         TEXT NOT NULL,
  contact_id     TEXT,
  currency       TEXT NOT NULL,
  required_minor BIGINT NOT NULL,
  received_minor BIGINT NOT NULL DEFAULT 0,
  released_minor BIGINT NOT NULL DEFAULT 0,
  invoice_id     TEXT,
  created_at     TIMESTAMPTZ DEFAULT NOW(),
  updated_at     TIMESTAMPTZ DEFAULT NOW()
);

CREATE UNIQUE INDEX ASYNC IF NOT EXISTS uq_prop_deposits_ref ON prop_deposits (user_id, ref_kind, ref_id);

CREATE INDEX ASYNC IF NOT EXISTS idx_prop_deposits_invoice ON prop_deposits (invoice_id);

CREATE TABLE IF NOT EXISTS prop_deposit_entries (
  id           TEXT PRIMARY KEY,
  user_id      TEXT NOT NULL,
  deposit_id   TEXT NOT NULL,
  kind         TEXT NOT NULL,
  status       TEXT NOT NULL DEFAULT 'pending',
  amount_minor BIGINT NOT NULL,
  currency     TEXT NOT NULL,
  method       TEXT NOT NULL,
  reference    TEXT,
  invoice_id   TEXT,
  note         TEXT,
  created_by   TEXT,
  created_at   TIMESTAMPTZ DEFAULT NOW(),
  updated_at   TIMESTAMPTZ DEFAULT NOW()
);

CREATE INDEX ASYNC IF NOT EXISTS idx_prop_deposit_entries ON prop_deposit_entries (user_id, deposit_id, created_at);

CREATE INDEX ASYNC IF NOT EXISTS idx_prop_deposit_entries_updated ON prop_deposit_entries (user_id, updated_at);

CREATE TABLE IF NOT EXISTS prop_owner_statements (
  id              TEXT PRIMARY KEY,
  user_id         TEXT NOT NULL,
  owner_id        TEXT NOT NULL,
  property_id     TEXT NOT NULL,
  period_key      TEXT NOT NULL,
  currency        TEXT NOT NULL,
  share_bp        INTEGER NOT NULL,
  collected_minor BIGINT NOT NULL DEFAULT 0,
  fee_minor       BIGINT NOT NULL DEFAULT 0,
  costs_minor     BIGINT NOT NULL DEFAULT 0,
  net_minor       BIGINT NOT NULL DEFAULT 0,
  opening_minor   BIGINT NOT NULL DEFAULT 0,
  payable_minor   BIGINT NOT NULL DEFAULT 0,
  lines           TEXT,
  status          TEXT NOT NULL DEFAULT 'final',
  created_by      TEXT,
  created_at      TIMESTAMPTZ DEFAULT NOW(),
  updated_at      TIMESTAMPTZ DEFAULT NOW()
);

CREATE UNIQUE INDEX ASYNC IF NOT EXISTS uq_prop_owner_statements ON prop_owner_statements (user_id, owner_id, property_id, period_key);

CREATE INDEX ASYNC IF NOT EXISTS idx_prop_owner_statements_user ON prop_owner_statements (user_id, updated_at);

CREATE TABLE IF NOT EXISTS prop_payouts (
  id           TEXT PRIMARY KEY,
  user_id      TEXT NOT NULL,
  statement_id TEXT NOT NULL,
  owner_id     TEXT NOT NULL,
  amount_minor BIGINT NOT NULL,
  currency     TEXT NOT NULL,
  method       TEXT NOT NULL,
  reference    TEXT,
  paid_on      DATE NOT NULL,
  created_by   TEXT,
  created_at   TIMESTAMPTZ DEFAULT NOW()
);

CREATE UNIQUE INDEX ASYNC IF NOT EXISTS uq_prop_payouts_statement ON prop_payouts (statement_id);

CREATE INDEX ASYNC IF NOT EXISTS idx_prop_payouts_user ON prop_payouts (user_id, created_at);

CREATE TABLE IF NOT EXISTS prop_maintenance (
  id              TEXT PRIMARY KEY,
  user_id         TEXT NOT NULL,
  property_id     TEXT NOT NULL,
  unit_id         TEXT,
  lease_id        TEXT,
  contact_id      TEXT,
  title           TEXT NOT NULL,
  description     TEXT,
  category        TEXT NOT NULL DEFAULT 'general',
  priority        TEXT NOT NULL DEFAULT 'normal',
  status          TEXT NOT NULL DEFAULT 'new',
  source          TEXT NOT NULL DEFAULT 'staff',
  ticket_id       TEXT,
  job_id          TEXT,
  supplier_id     TEXT,
  staff_id        TEXT,
  estimate_minor  BIGINT NOT NULL DEFAULT 0,
  approved_minor  BIGINT NOT NULL DEFAULT 0,
  approval_status TEXT NOT NULL DEFAULT 'not_required',
  approval_by     TEXT,
  approval_at     TIMESTAMPTZ,
  cost_minor      BIGINT NOT NULL DEFAULT 0,
  currency        TEXT NOT NULL,
  bill_to         TEXT NOT NULL DEFAULT 'owner',
  expense_id      TEXT,
  charge_id       TEXT,
  completed_at    TIMESTAMPTZ,
  created_by      TEXT,
  created_at      TIMESTAMPTZ DEFAULT NOW(),
  updated_at      TIMESTAMPTZ DEFAULT NOW()
);

CREATE INDEX ASYNC IF NOT EXISTS idx_prop_maintenance_user ON prop_maintenance (user_id, status, created_at);

CREATE INDEX ASYNC IF NOT EXISTS idx_prop_maintenance_property ON prop_maintenance (user_id, property_id, completed_at);

CREATE INDEX ASYNC IF NOT EXISTS idx_prop_maintenance_contact ON prop_maintenance (user_id, contact_id);

CREATE TABLE IF NOT EXISTS prop_rate_rules (
  id            TEXT PRIMARY KEY,
  user_id       TEXT NOT NULL,
  unit_id       TEXT NOT NULL,
  name          TEXT NOT NULL,
  starts_on     DATE NOT NULL,
  ends_on       DATE NOT NULL,
  nightly_minor BIGINT NOT NULL,
  weekend_minor BIGINT,
  min_nights    INTEGER,
  created_at    TIMESTAMPTZ DEFAULT NOW()
);

CREATE INDEX ASYNC IF NOT EXISTS idx_prop_rate_rules_unit ON prop_rate_rules (user_id, unit_id, starts_on);

CREATE TABLE IF NOT EXISTS prop_stays (
  id                   TEXT PRIMARY KEY,
  user_id              TEXT NOT NULL,
  code                 TEXT NOT NULL,
  property_id          TEXT NOT NULL,
  unit_id              TEXT NOT NULL,
  contact_id           TEXT,
  status               TEXT NOT NULL,
  source               TEXT NOT NULL DEFAULT 'direct',
  guest_name           TEXT NOT NULL,
  guest_email          TEXT NOT NULL,
  guest_phone          TEXT,
  guests               INTEGER NOT NULL DEFAULT 1,
  check_in             DATE NOT NULL,
  check_out            DATE NOT NULL,
  nights               INTEGER NOT NULL,
  quote                TEXT,
  currency             TEXT NOT NULL,
  total_minor          BIGINT NOT NULL,
  invoice_id           TEXT,
  policy               TEXT NOT NULL,
  notes                TEXT,
  hold_expires_at      TIMESTAMPTZ,
  confirmed_at         TIMESTAMPTZ,
  checked_in_at        TIMESTAMPTZ,
  checked_out_at       TIMESTAMPTZ,
  cancelled_at         TIMESTAMPTZ,
  refund_minor         BIGINT NOT NULL DEFAULT 0,
  refund_status        TEXT,
  instructions_sent_at TIMESTAMPTZ,
  created_at           TIMESTAMPTZ DEFAULT NOW(),
  updated_at           TIMESTAMPTZ DEFAULT NOW()
);

CREATE UNIQUE INDEX ASYNC IF NOT EXISTS uq_prop_stays_code ON prop_stays (user_id, code);

CREATE INDEX ASYNC IF NOT EXISTS idx_prop_stays_user ON prop_stays (user_id, status, check_in);

CREATE INDEX ASYNC IF NOT EXISTS idx_prop_stays_unit ON prop_stays (user_id, unit_id, check_in);

CREATE INDEX ASYNC IF NOT EXISTS idx_prop_stays_invoice ON prop_stays (invoice_id);

CREATE INDEX ASYNC IF NOT EXISTS idx_prop_stays_hold ON prop_stays (status, hold_expires_at);

CREATE TABLE IF NOT EXISTS prop_stay_nights (
  id         TEXT PRIMARY KEY,
  user_id    TEXT NOT NULL,
  unit_id    TEXT NOT NULL,
  night      DATE NOT NULL,
  stay_id    TEXT NOT NULL,
  created_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE UNIQUE INDEX ASYNC IF NOT EXISTS uq_prop_stay_nights ON prop_stay_nights (unit_id, night);

CREATE INDEX ASYNC IF NOT EXISTS idx_prop_stay_nights_stay ON prop_stay_nights (user_id, stay_id);

CREATE TABLE IF NOT EXISTS prop_stay_guests (
  id              TEXT PRIMARY KEY,
  user_id         TEXT NOT NULL,
  stay_id         TEXT NOT NULL,
  full_name       TEXT NOT NULL,
  nationality     TEXT,
  date_of_birth   DATE,
  document_type   TEXT,
  document_last4  TEXT,
  is_lead         BOOLEAN NOT NULL DEFAULT FALSE,
  created_at      TIMESTAMPTZ DEFAULT NOW()
);

CREATE INDEX ASYNC IF NOT EXISTS idx_prop_stay_guests ON prop_stay_guests (user_id, stay_id);

CREATE TABLE IF NOT EXISTS prop_ics_feeds (
  id             TEXT PRIMARY KEY,
  user_id        TEXT NOT NULL,
  unit_id        TEXT NOT NULL,
  name           TEXT NOT NULL,
  url_enc        TEXT NOT NULL,
  url_host       TEXT NOT NULL,
  active         BOOLEAN NOT NULL DEFAULT TRUE,
  last_synced_at TIMESTAMPTZ,
  last_error     TEXT,
  created_at     TIMESTAMPTZ DEFAULT NOW()
);

CREATE INDEX ASYNC IF NOT EXISTS idx_prop_ics_feeds_unit ON prop_ics_feeds (user_id, unit_id);

CREATE INDEX ASYNC IF NOT EXISTS idx_prop_ics_feeds_due ON prop_ics_feeds (active, last_synced_at);

CREATE TABLE IF NOT EXISTS prop_blocks (
  id         TEXT PRIMARY KEY,
  user_id    TEXT NOT NULL,
  unit_id    TEXT NOT NULL,
  feed_id    TEXT,
  reason     TEXT NOT NULL,
  summary    TEXT,
  starts_on  DATE NOT NULL,
  ends_on    DATE NOT NULL,
  created_by TEXT,
  created_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE INDEX ASYNC IF NOT EXISTS idx_prop_blocks_unit ON prop_blocks (user_id, unit_id, starts_on);

CREATE INDEX ASYNC IF NOT EXISTS idx_prop_blocks_feed ON prop_blocks (user_id, feed_id);

CREATE TABLE IF NOT EXISTS prop_housekeeping (
  id           TEXT PRIMARY KEY,
  user_id      TEXT NOT NULL,
  unit_id      TEXT NOT NULL,
  stay_id      TEXT,
  dedupe_key   TEXT NOT NULL,
  due_on       DATE NOT NULL,
  status       TEXT NOT NULL DEFAULT 'todo',
  staff_id     TEXT,
  notes        TEXT,
  completed_at TIMESTAMPTZ,
  created_at   TIMESTAMPTZ DEFAULT NOW(),
  updated_at   TIMESTAMPTZ DEFAULT NOW()
);

CREATE UNIQUE INDEX ASYNC IF NOT EXISTS uq_prop_housekeeping ON prop_housekeeping (user_id, dedupe_key);

CREATE INDEX ASYNC IF NOT EXISTS idx_prop_housekeeping_due ON prop_housekeeping (user_id, status, due_on);

CREATE TABLE IF NOT EXISTS hire_items (
  id               TEXT PRIMARY KEY,
  user_id          TEXT NOT NULL,
  kind             TEXT NOT NULL DEFAULT 'equipment',
  name             TEXT NOT NULL,
  registration     TEXT,
  description      TEXT,
  product_id       TEXT,
  qty              INTEGER NOT NULL DEFAULT 1,
  currency         TEXT NOT NULL,
  hourly_minor     BIGINT NOT NULL DEFAULT 0,
  daily_minor      BIGINT NOT NULL DEFAULT 0,
  deposit_minor    BIGINT NOT NULL DEFAULT 0,
  tax_bp           INTEGER NOT NULL DEFAULT 0,
  usage_unit       TEXT,
  included_per_day INTEGER NOT NULL DEFAULT 0,
  overage_minor    BIGINT NOT NULL DEFAULT 0,
  late_hourly_minor BIGINT NOT NULL DEFAULT 0,
  buffer_minutes   INTEGER NOT NULL DEFAULT 0,
  current_reading  BIGINT NOT NULL DEFAULT 0,
  version          INTEGER NOT NULL DEFAULT 0,
  status           TEXT NOT NULL DEFAULT 'active',
  created_at       TIMESTAMPTZ DEFAULT NOW(),
  updated_at       TIMESTAMPTZ DEFAULT NOW()
);

CREATE INDEX ASYNC IF NOT EXISTS idx_hire_items_user ON hire_items (user_id, status, created_at);

CREATE UNIQUE INDEX ASYNC IF NOT EXISTS uq_hire_items_product ON hire_items (user_id, product_id);

CREATE TABLE IF NOT EXISTS hire_bookings (
  id               TEXT PRIMARY KEY,
  user_id          TEXT NOT NULL,
  number           TEXT NOT NULL,
  item_id          TEXT NOT NULL,
  qty              INTEGER NOT NULL DEFAULT 1,
  contact_id       TEXT,
  customer_name    TEXT NOT NULL,
  customer_email   TEXT,
  customer_phone   TEXT,
  status           TEXT NOT NULL DEFAULT 'reserved',
  starts_at        TIMESTAMPTZ NOT NULL,
  ends_at          TIMESTAMPTZ NOT NULL,
  quote            TEXT,
  currency         TEXT NOT NULL,
  total_minor      BIGINT NOT NULL DEFAULT 0,
  invoice_id       TEXT,
  final_invoice_id TEXT,
  deposit_id       TEXT,
  checkout_id      TEXT,
  out_at           TIMESTAMPTZ,
  out_reading      BIGINT,
  out_condition    TEXT,
  in_at            TIMESTAMPTZ,
  in_reading       BIGINT,
  in_condition     TEXT,
  extra_minor      BIGINT NOT NULL DEFAULT 0,
  damage_minor     BIGINT NOT NULL DEFAULT 0,
  notes            TEXT,
  created_by       TEXT,
  created_at       TIMESTAMPTZ DEFAULT NOW(),
  updated_at       TIMESTAMPTZ DEFAULT NOW()
);

CREATE INDEX ASYNC IF NOT EXISTS idx_hire_bookings_user ON hire_bookings (user_id, status, starts_at);

CREATE INDEX ASYNC IF NOT EXISTS idx_hire_bookings_item ON hire_bookings (user_id, item_id, starts_at);

CREATE INDEX ASYNC IF NOT EXISTS idx_hire_bookings_contact ON hire_bookings (user_id, contact_id);


-- ==== PHASE 14: security ====
-- Phase 14, security: account security, time clock and bank feeds, money and access review findings.

-- Account security: two step sign in, sessions and devices, step up, org policy. In the account_* tables user_id is the
-- person's own auth id (never an org); org_security_policies and two_step_reset_requests key on the org data id.

-- Mirror of the person's second factor plus the shared guess counter for codes.
CREATE TABLE IF NOT EXISTS account_security (
  user_id              TEXT PRIMARY KEY,
  two_step_enabled_at  TIMESTAMPTZ,
  failed_count         INTEGER NOT NULL DEFAULT 0,
  window_start         TIMESTAMPTZ,
  updated_at           TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS account_recovery_codes (
  id          TEXT PRIMARY KEY,
  user_id     TEXT NOT NULL,
  code_hash   TEXT NOT NULL,
  used_at     TIMESTAMPTZ,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX ASYNC IF NOT EXISTS uq_account_recovery_codes ON account_recovery_codes (user_id, code_hash);

-- One row per sign in. session_id is the auth provider's session id (an id, not a credential).
CREATE TABLE IF NOT EXISTS account_sessions (
  session_id      TEXT PRIMARY KEY,
  user_id         TEXT NOT NULL,
  device_id       TEXT,
  label           TEXT,
  ip_prefix       TEXT,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  last_seen_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  revoked_at      TIMESTAMPTZ,
  recovery_until  TIMESTAMPTZ,
  step_up_until   TIMESTAMPTZ
);

CREATE INDEX ASYNC IF NOT EXISTS idx_account_sessions_user ON account_sessions (user_id, last_seen_at);

-- Devices this person has signed in from. id = hash(user, device cookie).
CREATE TABLE IF NOT EXISTS account_devices (
  id             TEXT PRIMARY KEY,
  user_id        TEXT NOT NULL,
  label          TEXT,
  first_seen_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  last_seen_at   TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX ASYNC IF NOT EXISTS idx_account_devices_user ON account_devices (user_id);

-- Emailed confirmation codes (hash only), one live code per session.
CREATE TABLE IF NOT EXISTS account_step_up_codes (
  session_id  TEXT PRIMARY KEY,
  user_id     TEXT NOT NULL,
  code_hash   TEXT NOT NULL,
  attempts    INTEGER NOT NULL DEFAULT 0,
  expires_at  TIMESTAMPTZ NOT NULL,
  used_at     TIMESTAMPTZ,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS org_security_policies (
  user_id           TEXT PRIMARY KEY,
  require_two_step  BOOLEAN NOT NULL DEFAULT FALSE,
  grace_until       TIMESTAMPTZ,
  accept_sso        BOOLEAN NOT NULL DEFAULT FALSE,
  updated_by        TEXT,
  updated_at        TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- A person who lost their second factor asks one workspace for help after proving the first factor.
CREATE TABLE IF NOT EXISTS two_step_reset_requests (
  id              TEXT PRIMARY KEY,
  user_id         TEXT NOT NULL,
  member_user_id  TEXT NOT NULL,
  member_email    TEXT,
  status          TEXT NOT NULL DEFAULT 'pending',
  expires_at      TIMESTAMPTZ NOT NULL,
  decided_by      TEXT,
  decided_at      TIMESTAMPTZ,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX ASYNC IF NOT EXISTS idx_two_step_reset_requests_org ON two_step_reset_requests (user_id, status);

CREATE INDEX ASYNC IF NOT EXISTS idx_two_step_reset_requests_member ON two_step_reset_requests (member_user_id, status);

-- Time clock, pay runs and bank feeds. DSQL rules: no FKs, no triggers, JSON as TEXT, CREATE INDEX ASYNC, no DEFAULT on ADD COLUMN.

-- One row per org: how people may clock in. `pay_seq` is bumped inside pay run approval so two overlapping runs cannot both be approved.
CREATE TABLE IF NOT EXISTS time_clock_settings (
  user_id            TEXT PRIMARY KEY,
  crew_pin_required  BOOLEAN NOT NULL DEFAULT FALSE,
  location_mode      TEXT NOT NULL DEFAULT 'off',        -- off|flag|require
  location_notice    TEXT,
  sites              TEXT NOT NULL DEFAULT '[]',         -- JSON [{label, lat, lng, radius_m}]
  paid_breaks        BOOLEAN NOT NULL DEFAULT FALSE,
  max_shift_hours    INTEGER NOT NULL DEFAULT 16,
  pay_seq            BIGINT NOT NULL DEFAULT 0,
  updated_at         TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Shared clock-in devices. Only the sha256 of the link token is stored.
CREATE TABLE IF NOT EXISTS time_clock_kiosks (
  id            TEXT PRIMARY KEY,
  user_id       TEXT NOT NULL,
  name          TEXT NOT NULL,
  site_label    TEXT,
  token_hash    TEXT NOT NULL,
  created_by    TEXT,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  last_seen_at  TIMESTAMPTZ,
  revoked_at    TIMESTAMPTZ
);

CREATE UNIQUE INDEX ASYNC IF NOT EXISTS uq_time_clock_kiosks_token ON time_clock_kiosks (token_hash);

CREATE INDEX ASYNC IF NOT EXISTS idx_time_clock_kiosks_user ON time_clock_kiosks (user_id, created_at);

-- Clock PINs (salted scrypt). id = staff profile id.
CREATE TABLE IF NOT EXISTS time_clock_pins (
  id            TEXT PRIMARY KEY,
  user_id       TEXT NOT NULL,
  pin_hash      TEXT NOT NULL,
  failed        INTEGER NOT NULL DEFAULT 0,
  locked_until  TIMESTAMPTZ,
  set_by        TEXT,
  updated_at    TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX ASYNC IF NOT EXISTS idx_time_clock_pins_user ON time_clock_pins (user_id);

-- Claim row per person: attendance_id is set while the person is on the clock. id = <data id>|<staff id>.
CREATE TABLE IF NOT EXISTS time_clock_open (
  id             TEXT PRIMARY KEY,
  user_id        TEXT NOT NULL,
  staff_id       TEXT NOT NULL,
  attendance_id  TEXT,
  updated_at     TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX ASYNC IF NOT EXISTS idx_time_clock_open_user ON time_clock_open (user_id);

CREATE TABLE IF NOT EXISTS attendance_breaks (
  id             TEXT PRIMARY KEY,
  user_id        TEXT NOT NULL,
  attendance_id  TEXT NOT NULL,
  staff_id       TEXT NOT NULL,
  started_at     TIMESTAMPTZ NOT NULL,
  ended_at       TIMESTAMPTZ,
  minutes        INTEGER,
  paid           BOOLEAN NOT NULL DEFAULT FALSE,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX ASYNC IF NOT EXISTS idx_attendance_breaks_att ON attendance_breaks (user_id, attendance_id);

-- Location consent per person and notice version. Coordinates are never stored.
CREATE TABLE IF NOT EXISTS time_clock_consents (
  id              TEXT PRIMARY KEY,
  user_id         TEXT NOT NULL,
  staff_id        TEXT NOT NULL,
  notice_hash     TEXT NOT NULL,
  agreed_at       TIMESTAMPTZ NOT NULL,
  withdrawn_at    TIMESTAMPTZ,
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX ASYNC IF NOT EXISTS idx_time_clock_consents_user ON time_clock_consents (user_id, staff_id);

-- Missed punch fixes: asked for by the worker, decided by a manager.
CREATE TABLE IF NOT EXISTS attendance_fixes (
  id              TEXT PRIMARY KEY,
  user_id         TEXT NOT NULL,
  staff_id        TEXT NOT NULL,
  attendance_id   TEXT,
  clock_in        TIMESTAMPTZ,
  clock_out       TIMESTAMPTZ,
  break_minutes   INTEGER,
  reason          TEXT NOT NULL,
  status          TEXT NOT NULL DEFAULT 'pending',       -- pending|approved|rejected
  source          TEXT NOT NULL DEFAULT 'manual',        -- crew|kiosk|self|manual
  requested_by    TEXT,
  before          TEXT,                                  -- JSON of the row before the fix
  decided_by      TEXT,
  decided_at      TIMESTAMPTZ,
  decision_note   TEXT,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX ASYNC IF NOT EXISTS idx_attendance_fixes_user ON attendance_fixes (user_id, status, created_at);

CREATE INDEX ASYNC IF NOT EXISTS idx_attendance_fixes_staff ON attendance_fixes (user_id, staff_id, created_at);

ALTER TABLE attendance ADD COLUMN IF NOT EXISTS open_break_id TEXT;

ALTER TABLE attendance ADD COLUMN IF NOT EXISTS kiosk_id TEXT;

ALTER TABLE attendance ADD COLUMN IF NOT EXISTS in_location TEXT;

ALTER TABLE attendance ADD COLUMN IF NOT EXISTS out_location TEXT;

ALTER TABLE attendance ADD COLUMN IF NOT EXISTS missed_flagged_at TIMESTAMPTZ;

-- Pay runs: a frozen copy of the payroll export. Gross pay records only, no tax or deduction maths.
CREATE TABLE IF NOT EXISTS pay_runs (
  id            TEXT PRIMARY KEY,
  user_id       TEXT NOT NULL,
  number        INTEGER NOT NULL,
  period_from   DATE NOT NULL,
  period_to     DATE NOT NULL,
  pay_date      DATE,
  timezone      TEXT NOT NULL,
  status        TEXT NOT NULL DEFAULT 'draft',           -- draft|approved
  totals        TEXT NOT NULL DEFAULT '{}',              -- JSON {currency: gross_minor}
  note          TEXT,
  created_by    TEXT,
  approved_by   TEXT,
  approved_at   TIMESTAMPTZ,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at    TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX ASYNC IF NOT EXISTS idx_pay_runs_user ON pay_runs (user_id, status, period_from);

CREATE TABLE IF NOT EXISTS pay_run_lines (
  id                  TEXT PRIMARY KEY,
  user_id             TEXT NOT NULL,
  run_id              TEXT NOT NULL,
  staff_id            TEXT NOT NULL,
  display_name        TEXT NOT NULL,
  role_title          TEXT,
  employment_type     TEXT,
  currency            TEXT NOT NULL,
  hourly_rate_minor   BIGINT NOT NULL DEFAULT 0,
  regular_hours       TEXT NOT NULL DEFAULT '0',
  overtime_hours      TEXT NOT NULL DEFAULT '0',
  paid_leave_hours    TEXT NOT NULL DEFAULT '0',
  unpaid_leave_hours  TEXT NOT NULL DEFAULT '0',
  gross_minor         BIGINT NOT NULL DEFAULT 0,
  reimbursement_minor BIGINT NOT NULL DEFAULT 0,
  created_at          TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX ASYNC IF NOT EXISTS uq_pay_run_lines_staff ON pay_run_lines (run_id, staff_id);

CREATE INDEX ASYNC IF NOT EXISTS idx_pay_run_lines_staff ON pay_run_lines (user_id, staff_id, created_at);

-- Bank feeds: one login at a bank (token encrypted at rest) and the accounts behind it.
CREATE TABLE IF NOT EXISTS bank_feed_links (
  id                TEXT PRIMARY KEY,
  user_id           TEXT NOT NULL,
  provider          TEXT NOT NULL,
  institution_name  TEXT NOT NULL,
  token_enc         TEXT,
  status            TEXT NOT NULL DEFAULT 'active',      -- active|reauth|disconnected
  last_error        TEXT,
  created_by        TEXT,
  created_at        TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at        TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX ASYNC IF NOT EXISTS idx_bank_feed_links_user ON bank_feed_links (user_id, status);

CREATE TABLE IF NOT EXISTS bank_feed_accounts (
  id              TEXT PRIMARY KEY,
  user_id         TEXT NOT NULL,
  link_id         TEXT NOT NULL,
  external_id     TEXT NOT NULL,
  name            TEXT NOT NULL,
  mask            TEXT,
  currency        TEXT NOT NULL,
  account_id      TEXT,                                  -- ledger account the lines go to
  active_key      TEXT,                                  -- <ledger account id> while mapped, NULL otherwise
  start_date      DATE,
  auto_match      BOOLEAN NOT NULL DEFAULT TRUE,
  cursor          TEXT,
  status          TEXT NOT NULL DEFAULT 'unmapped',      -- unmapped|active|paused|disconnected
  lease_until     TIMESTAMPTZ,
  next_sync_at    TIMESTAMPTZ,
  last_synced_at  TIMESTAMPTZ,
  last_error      TEXT,
  failures        INTEGER NOT NULL DEFAULT 0,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX ASYNC IF NOT EXISTS uq_bank_feed_accounts_active ON bank_feed_accounts (user_id, active_key);

CREATE UNIQUE INDEX ASYNC IF NOT EXISTS uq_bank_feed_accounts_ext ON bank_feed_accounts (link_id, external_id);

CREATE INDEX ASYNC IF NOT EXISTS idx_bank_feed_accounts_due ON bank_feed_accounts (status, next_sync_at);

ALTER TABLE bank_statements ADD COLUMN IF NOT EXISTS feed_account_id TEXT;

ALTER TABLE bank_statements ADD COLUMN IF NOT EXISTS feed_month TEXT;

-- otherwise the number of minor digits the row's amounts use (0, 2 or 3).
ALTER TABLE fund_campaigns ADD COLUMN IF NOT EXISTS amount_scale INTEGER;

ALTER TABLE fund_matches ADD COLUMN IF NOT EXISTS amount_scale INTEGER;

ALTER TABLE fund_pledges ADD COLUMN IF NOT EXISTS amount_scale INTEGER;

ALTER TABLE fund_donations ADD COLUMN IF NOT EXISTS amount_scale INTEGER;

ALTER TABLE fund_settings ADD COLUMN IF NOT EXISTS amount_scale INTEGER;

ALTER TABLE job_postings ADD COLUMN IF NOT EXISTS amount_scale INTEGER;

ALTER TABLE job_offers ADD COLUMN IF NOT EXISTS amount_scale INTEGER;

ALTER TABLE expense_claims ADD COLUMN IF NOT EXISTS amount_scale INTEGER;

ALTER TABLE expense_reimbursements ADD COLUMN IF NOT EXISTS amount_scale INTEGER;

ALTER TABLE expense_card_transactions ADD COLUMN IF NOT EXISTS amount_scale INTEGER;

ALTER TABLE expense_policies ADD COLUMN IF NOT EXISTS amount_scale INTEGER;

-- Which claim line an expense came from: decides whether the books credit the bank or the employee.
ALTER TABLE expenses ADD COLUMN IF NOT EXISTS claim_item_id TEXT;

CREATE INDEX ASYNC IF NOT EXISTS idx_expense_claim_items_expense ON expense_claim_items (user_id, expense_id);

-- Phase 14 security: access findings (class booking confirmation, careers details, ticket hold caps).

-- Emailed confirmation of a public class booking. kind 'seat' books a pay-first seat, 'credit' puts a credit on a seat already booked.
CREATE TABLE IF NOT EXISTS class_confirmations (
  id            TEXT PRIMARY KEY,
  user_id       TEXT NOT NULL,
  session_id    TEXT NOT NULL,
  kind          TEXT NOT NULL,
  seat_id       TEXT,
  name          TEXT NOT NULL,
  email         TEXT NOT NULL,
  phone         TEXT,
  marketing     BOOLEAN,
  token_hash    TEXT NOT NULL,
  status        TEXT NOT NULL,
  expires_at    TIMESTAMPTZ NOT NULL,
  confirmed_at  TIMESTAMPTZ,
  created_at    TIMESTAMPTZ NOT NULL
);

CREATE UNIQUE INDEX ASYNC IF NOT EXISTS uq_class_confirmations_token ON class_confirmations (token_hash);

CREATE INDEX ASYNC IF NOT EXISTS idx_class_confirmations_owner ON class_confirmations (user_id, expires_at);

CREATE INDEX ASYNC IF NOT EXISTS idx_class_confirmations_email ON class_confirmations (user_id, email);

-- What a public applicant typed when it differs from the candidate on file (JSON, unverified).
ALTER TABLE job_applications ADD COLUMN IF NOT EXISTS submitted_details TEXT;

-- Hash of (workspace, event, client address) that took the hold.
ALTER TABLE ticket_holds ADD COLUMN IF NOT EXISTS client_key TEXT;

CREATE INDEX ASYNC IF NOT EXISTS idx_ticket_holds_client ON ticket_holds (client_key, status);

-- One row per client and event: every hold writes it, so two holds by one client can never count past each other.
CREATE TABLE IF NOT EXISTS ticket_hold_clients (
  id          TEXT PRIMARY KEY,
  user_id     TEXT NOT NULL,
  event_id    TEXT NOT NULL,
  touched_at  TIMESTAMPTZ NOT NULL
);

CREATE INDEX ASYNC IF NOT EXISTS idx_ticket_hold_clients_owner ON ticket_hold_clients (user_id, touched_at);


-- ==== PHASE 14: payments ====
-- Workspace payment accounts: each workspace's customers pay into its own account.

CREATE TABLE IF NOT EXISTS payment_accounts (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  provider TEXT NOT NULL,
  mode TEXT NOT NULL,
  account_ref TEXT,
  display_name TEXT NOT NULL,
  country TEXT,
  credentials TEXT,
  webhook_secret TEXT,
  status TEXT NOT NULL,
  last_checked_at TIMESTAMPTZ,
  last_check_ok BOOLEAN,
  last_error TEXT,
  last_event_at TIMESTAMPTZ,
  last_event_type TEXT,
  created_by TEXT,
  disconnected_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ DEFAULT NOW(),
  updated_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE INDEX ASYNC IF NOT EXISTS idx_payment_accounts_user ON payment_accounts (user_id, created_at);

CREATE TABLE IF NOT EXISTS payment_account_settings (
  user_id TEXT PRIMARY KEY,
  active_account_id TEXT,
  updated_by TEXT,
  updated_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS payment_links (
  token_hash TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  invoice_id TEXT NOT NULL,
  amount_minor BIGINT,
  created_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE INDEX ASYNC IF NOT EXISTS idx_payment_links_user ON payment_links (user_id, created_at);

CREATE TABLE IF NOT EXISTS payment_objects (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  payment_account_id TEXT NOT NULL,
  object_id TEXT NOT NULL,
  target_kind TEXT NOT NULL,
  target_id TEXT NOT NULL,
  created_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE UNIQUE INDEX ASYNC IF NOT EXISTS uq_payment_objects_object ON payment_objects (payment_account_id, object_id);

CREATE INDEX ASYNC IF NOT EXISTS idx_payment_objects_user ON payment_objects (user_id, created_at);

CREATE TABLE IF NOT EXISTS payment_charges (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  charge_key TEXT NOT NULL,
  payment_account_id TEXT,
  provider TEXT NOT NULL,
  source_kind TEXT NOT NULL,
  source_id TEXT NOT NULL,
  invoice_id TEXT,
  payment_ref TEXT NOT NULL,
  amount_minor BIGINT NOT NULL,
  currency TEXT NOT NULL,
  description TEXT,
  status TEXT NOT NULL,
  provider_ref TEXT,
  error TEXT,
  attempts INTEGER NOT NULL,
  claimed_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ DEFAULT NOW(),
  updated_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE UNIQUE INDEX ASYNC IF NOT EXISTS uq_payment_charges_key ON payment_charges (user_id, charge_key);

CREATE INDEX ASYNC IF NOT EXISTS idx_payment_charges_invoice ON payment_charges (user_id, invoice_id);

CREATE INDEX ASYNC IF NOT EXISTS idx_payment_charges_status ON payment_charges (status, updated_at);

CREATE TABLE IF NOT EXISTS payment_refunds (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  refund_key TEXT NOT NULL,
  payment_account_id TEXT,
  provider TEXT NOT NULL,
  source_kind TEXT NOT NULL,
  source_id TEXT NOT NULL,
  invoice_id TEXT,
  provider_ref TEXT NOT NULL,
  refund_ref TEXT,
  amount_minor BIGINT NOT NULL,
  currency TEXT NOT NULL,
  reason TEXT,
  origin TEXT NOT NULL,
  status TEXT NOT NULL,
  error TEXT,
  attempts INTEGER NOT NULL,
  claimed_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ DEFAULT NOW(),
  updated_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE UNIQUE INDEX ASYNC IF NOT EXISTS uq_payment_refunds_key ON payment_refunds (user_id, refund_key);

CREATE INDEX ASYNC IF NOT EXISTS idx_payment_refunds_ref ON payment_refunds (payment_account_id, refund_ref);

CREATE INDEX ASYNC IF NOT EXISTS idx_payment_refunds_status ON payment_refunds (status, updated_at);

CREATE TABLE IF NOT EXISTS payment_disputes (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  payment_account_id TEXT NOT NULL,
  provider TEXT NOT NULL,
  dispute_ref TEXT NOT NULL,
  object_id TEXT,
  target_kind TEXT NOT NULL,
  target_id TEXT NOT NULL,
  invoice_id TEXT,
  amount_minor BIGINT NOT NULL,
  currency TEXT NOT NULL,
  reason TEXT,
  status TEXT NOT NULL,
  due_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ DEFAULT NOW(),
  updated_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE UNIQUE INDEX ASYNC IF NOT EXISTS uq_payment_disputes_ref ON payment_disputes (payment_account_id, dispute_ref);

CREATE INDEX ASYNC IF NOT EXISTS idx_payment_disputes_user ON payment_disputes (user_id, created_at);

CREATE TABLE IF NOT EXISTS payment_setups (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  payment_account_id TEXT NOT NULL,
  provider TEXT NOT NULL,
  purpose TEXT NOT NULL,
  target_id TEXT NOT NULL,
  contact_id TEXT NOT NULL,
  customer_ref TEXT NOT NULL,
  setup_ref TEXT,
  data TEXT,
  status TEXT NOT NULL,
  error TEXT,
  claimed_at TIMESTAMPTZ,
  completed_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE UNIQUE INDEX ASYNC IF NOT EXISTS uq_payment_setups_ref ON payment_setups (payment_account_id, setup_ref);

CREATE INDEX ASYNC IF NOT EXISTS idx_payment_setups_target ON payment_setups (user_id, purpose, target_id);

CREATE INDEX ASYNC IF NOT EXISTS idx_payment_setups_status ON payment_setups (status, created_at);

CREATE TABLE IF NOT EXISTS payment_holds (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  dedupe_key TEXT NOT NULL,
  invoice_id TEXT,
  payment_id TEXT,
  charge_id TEXT,
  contact_id TEXT,
  amount_minor BIGINT NOT NULL,
  currency TEXT NOT NULL,
  status TEXT NOT NULL,
  reason TEXT NOT NULL,
  resolution_ref TEXT,
  resolved_by TEXT,
  resolved_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ DEFAULT NOW(),
  updated_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE UNIQUE INDEX ASYNC IF NOT EXISTS uq_payment_holds_key ON payment_holds (user_id, dedupe_key);

CREATE INDEX ASYNC IF NOT EXISTS idx_payment_holds_invoice ON payment_holds (user_id, invoice_id);

CREATE INDEX ASYNC IF NOT EXISTS idx_payment_holds_status ON payment_holds (user_id, status, created_at);

ALTER TABLE invoice_payments ADD COLUMN IF NOT EXISTS payment_account_id TEXT;

ALTER TABLE deposits ADD COLUMN IF NOT EXISTS payment_account_id TEXT;

ALTER TABLE saved_payment_methods ADD COLUMN IF NOT EXISTS payment_account_id TEXT;

ALTER TABLE customer_subscriptions ADD COLUMN IF NOT EXISTS payment_account_id TEXT;

ALTER TABLE fund_donations ADD COLUMN IF NOT EXISTS payment_account_id TEXT;

ALTER TABLE fund_recurring_gifts ADD COLUMN IF NOT EXISTS payment_account_id TEXT;

ALTER TABLE payment_events ADD COLUMN IF NOT EXISTS payment_account_id TEXT;

-- aws/phase14/review-accounts.sql
CREATE TABLE IF NOT EXISTS account_factors (
  factor_id     TEXT PRIMARY KEY,
  user_id       TEXT NOT NULL,
  status        TEXT NOT NULL DEFAULT 'pending',
  created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  confirmed_at  TIMESTAMPTZ
);
CREATE INDEX ASYNC IF NOT EXISTS idx_account_factors_user ON account_factors (user_id, status);
ALTER TABLE account_sessions ADD COLUMN IF NOT EXISTS second_factor_at TIMESTAMPTZ;
ALTER TABLE account_security ADD COLUMN IF NOT EXISTS signed_out_before TIMESTAMPTZ;
ALTER TABLE account_security ADD COLUMN IF NOT EXISTS signed_out_except TEXT;

-- aws/phase14/review-correct.sql
ALTER TABLE bookings ADD COLUMN IF NOT EXISTS reminded_for TIMESTAMPTZ;
CREATE INDEX ASYNC IF NOT EXISTS idx_bookings_status_starts ON bookings (status, starts_at);
ALTER TABLE prop_charges ADD COLUMN IF NOT EXISTS credited_minor BIGINT;
ALTER TABLE hire_bookings ADD COLUMN IF NOT EXISTS refund_status TEXT;
ALTER TABLE hire_bookings ADD COLUMN IF NOT EXISTS refund_minor BIGINT;
ALTER TABLE hire_bookings ADD COLUMN IF NOT EXISTS kept_minor BIGINT;
ALTER TABLE bank_lines ADD COLUMN IF NOT EXISTS feed_hash TEXT;

-- aws/phase14/review-money.sql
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


-- Phase 15: getting paid, jobs and appointments, shop and stock, members and classes, first day and enquiries.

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


-- Jobs and appointments (Phase 15). Aurora DSQL compatible: no foreign keys, TEXT ids, JSON as TEXT,
-- ADD COLUMN takes only a name and a type (defaults are set in code). Idempotent: safe to run twice.
-- The lead merges this file into aws/migrations.sql.
--
-- bookings.invoice_id    the invoice raised for the finished appointment. Claimed with a conditional
--                        UPDATE (... WHERE invoice_id IS NULL, or = the voided one) so one appointment
--                        is never billed twice. NULL = not invoiced yet.
-- bookings.site_address  where a home-visit appointment happens, JSON text
--                        {line1, line2, city, state, postal_code, country}. Becomes the job's site address.
-- booking_types.home_visit  TRUE when the public booking page must ask the customer for an address.

ALTER TABLE bookings ADD COLUMN IF NOT EXISTS invoice_id TEXT;

ALTER TABLE bookings ADD COLUMN IF NOT EXISTS site_address TEXT;

ALTER TABLE booking_types ADD COLUMN IF NOT EXISTS home_visit BOOLEAN;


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


-- Phase 15: members, classes and rentals.
-- Idempotent. Aurora DSQL compatible: no foreign keys, TEXT ids, JSON stored as TEXT,
-- ADD COLUMN takes only a name and a type (defaults are set in code), one CREATE INDEX ASYNC per statement.
--
--  1. A session pack sold with an invoice can wait for payment before its credits work (hold_until_paid).
--  2. A class can be limited to, or made free or cheaper for, members of chosen plans (class_access_rules);
--     a seat remembers the membership that covered it.
--  3. A customer can be enrolled once for a whole repeating class (class_enrolments); the sessions they were
--     seated in are claimed one row each in class_enrolment_seats so seating twice is impossible.

-- 1. Packs: credits are usable only once the pack's invoice is paid, unless the owner releases them.
--    NULL or FALSE = usable at once (every pack sold before this change); TRUE = waits for payment.
ALTER TABLE session_packs ADD COLUMN IF NOT EXISTS hold_until_paid BOOLEAN;

-- 2. Who may book a class and what a membership gives.
CREATE TABLE IF NOT EXISTS class_access_rules (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  booking_type_id TEXT NOT NULL,
  mode TEXT NOT NULL,                 -- open|members_only|members_free|members_discount
  plan_ids TEXT,                      -- JSON array of membership_plans.id; empty or NULL = any plan
  discount_bp INTEGER,                -- members_discount: basis points off the class price
  updated_by TEXT,
  created_at TIMESTAMPTZ DEFAULT NOW(),
  updated_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE UNIQUE INDEX ASYNC IF NOT EXISTS uq_class_access_rules_type ON class_access_rules (user_id, booking_type_id);

ALTER TABLE class_bookings ADD COLUMN IF NOT EXISTS subscription_id TEXT;

ALTER TABLE class_bookings ADD COLUMN IF NOT EXISTS member_discount_bp INTEGER;

ALTER TABLE class_bookings ADD COLUMN IF NOT EXISTS enrolment_id TEXT;

-- 3. Term or course enrolment on a repeating class (recurrences.kind = 'class').
CREATE TABLE IF NOT EXISTS class_enrolments (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  recurrence_id TEXT NOT NULL,
  contact_id TEXT NOT NULL,
  name TEXT NOT NULL,
  email TEXT,
  phone TEXT,
  from_at TIMESTAMPTZ,                -- NULL = from the first session still to come
  to_at TIMESTAMPTZ,                  -- NULL = to the end of the series
  status TEXT NOT NULL,               -- active|ended
  note TEXT,
  created_by TEXT,
  ended_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ DEFAULT NOW(),
  updated_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE INDEX ASYNC IF NOT EXISTS idx_class_enrolments_recurrence ON class_enrolments (user_id, recurrence_id, status);

CREATE INDEX ASYNC IF NOT EXISTS idx_class_enrolments_contact ON class_enrolments (user_id, contact_id, status);

CREATE TABLE IF NOT EXISTS class_enrolment_seats (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  enrolment_id TEXT NOT NULL,
  session_id TEXT NOT NULL,
  seat_id TEXT,
  created_at TIMESTAMPTZ DEFAULT NOW()
);

-- The claim: one row per (enrolment, session). A second worker's INSERT ... ON CONFLICT DO NOTHING returns no row.
CREATE UNIQUE INDEX ASYNC IF NOT EXISTS uq_class_enrolment_seats ON class_enrolment_seats (enrolment_id, session_id);

CREATE INDEX ASYNC IF NOT EXISTS idx_class_enrolment_seats_session ON class_enrolment_seats (user_id, session_id);


-- Phase 15: website enquiries become customers (lead inbox).
--
-- Links an enquiry (site_leads) to the customer record (crm_contacts) it was turned into, so the inbox can show
-- "Customer" with a link to their history and a second click never creates a duplicate. NULL until converted.
-- No foreign key (DSQL): the link is checked in code against crm_contacts.user_id. Idempotent; run each statement alone.

ALTER TABLE site_leads ADD COLUMN IF NOT EXISTS contact_id TEXT;

CREATE INDEX ASYNC IF NOT EXISTS idx_site_leads_contact ON site_leads (user_id, contact_id);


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


-- Phase 15: agent and automation runs use the access of the people who made them.
--
-- `created_by` / `edited_by` record who a stored agent, automation, trigger, swarm or eval answers to (comma-joined
-- user ids, `api_key:<id>` or `system`). `acting_for` records who started a run. NULL = a row from before this change
-- (src/lib/agents/authority.ts says what such a row may do). No backfill. Idempotent; run each statement alone.

ALTER TABLE agents ADD COLUMN IF NOT EXISTS created_by TEXT;

ALTER TABLE agents ADD COLUMN IF NOT EXISTS edited_by TEXT;

ALTER TABLE automations ADD COLUMN IF NOT EXISTS created_by TEXT;

ALTER TABLE automations ADD COLUMN IF NOT EXISTS edited_by TEXT;

ALTER TABLE agent_triggers ADD COLUMN IF NOT EXISTS edited_by TEXT;

ALTER TABLE agent_swarms ADD COLUMN IF NOT EXISTS edited_by TEXT;

ALTER TABLE agent_evals ADD COLUMN IF NOT EXISTS edited_by TEXT;

ALTER TABLE agent_runs ADD COLUMN IF NOT EXISTS acting_for TEXT;

ALTER TABLE automation_runs ADD COLUMN IF NOT EXISTS acting_for TEXT;

ALTER TABLE agent_eval_runs ADD COLUMN IF NOT EXISTS acting_for TEXT;

-- When the provider checkout opened from a pay link expires (aws/phase15/checkout-expiry.sql).
ALTER TABLE payment_links ADD COLUMN IF NOT EXISTS checkout_expiry TEXT;


-- Phase 16: wrong tries are counted on an emailed verification code, which locks after five.
-- Safe to run twice.

ALTER TABLE user_integrations ADD COLUMN IF NOT EXISTS email_verify_attempts INTEGER;


-- Phase 16: money fixes and the upgrade of an older database. Safe to run twice.

-- Columns an older database is missing. These plain forms replace earlier statements that carried a default,
-- which the database engine does not accept when a column is added to a table that already exists.
ALTER TABLE site_leads ADD COLUMN IF NOT EXISTS status TEXT;
ALTER TABLE user_integrations ADD COLUMN IF NOT EXISTS whatsapp_provider TEXT;
ALTER TABLE user_integrations ADD COLUMN IF NOT EXISTS messaging_auto_reply BOOLEAN;
ALTER TABLE ai_budgets ADD COLUMN IF NOT EXISTS credits_enforced BOOLEAN;
ALTER TABLE organizations ADD COLUMN IF NOT EXISTS kind TEXT;

-- The older tool could not add the enquiry status column on the hosted service, yet recorded its index as made.
-- Naming the schema gives this statement its own record, so the index is built where it is missing.
CREATE INDEX ASYNC IF NOT EXISTS idx_site_leads_status ON public.site_leads (status);

-- Website enquiries saved before the status column existed are new ones.
UPDATE site_leads SET status = 'new' WHERE id IN (SELECT id FROM site_leads WHERE status IS NULL LIMIT 3000);

-- The part of a payment given back as store credit (it is counted in refunded_minor as well).
ALTER TABLE invoice_payments ADD COLUMN IF NOT EXISTS store_credit_minor BIGINT;

-- When a membership changed how often it is billed, its billing dates are counted from this moment.
ALTER TABLE customer_subscriptions ADD COLUMN IF NOT EXISTS billing_anchor_at TIMESTAMPTZ;

-- A plan payment that was taken but changed nothing, kept so it can be refunded or applied.
ALTER TABLE plan_invoices ADD COLUMN IF NOT EXISTS unapplied_reason TEXT;
ALTER TABLE plan_invoices ADD COLUMN IF NOT EXISTS unapplied_at TIMESTAMPTZ;

-- Only online orders placed with this set are cancelled for not being paid in time. Orders placed before it
-- existed are left for the shop to check, because some of them were paid outside the app.
ALTER TABLE orders ADD COLUMN IF NOT EXISTS auto_expire BOOLEAN;

-- Appointments whose jobs are already finished are finished too. Nothing is billed by this.
UPDATE bookings SET status = 'completed', updated_at = NOW()
 WHERE id IN (
   SELECT b.id FROM bookings b
    WHERE b.status = 'confirmed'
      AND EXISTS (SELECT 1 FROM service_jobs j WHERE j.booking_id = b.id AND j.user_id = b.user_id AND j.status IN ('completed', 'invoiced'))
      AND NOT EXISTS (SELECT 1 FROM service_jobs o WHERE o.booking_id = b.id AND o.user_id = b.user_id AND o.status NOT IN ('completed', 'invoiced', 'cancelled'))
    LIMIT 3000
 );

-- Phase 16: product options (size, colour and so on). Safe to run twice.
-- A product with options keeps its choices in `options`. Each combination is a product of its own that points at it
-- through `parent_id` and records its choices in `option_values`, so its price, barcode and stock are its own.
ALTER TABLE products ADD COLUMN IF NOT EXISTS parent_id TEXT;
ALTER TABLE products ADD COLUMN IF NOT EXISTS options TEXT;
ALTER TABLE products ADD COLUMN IF NOT EXISTS option_values TEXT;
CREATE INDEX ASYNC IF NOT EXISTS idx_products_user_parent ON products (user_id, parent_id);

-- Phase 16: paying for classes online, and automatic billing for rent and tuition. Safe to run twice.

-- A class place that is paid for online. The id is the class booking. The place is held while `awaiting`;
-- if the money does not arrive by hold_expires_at it is given back. The refund terms are copied here when the
-- place is booked, so a later change of the rule does not change what this customer was told.
CREATE TABLE IF NOT EXISTS class_payments (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  session_id TEXT NOT NULL,
  invoice_id TEXT NOT NULL,
  due_minor BIGINT NOT NULL,
  currency TEXT NOT NULL,
  refundable BOOLEAN NOT NULL,
  cutoff_hours INTEGER NOT NULL,
  status TEXT NOT NULL,               -- awaiting|paid|released|cancelled|kept|refunding|refunded|refund_failed
  hold_expires_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ DEFAULT NOW(),
  updated_at TIMESTAMPTZ DEFAULT NOW()
);
CREATE INDEX ASYNC IF NOT EXISTS idx_class_payments_invoice ON class_payments (user_id, invoice_id);
CREATE INDEX ASYNC IF NOT EXISTS idx_class_payments_session ON class_payments (user_id, session_id);
CREATE INDEX ASYNC IF NOT EXISTS idx_class_payments_hold ON class_payments (status, hold_expires_at);

-- Automatic rent invoices per tenancy. NULL or TRUE = on (every tenancy made before this change).
-- auto_bill_from is set when billing is switched back on: nothing due before that day is billed.
ALTER TABLE prop_leases ADD COLUMN IF NOT EXISTS auto_bill BOOLEAN;
ALTER TABLE prop_leases ADD COLUMN IF NOT EXISTS auto_bill_from DATE;

-- Automatic tuition billing for one enrolment in a repeating class. The id is the enrolment.
CREATE TABLE IF NOT EXISTS class_tuition (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  recurrence_id TEXT NOT NULL,
  contact_id TEXT NOT NULL,
  amount_minor BIGINT NOT NULL,
  currency TEXT NOT NULL,
  frequency TEXT NOT NULL,            -- weekly|monthly
  bill_day INTEGER NOT NULL,
  start_date DATE NOT NULL,
  late_fee_kind TEXT NOT NULL,        -- none|fixed|percent
  late_fee_minor BIGINT NOT NULL,
  late_fee_bp INTEGER NOT NULL,
  late_grace_days INTEGER NOT NULL,
  auto_send BOOLEAN NOT NULL,
  status TEXT NOT NULL,               -- on|off
  created_at TIMESTAMPTZ DEFAULT NOW(),
  updated_at TIMESTAMPTZ DEFAULT NOW()
);
CREATE INDEX ASYNC IF NOT EXISTS idx_class_tuition_due ON class_tuition (status, updated_at);
CREATE INDEX ASYNC IF NOT EXISTS idx_class_tuition_series ON class_tuition (user_id, recurrence_id);

-- One row per tuition period and per late fee. The id is made from the class, the customer and the period,
-- so the primary key is what keeps a period from being billed twice.
CREATE TABLE IF NOT EXISTS class_tuition_charges (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  enrolment_id TEXT NOT NULL,
  recurrence_id TEXT NOT NULL,
  contact_id TEXT NOT NULL,
  kind TEXT NOT NULL,                 -- tuition|late_fee
  period_key TEXT NOT NULL,
  period_start DATE,
  period_end DATE,
  due_date DATE NOT NULL,
  description TEXT,
  amount_minor BIGINT NOT NULL,
  currency TEXT NOT NULL,
  status TEXT NOT NULL,               -- scheduled|invoicing|invoiced
  invoice_id TEXT,
  late_fee_checked_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ DEFAULT NOW(),
  updated_at TIMESTAMPTZ DEFAULT NOW()
);
CREATE INDEX ASYNC IF NOT EXISTS idx_class_tuition_charges_person ON class_tuition_charges (user_id, recurrence_id, contact_id);
CREATE INDEX ASYNC IF NOT EXISTS idx_class_tuition_charges_open ON class_tuition_charges (status, due_date);

-- Phase 17: website enquiries saved before they carried an owner belong to the owner of their site. Without one they
-- are missing from the enquiries screen, search, reports and exports. The upgrade repeats this statement until fewer
-- than 1,000 rows are left to change, and runs it again on every upgrade (scripts/upgrade-rules.mjs).
UPDATE site_leads SET user_id = (SELECT s.user_id FROM sites s WHERE s.id = site_leads.site_id)
 WHERE id IN (SELECT l.id FROM site_leads l JOIN sites s ON s.id = l.site_id WHERE l.user_id IS NULL LIMIT 1000);

-- Phase 17: how much each workspace sent in the last 24 hours (daily limit for outgoing email and texts).
CREATE INDEX ASYNC IF NOT EXISTS idx_notification_outbox_user_sent ON notification_outbox (user_id, sent_at);

-- ── Chat messages and website visits in the main database (used when DATABASE_URL is set; DynamoDB otherwise) ──
CREATE TABLE IF NOT EXISTS chat_messages (
  id TEXT PRIMARY KEY,
  chat_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  role TEXT NOT NULL,
  content TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL
);

CREATE INDEX ASYNC IF NOT EXISTS idx_chat_messages_chat ON chat_messages (chat_id, created_at, id);

CREATE INDEX ASYNC IF NOT EXISTS idx_chat_messages_user ON chat_messages (user_id);

CREATE TABLE IF NOT EXISTS site_page_views (
  id TEXT PRIMARY KEY,
  site_id TEXT NOT NULL,
  path TEXT NOT NULL,
  user_agent TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL
);

CREATE INDEX ASYNC IF NOT EXISTS idx_site_page_views_site ON site_page_views (site_id, created_at, id);

-- ── tasks: repeating tasks, notes and comments ──
-- repeat_freq: daily|weekly|monthly (NULL = once). repeat_day keeps the wanted day of the month (31) through short months.
ALTER TABLE tasks ADD COLUMN IF NOT EXISTS repeat_freq TEXT;

ALTER TABLE tasks ADD COLUMN IF NOT EXISTS repeat_until DATE;

ALTER TABLE tasks ADD COLUMN IF NOT EXISTS repeat_day INTEGER;

-- The task whose completion made this one.
ALTER TABLE tasks ADD COLUMN IF NOT EXISTS repeat_parent_id TEXT;

ALTER TABLE tasks ADD COLUMN IF NOT EXISTS notes TEXT;

CREATE TABLE IF NOT EXISTS task_comments (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  task_id TEXT NOT NULL,
  author_id TEXT NOT NULL,
  body TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX ASYNC IF NOT EXISTS idx_task_comments_task ON task_comments (user_id, task_id, created_at);

-- Till voids and refunds that were cut off are finished by the 5 minute sweep. void_work is what a voided sale still has
-- to do (JSON {actor, reason}), empty once its stock, money, order and points are all back. The tried_at and tries
-- columns space out the attempts, so one that keeps failing never holds up the others.
ALTER TABLE pos_sales ADD COLUMN IF NOT EXISTS void_work TEXT;
ALTER TABLE pos_sales ADD COLUMN IF NOT EXISTS void_tried_at TIMESTAMPTZ;
ALTER TABLE pos_sales ADD COLUMN IF NOT EXISTS void_tries INTEGER;
CREATE INDEX ASYNC IF NOT EXISTS idx_pos_sales_void_tried ON pos_sales (void_tried_at);
ALTER TABLE pos_refunds ADD COLUMN IF NOT EXISTS settle_tried_at TIMESTAMPTZ;
ALTER TABLE pos_refunds ADD COLUMN IF NOT EXISTS settle_tries INTEGER;
CREATE INDEX ASYNC IF NOT EXISTS idx_pos_refunds_created ON pos_refunds (created_at);

-- Saved replies: answers the support team reuses on tickets. One shared list per workspace.
CREATE TABLE IF NOT EXISTS ticket_saved_replies (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  title TEXT NOT NULL,
  body TEXT NOT NULL,
  created_by TEXT,
  created_at TIMESTAMPTZ DEFAULT NOW(),
  updated_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE INDEX ASYNC IF NOT EXISTS idx_ticket_saved_replies_user ON ticket_saved_replies (user_id);

-- ── Customers who are due back ──
-- booking_types.rebook_after_days  days after a visit when customers usually come back (1-730). NULL = not used.
-- bookings.rebook_reminded_at      when the customer was asked to book again after this visit. Claimed with a
--                                  conditional UPDATE (... IS NULL), so nobody is asked twice for one visit.
ALTER TABLE booking_types ADD COLUMN IF NOT EXISTS rebook_after_days INTEGER;

ALTER TABLE bookings ADD COLUMN IF NOT EXISTS rebook_reminded_at TIMESTAMPTZ;

-- ── Unpaid online shop orders per visitor: orders.client_key is a hash of the visitor's network address, never the address itself ──
ALTER TABLE orders ADD COLUMN IF NOT EXISTS client_key TEXT;

CREATE INDEX ASYNC IF NOT EXISTS idx_orders_client_open ON orders (user_id, client_key, status);

-- ── Quote follow-ups and emailed account statements ──
-- quotes.last_sent_at        when the quote was last emailed by a person (sent_at keeps the first time). Follow-ups count from it.
-- quotes.followup_count      follow-up steps used since then (NULL = 0). Claimed with a conditional UPDATE, so each goes out once.
-- quotes.followups_stopped   TRUE = nobody is reminded about this quote automatically.
-- crm_contacts.last_statement_sent_at  when an account statement was last emailed. Claimed the same way.
ALTER TABLE quotes ADD COLUMN IF NOT EXISTS last_sent_at TIMESTAMPTZ;

ALTER TABLE quotes ADD COLUMN IF NOT EXISTS followup_count INTEGER;

ALTER TABLE quotes ADD COLUMN IF NOT EXISTS last_followup_at TIMESTAMPTZ;

ALTER TABLE quotes ADD COLUMN IF NOT EXISTS followups_stopped BOOLEAN;

ALTER TABLE crm_contacts ADD COLUMN IF NOT EXISTS last_statement_sent_at TIMESTAMPTZ;

-- Refunds of invoice payments that were cut off after the money went back are finished by the payments sweep.
-- followup is what is still to do (JSON: credit note, order), empty once it is done. followup_tried_at and
-- followup_tries space out the attempts.
ALTER TABLE payment_refunds ADD COLUMN IF NOT EXISTS followup TEXT;

ALTER TABLE payment_refunds ADD COLUMN IF NOT EXISTS followup_tried_at TIMESTAMPTZ;

ALTER TABLE payment_refunds ADD COLUMN IF NOT EXISTS followup_tries INTEGER;

CREATE INDEX ASYNC IF NOT EXISTS idx_payment_refunds_followup ON payment_refunds (followup_tried_at);
