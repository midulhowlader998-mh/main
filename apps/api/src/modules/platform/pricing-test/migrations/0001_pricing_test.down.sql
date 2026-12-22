-- Steps 806-810 pricing test rollback. NOT applied to any live database.
DROP TABLE IF EXISTS pricing_test_audit;
DROP TABLE IF EXISTS pricing_test_decisions;
DROP TABLE IF EXISTS pricing_test_payments;
DROP TABLE IF EXISTS pricing_test_events;
DROP TABLE IF EXISTS pricing_test_assignments;
DROP TABLE IF EXISTS pricing_test_variants;
DROP TABLE IF EXISTS pricing_test_experiments;
