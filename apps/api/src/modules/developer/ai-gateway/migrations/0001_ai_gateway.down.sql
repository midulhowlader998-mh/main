-- Steps 626-630 AI gateway rollback. NOT applied to any live database.
DROP TABLE IF EXISTS ai_gateway_audit;
DROP TABLE IF EXISTS ai_gateway_usage_ledger;
DROP TABLE IF EXISTS ai_gateway_requests;
DROP TABLE IF EXISTS ai_gateway_api_keys;
