-- Rollback for 0001_multi_vendor.sql (steps 526-530).
BEGIN;
DROP TABLE IF EXISTS shop_vendor_audit;
DROP TABLE IF EXISTS shop_vendor_payouts;
DROP TABLE IF EXISTS shop_vendor_refunds;
DROP TABLE IF EXISTS shop_vendor_sales;
DROP TABLE IF EXISTS shop_vendor_listings;
DROP TABLE IF EXISTS shop_vendors;
DROP TABLE IF EXISTS shop_vendor_applications;
COMMIT;
