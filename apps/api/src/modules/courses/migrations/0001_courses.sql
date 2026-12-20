-- Courses: course + lessons + enrolment + progress + certificate. PostgreSQL.
-- Mirrors service.js: integer-minor price (0 = free, currency only when paid),
-- paid enrolment activates only with a payment_id (verified exact-amount by
-- the app's paymentVerifier before insert/update), one payment activates
-- exactly one enrolment (UNIQUE payment_id), one live enrolment per
-- learner+course, one progress row per enrolment+lesson, one certificate
-- per enrolment, certificate code stored as SHA-256 hash only.
BEGIN;

CREATE TABLE courses_courses (
  id TEXT PRIMARY KEY,
  slug TEXT NOT NULL UNIQUE CHECK (slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$'),
  title TEXT NOT NULL,
  description TEXT,
  instructor_id TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','published','archived')),
  price_minor BIGINT NOT NULL DEFAULT 0 CHECK (price_minor >= 0),
  currency TEXT CHECK (currency ~ '^[A-Z]{3}$'),
  level TEXT,
  language TEXT,
  max_enrolments INTEGER CHECK (max_enrolments IS NULL OR max_enrolments >= 1),
  enrolment_opens_at TIMESTAMPTZ,
  enrolment_closes_at TIMESTAMPTZ,
  access_duration_days INTEGER CHECK (access_duration_days IS NULL OR access_duration_days >= 1),
  certificate_enabled BOOLEAN NOT NULL DEFAULT TRUE,
  sequential BOOLEAN NOT NULL DEFAULT FALSE,
  published_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  -- Paid <=> currency present; free courses carry no currency.
  CHECK ((price_minor > 0) = (currency IS NOT NULL)),
  CHECK (enrolment_opens_at IS NULL OR enrolment_closes_at IS NULL
         OR enrolment_closes_at > enrolment_opens_at),
  CHECK (status <> 'published' OR published_at IS NOT NULL)
);
CREATE INDEX courses_courses_status_idx ON courses_courses (status, created_at);
CREATE INDEX courses_courses_instructor_idx ON courses_courses (instructor_id);

CREATE TABLE courses_prerequisites (
  course_id TEXT NOT NULL REFERENCES courses_courses(id) ON DELETE RESTRICT,
  prerequisite_course_id TEXT NOT NULL REFERENCES courses_courses(id) ON DELETE RESTRICT,
  PRIMARY KEY (course_id, prerequisite_course_id),
  CHECK (course_id <> prerequisite_course_id)
);

CREATE TABLE courses_lessons (
  id TEXT PRIMARY KEY,
  course_id TEXT NOT NULL REFERENCES courses_courses(id) ON DELETE RESTRICT,
  title TEXT NOT NULL,
  position INTEGER NOT NULL CHECK (position >= 1),
  type TEXT NOT NULL CHECK (type IN ('video','text','quiz','file','live')),
  required BOOLEAN NOT NULL DEFAULT TRUE,
  preview BOOLEAN NOT NULL DEFAULT FALSE,
  status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','published')),
  duration_seconds INTEGER CHECK (duration_seconds IS NULL OR duration_seconds >= 1),
  content_ref TEXT,
  pass_score_percent NUMERIC(5,2) CHECK (pass_score_percent IS NULL
    OR (pass_score_percent >= 0 AND pass_score_percent <= 100)),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (course_id, position),
  -- A published lesson must have content; a published quiz must have a pass mark.
  CHECK (status <> 'published' OR content_ref IS NOT NULL),
  CHECK (status <> 'published' OR type <> 'quiz' OR pass_score_percent IS NOT NULL)
);
CREATE INDEX courses_lessons_course_idx ON courses_lessons (course_id, status, position);

CREATE TABLE courses_enrolments (
  id TEXT PRIMARY KEY,
  course_id TEXT NOT NULL REFERENCES courses_courses(id) ON DELETE RESTRICT,
  learner_id TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN
    ('pending_payment','active','suspended','completed','expired','cancelled')),
  price_minor_snapshot BIGINT NOT NULL CHECK (price_minor_snapshot >= 0),
  currency_snapshot TEXT CHECK (currency_snapshot ~ '^[A-Z]{3}$'),
  -- Set only after the app verified an exact-amount succeeded payment.
  payment_id TEXT UNIQUE,
  enrolled_at TIMESTAMPTZ,
  expires_at TIMESTAMPTZ,
  completed_at TIMESTAMPTZ,
  suspended_reason TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK ((price_minor_snapshot > 0) = (currency_snapshot IS NOT NULL)),
  -- The paid gate at the database level: a paid enrolment may be
  -- active/completed only with a verified payment_id recorded.
  CHECK (price_minor_snapshot = 0 OR status IN ('pending_payment','cancelled','suspended','expired')
         OR payment_id IS NOT NULL),
  CHECK (status <> 'completed' OR completed_at IS NOT NULL),
  CHECK (status <> 'suspended' OR suspended_reason IS NOT NULL)
);
-- One live (non-cancelled) enrolment per learner per course.
CREATE UNIQUE INDEX courses_enrolments_live_uniq
  ON courses_enrolments (course_id, learner_id) WHERE status <> 'cancelled';
CREATE INDEX courses_enrolments_learner_idx ON courses_enrolments (learner_id, status);
CREATE INDEX courses_enrolments_course_idx ON courses_enrolments (course_id, status);

CREATE TABLE courses_progress (
  id TEXT PRIMARY KEY,
  enrolment_id TEXT NOT NULL REFERENCES courses_enrolments(id) ON DELETE RESTRICT,
  lesson_id TEXT NOT NULL REFERENCES courses_lessons(id) ON DELETE RESTRICT,
  learner_id TEXT NOT NULL,
  evidence JSONB NOT NULL CHECK (evidence ? 'kind'),
  completed_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (enrolment_id, lesson_id)
);
CREATE INDEX courses_progress_enrolment_idx ON courses_progress (enrolment_id);

-- Exactly one certificate per enrolment; only the code hash is stored.
CREATE TABLE courses_certificates (
  id TEXT PRIMARY KEY,
  enrolment_id TEXT NOT NULL UNIQUE REFERENCES courses_enrolments(id) ON DELETE RESTRICT,
  course_id TEXT NOT NULL REFERENCES courses_courses(id) ON DELETE RESTRICT,
  learner_id TEXT NOT NULL,
  code_hash TEXT NOT NULL UNIQUE CHECK (code_hash ~ '^[0-9a-f]{64}$'),
  code_prefix TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'issued' CHECK (status IN ('issued','revoked')),
  required_lessons_at_issue INTEGER NOT NULL CHECK (required_lessons_at_issue >= 1),
  issued_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  revoked_at TIMESTAMPTZ,
  revoked_reason TEXT,
  CHECK (status <> 'revoked' OR (revoked_at IS NOT NULL AND revoked_reason IS NOT NULL))
);
CREATE INDEX courses_certificates_course_idx ON courses_certificates (course_id, status);

CREATE TABLE courses_audit_log (
  id TEXT PRIMARY KEY,
  action TEXT NOT NULL,
  entity_id TEXT NOT NULL,
  detail JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX courses_audit_entity_idx ON courses_audit_log (entity_id, created_at);

COMMIT;
