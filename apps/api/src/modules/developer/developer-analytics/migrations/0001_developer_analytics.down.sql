-- Steps 666-670 developer analytics rollback.
-- NOT applied to any live database.
DROP TABLE IF EXISTS developer_analytics_audit;
DROP TABLE IF EXISTS developer_analytics_syncs;
DROP TABLE IF EXISTS developer_analytics_events;
