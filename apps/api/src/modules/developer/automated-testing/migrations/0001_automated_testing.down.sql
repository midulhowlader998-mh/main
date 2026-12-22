-- Steps 731-735 automated testing rollback. NOT applied to any live database.
DROP TABLE IF EXISTS developer_test_audit;
DROP TABLE IF EXISTS developer_test_quarantines;
DROP TABLE IF EXISTS developer_test_results;
DROP TABLE IF EXISTS developer_test_runs;
DROP TABLE IF EXISTS developer_test_suites;
