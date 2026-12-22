-- Steps 936-940 wiki docs. Prefixed names avoid collisions with
-- other modules (chunk names wiki_spaces/wiki_pages/wiki_revisions/
-- wiki_page_links/wiki_edit_proposals map onto these). Team or
-- community knowledge as pages: spaces, hierarchical pages,
-- append-only revision history, internal links with honest broken
-- reporting, edit permission levels and edit proposals (not
-- discussion). Others' writing must not be passed off as one's
-- own: originality attestation is a column check and identical
-- bodies are unique per tenant. Authorship is derived from
-- revisions only; there is no authorship column to fake. No
-- popularity column anywhere; ordering is the seq column; no
-- clock column anywhere. Published requires a publication
-- reference from the bound publish port and a public space;
-- publish_pending carries none, so an unconnected port can never
-- look published at rest. Approved proposals require a reviewer
-- different from the proposer. NOT applied to any live database
-- by this change.
CREATE TABLE platform_wiki_docs_spaces (
  tenant_id text NOT NULL,
  slug text NOT NULL CHECK (slug ~ '^[a-z][a-z0-9-]{2,127}$'),
  seq bigint NOT NULL CHECK (seq >= 1),
  status text NOT NULL DEFAULT 'active'
    CHECK (status IN ('active','withdrawn')),
  owner_id text NOT NULL,
  title_bn text NOT NULL, title_en text NOT NULL,
  description_bn text, description_en text,
  visibility text NOT NULL DEFAULT 'members'
    CHECK (visibility IN ('private','members','public')),
  edit_policy text NOT NULL DEFAULT 'editors'
    CHECK (edit_policy IN ('editors','members')),
  revision integer NOT NULL DEFAULT 1 CHECK (revision >= 1),
  PRIMARY KEY (tenant_id, slug)
);
CREATE TABLE platform_wiki_docs_pages (
  tenant_id text NOT NULL,
  space_slug text NOT NULL,
  page_id text NOT NULL,
  slug text NOT NULL CHECK (slug ~ '^[a-z][a-z0-9-]{2,127}$'),
  parent_slug text,
  seq bigint NOT NULL CHECK (seq >= 1),
  status text NOT NULL DEFAULT 'active'
    CHECK (status IN ('active','publish_pending','published',
                      'withdrawn')),
  created_by text NOT NULL,
  title_bn text NOT NULL, title_en text NOT NULL,
  body_bn text NOT NULL CHECK (length(trim(body_bn)) >= 10),
  body_en text NOT NULL CHECK (length(trim(body_en)) >= 10),
  original_work boolean NOT NULL CHECK (original_work = true),
  body_bn_hash text NOT NULL,
  body_en_hash text NOT NULL,
  current_revision_no integer NOT NULL DEFAULT 1
    CHECK (current_revision_no >= 1),
  publication_status text NOT NULL DEFAULT 'not_published',
  publication_ref text,
  PRIMARY KEY (tenant_id, space_slug, page_id),
  UNIQUE (tenant_id, space_slug, slug),
  UNIQUE (tenant_id, body_bn_hash),
  UNIQUE (tenant_id, body_en_hash),
  FOREIGN KEY (tenant_id, space_slug)
    REFERENCES platform_wiki_docs_spaces (tenant_id, slug),
  -- A published page must carry the publish port's reference;
  -- publish_pending carries none.
  CHECK (status <> 'published' OR publication_ref IS NOT NULL),
  CHECK (status <> 'publish_pending' OR publication_ref IS NULL)
);
CREATE INDEX platform_wiki_docs_pages_order
  ON platform_wiki_docs_pages (tenant_id, space_slug, status, seq);
