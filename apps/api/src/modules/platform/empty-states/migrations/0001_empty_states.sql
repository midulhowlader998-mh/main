-- Empty states (steps 361-365): templates + bn/en translations.
-- The code registry (registry.js) is the source of truth; these
-- tables mirror it for admin/QA inspection and tenant overrides.
-- A template is usable only with BOTH locales present -- registration
-- enforces it in code, the PK (template_id, locale) plus locale
-- CHECK keep the mirror honest. tenant_id NULL = platform template;
-- a tenant override is visible only to that tenant (RLS below).
-- NOT YET RUN against a live PostgreSQL in this workspace -- static
-- reading only, see README.
BEGIN;

CREATE TABLE empty_state_templates (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id TEXT CHECK (tenant_id IS NULL OR char_length(tenant_id) BETWEEN 1 AND 128),
  context TEXT NOT NULL CHECK (context ~ '^[a-z][a-z0-9_]{1,47}$'),
  state TEXT NOT NULL CHECK (state IN
    ('empty','filtered_empty','blocked','error','no_permission','loading')),
  next_action_type TEXT NOT NULL CHECK (next_action_type IN
    ('navigate','clear_filter','retry','none')),
  -- Internal paths only: no scheme, no protocol-relative URL.
  next_action_href TEXT CHECK (next_action_href IS NULL OR
    next_action_href ~ '^/([a-z0-9\-_][a-z0-9\-_/]*)?$'),
  CHECK ((next_action_type IN ('navigate','clear_filter'))
         = (next_action_href IS NOT NULL)),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE NULLS NOT DISTINCT (tenant_id, context, state)
);

CREATE TABLE empty_state_translations (
  template_id UUID NOT NULL REFERENCES empty_state_templates(id) ON DELETE CASCADE,
  tenant_id TEXT CHECK (tenant_id IS NULL OR char_length(tenant_id) BETWEEN 1 AND 128),
  locale TEXT NOT NULL CHECK (locale IN ('bn','en')),
  title TEXT NOT NULL CHECK (char_length(title) BETWEEN 1 AND 280),
  message TEXT NOT NULL CHECK (char_length(message) BETWEEN 1 AND 280),
  action_label TEXT NOT NULL DEFAULT '' CHECK (char_length(action_label) <= 60),
  PRIMARY KEY (template_id, locale)
);
CREATE INDEX empty_state_translations_locale_idx
  ON empty_state_translations (locale);
CREATE INDEX empty_state_templates_context_state_idx
  ON empty_state_templates (context, state);

-- RLS: platform templates (tenant_id NULL) are readable by the app
-- role; a tenant override is readable/writable only under that
-- tenant's app.tenant_id setting. No permissive write policy for
-- platform rows: they change only through the service role.
ALTER TABLE empty_state_templates ENABLE ROW LEVEL SECURITY;
ALTER TABLE empty_state_templates FORCE ROW LEVEL SECURITY;
ALTER TABLE empty_state_translations ENABLE ROW LEVEL SECURITY;
ALTER TABLE empty_state_translations FORCE ROW LEVEL SECURITY;

CREATE POLICY empty_state_templates_read ON empty_state_templates
  FOR SELECT USING (
    tenant_id IS NULL
    OR tenant_id = current_setting('app.tenant_id', true));
CREATE POLICY empty_state_templates_tenant_write ON empty_state_templates
  FOR INSERT WITH CHECK (
    tenant_id = current_setting('app.tenant_id', true));
CREATE POLICY empty_state_translations_read ON empty_state_translations
  FOR SELECT USING (
    tenant_id IS NULL
    OR tenant_id = current_setting('app.tenant_id', true));
CREATE POLICY empty_state_translations_tenant_write ON empty_state_translations
  FOR INSERT WITH CHECK (
    tenant_id = current_setting('app.tenant_id', true));

COMMIT;
