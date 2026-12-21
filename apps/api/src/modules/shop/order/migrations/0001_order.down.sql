-- Down migration for 0001_order.sql (steps 396-400).
BEGIN;
DROP TABLE IF EXISTS shop_order_idempotency;
DROP TABLE IF EXISTS shop_order_audit;
DROP TABLE IF EXISTS shop_order_refund_requests;
DROP TABLE IF EXISTS shop_order_receipts;
DROP TABLE IF EXISTS shop_order_entitlements;
DROP TABLE IF EXISTS shop_order_items;
DROP TABLE IF EXISTS shop_order_orders;
COMMIT;
