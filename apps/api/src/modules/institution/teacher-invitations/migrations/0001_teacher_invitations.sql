-- Teacher invitations (steps 226-230): teacher_invitations,
-- institution_members, teacher_invitation_audit. Mirrors service.js.
-- Every row carries tenant_id; composite (tenant_id, id) foreign keys
-- make cross-tenant references impossible, RLS is forced with no
-- permissive policy for the app role (service sets app.tenant_id and
-- the coordinator adds the scoped policy when wiring). Only the
-- SHA-256 hash of the invitation token is stored. Delivery status
-- can never claim sent/delivered here — the best state is 'queued'
-- (outbox); with no provider it is 'not_sent_no_provider'.
-- NOT YET RUN against a live PostgreSQL in this workspace.
BEGIN;

CREATE TABLE teacher_invitations (
  id UUID PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  institution_id TEXT NOT NULL,
  institution_type TEXT CHECK (institution_type IN (
    'kindergarten','primary_school','school','college',
    'school_and_college','madrasa','university','polytechnic',
    'coaching','custom')),
  invitee_email TEXT CHECK (char_length(invitee_email) <= 254),
  invitee_account_id TEXT,
  role TEXT NOT NULL CHECK (role IN
    ('teacher','assistant_teacher','department_head')),
  subject_duties JSONB NOT NULL DEFAULT '[]'::jsonb,
  duties_verified BOOLEAN NOT NULL DEFAULT false,
  message TEXT CHECK (char_length(message) <= 500),
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN
    ('pending','accepted','declined','revoked','expired')),
  delivery_status TEXT NOT NULL DEFAULT 'not_dispatched' CHECK
    (delivery_status IN ('not_dispatched','not_sent_no_provider',
      'queued','dispatch_failed')),
  delivery_channel TEXT CHECK (delivery_channel IN ('email','in_app')),
  outbox_id TEXT,
  token_hash TEXT,
  resend_count INT NOT NULL DEFAULT 0 CHECK (resend_count BETWEEN 0 AND 5),
  invited_by TEXT NOT NULL,
  accepted_by TEXT,
  member_id UUID,
  expires_at TIMESTAMPTZ NOT NULL,
  last_sent_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  decided_at TIMESTAMPTZ,
  revoked_at TIMESTAMPTZ,
  revoke_reason TEXT CHECK (char_length(revoke_reason) <= 300),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  -- Exactly one addressee: email or account.
  CHECK ((invitee_email IS NULL) <> (invitee_account_id IS NULL)),
  -- A closed invitation holds no live token.
  CHECK (status = 'pending' OR token_hash IS NULL),
  CHECK (status <> 'accepted' OR accepted_by IS NOT NULL),
  UNIQUE (tenant_id, id)
);
-- One pending invitation per person per institution.
CREATE UNIQUE INDEX teacher_invitations_pending_email_uq
  ON teacher_invitations (tenant_id, institution_id, lower(invitee_email))
  WHERE status = 'pending' AND invitee_email IS NOT NULL;
CREATE UNIQUE INDEX teacher_invitations_pending_account_uq
  ON teacher_invitations (tenant_id, institution_id, invitee_account_id)
  WHERE status = 'pending' AND invitee_account_id IS NOT NULL;
CREATE INDEX teacher_invitations_scope_idx
  ON teacher_invitations (tenant_id, institution_id, status, created_at);

CREATE TABLE institution_members (
  id UUID PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  institution_id TEXT NOT NULL,
  account_id TEXT NOT NULL,
  email TEXT CHECK (char_length(email) <= 254),
  role TEXT NOT NULL CHECK (role IN
    ('teacher','assistant_teacher','department_head')),
  subject_duties JSONB NOT NULL DEFAULT '[]'::jsonb,
  duties_verified BOOLEAN NOT NULL DEFAULT false,
  -- pending_verification = restricted: no child/student data access.
  status TEXT NOT NULL CHECK (status IN
    ('pending_verification','active','ended')),
  identity_verified_at TIMESTAMPTZ,
  identity_evidence_ref TEXT CHECK (char_length(identity_evidence_ref) <= 200),
  invitation_id UUID,
  joined_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  ended_at TIMESTAMPTZ,
  end_reason TEXT CHECK (char_length(end_reason) <= 300),
  version INT NOT NULL DEFAULT 1 CHECK (version >= 1),
  CHECK (status <> 'active' OR identity_verified_at IS NOT NULL),
  CHECK (status <> 'ended' OR ended_at IS NOT NULL),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, invitation_id)
    REFERENCES teacher_invitations (tenant_id, id) ON DELETE RESTRICT
);
-- One live membership per account per institution; ended rows remain.
CREATE UNIQUE INDEX institution_members_live_uq
  ON institution_members (tenant_id, institution_id, account_id)
  WHERE status <> 'ended';
CREATE INDEX institution_members_account_idx
  ON institution_members (tenant_id, account_id, status);

ALTER TABLE teacher_invitations
  ADD CONSTRAINT teacher_invitations_member_fk
  FOREIGN KEY (tenant_id, member_id)
  REFERENCES institution_members (tenant_id, id) ON DELETE RESTRICT;

CREATE TABLE teacher_invitation_audit (
  id UUID PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  actor_id TEXT NOT NULL,
  action TEXT NOT NULL,
  invitation_id UUID,
  detail JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, invitation_id)
    REFERENCES teacher_invitations (tenant_id, id) ON DELETE RESTRICT
);
CREATE INDEX teacher_invitation_audit_idx
  ON teacher_invitation_audit (tenant_id, invitation_id, created_at);

ALTER TABLE teacher_invitations ENABLE ROW LEVEL SECURITY;
ALTER TABLE teacher_invitations FORCE ROW LEVEL SECURITY;
ALTER TABLE institution_members ENABLE ROW LEVEL SECURITY;
ALTER TABLE institution_members FORCE ROW LEVEL SECURITY;
ALTER TABLE teacher_invitation_audit ENABLE ROW LEVEL SECURITY;
ALTER TABLE teacher_invitation_audit FORCE ROW LEVEL SECURITY;

COMMIT;
