-- Ads structure (steps 516-520). Table names carry the
-- ad_structure_ prefix so they cannot collide with the existing ads
-- module's ads_* tables; the Coordinator maps these onto the spec
-- names (ad_campaigns, ad_creatives, ad_placements, ad_impressions,
-- ad_clicks, ad_budgets) at wiring time. NOT run against a live
-- PostgreSQL here.
-- Invariants mirrored from service.js: adult-only age bands (no
-- child targeting representable), ad-free placements not assignable,
-- integer-minor money, spend never above funded/budget, impression
-- and click tokens stored hashed and single-use, viewer identity
-- hash-only, no personal-data columns for advertisers to read.

CREATE TABLE ad_structure_campaigns (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  advertiser_id TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN
    ('draft','pending_review','approved','rejected','active',
     'paused','ended','suspended')),
  category TEXT NOT NULL CHECK (category IN
    ('education','online_course','ebook','software','saas','app',
     'game','digital_service','physical_goods','local_service',
     'event','job_training')),
  pricing TEXT NOT NULL CHECK (pricing IN ('cpc','cpi')),
  currency TEXT NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
  creative_version INTEGER NOT NULL DEFAULT 1 CHECK (creative_version >= 1),
  reject_reason TEXT CHECK (reject_reason IN
    ('misleading_claim','prohibited_content','broken_destination',
     'label_or_identity_unclear','other_policy')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE ad_structure_creatives (
  campaign_id TEXT NOT NULL REFERENCES ad_structure_campaigns(id),
  version INTEGER NOT NULL CHECK (version >= 1),
  headline TEXT NOT NULL CHECK (char_length(headline) <= 90),
  body TEXT CHECK (char_length(body) <= 180),
  destination_url TEXT NOT NULL CHECK (destination_url LIKE 'https://%'),
  advertiser_name TEXT NOT NULL,
  image_url TEXT CHECK (image_url LIKE 'https://%'),
  image_alt TEXT,
  CHECK (image_url IS NULL OR image_alt IS NOT NULL),
  PRIMARY KEY (campaign_id, version)
);

CREATE TABLE ad_structure_placements (
  campaign_id TEXT NOT NULL REFERENCES ad_structure_campaigns(id),
  placement TEXT NOT NULL CHECK (placement IN
    ('home_feed','course_catalogue','search_results',
     'community_sidebar')),
  PRIMARY KEY (campaign_id, placement)
);

CREATE TABLE ad_structure_targeting (
  campaign_id TEXT PRIMARY KEY REFERENCES ad_structure_campaigns(id),
  categories TEXT[] NOT NULL DEFAULT '{}',
  languages TEXT[] NOT NULL DEFAULT '{}',
  age_bands TEXT[] NOT NULL DEFAULT '{}'
    CHECK (age_bands <@ ARRAY['18-24','25-34','35-44','45-54','55-60'])
);

CREATE TABLE ad_structure_budgets (
  campaign_id TEXT PRIMARY KEY REFERENCES ad_structure_campaigns(id),
  total_minor BIGINT NOT NULL CHECK (total_minor > 0),
  daily_minor BIGINT CHECK (daily_minor > 0 AND daily_minor <= total_minor),
  bid_minor BIGINT NOT NULL CHECK (bid_minor > 0 AND bid_minor <= total_minor),
  funded_minor BIGINT NOT NULL DEFAULT 0 CHECK (funded_minor >= 0),
  spent_minor BIGINT NOT NULL DEFAULT 0 CHECK (spent_minor >= 0),
  CHECK (funded_minor <= total_minor),
  CHECK (spent_minor <= funded_minor AND spent_minor <= total_minor)
);

CREATE TABLE ad_structure_impressions (
  id BIGSERIAL PRIMARY KEY,
  campaign_id TEXT NOT NULL REFERENCES ad_structure_campaigns(id),
  tenant_id TEXT NOT NULL,
  token_hash TEXT NOT NULL UNIQUE,
  viewer_hash TEXT NOT NULL,
  placement TEXT NOT NULL,
  outcome TEXT NOT NULL CHECK (outcome IN ('valid','invalid','duplicate')),
  reason TEXT,
  billable BOOLEAN NOT NULL DEFAULT FALSE,
  amount_minor BIGINT NOT NULL DEFAULT 0 CHECK (amount_minor >= 0),
  CHECK (billable = FALSE OR outcome = 'valid'),
  recorded_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE ad_structure_clicks (
  id BIGSERIAL PRIMARY KEY,
  campaign_id TEXT NOT NULL REFERENCES ad_structure_campaigns(id),
  tenant_id TEXT NOT NULL,
  token_hash TEXT NOT NULL UNIQUE,
  viewer_hash TEXT NOT NULL,
  outcome TEXT NOT NULL CHECK (outcome IN ('valid','invalid','duplicate')),
  reason TEXT,
  billable BOOLEAN NOT NULL DEFAULT FALSE,
  amount_minor BIGINT NOT NULL DEFAULT 0 CHECK (amount_minor >= 0),
  CHECK (billable = FALSE OR outcome = 'valid'),
  recorded_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE ad_structure_audit (
  id BIGSERIAL PRIMARY KEY,
  tenant_id TEXT,
  actor_id TEXT NOT NULL,
  action TEXT NOT NULL,
  campaign_id TEXT,
  detail JSONB NOT NULL DEFAULT '{}',
  recorded_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

ALTER TABLE ad_structure_campaigns ENABLE ROW LEVEL SECURITY;
ALTER TABLE ad_structure_campaigns FORCE ROW LEVEL SECURITY;
CREATE POLICY ad_structure_campaigns_tenant ON ad_structure_campaigns
  USING (tenant_id = current_setting('app.tenant_id', true));
ALTER TABLE ad_structure_impressions ENABLE ROW LEVEL SECURITY;
ALTER TABLE ad_structure_impressions FORCE ROW LEVEL SECURITY;
CREATE POLICY ad_structure_impressions_tenant ON ad_structure_impressions
  USING (tenant_id = current_setting('app.tenant_id', true));
ALTER TABLE ad_structure_clicks ENABLE ROW LEVEL SECURITY;
ALTER TABLE ad_structure_clicks FORCE ROW LEVEL SECURITY;
CREATE POLICY ad_structure_clicks_tenant ON ad_structure_clicks
  USING (tenant_id = current_setting('app.tenant_id', true));
