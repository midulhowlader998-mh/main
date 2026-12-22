-- Steps 691-695 update system reversal. NOT applied to any
-- live database.
DROP TABLE IF EXISTS update_system_audit;
DROP TABLE IF EXISTS update_system_rollout_events;
DROP TABLE IF EXISTS update_system_releases;
