-- Down for 0001_refund_flow.sql (steps 401-405). FK order; policies drop
-- with their tables.
BEGIN;
DROP TABLE IF EXISTS shop_refund_flow_audit;
DROP TABLE IF EXISTS shop_refund_flow_evidence;
DROP TABLE IF EXISTS shop_refund_flow_events;
DROP TABLE IF EXISTS shop_refund_flow_approvals;
DROP TABLE IF EXISTS shop_refund_flow_refunds;
COMMIT;
