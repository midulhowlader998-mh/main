-- Learning streak (steps 326-330): learning_streak_activity_events,
-- learning_streak_activity_days, learning_streak_snapshots,
-- learning_streak_freezes, learning_streak_audit,
-- learning_streak_idempotency. The spec names (activity_events,
-- learning_activity_days, streak_snapshots, streak_freezes) carry
-- the learning_streak_ prefix because neighbouring learning topics
-- work in the same module in parallel. The streak derives from
-- recorded, verifier-confirmed meaningful events only; snapshots are
-- a stored copy of one calculation, never a second truth; a freeze
-- day is never an active day. Every row carries tenant_id; RLS is
-- enabled and forced with no permissive policy for the app role
-- (service sets app.tenant_id and the Coordinator adds the scoped
-- policy when wiring). Events, audit, freezes and snapshots are
-- append-only: no UPDATE/DELETE grants are issued to the app role
-- here. Child-data minimisation: no name, contact, age or device
-- columns exist — the source reference is a hash only. The local
-- date and timezone are the server's, recorded per day and never
-- rewritten, so a timezone change cannot backdate activity.
-- NOT YET RUN against a live PostgreSQL in this workspace.
BEGIN;

CREATE TABLE learning_streak_activity_events (
  id UUID PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  learner_id TEXT NOT NULL,
  type TEXT NOT NULL
    CHECK (type IN ('lesson_completed','exercise_submitted',
                    'practice_completed','assessment_submitted',
                    'review_completed')),
  -- Only verifier-confirmed events are stored; opening a screen is
  -- not an event type here, so it can never fabricate a streak day.
  source_hash TEXT NOT NULL CHECK (char_length(source_hash) <= 128),
  local_date DATE NOT NULL,
  timezone TEXT NOT NULL CHECK (char_length(timezone) <= 64),
  at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  -- One recorded source event counts once, however often it is sent.
  UNIQUE (tenant_id, learner_id, source_hash)
);
CREATE INDEX learning_streak_events_scope_idx
  ON learning_streak_activity_events (tenant_id, learner_id, local_date);

-- Derived per-day rollup from events; one row per learner per local
-- day, rewritten only by the service, never edited by callers.
CREATE TABLE learning_streak_activity_days (
  tenant_id TEXT NOT NULL,
  learner_id TEXT NOT NULL,
  local_date DATE NOT NULL,
  timezone TEXT NOT NULL CHECK (char_length(timezone) <= 64),
  event_count INT NOT NULL DEFAULT 0 CHECK (event_count >= 0),
  PRIMARY KEY (tenant_id, learner_id, local_date)
);

CREATE TABLE learning_streak_snapshots (
  id UUID PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  learner_id TEXT NOT NULL,
  local_date DATE NOT NULL,
  timezone TEXT NOT NULL CHECK (char_length(timezone) <= 64),
  current_streak INT NOT NULL CHECK (current_streak >= 0),
  best_streak INT NOT NULL CHECK (best_streak >= 0),
  total_active_days INT NOT NULL CHECK (total_active_days >= 0),
  total_frozen_days INT NOT NULL CHECK (total_frozen_days >= 0),
  freeze_credits INT NOT NULL CHECK (freeze_credits BETWEEN 0 AND 2),
  at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK (best_streak >= current_streak),
  UNIQUE (tenant_id, id)
);
CREATE INDEX learning_streak_snapshots_scope_idx
  ON learning_streak_snapshots (tenant_id, learner_id, at);

-- Freeze exists only as the schedule rule (earned per 7 covered
-- days, bank capped at 2, bridges exactly one missed day); there is
-- no manual freeze/repair row type.
CREATE TABLE learning_streak_freezes (
  id UUID PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  learner_id TEXT NOT NULL,
  local_date DATE NOT NULL,
  reason TEXT NOT NULL CHECK (reason IN ('earned_weekly_bridge')),
  at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, learner_id, local_date)
);

CREATE TABLE learning_streak_settings (
  tenant_id TEXT NOT NULL,
  learner_id TEXT NOT NULL,
  weekly_goal_days INT NOT NULL DEFAULT 5
    CHECK (weekly_goal_days BETWEEN 1 AND 7),
  PRIMARY KEY (tenant_id, learner_id)
);

CREATE TABLE learning_streak_pauses (
  id UUID PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  learner_id TEXT NOT NULL,
  start_date DATE NOT NULL,
  end_date DATE NOT NULL,
  at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK (end_date >= start_date),
  CHECK (end_date - start_date <= 13),
  UNIQUE (tenant_id, id)
);
CREATE INDEX learning_streak_pauses_scope_idx
  ON learning_streak_pauses (tenant_id, learner_id, start_date);

CREATE TABLE learning_streak_audit (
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

CREATE TABLE learning_streak_idempotency (
  tenant_id TEXT NOT NULL,
  actor_id TEXT NOT NULL,
  operation TEXT NOT NULL,
  key TEXT NOT NULL,
  fingerprint TEXT NOT NULL,
  result JSONB NOT NULL,
  PRIMARY KEY (tenant_id, actor_id, operation, key)
);

ALTER TABLE learning_streak_activity_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE learning_streak_activity_events FORCE ROW LEVEL SECURITY;
ALTER TABLE learning_streak_activity_days ENABLE ROW LEVEL SECURITY;
ALTER TABLE learning_streak_activity_days FORCE ROW LEVEL SECURITY;
ALTER TABLE learning_streak_snapshots ENABLE ROW LEVEL SECURITY;
ALTER TABLE learning_streak_snapshots FORCE ROW LEVEL SECURITY;
ALTER TABLE learning_streak_freezes ENABLE ROW LEVEL SECURITY;
ALTER TABLE learning_streak_freezes FORCE ROW LEVEL SECURITY;
ALTER TABLE learning_streak_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE learning_streak_settings FORCE ROW LEVEL SECURITY;
ALTER TABLE learning_streak_pauses ENABLE ROW LEVEL SECURITY;
ALTER TABLE learning_streak_pauses FORCE ROW LEVEL SECURITY;
ALTER TABLE learning_streak_audit ENABLE ROW LEVEL SECURITY;
ALTER TABLE learning_streak_audit FORCE ROW LEVEL SECURITY;
ALTER TABLE learning_streak_idempotency ENABLE ROW LEVEL SECURITY;
ALTER TABLE learning_streak_idempotency FORCE ROW LEVEL SECURITY;

COMMIT;
