-- Tenant 0002: membership invites (SEC-11). types.ts/service.ts gained
-- TenantInvite after 0001 shipped, but 0001 has no table for it, so a
-- PostgreSQL TenantRepository could not store invites at all.
-- Rules mirrored from service.ts: an invite creates NO membership; only
-- the invited account may accept; invites expire; a fresh invite
-- supersedes the pending one for the same (tenant, account) -- the
-- partial unique index is the race backstop for that supersede.
BEGIN;

CREATE TABLE tenant_invites (
  id                    text PRIMARY KEY,
  tenant_id             text NOT NULL REFERENCES tenant_tenants(id) ON DELETE RESTRICT,
  account_id            text NOT NULL CHECK (char_length(btrim(account_id)) > 0),
  role                  text NOT NULL CHECK (role IN
                          ('owner','admin','manager','member','viewer')),
  invited_by_account_id text NOT NULL
                          CHECK (char_length(btrim(invited_by_account_id)) > 0),
  status                text NOT NULL DEFAULT 'pending' CHECK (status IN
                          ('pending','accepted','declined','revoked')),
  created_at            timestamptz NOT NULL DEFAULT now(),
  expires_at            timestamptz NOT NULL,
  responded_at          timestamptz,
  CHECK (expires_at > created_at),
  -- Pending means unanswered; every terminal state records when.
  CHECK ((status = 'pending') = (responded_at IS NULL)),
  CHECK (responded_at IS NULL OR responded_at >= created_at)
);
-- One live pending invite per account per tenant (supersede rule).
CREATE UNIQUE INDEX tenant_invites_one_pending_idx
  ON tenant_invites (tenant_id, account_id) WHERE status = 'pending';
CREATE INDEX tenant_invites_tenant_status_idx
  ON tenant_invites (tenant_id, status, created_at);
CREATE INDEX tenant_invites_account_idx
  ON tenant_invites (account_id, status);

-- Same tenant-isolation RLS as 0001, keyed on app.tenant_id
-- (packages/db withTenant). findInviteById runs pre-context on the
-- service connection: the invitee is not a member yet, so no tenant
-- context exists when they open the invite.
ALTER TABLE tenant_invites ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON tenant_invites
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));

COMMIT;
