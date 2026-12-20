-- Ads (digital-only ad campaigns). PostgreSQL.
-- Mirrors service.js: same statuses, integer-minor budgets, narrow targeting
-- (category/language/age-band only) as CHECK constraints. Money is integer
-- minor units; no float columns anywhere. Events are append-only recorded
-- facts; reporting counts these rows and nothing else.
BEGIN;

CREATE TABLE ads_advertisers (
  id TEXT PRIMARY KEY,
  owner_id TEXT NOT NULL,
  name TEXT NOT NULL CHECK (char_length(name) BETWEEN 2 AND 100),
  contact_email TEXT,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','suspended')),
  suspended_reason TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX ads_advertisers_owner_idx ON ads_advertisers (owner_id);

CREATE TABLE ads_campaigns (
  id TEXT PRIMARY KEY,
  advertiser_id TEXT NOT NULL REFERENCES ads_advertisers(id) ON DELETE RESTRICT,
  name TEXT NOT NULL CHECK (char_length(name) BETWEEN 2 AND 120),
  pricing_model TEXT NOT NULL CHECK (pricing_model IN ('cpc','cpi')),
  bid_minor BIGINT NOT NULL CHECK (bid_minor >= 1),
  currency TEXT NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
  total_budget_minor BIGINT NOT NULL CHECK (total_budget_minor >= 1),
  daily_budget_minor BIGINT CHECK (daily_budget_minor >= 1),
  starts_at TIMESTAMPTZ,
  ends_at TIMESTAMPTZ,
  -- Targeting may contain ONLY categories/languages/ageBands. Any other key
  -- (gender, religion, health, precise location, ...) fails this check.
  targeting JSONB NOT NULL DEFAULT '{"categories":[],"languages":[],"ageBands":[]}'::jsonb
    CHECK (targeting - 'categories' - 'languages' - 'ageBands' = '{}'::jsonb)
    CHECK (jsonb_typeof(targeting->'categories') = 'array'
       AND jsonb_typeof(targeting->'languages') = 'array'
       AND jsonb_typeof(targeting->'ageBands') = 'array')
    -- Age bands are the fixed 18-60 set; no under-18 or exact-age targeting.
    CHECK (targeting->'ageBands' <@ '["18-24","25-34","35-44","45-54","55-60"]'::jsonb),
  frequency_cap_per_day INT CHECK (frequency_cap_per_day BETWEEN 1 AND 1000),
  status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN (
    'draft','pending_review','approved','rejected','active','paused',
    'suspended','completed','archived')),
  submitted_at TIMESTAMPTZ,
  reviewed_by TEXT,
  reviewed_at TIMESTAMPTZ,
  review_reason TEXT,
  suspended_from TEXT,
  completed_reason TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK (daily_budget_minor IS NULL OR daily_budget_minor <= total_budget_minor),
  CHECK (bid_minor <= total_budget_minor),
  CHECK (starts_at IS NULL OR ends_at IS NULL OR starts_at < ends_at)
);
CREATE INDEX ads_campaigns_advertiser_idx ON ads_campaigns (advertiser_id, status);
CREATE INDEX ads_campaigns_review_idx ON ads_campaigns (submitted_at) WHERE status = 'pending_review';

CREATE TABLE ads_ads (
  id TEXT PRIMARY KEY,
  campaign_id TEXT NOT NULL REFERENCES ads_campaigns(id) ON DELETE RESTRICT,
  advertiser_id TEXT NOT NULL REFERENCES ads_advertisers(id) ON DELETE RESTRICT,
  headline TEXT NOT NULL CHECK (char_length(headline) BETWEEN 2 AND 90),
  body TEXT CHECK (char_length(body) <= 280),
  destination_url TEXT NOT NULL CHECK (destination_url LIKE 'https://%'),
  status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN (
    'draft','pending_review','approved','rejected','paused','suspended','archived')),
  submitted_at TIMESTAMPTZ,
  reviewed_by TEXT,
  reviewed_at TIMESTAMPTZ,
  review_reason TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX ads_ads_campaign_idx ON ads_ads (campaign_id, status);
CREATE INDEX ads_ads_review_idx ON ads_ads (submitted_at) WHERE status = 'pending_review';

-- Append-only recorded events. viewer/ip are SHA-256 hashes, never raw ids.
-- client_event_id is the idempotency key; fingerprint detects payload reuse.
CREATE TABLE ads_events (
  id TEXT PRIMARY KEY,
  client_event_id TEXT NOT NULL UNIQUE,
  fingerprint TEXT NOT NULL,
  type TEXT NOT NULL CHECK (type IN ('impression','click')),
  ad_id TEXT NOT NULL REFERENCES ads_ads(id) ON DELETE RESTRICT,
  campaign_id TEXT NOT NULL REFERENCES ads_campaigns(id) ON DELETE RESTRICT,
  advertiser_id TEXT NOT NULL REFERENCES ads_advertisers(id) ON DELETE RESTRICT,
  status TEXT NOT NULL CHECK (status IN ('valid','invalid','duplicate')),
  invalid_reason TEXT CHECK (invalid_reason IN (
    'bot','self_traffic','duplicate_window','advertiser_suspended',
    'campaign_not_active','ad_not_approved','outside_schedule',
    'targeting_mismatch','no_valid_impression','frequency_cap',
    'velocity_exceeded','budget_exhausted','daily_budget_exhausted')),
  billable BOOLEAN NOT NULL DEFAULT FALSE,
  cost_minor BIGINT NOT NULL DEFAULT 0 CHECK (cost_minor >= 0),
  currency TEXT NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
  context JSONB CHECK (context IS NULL
    OR context - 'category' - 'language' - 'ageBand' = '{}'::jsonb),
  impression_client_event_id TEXT,
  viewer_hash TEXT NOT NULL CHECK (viewer_hash ~ '^[0-9a-f]{64}$'),
  ip_hash TEXT CHECK (ip_hash ~ '^[0-9a-f]{64}$'),
  recorded_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  -- Only valid events can be billable; billable events always carry a cost,
  -- non-billable events never do.
  CHECK (NOT billable OR (status = 'valid' AND cost_minor >= 1)),
  CHECK (billable OR cost_minor = 0),
  CHECK ((status = 'valid') = (invalid_reason IS NULL))
);
CREATE INDEX ads_events_campaign_time_idx ON ads_events (campaign_id, recorded_at);
CREATE INDEX ads_events_ad_viewer_idx ON ads_events (ad_id, viewer_hash, type, recorded_at);
CREATE INDEX ads_events_advertiser_time_idx ON ads_events (advertiser_id, type, recorded_at);

CREATE TABLE ads_audit_log (
  id TEXT PRIMARY KEY,
  actor_id TEXT NOT NULL,
  action TEXT NOT NULL,
  entity_kind TEXT NOT NULL CHECK (entity_kind IN ('advertiser','campaign','ad')),
  entity_id TEXT NOT NULL,
  detail JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX ads_audit_entity_idx ON ads_audit_log (entity_id, created_at);

CREATE TABLE ads_kill_switch (
  flag TEXT PRIMARY KEY CHECK (flag IN
    ('module','campaignCreation','serving','eventIngestion','review')),
  enabled BOOLEAN NOT NULL DEFAULT TRUE,
  changed_by TEXT,
  reason TEXT,
  changed_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

COMMIT;
