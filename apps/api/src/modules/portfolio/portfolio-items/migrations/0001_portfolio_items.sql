-- Steps 456-460 portfolio-items submodule. Prefixed names: the portfolio
-- core already owns portfolios/portfolio_projects/etc.; these are the
-- portfolio topic's tables (schedule: portfolio_items, portfolio_media).
-- NOT applied to any live database by this change.

CREATE TABLE creator_portfolio_items (
  tenant_id          text NOT NULL,
  id                 text NOT NULL,
  owner_id           text NOT NULL,
  creator_slug       text NOT NULL CHECK (creator_slug ~ '^[a-z0-9][a-z0-9-]{1,63}$'),
  title_bn           text,
  title_en           text,
  description_bn     text,
  description_en     text,
  role_bn            text,
  role_en            text,
  category           text NOT NULL CHECK (category IN
                       ('design','writing','code','video','audio','marketing','data','other')),
  skills             text[] NOT NULL DEFAULT '{}',
  visibility         text NOT NULL DEFAULT 'public' CHECK (visibility IN ('public','private')),
  source             text NOT NULL DEFAULT 'personal'
                       CHECK (source IN ('personal','external','platform_completed')),
  -- Badge exists only for port-verified platform work; never self-set.
  badge              text CHECK (badge IS NULL OR badge = 'verified_platform_work'),
  completed_work_ref text,
  client_confidential boolean NOT NULL DEFAULT false,
  client_consent_for_publish boolean NOT NULL DEFAULT false,
  client_display_name text,
  client_name_consent boolean NOT NULL DEFAULT false,
  rights_basis       text NOT NULL CHECK (rights_basis IN
                       ('own_work','licensed','client_work_with_permission','collaborative')),
  rights_permission_note text,
  rights_declaration_hash text NOT NULL,
  rights_flag        text CHECK (rights_flag IS NULL OR rights_flag = 'duplicate_media_other_owner'),
  status             text NOT NULL DEFAULT 'draft' CHECK (status IN
                       ('draft','published','hidden','moderation_hidden','archived')),
  content_hash       text NOT NULL,
  sort_order         integer NOT NULL DEFAULT 0 CHECK (sort_order >= 0),
  version            integer NOT NULL DEFAULT 1 CHECK (version >= 1),
  created_at         timestamptz NOT NULL DEFAULT now(),
  updated_at         timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  CHECK (title_bn IS NOT NULL OR title_en IS NOT NULL),
  CHECK (description_bn IS NOT NULL OR description_en IS NOT NULL),
  CHECK ((badge IS NOT NULL) = (source = 'platform_completed')),
  CHECK ((source = 'platform_completed') = (completed_work_ref IS NOT NULL)),
  CHECK (client_display_name IS NULL OR client_name_consent),
  CHECK (rights_basis = 'own_work' OR rights_permission_note IS NOT NULL),
  -- A flagged or confidential-without-consent item can never be published.
  CHECK (status <> 'published' OR rights_flag IS NULL),
  CHECK (status <> 'published' OR NOT client_confidential OR client_consent_for_publish)
);
-- One live copy of the same sample per owner.
CREATE UNIQUE INDEX creator_portfolio_items_owner_content
  ON creator_portfolio_items (tenant_id, owner_id, content_hash)
  WHERE status <> 'archived';
CREATE INDEX creator_portfolio_items_public
  ON creator_portfolio_items (tenant_id, creator_slug, sort_order)
  WHERE status = 'published' AND visibility = 'public';

CREATE TABLE creator_portfolio_media (
  tenant_id    text NOT NULL,
  id           text NOT NULL,
  item_id      text NOT NULL,
  file_ref     text NOT NULL,
  kind         text NOT NULL CHECK (kind IN ('image','video','audio','document')),
  mime         text NOT NULL,
  size_bytes   bigint NOT NULL CHECK (size_bytes > 0),
  content_hash text NOT NULL,
  alt_bn       text,
  alt_en       text,
  created_at   timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, item_id)
    REFERENCES creator_portfolio_items (tenant_id, id) ON DELETE CASCADE,
  CHECK (alt_bn IS NOT NULL OR alt_en IS NOT NULL),
  UNIQUE (tenant_id, item_id, content_hash)
);

CREATE TABLE creator_portfolio_reports (
  tenant_id    text NOT NULL,
  id           text NOT NULL,
  item_id      text NOT NULL,
  reporter_id  text NOT NULL,
  reason       text NOT NULL CHECK (reason IN
                 ('not_own_work','fake_client','confidential','inappropriate','other')),
  details      text,
  status       text NOT NULL DEFAULT 'open'
                 CHECK (status IN ('open','withdrawn','dismissed','upheld')),
  evidence_content_hash text NOT NULL,
  evidence_media_hashes text[] NOT NULL DEFAULT '{}',
  resolved_by  text,
  created_at   timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, item_id)
    REFERENCES creator_portfolio_items (tenant_id, id) ON DELETE CASCADE
);
CREATE UNIQUE INDEX creator_portfolio_reports_one_open
  ON creator_portfolio_reports (tenant_id, item_id, reporter_id)
  WHERE status = 'open';

CREATE TABLE creator_portfolio_events (
  tenant_id  text NOT NULL,
  seq        bigint NOT NULL,
  item_id    text NOT NULL,
  owner_id   text NOT NULL,
  action     text NOT NULL,
  actor_id   text NOT NULL,
  message_bn text NOT NULL,
  message_en text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, seq)
);

CREATE TABLE creator_portfolio_idempotency (
  tenant_id text NOT NULL,
  actor_id  text NOT NULL,
  key       text NOT NULL,
  item_id   text NOT NULL,
  PRIMARY KEY (tenant_id, actor_id, key)
);

ALTER TABLE creator_portfolio_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE creator_portfolio_items FORCE ROW LEVEL SECURITY;
ALTER TABLE creator_portfolio_media ENABLE ROW LEVEL SECURITY;
ALTER TABLE creator_portfolio_media FORCE ROW LEVEL SECURITY;
ALTER TABLE creator_portfolio_reports ENABLE ROW LEVEL SECURITY;
ALTER TABLE creator_portfolio_reports FORCE ROW LEVEL SECURITY;
ALTER TABLE creator_portfolio_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE creator_portfolio_events FORCE ROW LEVEL SECURITY;
ALTER TABLE creator_portfolio_idempotency ENABLE ROW LEVEL SECURITY;
ALTER TABLE creator_portfolio_idempotency FORCE ROW LEVEL SECURITY;

-- Host sets app.tenant_id per request; policies bind every row to it.
CREATE POLICY tenant_isolation ON creator_portfolio_items
  USING (tenant_id = current_setting('app.tenant_id', true));
CREATE POLICY tenant_isolation ON creator_portfolio_media
  USING (tenant_id = current_setting('app.tenant_id', true));
CREATE POLICY tenant_isolation ON creator_portfolio_reports
  USING (tenant_id = current_setting('app.tenant_id', true));
CREATE POLICY tenant_isolation ON creator_portfolio_events
  USING (tenant_id = current_setting('app.tenant_id', true));
CREATE POLICY tenant_isolation ON creator_portfolio_idempotency
  USING (tenant_id = current_setting('app.tenant_id', true));
