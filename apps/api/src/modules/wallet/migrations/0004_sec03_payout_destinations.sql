-- wallet: payout destinations + ops verification (SEC-03, Wave 21).
-- A destination is usable for payouts only in status 'verified', set by
-- platform ops with an evidence reference (never by its owner, never by
-- a client-sent flag). destination_ref is a masked/tokenised descriptor
-- only — raw account numbers must never be stored here.
BEGIN;

CREATE TABLE wallet_payout_destinations (
  id                text PRIMARY KEY,
  tenant_id         text NOT NULL,
  owner_account_id  text NOT NULL,
  destination_ref   text NOT NULL,
  label             text,
  last4             text CHECK (last4 IS NULL OR last4 ~ '^[0-9]{2,4}$'),
  status            text NOT NULL CHECK (status IN
                      ('pending_verification','verified','rejected','disabled')),
  verification_ref  text,
  rejection_reason  text,
  verified_by       text,
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz NOT NULL DEFAULT now(),
  -- Verified means evidence + verifier exist, and never the owner.
  CHECK (status <> 'verified' OR
         (verification_ref IS NOT NULL AND verified_by IS NOT NULL
          AND verified_by <> owner_account_id)),
  CHECK (status <> 'rejected' OR rejection_reason IS NOT NULL)
);
-- One live registration per owner+ref; rejected/disabled may re-register.
CREATE UNIQUE INDEX wallet_payout_destinations_one_live
  ON wallet_payout_destinations (tenant_id, owner_account_id, destination_ref)
  WHERE status IN ('pending_verification','verified');
CREATE INDEX wallet_payout_destinations_tenant_owner
  ON wallet_payout_destinations (tenant_id, owner_account_id);

ALTER TABLE wallet_payout_destinations ENABLE ROW LEVEL SECURITY;
ALTER TABLE wallet_payout_destinations FORCE ROW LEVEL SECURITY;
CREATE POLICY wallet_tenant_isolation ON wallet_payout_destinations
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));

COMMIT;
