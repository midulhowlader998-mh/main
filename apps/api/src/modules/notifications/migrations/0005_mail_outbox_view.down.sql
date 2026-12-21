-- Down for 0005_mail_outbox_view: drop the read model and its guards.
-- No delivery rows are touched; mail history is never deleted here.
BEGIN;

ALTER TABLE notification_deliveries
  DROP CONSTRAINT notification_deliveries_delivered_at_only_when_delivered;
ALTER TABLE notification_deliveries
  DROP CONSTRAINT notification_deliveries_no_sent_evidence_before_sending;
DROP INDEX notification_deliveries_mail_outbox;
DROP VIEW mail_outbox;

COMMIT;
