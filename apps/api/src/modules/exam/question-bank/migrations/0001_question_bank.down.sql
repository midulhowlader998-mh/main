-- Down for 0001_question_bank.sql (steps 271-275). Drops only this
-- topic's tables, children first.
BEGIN;
DROP TABLE IF EXISTS question_bank_audit;
DROP TABLE IF EXISTS question_bank_versions;
DROP TABLE IF EXISTS question_bank_exam_links;
DROP TABLE IF EXISTS question_bank_sources;
DROP TABLE IF EXISTS question_bank_options;
DROP TABLE IF EXISTS question_bank_questions;
COMMIT;
