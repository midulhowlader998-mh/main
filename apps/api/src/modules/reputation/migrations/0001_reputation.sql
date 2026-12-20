-- Reputation module schema (PostgreSQL). Owner: reputation module only.
-- Portable by design: reputation belongs to the subject across every surface,
-- so these tables are intentionally NOT tenant-scoped. Access goes through
-- the service (privacy settings + aggregate-only public views), never raw
-- table reads from user APIs. The event ledger is append-only: corrections
-- are new rows (event_reversed / event_rejected / sanction_lifted), enforced
-- by trigger below and by the hash chain (seq + prev_hash + hash).

BEGIN;

CREATE TABLE reputation_events (
  id              text PRIMARY KEY,
  seq             bigint NOT NULL UNIQUE CHECK (seq >= 1),
  subject_id      text NOT NULL,
  actor_id        text NOT NULL,
  type            text NOT NULL CHECK (type IN (
                    'review','endorsement','transaction_completed',
                    'transaction_disputed','content_approved','content_removed',
                    'verification_completed','sanction','sanction_lifted',
                    'event_cleared','event_rejected','event_reversed',
                    'dispute_opened','dispute_resolved')),
  context         text NOT NULL DEFAULT 'general' CHECK (context IN
                    ('commerce','learning','community','creator','developer','general')),
  rating          smallint CHECK (rating BETWEEN 1 AND 5),
  reference_id    text,
  target_event_id text REFERENCES reputation_events(id),
  disposition     text NOT NULL DEFAULT 'accepted'
                    CHECK (disposition IN ('accepted','flagged')),
  flags           jsonb NOT NULL DEFAULT '[]',
  metadata        jsonb,
  idempotency_key text NOT NULL UNIQUE,
  prev_hash       char(64) NOT NULL,
  hash            char(64) NOT NULL UNIQUE,
  created_at      timestamptz NOT NULL DEFAULT now(),
  CHECK ((type = 'review') = (rating IS NOT NULL)),
  CHECK (type NOT IN ('review','endorsement','transaction_completed',
                      'transaction_disputed') OR reference_id IS NOT NULL),
  CHECK (type NOT IN ('sanction_lifted','event_cleared','event_rejected',
                      'event_reversed','dispute_opened','dispute_resolved')
         OR target_event_id IS NOT NULL),
  CHECK (actor_id <> subject_id OR type NOT IN
         ('review','endorsement','transaction_completed','transaction_disputed'))
);
CREATE INDEX reputation_events_subject ON reputation_events (subject_id, created_at);
CREATE INDEX reputation_events_actor ON reputation_events (actor_id, created_at);
-- One peer event per actor/subject/type/reference (duplicate-review guard).
CREATE UNIQUE INDEX reputation_events_peer_reference
  ON reputation_events (actor_id, subject_id, type, reference_id)
  WHERE reference_id IS NOT NULL;

CREATE OR REPLACE FUNCTION reputation_events_append_only() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'reputation_events is append-only; append a correcting event';
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER reputation_events_no_update
  BEFORE UPDATE OR DELETE ON reputation_events
  FOR EACH ROW EXECUTE FUNCTION reputation_events_append_only();

CREATE TABLE reputation_disputes (
  id            text PRIMARY KEY,
  event_id      text NOT NULL REFERENCES reputation_events(id),
  subject_id    text NOT NULL,
  actor_id      text NOT NULL,
  opened_by     text NOT NULL,
  reason        text NOT NULL,
  state         text NOT NULL CHECK (state IN
                  ('open','under_review','upheld','rejected','withdrawn',
                   'appealed','final_upheld','final_rejected')),
  appealed_once boolean NOT NULL DEFAULT false,
  history       jsonb NOT NULL DEFAULT '[]',
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now()
);
-- At most one active dispute per event.
CREATE UNIQUE INDEX reputation_disputes_one_active
  ON reputation_disputes (event_id)
  WHERE state NOT IN ('withdrawn','final_upheld','final_rejected');
CREATE INDEX reputation_disputes_subject ON reputation_disputes (subject_id, state);

CREATE TABLE reputation_badges (
  subject_id text NOT NULL,
  badge_id   text NOT NULL,
  awarded_at timestamptz NOT NULL DEFAULT now(),
  revoked_at timestamptz,
  PRIMARY KEY (subject_id, badge_id)
);

CREATE TABLE reputation_privacy (
  subject_id               text PRIMARY KEY,
  visibility               text NOT NULL DEFAULT 'members'
                             CHECK (visibility IN ('public','members','private')),
  show_badges              boolean NOT NULL DEFAULT true,
  visible_contexts         jsonb NOT NULL DEFAULT
    '["commerce","learning","community","creator","developer","general"]',
  share_portable_credential boolean NOT NULL DEFAULT false,
  updated_at               timestamptz NOT NULL DEFAULT now()
);

-- Kill-switch singleton: enabled=false stops writes + credential issuance,
-- reads continue (service-enforced).
CREATE TABLE reputation_module_state (
  id         smallint PRIMARY KEY CHECK (id = 1),
  enabled    boolean NOT NULL DEFAULT true,
  changed_by text,
  reason     text,
  changed_at timestamptz NOT NULL DEFAULT now(),
  CHECK (enabled OR reason IS NOT NULL)
);
INSERT INTO reputation_module_state (id) VALUES (1);

COMMIT;
