-- Mini-apps module schema (PostgreSQL). Owner: miniapps module only.
-- Mirrors registry.js / installs.js state machines. Tenant/user ids are
-- opaque text (no hard FK into identity/tenancy tables). Consent and audit
-- rows are append-only. A killed app or platform must block launch in the
-- service layer; these tables only record the state honestly.
BEGIN;

CREATE TABLE miniapps_apps (
  slug          text PRIMARY KEY CHECK (slug ~ '^[a-z][a-z0-9-]{2,39}$'),
  publisher_id  text NOT NULL,
  current_version text,
  killed_at     timestamptz,
  killed_by     text,
  kill_reason   text,
  created_at    timestamptz NOT NULL DEFAULT now(),
  CHECK ((killed_at IS NULL) = (kill_reason IS NULL))
);

CREATE TABLE miniapps_versions (
  slug        text NOT NULL REFERENCES miniapps_apps(slug),
  version     text NOT NULL CHECK (version ~ '^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)(-[0-9A-Za-z.-]+)?$'),
  status      text NOT NULL CHECK (status IN
                ('draft','submitted','in_review','approved','rejected','published','yanked')),
  manifest    jsonb NOT NULL,
  review      jsonb,
  yank        jsonb,
  created_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (slug, version)  -- versions are immutable: insert-only rows
);
-- Published manifest must carry an https entry point (service validates fully).
ALTER TABLE miniapps_versions ADD CONSTRAINT miniapps_entry_https
  CHECK (manifest->>'entryUrl' LIKE 'https://%');
CREATE INDEX miniapps_versions_status ON miniapps_versions (status);

ALTER TABLE miniapps_apps ADD CONSTRAINT miniapps_current_version_fk
  FOREIGN KEY (slug, current_version) REFERENCES miniapps_versions(slug, version);

CREATE TABLE miniapps_installs (
  tenant_id      text NOT NULL,
  user_id        text,  -- NULL = tenant-wide install
  slug           text NOT NULL REFERENCES miniapps_apps(slug),
  version        text NOT NULL,
  status         text NOT NULL CHECK (status IN ('active','uninstalled')),
  granted_scopes text[] NOT NULL DEFAULT '{}',
  installed_by   text NOT NULL,
  installed_at   timestamptz NOT NULL DEFAULT now(),
  uninstalled_at timestamptz,
  FOREIGN KEY (slug, version) REFERENCES miniapps_versions(slug, version),
  CHECK ((status = 'uninstalled') = (uninstalled_at IS NOT NULL))
);
CREATE UNIQUE INDEX miniapps_installs_user_key
  ON miniapps_installs (tenant_id, user_id, slug) WHERE user_id IS NOT NULL;
CREATE UNIQUE INDEX miniapps_installs_tenant_key
  ON miniapps_installs (tenant_id, slug) WHERE user_id IS NULL;
CREATE INDEX miniapps_installs_tenant ON miniapps_installs (tenant_id, status);

CREATE TABLE miniapps_consent_history (
  id               bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  tenant_id        text NOT NULL,
  user_id          text,
  slug             text NOT NULL,
  version          text NOT NULL,
  granted_scopes   text[] NOT NULL,
  sensitive_scopes text[] NOT NULL DEFAULT '{}',
  consented_at     timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX miniapps_consent_lookup ON miniapps_consent_history (tenant_id, user_id, slug);

CREATE TABLE miniapps_platform_kill_switch (
  id          smallint PRIMARY KEY CHECK (id = 1),  -- singleton row
  killed      boolean NOT NULL DEFAULT false,
  actor_id    text,
  reason      text,
  changed_at  timestamptz NOT NULL DEFAULT now(),
  CHECK (NOT killed OR (actor_id IS NOT NULL AND reason IS NOT NULL))
);
INSERT INTO miniapps_platform_kill_switch (id) VALUES (1);

CREATE TABLE miniapps_audit_log (
  id         bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  actor_id   text NOT NULL,
  action     text NOT NULL,
  slug       text,
  detail     jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX miniapps_audit_slug ON miniapps_audit_log (slug, created_at);

-- Tenant isolation for install/consent rows (app sets app.tenant_id per request).
ALTER TABLE miniapps_installs ENABLE ROW LEVEL SECURITY;
CREATE POLICY miniapps_installs_tenant ON miniapps_installs
  USING (tenant_id = current_setting('app.tenant_id', true));
ALTER TABLE miniapps_consent_history ENABLE ROW LEVEL SECURITY;
CREATE POLICY miniapps_consent_tenant ON miniapps_consent_history
  USING (tenant_id = current_setting('app.tenant_id', true));

COMMIT;
