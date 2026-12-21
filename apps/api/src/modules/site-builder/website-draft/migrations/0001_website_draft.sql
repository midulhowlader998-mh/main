-- Website draft (steps 231-235): site_drafts, site_pages,
-- site_theme_settings, site_draft_revisions, site_publish_requests,
-- site_published_snapshots, site_preview_tokens, site_draft_audit.
-- Mirrors service.js. Every row carries tenant_id; composite
-- (tenant_id, id) FKs make cross-tenant references impossible, RLS is
-- forced with no permissive policy for the app role (coordinator adds
-- the scoped policy when wiring). Drafts are never hard-deleted and
-- never public: only an approved snapshot row is served publicly.
-- Preview tokens are stored as SHA-256 hashes only.
-- NOT YET RUN against a live PostgreSQL in this workspace.
BEGIN;

CREATE TABLE site_drafts (
  id UUID PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  institution_id TEXT NOT NULL,
  institution_type TEXT NOT NULL CHECK (institution_type IN (
    'kindergarten','primary_school','school','college',
    'school_and_college','madrasa','university','polytechnic',
    'coaching','custom')),
  status TEXT NOT NULL DEFAULT 'draft'
    CHECK (status IN ('draft','publish_pending','published')),
  version INT NOT NULL DEFAULT 1 CHECK (version >= 1),
  facts JSONB NOT NULL DEFAULT '{}'::jsonb,
  facts_source TEXT CHECK (char_length(facts_source) <= 120),
  facts_synced_at TIMESTAMPTZ,
  logo_media_id TEXT,
  published_snapshot_id UUID,
  created_by TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, institution_id),
  UNIQUE (tenant_id, id)
);

CREATE TABLE site_theme_settings (
  tenant_id TEXT NOT NULL,
  draft_id UUID NOT NULL,
  theme_id TEXT NOT NULL CHECK (theme_id ~ '^[a-z][a-z0-9-]{0,62}$'),
  updated_by TEXT NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, draft_id),
  FOREIGN KEY (tenant_id, draft_id)
    REFERENCES site_drafts (tenant_id, id) ON DELETE RESTRICT
);

CREATE TABLE site_pages (
  id UUID PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  draft_id UUID NOT NULL,
  slug TEXT NOT NULL CHECK (slug ~ '^[a-z][a-z0-9-]{0,62}$'),
  title_bn TEXT NOT NULL DEFAULT '' CHECK (char_length(title_bn) <= 120),
  title_en TEXT NOT NULL DEFAULT '' CHECK (char_length(title_en) <= 120),
  body_bn TEXT NOT NULL DEFAULT '' CHECK (char_length(body_bn) <= 20000),
  body_en TEXT NOT NULL DEFAULT '' CHECK (char_length(body_en) <= 20000),
  ordinal INT NOT NULL CHECK (ordinal BETWEEN 1 AND 30),
  CHECK (title_bn <> '' OR title_en <> ''),
  -- Plain text only: no raw HTML / script / javascript: URLs.
  CHECK (body_bn !~* '<\s*/?\s*[a-z!]|javascript:' AND
         body_en !~* '<\s*/?\s*[a-z!]|javascript:'),
  UNIQUE (tenant_id, draft_id, slug),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, draft_id)
    REFERENCES site_drafts (tenant_id, id) ON DELETE RESTRICT
);

CREATE TABLE site_draft_media (
  id UUID PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  draft_id UUID NOT NULL,
  media_id TEXT NOT NULL,
  owner_tenant_id TEXT NOT NULL,
  url TEXT NOT NULL CHECK (url ~ '^https://'),
  alt_bn TEXT NOT NULL DEFAULT '' CHECK (char_length(alt_bn) <= 300),
  alt_en TEXT NOT NULL DEFAULT '' CHECK (char_length(alt_en) <= 300),
  mime TEXT NOT NULL CHECK (mime IN ('image/png','image/jpeg','image/webp')),
  size_bytes INT NOT NULL CHECK (size_bytes BETWEEN 1 AND 5242880),
  contains_minors BOOLEAN NOT NULL DEFAULT FALSE,
  consent_ref TEXT CHECK (char_length(consent_ref) <= 200),
  page_slug TEXT,
  CHECK (alt_bn <> '' OR alt_en <> ''),
  CHECK (NOT contains_minors OR consent_ref IS NOT NULL),
  CHECK (owner_tenant_id = tenant_id),
  UNIQUE (tenant_id, draft_id, media_id),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, draft_id)
    REFERENCES site_drafts (tenant_id, id) ON DELETE RESTRICT
);

