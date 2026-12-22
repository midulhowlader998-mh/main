-- Steps 651-655 automation market rollback. NOT applied to any live database.
DROP TABLE IF EXISTS automation_market_audit;
DROP TABLE IF EXISTS automation_market_reports;
DROP TABLE IF EXISTS automation_market_reviews;
DROP TABLE IF EXISTS automation_market_runs;
DROP TABLE IF EXISTS automation_market_installs;
DROP TABLE IF EXISTS automation_market_history;
DROP TABLE IF EXISTS automation_market_permissions;
DROP FUNCTION IF EXISTS automation_market_permission_guard() CASCADE;
DROP TABLE IF EXISTS automation_market_tags;
DROP TABLE IF EXISTS automation_market_categories;
DROP TABLE IF EXISTS automation_market_steps;
DROP FUNCTION IF EXISTS automation_market_step_guard() CASCADE;
DROP TABLE IF EXISTS automation_market_templates;
