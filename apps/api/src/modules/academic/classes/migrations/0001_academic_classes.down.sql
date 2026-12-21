-- Down for 0001_academic_classes: drops only this topic's four tables.
-- Reversible with data loss (class/membership history in these tables);
-- run only under the rollback gate (steps 186-190) with a verified backup.
BEGIN;
DROP TABLE IF EXISTS academic_class_audit;
DROP TABLE IF EXISTS academic_class_memberships;
DROP TABLE IF EXISTS academic_classes;
DROP TABLE IF EXISTS academic_class_levels;
COMMIT;
