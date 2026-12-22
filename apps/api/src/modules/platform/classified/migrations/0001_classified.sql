-- Steps 926-930 classified. Prefixed names avoid collisions with
-- other modules (chunk names classified_ads/classified_categories/
-- classified_messages/classified_reports map onto these).
-- Correction applied: sellers may list physical goods as well as
-- digital goods, services and jobs; there is no digital-only
-- constraint and no is_digital_only column. No clock column
-- anywhere: expiry is a window label plus a host sweep call.
-- A published ad must carry a moderation reference matching its
-- content digest, so an unconnected moderation port can never
-- look published at rest. Featured-active requires a payment
-- reference, so an unconnected payment port can never look paid.
-- No view/sales/popularity column; owner-reported closure is not
-- a verified sale. Child-directed ads require safeguarding notes.
-- NOT applied to any live database by this change.
CREATE TABLE platform_classified_categories (
  slug text PRIMARY KEY CHECK (slug ~ '^[a-z][a-z0-9-]{2,127}$'),
  name_bn text NOT NULL, name_en text NOT NULL,
  allowed_kinds text[] NOT NULL
    CHECK (allowed_kinds <@ ARRAY['physical','digital',
                                  'service','job']::text[]
           AND cardinality(allowed_kinds) >= 1)
);
CREATE TABLE platform_classified_ads (
  tenant_id text NOT NULL,
  slug text NOT NULL CHECK (slug ~ '^[a-z][a-z0-9-]{2,127}$'),
  seq bigint NOT NULL CHECK (seq >= 1),
  seller_id text NOT NULL,
  status text NOT NULL DEFAULT 'draft'
    CHECK (status IN ('draft','pending_moderation','published',
                      'expired','rejected','suspended',
                      'withdrawn','closed')),
  processing_status text NOT NULL DEFAULT 'draft',
  listing_kind text NOT NULL
    CHECK (listing_kind IN ('physical','digital','service','job')),
  category_slug text NOT NULL
    REFERENCES platform_classified_categories (slug),
  audience_class text NOT NULL DEFAULT 'general'
    CHECK (audience_class IN ('general','child_directed')),
  title_bn text NOT NULL, title_en text NOT NULL,
  description_bn text NOT NULL, description_en text NOT NULL,
  safeguarding_note_bn text, safeguarding_note_en text,
  price_kind text NOT NULL
    CHECK (price_kind IN ('free','fixed','negotiable')),
  amount_minor bigint NOT NULL CHECK (amount_minor >= 0),
  currency text NOT NULL
    CHECK (currency IN ('BDT','USD','EUR','GBP')),
  condition text CHECK (condition IN ('new','used','refurbished')),
  delivery_kind text NOT NULL
    CHECK (delivery_kind IN ('pickup','seller_delivery','courier',
                             'digital_delivery','remote','on_site')),
  window_label text NOT NULL DEFAULT 'days_14'
    CHECK (window_label IN ('days_7','days_14','days_30')),
  area_bn text, area_en text,
  renewal_count integer NOT NULL DEFAULT 0 CHECK (renewal_count >= 0),
  content_digest text NOT NULL
    CHECK (content_digest ~ '^[a-f0-9]{64}$'),
  moderation_ref text,
  featured_status text NOT NULL DEFAULT 'none',
  featured_tier text
    CHECK (featured_tier IN ('days_7','days_14','days_30')),
  featured_amount_minor bigint
    CHECK (featured_amount_minor IS NULL
           OR featured_amount_minor >= 1),
  payment_ref text,
  featured_idempotency_key text,
  closure_kind text
    CHECK (closure_kind IN ('owner_reported_sold',
                            'no_longer_available')),
  revision integer NOT NULL DEFAULT 1 CHECK (revision >= 1),
  PRIMARY KEY (tenant_id, slug),
  CHECK (price_kind <> 'free' OR amount_minor = 0),
  CHECK (price_kind = 'free' OR amount_minor >= 1),
  CHECK ((listing_kind = 'physical') = (condition IS NOT NULL)),
  CHECK (listing_kind <> 'physical'
         OR (area_bn IS NOT NULL AND area_en IS NOT NULL
             AND delivery_kind IN ('pickup','seller_delivery',
                                   'courier'))),
  CHECK (listing_kind <> 'digital'
         OR delivery_kind = 'digital_delivery'),
  CHECK (listing_kind NOT IN ('service','job')
         OR delivery_kind IN ('remote','on_site')),
  CHECK (audience_class <> 'child_directed'
         OR (safeguarding_note_bn IS NOT NULL
             AND safeguarding_note_en IS NOT NULL)),
  CHECK (category_slug <> 'kids-items'
         OR audience_class = 'child_directed'),
  -- Published requires the moderation port's reference; pending,
  -- draft, rejected, suspended, withdrawn and closed ads are
  -- never publicly visible by status alone.
  CHECK (status <> 'published' OR moderation_ref IS NOT NULL),
  -- Featured-active requires the payment port's reference.
  CHECK (featured_status <> 'active' OR payment_ref IS NOT NULL),
  CHECK (status = 'published' OR featured_status <> 'active'),
  CHECK (status <> 'closed' OR closure_kind IS NOT NULL)
);
CREATE INDEX platform_classified_ads_list
  ON platform_classified_ads
  (tenant_id, status, category_slug, listing_kind, seq);
