-- Reputation link (steps 451-455): reputation_link_events,
-- _appeals, _corrections, _audit, _idempotency. Prefixed to stay
-- disjoint from the existing reputation module's tables. An event
-- row exists only for a host-verified recorded source event:
-- (tenant_id, source_type, source_id) is unique forever, subject
-- and counterpart are copied from the port proof by the service,
-- and subject <> counterpart at the row level too. There is NO
-- score, weight, tier or count column anywhere: summaries are
-- recomputed from counted rows under a named formula version, so
-- a stored fake score cannot be shown. Every row carries
-- tenant_id; composite (tenant_id, id) foreign keys make
-- cross-tenant references impossible, RLS is forced with no
-- permissive policy for the app role (service sets app.tenant_id
-- and the Coordinator adds the scoped policy when wiring).
-- Corrections and audit are append-only; status transitions are
-- the only updates the service performs. NOT YET RUN against a
-- live PostgreSQL in this workspace.
BEGIN;

CREATE TABLE reputation_link_events (
  id UUID PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  seq BIGINT NOT NULL,
  source_type TEXT NOT NULL CHECK (source_type IN (
    'review_received','work_completed','work_cancelled',
    'dispute_won','dispute_lost','delivery_on_time',
    'delivery_late','policy_violation')),
  source_id TEXT NOT NULL,
  subject_id TEXT NOT NULL,
  counterpart_id TEXT,
  rating INT CHECK (rating BETWEEN 1 AND 5),
  occurred_at TIMESTAMPTZ NOT NULL,
  recorded_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  status TEXT NOT NULL DEFAULT 'counted' CHECK (status IN (
    'counted','flagged','suspended_appeal','overturned',
    'rejected','corrected')),
  prior_status TEXT CHECK (prior_status IN (
    'counted','flagged')),
  flags JSONB NOT NULL DEFAULT '[]'::jsonb,
  prev_hash TEXT NOT NULL,
  hash TEXT NOT NULL,
  version INT NOT NULL DEFAULT 1 CHECK (version >= 1),
  CHECK (counterpart_id IS NULL OR counterpart_id <> subject_id),
  CHECK (source_type = 'policy_violation'
    OR counterpart_id IS NOT NULL),
  CHECK ((source_type = 'review_received') = (rating IS NOT NULL)),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, seq)
);
-- One recorded event per verified source, whatever its later status.
CREATE UNIQUE INDEX reputation_link_events_source_uq
  ON reputation_link_events (tenant_id, source_type, source_id);
CREATE INDEX reputation_link_events_subject_idx
  ON reputation_link_events (tenant_id, subject_id, status);
CREATE INDEX reputation_link_events_pair_idx
  ON reputation_link_events
  (tenant_id, subject_id, counterpart_id, recorded_at);

CREATE TABLE reputation_link_appeals (
  id UUID PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  event_id UUID NOT NULL,
  appellant_id TEXT NOT NULL,
  reason TEXT NOT NULL
    CHECK (char_length(reason) BETWEEN 10 AND 1000),
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN (
    'open','upheld','rejected','final_open',
    'final_upheld','final_rejected')),
  decided_by TEXT,
  decision_reason TEXT
    CHECK (char_length(decision_reason) BETWEEN 10 AND 1000),
  final_appeal_by TIMESTAMPTZ,
  final_reason TEXT
    CHECK (char_length(final_reason) BETWEEN 10 AND 1000),
  final_decided_by TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  version INT NOT NULL DEFAULT 1 CHECK (version >= 1),
  CHECK (final_decided_by IS NULL OR decided_by IS NULL
    OR final_decided_by <> decided_by),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, event_id)
    REFERENCES reputation_link_events (tenant_id, id)
);
-- One appeal per event ever: no suspend/withdraw/reopen cycle.
CREATE UNIQUE INDEX reputation_link_appeals_event_uq
  ON reputation_link_appeals (tenant_id, event_id);

CREATE TABLE reputation_link_corrections (
  id UUID PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  event_id UUID NOT NULL,
  correction_ref TEXT NOT NULL,
  reason TEXT NOT NULL
    CHECK (char_length(reason) BETWEEN 10 AND 1000),
  by_user_id TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, event_id)
    REFERENCES reputation_link_events (tenant_id, id)
);

CREATE TABLE reputation_link_audit (
  id UUID PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  event_id UUID,
  actor_id TEXT NOT NULL,
  role TEXT NOT NULL,
  action TEXT NOT NULL,
  detail JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, event_id)
    REFERENCES reputation_link_events (tenant_id, id)
);

CREATE TABLE reputation_link_idempotency (
  tenant_id TEXT NOT NULL,
  actor_id TEXT NOT NULL,
  key TEXT NOT NULL,
  fingerprint TEXT NOT NULL,
  event_id UUID NOT NULL,
  PRIMARY KEY (tenant_id, actor_id, key),
  FOREIGN KEY (tenant_id, event_id)
    REFERENCES reputation_link_events (tenant_id, id)
);

ALTER TABLE reputation_link_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE reputation_link_events FORCE ROW LEVEL SECURITY;
ALTER TABLE reputation_link_appeals ENABLE ROW LEVEL SECURITY;
ALTER TABLE reputation_link_appeals FORCE ROW LEVEL SECURITY;
ALTER TABLE reputation_link_corrections ENABLE ROW LEVEL SECURITY;
ALTER TABLE reputation_link_corrections FORCE ROW LEVEL SECURITY;
ALTER TABLE reputation_link_audit ENABLE ROW LEVEL SECURITY;
ALTER TABLE reputation_link_audit FORCE ROW LEVEL SECURITY;
ALTER TABLE reputation_link_idempotency ENABLE ROW LEVEL SECURITY;
ALTER TABLE reputation_link_idempotency FORCE ROW LEVEL SECURITY;

COMMIT;
