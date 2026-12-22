-- Steps 616-620 API keys rollback. NOT applied to any live database.
DROP TABLE IF EXISTS api_key_audit;
DROP TABLE IF EXISTS api_key_usage;
DROP TABLE IF EXISTS api_key_scopes;
DROP TABLE IF EXISTS api_keys;
