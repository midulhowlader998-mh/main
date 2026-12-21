-- Down for 0001_academic_routine: drops only this topic's seven tables.
-- Reversible with data loss (routine/version/substitution history in
-- these tables); run only under the rollback gate (steps 186-190) with
-- a verified backup.
BEGIN;
DROP TABLE IF EXISTS academic_routine_audit;
DROP TABLE IF EXISTS academic_routine_notifications;
DROP TABLE IF EXISTS academic_routine_substitutions;
DROP TABLE IF EXISTS academic_routine_versions;
DROP TABLE IF EXISTS academic_routine_conflicts;
DROP TABLE IF EXISTS academic_routine_slots;
DROP TABLE IF EXISTS academic_routines;
COMMIT;
