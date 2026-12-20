-- Down: drop shop tables (children first).
BEGIN;
DROP TABLE IF EXISTS shop_audit;
DROP TABLE IF EXISTS shop_ledger;
DROP TABLE IF EXISTS shop_refunds;
DROP TABLE IF EXISTS shop_entitlements;
DROP TABLE IF EXISTS shop_orders;
DROP TABLE IF EXISTS shop_products;
DROP TABLE IF EXISTS shop_shops;
COMMIT;
