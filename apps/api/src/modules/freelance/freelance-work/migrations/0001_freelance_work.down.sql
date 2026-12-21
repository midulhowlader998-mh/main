-- Down migration for 0001_freelance_work.sql (steps 431-435).
DROP TABLE IF EXISTS freelance_work_idempotency;
DROP TABLE IF EXISTS freelance_work_outbox;
DROP TABLE IF EXISTS freelance_work_audit;
DROP TABLE IF EXISTS freelance_work_versions;
DROP TABLE IF EXISTS freelance_work_milestones;
DROP TABLE IF EXISTS freelance_work_jobs;
DROP FUNCTION IF EXISTS freelance_work_append_only();
