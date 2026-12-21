-- Down migration for 0001_product_catalog.sql (steps 386-390).
BEGIN;
DROP TABLE IF EXISTS product_catalog_idempotency;
DROP TABLE IF EXISTS product_catalog_audit;
DROP TABLE IF EXISTS product_catalog_reviews;
DROP TABLE IF EXISTS product_catalog_versions;
DROP TABLE IF EXISTS product_catalog_prices;
DROP TABLE IF EXISTS product_catalog_assets;
DROP TABLE IF EXISTS product_catalog_products;
COMMIT;
