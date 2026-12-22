-- Steps 651-655 automation market. NOT applied to any live database.
-- Templates are declarative only: one allowlisted trigger plus ordered
-- allowlisted action steps with bounded params. There is no code, script,
-- URL or secret column anywhere; a webhook destination is only the
-- installer's own destination_key, resolved by the runtime.
-- Permissions are derived from trigger+actions in the service layer and
-- mirrored here; the database rejects published-without-approval and
-- child-unsafe permission/action rows too. No install-count or run-count
-- column exists: no source, no invented numbers. Age filtering (unknown
-- age = most restricted) is enforced in the service layer from the host
-- session; RLS here guards tenant isolation.

CREATE TABLE automation_market_templates (
  tenant_id text NOT NULL, slug text NOT NULL
    CHECK (slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$' AND char_length(slug) BETWEEN 3 AND 64),
  title_bn text NOT NULL, title_en text NOT NULL,
  summary_bn text NOT NULL, summary_en text NOT NULL,
  visibility text NOT NULL CHECK (visibility IN ('public','private')),
  review_state text NOT NULL CHECK (review_state IN ('draft','approved','rejected')),
  publish_state text NOT NULL
    CHECK (publish_state IN ('unpublished','published','yanked','withdrawn')),
  approval_ref text,
  age_rating text NOT NULL CHECK (age_rating IN ('everyone','teen','adult')),
  version text NOT NULL
    CHECK (version ~ '^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)(-[0-9A-Za-z.-]+)?$'),
  trigger_type text NOT NULL CHECK (trigger_type IN
    ('schedule.daily','schedule.weekly','form.submitted','order.created',
     'message.received','file.uploaded','payment.received','webhook.received')),
  trigger_params jsonb NOT NULL DEFAULT '{}'::jsonb
    CHECK (jsonb_typeof(trigger_params) = 'object'),
  price_type text NOT NULL CHECK (price_type IN ('free','paid')),
  price_amount_minor bigint NOT NULL DEFAULT 0
    CHECK (price_amount_minor BETWEEN 0 AND 100000000),
  price_currency text CHECK (price_currency ~ '^[A-Z]{3}$'),
  developer_slug text NOT NULL, developer_name text NOT NULL,
  owner_actor_id text, withdraw_reason text, idempotency_key text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (slug),
  CHECK ((review_state = 'approved') = (approval_ref IS NOT NULL)),
  CHECK (publish_state <> 'published' OR review_state = 'approved'),
  CHECK ((price_type = 'free' AND price_amount_minor = 0 AND price_currency IS NULL)
      OR (price_type = 'paid' AND price_amount_minor >= 1 AND price_currency IS NOT NULL)),
  -- Child safety at the trigger too: everyone templates only schedule
  -- triggers; teen templates never payment triggers.
  CHECK (age_rating <> 'everyone'
      OR trigger_type IN ('schedule.daily','schedule.weekly')),
  CHECK (age_rating <> 'teen' OR trigger_type <> 'payment.received')
);

CREATE TABLE automation_market_steps (
  tenant_id text NOT NULL,
  slug text NOT NULL REFERENCES automation_market_templates (slug),
  position integer NOT NULL CHECK (position BETWEEN 0 AND 19),
  step_id text NOT NULL CHECK (step_id ~ '^[a-z0-9]+(-[a-z0-9]+)*$'),
  action text NOT NULL CHECK (action IN
    ('notification.send','delay.wait','condition.check','record.create',
     'record.update','email.send','message.send','ai.summarize',
     'file.create','webhook.call','payment.request')),
  params jsonb NOT NULL DEFAULT '{}'::jsonb
    CHECK (jsonb_typeof(params) = 'object'),
  PRIMARY KEY (slug, position),
  UNIQUE (slug, step_id)
);
-- Child safety in the database too: an everyone-rated template can only
-- hold safe actions, a teen template never webhook/payment actions.
CREATE FUNCTION automation_market_step_guard() RETURNS trigger AS $$
DECLARE rating text;
BEGIN
  SELECT age_rating INTO rating FROM automation_market_templates WHERE slug = NEW.slug;
  IF rating = 'everyone' AND NEW.action NOT IN
      ('notification.send','delay.wait','condition.check') THEN
    RAISE EXCEPTION 'everyone-rated template cannot hold non-safe action';
  END IF;
  IF rating = 'teen' AND NEW.action IN ('webhook.call','payment.request') THEN
    RAISE EXCEPTION 'teen-rated template cannot send externally or request payments';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER automation_market_step_guard
  BEFORE INSERT OR UPDATE ON automation_market_steps
  FOR EACH ROW EXECUTE FUNCTION automation_market_step_guard();

CREATE TABLE automation_market_categories (
  tenant_id text NOT NULL,
  slug text NOT NULL REFERENCES automation_market_templates (slug),
  category text NOT NULL CHECK (category ~ '^[a-z0-9]+(-[a-z0-9]+)*$'),
  PRIMARY KEY (slug, category)
);

CREATE TABLE automation_market_tags (
  tenant_id text NOT NULL,
  slug text NOT NULL REFERENCES automation_market_templates (slug),
  tag text NOT NULL CHECK (tag ~ '^[a-z0-9]+(-[a-z0-9]+)*$'),
  PRIMARY KEY (slug, tag)
);

CREATE TABLE automation_market_permissions (
  tenant_id text NOT NULL,
  slug text NOT NULL REFERENCES automation_market_templates (slug),
  permission text NOT NULL CHECK (permission IN
    ('automation.schedule','notifications.send','forms.read','orders.read',
     'messages.read','webhooks.receive','records.write','email.send',
     'messages.send','ai.invoke','files.write','files.read','payments.read',
     'network.external','payments.request')),
  PRIMARY KEY (slug, permission)
);
CREATE FUNCTION automation_market_permission_guard() RETURNS trigger AS $$
DECLARE rating text;
BEGIN
  SELECT age_rating INTO rating FROM automation_market_templates WHERE slug = NEW.slug;
  IF rating = 'everyone' AND NEW.permission NOT IN
      ('automation.schedule','notifications.send') THEN
    RAISE EXCEPTION 'everyone-rated template cannot request non-safe permission';
  END IF;
  IF rating = 'teen' AND NEW.permission IN
      ('payments.request','payments.read','network.external') THEN
    RAISE EXCEPTION 'teen-rated template cannot request payment or external permission';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER automation_market_permission_guard
  BEFORE INSERT OR UPDATE ON automation_market_permissions
  FOR EACH ROW EXECUTE FUNCTION automation_market_permission_guard();

CREATE TABLE automation_market_history (
  tenant_id text NOT NULL,
  slug text NOT NULL REFERENCES automation_market_templates (slug),
  seq bigint NOT NULL, event text NOT NULL
    CHECK (event IN ('created','updated','version','price','permissions',
      'definition','age_rating','state','withdrawn')),
  detail jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (slug, seq)
);
CREATE TABLE automation_market_installs (
  tenant_id text NOT NULL, -- listing tenant
  installer_tenant_id text NOT NULL, installer_actor_id text NOT NULL,
  ref text NOT NULL, slug text NOT NULL REFERENCES automation_market_templates (slug),
  version text NOT NULL,
  state text NOT NULL DEFAULT 'active' CHECK (state IN ('active','paused')),
  consented_permissions jsonb NOT NULL DEFAULT '[]'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (ref),
  UNIQUE (slug, installer_tenant_id, installer_actor_id)
);
-- A run row exists only when the runtime port confirmed acceptance; the
-- status is exactly what the port reported, failed included.
CREATE TABLE automation_market_runs (
  tenant_id text NOT NULL, -- listing tenant
  runner_tenant_id text NOT NULL, runner_actor_id text NOT NULL,
  ref text NOT NULL, slug text NOT NULL REFERENCES automation_market_templates (slug),
  install_ref text NOT NULL REFERENCES automation_market_installs (ref),
  version text NOT NULL,
  status text NOT NULL CHECK (status IN ('queued','running','completed','failed')),
  idempotency_key text,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (ref),
  UNIQUE (slug, runner_tenant_id, runner_actor_id, idempotency_key)
);
CREATE TABLE automation_market_reviews (
  tenant_id text NOT NULL, -- listing tenant
  reviewer_tenant_id text NOT NULL, reviewer_actor_id text NOT NULL,
  ref text NOT NULL, slug text NOT NULL REFERENCES automation_market_templates (slug),
  stars integer NOT NULL CHECK (stars BETWEEN 1 AND 5),
  body text, hidden boolean NOT NULL DEFAULT false,
  verified_install boolean NOT NULL CHECK (verified_install),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (ref),
  UNIQUE (slug, reviewer_tenant_id, reviewer_actor_id)
);
CREATE TABLE automation_market_reports (
  tenant_id text NOT NULL, -- listing tenant
  reporter_tenant_id text NOT NULL, reporter_actor_id text NOT NULL,
  ref text NOT NULL, slug text NOT NULL REFERENCES automation_market_templates (slug),
  reason text NOT NULL
    CHECK (reason IN ('spam','malware','copyright','misleading','broken','child_safety','other')),
  details text,
  status text NOT NULL DEFAULT 'open'
    CHECK (status IN ('open','reviewed','actioned','dismissed')),
  resolution_note text,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (ref)
);
CREATE TABLE automation_market_audit (
  tenant_id text NOT NULL, seq bigint NOT NULL, actor_id text NOT NULL,
  action text NOT NULL, target_slug text, outcome text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, seq)
);
-- Tenant isolation: unset tenant matches nothing private. The only
-- cross-tenant read is a genuinely public template row (age filtering
-- still applies in the service layer before anything is shown).
ALTER TABLE automation_market_templates ENABLE ROW LEVEL SECURITY;
ALTER TABLE automation_market_templates FORCE ROW LEVEL SECURITY;
CREATE POLICY automation_market_templates_read ON automation_market_templates FOR SELECT
  USING (tenant_id = current_setting('app.tenant_id', true)
    OR (visibility = 'public' AND review_state = 'approved'
        AND publish_state = 'published' AND approval_ref IS NOT NULL));
