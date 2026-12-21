-- Down for 0001_academic_attendance: drops only this topic's five
-- tables. Reversible with data loss (attendance and correction
-- history in these tables); run only under the rollback gate
-- (steps 186-190) with a verified backup.
BEGIN;
DROP TABLE IF EXISTS academic_attendance_audit;
DROP TABLE IF EXISTS academic_attendance_notifications;
DROP TABLE IF EXISTS academic_attendance_corrections;
DROP TABLE IF EXISTS academic_attendance_records;
DROP TABLE IF EXISTS academic_attendance_sessions;
COMMIT;
