-- Mobile learning (steps 356-360): learning_mobile_sessions,
-- learning_mobile_device_preferences,
-- learning_mobile_lesson_media_variants, learning_mobile_sync_queue,
-- learning_mobile_progress, learning_mobile_push_subscriptions,
-- learning_mobile_audit, learning_mobile_idempotency. The spec names
-- (mobile_sessions, device_preferences, lesson_media_variants)
-- carry the learning_mobile_ prefix because neighbouring learning
-- topics work in the same module in parallel. Progress/completion
-- rows exist only from progressRecorder confirmations; the sync
-- queue records every offline event with its outcome, pending
-- included, so nothing is claimed sent or completed before it is.
-- Every row carries tenant_id; RLS is enabled and forced with no
-- permissive policy for the app role (service sets app.tenant_id
-- and the Coordinator adds the scoped policy when wiring). Queue
-- and audit are append-only: no UPDATE/DELETE grants are issued to
-- the app role here (queue status transitions are service writes
-- under the Coordinator's scoped policy). Child-data minimisation:
-- no location, device model/serial, contact or birthdate columns
-- exist; the binding token and the push token are never stored —
-- a token hash and a provider subscription id only.
-- NOT YET RUN against a live PostgreSQL in this workspace.
BEGIN;

-- One row per device binding; rotation/revocation flips status,
-- rows are never deleted, so a dead token stays dead.
CREATE TABLE learning_mobile_sessions (
  id UUID PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  device_id TEXT NOT NULL CHECK (char_length(device_id) <= 128),
  label TEXT CHECK (label IS NULL OR char_length(label) <= 40),
  token_hash TEXT NOT NULL CHECK (char_length(token_hash) <= 128),
  status TEXT NOT NULL DEFAULT 'active'
    CHECK (status IN ('active','revoked','locked')),
  failed_attempts INT NOT NULL DEFAULT 0 CHECK (failed_attempts >= 0),
  last_seq BIGINT NOT NULL DEFAULT 0 CHECK (last_seq >= 0),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  last_seen_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id)
);
CREATE INDEX learning_mobile_sessions_scope_idx
  ON learning_mobile_sessions (tenant_id, user_id, device_id, status);

CREATE TABLE learning_mobile_device_preferences (
  tenant_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  device_id TEXT NOT NULL CHECK (char_length(device_id) <= 128),
  locale TEXT NOT NULL DEFAULT 'bn' CHECK (locale IN ('bn','en')),
  data_saver BOOLEAN NOT NULL DEFAULT false,
  text_scale NUMERIC(3,2) NOT NULL DEFAULT 1
    CHECK (text_scale IN (1, 1.15, 1.3)),
  reduce_motion BOOLEAN NOT NULL DEFAULT false,
  PRIMARY KEY (tenant_id, user_id, device_id)
);

-- Cache of catalog-provided variant metadata only; never invented
-- here and never served as fresh when the catalog is unavailable.
CREATE TABLE learning_mobile_lesson_media_variants (
  tenant_id TEXT NOT NULL,
  lesson_id TEXT NOT NULL CHECK (char_length(lesson_id) <= 128),
  variant_id TEXT NOT NULL CHECK (char_length(variant_id) <= 128),
  kind TEXT NOT NULL CHECK (kind IN ('video','audio','image','document')),
  quality TEXT NOT NULL CHECK (quality IN ('low','standard','high')),
  bytes BIGINT NOT NULL CHECK (bytes > 0),
  url TEXT NOT NULL CHECK (url LIKE 'https://%' AND char_length(url) <= 2048),
  recorded_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, lesson_id, variant_id)
);

