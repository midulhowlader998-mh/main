-- Down migration for 0001_jobs.sql. Drops every jobs_* table (data loss:
-- employers, listings, applications, reports, audit). Run only to roll back
-- the module entirely.
BEGIN;
DROP TABLE IF EXISTS jobs_audit_log;
DROP TABLE IF EXISTS jobs_reports;
DROP TABLE IF EXISTS jobs_saved;
DROP TABLE IF EXISTS jobs_application_notes;
DROP TABLE IF EXISTS jobs_applications;
DROP TABLE IF EXISTS jobs_listings;
DROP TABLE IF EXISTS jobs_employer_members;
DROP TABLE IF EXISTS jobs_employers;
COMMIT;
