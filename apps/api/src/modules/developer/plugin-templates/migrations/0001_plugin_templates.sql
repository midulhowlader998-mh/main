-- ধাপ ৬৭৬–৬৮০ প্লাগইন ছাঁচ। উপসর্গযুক্ত নামে বিদ্যমান টেবিলের সঙ্গে
-- সংঘর্ষ নেই। ছাঁচ ঘোষণামূলক মাত্র: কোডের কোনো স্তম্ভ নেই, আর
-- ঘোষণার ভিতরেও কোড-ক্ষেত্র থাকলে বাধা আটকায়। সম্মত ক্ষমতা
-- ঘোষিত তালিকার উপসেট — সেবা ও অনুমোদিত-ক্ষমতার বাধা দুটোই
-- ধরে রাখে। কোনো জীবন্ত ডেটাবেসে প্রয়োগ হয়নি।
CREATE TABLE plugin_templates_templates (
  tenant_id text NOT NULL,
  slug text NOT NULL CHECK (slug ~ '^[a-z0-9][a-z0-9-]{2,63}$'),
  owner_id text NOT NULL,
  origin text NOT NULL DEFAULT 'developer'
    CHECK (origin IN ('developer')),
  current_published_version text,
  seq bigint NOT NULL,
  PRIMARY KEY (tenant_id, slug)
);
CREATE TABLE plugin_templates_versions (
  tenant_id text NOT NULL,
  slug text NOT NULL,
  version text NOT NULL CHECK (version ~ '^\d+\.\d+\.\d+$'),
  state text NOT NULL DEFAULT 'draft'
    CHECK (state IN ('draft','submitted','approved','rejected',
      'published','yanked')),
  manifest jsonb NOT NULL
    CHECK (NOT (manifest ?| ARRAY['code','script','source','eval',
      'command','exec','function','handlerCode','sql','shell',
      'secret','password','token','apiKey'])),
  fingerprint text NOT NULL,
  copy_hold boolean NOT NULL DEFAULT false,
  copy_suspect_of text,
  original_work_attestation boolean NOT NULL
    CHECK (original_work_attestation),
  source_declaration text NOT NULL
    CHECK (char_length(source_declaration) BETWEEN 10 AND 500),
  review_note text,
  yank_reason text,
  seq bigint NOT NULL,
  CHECK (NOT copy_hold OR state = 'submitted'),
  CHECK (state <> 'yanked' OR yank_reason IS NOT NULL),
  PRIMARY KEY (tenant_id, slug, version),
  FOREIGN KEY (tenant_id, slug)
    REFERENCES plugin_templates_templates(tenant_id, slug)
);
CREATE TABLE plugin_templates_installations (
  tenant_id text NOT NULL,
  id text NOT NULL,
  site_id text NOT NULL,
  template_slug text NOT NULL,
  version text NOT NULL,
  state text NOT NULL DEFAULT 'enabled'
    CHECK (state IN ('enabled','disabled','circuit_open')),
  config jsonb NOT NULL DEFAULT '{}'::jsonb,
  invocation_count bigint NOT NULL DEFAULT 0
    CHECK (invocation_count >= 0),
  failure_count bigint NOT NULL DEFAULT 0 CHECK (failure_count >= 0),
  consecutive_failures integer NOT NULL DEFAULT 0
    CHECK (consecutive_failures >= 0),
  seq bigint NOT NULL,
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, site_id, template_slug, version)
);
CREATE TABLE plugin_templates_grants (
  tenant_id text NOT NULL,
  installation_id text NOT NULL,
  capability text NOT NULL CHECK (capability IN
    ('site.read','content.read','media.read','ui.block.render',
     'analytics.read.aggregate','storage.kv','content.write.draft',
     'notify.send')),
  PRIMARY KEY (tenant_id, installation_id, capability),
  FOREIGN KEY (tenant_id, installation_id)
    REFERENCES plugin_templates_installations(tenant_id, id)
);
CREATE TABLE plugin_templates_invocations (
  tenant_id text NOT NULL,
  seq bigint NOT NULL,
  installation_id text NOT NULL,
  template_slug text NOT NULL,
  hook text NOT NULL,
  outcome text NOT NULL CHECK (outcome IN ('succeeded','failed')),
  error_code text,
  PRIMARY KEY (tenant_id, seq)
);
CREATE TABLE plugin_templates_audit (
  tenant_id text NOT NULL,
  seq bigint NOT NULL,
  event_type text NOT NULL,
  actor_id text NOT NULL,
  role text NOT NULL,
  template_slug text,
  installation_id text,
  PRIMARY KEY (tenant_id, seq)
);
-- ভাড়াটে বিচ্ছিন্নতা: ভাড়াটে বসানো না থাকলে কোনো সারি মেলে না।
ALTER TABLE plugin_templates_templates ENABLE ROW LEVEL SECURITY;
ALTER TABLE plugin_templates_templates FORCE ROW LEVEL SECURITY;
CREATE POLICY plugin_templates_templates_tenant
  ON plugin_templates_templates FOR ALL
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), ''))
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), ''));
ALTER TABLE plugin_templates_versions ENABLE ROW LEVEL SECURITY;
ALTER TABLE plugin_templates_versions FORCE ROW LEVEL SECURITY;
CREATE POLICY plugin_templates_versions_tenant
  ON plugin_templates_versions FOR ALL
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), ''))
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), ''));
ALTER TABLE plugin_templates_installations ENABLE ROW LEVEL SECURITY;
ALTER TABLE plugin_templates_installations FORCE ROW LEVEL SECURITY;
CREATE POLICY plugin_templates_installations_tenant
  ON plugin_templates_installations FOR ALL
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), ''))
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), ''));
ALTER TABLE plugin_templates_grants ENABLE ROW LEVEL SECURITY;
ALTER TABLE plugin_templates_grants FORCE ROW LEVEL SECURITY;
CREATE POLICY plugin_templates_grants_tenant
  ON plugin_templates_grants FOR ALL
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), ''))
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), ''));
ALTER TABLE plugin_templates_invocations ENABLE ROW LEVEL SECURITY;
ALTER TABLE plugin_templates_invocations FORCE ROW LEVEL SECURITY;
CREATE POLICY plugin_templates_invocations_tenant
  ON plugin_templates_invocations FOR ALL
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), ''))
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), ''));
ALTER TABLE plugin_templates_audit ENABLE ROW LEVEL SECURITY;
ALTER TABLE plugin_templates_audit FORCE ROW LEVEL SECURITY;
CREATE POLICY plugin_templates_audit_tenant
  ON plugin_templates_audit FOR ALL
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), ''))
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), ''));