CREATE TABLE platform_wiki_docs_revisions (
  tenant_id text NOT NULL,
  space_slug text NOT NULL,
  page_id text NOT NULL,
  revision_no integer NOT NULL CHECK (revision_no >= 1),
  author_id text NOT NULL,
  approved_by text,
  source text NOT NULL
    CHECK (source IN ('create','edit','rename','revert','proposal')),
  source_revision_no integer,
  proposal_id text,
  change_note text NOT NULL,
  title_bn text NOT NULL, title_en text NOT NULL,
  body_bn text NOT NULL, body_en text NOT NULL,
  PRIMARY KEY (tenant_id, space_slug, page_id, revision_no),
  FOREIGN KEY (tenant_id, space_slug, page_id)
    REFERENCES platform_wiki_docs_pages
      (tenant_id, space_slug, page_id),
  -- Proposal revisions credit the proposer as author and record a
  -- different approver; revert names its source revision.
  CHECK (source <> 'proposal'
         OR (proposal_id IS NOT NULL AND approved_by IS NOT NULL
             AND approved_by <> author_id)),
  CHECK (source <> 'revert' OR source_revision_no IS NOT NULL)
);
CREATE TABLE platform_wiki_docs_links (
  tenant_id text NOT NULL,
  space_slug text NOT NULL,
  from_page_id text NOT NULL,
  to_slug text NOT NULL CHECK (to_slug ~ '^[a-z][a-z0-9-]{2,127}$'),
  PRIMARY KEY (tenant_id, space_slug, from_page_id, to_slug),
  FOREIGN KEY (tenant_id, space_slug, from_page_id)
    REFERENCES platform_wiki_docs_pages
      (tenant_id, space_slug, page_id)
);
CREATE TABLE platform_wiki_docs_redirects (
  tenant_id text NOT NULL,
  space_slug text NOT NULL,
  old_slug text NOT NULL CHECK (old_slug ~ '^[a-z][a-z0-9-]{2,127}$'),
  page_id text NOT NULL,
  PRIMARY KEY (tenant_id, space_slug, old_slug),
  FOREIGN KEY (tenant_id, space_slug, page_id)
    REFERENCES platform_wiki_docs_pages
      (tenant_id, space_slug, page_id)
);
CREATE TABLE platform_wiki_docs_proposals (
  tenant_id text NOT NULL,
  space_slug text NOT NULL,
  page_id text NOT NULL,
  proposal_id text NOT NULL,
  seq bigint NOT NULL CHECK (seq >= 1),
  status text NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending','approved','rejected','withdrawn')),
  proposer_id text NOT NULL,
  base_revision_no integer NOT NULL CHECK (base_revision_no >= 1),
  title_bn text NOT NULL, title_en text NOT NULL,
  body_bn text NOT NULL, body_en text NOT NULL,
  original_work boolean NOT NULL CHECK (original_work = true),
  change_note text NOT NULL,
  reviewed_by text,
  result_revision_no integer,
  revision integer NOT NULL DEFAULT 1 CHECK (revision >= 1),
  PRIMARY KEY (tenant_id, space_slug, page_id, proposal_id),
  FOREIGN KEY (tenant_id, space_slug, page_id)
    REFERENCES platform_wiki_docs_pages
      (tenant_id, space_slug, page_id),
  CHECK (status <> 'approved'
         OR (reviewed_by IS NOT NULL
             AND reviewed_by <> proposer_id
             AND result_revision_no IS NOT NULL))
);
CREATE TABLE platform_wiki_docs_audit (
  seq bigint PRIMARY KEY,
  tenant_id text NOT NULL, actor_id text NOT NULL, role text NOT NULL,
  action text NOT NULL, target_id text NOT NULL,
  outcome text NOT NULL DEFAULT 'ok'
);
-- Row-level security is the production boundary: rows are visible
-- only inside their own tenant (another tenant's space, page,
-- history or proposal does not exist, and a private space's
-- existence does not leak through the service either). Staff
-- roles have no policy path into tenant rows; membership role
-- checks stay in the service. With no tenant setting present, no
-- row matches.
ALTER TABLE platform_wiki_docs_spaces ENABLE ROW LEVEL SECURITY;
ALTER TABLE platform_wiki_docs_spaces FORCE ROW LEVEL SECURITY;
ALTER TABLE platform_wiki_docs_pages ENABLE ROW LEVEL SECURITY;
ALTER TABLE platform_wiki_docs_pages FORCE ROW LEVEL SECURITY;
ALTER TABLE platform_wiki_docs_revisions ENABLE ROW LEVEL SECURITY;
ALTER TABLE platform_wiki_docs_revisions FORCE ROW LEVEL SECURITY;
ALTER TABLE platform_wiki_docs_links ENABLE ROW LEVEL SECURITY;
ALTER TABLE platform_wiki_docs_links FORCE ROW LEVEL SECURITY;
ALTER TABLE platform_wiki_docs_redirects ENABLE ROW LEVEL SECURITY;
ALTER TABLE platform_wiki_docs_redirects FORCE ROW LEVEL SECURITY;
ALTER TABLE platform_wiki_docs_proposals ENABLE ROW LEVEL SECURITY;
ALTER TABLE platform_wiki_docs_proposals FORCE ROW LEVEL SECURITY;
ALTER TABLE platform_wiki_docs_audit ENABLE ROW LEVEL SECURITY;
ALTER TABLE platform_wiki_docs_audit FORCE ROW LEVEL SECURITY;
CREATE POLICY platform_wiki_docs_spaces_tenant
  ON platform_wiki_docs_spaces
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
CREATE POLICY platform_wiki_docs_pages_tenant
  ON platform_wiki_docs_pages
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
CREATE POLICY platform_wiki_docs_revisions_tenant
  ON platform_wiki_docs_revisions
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
CREATE POLICY platform_wiki_docs_links_tenant
  ON platform_wiki_docs_links
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
CREATE POLICY platform_wiki_docs_redirects_tenant
  ON platform_wiki_docs_redirects
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
CREATE POLICY platform_wiki_docs_proposals_tenant
  ON platform_wiki_docs_proposals
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
CREATE POLICY platform_wiki_docs_audit_tenant
  ON platform_wiki_docs_audit
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
