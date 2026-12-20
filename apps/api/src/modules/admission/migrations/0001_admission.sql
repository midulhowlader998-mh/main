-- Admission: cycle + application + document + review + seat. PostgreSQL.
-- Mirrors service.js: capacity >= 1, one live application per applicant per
-- cycle, one document slot per application+key, document verified/rejected
-- only with actor (+reason), offer carries an expiry, rejection carries a
-- reason, and a trigger refuses to allocate more seats
-- (offered+accepted+enrolled) than the cycle capacity. The app must still
-- serialise seat decisions per cycle (e.g. SELECT ... FOR UPDATE on the
-- cycle row) — the trigger is the backstop, not the concurrency plan.
BEGIN;

CREATE TABLE admission_cycles (
  id TEXT PRIMARY KEY,
  institution_id TEXT NOT NULL,
  title TEXT NOT NULL,
  program TEXT,
  session TEXT,
  status TEXT NOT NULL DEFAULT 'draft'
    CHECK (status IN ('draft','open','closed','archived')),
  capacity INTEGER NOT NULL CHECK (capacity >= 1 AND capacity <= 1000000),
  opens_at TIMESTAMPTZ,
  closes_at TIMESTAMPTZ,
  offer_validity_days INTEGER NOT NULL DEFAULT 7
    CHECK (offer_validity_days >= 1 AND offer_validity_days <= 365),
  ranking TEXT NOT NULL DEFAULT 'fifo' CHECK (ranking IN ('fifo','merit')),
  created_by TEXT NOT NULL,
  opened_at TIMESTAMPTZ,
  closed_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK (opens_at IS NULL OR closes_at IS NULL OR closes_at > opens_at),
  CHECK (status NOT IN ('open','closed','archived') OR opened_at IS NOT NULL)
);
CREATE INDEX admission_cycles_institution_idx
  ON admission_cycles (institution_id, status, created_at);

CREATE TABLE admission_cycle_reviewers (
  cycle_id TEXT NOT NULL REFERENCES admission_cycles(id) ON DELETE RESTRICT,
  reviewer_id TEXT NOT NULL,
  PRIMARY KEY (cycle_id, reviewer_id)
);

CREATE TABLE admission_required_documents (
  cycle_id TEXT NOT NULL REFERENCES admission_cycles(id) ON DELETE RESTRICT,
  key TEXT NOT NULL CHECK (key ~ '^[a-z][a-z0-9_]{0,63}$'),
  label TEXT NOT NULL,
  required BOOLEAN NOT NULL DEFAULT TRUE,
  PRIMARY KEY (cycle_id, key)
);

CREATE TABLE admission_applications (
  id TEXT PRIMARY KEY,
  cycle_id TEXT NOT NULL REFERENCES admission_cycles(id) ON DELETE RESTRICT,
  applicant_id TEXT NOT NULL,
  full_name TEXT NOT NULL,
  contact_email TEXT CHECK (contact_email IS NULL OR contact_email ~ '^[^@\s]+@[^@\s]+\.[^@\s]+$'),
  contact_phone TEXT,
  previous_institution TEXT,
  statement TEXT,
  answers JSONB NOT NULL DEFAULT '{}'::jsonb,
  status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN
    ('draft','submitted','under_review','documents_required','waitlisted',
     'offered','accepted','enrolled','rejected','declined','withdrawn','expired')),
  score NUMERIC(5,2) CHECK (score IS NULL OR (score >= 0 AND score <= 100)),
  assigned_reviewer_id TEXT,
  submitted_at TIMESTAMPTZ,
  waitlisted_at TIMESTAMPTZ,
  offered_at TIMESTAMPTZ,
  offer_expires_at TIMESTAMPTZ,
  accepted_at TIMESTAMPTZ,
  enrolled_at TIMESTAMPTZ,
  decided_at TIMESTAMPTZ,
  decision_reason TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  -- State coherence: each status carries the timestamps/reason it claims.
  CHECK (status NOT IN ('submitted','under_review','documents_required','waitlisted',
                        'offered','accepted','enrolled') OR submitted_at IS NOT NULL),
  CHECK (status <> 'waitlisted' OR waitlisted_at IS NOT NULL),
  CHECK (status NOT IN ('offered','accepted','enrolled')
         OR (offered_at IS NOT NULL AND offer_expires_at IS NOT NULL
             AND offer_expires_at > offered_at)),
  CHECK (status NOT IN ('accepted','enrolled') OR accepted_at IS NOT NULL),
  CHECK (status <> 'enrolled' OR enrolled_at IS NOT NULL),
  CHECK (status <> 'rejected' OR (decided_at IS NOT NULL AND decision_reason IS NOT NULL)),
  CHECK (assigned_reviewer_id IS NULL OR assigned_reviewer_id <> applicant_id)
);
-- One live (non-terminal) application per applicant per cycle.
CREATE UNIQUE INDEX admission_applications_live_uniq
  ON admission_applications (cycle_id, applicant_id)
  WHERE status NOT IN ('rejected','declined','withdrawn','expired');
