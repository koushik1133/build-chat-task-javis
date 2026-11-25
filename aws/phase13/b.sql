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
