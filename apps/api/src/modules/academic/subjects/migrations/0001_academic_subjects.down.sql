-- Down for 0001_academic_subjects: drops only this topic's five tables.
-- Reversible with data loss (subject/link/choice history in these
-- tables); run only under the rollback gate (steps 186-190) with a
-- verified backup.
BEGIN;
DROP TABLE IF EXISTS academic_subject_audit;
DROP TABLE IF EXISTS academic_student_subject_choices;
DROP TABLE IF EXISTS academic_subject_teachers;
DROP TABLE IF EXISTS academic_class_subjects;
DROP TABLE IF EXISTS academic_subjects;
COMMIT;
