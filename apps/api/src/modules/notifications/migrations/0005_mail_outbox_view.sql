-- notifications: mail honest-state outbox view (PostgreSQL). Steps 76-80.
-- The mail outbox IS notification_deliveries (channel='email'); this
-- view is the admin read model over it, not a second source of truth.
-- It deliberately excludes subject/body/vars (OTP codes, reset links),
-- the full recipient address, the full provider message id and the
-- raw last_error. security_invoker=true keeps tenant RLS from 0001/
-- 0002 applying to the caller; without it a view would run as its
-- owner and could cross tenant boundaries.
BEGIN;

CREATE VIEW mail_outbox WITH (security_invoker = true) AS
SELECT
  d.id AS delivery_id,
  d.notification_id,
  d.tenant_id,
  n.template_id,
  n.category,
  CASE WHEN d.destination LIKE '%@%'
       THEN left(split_part(d.destination, '@', 1), 1) || '***@'
            || split_part(d.destination, '@', 2)
       ELSE NULL END AS recipient_masked,
  d.status,
  d.reason,
  d.attempts,
  d.next_attempt_at,
  d.provider,
  CASE WHEN d.provider_message_id IS NULL THEN NULL
       ELSE '…' || right(d.provider_message_id, 4) END
    AS provider_message_id_masked,
  d.sent_at,
  d.delivered_at,
  d.created_at,
  d.updated_at
FROM notification_deliveries d
JOIN notifications n ON n.id = d.notification_id
WHERE d.channel = 'email';

-- Outbox list scan: one tenant (or platform), newest first, by status.
CREATE INDEX notification_deliveries_mail_outbox
  ON notification_deliveries (tenant_id, status, created_at DESC)
  WHERE channel = 'email';

-- Honesty, enforced for new/updated rows: a mail that has not been
-- accepted by a provider carries no sent_at / provider id, and only
-- a delivered mail carries delivered_at. NOT VALID so applying this
-- migration cannot fail on pre-existing rows; the coordinator audits
-- existing rows (mailEvidenceProblems) and VALIDATEs afterwards.
ALTER TABLE notification_deliveries
  ADD CONSTRAINT notification_deliveries_no_sent_evidence_before_sending
  CHECK (status NOT IN ('queued', 'no_provider', 'suppressed', 'cancelled')
         OR (sent_at IS NULL AND provider_message_id IS NULL))
  NOT VALID;
ALTER TABLE notification_deliveries
  ADD CONSTRAINT notification_deliveries_delivered_at_only_when_delivered
  CHECK (status = 'delivered' OR delivered_at IS NULL)
  NOT VALID;

COMMIT;
