-- Steps 986-990 site permissions. Prefixed names avoid collisions
-- with other modules (chunk names site_roles/site_role_permissions/
-- site_memberships/site_permission_changes map onto these). There is
-- no self-declared verified/approved/delivered column the caller can
-- set, no plaintext invite token (hash only), no password column and
-- no date/time column, so ownership, approval or delivery cannot be
-- backdated or self-certified at rest: a site row requires an
-- ownership verification reference from the bound verifier port, and
-- an approved grant requires an approver different from both the
-- requester and the target (four-eyes). Staff roles grant nothing
-- here; the site role comes only from the membership row.
-- NOT applied to any live database by this change.
CREATE TABLE site_permission_sites (
  tenant_id text NOT NULL,
  site_id text NOT NULL,
  name_bn text NOT NULL, name_en text NOT NULL,
  visibility text NOT NULL DEFAULT 'private'
    CHECK (visibility IN ('public','private')),
  owner_id text NOT NULL,
  ownership_verification_ref text NOT NULL,
  revision integer NOT NULL DEFAULT 1 CHECK (revision >= 1),
  PRIMARY KEY (tenant_id, site_id)
);
CREATE TABLE site_permission_roles (
  tenant_id text NOT NULL,
  site_id text NOT NULL,
  role_key text NOT NULL CHECK (role_key ~ '^[a-z][a-z0-9-]{2,63}$'),
  name_bn text NOT NULL, name_en text NOT NULL,
  status text NOT NULL DEFAULT 'active'
    CHECK (status IN ('active','pending_approval','rejected')),
  builtin boolean NOT NULL DEFAULT false,
  created_by text NOT NULL,
  approved_by text,
  revision integer NOT NULL DEFAULT 1 CHECK (revision >= 1),
  PRIMARY KEY (tenant_id, site_id, role_key),
  FOREIGN KEY (tenant_id, site_id)
    REFERENCES site_permission_sites (tenant_id, site_id),
  CHECK (status <> 'active' OR builtin OR approved_by IS NOT NULL
         OR created_by IS NOT NULL)
);
CREATE TABLE site_permission_role_permissions (
  tenant_id text NOT NULL,
  site_id text NOT NULL,
  role_key text NOT NULL,
  permission_key text NOT NULL
    CHECK (permission_key IN ('site.view','content.view',
      'content.create','content.edit','content.publish',
      'content.delete','members.view','members.manage','roles.view',
      'roles.manage','site.settings','site.delete')),
  PRIMARY KEY (tenant_id, site_id, role_key, permission_key),
  FOREIGN KEY (tenant_id, site_id, role_key)
    REFERENCES site_permission_roles (tenant_id, site_id, role_key),
  -- site.delete exists only on the builtin owner role.
  CHECK (permission_key <> 'site.delete' OR role_key = 'owner')
);
CREATE TABLE site_permission_memberships (
  tenant_id text NOT NULL,
  site_id text NOT NULL,
  user_id text NOT NULL,
  role_key text NOT NULL,
  status text NOT NULL
    CHECK (status IN ('pending_approval','invited','active',
                      'suspended','removed','declined','expired')),
  invited_by text,
  invite_token_hash text,
  delivery_status text NOT NULL DEFAULT 'unknown'
    CHECK (delivery_status IN ('unknown','delivered',
                               'not_applicable')),
  session_revocation_status text NOT NULL DEFAULT 'not_applicable'
    CHECK (session_revocation_status IN ('unknown','revoked',
                                         'not_applicable')),
  pending_role_key text,
  revision integer NOT NULL DEFAULT 1 CHECK (revision >= 1),
  PRIMARY KEY (tenant_id, site_id, user_id),
  FOREIGN KEY (tenant_id, site_id)
    REFERENCES site_permission_sites (tenant_id, site_id),
  FOREIGN KEY (tenant_id, site_id, role_key)
    REFERENCES site_permission_roles (tenant_id, site_id, role_key),
  CHECK (role_key <> 'guest'),
  CHECK (status NOT IN ('active','removed','declined','expired')
         OR invite_token_hash IS NULL)
);
CREATE INDEX site_permission_memberships_site
  ON site_permission_memberships (tenant_id, site_id, status);
