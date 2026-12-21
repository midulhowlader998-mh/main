-- Admission steps 246-250: institution type, class sections, guardian
-- consent, age eligibility, seat allocations. PostgreSQL. Mirrors
-- service.js. Earlier migrations are NOT edited (checksum drift).
-- Decisions keep ONE truth: the append-only admission_reviews history
-- (listDecisions reads it); no second admission_decisions copy is made.
-- NOT YET RUN against a live PostgreSQL in this workspace.
BEGIN;

ALTER TABLE admission_cycles
  ADD COLUMN institution_type TEXT
    CHECK (institution_type IS NULL OR institution_type IN
      ('school','college','madrasa','university','polytechnic','coaching')),
  ADD COLUMN class_id TEXT,
  ADD COLUMN min_age_years INTEGER
    CHECK (min_age_years IS NULL OR (min_age_years >= 1 AND min_age_years <= 100)),
  ADD COLUMN max_age_years INTEGER
    CHECK (max_age_years IS NULL OR (max_age_years >= 1 AND max_age_years <= 100)),
  ADD CONSTRAINT admission_cycles_age_bounds
    CHECK (min_age_years IS NULL OR max_age_years IS NULL
           OR max_age_years >= min_age_years);

CREATE TABLE admission_sections (
  cycle_id TEXT NOT NULL REFERENCES admission_cycles(id) ON DELETE RESTRICT,
  section_id TEXT NOT NULL,
  label TEXT NOT NULL,
  capacity INTEGER NOT NULL CHECK (capacity >= 1 AND capacity <= 1000000),
  PRIMARY KEY (cycle_id, section_id)
);

ALTER TABLE admission_applications
  ADD COLUMN date_of_birth DATE,
  ADD COLUMN is_minor BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN guardian_id TEXT,
  ADD COLUMN guardian_name TEXT,
  ADD COLUMN guardian_relation TEXT,
  ADD COLUMN guardian_phone TEXT,
  ADD COLUMN guardian_email TEXT
    CHECK (guardian_email IS NULL OR guardian_email ~ '^[^@\s]+@[^@\s]+[.][^@\s]+$'),
  ADD COLUMN guardian_consent_at TIMESTAMPTZ,
  ADD COLUMN guardian_consent_by TEXT,
  ADD COLUMN preferred_section_id TEXT,
  ADD COLUMN section_id TEXT,
  -- Consent exists only as the declared guardian's own recorded act.
  ADD CONSTRAINT admission_applications_guardian_consent
    CHECK ((guardian_consent_at IS NULL AND guardian_consent_by IS NULL)
           OR (guardian_id IS NOT NULL AND guardian_consent_by = guardian_id)),
  ADD CONSTRAINT admission_applications_guardian_shape
    CHECK (guardian_id IS NULL
           OR (guardian_name IS NOT NULL AND guardian_relation IS NOT NULL)),
  -- A section allocation exists only while a seat is held; freeing the
  -- seat (withdraw/reject/decline/expire/revoke) clears it in service.
  ADD CONSTRAINT admission_applications_section_seat
    CHECK (section_id IS NULL
           OR status IN ('offered','accepted','enrolled'));

-- Current section allocation per seat-holding application. History of
-- assignment/change lives in admission_reviews (section_assigned /
-- section_changed); this table is the current-state projection the
-- coordinator's persistence writes alongside admission_applications.
CREATE TABLE admission_seat_allocations (
  application_id TEXT PRIMARY KEY
    REFERENCES admission_applications(id) ON DELETE RESTRICT,
  cycle_id TEXT NOT NULL REFERENCES admission_cycles(id) ON DELETE RESTRICT,
  section_id TEXT,
  status TEXT NOT NULL
    CHECK (status IN ('offered','accepted','enrolled','waitlisted')),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK (section_id IS NULL OR status IN ('offered','accepted','enrolled'))
);
CREATE INDEX admission_seat_allocations_cycle_idx
  ON admission_seat_allocations (cycle_id, section_id, status);

-- Section decisions join the append-only decision history.
ALTER TABLE admission_reviews
  DROP CONSTRAINT admission_reviews_decision_check,
  ADD CONSTRAINT admission_reviews_decision_check CHECK (decision IN
    ('review_started','documents_requested','approved_offered',
     'approved_waitlisted','promoted_from_waitlist','rejected','offer_revoked',
     'section_assigned','section_changed')),
  ADD CONSTRAINT admission_reviews_section_change_reason
    CHECK (decision <> 'section_changed' OR reason IS NOT NULL);

-- Section seat backstop: allocations in one section may never exceed
-- that section's capacity, whatever path wrote the row.
CREATE OR REPLACE FUNCTION admission_check_section_capacity() RETURNS trigger AS $$
DECLARE
  cap INTEGER;
  allocated INTEGER;
BEGIN
  IF NEW.section_id IS NOT NULL
     AND NEW.status IN ('offered','accepted','enrolled') THEN
    SELECT capacity INTO cap FROM admission_sections
      WHERE cycle_id = NEW.cycle_id AND section_id = NEW.section_id;
    IF cap IS NULL THEN
      RAISE EXCEPTION 'admission section % is not a section of cycle %',
        NEW.section_id, NEW.cycle_id USING ERRCODE = 'check_violation';
    END IF;
    SELECT count(*) INTO allocated FROM admission_applications
      WHERE cycle_id = NEW.cycle_id AND id <> NEW.id
        AND section_id = NEW.section_id
        AND status IN ('offered','accepted','enrolled');
    IF allocated + 1 > cap THEN
      RAISE EXCEPTION 'admission section capacity exceeded for cycle % section %',
        NEW.cycle_id, NEW.section_id USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER admission_applications_section_capacity
  BEFORE INSERT OR UPDATE OF status, cycle_id, section_id ON admission_applications
  FOR EACH ROW EXECUTE FUNCTION admission_check_section_capacity();

-- Tenant isolation for the new tables (0002 pattern: tenant through cycle).
ALTER TABLE admission_sections ENABLE ROW LEVEL SECURITY;
ALTER TABLE admission_sections FORCE ROW LEVEL SECURITY;
CREATE POLICY admission_sections_tenant_isolation ON admission_sections
  USING (EXISTS (SELECT 1 FROM admission_cycles c WHERE c.id = cycle_id AND c.institution_id = NULLIF(current_setting('app.tenant_id', true), '')))
  WITH CHECK (EXISTS (SELECT 1 FROM admission_cycles c WHERE c.id = cycle_id AND c.institution_id = NULLIF(current_setting('app.tenant_id', true), '')));
ALTER TABLE admission_seat_allocations ENABLE ROW LEVEL SECURITY;
ALTER TABLE admission_seat_allocations FORCE ROW LEVEL SECURITY;
CREATE POLICY admission_seat_allocations_tenant_isolation ON admission_seat_allocations
  USING (EXISTS (SELECT 1 FROM admission_cycles c WHERE c.id = cycle_id AND c.institution_id = NULLIF(current_setting('app.tenant_id', true), '')))
  WITH CHECK (EXISTS (SELECT 1 FROM admission_cycles c WHERE c.id = cycle_id AND c.institution_id = NULLIF(current_setting('app.tenant_id', true), '')));

COMMIT;
