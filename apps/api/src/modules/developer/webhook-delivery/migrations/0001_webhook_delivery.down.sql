-- Steps 621-625 developer webhooks rollback. NOT applied to any live database.
DROP TABLE IF EXISTS developer_webhook_audit;
DROP TABLE IF EXISTS developer_webhook_attempts;
DROP TABLE IF EXISTS developer_webhook_deliveries;
DROP TABLE IF EXISTS developer_webhook_secrets;
DROP TABLE IF EXISTS developer_webhook_endpoints;
