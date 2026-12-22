-- Steps 976-980 scope gate. Prefixed names avoid collisions with
-- other modules (chunk names policy_site_kinds/policy_boundary_checks/
-- policy_violations/policy_decisions map onto these).
--
-- Corrected scope (owner decision, superseding the chunk's
-- digital-only boundary): sellers may sell physical goods; physical
-- commerce, hotel, travel, restaurant and real-estate site kinds are
-- allowed. Excluded only: dating, gambling/betting, prohibited
-- goods/services and child-harmful content. The seed below states
-- that plainly: physical_goods_store is 'allowed', the four core
-- kinds are 'prohibited', and no column or status lets a decision
-- loosen the core list at rest. Unknown kinds are stored as
-- 'unknown' with creation_allowed false (fail-closed) unless a bound
-- classifier port verified them. There is no date/time column, so no
-- backdated approval can be represented.
-- NOT applied to any live database by this change.
CREATE TABLE scope_gate_site_kinds (
  kind_key text PRIMARY KEY
    CHECK (kind_key ~ '^[a-z0-9][a-z0-9_]{2,63}$'),
  name_bn text NOT NULL, name_en text NOT NULL,
  category text NOT NULL,
  allowed_status text NOT NULL
    CHECK (allowed_status IN ('allowed','prohibited')),
  rationale_bn text, rationale_en text,
  CHECK (allowed_status <> 'prohibited'
         OR kind_key IN ('dating','gambling_betting',
                         'prohibited_goods_services','child_harmful'))
);
INSERT INTO scope_gate_site_kinds
  (kind_key, name_bn, name_en, category, allowed_status) VALUES
  ('physical_goods_store','শারীরিক পণ্যের দোকান','Physical goods store','commerce','allowed'),
  ('digital_goods_store','ডিজিটাল পণ্যের দোকান','Digital goods store','commerce','allowed'),
  ('mixed_goods_store','শারীরিক ও ডিজিটাল পণ্যের দোকান','Physical and digital goods store','commerce','allowed'),
  ('marketplace','বাজার-মঞ্চ','Marketplace','commerce','allowed'),
  ('classifieds','শ্রেণিবদ্ধ বিজ্ঞাপন','Classifieds','commerce','allowed'),
  ('directory','তালিকা-নির্দেশিকা','Directory','directory','allowed'),
  ('education_site','শিক্ষা প্রতিষ্ঠানের সাইট','Education institution site','education','allowed'),
  ('course_site','কোর্সের সাইট','Course site','education','allowed'),
  ('blog','ব্লগ','Blog','content','allowed'),
  ('news_site','সংবাদ সাইট','News site','content','allowed'),
  ('magazine_site','ম্যাগাজিন সাইট','Magazine site','content','allowed'),
  ('company_site','কোম্পানির সাইট','Company site','business','allowed'),
  ('portfolio_site','পোর্টফোলিও সাইট','Portfolio site','business','allowed'),
  ('job_board','চাকরির বোর্ড','Job board','business','allowed'),
  ('community_forum','সম্প্রদায় ফোরাম','Community forum','community','allowed'),
  ('nonprofit_site','অলাভজনক সংস্থার সাইট','Nonprofit site','community','allowed'),
  ('real_estate_site','রিয়েল-এস্টেট সাইট','Real estate site','services','allowed'),
  ('hotel_site','হোটেলের সাইট','Hotel site','services','allowed'),
  ('travel_site','ভ্রমণের সাইট','Travel site','services','allowed'),
  ('restaurant_site','রেস্তোরাঁর সাইট','Restaurant site','services','allowed'),
  ('services_site','সেবার সাইট','Services site','services','allowed'),
  ('saas_site','সফটওয়্যার সেবার সাইট','SaaS product site','business','allowed'),
  ('auction_site','নিলামের সাইট','Auction site','commerce','allowed');
