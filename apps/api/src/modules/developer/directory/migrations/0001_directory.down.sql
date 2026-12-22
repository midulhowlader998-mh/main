-- Steps 581-585 directory rollback. NOT applied to any live database.
DROP TABLE IF EXISTS directory_audit;
DROP TABLE IF EXISTS directory_reports;
DROP TABLE IF EXISTS directory_reviews;
DROP TABLE IF EXISTS directory_listing_history;
DROP TABLE IF EXISTS directory_listing_media;
DROP TABLE IF EXISTS directory_listing_tags;
DROP TABLE IF EXISTS directory_categories;
DROP TABLE IF EXISTS directory_listings;