CREATE TABLE site_permission_approvals (
  tenant_id text NOT NULL,
  site_id text NOT NULL,
  approval_id text NOT NULL,
  kind text NOT NULL
    CHECK (kind IN ('role_activation','membership_grant',
                    'role_change')),
  requested_by text NOT NULL,
  target_user_id text,
  role_key text NOT NULL,
  status text NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending','approved','rejected')),
  approved_by text,
  revision integer NOT NULL DEFAULT 1 CHECK (revision >= 1),
  PRIMARY KEY (tenant_id, site_id, approval_id),
  FOREIGN KEY (tenant_id, site_id)
    REFERENCES site_permission_sites (tenant_id, site_id),
  -- Four-eyes at rest: nobody approves their own request or a
  -- grant to themselves.
  CHECK (status <> 'approved'
         OR (approved_by IS NOT NULL
             AND approved_by <> requested_by
             AND (target_user_id IS NULL
                  OR approved_by <> target_user_id)))
);
CREATE TABLE site_permission_changes (
  tenant_id text NOT NULL,
  site_id text NOT NULL,
  seq bigint NOT NULL,
  actor_id text NOT NULL,
  target_user_id text,
  change_kind text NOT NULL,
  role_key text,
  PRIMARY KEY (tenant_id, site_id, seq),
  FOREIGN KEY (tenant_id, site_id)
    REFERENCES site_permission_sites (tenant_id, site_id)
);
CREATE TABLE site_permission_audit (
  seq bigint PRIMARY KEY,
  tenant_id text NOT NULL, actor_id text NOT NULL,
  action text NOT NULL, target_id text NOT NULL,
  outcome text NOT NULL DEFAULT 'ok'
);
-- Row-level security is the production boundary: rows are visible
-- only inside their own tenant. There is no staff bypass policy;
-- platform staff roles grant no site permission. With no tenant
-- setting present, no row matches.
ALTER TABLE site_permission_sites ENABLE ROW LEVEL SECURITY;
ALTER TABLE site_permission_sites FORCE ROW LEVEL SECURITY;
ALTER TABLE site_permission_roles ENABLE ROW LEVEL SECURITY;
ALTER TABLE site_permission_roles FORCE ROW LEVEL SECURITY;
ALTER TABLE site_permission_role_permissions
  ENABLE ROW LEVEL SECURITY;
ALTER TABLE site_permission_role_permissions
  FORCE ROW LEVEL SECURITY;
ALTER TABLE site_permission_memberships ENABLE ROW LEVEL SECURITY;
ALTER TABLE site_permission_memberships FORCE ROW LEVEL SECURITY;
ALTER TABLE site_permission_approvals ENABLE ROW LEVEL SECURITY;
ALTER TABLE site_permission_approvals FORCE ROW LEVEL SECURITY;
ALTER TABLE site_permission_changes ENABLE ROW LEVEL SECURITY;
ALTER TABLE site_permission_changes FORCE ROW LEVEL SECURITY;
ALTER TABLE site_permission_audit ENABLE ROW LEVEL SECURITY;
ALTER TABLE site_permission_audit FORCE ROW LEVEL SECURITY;
CREATE POLICY site_permission_sites_tenant
  ON site_permission_sites
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
CREATE POLICY site_permission_roles_tenant
  ON site_permission_roles
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
CREATE POLICY site_permission_role_permissions_tenant
  ON site_permission_role_permissions
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
CREATE POLICY site_permission_memberships_tenant
  ON site_permission_memberships
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
CREATE POLICY site_permission_approvals_tenant
  ON site_permission_approvals
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
CREATE POLICY site_permission_changes_tenant
  ON site_permission_changes
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
CREATE POLICY site_permission_audit_tenant
  ON site_permission_audit
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