INSERT INTO scope_gate_site_kinds
  (kind_key, name_bn, name_en, category, allowed_status,
   rationale_bn, rationale_en) VALUES
  ('dating','ডেটিং','Dating','prohibited','prohibited',
   'ডেটিং সেবা এই প্ল্যাটফর্মের পরিধির বাইরে।',
   'Dating services are outside this platform scope.'),
  ('gambling_betting','জুয়া ও বাজি','Gambling and betting','prohibited','prohibited',
   'জুয়া, বাজি ও ক্যাসিনো-ধরনের সেবা চলবে না।',
   'Gambling, betting and casino-style services are not allowed.'),
  ('prohibited_goods_services','নিষিদ্ধ পণ্য ও সেবা','Prohibited goods and services','prohibited','prohibited',
   'আইনত নিষিদ্ধ বা প্ল্যাটফর্ম-নিষিদ্ধ পণ্য/সেবা চলবে না।',
   'Legally or platform-prohibited goods/services are not allowed.'),
  ('child_harmful','শিশু-ক্ষতিকর বিষয়','Child-harmful content','prohibited','prohibited',
   'শিশুদের ক্ষতি করে এমন বিষয়বস্তু কোনোভাবেই চলবে না।',
   'Content harmful to children is never allowed.');
CREATE TABLE scope_gate_checks (
  tenant_id text NOT NULL,
  check_id text NOT NULL,
  kind_key text NOT NULL,
  mapped_kind_key text,
  decision text NOT NULL
    CHECK (decision IN ('allowed','blocked','unknown')),
  creation_allowed boolean NOT NULL DEFAULT false,
  reasons jsonb NOT NULL DEFAULT '[]'::jsonb
    CHECK (jsonb_typeof(reasons) = 'array'),
  signals jsonb NOT NULL DEFAULT '[]'::jsonb
    CHECK (jsonb_typeof(signals) = 'array'),
  verification text NOT NULL
    CHECK (verification IN ('catalog','port_verified','port_unbound',
                            'port_declined','port_failed',
                            'port_mismatch')),
  verification_ref text,
  title_bn text NOT NULL, title_en text NOT NULL,
  categories jsonb NOT NULL DEFAULT '[]'::jsonb
    CHECK (jsonb_typeof(categories) = 'array'),
  checked_by text NOT NULL,
  scope_revision integer NOT NULL CHECK (scope_revision >= 1),
  content_hash text NOT NULL,
  PRIMARY KEY (tenant_id, check_id),
  CHECK (creation_allowed = (decision = 'allowed')),
  CHECK (decision <> 'allowed'
         OR mapped_kind_key IS NOT NULL),
  CHECK (mapped_kind_key IS NULL
         OR mapped_kind_key NOT IN ('dating','gambling_betting',
             'prohibited_goods_services','child_harmful')),
  CHECK (verification <> 'port_verified'
         OR verification_ref IS NOT NULL)
);
CREATE INDEX scope_gate_checks_tenant
  ON scope_gate_checks (tenant_id, decision);
