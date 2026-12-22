-- Steps 931-935 review comparison. Prefixed names avoid collisions
-- with other modules (chunk names review_items/reviews/review_votes/
-- comparison_sets/review_reports map onto these). Digital products
-- and services only. No fake rating anywhere: the average is
-- derived from published reviews at read time and is null when
-- there are none; there is no rating-count or vote-count column a
-- client could set. A verified proof badge requires a verification
-- reference from the bound purchase-verification port; unverified
-- carries none, so an unconnected port can never look verified at
-- rest. An incentivized review must carry its public disclosure.
-- Published requires a moderation reference and a moderator
-- different from the author. One active review per author per
-- item; identical review text cannot be planted twice. Listing
-- order is the seq column (chronological), never votes; no clock
-- column anywhere. NOT applied to any live database by this change.
CREATE TABLE platform_review_items (
  tenant_id text NOT NULL,
  item_id text NOT NULL CHECK (item_id ~ '^[a-z][a-z0-9-]{2,127}$'),
  seq bigint NOT NULL CHECK (seq >= 1),
  status text NOT NULL DEFAULT 'active'
    CHECK (status IN ('active','withdrawn')),
  seller_id text NOT NULL,
  category text NOT NULL CHECK (category ~ '^[a-z][a-z0-9-]{2,63}$'),
  title_bn text NOT NULL, title_en text NOT NULL,
  summary_bn text NOT NULL, summary_en text NOT NULL,
  features jsonb NOT NULL DEFAULT '[]'::jsonb
    CHECK (jsonb_typeof(features) = 'array'),
  audience_class text NOT NULL DEFAULT 'general'
    CHECK (audience_class IN ('general','teen','child_directed',
                              'adult_only')),
  safeguarding_note_bn text, safeguarding_note_en text,
  content_hash text NOT NULL,
  revision integer NOT NULL DEFAULT 1 CHECK (revision >= 1),
  PRIMARY KEY (tenant_id, item_id),
  CHECK (audience_class NOT IN ('child_directed','teen')
         OR (safeguarding_note_bn IS NOT NULL
             AND safeguarding_note_en IS NOT NULL))
);
CREATE INDEX platform_review_items_order
  ON platform_review_items (tenant_id, category, seq);
CREATE TABLE platform_reviews (
  tenant_id text NOT NULL,
  review_id text NOT NULL,
  item_id text NOT NULL,
  seq bigint NOT NULL CHECK (seq >= 1),
  status text NOT NULL DEFAULT 'pending_moderation'
    CHECK (status IN ('pending_moderation','moderation_pending',
                      'published','under_review','rejected',
                      'removed','withdrawn')),
  author_id text NOT NULL,
  rating integer NOT NULL CHECK (rating BETWEEN 1 AND 5),
  body text NOT NULL,
  body_hash text NOT NULL,
  incentivized boolean NOT NULL,
  disclosure_bn text, disclosure_en text,
  proof_kind text NOT NULL DEFAULT 'none'
    CHECK (proof_kind IN ('none','purchase','usage')),
  proof_ref text,
  proof_status text NOT NULL DEFAULT 'not_claimed'
    CHECK (proof_status IN ('not_claimed','unverified','verified')),
  verification_ref text,
  moderated_by text,
  moderation_ref text,
  reply_seller_id text, reply_body text,
  reply_status text
    CHECK (reply_status IS NULL OR reply_status IN
      ('pending_moderation','moderation_pending','published',
       'rejected','withdrawn')),
  reply_moderated_by text, reply_moderation_ref text,
  revision integer NOT NULL DEFAULT 1 CHECK (revision >= 1),
  PRIMARY KEY (tenant_id, review_id),
  FOREIGN KEY (tenant_id, item_id)
    REFERENCES platform_review_items (tenant_id, item_id),
  -- Undisclosed incentivized reviews cannot exist at rest.
  CHECK (incentivized = false
         OR (disclosure_bn IS NOT NULL
             AND disclosure_en IS NOT NULL)),
  CHECK (incentivized = true
         OR (disclosure_bn IS NULL AND disclosure_en IS NULL)),
  -- Proof claim needs a reference; no claim, no reference.
  CHECK ((proof_kind = 'none') = (proof_ref IS NULL)),
  CHECK ((proof_kind = 'none') = (proof_status = 'not_claimed')),
  -- Verified requires the purchase port's reference; unverified
  -- carries none, so an unbound port never looks verified.
  CHECK ((proof_status = 'verified')
         = (verification_ref IS NOT NULL)),
  -- Publishing permission is separate from authorship, and a
  -- published review must carry the moderation port's reference.
  CHECK (status <> 'published'
         OR (moderation_ref IS NOT NULL
             AND moderated_by IS NOT NULL
             AND moderated_by <> author_id)),
  CHECK (status <> 'moderation_pending' OR moderation_ref IS NULL),
  CHECK (reply_status <> 'published'
         OR (reply_moderation_ref IS NOT NULL
             AND reply_moderated_by IS NOT NULL
             AND reply_moderated_by <> reply_seller_id
             AND reply_moderated_by <> author_id))
);
-- One active review per author per item; identical text cannot be
-- planted by another author or on another item.
CREATE UNIQUE INDEX platform_reviews_one_active
  ON platform_reviews (tenant_id, item_id, author_id)
  WHERE status IN ('pending_moderation','moderation_pending',
                   'published','under_review');
