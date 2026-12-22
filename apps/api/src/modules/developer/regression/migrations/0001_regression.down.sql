-- Steps 736-740 regression rollback. NOT applied to any live database.
ALTER TABLE developer_regression_suites
  DROP CONSTRAINT IF EXISTS developer_regression_suites_baseline_fk;
DROP TABLE IF EXISTS developer_regression_audit;
DROP TABLE IF EXISTS developer_regression_results;
DROP TABLE IF EXISTS developer_regression_runs;
DROP TABLE IF EXISTS developer_regression_cases;
DROP TABLE IF EXISTS developer_regression_suites;
