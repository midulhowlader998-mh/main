-- Analytics core (steps 521-525). New tables only; the existing
-- analytics module's tables are untouched. Recorded events only:
-- subject stored solely as a tenant-salted hash, dimensions are
-- allowlisted codes, and there is no column that could hold a name,
-- contact detail, free text or precise location.
BEGIN;

CREATE TABLE analytics_core_events (
  tenant_id    text NOT NULL,
  event_id     text NOT NULL,
  event_name   text NOT NULL CHECK (event_name IN (
    'enrollment_completed','course_completed','lesson_started',
    'course_dropped','order_completed','refund_completed')),
  subject_hash text NOT NULL CHECK (subject_hash ~ '^[0-9a-f]{64}$'),
  scope_id     text NOT NULL,
  day          date NOT NULL,
  dimensions   jsonb NOT NULL DEFAULT '{}'::jsonb
    CHECK (dimensions - 'category' - 'channel' - 'level'
           - 'course_ref' - 'store_ref' = '{}'::jsonb),
  fingerprint  text NOT NULL,
  PRIMARY KEY (tenant_id, event_id)
);

CREATE TABLE analytics_core_daily_rollups (
  tenant_id         text NOT NULL,
  day               date NOT NULL,
  event_name        text NOT NULL,
  scope_id          text NOT NULL,
  recorded_events   integer NOT NULL CHECK (recorded_events >= 0),
  distinct_subjects integer NOT NULL CHECK (distinct_subjects >= 0),
  PRIMARY KEY (tenant_id, day, event_name, scope_id)
);

CREATE TABLE analytics_core_metric_definitions (
  metric_key  text NOT NULL,
  version     integer NOT NULL CHECK (version >= 1),
  event_name  text,
  kind        text NOT NULL CHECK (kind IN ('distinct_subjects','events','rate')),
  numerator   text,
  denominator text,
  label_bn    text NOT NULL,
  label_en    text NOT NULL,
  PRIMARY KEY (metric_key, version)
);

CREATE TABLE analytics_core_report_exports (
  export_id     uuid PRIMARY KEY,
  tenant_id     text NOT NULL,
  owner_actor_id text NOT NULL,
  scope_id      text,
  format        text NOT NULL CHECK (format IN ('json','csv')),
  range_from    date,
  range_to      date,
  rows          jsonb NOT NULL, -- aggregate rows only, never subject rows
  total_matching integer NOT NULL CHECK (total_matching >= 0),
  truncated     boolean NOT NULL DEFAULT false
);

CREATE TABLE analytics_core_dead_letters (
  tenant_id  text NOT NULL,
  event_id   text NOT NULL,
  event_name text,
  reason     text NOT NULL,
  PRIMARY KEY (tenant_id, event_id)
);

-- Tenant isolation at the database layer: unset tenant = no rows.
ALTER TABLE analytics_core_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE analytics_core_events FORCE ROW LEVEL SECURITY;
CREATE POLICY analytics_core_events_tenant ON analytics_core_events
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));

ALTER TABLE analytics_core_daily_rollups ENABLE ROW LEVEL SECURITY;
ALTER TABLE analytics_core_daily_rollups FORCE ROW LEVEL SECURITY;
CREATE POLICY analytics_core_rollups_tenant ON analytics_core_daily_rollups
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));

ALTER TABLE analytics_core_report_exports ENABLE ROW LEVEL SECURITY;
ALTER TABLE analytics_core_report_exports FORCE ROW LEVEL SECURITY;
CREATE POLICY analytics_core_exports_tenant ON analytics_core_report_exports
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));

ALTER TABLE analytics_core_dead_letters ENABLE ROW LEVEL SECURITY;
ALTER TABLE analytics_core_dead_letters FORCE ROW LEVEL SECURITY;
CREATE POLICY analytics_core_dead_letters_tenant ON analytics_core_dead_letters
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));

COMMIT;
