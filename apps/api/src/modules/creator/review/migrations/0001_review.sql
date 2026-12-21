-- Creator product reviews (steps 426-430):
-- creator_product_reviews, _review_reports, _review_responses,
-- _review_edits, _review_helpful_votes, _review_audit,
-- _review_idempotency, _review_reputation_outbox. The spec names
-- (reviews, review_reports, review_responses) carry the creator_
-- prefix to stay disjoint from other modules' tables. A review
-- row exists only for a port-verified purchase: purchase_id is
-- unique per tenant (one review per purchase, withdrawn/removed
-- included), seller and purchased version are copied from the
-- port proof by the service. Every row carries tenant_id;
-- composite (tenant_id, id) foreign keys make cross-tenant
-- references impossible, RLS is forced with no permissive policy
-- for the app role (service sets app.tenant_id and the Coordinator
-- adds the scoped policy when wiring). No average or count column
-- exists anywhere: aggregates are computed from published rows,
-- so a stored fake rating cannot be shown. Edits, audit and the
-- reputation outbox are append-only in spirit; no UPDATE/DELETE
-- grants are issued here beyond status transitions the service
-- performs. NOT YET RUN against a live PostgreSQL in this workspace.
BEGIN;

CREATE TABLE creator_product_reviews (
  id UUID PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  product_id TEXT NOT NULL,
  -- Port-verified purchase identity; never supplied by the buyer.
  purchase_id TEXT NOT NULL,
  buyer_id TEXT NOT NULL,
  seller_id TEXT NOT NULL,
  purchased_version TEXT,
  purchase_refunded BOOLEAN NOT NULL DEFAULT FALSE,
  rating INT NOT NULL CHECK (rating BETWEEN 1 AND 5),
  body TEXT NOT NULL CHECK (char_length(body) BETWEEN 1 AND 5000),
  locale TEXT NOT NULL CHECK (locale IN ('bn','en')),
  status TEXT NOT NULL DEFAULT 'published' CHECK (status IN (
    'published','pending_moderation','removed','withdrawn')),
  flags JSONB NOT NULL DEFAULT '[]'::jsonb,
  edit_count INT NOT NULL DEFAULT 0 CHECK (edit_count >= 0),
  edited_after_response BOOLEAN NOT NULL DEFAULT FALSE,
  removal_reason_code TEXT CHECK (removal_reason_code IN (
    'spam','abuse','personal_info','misleading','irrelevant',
    'other','policy')),
  removal_reason TEXT CHECK (char_length(removal_reason) <= 2000),
  version INT NOT NULL DEFAULT 1 CHECK (version >= 1),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  -- Self-review is impossible at the row level too.
  CHECK (buyer_id <> seller_id),
  CHECK (status <> 'removed' OR removal_reason_code IS NOT NULL),
  UNIQUE (tenant_id, id)
);
-- One review per purchase, whatever its later status.
CREATE UNIQUE INDEX creator_product_reviews_purchase_uq
  ON creator_product_reviews (tenant_id, purchase_id);
CREATE INDEX creator_product_reviews_product_idx
  ON creator_product_reviews (tenant_id, product_id, status, rating);
CREATE INDEX creator_product_reviews_buyer_idx
  ON creator_product_reviews (tenant_id, buyer_id, status);
CREATE INDEX creator_product_reviews_seller_idx
  ON creator_product_reviews (tenant_id, seller_id, status);

CREATE TABLE creator_review_responses (
  id UUID PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  review_id UUID NOT NULL,
  seller_id TEXT NOT NULL,
  body TEXT NOT NULL CHECK (char_length(body) BETWEEN 1 AND 3000),
  locale TEXT NOT NULL CHECK (locale IN ('bn','en')),
  status TEXT NOT NULL DEFAULT 'published' CHECK (status IN (
    'published','pending_moderation','removed','withdrawn')),
  flags JSONB NOT NULL DEFAULT '[]'::jsonb,
  edit_count INT NOT NULL DEFAULT 0 CHECK (edit_count >= 0),
  version INT NOT NULL DEFAULT 1 CHECK (version >= 1),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, review_id)
    REFERENCES creator_product_reviews (tenant_id, id)
);
-- At most one active (published or in-moderation) seller response.
CREATE UNIQUE INDEX creator_review_responses_active_uq
  ON creator_review_responses (tenant_id, review_id)
  WHERE status IN ('published','pending_moderation');