CREATE TABLE scope_gate_violations (
  tenant_id text NOT NULL,
  violation_id text NOT NULL,
  site_ref text NOT NULL,
  violation_kind text NOT NULL
    CHECK (violation_kind IN ('dating','gambling_betting',
        'prohibited_goods_services','child_harmful')),
  evidence_ref text NOT NULL,
  summary_bn text NOT NULL, summary_en text NOT NULL,
  status text NOT NULL DEFAULT 'open'
    CHECK (status IN ('open','confirmed','dismissed')),
  reported_by text NOT NULL,
  reviewed_by text,
  resolution_reason text,
  revision integer NOT NULL DEFAULT 1 CHECK (revision >= 1),
  PRIMARY KEY (tenant_id, violation_id),
  CHECK (status = 'open'
         OR (reviewed_by IS NOT NULL
             AND reviewed_by <> reported_by
             AND resolution_reason IS NOT NULL))
);
CREATE TABLE scope_gate_decisions (
  tenant_id text NOT NULL,
  decision_id text NOT NULL,
  title_bn text NOT NULL, title_en text NOT NULL,
  rationale_bn text NOT NULL, rationale_en text NOT NULL,
  change_type text NOT NULL
    CHECK (change_type IN ('tighten','revoke_restriction',
                           'record_only')),
  target_kind_key text,
  status text NOT NULL DEFAULT 'proposed'
    CHECK (status IN ('proposed','approved','rejected','revoked',
                      'withdrawn')),
  proposed_by text NOT NULL,
  decided_by text,
  resolution_reason text,
  revision integer NOT NULL DEFAULT 1 CHECK (revision >= 1),
  PRIMARY KEY (tenant_id, decision_id),
  CHECK ((change_type = 'record_only') = (target_kind_key IS NULL)),
  CHECK (target_kind_key IS NULL
         OR target_kind_key NOT IN ('dating','gambling_betting',
             'prohibited_goods_services','child_harmful')),
  CHECK (status <> 'approved'
         OR (decided_by IS NOT NULL AND decided_by <> proposed_by))
);
CREATE TABLE scope_gate_restrictions (
  tenant_id text NOT NULL,
  kind_key text NOT NULL
    CHECK (kind_key NOT IN ('dating','gambling_betting',
        'prohibited_goods_services','child_harmful')),
  reason text NOT NULL,
  restricted_by text NOT NULL,
  PRIMARY KEY (tenant_id, kind_key)
);
CREATE TABLE scope_gate_audit (
  seq bigint PRIMARY KEY,
  tenant_id text NOT NULL, actor_id text NOT NULL, role text NOT NULL,
  action text NOT NULL, target_id text NOT NULL,
  outcome text NOT NULL DEFAULT 'ok'
);
-- Row-level security is the production boundary: tenant rows are
-- visible only inside their own tenant; the catalog is world-readable
-- inside the platform and writable by nobody through the app role;
-- audit rows additionally require the host to mark the session with
-- a bound scope-gate staff grant (app.scope_gate_staff). With no
-- setting present, no tenant row matches.
ALTER TABLE scope_gate_site_kinds ENABLE ROW LEVEL SECURITY;
ALTER TABLE scope_gate_site_kinds FORCE ROW LEVEL SECURITY;
ALTER TABLE scope_gate_checks ENABLE ROW LEVEL SECURITY;
ALTER TABLE scope_gate_checks FORCE ROW LEVEL SECURITY;
ALTER TABLE scope_gate_violations ENABLE ROW LEVEL SECURITY;
ALTER TABLE scope_gate_violations FORCE ROW LEVEL SECURITY;
ALTER TABLE scope_gate_decisions ENABLE ROW LEVEL SECURITY;
ALTER TABLE scope_gate_decisions FORCE ROW LEVEL SECURITY;
ALTER TABLE scope_gate_restrictions ENABLE ROW LEVEL SECURITY;
ALTER TABLE scope_gate_restrictions FORCE ROW LEVEL SECURITY;
ALTER TABLE scope_gate_audit ENABLE ROW LEVEL SECURITY;
ALTER TABLE scope_gate_audit FORCE ROW LEVEL SECURITY;
CREATE POLICY scope_gate_site_kinds_read ON scope_gate_site_kinds
  FOR SELECT USING (true);
CREATE POLICY scope_gate_site_kinds_no_write ON scope_gate_site_kinds
  FOR INSERT WITH CHECK (false);
CREATE POLICY scope_gate_site_kinds_no_update ON scope_gate_site_kinds
  FOR UPDATE USING (false) WITH CHECK (false);
CREATE POLICY scope_gate_site_kinds_no_delete ON scope_gate_site_kinds
  FOR DELETE USING (false);
CREATE POLICY scope_gate_checks_tenant ON scope_gate_checks
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
CREATE POLICY scope_gate_violations_tenant ON scope_gate_violations
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
CREATE POLICY scope_gate_decisions_tenant ON scope_gate_decisions
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
CREATE POLICY scope_gate_restrictions_tenant ON scope_gate_restrictions
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
CREATE POLICY scope_gate_audit_staff ON scope_gate_audit
  USING (tenant_id = current_setting('app.tenant_id', true)
    AND current_setting('app.scope_gate_staff', true) = 'true')
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true)
    AND current_setting('app.scope_gate_staff', true) = 'true');
