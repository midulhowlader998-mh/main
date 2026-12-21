-- Down migration for 0001_checkout.sql (steps 391-395).
BEGIN;
DROP TABLE IF EXISTS checkout_idempotency;
DROP TABLE IF EXISTS checkout_audit;
DROP TABLE IF EXISTS checkout_coupon_redemptions;
DROP TABLE IF EXISTS checkout_payment_attempts;
DROP TABLE IF EXISTS checkout_session_items;
DROP TABLE IF EXISTS checkout_sessions;
DROP TABLE IF EXISTS checkout_coupons;
DROP TABLE IF EXISTS checkout_cart_items;
DROP TABLE IF EXISTS checkout_carts;
COMMIT;
