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
