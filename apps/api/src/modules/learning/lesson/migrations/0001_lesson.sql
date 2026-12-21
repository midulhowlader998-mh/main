-- Lesson experience (steps 291-295): lesson_experiences,
-- lesson_content_blocks, lesson_prerequisites,
-- lesson_progress_records, lesson_versions, lesson_audit,
-- lesson_idempotency. The spec names (lessons, lesson_contents,
-- lesson_progress) are prefixed/renamed because the learning core
-- already owns the lesson catalogue and course-catalog owns module
-- lessons; this layer is keyed by the external (course_id, lesson_id)
-- pair and must not duplicate either catalogue. Every row carries
-- tenant_id; composite (tenant_id, id) foreign keys make cross-tenant
-- references impossible, RLS is forced with no permissive policy for
-- the app role (service sets app.tenant_id and the Coordinator adds
-- the scoped policy when wiring). Publish gates, prerequisite cycles,
-- child suitability, external-link allowlisting and evidence rules
-- are enforced in the service; the CHECKs here pin status, block and
-- percent shapes. Versions and audit are append-only: no
-- UPDATE/DELETE grants are issued to the app role here. NOT YET RUN
-- against a live PostgreSQL in this workspace.
BEGIN;

CREATE TABLE lesson_experiences (
  id UUID PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  -- External catalogue keys (learning core / course-catalog own them).
  course_id TEXT NOT NULL,
  lesson_id TEXT NOT NULL,
  title_bn TEXT NOT NULL CHECK (char_length(title_bn) BETWEEN 1 AND 200),
  title_en TEXT NOT NULL CHECK (char_length(title_en) BETWEEN 1 AND 200),
  owner_id TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'draft'
    CHECK (status IN ('draft','published','superseded','archived')),
  revision_no INT NOT NULL DEFAULT 1 CHECK (revision_no >= 1),
  supersedes_id UUID,
  child_suitability TEXT
    CHECK (child_suitability IN ('all_ages','guardian_required','adults_only')),
  min_age INT NOT NULL DEFAULT 0 CHECK (min_age BETWEEN 0 AND 25),
  completion_type TEXT NOT NULL DEFAULT 'all_required'
    CHECK (completion_type IN ('all_required','required_percent')),
  completion_percent INT NOT NULL DEFAULT 100
    CHECK (completion_percent BETWEEN 1 AND 100),
  watch_threshold_percent INT NOT NULL DEFAULT 90
    CHECK (watch_threshold_percent BETWEEN 50 AND 100),
  pass_percent INT NOT NULL DEFAULT 60
    CHECK (pass_percent BETWEEN 1 AND 100),
  version INT NOT NULL DEFAULT 1 CHECK (version >= 1),
  created_by TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  -- A published lesson always declares child suitability.
  CHECK (status <> 'published' OR child_suitability IS NOT NULL),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, supersedes_id)
    REFERENCES lesson_experiences (tenant_id, id)
);
-- One active draft and one published revision per catalogue lesson.
CREATE UNIQUE INDEX lesson_experiences_draft_uq ON lesson_experiences
  (tenant_id, course_id, lesson_id) WHERE status = 'draft';
CREATE UNIQUE INDEX lesson_experiences_published_uq ON lesson_experiences
  (tenant_id, course_id, lesson_id) WHERE status = 'published';
CREATE INDEX lesson_experiences_scope_idx ON lesson_experiences
  (tenant_id, course_id, status);

CREATE TABLE lesson_content_blocks (
  id UUID NOT NULL,
  tenant_id TEXT NOT NULL,
  experience_id UUID NOT NULL,
  type TEXT NOT NULL
    CHECK (type IN ('text','video','audio','exercise','file','external_link')),
  title_bn TEXT NOT NULL CHECK (char_length(title_bn) BETWEEN 1 AND 200),
  title_en TEXT NOT NULL CHECK (char_length(title_en) BETWEEN 1 AND 200),
  position INT NOT NULL CHECK (position BETWEEN 1 AND 10000),
  required BOOLEAN NOT NULL DEFAULT TRUE,
  free_preview BOOLEAN NOT NULL DEFAULT FALSE,
  duration_sec INT NOT NULL DEFAULT 0 CHECK (duration_sec BETWEEN 0 AND 86400),
  body_bn TEXT CHECK (char_length(body_bn) <= 20000),
  body_en TEXT CHECK (char_length(body_en) <= 20000),
  -- Opaque link into the files module. Service redacts it for locked
  -- learners; never in audit/screen.
  media_ref TEXT CHECK (char_length(media_ref) <= 500),
  exercise_ref TEXT CHECK (char_length(exercise_ref) <= 500),
  external_url TEXT CHECK (char_length(external_url) <= 2000),
  source_attribution TEXT CHECK (char_length(source_attribution) <= 500),
  rights_declaration TEXT
    CHECK (rights_declaration IN ('own','licensed','public_domain')),
  -- Block ids repeat across revisions of one lesson so learner
  -- evidence carries over; uniqueness is per experience.
  PRIMARY KEY (tenant_id, experience_id, id),
  UNIQUE (tenant_id, experience_id, position),
  FOREIGN KEY (tenant_id, experience_id)
    REFERENCES lesson_experiences (tenant_id, id)
);

