-- Language module schema (PostgreSQL). Owner: language module only.
-- Language learning: SRS vocabulary cards, sentence-frame drills and
-- progress. tenant_id + RLS on every tenant table.
--
-- Honesty in the schema: content rows carry mandatory `source`
-- provenance and learners only ever read status='published' (enforced
-- in service.js); XP/streak on the enrollment are only ever written
-- from a real attempt row in language_attempts; the CEFR figure is
-- derived from mature cards over the published catalogue, never
-- stored as a claimed proficiency level.
-- Written but NOT yet run against a live PostgreSQL in this
-- workspace — apply to a scratch database first (see README).

BEGIN;

CREATE TABLE language_enrollments (
  id                   text PRIMARY KEY,
  tenant_id            text NOT NULL,
  learner_id           text NOT NULL,
  language_code        text NOT NULL CHECK (language_code ~ '^[a-z]{2,3}(-[A-Za-z]{2,4}){0,2}$'),
  source_language_code text NOT NULL DEFAULT 'bn'
                         CHECK (source_language_code ~ '^[a-z]{2,3}(-[A-Za-z]{2,4}){0,2}$'),
  daily_goal_xp        integer NOT NULL DEFAULT 50 CHECK (daily_goal_xp BETWEEN 10 AND 500),
  daily_new_limit      integer NOT NULL DEFAULT 20 CHECK (daily_new_limit BETWEEN 1 AND 100),
  xp                   bigint NOT NULL DEFAULT 0 CHECK (xp >= 0),
  streak_days          integer NOT NULL DEFAULT 0 CHECK (streak_days >= 0),
  last_activity_date   date,
  version              integer NOT NULL DEFAULT 1 CHECK (version >= 1),
  created_at           timestamptz NOT NULL DEFAULT now(),
  updated_at           timestamptz NOT NULL DEFAULT now(),
  CHECK (language_code <> source_language_code),
  UNIQUE (tenant_id, learner_id, language_code)
);
CREATE INDEX language_enrollments_learner
  ON language_enrollments (tenant_id, learner_id);

