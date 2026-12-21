-- Down for 0001_digital_shop.sql (steps 381-385). Drops in FK order;
-- policies drop with their tables.
BEGIN;
DROP TABLE IF EXISTS digital_shop_audit;
DROP TABLE IF EXISTS digital_shop_purchase_intents;
DROP TABLE IF EXISTS digital_shop_listings;
DROP TABLE IF EXISTS digital_shop_categories;
DROP TABLE IF EXISTS digital_shop_store_settings;
DROP TABLE IF EXISTS digital_shop_stores;
COMMIT;