CREATE POLICY automation_market_templates_write ON automation_market_templates
  FOR INSERT WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
CREATE POLICY automation_market_templates_update ON automation_market_templates FOR UPDATE
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
CREATE POLICY automation_market_templates_delete ON automation_market_templates FOR DELETE
  USING (tenant_id = current_setting('app.tenant_id', true));

ALTER TABLE automation_market_steps ENABLE ROW LEVEL SECURITY;
ALTER TABLE automation_market_steps FORCE ROW LEVEL SECURITY;
CREATE POLICY automation_market_steps_tenant ON automation_market_steps
  USING (tenant_id = current_setting('app.tenant_id', true)
    OR EXISTS (SELECT 1 FROM automation_market_templates l WHERE l.slug = automation_market_steps.slug
      AND l.visibility = 'public' AND l.review_state = 'approved'
      AND l.publish_state = 'published' AND l.approval_ref IS NOT NULL))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));

ALTER TABLE automation_market_categories ENABLE ROW LEVEL SECURITY;
ALTER TABLE automation_market_categories FORCE ROW LEVEL SECURITY;
CREATE POLICY automation_market_categories_tenant ON automation_market_categories
  USING (tenant_id = current_setting('app.tenant_id', true)
    OR EXISTS (SELECT 1 FROM automation_market_templates l WHERE l.slug = automation_market_categories.slug
      AND l.visibility = 'public' AND l.review_state = 'approved'
      AND l.publish_state = 'published' AND l.approval_ref IS NOT NULL))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));

