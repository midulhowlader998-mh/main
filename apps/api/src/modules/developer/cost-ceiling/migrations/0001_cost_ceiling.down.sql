-- Steps 636-640 cost ceiling rollback. NOT applied to any live database.
DROP TABLE IF EXISTS cost_audit;
DROP TABLE IF EXISTS cost_alert_events;
DROP TABLE IF EXISTS cost_usage_ledger;
DROP TABLE IF EXISTS cost_reservations;
DROP TABLE IF EXISTS cost_caps;
DROP TABLE IF EXISTS cost_cap_proposals;
