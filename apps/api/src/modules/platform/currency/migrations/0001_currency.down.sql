-- Steps 776-780 currency rollback. NOT applied to any live database.
DROP TABLE IF EXISTS currency_audit;
DROP TABLE IF EXISTS currency_conversion_quotes;
DROP TABLE IF EXISTS currency_tenant_settings;
