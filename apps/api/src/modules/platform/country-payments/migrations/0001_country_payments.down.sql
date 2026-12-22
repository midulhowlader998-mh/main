-- Steps 781-785 country payments rollback. NOT applied to any live database.
DROP TABLE IF EXISTS country_payment_audit;
DROP TABLE IF EXISTS country_payment_attempts;
DROP TABLE IF EXISTS country_payment_configs;
