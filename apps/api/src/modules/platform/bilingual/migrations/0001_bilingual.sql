-- Bilingual bn/en (steps 366-370): translation catalog + per-user
-- locale preference. The code catalog (catalog.js) is the source of
-- truth for core strings; these tables mirror it and hold tenant
-- overrides, legacy partial rows and saved preferences.
-- Honesty is in the schema, not only in code:
--  * a bn value must contain Bangla script, an en value must not;
--  * machine output marked reviewed requires a named human reviewer;
--  * values are plain text (no markup characters);
--  * tenant_id NULL on catalog rows = platform entry, visible to all;
--    a tenant override is visible only under that tenant (RLS).
-- NOT YET RUN against a live PostgreSQL in this workspace -- static
-- reading only, see README.
BEGIN;

CREATE TABLE translation_keys (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id TEXT CHECK (tenant_id IS NULL OR char_length(tenant_id) BETWEEN 1 AND 128),
  key TEXT NOT NULL CHECK (key ~ '^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)+$'),
  source_locale TEXT NOT NULL DEFAULT 'bn' CHECK (source_locale IN ('bn','en')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE NULLS NOT DISTINCT (tenant_id, key)
);

CREATE TABLE translation_values (
  key_id UUID NOT NULL REFERENCES translation_keys(id) ON DELETE CASCADE,
  tenant_id TEXT CHECK (tenant_id IS NULL OR char_length(tenant_id) BETWEEN 1 AND 128),
  locale TEXT NOT NULL CHECK (locale IN ('bn','en')),
  text TEXT NOT NULL CHECK (char_length(text) BETWEEN 1 AND 500),
  origin TEXT NOT NULL CHECK (origin IN ('human','machine')),
  reviewed BOOLEAN NOT NULL DEFAULT false,
  reviewed_by TEXT CHECK (reviewed_by IS NULL OR char_length(reviewed_by) BETWEEN 1 AND 128),
  -- Machine output is never presented as reviewed: a reviewed
  -- machine value must name the human who reviewed it.
  CHECK (NOT (origin = 'machine' AND reviewed) OR reviewed_by IS NOT NULL),
  -- Plain text only: no markup can be planted in the catalog.
  CHECK (text !~ '[<>]'),
  -- Script integrity: bn is Bangla script, en carries none of it.
  CHECK (locale <> 'bn' OR text ~ '[ঀ-৿]'),
  CHECK (locale <> 'en' OR text !~ '[ঀ-৿]'),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (key_id, locale)
);
CREATE INDEX translation_values_locale_idx ON translation_values (locale);
CREATE INDEX translation_keys_key_idx ON translation_keys (key);

-- One saved preference per (tenant, account). tenant_id '' means the
-- account has no tenant (platform-level user); the empty sentinel
-- keeps the primary key and the RLS equality exact.
CREATE TABLE user_locale_preferences (
  tenant_id TEXT NOT NULL DEFAULT '' CHECK (char_length(tenant_id) <= 128),
  account_id TEXT NOT NULL CHECK (char_length(account_id) BETWEEN 1 AND 128),
  locale TEXT NOT NULL CHECK (locale IN ('bn','en')),
  version INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, account_id)
);

-- RLS: platform catalog rows are readable by the app role; tenant
-- overrides only under that tenant's app.tenant_id. No permissive
-- write policy for platform rows: they change only through the
-- service role. A preference row is readable/writable only by its
-- own account under its own tenant setting.
ALTER TABLE translation_keys ENABLE ROW LEVEL SECURITY;
ALTER TABLE translation_keys FORCE ROW LEVEL SECURITY;
ALTER TABLE translation_values ENABLE ROW LEVEL SECURITY;
ALTER TABLE translation_values FORCE ROW LEVEL SECURITY;
ALTER TABLE user_locale_preferences ENABLE ROW LEVEL SECURITY;
ALTER TABLE user_locale_preferences FORCE ROW LEVEL SECURITY;

CREATE POLICY translation_keys_read ON translation_keys
  FOR SELECT USING (
    tenant_id IS NULL
    OR tenant_id = current_setting('app.tenant_id', true));
CREATE POLICY translation_keys_tenant_write ON translation_keys
  FOR INSERT WITH CHECK (
    tenant_id = current_setting('app.tenant_id', true));
CREATE POLICY translation_values_read ON translation_values
  FOR SELECT USING (
    tenant_id IS NULL
    OR tenant_id = current_setting('app.tenant_id', true));
CREATE POLICY translation_values_tenant_write ON translation_values
  FOR INSERT WITH CHECK (
    tenant_id = current_setting('app.tenant_id', true));

CREATE POLICY user_locale_preferences_own ON user_locale_preferences
  FOR ALL USING (
    account_id = current_setting('app.account_id', true)
    AND tenant_id = COALESCE(current_setting('app.tenant_id', true), ''))
  WITH CHECK (
    account_id = current_setting('app.account_id', true)
    AND tenant_id = COALESCE(current_setting('app.tenant_id', true), ''));

COMMIT;
