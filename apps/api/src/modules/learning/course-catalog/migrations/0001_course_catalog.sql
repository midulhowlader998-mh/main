-- Course catalog (steps 286-290): course_catalog_courses,
-- course_catalog_modules, course_catalog_module_lessons,
-- course_catalog_enrollments, course_catalog_publication_reviews,
-- course_catalog_versions, course_catalog_audit,
-- course_catalog_idempotency. The spec names (courses,
-- course_modules, course_enrollments) carry the course_catalog_
-- prefix because learning_courses/courses_courses already exist and
-- the lesson topic (291-295) works in the same module in parallel.
-- Every row carries tenant_id; composite (tenant_id, id) foreign keys
-- make cross-tenant references impossible, RLS is forced with no
-- permissive policy for the app role (service sets app.tenant_id and
-- the Coordinator adds the scoped policy when wiring). Publish gates,
-- reviewer separation and child suitability are enforced in the
-- service; the CHECKs here pin money, status and suitability shapes.
-- Reviews, versions and audit are append-only: no UPDATE/DELETE
-- grants are issued to the app role here. NOT YET RUN against a live
-- PostgreSQL in this workspace.
BEGIN;

CREATE TABLE course_catalog_courses (
  id UUID PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  slug TEXT NOT NULL CHECK (slug ~ '^[a-z0-9][a-z0-9-]{0,119}$'),
  title_bn TEXT NOT NULL CHECK (char_length(title_bn) BETWEEN 1 AND 200),
  title_en TEXT NOT NULL CHECK (char_length(title_en) BETWEEN 1 AND 200),
  description_bn TEXT CHECK (char_length(description_bn) <= 5000),
  description_en TEXT CHECK (char_length(description_en) <= 5000),
  subject TEXT CHECK (char_length(subject) <= 120),
  level TEXT NOT NULL DEFAULT 'all'
    CHECK (level IN ('beginner','intermediate','advanced','all')),
  institution_type TEXT
    CHECK (institution_type IN ('school','college','madrasa','university','polytechnic','coaching','custom')),
  cover_ref TEXT CHECK (char_length(cover_ref) <= 500),
  price_minor BIGINT NOT NULL DEFAULT 0 CHECK (price_minor >= 0),
  currency TEXT NOT NULL DEFAULT 'BDT' CHECK (currency ~ '^[A-Z]{3}$'),
  child_suitability TEXT
    CHECK (child_suitability IN ('all_ages','guardian_required','adults_only')),
  min_age INT NOT NULL DEFAULT 0 CHECK (min_age BETWEEN 0 AND 25),
  status TEXT NOT NULL DEFAULT 'draft'
    CHECK (status IN ('draft','in_review','published','archived')),
  enrollment_open BOOLEAN NOT NULL DEFAULT TRUE,
  owner_id TEXT NOT NULL,
  edition_no INT NOT NULL DEFAULT 1 CHECK (edition_no >= 1),
  supersedes_id UUID,
  version INT NOT NULL DEFAULT 1 CHECK (version >= 1),
  created_by TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  -- A published course always carries its publish-gate fields.
  CHECK (status <> 'published' OR (
    cover_ref IS NOT NULL AND description_bn IS NOT NULL AND
    description_en IS NOT NULL AND subject IS NOT NULL AND
    child_suitability IS NOT NULL)),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, supersedes_id)
    REFERENCES course_catalog_courses (tenant_id, id)
);
CREATE UNIQUE INDEX course_catalog_courses_slug_uq ON course_catalog_courses
  (tenant_id, slug) WHERE status <> 'archived';
CREATE INDEX course_catalog_courses_scope_idx ON course_catalog_courses
  (tenant_id, status, subject);

CREATE TABLE course_catalog_modules (
  id UUID PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  course_id UUID NOT NULL,
  title_bn TEXT NOT NULL CHECK (char_length(title_bn) BETWEEN 1 AND 200),
  title_en TEXT NOT NULL CHECK (char_length(title_en) BETWEEN 1 AND 200),
  position INT NOT NULL CHECK (position BETWEEN 1 AND 10000),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, course_id, position),
  FOREIGN KEY (tenant_id, course_id)
    REFERENCES course_catalog_courses (tenant_id, id)
);

CREATE TABLE course_catalog_module_lessons (
  id UUID PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  course_id UUID NOT NULL,
  module_id UUID NOT NULL,
  title_bn TEXT NOT NULL CHECK (char_length(title_bn) BETWEEN 1 AND 200),
  title_en TEXT NOT NULL CHECK (char_length(title_en) BETWEEN 1 AND 200),
  kind TEXT NOT NULL DEFAULT 'text'
    CHECK (kind IN ('video','text','audio','exercise','live_recording')),
  position INT NOT NULL CHECK (position BETWEEN 1 AND 10000),
  free_preview BOOLEAN NOT NULL DEFAULT FALSE,
  -- Opaque link into the files module. Service redacts it for
  -- non-enrolled learners except free previews; never in audit/screen.
  content_ref TEXT CHECK (char_length(content_ref) <= 500),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, module_id, position),
  FOREIGN KEY (tenant_id, course_id)
    REFERENCES course_catalog_courses (tenant_id, id),
  FOREIGN KEY (tenant_id, module_id)
    REFERENCES course_catalog_modules (tenant_id, id)
);

