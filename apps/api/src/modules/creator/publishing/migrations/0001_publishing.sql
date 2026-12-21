-- Creator publishing (steps 411-415): creator_publications,
-- creator_publication_versions, creator_publication_reviews,
-- creator_publication_appeals, creator_publication_audit,
-- creator_publication_idempotency. The spec names (publications,
-- publication_versions, publication_reviews) carry the creator_
-- prefix because the creator core beside this submodule owns the
-- unprefixed creator content tables. Every row carries tenant_id;
-- composite (tenant_id, id) foreign keys make cross-tenant
-- references impossible, RLS is forced with no permissive policy
-- for the app role (service sets app.tenant_id and the Coordinator
-- adds the scoped policy when wiring). The publish gate, rights
-- declaration, non-owner reviewer, scheduled state and appeal rules
-- are enforced in the service; the CHECKs here pin status, rights,
-- money and fee-split shapes. Versions, reviews, appeals and audit
-- are append-only: no UPDATE/DELETE grants are issued here. No
-- sales-count, rating or discount column exists — such numbers
-- cannot be stored, let alone shown.
-- NOT YET RUN against a live PostgreSQL in this workspace.
BEGIN;

CREATE TABLE creator_publications (
  id UUID PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  owner_id TEXT NOT NULL,
  slug TEXT NOT NULL CHECK (slug ~ '^[a-z0-9][a-z0-9-]{0,119}$'),
  status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN (
    'draft','in_review','changes_requested','approved','scheduled',
    'published','suspended','taken_down','withdrawn')),
  title_bn TEXT NOT NULL CHECK (char_length(title_bn) BETWEEN 1 AND 200),
  title_en TEXT NOT NULL CHECK (char_length(title_en) BETWEEN 1 AND 200),
  description_bn TEXT CHECK (char_length(description_bn) <= 5000),
  description_en TEXT CHECK (char_length(description_en) <= 5000),
  kind TEXT CHECK (kind IN (
    'course','ebook','template','digital_product','service')),
  category TEXT CHECK (char_length(category) <= 120),
  body_text TEXT CHECK (char_length(body_text) <= 200000),
  -- Opaque link into the files module. Never returned by the
  -- service to anyone; delivery goes through the host file port.
  file_ref TEXT CHECK (char_length(file_ref) BETWEEN 1 AND 500),
  price_minor BIGINT CHECK (price_minor >= 0),
  currency TEXT NOT NULL DEFAULT 'BDT' CHECK (currency ~ '^[A-Z]{3}$'),
  is_free BOOLEAN NOT NULL DEFAULT FALSE,
  creator_share_bps INT CHECK (creator_share_bps BETWEEN 0 AND 10000),
  licence_terms_bn TEXT CHECK (char_length(licence_terms_bn) <= 2000),
  licence_terms_en TEXT CHECK (char_length(licence_terms_en) <= 2000),
  rights_basis TEXT
    CHECK (rights_basis IN ('own_work','licensed','public_domain')),
  rights_statement TEXT CHECK (char_length(rights_statement) <= 2000),
  licence_ref TEXT CHECK (char_length(licence_ref) <= 500),
  audience TEXT
    CHECK (audience IN ('all_ages','guardian_required','adults_only')),
  live_version_no INT CHECK (live_version_no >= 1),
  pending_version_no INT CHECK (pending_version_no >= 1),
  approved_version_no INT CHECK (approved_version_no >= 1),
  scheduled_version_no INT CHECK (scheduled_version_no >= 1),
  scheduled_at TIMESTAMPTZ,
  assigned_reviewer_id TEXT,
  takedown_reason_code TEXT CHECK (takedown_reason_code IN (
    'rights_violation','illegal_content','policy_violation',
    'fraud','safety','other')),
  takedown_by TEXT,
  suspend_reason TEXT CHECK (char_length(suspend_reason) <= 2000),
  version INT NOT NULL DEFAULT 1 CHECK (version >= 1),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  -- Free is an explicit declaration, never an accidental zero.
  CHECK (price_minor IS NULL OR (price_minor = 0) = is_free),
  -- A live or scheduled publication always carries its publish-gate
  -- fields, rights declaration included; licensed works name the
  -- licence; content is a body or a file, never neither.
  CHECK (status NOT IN ('published','scheduled','approved') OR (
    description_bn IS NOT NULL AND description_en IS NOT NULL AND
    kind IS NOT NULL AND category IS NOT NULL AND
    (body_text IS NOT NULL OR file_ref IS NOT NULL) AND
    price_minor IS NOT NULL AND creator_share_bps IS NOT NULL AND
    licence_terms_bn IS NOT NULL AND licence_terms_en IS NOT NULL AND
    rights_basis IS NOT NULL AND rights_statement IS NOT NULL AND
    audience IS NOT NULL AND
    (rights_basis <> 'licensed' OR licence_ref IS NOT NULL))),
  CHECK (status <> 'published' OR live_version_no IS NOT NULL),
  CHECK (status <> 'scheduled' OR
    (scheduled_version_no IS NOT NULL AND scheduled_at IS NOT NULL)),
  CHECK (status <> 'taken_down' OR takedown_reason_code IS NOT NULL),
  CHECK (status <> 'suspended' OR suspend_reason IS NOT NULL),
  UNIQUE (tenant_id, id)
);
-- Slug is never recycled inside a tenant, withdrawn included.
CREATE UNIQUE INDEX creator_publications_slug_uq
  ON creator_publications (tenant_id, slug);
