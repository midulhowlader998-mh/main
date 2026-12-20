-- Learning module schema (Developer 3 slice).
-- Every table: tenant_id + status + version_no + audit columns, RLS on
-- tenant_id via the app.tenant_id setting the API sets per request.
-- Money is integer minor units. Soft delete only (status), no hard deletes.
-- NOT YET RUN against a live PostgreSQL in this workspace — see README.

BEGIN;

CREATE TABLE learning_courses (
  id UUID PRIMARY KEY,
  tenant_id UUID NOT NULL,
  status TEXT NOT NULL DEFAULT 'draft'
    CHECK (status IN ('draft','in_review','published','archived')),
  slug TEXT NOT NULL,
  title_bn TEXT NOT NULL,
  title_en TEXT NOT NULL,
  description_bn TEXT NOT NULL DEFAULT '',
  description_en TEXT NOT NULL DEFAULT '',
  level TEXT NOT NULL DEFAULT 'all'
    CHECK (level IN ('beginner','intermediate','advanced','all')),
  price_minor BIGINT NOT NULL DEFAULT 0 CHECK (price_minor >= 0),
  currency CHAR(3) NOT NULL DEFAULT 'BDT',
  sequential BOOLEAN NOT NULL DEFAULT TRUE,
  pass_percent INT NOT NULL DEFAULT 60 CHECK (pass_percent BETWEEN 0 AND 100),
  prerequisite_course_ids JSONB NOT NULL DEFAULT '[]'::jsonb,
  owner_id UUID NOT NULL,
  version_no INT NOT NULL DEFAULT 1,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  created_by UUID NOT NULL
);
CREATE UNIQUE INDEX learning_courses_tenant_slug_uq
  ON learning_courses (tenant_id, slug) WHERE status <> 'archived';
CREATE INDEX learning_courses_tenant_status_idx
  ON learning_courses (tenant_id, status, created_at, id);

CREATE TABLE learning_lessons (
  id UUID PRIMARY KEY,
  tenant_id UUID NOT NULL,
  course_id UUID NOT NULL REFERENCES learning_courses(id),
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','archived')),
  slug TEXT NOT NULL,
  title_bn TEXT NOT NULL,
  title_en TEXT NOT NULL,
  kind TEXT NOT NULL DEFAULT 'text'
    CHECK (kind IN ('video','text','audio','exercise','live_recording')),
  position INT NOT NULL CHECK (position >= 1),
  duration_sec INT NOT NULL DEFAULT 0 CHECK (duration_sec >= 0),
  free_preview BOOLEAN NOT NULL DEFAULT FALSE,
  content_ref TEXT,
  version_no INT NOT NULL DEFAULT 1,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  created_by UUID NOT NULL
);
CREATE UNIQUE INDEX learning_lessons_course_slug_uq
  ON learning_lessons (course_id, slug) WHERE status = 'active';
CREATE UNIQUE INDEX learning_lessons_course_position_uq
  ON learning_lessons (course_id, position) WHERE status = 'active';

CREATE TABLE learning_enrollments (
  id UUID PRIMARY KEY,
  tenant_id UUID NOT NULL,
  course_id UUID NOT NULL REFERENCES learning_courses(id),
  learner_id UUID NOT NULL,
  status TEXT NOT NULL DEFAULT 'active'
    CHECK (status IN ('active','completed','dropped')),
  completed_lesson_ids JSONB NOT NULL DEFAULT '[]'::jsonb,
  xp INT NOT NULL DEFAULT 0 CHECK (xp >= 0),
  streak_days INT NOT NULL DEFAULT 0 CHECK (streak_days >= 0),
  last_activity_date DATE,
  best_quiz_percent INT CHECK (best_quiz_percent BETWEEN 0 AND 100),
  quiz_passed BOOLEAN NOT NULL DEFAULT FALSE,
  completed_at TIMESTAMPTZ,
  version_no INT NOT NULL DEFAULT 1,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  created_by UUID NOT NULL,
  UNIQUE (tenant_id, learner_id, course_id)
);
CREATE INDEX learning_enrollments_course_xp_idx
  ON learning_enrollments (tenant_id, course_id, xp DESC);

CREATE TABLE learning_quizzes (
  id UUID PRIMARY KEY,
  tenant_id UUID NOT NULL,
  course_id UUID NOT NULL REFERENCES learning_courses(id),
  status TEXT NOT NULL DEFAULT 'draft'
    CHECK (status IN ('draft','published','archived')),
  title_bn TEXT NOT NULL,
  title_en TEXT NOT NULL,
  pass_percent INT NOT NULL DEFAULT 60 CHECK (pass_percent BETWEEN 0 AND 100),
  max_attempts INT NOT NULL DEFAULT 3 CHECK (max_attempts >= 1),
  -- questions JSONB: [{id,promptBn,promptEn,options,correctIndex,
  -- explanationBn,explanationEn,source}] — source (provenance) mandatory,
  -- enforced by the service; answers never leave the server pre-attempt.
  questions JSONB NOT NULL,
  version_no INT NOT NULL DEFAULT 1,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  created_by UUID NOT NULL
);

