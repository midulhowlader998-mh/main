-- Steps 556-560 plugin sandbox. Prefixed names avoid collisions with
-- existing developer tables. Declarative plugins only: there is no
-- column for executable code, no direct-database or network capability
-- value the CHECK constraints would accept. Capability grants are a
-- subset of the reviewed declaration, enforced by the service and by
-- the grant table referencing declared rows. NOT applied to any live
-- database by this change.
CREATE TABLE plugin_sandbox_plugins (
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
CREATE TABLE plugin_sandbox_declared_capabilities (
  slug text NOT NULL REFERENCES plugin_sandbox_plugins(slug),
  version text NOT NULL,
  capability text NOT NULL CHECK (capability IN
    ('site.read','content.read','media.read','ui.block.render',
     'analytics.read.aggregate','storage.kv','content.write.draft','notify.send')),
  PRIMARY KEY (slug, version, capability)
);
CREATE TABLE plugin_sandbox_hooks (
  slug text NOT NULL REFERENCES plugin_sandbox_plugins(slug),
  version text NOT NULL,
  hook text NOT NULL,
  handler text NOT NULL,
  PRIMARY KEY (slug, version, hook)
);
CREATE TABLE plugin_sandbox_installations (
  tenant_id text NOT NULL, id text NOT NULL,
  site_id text NOT NULL,
  plugin_slug text NOT NULL REFERENCES plugin_sandbox_plugins(slug),
  version text NOT NULL,
  state text NOT NULL DEFAULT 'enabled'
    CHECK (state IN ('enabled','disabled','circuit_open')),
  invocation_count bigint NOT NULL DEFAULT 0 CHECK (invocation_count >= 0),
  failure_count bigint NOT NULL DEFAULT 0 CHECK (failure_count >= 0),
  consecutive_failures integer NOT NULL DEFAULT 0 CHECK (consecutive_failures >= 0),
  seq bigint NOT NULL,
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, site_id, plugin_slug)
);
CREATE TABLE plugin_sandbox_grants (
  tenant_id text NOT NULL, installation_id text NOT NULL,
  capability text NOT NULL CHECK (capability IN
    ('site.read','content.read','media.read','ui.block.render',
     'analytics.read.aggregate','storage.kv','content.write.draft','notify.send')),
  PRIMARY KEY (tenant_id, installation_id, capability),
  FOREIGN KEY (tenant_id, installation_id)
    REFERENCES plugin_sandbox_installations(tenant_id, id)
);
CREATE TABLE plugin_sandbox_invocations (
  tenant_id text NOT NULL, seq bigint NOT NULL,
  installation_id text NOT NULL, plugin_slug text NOT NULL,
  hook text NOT NULL,
  outcome text NOT NULL CHECK (outcome IN ('succeeded','failed')),
  code text,
  PRIMARY KEY (tenant_id, seq)
);
CREATE TABLE plugin_sandbox_kv (
  tenant_id text NOT NULL, installation_id text NOT NULL,
  key text NOT NULL CHECK (char_length(key) <= 128),
  value jsonb NOT NULL,
  PRIMARY KEY (tenant_id, installation_id, key),
  FOREIGN KEY (tenant_id, installation_id)
    REFERENCES plugin_sandbox_installations(tenant_id, id)
);
CREATE TABLE plugin_sandbox_events (
  seq bigint PRIMARY KEY, event_type text NOT NULL,
  actor_id text NOT NULL, role text NOT NULL, tenant_id text,
  plugin_slug text, installation_id text
);
-- Tenant isolation: unset tenant matches nothing.
ALTER TABLE plugin_sandbox_installations ENABLE ROW LEVEL SECURITY;
ALTER TABLE plugin_sandbox_installations FORCE ROW LEVEL SECURITY;
CREATE POLICY plugin_sandbox_installations_tenant ON plugin_sandbox_installations FOR ALL
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), ''))
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), ''));
ALTER TABLE plugin_sandbox_grants ENABLE ROW LEVEL SECURITY;
ALTER TABLE plugin_sandbox_grants FORCE ROW LEVEL SECURITY;
CREATE POLICY plugin_sandbox_grants_tenant ON plugin_sandbox_grants FOR ALL
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), ''))
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), ''));
ALTER TABLE plugin_sandbox_invocations ENABLE ROW LEVEL SECURITY;
ALTER TABLE plugin_sandbox_invocations FORCE ROW LEVEL SECURITY;
CREATE POLICY plugin_sandbox_invocations_tenant ON plugin_sandbox_invocations FOR ALL
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), ''))
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), ''));
ALTER TABLE plugin_sandbox_kv ENABLE ROW LEVEL SECURITY;
ALTER TABLE plugin_sandbox_kv FORCE ROW LEVEL SECURITY;
CREATE POLICY plugin_sandbox_kv_tenant ON plugin_sandbox_kv FOR ALL
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), ''))
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), ''));