CREATE TABLE creator_review_reports (
  id UUID PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  review_id UUID NOT NULL,
  reporter_id TEXT NOT NULL,
  reason_code TEXT NOT NULL CHECK (reason_code IN (
    'spam','abuse','personal_info','misleading','irrelevant','other')),
  detail TEXT CHECK (char_length(detail) <= 2000),
  status TEXT NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending','upheld','dismissed')),
  decided_by TEXT,
  decision_reason TEXT CHECK (char_length(decision_reason) <= 2000),
  at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK (status = 'pending' OR decided_by IS NOT NULL),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, review_id)
    REFERENCES creator_product_reviews (tenant_id, id)
);
-- One report per person per review: report volume cannot be
-- manufactured by one account, and reports never auto-hide.
CREATE UNIQUE INDEX creator_review_reports_reporter_uq
  ON creator_review_reports (tenant_id, review_id, reporter_id);
CREATE INDEX creator_review_reports_queue_idx
  ON creator_review_reports (tenant_id, status);

CREATE TABLE creator_review_edits (
  id UUID PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  review_id UUID NOT NULL,
  target TEXT NOT NULL CHECK (target IN ('review','response')),
  actor_id TEXT NOT NULL,
  before JSONB NOT NULL,
  after JSONB NOT NULL,
  at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, review_id)
    REFERENCES creator_product_reviews (tenant_id, id)
);

CREATE TABLE creator_review_helpful_votes (
  id UUID PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  review_id UUID NOT NULL,
  user_id TEXT NOT NULL,
  at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, review_id, user_id),
  FOREIGN KEY (tenant_id, review_id)
    REFERENCES creator_product_reviews (tenant_id, id)
);

CREATE TABLE creator_review_audit (
  id UUID PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  review_id UUID NOT NULL,
  actor_id TEXT NOT NULL,
  role TEXT NOT NULL,
  action TEXT NOT NULL,
  detail JSONB NOT NULL DEFAULT '{}'::jsonb,
  at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, review_id)
    REFERENCES creator_product_reviews (tenant_id, id)
);

CREATE TABLE creator_review_idempotency (
  tenant_id TEXT NOT NULL,
  actor_id TEXT NOT NULL,
  operation TEXT NOT NULL,
  key TEXT NOT NULL,
  fingerprint TEXT NOT NULL,
  result JSONB NOT NULL,
  PRIMARY KEY (tenant_id, actor_id, operation, key)
);

CREATE TABLE creator_review_reputation_outbox (
  id UUID PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  type TEXT NOT NULL CHECK (type IN (
    'review_published','review_updated','review_unpublished')),
  review_id UUID NOT NULL,
  product_id TEXT NOT NULL,
  seller_id TEXT NOT NULL,
  rating INT NOT NULL CHECK (rating BETWEEN 1 AND 5),
  status TEXT NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending','delivered')),
  attempts INT NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, review_id)
    REFERENCES creator_product_reviews (tenant_id, id)
);
CREATE INDEX creator_review_reputation_pending_idx
  ON creator_review_reputation_outbox (tenant_id, status);

ALTER TABLE creator_product_reviews ENABLE ROW LEVEL SECURITY;
ALTER TABLE creator_product_reviews FORCE ROW LEVEL SECURITY;
ALTER TABLE creator_review_responses ENABLE ROW LEVEL SECURITY;
ALTER TABLE creator_review_responses FORCE ROW LEVEL SECURITY;
ALTER TABLE creator_review_reports ENABLE ROW LEVEL SECURITY;
ALTER TABLE creator_review_reports FORCE ROW LEVEL SECURITY;
ALTER TABLE creator_review_edits ENABLE ROW LEVEL SECURITY;
ALTER TABLE creator_review_edits FORCE ROW LEVEL SECURITY;
ALTER TABLE creator_review_helpful_votes ENABLE ROW LEVEL SECURITY;
ALTER TABLE creator_review_helpful_votes FORCE ROW LEVEL SECURITY;
ALTER TABLE creator_review_audit ENABLE ROW LEVEL SECURITY;
ALTER TABLE creator_review_audit FORCE ROW LEVEL SECURITY;
ALTER TABLE creator_review_idempotency ENABLE ROW LEVEL SECURITY;
ALTER TABLE creator_review_idempotency FORCE ROW LEVEL SECURITY;
ALTER TABLE creator_review_reputation_outbox ENABLE ROW LEVEL SECURITY;
ALTER TABLE creator_review_reputation_outbox FORCE ROW LEVEL SECURITY;

COMMIT;
