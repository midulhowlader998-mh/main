BEGIN;
DROP TABLE IF EXISTS booking_audit_log;
DROP TABLE IF EXISTS booking_bookings;
DROP TABLE IF EXISTS booking_slots;
DROP TABLE IF EXISTS booking_blackouts;
DROP TABLE IF EXISTS booking_availability;
DROP TABLE IF EXISTS booking_offerings;
-- btree_gist extension intentionally left installed (may be shared).
COMMIT;
