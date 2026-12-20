-- Rollback for 0001_ai.sql. Pre-production only: in production the
-- budget/reservation/request rows are the spend record; dropping them
-- destroys the audit trail for real provider money. Disable the module
-- or zero the budgets instead.
BEGIN;
DROP TABLE IF EXISTS ai_eval_results;
DROP TABLE IF EXISTS ai_eval_runs;
DROP TABLE IF EXISTS ai_requests;
DROP TABLE IF EXISTS ai_reservations;
DROP TABLE IF EXISTS ai_budgets;
DROP TABLE IF EXISTS ai_models;
DROP FUNCTION IF EXISTS ai_guard_reservation_budget();
COMMIT;
