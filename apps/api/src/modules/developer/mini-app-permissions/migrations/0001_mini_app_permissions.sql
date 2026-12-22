-- Steps 606-610 mini-app permissions. Chunk table names
-- (mini_app_permission_defs, mini_app_grants, mini_app_consent_events)
-- plus prefixed companions. Declarative declarations only: there is no
-- column for executable code, and the capability CHECK lists accept no
-- db/network/fs/secrets/direct-payment/cross-tenant/child-data value.
-- Grants are a subset of the reviewed declaration, enforced by the
-- service; every grant/revoke lands in mini_app_consent_events.
-- NOT applied to any live database by this change.
CREATE TABLE mini_app_perm_apps (
  slug text PRIMARY KEY CHECK (slug ~ '^[a-z0-9][a-z0-9-]{2,63}$'),
  developer_id text NOT NULL,
  state text NOT NULL DEFAULT 'pending_review'
    CHECK (state IN ('pending_review','approved','rejected','disabled')),
  title_bn text, title_en text,
  version text NOT NULL CHECK (version ~ '^\d+\.\d+\.\d+$'),
  review_note text,
  seq bigint NOT NULL,
  CHECK (title_bn IS NOT NULL OR title_en IS NOT NULL)
);
CREATE TABLE mini_app_permission_defs (
  slug text NOT NULL REFERENCES mini_app_perm_apps(slug),
  version text NOT NULL,
  capability text NOT NULL CHECK (capability IN
    ('profile.read.basic','content.read','media.read','ui.render',
     'storage.kv','media.upload','analytics.read.aggregate',
     'location.read.coarse','share.create','payment.request',
     'profile.read.contact','content.write.draft','notify.send',
     'location.read.precise','friends.read.list')),
  risk_tier text NOT NULL CHECK (risk_tier IN ('low','medium','high')),
  purpose_bn text, purpose_en text,
  PRIMARY KEY (slug, version, capability),
  CHECK (purpose_bn IS NOT NULL OR purpose_en IS NOT NULL)
);
CREATE TABLE mini_app_perm_installations (
  tenant_id text NOT NULL, id text NOT NULL,
  owner_id text NOT NULL,
  mini_app_slug text NOT NULL REFERENCES mini_app_perm_apps(slug),
  consented_version text NOT NULL,
  state text NOT NULL DEFAULT 'enabled'
    CHECK (state IN ('enabled','disabled','needs_reconsent')),
  call_count bigint NOT NULL DEFAULT 0 CHECK (call_count >= 0),
  seq bigint NOT NULL,
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, owner_id, mini_app_slug)
);
CREATE TABLE mini_app_grants (
  tenant_id text NOT NULL, installation_id text NOT NULL,
  capability text NOT NULL CHECK (capability IN
    ('profile.read.basic','content.read','media.read','ui.render',
     'storage.kv','media.upload','analytics.read.aggregate',
     'location.read.coarse','share.create','payment.request',
     'profile.read.contact','content.write.draft','notify.send',
     'location.read.precise','friends.read.list')),
  max_calls bigint CHECK (max_calls IS NULL OR max_calls > 0),
  used_calls bigint NOT NULL DEFAULT 0 CHECK (used_calls >= 0),
  PRIMARY KEY (tenant_id, installation_id, capability),
  FOREIGN KEY (tenant_id, installation_id)
    REFERENCES mini_app_perm_installations(tenant_id, id)
);
CREATE TABLE mini_app_consent_events (
  tenant_id text NOT NULL, seq bigint NOT NULL,
  installation_id text NOT NULL,
  actor_id text NOT NULL,
  event_type text NOT NULL
    CHECK (event_type IN ('grant','revoke','reconsent','reconsent_required')),
  capability text,
  version text NOT NULL,
  PRIMARY KEY (tenant_id, seq),
  FOREIGN KEY (tenant_id, installation_id)
    REFERENCES mini_app_perm_installations(tenant_id, id)
);
CREATE TABLE mini_app_perm_kv (
  tenant_id text NOT NULL, installation_id text NOT NULL,
  key text NOT NULL CHECK (char_length(key) <= 128),
  value jsonb NOT NULL,
  PRIMARY KEY (tenant_id, installation_id, key),
  FOREIGN KEY (tenant_id, installation_id)
    REFERENCES mini_app_perm_installations(tenant_id, id)
);
CREATE TABLE mini_app_perm_events (
  seq bigint PRIMARY KEY, event_type text NOT NULL,
  actor_id text NOT NULL, role text NOT NULL, tenant_id text,
  mini_app_slug text, installation_id text
);
-- Tenant isolation: unset tenant matches nothing.
ALTER TABLE mini_app_perm_installations ENABLE ROW LEVEL SECURITY;
ALTER TABLE mini_app_perm_installations FORCE ROW LEVEL SECURITY;
CREATE POLICY mini_app_perm_installations_tenant ON mini_app_perm_installations FOR ALL
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), ''))
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), ''));
ALTER TABLE mini_app_grants ENABLE ROW LEVEL SECURITY;
ALTER TABLE mini_app_grants FORCE ROW LEVEL SECURITY;
CREATE POLICY mini_app_grants_tenant ON mini_app_grants FOR ALL
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), ''))
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), ''));
ALTER TABLE mini_app_consent_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE mini_app_consent_events FORCE ROW LEVEL SECURITY;
CREATE POLICY mini_app_consent_events_tenant ON mini_app_consent_events FOR ALL
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), ''))
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), ''));
ALTER TABLE mini_app_perm_kv ENABLE ROW LEVEL SECURITY;
ALTER TABLE mini_app_perm_kv FORCE ROW LEVEL SECURITY;
CREATE POLICY mini_app_perm_kv_tenant ON mini_app_perm_kv FOR ALL
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), ''))
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), ''));
