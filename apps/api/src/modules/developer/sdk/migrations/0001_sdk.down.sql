-- Steps 561-565 SDK rollback. NOT applied to any live database.
DROP TABLE IF EXISTS sdk_audit;
DROP TABLE IF EXISTS sdk_usage;
DROP TABLE IF EXISTS sdk_releases;
DROP TABLE IF EXISTS sdk_api_keys;
