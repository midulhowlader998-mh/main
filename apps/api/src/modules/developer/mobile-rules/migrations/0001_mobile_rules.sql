-- Steps 711-715 mobile rules. Prefixed names avoid collisions with the
-- existing developer tables. Everything here is declarative: a profile
-- stores rules as JSON, a check stores only the verdict of comparing a
-- submitted declaration with those rules, and a draft stores field
-- names, size and a hash -- never draft values, so sensitive data has
-- no column to land in. device_verified is CHECKed false: this module
-- never runs a screen on a device and must not claim it did.
-- NOT applied to any live database by this change.
CREATE TABLE mobile_rules_profiles (
  tenant_id text NOT NULL,
  slug text NOT NULL CHECK (slug ~ '^[a-z][a-z0-9-]{2,39}$'),
  owner_id text NOT NULL,
  name_bn text, name_en text,
  rules jsonb NOT NULL,
  state text NOT NULL DEFAULT 'draft'
    CHECK (state IN ('draft','submitted','approved','rejected','published','archived')),
  revision integer NOT NULL DEFAULT 1 CHECK (revision >= 1),
  reviewer_id text,
  review_decision text CHECK (review_decision IN ('approved','rejected')),
  review_reason text,
  archive_reason text,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, slug),
  CHECK (name_bn IS NOT NULL OR name_en IS NOT NULL),
  -- Published implies a reviewer approved it first, and the owner is
  -- never the reviewer (also enforced by the service).
  CHECK (state NOT IN ('approved','published') OR review_decision = 'approved'),
  CHECK (reviewer_id IS NULL OR reviewer_id <> owner_id),
  CHECK (state <> 'rejected' OR (review_decision = 'rejected' AND review_reason IS NOT NULL)),
  CHECK (state <> 'archived' OR archive_reason IS NOT NULL),
  -- The non-negotiable mobile floors hold at rest too, not only in code.
  CHECK ((rules #>> '{touch,minTargetPx}')::integer >= 44),
  CHECK ((rules #>> '{touch,minGapPx}')::integer >= 8),
  CHECK ((rules #>> '{layout,allowHorizontalScroll}')::boolean = false),
  CHECK ((rules #>> '{offlineDraft,sensitiveFieldsAllowed}')::boolean = false),
  CHECK ((rules #>> '{offlineDraft,encryptAtRestRequired}')::boolean = true),
  CHECK ((rules #>> '{offlineDraft,clearOnSignOut}')::boolean = true),
  CHECK ((rules #> 'breakpoints' -> 0 ->> 'minWidthPx')::integer = 0)
);
CREATE INDEX mobile_rules_profiles_state ON mobile_rules_profiles (tenant_id, state);
-- One row per compliance check: verdict and counts only. The submitted
-- declaration itself is not stored, and device_verified can never be
-- true in this table.
CREATE TABLE mobile_rules_checks (
  id text PRIMARY KEY,
  tenant_id text NOT NULL,
  actor_id text NOT NULL,
  profile_slug text NOT NULL,
  screen_slug text NOT NULL,
  compliant boolean NOT NULL,
  violation_count integer NOT NULL CHECK (violation_count >= 0),
  checks_run integer NOT NULL CHECK (checks_run >= 0),
  device_verified boolean NOT NULL DEFAULT false CHECK (device_verified = false),
  verification_level text NOT NULL DEFAULT 'declarative_static_only'
    CHECK (verification_level = 'declarative_static_only'),
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (compliant = (violation_count = 0))
);
CREATE INDEX mobile_rules_checks_tenant ON mobile_rules_checks (tenant_id, profile_slug);
-- Offline drafts: metadata only. There is no column for draft values,
-- and contains_sensitive is CHECKed false.
CREATE TABLE mobile_rules_drafts (
  id text PRIMARY KEY,
  tenant_id text NOT NULL,
  actor_id text NOT NULL,
  profile_slug text NOT NULL DEFAULT 'platform-default',
  screen_slug text NOT NULL,
  field_names jsonb NOT NULL DEFAULT '[]'::jsonb,
  payload_hash text CHECK (payload_hash IS NULL OR payload_hash ~ '^[0-9a-f]{64}$'),
  size_bytes integer NOT NULL DEFAULT 0 CHECK (size_bytes >= 0),
  contains_sensitive boolean NOT NULL DEFAULT false CHECK (contains_sensitive = false),
  encrypted_at_rest boolean NOT NULL DEFAULT true CHECK (encrypted_at_rest = true),
  state text NOT NULL DEFAULT 'saved' CHECK (state IN ('saved','synced','discarded')),
  revision integer NOT NULL DEFAULT 1 CHECK (revision >= 1),
  ttl_seconds integer NOT NULL CHECK (ttl_seconds BETWEEN 3600 AND 2592000),
  sync_receipt text,
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (state <> 'synced' OR sync_receipt IS NOT NULL),
  CHECK (state <> 'discarded' OR payload_hash IS NULL)
);
CREATE INDEX mobile_rules_drafts_owner ON mobile_rules_drafts (tenant_id, actor_id, state);
CREATE TABLE mobile_rules_preferences (
  tenant_id text NOT NULL,
  actor_id text NOT NULL,
  density text NOT NULL DEFAULT 'comfortable' CHECK (density IN ('comfortable','compact')),
  navigation text NOT NULL DEFAULT 'bottom' CHECK (navigation IN ('bottom','top')),
  -- Compact density never shrinks the touch target below the floor.
  min_touch_target_px integer NOT NULL DEFAULT 44 CHECK (min_touch_target_px >= 44),
  PRIMARY KEY (tenant_id, actor_id)
);
CREATE TABLE mobile_rules_audit (
  seq bigint PRIMARY KEY,
  tenant_id text NOT NULL, actor_id text NOT NULL, role text NOT NULL,
  action text NOT NULL, detail jsonb NOT NULL DEFAULT '{}'::jsonb,
  at timestamptz NOT NULL DEFAULT now()
);
-- Row-level security is the production tenant boundary: the host sets
-- app.tenant_id per request and policies below scope every row to it.
-- FORCE so the table owner is bound too; with no tenant set, no rows.
ALTER TABLE mobile_rules_profiles ENABLE ROW LEVEL SECURITY;
ALTER TABLE mobile_rules_profiles FORCE ROW LEVEL SECURITY;
ALTER TABLE mobile_rules_checks ENABLE ROW LEVEL SECURITY;
ALTER TABLE mobile_rules_checks FORCE ROW LEVEL SECURITY;
ALTER TABLE mobile_rules_drafts ENABLE ROW LEVEL SECURITY;
ALTER TABLE mobile_rules_drafts FORCE ROW LEVEL SECURITY;
ALTER TABLE mobile_rules_preferences ENABLE ROW LEVEL SECURITY;
ALTER TABLE mobile_rules_preferences FORCE ROW LEVEL SECURITY;
ALTER TABLE mobile_rules_audit ENABLE ROW LEVEL SECURITY;
ALTER TABLE mobile_rules_audit FORCE ROW LEVEL SECURITY;
CREATE POLICY mobile_rules_profiles_tenant ON mobile_rules_profiles
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
CREATE POLICY mobile_rules_checks_tenant ON mobile_rules_checks
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
CREATE POLICY mobile_rules_drafts_tenant ON mobile_rules_drafts
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
CREATE POLICY mobile_rules_preferences_tenant ON mobile_rules_preferences
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
CREATE POLICY mobile_rules_audit_tenant ON mobile_rules_audit
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