CREATE TABLE learning_quiz_attempts (
  id UUID PRIMARY KEY,
  tenant_id UUID NOT NULL,
  quiz_id UUID NOT NULL REFERENCES learning_quizzes(id),
  course_id UUID NOT NULL REFERENCES learning_courses(id),
  enrollment_id UUID NOT NULL REFERENCES learning_enrollments(id),
  learner_id UUID NOT NULL,
  status TEXT NOT NULL DEFAULT 'scored' CHECK (status IN ('scored')),
  answers JSONB NOT NULL,
  correct_count INT NOT NULL CHECK (correct_count >= 0),
  score_percent INT NOT NULL CHECK (score_percent BETWEEN 0 AND 100),
  passed BOOLEAN NOT NULL,
  version_no INT NOT NULL DEFAULT 1,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  created_by UUID NOT NULL
);
CREATE INDEX learning_quiz_attempts_learner_idx
  ON learning_quiz_attempts (tenant_id, quiz_id, learner_id);

CREATE TABLE learning_certificates (
  id UUID PRIMARY KEY,
  tenant_id UUID NOT NULL,
  enrollment_id UUID NOT NULL REFERENCES learning_enrollments(id),
  course_id UUID NOT NULL REFERENCES learning_courses(id),
  learner_id UUID NOT NULL,
  status TEXT NOT NULL DEFAULT 'issued' CHECK (status IN ('issued','revoked')),
  serial TEXT NOT NULL UNIQUE,
  verify_code_hash TEXT NOT NULL, -- SHA-256 hex; the code itself is never stored
  issued_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  revoked_at TIMESTAMPTZ,
  revoke_reason TEXT,
  version_no INT NOT NULL DEFAULT 1,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  created_by UUID NOT NULL
);
CREATE UNIQUE INDEX learning_certificates_enrollment_issued_uq
  ON learning_certificates (enrollment_id) WHERE status = 'issued';

CREATE TABLE learning_paths (
  id UUID PRIMARY KEY,
  tenant_id UUID NOT NULL,
  status TEXT NOT NULL DEFAULT 'draft'
    CHECK (status IN ('draft','published','archived')),
  slug TEXT NOT NULL,
  title_bn TEXT NOT NULL,
  title_en TEXT NOT NULL,
  course_ids JSONB NOT NULL DEFAULT '[]'::jsonb,
  version_no INT NOT NULL DEFAULT 1,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  created_by UUID NOT NULL
);
CREATE UNIQUE INDEX learning_paths_tenant_slug_uq
  ON learning_paths (tenant_id, slug) WHERE status <> 'archived';

CREATE TABLE learning_course_reviews (
  id UUID PRIMARY KEY,
  tenant_id UUID NOT NULL,
  course_id UUID NOT NULL REFERENCES learning_courses(id),
  learner_id UUID NOT NULL,
  status TEXT NOT NULL DEFAULT 'visible' CHECK (status IN ('visible','hidden')),
  rating INT NOT NULL CHECK (rating BETWEEN 1 AND 5),
  body TEXT NOT NULL DEFAULT '',
  version_no INT NOT NULL DEFAULT 1,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  created_by UUID NOT NULL,
  UNIQUE (tenant_id, course_id, learner_id)
);

CREATE TABLE learning_srs_cards (
  id UUID PRIMARY KEY,
  tenant_id UUID NOT NULL,
  learner_id UUID NOT NULL,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','archived')),
  front TEXT NOT NULL,
  back TEXT NOT NULL,
  repetitions INT NOT NULL DEFAULT 0 CHECK (repetitions >= 0),
  ease_factor NUMERIC(4,2) NOT NULL DEFAULT 2.50 CHECK (ease_factor >= 1.30),
  interval_days INT NOT NULL DEFAULT 0 CHECK (interval_days >= 0),
  due_date DATE NOT NULL,
  version_no INT NOT NULL DEFAULT 1,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  created_by UUID NOT NULL
);
CREATE INDEX learning_srs_cards_due_idx
  ON learning_srs_cards (tenant_id, learner_id, due_date)
  WHERE status = 'active';

CREATE TABLE learning_idempotency_keys (
  tenant_id UUID NOT NULL,
  actor_id UUID NOT NULL,
  operation TEXT NOT NULL,
  key TEXT NOT NULL,
  fingerprint TEXT NOT NULL,
  result_json JSONB NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, actor_id, operation, key)
);

CREATE TABLE learning_events (
  seq BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  tenant_id UUID NOT NULL,
  actor_id UUID NOT NULL,
  action TEXT NOT NULL,
  entity TEXT NOT NULL,
  entity_id UUID NOT NULL,
  summary TEXT NOT NULL,
  at TIMESTAMPTZ NOT NULL DEFAULT now(),
  relayed_at TIMESTAMPTZ -- set by the audit relay after drain
);

-- Row-level security: the API sets app.tenant_id per request/transaction.
DO $$
DECLARE t TEXT;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'learning_courses','learning_lessons','learning_enrollments',
    'learning_quizzes','learning_quiz_attempts','learning_certificates',
    'learning_paths','learning_course_reviews','learning_srs_cards',
    'learning_idempotency_keys','learning_events'
  ] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format(
      'CREATE POLICY %I ON %I USING (tenant_id = current_setting(''app.tenant_id'', true)::uuid)',
      t || '_tenant_isolation', t);
  END LOOP;
END $$;

COMMIT;
