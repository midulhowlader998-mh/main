-- Down for 0001_notice: drops only this topic's six tables.
-- Reversible with data loss (notice/audience/read history in these
-- tables); run only under the rollback gate (steps 186-190) with a
-- verified backup.
BEGIN;
DROP TABLE IF EXISTS notice_audit;
DROP TABLE IF EXISTS notice_notifications;
DROP TABLE IF EXISTS notice_reads;
DROP TABLE IF EXISTS notice_attachments;
DROP TABLE IF EXISTS notice_audiences;
DROP TABLE IF EXISTS notices;
COMMIT;