CREATE TABLE lesson_prerequisites (
  tenant_id TEXT NOT NULL,
  experience_id UUID NOT NULL,
  course_id TEXT NOT NULL,
  lesson_id TEXT NOT NULL,
  prerequisite_lesson_id TEXT NOT NULL,
  PRIMARY KEY (tenant_id, experience_id, prerequisite_lesson_id),
  CHECK (prerequisite_lesson_id <> lesson_id),
  FOREIGN KEY (tenant_id, experience_id)
    REFERENCES lesson_experiences (tenant_id, id)
);

CREATE TABLE lesson_progress_records (
  id UUID PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  course_id TEXT NOT NULL,
  lesson_id TEXT NOT NULL,
  learner_id TEXT NOT NULL,
  -- Evidence by block id: readConfirmed / watchedPercent /
  -- bestScorePercent+exerciseVerified. Completion is derived in the
  -- service from the current published rule, never stored as a flag.
  evidence JSONB NOT NULL DEFAULT '{}'::jsonb,
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, course_id, lesson_id, learner_id)
);

CREATE TABLE lesson_versions (
  id UUID PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  experience_id UUID NOT NULL,
  course_id TEXT NOT NULL,
  lesson_id TEXT NOT NULL,
  revision_no INT NOT NULL CHECK (revision_no >= 1),
  title_bn TEXT NOT NULL,
  title_en TEXT NOT NULL,
  block_count INT NOT NULL CHECK (block_count >= 1),
  required_block_count INT NOT NULL CHECK (required_block_count >= 1),
  completion_type TEXT NOT NULL
    CHECK (completion_type IN ('all_required','required_percent')),
  snapshot_hash TEXT NOT NULL,
  published_by TEXT NOT NULL,
  published_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, course_id, lesson_id, revision_no),
  FOREIGN KEY (tenant_id, experience_id)
    REFERENCES lesson_experiences (tenant_id, id)
);

CREATE TABLE lesson_audit (
  id UUID PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  experience_id UUID NOT NULL,
  course_id TEXT NOT NULL,
  lesson_id TEXT NOT NULL,
  actor_id TEXT NOT NULL,
  role TEXT NOT NULL,
  action TEXT NOT NULL,
  detail JSONB NOT NULL DEFAULT '{}'::jsonb,
  at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, experience_id)
    REFERENCES lesson_experiences (tenant_id, id)
);

CREATE TABLE lesson_idempotency (
  tenant_id TEXT NOT NULL,
  actor_id TEXT NOT NULL,
  operation TEXT NOT NULL,
  key TEXT NOT NULL,
  fingerprint TEXT NOT NULL,
  result JSONB NOT NULL,
  PRIMARY KEY (tenant_id, actor_id, operation, key)
);

ALTER TABLE lesson_experiences ENABLE ROW LEVEL SECURITY;
ALTER TABLE lesson_experiences FORCE ROW LEVEL SECURITY;
ALTER TABLE lesson_content_blocks ENABLE ROW LEVEL SECURITY;
ALTER TABLE lesson_content_blocks FORCE ROW LEVEL SECURITY;
ALTER TABLE lesson_prerequisites ENABLE ROW LEVEL SECURITY;
ALTER TABLE lesson_prerequisites FORCE ROW LEVEL SECURITY;
ALTER TABLE lesson_progress_records ENABLE ROW LEVEL SECURITY;
ALTER TABLE lesson_progress_records FORCE ROW LEVEL SECURITY;
ALTER TABLE lesson_versions ENABLE ROW LEVEL SECURITY;
ALTER TABLE lesson_versions FORCE ROW LEVEL SECURITY;
ALTER TABLE lesson_audit ENABLE ROW LEVEL SECURITY;
ALTER TABLE lesson_audit FORCE ROW LEVEL SECURITY;
ALTER TABLE lesson_idempotency ENABLE ROW LEVEL SECURITY;
ALTER TABLE lesson_idempotency FORCE ROW LEVEL SECURITY;

COMMIT;
