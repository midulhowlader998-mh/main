-- Steps 631-635 model routing rollback. NOT applied to any live database.
DROP TABLE IF EXISTS ai_routing_audit;
DROP TABLE IF EXISTS ai_route_decisions;
DROP TABLE IF EXISTS ai_tenant_overrides;
DROP TABLE IF EXISTS ai_routing_rules;
DROP TABLE IF EXISTS ai_models;