CREATE INDEX admission_applications_cycle_idx
  ON admission_applications (cycle_id, status, submitted_at);
CREATE INDEX admission_applications_applicant_idx
  ON admission_applications (applicant_id, status);
-- Waitlist order lookups (fifo and merit).
CREATE INDEX admission_applications_waitlist_idx
  ON admission_applications (cycle_id, waitlisted_at, submitted_at)
  WHERE status = 'waitlisted';

CREATE TABLE admission_documents (
  id TEXT PRIMARY KEY,
  application_id TEXT NOT NULL REFERENCES admission_applications(id) ON DELETE RESTRICT,
  cycle_id TEXT NOT NULL REFERENCES admission_cycles(id) ON DELETE RESTRICT,
  key TEXT NOT NULL CHECK (key ~ '^[a-z][a-z0-9_]{0,63}$'),
  label TEXT NOT NULL,
  required BOOLEAN NOT NULL DEFAULT TRUE,
  status TEXT NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending','submitted','verified','rejected')),
  file_ref TEXT,
  file_name TEXT,
  mime_type TEXT,
  size_bytes BIGINT CHECK (size_bytes IS NULL OR size_bytes >= 1),
  checksum_sha256 TEXT CHECK (checksum_sha256 IS NULL OR checksum_sha256 ~ '^[0-9a-f]{64}$'),
  version INTEGER NOT NULL DEFAULT 0 CHECK (version >= 0),
  submitted_at TIMESTAMPTZ,
  verified_by TEXT,
  verified_at TIMESTAMPTZ,
  rejected_by TEXT,
  rejected_at TIMESTAMPTZ,
  rejection_reason TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (application_id, key),
  -- Upload proves nothing: submitted/verified/rejected all need a file;
  -- verified/rejected additionally need the staff actor who decided.
  CHECK (status = 'pending' OR (file_ref IS NOT NULL AND submitted_at IS NOT NULL AND version >= 1)),
  CHECK (status <> 'verified' OR (verified_by IS NOT NULL AND verified_at IS NOT NULL)),
  CHECK (status <> 'rejected' OR (rejected_by IS NOT NULL AND rejected_at IS NOT NULL
                                  AND rejection_reason IS NOT NULL))
);
CREATE INDEX admission_documents_application_idx
  ON admission_documents (application_id, status);
CREATE INDEX admission_documents_cycle_idx
  ON admission_documents (cycle_id, status);

CREATE TABLE admission_reviews (
  id TEXT PRIMARY KEY,
  application_id TEXT NOT NULL REFERENCES admission_applications(id) ON DELETE RESTRICT,
  cycle_id TEXT NOT NULL REFERENCES admission_cycles(id) ON DELETE RESTRICT,
  actor_id TEXT NOT NULL,
  decision TEXT NOT NULL CHECK (decision IN
    ('review_started','documents_requested','approved_offered',
     'approved_waitlisted','promoted_from_waitlist','rejected','offer_revoked')),
  score NUMERIC(5,2) CHECK (score IS NULL OR (score >= 0 AND score <= 100)),
  note TEXT,
  reason TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK (decision NOT IN ('rejected','offer_revoked') OR reason IS NOT NULL)
);
CREATE INDEX admission_reviews_application_idx
  ON admission_reviews (application_id, created_at);

CREATE TABLE admission_audit_log (
  id TEXT PRIMARY KEY,
  action TEXT NOT NULL,
  entity_id TEXT NOT NULL,
  detail JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX admission_audit_entity_idx ON admission_audit_log (entity_id, created_at);

-- Seat backstop: allocated seats (offered+accepted+enrolled) may never
-- exceed cycle capacity, whatever path wrote the row.
CREATE OR REPLACE FUNCTION admission_check_seat_capacity() RETURNS trigger AS $$
DECLARE
  cap INTEGER;
  allocated INTEGER;
BEGIN
  IF NEW.status IN ('offered','accepted','enrolled') THEN
    SELECT capacity INTO cap FROM admission_cycles WHERE id = NEW.cycle_id;
    SELECT count(*) INTO allocated FROM admission_applications
      WHERE cycle_id = NEW.cycle_id AND id <> NEW.id
        AND status IN ('offered','accepted','enrolled');
    IF allocated + 1 > cap THEN
      RAISE EXCEPTION 'admission seat capacity exceeded for cycle %', NEW.cycle_id
        USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER admission_applications_seat_capacity
  BEFORE INSERT OR UPDATE OF status, cycle_id ON admission_applications
  FOR EACH ROW EXECUTE FUNCTION admission_check_seat_capacity();

COMMIT;
