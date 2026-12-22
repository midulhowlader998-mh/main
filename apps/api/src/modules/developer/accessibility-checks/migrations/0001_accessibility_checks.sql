-- Steps 716-720 accessibility checks. Prefixed names avoid collisions
-- with existing design/accessibility tables. Reports are immutable
-- static-audit results: the CHECKs keep the honest boundary at rest --
-- static_only is always true and device/screen-reader/keyboard
-- verification can never be claimed in a row. Publishable implies
-- zero critical findings. NOT applied to any live database.
CREATE TABLE accessibility_reports (
  report_id text PRIMARY KEY,
  tenant_id text NOT NULL,
  subject_type text NOT NULL
    CHECK (subject_type IN ('theme','plugin','app','design','page')),
  subject_id text NOT NULL,
  subject_version text NOT NULL,
  created_by text NOT NULL,
  checks integer NOT NULL CHECK (checks >= 0),
  passed integer NOT NULL CHECK (passed >= 0),
  failed integer NOT NULL CHECK (failed >= 0),
  critical integer NOT NULL CHECK (critical >= 0),
  major integer NOT NULL CHECK (major >= 0),
  minor integer NOT NULL CHECK (minor >= 0),
  findings jsonb NOT NULL DEFAULT '[]'::jsonb
    CHECK (jsonb_typeof(findings) = 'array'),
  declaration_hash text NOT NULL,
  element_count integer NOT NULL CHECK (element_count BETWEEN 1 AND 200),
  publishable boolean NOT NULL DEFAULT false,
  static_only boolean NOT NULL DEFAULT true CHECK (static_only),
  device_verified boolean NOT NULL DEFAULT false CHECK (NOT device_verified),
  screen_reader_verified boolean NOT NULL DEFAULT false
    CHECK (NOT screen_reader_verified),
  keyboard_verified boolean NOT NULL DEFAULT false
    CHECK (NOT keyboard_verified),
  seq bigint NOT NULL,
  CHECK (passed + failed = checks),
  CHECK (critical + major + minor = failed),
  CHECK (NOT publishable OR critical = 0)
);
CREATE INDEX accessibility_reports_subject
  ON accessibility_reports (tenant_id, subject_type, subject_id,
                            subject_version, seq DESC);
-- One remediation task per finding; a critical task can never be waived.
CREATE TABLE accessibility_tasks (
  task_id text PRIMARY KEY,
  report_id text NOT NULL REFERENCES accessibility_reports (report_id),
  tenant_id text NOT NULL,
  subject_type text NOT NULL,
  subject_id text NOT NULL,
  subject_version text NOT NULL,
  rule_id text NOT NULL,
  wcag text NOT NULL,
  element_id text NOT NULL,
  severity text NOT NULL CHECK (severity IN ('critical','major','minor')),
  status text NOT NULL DEFAULT 'open'
    CHECK (status IN ('open','in_progress','resolved','waived')),
  assignee_id text,
  revision integer NOT NULL DEFAULT 1 CHECK (revision >= 1),
  resolution_note text,
  waive_reason text,
  waived_by text,
  CHECK (status <> 'waived' OR severity <> 'critical'),
  CHECK (status <> 'waived'
         OR (waive_reason IS NOT NULL AND waived_by IS NOT NULL)),
  CHECK (status <> 'resolved' OR resolution_note IS NOT NULL)
);
CREATE INDEX accessibility_tasks_tenant
  ON accessibility_tasks (tenant_id, status, severity);
-- Own accessibility preferences only: one row per tenant actor.
CREATE TABLE accessibility_preferences (
  tenant_id text NOT NULL,
  actor_id text NOT NULL,
  reduced_motion boolean NOT NULL DEFAULT false,
  font_scale numeric NOT NULL DEFAULT 1
    CHECK (font_scale IN (1, 1.25, 1.5, 2)),
  high_contrast boolean NOT NULL DEFAULT false,
  announcements boolean NOT NULL DEFAULT true,
  focus_highlight boolean NOT NULL DEFAULT true,
  PRIMARY KEY (tenant_id, actor_id)
);
CREATE TABLE accessibility_audit (
  seq bigint PRIMARY KEY,
  tenant_id text NOT NULL, actor_id text NOT NULL, role text NOT NULL,
  action text NOT NULL, target_id text NOT NULL,
  outcome text NOT NULL DEFAULT 'ok'
);
-- Row-level security is the production boundary: reports and tasks are
-- tenant-scoped unless the host marks the session as accessibility
-- staff (reviewer/super-admin grant); preferences are strictly the
-- actor's own; audit is staff-only. With no setting present, no row
-- matches.
ALTER TABLE accessibility_reports ENABLE ROW LEVEL SECURITY;
ALTER TABLE accessibility_reports FORCE ROW LEVEL SECURITY;
ALTER TABLE accessibility_tasks ENABLE ROW LEVEL SECURITY;
ALTER TABLE accessibility_tasks FORCE ROW LEVEL SECURITY;
ALTER TABLE accessibility_preferences ENABLE ROW LEVEL SECURITY;
ALTER TABLE accessibility_preferences FORCE ROW LEVEL SECURITY;
ALTER TABLE accessibility_audit ENABLE ROW LEVEL SECURITY;
ALTER TABLE accessibility_audit FORCE ROW LEVEL SECURITY;
CREATE POLICY accessibility_reports_scope ON accessibility_reports
  USING (tenant_id = current_setting('app.tenant_id', true)
    OR current_setting('app.accessibility_staff', true) = 'true')
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
CREATE POLICY accessibility_tasks_scope ON accessibility_tasks
  USING (tenant_id = current_setting('app.tenant_id', true)
    OR current_setting('app.accessibility_staff', true) = 'true')
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true)
    OR current_setting('app.accessibility_staff', true) = 'true');
CREATE POLICY accessibility_preferences_own
  ON accessibility_preferences
  USING (tenant_id = current_setting('app.tenant_id', true)
    AND actor_id = current_setting('app.actor_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true)
    AND actor_id = current_setting('app.actor_id', true));
CREATE POLICY accessibility_audit_staff ON accessibility_audit
  USING (current_setting('app.accessibility_staff', true) = 'true')
  WITH CHECK (current_setting('app.accessibility_staff', true) = 'true');
