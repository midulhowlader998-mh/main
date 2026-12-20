-- Down migration for 0001_institution.sql (drops RLS policies with tables).
BEGIN;
DROP TABLE IF EXISTS institution_kill_switch;
DROP TABLE IF EXISTS institution_audit_log;
DROP TABLE IF EXISTS institution_terms;
DROP TABLE IF EXISTS institution_class_subjects;
DROP TABLE IF EXISTS institution_subjects;
DROP TABLE IF EXISTS institution_sections;
DROP TABLE IF EXISTS institution_classes;
DROP TABLE IF EXISTS institution_institutions;
COMMIT;
