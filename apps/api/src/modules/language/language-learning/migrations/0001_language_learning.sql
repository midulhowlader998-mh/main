-- Language learning paths (steps 311-315): language_learning_paths,
-- language_learning_units, language_learning_lessons,
-- language_learning_enrollments, language_learning_progress,
-- language_learning_pronunciation_attempts,
-- language_learning_vocab_attempts, language_learning_audit,
-- language_learning_idempotency. Spec concepts language_courses /
-- language_units / language_progress / pronunciation_attempts live in
-- these tables; vocabulary_items and sentence_frames stay in the
-- existing language module — lessons here hold only references
-- (content_refs JSONB of {kind, refId}), never copied content, so no
-- meaning or licence claim is duplicated or invented. Every row
-- carries tenant_id; composite (tenant_id, id) foreign keys make
-- cross-tenant references impossible, RLS is enabled and forced with
-- no permissive policy for the app role (service sets app.tenant_id
-- and the Coordinator adds the scoped policy when wiring). Publish
-- gates, sequential locking, evidence verification and child
-- suitability are enforced in the service; the CHECKs here pin
-- status, CEFR, direction, suitability and verdict shapes. Progress,
-- attempts and audit are append-only: no UPDATE/DELETE grants are
-- issued to the app role here. NOT YET RUN against a live PostgreSQL
-- in this workspace.
BEGIN;

CREATE TABLE language_learning_paths (
  id UUID PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  slug TEXT NOT NULL CHECK (slug ~ '^[a-z0-9][a-z0-9-]{0,119}$'),
  title_bn TEXT NOT NULL CHECK (char_length(title_bn) BETWEEN 1 AND 200),
  title_en TEXT NOT NULL CHECK (char_length(title_en) BETWEEN 1 AND 200),
  target_language TEXT NOT NULL
    CHECK (target_language ~ '^[a-z]{2,3}(-[A-Za-z]{2,4}){0,2}$'),
  source_language TEXT NOT NULL DEFAULT 'bn'
    CHECK (source_language ~ '^[a-z]{2,3}(-[A-Za-z]{2,4}){0,2}$'),
  cefr_level TEXT NOT NULL
    CHECK (cefr_level IN ('A1','A2','B1','B2','C1','C2')),
  script_direction TEXT NOT NULL DEFAULT 'ltr'
    CHECK (script_direction IN ('ltr','rtl')),
  child_suitability TEXT
    CHECK (child_suitability IN ('all_ages','guardian_required','adults_only')),
  min_age INT NOT NULL DEFAULT 0 CHECK (min_age BETWEEN 0 AND 25),
  status TEXT NOT NULL DEFAULT 'draft'
    CHECK (status IN ('draft','published','archived')),
  owner_id TEXT NOT NULL,
  created_by TEXT NOT NULL,
  version INT NOT NULL DEFAULT 1 CHECK (version >= 1),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK (target_language <> source_language),
  -- A published path always carries its child-suitability marker.
  CHECK (status <> 'published' OR child_suitability IS NOT NULL),
  UNIQUE (tenant_id, id)
);
CREATE UNIQUE INDEX language_learning_paths_slug_uq
  ON language_learning_paths (tenant_id, slug) WHERE status <> 'archived';
CREATE INDEX language_learning_paths_scope_idx
  ON language_learning_paths (tenant_id, status, target_language);

CREATE TABLE language_learning_units (
  id UUID PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  path_id UUID NOT NULL,
  title_bn TEXT NOT NULL CHECK (char_length(title_bn) BETWEEN 1 AND 200),
  title_en TEXT NOT NULL CHECK (char_length(title_en) BETWEEN 1 AND 200),
  position INT NOT NULL CHECK (position BETWEEN 1 AND 10000),
  cefr TEXT NOT NULL CHECK (cefr IN ('A1','A2','B1','B2','C1','C2')),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, path_id, position),
  FOREIGN KEY (tenant_id, path_id)
    REFERENCES language_learning_paths (tenant_id, id)
);

CREATE TABLE language_learning_lessons (
  id UUID PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  path_id UUID NOT NULL,
  unit_id UUID NOT NULL,
  title_bn TEXT NOT NULL CHECK (char_length(title_bn) BETWEEN 1 AND 200),
  title_en TEXT NOT NULL CHECK (char_length(title_en) BETWEEN 1 AND 200),
  position INT NOT NULL CHECK (position BETWEEN 1 AND 10000),
  kind TEXT NOT NULL DEFAULT 'mixed'
    CHECK (kind IN ('vocabulary','sentence','pronunciation','conversation','mixed')),
  -- References into the existing language module's content only:
  -- [{kind: 'vocab'|'frame', refId}]. Content itself never lives here.
  content_refs JSONB NOT NULL DEFAULT '[]'::jsonb
    CHECK (jsonb_typeof(content_refs) = 'array'),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, unit_id, position),
  FOREIGN KEY (tenant_id, path_id)
    REFERENCES language_learning_paths (tenant_id, id),
  FOREIGN KEY (tenant_id, unit_id)
    REFERENCES language_learning_units (tenant_id, id)
);

CREATE TABLE language_learning_enrollments (
  id UUID PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  path_id UUID NOT NULL,
  learner_id TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('active','dropped')),
  enrolled_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, path_id, learner_id),
  FOREIGN KEY (tenant_id, path_id)
    REFERENCES language_learning_paths (tenant_id, id)
);

