-- Steps 961-965 SaaS product page. Prefixed names avoid collisions
-- with other modules (chunk names saas_product_pages,
-- saas_plans_display, saas_faqs, saas_page_revisions map onto
-- these). One software service presented honestly: sourced feature
-- and FAQ claims, pricing plans that only reference billing, terms,
-- additional fees and the cancellation path in both languages, and
-- a change history. There is no social-proof, price-cut or
-- credential column anywhere. A plan row carries a
-- price label only when billing verified it (price_status verified
-- with a billing reference); pending/mismatch rows carry no label,
-- so an invented or stale price cannot rest in the table. A
-- published version requires the publish port's reference and a
-- reviewer different from the author; publish_pending carries none.
-- No calendar/clock column anywhere. NOT applied to any live
-- database by this change.
CREATE TABLE platform_saas_product_pages (
  tenant_id text NOT NULL,
  slug text NOT NULL CHECK (slug ~ '^[a-z][a-z0-9-]{2,63}$'),
  status text NOT NULL DEFAULT 'draft'
    CHECK (status IN ('draft','publish_pending','published',
                      'withdrawn')),
  review_status text NOT NULL DEFAULT 'none'
    CHECK (review_status IN ('none','in_review','changes_requested')),
  product_name text NOT NULL,
  headline_bn text NOT NULL, headline_en text NOT NULL,
  summary_bn text NOT NULL, summary_en text NOT NULL,
  features jsonb NOT NULL DEFAULT '[]'::jsonb
    CHECK (jsonb_typeof(features) = 'array'),
  getting_started_bn text NOT NULL, getting_started_en text NOT NULL,
  terms_bn text NOT NULL, terms_en text NOT NULL,
  additional_fees_bn text NOT NULL, additional_fees_en text NOT NULL,
  cancellation_bn text NOT NULL, cancellation_en text NOT NULL,
  author_id text NOT NULL,
  last_edited_by text NOT NULL,
  reviewed_by text,
  current_version integer NOT NULL DEFAULT 1
    CHECK (current_version >= 1),
  published_version integer CHECK (published_version >= 1),
  pending_version integer CHECK (pending_version >= 1),
  publication_status text NOT NULL DEFAULT 'not_published',
  publication_ref text,
  revision integer NOT NULL DEFAULT 1 CHECK (revision >= 1),
  PRIMARY KEY (tenant_id, slug),
  -- A published version must carry the publish port's reference and
  -- a reviewer different from the author; pending never does.
  CHECK (published_version IS NULL
         OR (publication_ref IS NOT NULL
             AND reviewed_by IS NOT NULL
             AND reviewed_by <> author_id)),
  CHECK (status <> 'publish_pending'
         OR (published_version IS NULL AND publication_ref IS NULL)),
  CHECK (status <> 'published' OR published_version IS NOT NULL)
);
CREATE TABLE platform_saas_plans_display (
  tenant_id text NOT NULL,
  slug text NOT NULL,
  version integer NOT NULL CHECK (version >= 1),
  plan_id text NOT NULL
    CHECK (plan_id ~ '^[a-z][a-z0-9_-]{1,63}$'),
  billing_plan_ref text NOT NULL,
  name_bn text NOT NULL, name_en text NOT NULL,
  limits_bn text NOT NULL, limits_en text NOT NULL,
  sort_order integer NOT NULL DEFAULT 0
    CHECK (sort_order >= 0 AND sort_order <= 999),
  price_status text NOT NULL DEFAULT 'pending'
    CHECK (price_status IN ('pending','verified','mismatch')),
  price_label_bn text, price_label_en text,
  billing_ref text,
  PRIMARY KEY (tenant_id, slug, version, plan_id),
  UNIQUE (tenant_id, slug, version, billing_plan_ref),
  FOREIGN KEY (tenant_id, slug)
    REFERENCES platform_saas_product_pages (tenant_id, slug),
  -- A price label exists only with billing verification behind it.
  CHECK (price_status <> 'verified'
         OR (price_label_bn IS NOT NULL
             AND price_label_en IS NOT NULL
             AND billing_ref IS NOT NULL)),
  CHECK (price_status = 'verified'
         OR (price_label_bn IS NULL AND price_label_en IS NULL
             AND billing_ref IS NULL))
);
CREATE TABLE platform_saas_faqs (
  tenant_id text NOT NULL,
  slug text NOT NULL,
  version integer NOT NULL CHECK (version >= 1),
  faq_id text NOT NULL
    CHECK (faq_id ~ '^[a-z][a-z0-9_-]{1,63}$'),
  question_bn text NOT NULL, question_en text NOT NULL,
  answer_bn text NOT NULL, answer_en text NOT NULL,
  source_kind text NOT NULL
    CHECK (source_kind IN ('own_record','public_document',
                           'measurement')),
  source_ref text NOT NULL,
  sort_order integer NOT NULL DEFAULT 0
    CHECK (sort_order >= 0 AND sort_order <= 999),
  PRIMARY KEY (tenant_id, slug, version, faq_id),
  FOREIGN KEY (tenant_id, slug)
    REFERENCES platform_saas_product_pages (tenant_id, slug)
);
CREATE TABLE platform_saas_page_revisions (
  tenant_id text NOT NULL,
  slug text NOT NULL,
  seq integer NOT NULL CHECK (seq >= 1),
  revision_no integer NOT NULL CHECK (revision_no >= 1),
  change_kind text NOT NULL,
  author_id text NOT NULL,
  change_note_bn text NOT NULL, change_note_en text NOT NULL,
  snapshot_json jsonb NOT NULL DEFAULT '{}'::jsonb
    CHECK (jsonb_typeof(snapshot_json) = 'object'),
  PRIMARY KEY (tenant_id, slug, seq),
  FOREIGN KEY (tenant_id, slug)
    REFERENCES platform_saas_product_pages (tenant_id, slug)
);
CREATE TABLE platform_saas_product_audit (
  tenant_id text NOT NULL,
  seq integer NOT NULL CHECK (seq >= 1),
  actor_id text NOT NULL, role text NOT NULL,
  action text NOT NULL, target_id text NOT NULL,
  outcome text NOT NULL DEFAULT 'ok',
  PRIMARY KEY (tenant_id, seq)
);
-- Row-level security is the production boundary: rows are visible
-- only inside their own tenant (another tenant's page, plans, FAQs
-- or revisions do not exist). Staff roles have no policy path into
-- tenant rows; membership role checks stay in the service. With no
-- tenant setting present, no row matches.
ALTER TABLE platform_saas_product_pages ENABLE ROW LEVEL SECURITY;
ALTER TABLE platform_saas_product_pages FORCE ROW LEVEL SECURITY;
ALTER TABLE platform_saas_plans_display ENABLE ROW LEVEL SECURITY;
ALTER TABLE platform_saas_plans_display FORCE ROW LEVEL SECURITY;
ALTER TABLE platform_saas_faqs ENABLE ROW LEVEL SECURITY;
ALTER TABLE platform_saas_faqs FORCE ROW LEVEL SECURITY;
ALTER TABLE platform_saas_page_revisions ENABLE ROW LEVEL SECURITY;
ALTER TABLE platform_saas_page_revisions FORCE ROW LEVEL SECURITY;
ALTER TABLE platform_saas_product_audit ENABLE ROW LEVEL SECURITY;
ALTER TABLE platform_saas_product_audit FORCE ROW LEVEL SECURITY;
CREATE POLICY platform_saas_product_pages_tenant
  ON platform_saas_product_pages
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
CREATE POLICY platform_saas_plans_display_tenant
  ON platform_saas_plans_display
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
CREATE POLICY platform_saas_faqs_tenant
  ON platform_saas_faqs
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
CREATE POLICY platform_saas_page_revisions_tenant
  ON platform_saas_page_revisions
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
CREATE POLICY platform_saas_product_audit_tenant
  ON platform_saas_product_audit
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
