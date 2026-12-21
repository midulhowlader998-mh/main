-- Down migration for 0001_certificate.sql (steps 276-280).
BEGIN;
DROP TABLE IF EXISTS certificate_audit;
DROP TABLE IF EXISTS certificate_verifications;
DROP TABLE IF EXISTS certificates;
DROP TABLE IF EXISTS certificate_templates;
DROP TABLE IF EXISTS certificate_completions;
COMMIT;
