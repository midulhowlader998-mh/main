-- Down: metadata only. Variant bytes in host object storage must be
-- purged separately by the host; dropping these tables does not delete
-- any stored photo bytes.
BEGIN;
DROP TABLE IF EXISTS avatar_current;
DROP TABLE IF EXISTS media_assets;
COMMIT;