CREATE TABLE site_draft_revisions (
  id UUID PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  draft_id UUID NOT NULL,
  version INT NOT NULL CHECK (version >= 1),
  action TEXT NOT NULL,
  actor_id TEXT NOT NULL,
  snapshot JSONB NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, draft_id, version),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, draft_id)
    REFERENCES site_drafts (tenant_id, id) ON DELETE RESTRICT
);

CREATE TABLE site_publish_requests (
  id UUID PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  draft_id UUID NOT NULL,
  draft_version INT NOT NULL CHECK (draft_version >= 1),
  status TEXT NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending','approved','rejected')),
  requested_by TEXT NOT NULL,
  requested_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  checklist JSONB NOT NULL DEFAULT '{}'::jsonb,
  snapshot JSONB NOT NULL,
  reviewed_by TEXT,
  reviewed_at TIMESTAMPTZ,
  review_note TEXT CHECK (char_length(review_note) <= 500),
  CHECK (status = 'pending' OR reviewed_by IS NOT NULL),
  CHECK (reviewed_by IS NULL OR reviewed_by <> requested_by),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, draft_id)
    REFERENCES site_drafts (tenant_id, id) ON DELETE RESTRICT
);
-- At most one pending review per draft.
CREATE UNIQUE INDEX site_publish_requests_pending_uq
  ON site_publish_requests (tenant_id, draft_id) WHERE status = 'pending';

CREATE TABLE site_published_snapshots (
  id UUID PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  draft_id UUID NOT NULL,
  institution_id TEXT NOT NULL,
  draft_version INT NOT NULL CHECK (draft_version >= 1),
  request_id UUID NOT NULL,
  snapshot JSONB NOT NULL,
  published_by TEXT NOT NULL,
  published_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  unpublished_at TIMESTAMPTZ,
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, draft_id)
    REFERENCES site_drafts (tenant_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, request_id)
    REFERENCES site_publish_requests (tenant_id, id) ON DELETE RESTRICT
);
CREATE INDEX site_published_snapshots_public_idx
  ON site_published_snapshots (tenant_id, institution_id, published_at);

CREATE TABLE site_preview_tokens (
  id UUID PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  draft_id UUID NOT NULL,
  token_hash TEXT NOT NULL UNIQUE CHECK (token_hash ~ '^[0-9a-f]{64}$'),
  draft_version INT NOT NULL CHECK (draft_version >= 1),
  issued_by TEXT NOT NULL,
  expires_at TIMESTAMPTZ NOT NULL,
  revoked_at TIMESTAMPTZ,
  redeems INT NOT NULL DEFAULT 0 CHECK (redeems >= 0),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, draft_id)
    REFERENCES site_drafts (tenant_id, id) ON DELETE RESTRICT
);

CREATE TABLE site_draft_audit (
  id UUID PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  actor_id TEXT NOT NULL,
  action TEXT NOT NULL,
  draft_id UUID,
  detail JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, draft_id)
    REFERENCES site_drafts (tenant_id, id) ON DELETE RESTRICT
);
CREATE INDEX site_draft_audit_draft_idx
  ON site_draft_audit (tenant_id, draft_id, created_at);

ALTER TABLE site_drafts ENABLE ROW LEVEL SECURITY;
ALTER TABLE site_drafts FORCE ROW LEVEL SECURITY;
ALTER TABLE site_theme_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE site_theme_settings FORCE ROW LEVEL SECURITY;
ALTER TABLE site_pages ENABLE ROW LEVEL SECURITY;
ALTER TABLE site_pages FORCE ROW LEVEL SECURITY;
ALTER TABLE site_draft_media ENABLE ROW LEVEL SECURITY;
ALTER TABLE site_draft_media FORCE ROW LEVEL SECURITY;
ALTER TABLE site_draft_revisions ENABLE ROW LEVEL SECURITY;
ALTER TABLE site_draft_revisions FORCE ROW LEVEL SECURITY;
ALTER TABLE site_publish_requests ENABLE ROW LEVEL SECURITY;
ALTER TABLE site_publish_requests FORCE ROW LEVEL SECURITY;
ALTER TABLE site_published_snapshots ENABLE ROW LEVEL SECURITY;
ALTER TABLE site_published_snapshots FORCE ROW LEVEL SECURITY;
ALTER TABLE site_preview_tokens ENABLE ROW LEVEL SECURITY;
ALTER TABLE site_preview_tokens FORCE ROW LEVEL SECURITY;
ALTER TABLE site_draft_audit ENABLE ROW LEVEL SECURITY;
ALTER TABLE site_draft_audit FORCE ROW LEVEL SECURITY;

COMMIT;
