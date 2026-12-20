-- Reverse 0002_portfolio_pg_adapter.sql.
BEGIN;
DROP TABLE IF EXISTS portfolio_idempotency;
DROP TABLE IF EXISTS portfolio_kill_switch;
COMMIT;