-- Completion exists only with verified evidence behind it; the service
-- writes a row here solely after the evidence port verifies.
CREATE TABLE language_learning_progress (
  id UUID PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  path_id UUID NOT NULL,
  lesson_id UUID NOT NULL,
  learner_id TEXT NOT NULL,
  evidence_ref TEXT NOT NULL CHECK (char_length(evidence_ref) BETWEEN 1 AND 500),
  completed_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, lesson_id, learner_id),
  FOREIGN KEY (tenant_id, path_id)
    REFERENCES language_learning_paths (tenant_id, id),
  FOREIGN KEY (tenant_id, lesson_id)
    REFERENCES language_learning_lessons (tenant_id, id)
);

CREATE TABLE language_learning_pronunciation_attempts (
  id UUID PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  learner_id TEXT NOT NULL,
  path_id UUID,
  lesson_id UUID,
  target_ref TEXT NOT NULL CHECK (char_length(target_ref) BETWEEN 1 AND 128),
  audio_ref TEXT CHECK (char_length(audio_ref) <= 500),
  mic_denied BOOLEAN NOT NULL DEFAULT FALSE,
  verdict TEXT NOT NULL
    CHECK (verdict IN ('correct','incorrect','uncertain','unavailable','mic_denied')),
  confidence DOUBLE PRECISION CHECK (confidence BETWEEN 0 AND 1),
  client_attempt_id TEXT CHECK (char_length(client_attempt_id) <= 200),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  -- Mic-denied attempts are recorded, never judged; judged verdicts
  -- always carry the judge's confidence.
  CHECK (mic_denied = (verdict = 'mic_denied')),
  CHECK (verdict NOT IN ('correct','incorrect') OR confidence IS NOT NULL),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, path_id)
    REFERENCES language_learning_paths (tenant_id, id),
  FOREIGN KEY (tenant_id, lesson_id)
    REFERENCES language_learning_lessons (tenant_id, id)
);
CREATE UNIQUE INDEX language_learning_pronunciation_client_uq
  ON language_learning_pronunciation_attempts (tenant_id, learner_id, client_attempt_id)
  WHERE client_attempt_id IS NOT NULL;

CREATE TABLE language_learning_vocab_attempts (
  id UUID PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  learner_id TEXT NOT NULL,
  path_id UUID,
  lesson_id UUID,
  ref_id TEXT NOT NULL CHECK (char_length(ref_id) BETWEEN 1 AND 128),
  correct BOOLEAN NOT NULL,
  client_attempt_id TEXT CHECK (char_length(client_attempt_id) <= 200),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, path_id)
    REFERENCES language_learning_paths (tenant_id, id),
  FOREIGN KEY (tenant_id, lesson_id)
    REFERENCES language_learning_lessons (tenant_id, id)
);
CREATE UNIQUE INDEX language_learning_vocab_client_uq
  ON language_learning_vocab_attempts (tenant_id, learner_id, client_attempt_id)
  WHERE client_attempt_id IS NOT NULL;

CREATE TABLE language_learning_audit (
  id UUID PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  path_id UUID,
  actor_id TEXT NOT NULL,
  role TEXT NOT NULL,
  action TEXT NOT NULL,
  detail JSONB NOT NULL DEFAULT '{}'::jsonb,
  at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, path_id)
    REFERENCES language_learning_paths (tenant_id, id)
);

CREATE TABLE language_learning_idempotency (
  tenant_id TEXT NOT NULL,
  actor_id TEXT NOT NULL,
  operation TEXT NOT NULL,
  key TEXT NOT NULL,
  fingerprint TEXT NOT NULL,
  result JSONB NOT NULL,
  PRIMARY KEY (tenant_id, actor_id, operation, key)
);

ALTER TABLE language_learning_paths ENABLE ROW LEVEL SECURITY;
ALTER TABLE language_learning_paths FORCE ROW LEVEL SECURITY;
ALTER TABLE language_learning_units ENABLE ROW LEVEL SECURITY;
ALTER TABLE language_learning_units FORCE ROW LEVEL SECURITY;
ALTER TABLE language_learning_lessons ENABLE ROW LEVEL SECURITY;
ALTER TABLE language_learning_lessons FORCE ROW LEVEL SECURITY;
ALTER TABLE language_learning_enrollments ENABLE ROW LEVEL SECURITY;
ALTER TABLE language_learning_enrollments FORCE ROW LEVEL SECURITY;
ALTER TABLE language_learning_progress ENABLE ROW LEVEL SECURITY;
ALTER TABLE language_learning_progress FORCE ROW LEVEL SECURITY;
ALTER TABLE language_learning_pronunciation_attempts ENABLE ROW LEVEL SECURITY;
ALTER TABLE language_learning_pronunciation_attempts FORCE ROW LEVEL SECURITY;
ALTER TABLE language_learning_vocab_attempts ENABLE ROW LEVEL SECURITY;
ALTER TABLE language_learning_vocab_attempts FORCE ROW LEVEL SECURITY;
ALTER TABLE language_learning_audit ENABLE ROW LEVEL SECURITY;
ALTER TABLE language_learning_audit FORCE ROW LEVEL SECURITY;
ALTER TABLE language_learning_idempotency ENABLE ROW LEVEL SECURITY;
ALTER TABLE language_learning_idempotency FORCE ROW LEVEL SECURITY;

COMMIT;
