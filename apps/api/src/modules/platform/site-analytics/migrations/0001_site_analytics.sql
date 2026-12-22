-- Steps 991-995 site analytics. Prefixed names avoid collisions
-- with other modules (chunk names analytics_events,
-- analytics_daily_rollups, analytics_goals, analytics_consents
-- map onto these). There is no raw IP/email/phone/name column and
-- no date/time column: a visitor exists only as a site-salted
-- hash, order is seq only, and day_label is an opaque label from
-- the verified collection source. Consent is required before any
-- event row can exist for a visitor hash (enforced in service;
-- consent status is checked on every ingestion). Counts are
-- derived from event rows, never stored as self-declared totals
-- except daily rollups, which are aggregates with k=5
-- suppression applied before anything leaves the service.
-- NOT applied to any live database by this change.
CREATE TABLE site_analytics_sites (
  tenant_id text NOT NULL,
  site_id text NOT NULL,
  name_bn text NOT NULL, name_en text NOT NULL,
  ownership_verification_ref text NOT NULL,
  revision integer NOT NULL DEFAULT 1 CHECK (revision >= 1),
  PRIMARY KEY (tenant_id, site_id)
);
CREATE TABLE site_analytics_members (
  tenant_id text NOT NULL,
  site_id text NOT NULL,
  user_id text NOT NULL,
  role_key text NOT NULL
    CHECK (role_key IN ('owner','admin','analytics_viewer',
                        'privacy_reviewer')),
  PRIMARY KEY (tenant_id, site_id, user_id),
  FOREIGN KEY (tenant_id, site_id)
    REFERENCES site_analytics_sites (tenant_id, site_id)
);
CREATE TABLE site_analytics_consents (
  tenant_id text NOT NULL,
  site_id text NOT NULL,
  visitor_hash text NOT NULL
    CHECK (visitor_hash ~ '^[0-9a-f]{64}$'),
  consent_status text NOT NULL
    CHECK (consent_status IN ('granted','withdrawn')),
  PRIMARY KEY (tenant_id, site_id, visitor_hash),
  FOREIGN KEY (tenant_id, site_id)
    REFERENCES site_analytics_sites (tenant_id, site_id)
);
CREATE TABLE site_analytics_events (
  tenant_id text NOT NULL,
  site_id text NOT NULL,
  event_id text NOT NULL,
  seq bigint NOT NULL,
  event_kind text NOT NULL
    CHECK (event_kind IN ('page_view','click','signup','purchase',
      'booking','enquiry','download','form_submit')),
  page_ref text NOT NULL
    CHECK (page_ref ~ '^/[A-Za-z0-9._~/-]{0,200}$'),
  language_label text NOT NULL
    CHECK (language_label IN ('bn','en','other')),
  device_label text NOT NULL
    CHECK (device_label IN ('mobile','desktop','tablet','other')),
  visitor_hash text NOT NULL
    CHECK (visitor_hash ~ '^[0-9a-f]{64}$'),
  day_label text NOT NULL,
  PRIMARY KEY (tenant_id, site_id, event_id),
  FOREIGN KEY (tenant_id, site_id)
    REFERENCES site_analytics_sites (tenant_id, site_id),
  FOREIGN KEY (tenant_id, site_id, visitor_hash)
    REFERENCES site_analytics_consents
      (tenant_id, site_id, visitor_hash)
);
CREATE INDEX site_analytics_events_site
  ON site_analytics_events (tenant_id, site_id, event_kind);
CREATE TABLE site_analytics_daily_rollups (
  tenant_id text NOT NULL,
  site_id text NOT NULL,
  day_label text NOT NULL,
  page_ref text NOT NULL,
  views_count integer NOT NULL CHECK (views_count >= 0),
  visitors_count integer NOT NULL CHECK (visitors_count >= 0),
  PRIMARY KEY (tenant_id, site_id, day_label, page_ref),
  FOREIGN KEY (tenant_id, site_id)
    REFERENCES site_analytics_sites (tenant_id, site_id)
);
CREATE TABLE site_analytics_goals (
  tenant_id text NOT NULL,
  site_id text NOT NULL,
  goal_id text NOT NULL,
  name_bn text NOT NULL, name_en text NOT NULL,
  event_kind text NOT NULL
    CHECK (event_kind IN ('click','signup','purchase','booking',
      'enquiry','download','form_submit')),
  PRIMARY KEY (tenant_id, site_id, goal_id),
  FOREIGN KEY (tenant_id, site_id)
    REFERENCES site_analytics_sites (tenant_id, site_id)
);
CREATE TABLE site_analytics_exports (
  tenant_id text NOT NULL,
  site_id text NOT NULL,
  seq bigint NOT NULL,
  exported_by text NOT NULL,
  PRIMARY KEY (tenant_id, site_id, seq),
  FOREIGN KEY (tenant_id, site_id)
    REFERENCES site_analytics_sites (tenant_id, site_id)
);
CREATE TABLE site_analytics_audit (
  seq bigint PRIMARY KEY,
  tenant_id text NOT NULL, actor_id text NOT NULL,
  action text NOT NULL, site_id text NOT NULL,
  outcome text NOT NULL DEFAULT 'ok'
);
-- Row-level security is the production boundary: rows are visible
-- only inside their own tenant. There is no staff bypass policy;
-- a staff claim grants no analytics permission. With no tenant
-- setting present, no row matches.
ALTER TABLE site_analytics_sites ENABLE ROW LEVEL SECURITY;
ALTER TABLE site_analytics_sites FORCE ROW LEVEL SECURITY;
ALTER TABLE site_analytics_members ENABLE ROW LEVEL SECURITY;
ALTER TABLE site_analytics_members FORCE ROW LEVEL SECURITY;
ALTER TABLE site_analytics_consents ENABLE ROW LEVEL SECURITY;
ALTER TABLE site_analytics_consents FORCE ROW LEVEL SECURITY;
ALTER TABLE site_analytics_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE site_analytics_events FORCE ROW LEVEL SECURITY;
ALTER TABLE site_analytics_daily_rollups ENABLE ROW LEVEL SECURITY;
ALTER TABLE site_analytics_daily_rollups FORCE ROW LEVEL SECURITY;
ALTER TABLE site_analytics_goals ENABLE ROW LEVEL SECURITY;
ALTER TABLE site_analytics_goals FORCE ROW LEVEL SECURITY;
ALTER TABLE site_analytics_exports ENABLE ROW LEVEL SECURITY;
ALTER TABLE site_analytics_exports FORCE ROW LEVEL SECURITY;
ALTER TABLE site_analytics_audit ENABLE ROW LEVEL SECURITY;
ALTER TABLE site_analytics_audit FORCE ROW LEVEL SECURITY;
CREATE POLICY site_analytics_sites_tenant
  ON site_analytics_sites
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
CREATE POLICY site_analytics_members_tenant
  ON site_analytics_members
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
CREATE POLICY site_analytics_consents_tenant
  ON site_analytics_consents
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
CREATE POLICY site_analytics_events_tenant
  ON site_analytics_events
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
CREATE POLICY site_analytics_daily_rollups_tenant
  ON site_analytics_daily_rollups
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
CREATE POLICY site_analytics_goals_tenant
  ON site_analytics_goals
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
CREATE POLICY site_analytics_exports_tenant
  ON site_analytics_exports
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
CREATE POLICY site_analytics_audit_tenant
  ON site_analytics_audit
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
