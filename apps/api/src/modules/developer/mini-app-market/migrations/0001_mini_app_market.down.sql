-- Steps 611-615 mini-app market rollback. NOT applied to any live database.
DROP TABLE IF EXISTS mini_app_market_audit;
DROP TABLE IF EXISTS mini_app_market_reports;
DROP TABLE IF EXISTS mini_app_market_reviews;
DROP TABLE IF EXISTS mini_app_market_installs;
DROP TABLE IF EXISTS mini_app_market_history;
DROP TABLE IF EXISTS mini_app_market_media;
DROP TABLE IF EXISTS mini_app_market_permissions;
DROP FUNCTION IF EXISTS mini_app_market_permission_guard() CASCADE;
DROP TABLE IF EXISTS mini_app_market_tags;
DROP TABLE IF EXISTS mini_app_market_categories;
DROP TABLE IF EXISTS mini_app_market_listings;