CREATE TABLE language_vocab (
  id            text PRIMARY KEY,
  tenant_id     text NOT NULL,
  language_code text NOT NULL,
  term          text NOT NULL CHECK (char_length(term) BETWEEN 1 AND 200),
  meaning_bn    text NOT NULL CHECK (char_length(meaning_bn) BETWEEN 1 AND 500),
  example       text CHECK (example IS NULL OR char_length(example) <= 500),
  example_bn    text CHECK (example_bn IS NULL OR char_length(example_bn) <= 500),
  cefr          text NOT NULL CHECK (cefr IN ('A1', 'A2', 'B1', 'B2', 'C1', 'C2')),
  skill         text NOT NULL DEFAULT 'vocabulary'
                  CHECK (skill IN ('vocabulary', 'grammar', 'phrase')),
  source        text NOT NULL CHECK (char_length(source) BETWEEN 1 AND 500),
  status        text NOT NULL DEFAULT 'draft'
                  CHECK (status IN ('draft', 'published', 'archived')),
  created_by    text NOT NULL,
  version       integer NOT NULL DEFAULT 1 CHECK (version >= 1),
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX language_vocab_catalogue
  ON language_vocab (tenant_id, language_code, status, cefr, created_at);
-- One live entry per term+level per tenant (import dedupe; the service
-- dedupes on the normalised term, this index guards the exact term).
CREATE UNIQUE INDEX language_vocab_once
  ON language_vocab (tenant_id, language_code, lower(term), cefr)
  WHERE status <> 'archived';

CREATE TABLE language_frames (
  id            text PRIMARY KEY,
  tenant_id     text NOT NULL,
  language_code text NOT NULL,
  cefr          text NOT NULL CHECK (cefr IN ('A1', 'A2', 'B1', 'B2', 'C1', 'C2')),
  pattern       text NOT NULL CHECK (char_length(pattern) BETWEEN 1 AND 300),
  gloss_bn      text CHECK (gloss_bn IS NULL OR char_length(gloss_bn) <= 300),
  -- { slotName: { promptBn, options: [{ value, glossBn }] } }, >=2 options
  -- per slot and every pattern slot declared — validated in frames.js.
  slots         jsonb NOT NULL,
  -- [{ kind, pattern, instructionBn, instructionEn }] over the same slots.
  transforms    jsonb NOT NULL DEFAULT '[]',
  alternatives  jsonb NOT NULL DEFAULT '[]',
  source        text NOT NULL CHECK (char_length(source) BETWEEN 1 AND 500),
  status        text NOT NULL DEFAULT 'draft'
                  CHECK (status IN ('draft', 'published', 'archived')),
  created_by    text NOT NULL,
  version       integer NOT NULL DEFAULT 1 CHECK (version >= 1),
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX language_frames_catalogue
  ON language_frames (tenant_id, language_code, status, cefr, created_at);
CREATE UNIQUE INDEX language_frames_once
  ON language_frames (tenant_id, language_code, lower(pattern), cefr)
  WHERE status <> 'archived';

CREATE TABLE language_cards (
  id                text PRIMARY KEY,
  tenant_id         text NOT NULL,
  learner_id        text NOT NULL,
  enrollment_id     text NOT NULL REFERENCES language_enrollments(id),
  vocab_id          text NOT NULL REFERENCES language_vocab(id),
  language_code     text NOT NULL,
  repetitions       integer NOT NULL DEFAULT 0 CHECK (repetitions >= 0),
  ease_factor       numeric(4, 2) NOT NULL DEFAULT 2.50 CHECK (ease_factor >= 1.30),
  interval_days     integer NOT NULL DEFAULT 0 CHECK (interval_days >= 0),
  due_date          date NOT NULL,
  lapses            integer NOT NULL DEFAULT 0 CHECK (lapses >= 0),
  reviews           integer NOT NULL DEFAULT 0 CHECK (reviews >= 0),
  last_grade        integer CHECK (last_grade IS NULL OR last_grade BETWEEN 0 AND 5),
  last_reviewed_date date,
  introduced_date   date NOT NULL,
  suspended         boolean NOT NULL DEFAULT false,  -- leech suspension
  version           integer NOT NULL DEFAULT 1 CHECK (version >= 1),
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz NOT NULL DEFAULT now(),
  UNIQUE (enrollment_id, vocab_id)
);
CREATE INDEX language_cards_due
  ON language_cards (enrollment_id, due_date) WHERE NOT suspended;
CREATE INDEX language_cards_introduced
  ON language_cards (enrollment_id, introduced_date);

CREATE TABLE language_drills (
  id             text PRIMARY KEY,
  tenant_id      text NOT NULL,
  learner_id     text NOT NULL,
  enrollment_id  text NOT NULL REFERENCES language_enrollments(id),
  frame_id       text NOT NULL REFERENCES language_frames(id),
  language_code  text NOT NULL,
  kind           text NOT NULL CHECK (kind IN ('substitution', 'transform')),
  transform_kind text CHECK (transform_kind IS NULL OR transform_kind IN
                   ('question', 'negative', 'past', 'future', 'plural', 'polite', 'other')),
  slot_values    jsonb NOT NULL,
  -- Server-side only until answered; never returned in the prompt.
  expected       text NOT NULL,
  alternatives   jsonb NOT NULL DEFAULT '[]',
  drill_date     date NOT NULL,
  status         text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'answered')),
  answered_at    timestamptz,
  created_at     timestamptz NOT NULL DEFAULT now(),
  CHECK ((kind = 'transform') = (transform_kind IS NOT NULL)),
  CHECK ((status = 'answered') = (answered_at IS NOT NULL))
);
CREATE INDEX language_drills_learner
  ON language_drills (tenant_id, learner_id, created_at DESC);

