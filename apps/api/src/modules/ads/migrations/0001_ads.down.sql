-- Rollback for 0001_ads.sql. Drops only ads_* tables (events first: FK order).
BEGIN;
DROP TABLE IF EXISTS ads_kill_switch;
DROP TABLE IF EXISTS ads_audit_log;
DROP TABLE IF EXISTS ads_events;
DROP TABLE IF EXISTS ads_ads;
DROP TABLE IF EXISTS ads_campaigns;
DROP TABLE IF EXISTS ads_advertisers;
COMMIT;