ALTER TABLE automation_market_tags ENABLE ROW LEVEL SECURITY;
ALTER TABLE automation_market_tags FORCE ROW LEVEL SECURITY;
CREATE POLICY automation_market_tags_tenant ON automation_market_tags
  USING (tenant_id = current_setting('app.tenant_id', true)
    OR EXISTS (SELECT 1 FROM automation_market_templates l WHERE l.slug = automation_market_tags.slug
      AND l.visibility = 'public' AND l.review_state = 'approved'
      AND l.publish_state = 'published' AND l.approval_ref IS NOT NULL))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));

ALTER TABLE automation_market_permissions ENABLE ROW LEVEL SECURITY;
ALTER TABLE automation_market_permissions FORCE ROW LEVEL SECURITY;
CREATE POLICY automation_market_permissions_tenant ON automation_market_permissions
  USING (tenant_id = current_setting('app.tenant_id', true)
    OR EXISTS (SELECT 1 FROM automation_market_templates l WHERE l.slug = automation_market_permissions.slug
      AND l.visibility = 'public' AND l.review_state = 'approved'
      AND l.publish_state = 'published' AND l.approval_ref IS NOT NULL))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));

ALTER TABLE automation_market_history ENABLE ROW LEVEL SECURITY;
ALTER TABLE automation_market_history FORCE ROW LEVEL SECURITY;
CREATE POLICY automation_market_history_tenant ON automation_market_history
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
ALTER TABLE automation_market_installs ENABLE ROW LEVEL SECURITY;
ALTER TABLE automation_market_installs FORCE ROW LEVEL SECURITY;
CREATE POLICY automation_market_installs_tenant ON automation_market_installs
  USING (tenant_id = current_setting('app.tenant_id', true)
      OR installer_tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (installer_tenant_id = current_setting('app.tenant_id', true));
ALTER TABLE automation_market_runs ENABLE ROW LEVEL SECURITY;
ALTER TABLE automation_market_runs FORCE ROW LEVEL SECURITY;
CREATE POLICY automation_market_runs_tenant ON automation_market_runs
  USING (tenant_id = current_setting('app.tenant_id', true)
      OR runner_tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (runner_tenant_id = current_setting('app.tenant_id', true));
ALTER TABLE automation_market_reviews ENABLE ROW LEVEL SECURITY;
ALTER TABLE automation_market_reviews FORCE ROW LEVEL SECURITY;
CREATE POLICY automation_market_reviews_tenant ON automation_market_reviews
  USING (tenant_id = current_setting('app.tenant_id', true)
      OR reviewer_tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (reviewer_tenant_id = current_setting('app.tenant_id', true));
ALTER TABLE automation_market_reports ENABLE ROW LEVEL SECURITY;
ALTER TABLE automation_market_reports FORCE ROW LEVEL SECURITY;
CREATE POLICY automation_market_reports_tenant ON automation_market_reports
  USING (tenant_id = current_setting('app.tenant_id', true)
      OR reporter_tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (reporter_tenant_id = current_setting('app.tenant_id', true)
      OR tenant_id = current_setting('app.tenant_id', true));
ALTER TABLE automation_market_audit ENABLE ROW LEVEL SECURITY;
ALTER TABLE automation_market_audit FORCE ROW LEVEL SECURITY;
CREATE POLICY automation_market_audit_tenant ON automation_market_audit
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
