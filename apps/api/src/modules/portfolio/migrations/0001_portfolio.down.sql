-- Down migration for 0001_portfolio.sql. Drops in FK-safe order.
BEGIN;
DROP TABLE IF EXISTS portfolio_audit_log;
DROP TABLE IF EXISTS portfolio_reports;
DROP TABLE IF EXISTS portfolio_skills;
DROP TABLE IF EXISTS portfolio_cv_entries;
DROP TABLE IF EXISTS portfolio_projects;
DROP TABLE IF EXISTS portfolio_publish_snapshots;
DROP TABLE IF EXISTS portfolios;
COMMIT;
