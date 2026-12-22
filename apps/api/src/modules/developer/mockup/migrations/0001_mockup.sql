-- Steps 721-725 mockup / wireframe (approval before code). NOT applied
-- to any live database by this change. A version row stores a
-- declarative specification only: there is no column for server code,
-- scripts, raw HTML/CSS or external assets, so a mockup cannot carry
-- them at rest. The image port is unbound, so screenshot_ref is pinned
-- NULL and is_screenshot is pinned false: no fake screenshot can be
-- written. Approval is kept by CHECKs (approved implies a reviewer
-- different from the author), and every table is tenant-bound.
CREATE TABLE mockup_mockups (
  tenant_id text NOT NULL,
  slug text NOT NULL CHECK (slug ~ '^[a-z][a-z0-9-]{2,39}$'
    AND slug NOT IN ('screen','criteria','gate-check','admin')),
  owner_id text NOT NULL,
  target_key text NOT NULL CHECK (target_key ~ '^[a-z][a-z0-9_-]{1,39}(/[a-z][a-z0-9_-]{1,39}){0,2}$'),
  change_kind text NOT NULL CHECK (change_kind IN
    ('new_screen','layout_change','new_flow','major_change','minor_copy')),
  archived boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, slug)
);
CREATE INDEX mockup_mockups_target ON mockup_mockups (tenant_id, target_key);
CREATE TABLE mockup_versions (
  tenant_id text NOT NULL,
  slug text NOT NULL,
  version text NOT NULL CHECK (version ~ '^[0-9]+\.[0-9]+\.[0-9]+$'),
  spec jsonb NOT NULL,
  fingerprint text NOT NULL CHECK (fingerprint ~ '^[0-9a-f]{64}$'),
  status text NOT NULL DEFAULT 'draft'
    CHECK (status IN ('draft','in_review','approved','rejected','superseded','archived')),
  author_id text NOT NULL,
  reviewer_id text,
  review_decision text CHECK (review_decision IN ('approved','rejected')),
  review_reason text,
  screenshot_ref text CHECK (screenshot_ref IS NULL),
  screenshot_state text NOT NULL DEFAULT 'unbound_pending'
    CHECK (screenshot_state = 'unbound_pending'),
  is_screenshot boolean NOT NULL DEFAULT false CHECK (is_screenshot = false),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, slug, version),
  FOREIGN KEY (tenant_id, slug) REFERENCES mockup_mockups (tenant_id, slug),
  CHECK (status NOT IN ('approved','superseded','archived')
    OR (review_decision = 'approved' AND reviewer_id IS NOT NULL
      AND reviewer_id <> author_id)),
  CHECK (status <> 'rejected'
    OR (review_decision = 'rejected' AND review_reason IS NOT NULL
      AND reviewer_id IS NOT NULL AND reviewer_id <> author_id))
);
CREATE INDEX mockup_versions_status ON mockup_versions (tenant_id, status);
-- One effective approved version per tenant target: a newer approval
-- supersedes the older one in the same transaction.
CREATE UNIQUE INDEX mockup_versions_one_approved_per_slug
  ON mockup_versions (tenant_id, slug) WHERE status = 'approved';
CREATE TABLE mockup_comments (
  tenant_id text NOT NULL,
  id text NOT NULL,
  slug text NOT NULL,
  version text NOT NULL,
  screen_id text NOT NULL,
  component_id text,
  body text CHECK (body IS NULL OR char_length(body) BETWEEN 1 AND 2000),
  author_id text NOT NULL,
  author_role text NOT NULL CHECK (author_role IN
    ('developer','member','reviewer','super_admin')),
  resolved boolean NOT NULL DEFAULT false,
  resolved_by text,
  deleted boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, slug, version)
    REFERENCES mockup_versions (tenant_id, slug, version),
  -- A removed comment keeps its history row but never its text.
  CHECK (deleted = false OR body IS NULL),
  CHECK (resolved = false OR resolved_by IS NOT NULL)
);
CREATE INDEX mockup_comments_version
  ON mockup_comments (tenant_id, slug, version);
CREATE TABLE mockup_approvals (
  tenant_id text NOT NULL,
  slug text NOT NULL,
  version text NOT NULL,
  approver_id text NOT NULL,
  decision text NOT NULL CHECK (decision IN ('approved','rejected')),
  reason text,
  at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, slug, version, decision),
  FOREIGN KEY (tenant_id, slug, version)
    REFERENCES mockup_versions (tenant_id, slug, version),
  CHECK (decision <> 'rejected' OR reason IS NOT NULL)
);
CREATE TABLE mockup_audit (
  tenant_id text NOT NULL, seq bigint NOT NULL,
  actor_id text NOT NULL, role text NOT NULL,
  action text NOT NULL, detail jsonb NOT NULL DEFAULT '{}'::jsonb,
  at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, seq)
);
-- Tenant isolation: unset tenant matches nothing.
ALTER TABLE mockup_mockups ENABLE ROW LEVEL SECURITY;
ALTER TABLE mockup_mockups FORCE ROW LEVEL SECURITY;
CREATE POLICY mockup_mockups_tenant ON mockup_mockups
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
ALTER TABLE mockup_versions ENABLE ROW LEVEL SECURITY;
ALTER TABLE mockup_versions FORCE ROW LEVEL SECURITY;
CREATE POLICY mockup_versions_tenant ON mockup_versions
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
ALTER TABLE mockup_comments ENABLE ROW LEVEL SECURITY;
ALTER TABLE mockup_comments FORCE ROW LEVEL SECURITY;
CREATE POLICY mockup_comments_tenant ON mockup_comments
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
ALTER TABLE mockup_approvals ENABLE ROW LEVEL SECURITY;
ALTER TABLE mockup_approvals FORCE ROW LEVEL SECURITY;
CREATE POLICY mockup_approvals_tenant ON mockup_approvals
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
ALTER TABLE mockup_audit ENABLE ROW LEVEL SECURITY;
ALTER TABLE mockup_audit FORCE ROW LEVEL SECURITY;
CREATE POLICY mockup_audit_tenant ON mockup_audit
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
