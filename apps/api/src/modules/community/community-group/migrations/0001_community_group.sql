-- Steps 481-485: community groups. Tenant-scoped; member counts are
-- computed from cg_group_members, never stored as a supplied number.
-- Public community is verified-adult only; adult verification lives in
-- identity and is checked in the service ctx, not stored per group.
CREATE TABLE cg_groups (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  slug TEXT NOT NULL,
  name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  rules TEXT NOT NULL DEFAULT '',
  rules_version INTEGER NOT NULL DEFAULT 1,
  visibility TEXT NOT NULL CHECK (visibility IN ('public','private')),
  join_policy TEXT NOT NULL CHECK (join_policy IN ('open','approval','invite_only')),
  owner_id TEXT NOT NULL,
  linked_course_id TEXT,
  membership_ends_with_course BOOLEAN NOT NULL DEFAULT FALSE,
  archived_at TIMESTAMPTZ,
  deleted_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, slug)
);
CREATE TABLE cg_group_members (
  group_id TEXT NOT NULL REFERENCES cg_groups(id),
  tenant_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  display_name TEXT NOT NULL DEFAULT 'Member',
  role TEXT NOT NULL CHECK (role IN ('owner','moderator','member','readonly')),
  status TEXT NOT NULL CHECK (status IN ('active','pending','banned')),
  ban_reason TEXT NOT NULL DEFAULT '',
  joined_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (group_id, user_id)
);
CREATE TABLE cg_group_posts (
  id TEXT PRIMARY KEY,
  group_id TEXT NOT NULL REFERENCES cg_groups(id),
  tenant_id TEXT NOT NULL,
  author_id TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('discussion','announcement','resource')),
  body TEXT NOT NULL,
  parent_post_id TEXT REFERENCES cg_group_posts(id),
  pinned BOOLEAN NOT NULL DEFAULT FALSE,
  edit_count INTEGER NOT NULL DEFAULT 0,
  held_for_review BOOLEAN NOT NULL DEFAULT FALSE,
  removed_at TIMESTAMPTZ,
  removed_by TEXT,
  removal_reason TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE cg_group_invites (
  id TEXT PRIMARY KEY,
  group_id TEXT NOT NULL REFERENCES cg_groups(id),
  tenant_id TEXT NOT NULL,
  code_hash TEXT NOT NULL, -- SHA-256 only; plaintext shown once
  created_by TEXT NOT NULL,
  max_uses INTEGER,
  used_count INTEGER NOT NULL DEFAULT 0,
  expires_at TIMESTAMPTZ NOT NULL,
  revoked_at TIMESTAMPTZ
);
CREATE TABLE cg_group_reports (
  id TEXT PRIMARY KEY,
  group_id TEXT NOT NULL REFERENCES cg_groups(id),
  tenant_id TEXT NOT NULL,
  post_id TEXT,
  reporter_id TEXT NOT NULL,
  reason TEXT NOT NULL,
  note TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'open',
  decided_by TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE cg_group_audit (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  group_id TEXT NOT NULL,
  actor_id TEXT NOT NULL,
  action TEXT NOT NULL,
  target_id TEXT NOT NULL DEFAULT '',
  reason TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE cg_group_notifications (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  group_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  kind TEXT NOT NULL,
  read BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
-- Row-level tenant isolation (service also checks tenant on every read).
ALTER TABLE cg_groups ENABLE ROW LEVEL SECURITY;
ALTER TABLE cg_group_members ENABLE ROW LEVEL SECURITY;
ALTER TABLE cg_group_posts ENABLE ROW LEVEL SECURITY;
ALTER TABLE cg_group_invites ENABLE ROW LEVEL SECURITY;
ALTER TABLE cg_group_reports ENABLE ROW LEVEL SECURITY;
ALTER TABLE cg_group_audit ENABLE ROW LEVEL SECURITY;
ALTER TABLE cg_group_notifications ENABLE ROW LEVEL SECURITY;
CREATE POLICY cg_tenant ON cg_groups USING (tenant_id = current_setting('app.tenant_id', true));
CREATE POLICY cg_tenant ON cg_group_members USING (tenant_id = current_setting('app.tenant_id', true));
CREATE POLICY cg_tenant ON cg_group_posts USING (tenant_id = current_setting('app.tenant_id', true));
CREATE POLICY cg_tenant ON cg_group_invites USING (tenant_id = current_setting('app.tenant_id', true));
CREATE POLICY cg_tenant ON cg_group_reports USING (tenant_id = current_setting('app.tenant_id', true));
CREATE POLICY cg_tenant ON cg_group_audit USING (tenant_id = current_setting('app.tenant_id', true));
CREATE POLICY cg_tenant ON cg_group_notifications USING (tenant_id = current_setting('app.tenant_id', true));
