-- Steps 696-700 developer support forum rollback.
-- NOT applied to any live database.
ALTER TABLE dev_support_questions DROP CONSTRAINT IF EXISTS dev_support_accepted_fk;
DROP TABLE IF EXISTS dev_support_idempotency;
DROP TABLE IF EXISTS dev_support_audit;
DROP TABLE IF EXISTS dev_support_edit_history;
DROP TABLE IF EXISTS dev_support_safety_flags;
DROP TABLE IF EXISTS dev_support_appeals;
DROP TABLE IF EXISTS dev_support_reports;
DROP TABLE IF EXISTS dev_support_answers;
DROP TABLE IF EXISTS dev_support_questions;
