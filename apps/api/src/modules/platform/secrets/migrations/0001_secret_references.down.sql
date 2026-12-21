-- Steps 196-200 down migration: drops only this topic's two tables.
-- References and access history are lost; vault values are untouched
-- (they were never stored here). Class: reversible_with_data_loss.
DROP TABLE IF EXISTS secret_access_log;
DROP TABLE IF EXISTS secret_references;
