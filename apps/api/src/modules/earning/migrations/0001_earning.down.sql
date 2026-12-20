-- Rollback for 0001_earning.sql. Pre-production only: in production
-- orders/ledger/payouts are financial history and entitlements are
-- buyers' paid access; dropping them destroys both. Archive listings
-- and stop new checkouts instead.
BEGIN;
DROP TABLE IF EXISTS earning_reviews;
DROP TABLE IF EXISTS earning_refunds;
DROP TABLE IF EXISTS earning_ledger_entries;
DROP TABLE IF EXISTS earning_payouts;
DROP TABLE IF EXISTS earning_entitlements;
DROP TABLE IF EXISTS earning_orders;
DROP TABLE IF EXISTS earning_affiliate_accounts;
DROP TABLE IF EXISTS earning_coupons;
DROP TABLE IF EXISTS earning_listings;
DROP FUNCTION IF EXISTS earning_guard_ledger_mutation();
DROP FUNCTION IF EXISTS earning_guard_coupon_listing();
COMMIT;
