-- Down for 0005_admission_guardian_sections: drops only this topic's
-- tables/columns/trigger. Reversible with data loss (guardian, section
-- and eligibility data); run only under the rollback gate with a
-- verified backup. Section decision rows in admission_reviews would
-- violate the restored 0001 decision check, so they are removed here.
BEGIN;
DROP TRIGGER IF EXISTS admission_applications_section_capacity ON admission_applications;
DROP FUNCTION IF EXISTS admission_check_section_capacity();
DROP TABLE IF EXISTS admission_seat_allocations;
DROP TABLE IF EXISTS admission_sections;
DELETE FROM admission_reviews
  WHERE decision IN ('section_assigned','section_changed');
ALTER TABLE admission_reviews
  DROP CONSTRAINT IF EXISTS admission_reviews_section_change_reason,
  DROP CONSTRAINT IF EXISTS admission_reviews_decision_check,
  ADD CONSTRAINT admission_reviews_decision_check CHECK (decision IN
    ('review_started','documents_requested','approved_offered',
     'approved_waitlisted','promoted_from_waitlist','rejected','offer_revoked'));
ALTER TABLE admission_applications
  DROP CONSTRAINT IF EXISTS admission_applications_section_seat,
  DROP CONSTRAINT IF EXISTS admission_applications_guardian_shape,
  DROP CONSTRAINT IF EXISTS admission_applications_guardian_consent,
  DROP COLUMN IF EXISTS section_id,
  DROP COLUMN IF EXISTS preferred_section_id,
  DROP COLUMN IF EXISTS guardian_consent_by,
  DROP COLUMN IF EXISTS guardian_consent_at,
  DROP COLUMN IF EXISTS guardian_email,
  DROP COLUMN IF EXISTS guardian_phone,
  DROP COLUMN IF EXISTS guardian_relation,
  DROP COLUMN IF EXISTS guardian_name,
  DROP COLUMN IF EXISTS guardian_id,
  DROP COLUMN IF EXISTS is_minor,
  DROP COLUMN IF EXISTS date_of_birth;
ALTER TABLE admission_cycles
  DROP CONSTRAINT IF EXISTS admission_cycles_age_bounds,
  DROP COLUMN IF EXISTS max_age_years,
  DROP COLUMN IF EXISTS min_age_years,
  DROP COLUMN IF EXISTS class_id,
  DROP COLUMN IF EXISTS institution_type;
COMMIT;
