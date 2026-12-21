-- Down for 0001_academic_sections: drops only this topic's four tables
-- and its capacity-guard function. Reversible with data loss (section,
-- membership and transfer history in these tables); run only under the
-- rollback gate (steps 186-190) with a verified backup.
BEGIN;
DROP TABLE IF EXISTS academic_section_audit;
DROP TABLE IF EXISTS academic_section_teachers;
DROP TABLE IF EXISTS academic_section_memberships;
DROP TABLE IF EXISTS academic_sections;
DROP FUNCTION IF EXISTS academic_section_capacity_guard();
COMMIT;
