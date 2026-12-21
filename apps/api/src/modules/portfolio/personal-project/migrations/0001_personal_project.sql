-- Steps 461-465 personal project. Prefixed names avoid collisions with
-- other modules. Private by default: visibility has no public value.
-- NOT applied to any live database by this change.
CREATE TABLE personal_projects (
  tenant_id text NOT NULL, id text NOT NULL, owner_id text NOT NULL,
  title_bn text, title_en text, goal_bn text, goal_en text, note_bn text, note_en text,
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active','paused','completed','archived')),
  visibility text NOT NULL DEFAULT 'private' CHECK (visibility IN ('private','shared','link_limited')),
  link_token_hash text, version integer NOT NULL DEFAULT 1 CHECK (version >= 1),
  deleted boolean NOT NULL DEFAULT false, owner_closed boolean NOT NULL DEFAULT false,
  PRIMARY KEY (tenant_id, id),
  CHECK (title_bn IS NOT NULL OR title_en IS NOT NULL),
  CHECK ((visibility = 'link_limited') = (link_token_hash IS NOT NULL)),
  CHECK (NOT deleted OR link_token_hash IS NULL)
);
CREATE INDEX personal_projects_owner ON personal_projects (tenant_id, owner_id, status) WHERE NOT deleted;

CREATE TABLE personal_project_tasks (
  tenant_id text NOT NULL, project_id text NOT NULL, id text NOT NULL,
  title_bn text, title_en text, done boolean NOT NULL DEFAULT false,
  created_by text NOT NULL, completed_by text,
  PRIMARY KEY (tenant_id, project_id, id),
  FOREIGN KEY (tenant_id, project_id) REFERENCES personal_projects (tenant_id, id) ON DELETE CASCADE,
  CHECK (title_bn IS NOT NULL OR title_en IS NOT NULL),
  CHECK (done = (completed_by IS NOT NULL))
);
CREATE TABLE personal_project_shares (
  tenant_id text NOT NULL, project_id text NOT NULL, user_id text NOT NULL,
  permission text NOT NULL CHECK (permission IN ('view','edit')),
  active boolean NOT NULL DEFAULT true,
  PRIMARY KEY (tenant_id, project_id, user_id),
  FOREIGN KEY (tenant_id, project_id) REFERENCES personal_projects (tenant_id, id) ON DELETE CASCADE
);
CREATE TABLE personal_project_attachments (
  tenant_id text NOT NULL, project_id text NOT NULL, id text NOT NULL,
  file_ref text NOT NULL, file_name text NOT NULL, mime_type text NOT NULL,
  size_bytes bigint NOT NULL CHECK (size_bytes > 0 AND size_bytes <= 10485760),
  scan_status text NOT NULL CHECK (scan_status IN ('unverified_no_port','verified_clean')),
  added_by text NOT NULL,
  PRIMARY KEY (tenant_id, project_id, id),
  FOREIGN KEY (tenant_id, project_id) REFERENCES personal_projects (tenant_id, id) ON DELETE CASCADE
);
CREATE TABLE personal_project_events (
  tenant_id text NOT NULL, seq bigint NOT NULL, project_id text NOT NULL,
  action text NOT NULL, actor_id text NOT NULL,
  message_bn text NOT NULL, message_en text NOT NULL,
  PRIMARY KEY (tenant_id, seq)
);
CREATE TABLE personal_project_idempotency (
  tenant_id text NOT NULL, actor_id text NOT NULL, idem_key text NOT NULL, project_id text NOT NULL,
  PRIMARY KEY (tenant_id, actor_id, idem_key)
);
ALTER TABLE personal_projects ENABLE ROW LEVEL SECURITY;
ALTER TABLE personal_projects FORCE ROW LEVEL SECURITY;
ALTER TABLE personal_project_tasks ENABLE ROW LEVEL SECURITY;
ALTER TABLE personal_project_tasks FORCE ROW LEVEL SECURITY;
ALTER TABLE personal_project_shares ENABLE ROW LEVEL SECURITY;
ALTER TABLE personal_project_shares FORCE ROW LEVEL SECURITY;
ALTER TABLE personal_project_attachments ENABLE ROW LEVEL SECURITY;
ALTER TABLE personal_project_attachments FORCE ROW LEVEL SECURITY;
ALTER TABLE personal_project_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE personal_project_events FORCE ROW LEVEL SECURITY;
ALTER TABLE personal_project_idempotency ENABLE ROW LEVEL SECURITY;
ALTER TABLE personal_project_idempotency FORCE ROW LEVEL SECURITY;
-- Host sets app.tenant_id per request; owner/share checks stay in service
-- (and must be re-proven against real PostgreSQL before any live claim).
CREATE POLICY tenant_isolation ON personal_projects USING (tenant_id = current_setting('app.tenant_id', true));
CREATE POLICY tenant_isolation ON personal_project_tasks USING (tenant_id = current_setting('app.tenant_id', true));
CREATE POLICY tenant_isolation ON personal_project_shares USING (tenant_id = current_setting('app.tenant_id', true));
CREATE POLICY tenant_isolation ON personal_project_attachments USING (tenant_id = current_setting('app.tenant_id', true));
CREATE POLICY tenant_isolation ON personal_project_events USING (tenant_id = current_setting('app.tenant_id', true));
CREATE POLICY tenant_isolation ON personal_project_idempotency USING (tenant_id = current_setting('app.tenant_id', true));