CREATE UNIQUE INDEX platform_reviews_body_hash
  ON platform_reviews (tenant_id, body_hash)
  WHERE status IN ('pending_moderation','moderation_pending',
                   'published','under_review');
CREATE INDEX platform_reviews_item_order
  ON platform_reviews (tenant_id, item_id, status, seq);
CREATE TABLE platform_review_votes (
  tenant_id text NOT NULL,
  review_id text NOT NULL,
  voter_id text NOT NULL,
  is_helpful boolean NOT NULL,
  PRIMARY KEY (tenant_id, review_id, voter_id),
  FOREIGN KEY (tenant_id, review_id)
    REFERENCES platform_reviews (tenant_id, review_id)
);
CREATE TABLE platform_comparison_sets (
  tenant_id text NOT NULL,
  comparison_id text NOT NULL,
  owner_id text NOT NULL,
  seq bigint NOT NULL CHECK (seq >= 1),
  status text NOT NULL DEFAULT 'active'
    CHECK (status IN ('active','withdrawn')),
  title_bn text NOT NULL, title_en text NOT NULL,
  category text NOT NULL,
  item_ids_json jsonb NOT NULL
    CHECK (jsonb_typeof(item_ids_json) = 'array'
           AND jsonb_array_length(item_ids_json) BETWEEN 2 AND 4),
  revision integer NOT NULL DEFAULT 1 CHECK (revision >= 1),
  PRIMARY KEY (tenant_id, comparison_id)
);
CREATE TABLE platform_review_reports (
  tenant_id text NOT NULL,
  report_id text NOT NULL,
  review_id text NOT NULL,
  seq bigint NOT NULL CHECK (seq >= 1),
  reporter_id text NOT NULL,
  reason text NOT NULL
    CHECK (reason IN ('fake_review','undisclosed_incentive',
                      'personal_info','abuse','child_safety',
                      'other')),
  details text,
  review_status text NOT NULL DEFAULT 'open'
    CHECK (review_status IN ('open','dismissed','actioned')),
  PRIMARY KEY (tenant_id, report_id),
  FOREIGN KEY (tenant_id, review_id)
    REFERENCES platform_reviews (tenant_id, review_id)
);
CREATE UNIQUE INDEX platform_review_reports_one_open
  ON platform_review_reports (tenant_id, review_id, reporter_id)
  WHERE review_status = 'open';
CREATE TABLE platform_review_compare_audit (
  seq bigint PRIMARY KEY,
  tenant_id text NOT NULL, actor_id text NOT NULL, role text NOT NULL,
  action text NOT NULL, target_id text NOT NULL,
  outcome text NOT NULL DEFAULT 'ok'
);
-- Row-level security is the production boundary: rows are visible
-- only inside their own tenant (another tenant's review or
-- comparison does not exist). Staff roles have no policy path into
-- tenant rows; membership role checks stay in the service. With no
-- tenant setting present, no row matches.
ALTER TABLE platform_review_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE platform_review_items FORCE ROW LEVEL SECURITY;
ALTER TABLE platform_reviews ENABLE ROW LEVEL SECURITY;
ALTER TABLE platform_reviews FORCE ROW LEVEL SECURITY;
ALTER TABLE platform_review_votes ENABLE ROW LEVEL SECURITY;
ALTER TABLE platform_review_votes FORCE ROW LEVEL SECURITY;
ALTER TABLE platform_comparison_sets ENABLE ROW LEVEL SECURITY;
ALTER TABLE platform_comparison_sets FORCE ROW LEVEL SECURITY;
ALTER TABLE platform_review_reports ENABLE ROW LEVEL SECURITY;
ALTER TABLE platform_review_reports FORCE ROW LEVEL SECURITY;
ALTER TABLE platform_review_compare_audit ENABLE ROW LEVEL SECURITY;
ALTER TABLE platform_review_compare_audit FORCE ROW LEVEL SECURITY;
CREATE POLICY platform_review_items_tenant ON platform_review_items
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
CREATE POLICY platform_reviews_tenant ON platform_reviews
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
CREATE POLICY platform_review_votes_tenant ON platform_review_votes
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
CREATE POLICY platform_comparison_sets_tenant
  ON platform_comparison_sets
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
CREATE POLICY platform_review_reports_tenant
  ON platform_review_reports
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
CREATE POLICY platform_review_compare_audit_tenant
  ON platform_review_compare_audit
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