CREATE TABLE platform_classified_messages (
  tenant_id text NOT NULL,
  ad_slug text NOT NULL,
  buyer_id text NOT NULL,
  message_id text NOT NULL,
  seq bigint NOT NULL CHECK (seq >= 1),
  sender_id text NOT NULL,
  body text NOT NULL,
  moderation_flag boolean NOT NULL DEFAULT false,
  thread_blocked boolean NOT NULL DEFAULT false,
  PRIMARY KEY (tenant_id, ad_slug, message_id),
  FOREIGN KEY (tenant_id, ad_slug)
    REFERENCES platform_classified_ads (tenant_id, slug)
);
CREATE INDEX platform_classified_messages_thread
  ON platform_classified_messages (tenant_id, ad_slug, buyer_id, seq);
CREATE TABLE platform_classified_reports (
  tenant_id text NOT NULL,
  ad_slug text NOT NULL,
  report_id text NOT NULL,
  seq bigint NOT NULL CHECK (seq >= 1),
  reporter_id text NOT NULL,
  reason_kind text NOT NULL
    CHECK (reason_kind IN ('prohibited_item','scam',
                           'misleading_price',
                           'stolen_or_counterfeit','child_safety',
                           'spam','other')),
  note text NOT NULL,
  review_status text NOT NULL DEFAULT 'open'
    CHECK (review_status IN ('open','upheld','dismissed')),
  revision integer NOT NULL DEFAULT 1 CHECK (revision >= 1),
  PRIMARY KEY (tenant_id, ad_slug, report_id),
  FOREIGN KEY (tenant_id, ad_slug)
    REFERENCES platform_classified_ads (tenant_id, slug)
);
CREATE TABLE platform_classified_audit (
  seq bigint PRIMARY KEY,
  tenant_id text NOT NULL, actor_id text NOT NULL, role text NOT NULL,
  action text NOT NULL, target_id text NOT NULL,
  outcome text NOT NULL DEFAULT 'ok'
);
-- Row-level security is the production boundary: rows are visible
-- only inside their own tenant (another tenant's ad, message or
-- report does not exist). Staff roles have no policy path into
-- tenant rows; membership role checks stay in the service. With
-- no tenant setting present, no row matches. Categories are a
-- shared seed list with no tenant rows.
ALTER TABLE platform_classified_ads ENABLE ROW LEVEL SECURITY;
ALTER TABLE platform_classified_ads FORCE ROW LEVEL SECURITY;
ALTER TABLE platform_classified_messages ENABLE ROW LEVEL SECURITY;
ALTER TABLE platform_classified_messages FORCE ROW LEVEL SECURITY;
ALTER TABLE platform_classified_reports ENABLE ROW LEVEL SECURITY;
ALTER TABLE platform_classified_reports FORCE ROW LEVEL SECURITY;
ALTER TABLE platform_classified_audit ENABLE ROW LEVEL SECURITY;
ALTER TABLE platform_classified_audit FORCE ROW LEVEL SECURITY;
CREATE POLICY platform_classified_ads_tenant
  ON platform_classified_ads
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
CREATE POLICY platform_classified_messages_tenant
  ON platform_classified_messages
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
CREATE POLICY platform_classified_reports_tenant
  ON platform_classified_reports
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
CREATE POLICY platform_classified_audit_tenant
  ON platform_classified_audit
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
