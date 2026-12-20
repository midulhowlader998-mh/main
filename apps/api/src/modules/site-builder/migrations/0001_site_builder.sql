-- Site-builder (universal digital site foundation). PostgreSQL.
-- Mirrors store.js: same statuses/roles/digital-only checks as the contract.
BEGIN;

CREATE TABLE sb_sites (
  id TEXT PRIMARY KEY,
  owner_id TEXT NOT NULL,
  slug TEXT NOT NULL UNIQUE CHECK (slug ~ '^[a-z][a-z0-9-]{1,62}$'),
  name TEXT NOT NULL CHECK (char_length(name) BETWEEN 2 AND 100),
  template_kind TEXT NOT NULL CHECK (template_kind IN (
    'blog','portfolio','company','landing-page','jobs','directory',
    'classified-digital','booking','membership','podcast','wiki','helpdesk',
    'newsletter','digital-store','online-event','documentation')),
  locale TEXT NOT NULL DEFAULT 'en',
  timezone TEXT NOT NULL DEFAULT 'UTC',
  audience_min_age INT NOT NULL DEFAULT 18 CHECK (audience_min_age BETWEEN 18 AND 60),
  status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','published','suspended','archived')),
  homepage_page_id TEXT,
  domain_hostname TEXT,
  domain_status TEXT CHECK (domain_status IN ('pending_dns','verified')),
  domain_txt_name TEXT,
  domain_txt_value TEXT,
  domain_verified_at TIMESTAMPTZ,
  settings JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX sb_sites_verified_domain_uidx ON sb_sites (domain_hostname)
  WHERE domain_status = 'verified';
CREATE INDEX sb_sites_owner_idx ON sb_sites (owner_id);

CREATE TABLE sb_site_members (
  site_id TEXT NOT NULL REFERENCES sb_sites(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('admin','editor','author','viewer')),
  PRIMARY KEY (site_id, user_id)
);

CREATE TABLE sb_taxonomies (
  id TEXT PRIMARY KEY,
  site_id TEXT NOT NULL REFERENCES sb_sites(id) ON DELETE CASCADE,
  slug TEXT NOT NULL,
  label TEXT NOT NULL,
  hierarchical BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (site_id, slug)
);

CREATE TABLE sb_terms (
  id TEXT PRIMARY KEY,
  site_id TEXT NOT NULL REFERENCES sb_sites(id) ON DELETE CASCADE,
  taxonomy_id TEXT NOT NULL REFERENCES sb_taxonomies(id) ON DELETE CASCADE,
  slug TEXT NOT NULL,
  name TEXT NOT NULL,
  description TEXT,
  parent_id TEXT REFERENCES sb_terms(id) ON DELETE RESTRICT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (taxonomy_id, slug),
  CHECK (parent_id IS NULL OR parent_id <> id)
);
CREATE INDEX sb_terms_parent_idx ON sb_terms (parent_id);

CREATE TABLE sb_content_types (
  id TEXT PRIMARY KEY,
  site_id TEXT NOT NULL REFERENCES sb_sites(id) ON DELETE CASCADE,
  slug TEXT NOT NULL,
  label TEXT NOT NULL,
  fields JSONB NOT NULL DEFAULT '[]'::jsonb,
  taxonomy_slugs TEXT[] NOT NULL DEFAULT '{}',
  hierarchical BOOLEAN NOT NULL DEFAULT FALSE,
  requires_digital_delivery BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (site_id, slug)
);

CREATE TABLE sb_entries (
  id TEXT PRIMARY KEY,
  site_id TEXT NOT NULL REFERENCES sb_sites(id) ON DELETE CASCADE,
  type_slug TEXT NOT NULL,
  title TEXT NOT NULL CHECK (char_length(title) BETWEEN 1 AND 200),
  slug TEXT NOT NULL,
  fields JSONB NOT NULL DEFAULT '{}'::jsonb,
  visibility TEXT NOT NULL DEFAULT 'public' CHECK (visibility IN ('public','members','private')),
  seo JSONB,
  parent_id TEXT REFERENCES sb_entries(id) ON DELETE RESTRICT,
  status TEXT NOT NULL DEFAULT 'draft'
    CHECK (status IN ('draft','in_review','scheduled','published','archived')),
  author_id TEXT NOT NULL,
  publish_at TIMESTAMPTZ,
  published_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (site_id, type_slug, slug),
  -- Digital-only backstop, independent of app validation:
  CHECK (fields->>'delivery-type' IS NULL OR fields->>'delivery-type' IN
    ('download','license-key','online-access','online-service','subscription','streaming')),
  CHECK (fields->>'location-type' IS NULL OR fields->>'location-type' IN ('remote','online')),
  CHECK (fields->>'service-mode' IS NULL OR fields->>'service-mode' IN ('online','remote')),
  CHECK (fields->>'event-mode' IS NULL OR fields->>'event-mode' = 'online'),
  CHECK (fields->>'fulfilment' IS NULL AND fields->>'fulfillment' IS NULL AND fields->>'shipping' IS NULL)
);
CREATE INDEX sb_entries_site_type_status_idx ON sb_entries (site_id, type_slug, status);
CREATE INDEX sb_entries_due_idx ON sb_entries (publish_at) WHERE status = 'scheduled';
CREATE INDEX sb_entries_fields_gin ON sb_entries USING GIN (fields);

CREATE TABLE sb_entry_terms (
  entry_id TEXT NOT NULL REFERENCES sb_entries(id) ON DELETE CASCADE,
  term_id TEXT NOT NULL REFERENCES sb_terms(id) ON DELETE CASCADE,
  PRIMARY KEY (entry_id, term_id)
);

CREATE TABLE sb_entry_revisions (
  id TEXT PRIMARY KEY,
  entry_id TEXT NOT NULL REFERENCES sb_entries(id) ON DELETE CASCADE,
  revision_index INT NOT NULL,
  title TEXT NOT NULL,
  fields JSONB NOT NULL,
  terms JSONB NOT NULL DEFAULT '{}'::jsonb,
  seo JSONB,
  created_by TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (entry_id, revision_index)
);

CREATE TABLE sb_pages (
  id TEXT PRIMARY KEY,
  site_id TEXT NOT NULL REFERENCES sb_sites(id) ON DELETE CASCADE,
  slug TEXT NOT NULL,
  title TEXT NOT NULL,
  blocks JSONB NOT NULL DEFAULT '[]'::jsonb,
  seo JSONB,
  status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','published','archived')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (site_id, slug)
);
ALTER TABLE sb_sites ADD CONSTRAINT sb_sites_homepage_fk
  FOREIGN KEY (homepage_page_id) REFERENCES sb_pages(id) ON DELETE SET NULL;

CREATE TABLE sb_menus (
  id TEXT PRIMARY KEY,
  site_id TEXT NOT NULL REFERENCES sb_sites(id) ON DELETE CASCADE,
  slug TEXT NOT NULL,
  label TEXT NOT NULL,
  items JSONB NOT NULL DEFAULT '[]'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (site_id, slug)
);

CREATE TABLE sb_audit_log (
  id TEXT PRIMARY KEY,
  site_id TEXT NOT NULL REFERENCES sb_sites(id) ON DELETE CASCADE,
  actor_id TEXT NOT NULL,
  action TEXT NOT NULL,
  detail JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX sb_audit_site_idx ON sb_audit_log (site_id, created_at);

COMMIT;
