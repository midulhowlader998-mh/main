-- Tenant 0005: blind identifier invites (SEC-37).
-- invite-by-identifier answered uniformly, but the owner's invite
-- list showed the real invite (with account id) for a verified
-- target and nothing for a ghost/unverified/member target: an
-- existence oracle one request later. The service now leaves
-- exactly one identifier-addressed row per attempt, shown
-- anonymized; when nothing may be delivered the row is blind
-- (sentinel account_id, delivers nothing, never acceptable).
-- source NULL = row written before SEC-37; the service anonymizes
-- those fail-closed until they expire. Earlier migrations are NOT
-- edited (checksum drift would block applied databases).
BEGIN;

ALTER TABLE tenant_invites
  ADD COLUMN source text CHECK (source IN ('account', 'identifier')),
  ADD COLUMN identifier text CHECK (
    identifier IS NULL OR char_length(btrim(identifier)) > 0),
  ADD COLUMN blind boolean NOT NULL DEFAULT false;

-- Shape invariants mirrored from service.ts: account rows never
-- carry an identifier label and are never blind; blind rows are
-- always identifier rows. The label itself may be NULL on an
-- identifier row only for a pre-SEC-37 row the service detached
-- (decline / account-invite supersede) without knowing its label.
ALTER TABLE tenant_invites
  ADD CONSTRAINT tenant_invites_identifier_shape CHECK (
    (source IS DISTINCT FROM 'account'
      OR (identifier IS NULL AND blind = false))
    AND (blind = false OR source = 'identifier'));

COMMIT;