-- One file belongs to one live publication in a tenant.
CREATE UNIQUE INDEX creator_publications_file_uq
  ON creator_publications (tenant_id, file_ref)
  WHERE file_ref IS NOT NULL AND status <> 'withdrawn';
CREATE INDEX creator_publications_scope_idx
  ON creator_publications (tenant_id, status, kind, category);
CREATE INDEX creator_publications_owner_idx
  ON creator_publications (tenant_id, owner_id, status);

CREATE TABLE creator_publication_versions (
  id UUID PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  publication_id UUID NOT NULL,
  version_no INT NOT NULL CHECK (version_no >= 1),
  kind TEXT NOT NULL CHECK (kind IN ('submission','minor_correction')),
  -- Immutable snapshot of the submitted fields, price and fee split
  -- included: buyer/creator terms bind to this row, not the draft.
  snapshot JSONB NOT NULL,
  snapshot_hash TEXT NOT NULL,
  was_live BOOLEAN NOT NULL DEFAULT FALSE,
  submitted_by TEXT NOT NULL,
  at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, publication_id, version_no),
  FOREIGN KEY (tenant_id, publication_id)
    REFERENCES creator_publications (tenant_id, id)
);

CREATE TABLE creator_publication_reviews (
  id UUID PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  publication_id UUID NOT NULL,
  version_no INT NOT NULL CHECK (version_no >= 1),
  reviewer_id TEXT NOT NULL,
  decision TEXT NOT NULL CHECK (decision IN ('approve','request_changes')),
  reason_code TEXT CHECK (reason_code IN (
    'quality','rights','policy','incomplete','misleading','other')),
  reason TEXT CHECK (char_length(reason) <= 2000),
  at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK (decision <> 'request_changes' OR
    (reason_code IS NOT NULL AND reason IS NOT NULL)),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, publication_id)
    REFERENCES creator_publications (tenant_id, id)
);

CREATE TABLE creator_publication_appeals (
  id UUID PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  publication_id UUID NOT NULL,
  statement TEXT NOT NULL CHECK (char_length(statement) BETWEEN 1 AND 5000),
  status TEXT NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending','upheld','rejected')),
  decided_by TEXT,
  decision_reason TEXT CHECK (char_length(decision_reason) <= 2000),
  at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK (status = 'pending' OR
    (decided_by IS NOT NULL AND decision_reason IS NOT NULL)),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, publication_id)
    REFERENCES creator_publications (tenant_id, id)
);
-- At most one pending appeal per publication.
CREATE UNIQUE INDEX creator_publication_appeals_pending_uq
  ON creator_publication_appeals (tenant_id, publication_id)
  WHERE status = 'pending';

CREATE TABLE creator_publication_audit (
  id UUID PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  publication_id UUID NOT NULL,
  actor_id TEXT NOT NULL,
  role TEXT NOT NULL,
  action TEXT NOT NULL,
  detail JSONB NOT NULL DEFAULT '{}'::jsonb,
  at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, publication_id)
    REFERENCES creator_publications (tenant_id, id)
);

CREATE TABLE creator_publication_idempotency (
  tenant_id TEXT NOT NULL,
  actor_id TEXT NOT NULL,
  operation TEXT NOT NULL,
  key TEXT NOT NULL,
  fingerprint TEXT NOT NULL,
  result JSONB NOT NULL,
  PRIMARY KEY (tenant_id, actor_id, operation, key)
);

ALTER TABLE creator_publications ENABLE ROW LEVEL SECURITY;
ALTER TABLE creator_publications FORCE ROW LEVEL SECURITY;
ALTER TABLE creator_publication_versions ENABLE ROW LEVEL SECURITY;
ALTER TABLE creator_publication_versions FORCE ROW LEVEL SECURITY;
ALTER TABLE creator_publication_reviews ENABLE ROW LEVEL SECURITY;
ALTER TABLE creator_publication_reviews FORCE ROW LEVEL SECURITY;
ALTER TABLE creator_publication_appeals ENABLE ROW LEVEL SECURITY;
ALTER TABLE creator_publication_appeals FORCE ROW LEVEL SECURITY;
ALTER TABLE creator_publication_audit ENABLE ROW LEVEL SECURITY;
ALTER TABLE creator_publication_audit FORCE ROW LEVEL SECURITY;
ALTER TABLE creator_publication_idempotency ENABLE ROW LEVEL SECURITY;
ALTER TABLE creator_publication_idempotency FORCE ROW LEVEL SECURITY;

COMMIT;