-- One row per real review/drill attempt; XP and streak derive from these.
CREATE TABLE language_attempts (
  id                text PRIMARY KEY,
  tenant_id         text NOT NULL,
  learner_id        text NOT NULL,
  enrollment_id     text NOT NULL REFERENCES language_enrollments(id),
  language_code     text NOT NULL,
  type              text NOT NULL CHECK (type IN ('review', 'drill')),
  card_id           text REFERENCES language_cards(id),
  frame_id          text REFERENCES language_frames(id),
  drill_id          text REFERENCES language_drills(id),
  client_attempt_id text,
  attempt_date      date NOT NULL,
  grade             integer CHECK (grade IS NULL OR grade BETWEEN 0 AND 5),
  correct           boolean NOT NULL,
  xp_granted        integer NOT NULL DEFAULT 0 CHECK (xp_granted >= 0),
  result            jsonb NOT NULL,  -- original result, for idempotent replay
  created_at        timestamptz NOT NULL DEFAULT now(),
  CHECK ((type = 'review') = (card_id IS NOT NULL)),
  CHECK ((type = 'drill') = (drill_id IS NOT NULL)),
  CHECK (type <> 'review' OR grade IS NOT NULL)
);
-- Idempotent attempts: one row per client id per learner.
CREATE UNIQUE INDEX language_attempt_once
  ON language_attempts (tenant_id, learner_id, client_attempt_id)
  WHERE client_attempt_id IS NOT NULL;
CREATE INDEX language_attempts_day
  ON language_attempts (enrollment_id, attempt_date);
CREATE INDEX language_attempts_learner
  ON language_attempts (tenant_id, learner_id, created_at DESC);

-- Append-only audit/outbox events (content ops, kill-switch, resets).
CREATE TABLE language_events (
  id          text PRIMARY KEY,
  tenant_id   text NOT NULL,
  actor_id    text NOT NULL,
  action      text NOT NULL,
  target_type text NOT NULL,
  target_id   text NOT NULL,
  reason      text,
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX language_events_tenant ON language_events (tenant_id, created_at);

-- Kill-switch: scope 'module' or a feature flag. While disabled,
-- mutations fail honestly; reads/progress stay available.
CREATE TABLE language_kill_switches (
  scope      text PRIMARY KEY CHECK (scope IN
               ('module', 'reviews', 'drills', 'contentImport')),
  enabled    boolean NOT NULL DEFAULT true,
  updated_by text,
  reason     text,
  updated_at timestamptz NOT NULL DEFAULT now()
);
INSERT INTO language_kill_switches (scope) VALUES
  ('module'), ('reviews'), ('drills'), ('contentImport');

ALTER TABLE language_enrollments ENABLE ROW LEVEL SECURITY;
ALTER TABLE language_vocab       ENABLE ROW LEVEL SECURITY;
ALTER TABLE language_frames      ENABLE ROW LEVEL SECURITY;
ALTER TABLE language_cards       ENABLE ROW LEVEL SECURITY;
ALTER TABLE language_drills      ENABLE ROW LEVEL SECURITY;
ALTER TABLE language_attempts    ENABLE ROW LEVEL SECURITY;
ALTER TABLE language_events      ENABLE ROW LEVEL SECURITY;
-- language_kill_switches is platform ops state, not tenant data;
-- reachable only through the ops/admin path, never user APIs.

CREATE POLICY language_tenant_isolation ON language_enrollments
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
CREATE POLICY language_tenant_isolation ON language_vocab
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
CREATE POLICY language_tenant_isolation ON language_frames
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
CREATE POLICY language_tenant_isolation ON language_cards
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
CREATE POLICY language_tenant_isolation ON language_drills
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
CREATE POLICY language_tenant_isolation ON language_attempts
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
CREATE POLICY language_tenant_isolation ON language_events
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));

COMMIT;
