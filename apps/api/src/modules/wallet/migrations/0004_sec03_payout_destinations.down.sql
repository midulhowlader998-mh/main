-- Down for 0004: drops payout destinations (SEC-03 flow data).
BEGIN;
DROP TABLE IF EXISTS wallet_payout_destinations;
COMMIT;