CREATE TABLE course_catalog_enrollments (
  id UUID PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  course_id UUID NOT NULL,
  learner_id TEXT NOT NULL,
  status TEXT NOT NULL
    CHECK (status IN ('active','pending_payment','dropped')),
  -- Snapshot at enrollment: later price/edition changes never move it.
  price_minor_snapshot BIGINT NOT NULL CHECK (price_minor_snapshot >= 0),
  currency_snapshot TEXT NOT NULL CHECK (currency_snapshot ~ '^[A-Z]{3}$'),
  edition_no_snapshot INT NOT NULL CHECK (edition_no_snapshot >= 1),
  total_lessons_snapshot INT NOT NULL CHECK (total_lessons_snapshot >= 0),
  completed_lesson_ids JSONB NOT NULL DEFAULT '[]'::jsonb,
  enrolled_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, course_id, learner_id),
  FOREIGN KEY (tenant_id, course_id)
    REFERENCES course_catalog_courses (tenant_id, id)
);

CREATE TABLE course_catalog_publication_reviews (
  id UUID PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  course_id UUID NOT NULL,
  reviewer_id TEXT NOT NULL,
  decision TEXT NOT NULL CHECK (decision IN ('approve','reject')),
  reason TEXT CHECK (char_length(reason) <= 1000),
  at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK (decision <> 'reject' OR reason IS NOT NULL),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, course_id)
    REFERENCES course_catalog_courses (tenant_id, id)
);

CREATE TABLE course_catalog_versions (
  id UUID PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  course_id UUID NOT NULL,
  edition_no INT NOT NULL CHECK (edition_no >= 1),
  title_bn TEXT NOT NULL,
  title_en TEXT NOT NULL,
  price_minor BIGINT NOT NULL CHECK (price_minor >= 0),
  currency TEXT NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
  child_suitability TEXT NOT NULL
    CHECK (child_suitability IN ('all_ages','guardian_required','adults_only')),
  module_count INT NOT NULL CHECK (module_count >= 1),
  lesson_count INT NOT NULL CHECK (lesson_count >= 1),
  published_by TEXT NOT NULL,
  published_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, course_id, edition_no),
  FOREIGN KEY (tenant_id, course_id)
    REFERENCES course_catalog_courses (tenant_id, id)
);

CREATE TABLE course_catalog_audit (
  id UUID PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  course_id UUID NOT NULL,
  actor_id TEXT NOT NULL,
  role TEXT NOT NULL,
  action TEXT NOT NULL,
  detail JSONB NOT NULL DEFAULT '{}'::jsonb,
  at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, course_id)
    REFERENCES course_catalog_courses (tenant_id, id)
);

CREATE TABLE course_catalog_idempotency (
  tenant_id TEXT NOT NULL,
  actor_id TEXT NOT NULL,
  operation TEXT NOT NULL,
  key TEXT NOT NULL,
  fingerprint TEXT NOT NULL,
  result JSONB NOT NULL,
  PRIMARY KEY (tenant_id, actor_id, operation, key)
);

ALTER TABLE course_catalog_courses ENABLE ROW LEVEL SECURITY;
ALTER TABLE course_catalog_courses FORCE ROW LEVEL SECURITY;
ALTER TABLE course_catalog_modules ENABLE ROW LEVEL SECURITY;
ALTER TABLE course_catalog_modules FORCE ROW LEVEL SECURITY;
ALTER TABLE course_catalog_module_lessons ENABLE ROW LEVEL SECURITY;
ALTER TABLE course_catalog_module_lessons FORCE ROW LEVEL SECURITY;
ALTER TABLE course_catalog_enrollments ENABLE ROW LEVEL SECURITY;
ALTER TABLE course_catalog_enrollments FORCE ROW LEVEL SECURITY;
ALTER TABLE course_catalog_publication_reviews ENABLE ROW LEVEL SECURITY;
ALTER TABLE course_catalog_publication_reviews FORCE ROW LEVEL SECURITY;
ALTER TABLE course_catalog_versions ENABLE ROW LEVEL SECURITY;
ALTER TABLE course_catalog_versions FORCE ROW LEVEL SECURITY;
ALTER TABLE course_catalog_audit ENABLE ROW LEVEL SECURITY;
ALTER TABLE course_catalog_audit FORCE ROW LEVEL SECURITY;
ALTER TABLE course_catalog_idempotency ENABLE ROW LEVEL SECURITY;
ALTER TABLE course_catalog_idempotency FORCE ROW LEVEL SECURITY;

COMMIT;
