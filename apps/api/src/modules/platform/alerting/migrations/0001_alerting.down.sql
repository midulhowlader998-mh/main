-- Steps 761-765 alerting rollback. NOT applied to any live database.
DROP TABLE IF EXISTS alert_audit;
DROP TABLE IF EXISTS alert_notifications;
DROP TABLE IF EXISTS health_checks;
DROP TABLE IF EXISTS alert_acknowledgements;
DROP TABLE IF EXISTS alert_events;
DROP TABLE IF EXISTS alert_rules;