-- The recorded offline queue: every submitted event, with the
-- outcome the conflict rules gave it. One client event id counts
-- once per device, however often it is re-sent.
CREATE TABLE learning_mobile_sync_queue (
  id UUID PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  learner_id TEXT NOT NULL,
  device_id TEXT NOT NULL CHECK (char_length(device_id) <= 128),
  client_event_id TEXT NOT NULL CHECK (char_length(client_event_id) <= 128),
  lesson_id TEXT NOT NULL CHECK (char_length(lesson_id) <= 128),
  client_seq BIGINT NOT NULL CHECK (client_seq >= 0),
  position_seconds INT NOT NULL DEFAULT 0
    CHECK (position_seconds BETWEEN 0 AND 86400),
  completed BOOLEAN NOT NULL DEFAULT false,
  payload_hash TEXT NOT NULL CHECK (char_length(payload_hash) <= 128),
  status TEXT NOT NULL
    CHECK (status IN ('applied','conflict','rejected','pending')),
  reason TEXT CHECK (reason IS NULL OR char_length(reason) <= 64),
  recorded_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, learner_id, device_id, client_event_id)
);
CREATE INDEX learning_mobile_queue_scope_idx
  ON learning_mobile_sync_queue (tenant_id, learner_id, device_id, status);

-- Mirror of recorder-confirmed progress only; position never
-- regresses and completion, once true, stays true.
CREATE TABLE learning_mobile_progress (
  tenant_id TEXT NOT NULL,
  learner_id TEXT NOT NULL,
  lesson_id TEXT NOT NULL CHECK (char_length(lesson_id) <= 128),
  position_seconds INT NOT NULL DEFAULT 0
    CHECK (position_seconds BETWEEN 0 AND 86400),
  completed BOOLEAN NOT NULL DEFAULT false,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, learner_id, lesson_id)
);

-- Provider subscription id only; the push token itself lives with
-- the push provider, never in this database.
CREATE TABLE learning_mobile_push_subscriptions (
  tenant_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  device_id TEXT NOT NULL CHECK (char_length(device_id) <= 128),
  subscription_id TEXT NOT NULL CHECK (char_length(subscription_id) <= 128),
  at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, user_id, device_id)
);

CREATE TABLE learning_mobile_audit (
  id UUID PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  learner_id TEXT NOT NULL,
  actor_id TEXT NOT NULL,
  role TEXT NOT NULL,
  action TEXT NOT NULL,
  detail JSONB NOT NULL DEFAULT '{}'::jsonb,
  at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id)
);

CREATE TABLE learning_mobile_idempotency (
  tenant_id TEXT NOT NULL,
  actor_id TEXT NOT NULL,
  operation TEXT NOT NULL,
  key TEXT NOT NULL,
  fingerprint TEXT NOT NULL,
  result JSONB NOT NULL,
  PRIMARY KEY (tenant_id, actor_id, operation, key)
);

ALTER TABLE learning_mobile_sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE learning_mobile_sessions FORCE ROW LEVEL SECURITY;
ALTER TABLE learning_mobile_device_preferences ENABLE ROW LEVEL SECURITY;
ALTER TABLE learning_mobile_device_preferences FORCE ROW LEVEL SECURITY;
ALTER TABLE learning_mobile_lesson_media_variants ENABLE ROW LEVEL SECURITY;
ALTER TABLE learning_mobile_lesson_media_variants FORCE ROW LEVEL SECURITY;
ALTER TABLE learning_mobile_sync_queue ENABLE ROW LEVEL SECURITY;
ALTER TABLE learning_mobile_sync_queue FORCE ROW LEVEL SECURITY;
ALTER TABLE learning_mobile_progress ENABLE ROW LEVEL SECURITY;
ALTER TABLE learning_mobile_progress FORCE ROW LEVEL SECURITY;
ALTER TABLE learning_mobile_push_subscriptions ENABLE ROW LEVEL SECURITY;
ALTER TABLE learning_mobile_push_subscriptions FORCE ROW LEVEL SECURITY;
ALTER TABLE learning_mobile_audit ENABLE ROW LEVEL SECURITY;
ALTER TABLE learning_mobile_audit FORCE ROW LEVEL SECURITY;
ALTER TABLE learning_mobile_idempotency ENABLE ROW LEVEL SECURITY;
ALTER TABLE learning_mobile_idempotency FORCE ROW LEVEL SECURITY;

COMMIT;
