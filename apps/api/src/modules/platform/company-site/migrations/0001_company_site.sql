-- Steps 901-905 company site. Chunk table names kept (no collision
-- found): company_sites, company_services, company_team_members,
-- company_contact_channels, company_page_revisions, plus
-- company_claims, company_contact_messages and company_audit for
-- the evidence-bound claims, contact inbox and audit trail in the
-- same scope. Draft and published snapshot are separate; a
-- published revision must carry publish-port and domain-port
-- references, so an unconnected port can never look published or
-- domain-bound at rest. Public team rows require consent, public
-- claims require an evidence reference, public contact channels
-- carry masked values only; no private phone/email column exists.
-- No calendar/clock column anywhere.
-- NOT applied to any live database by this change.
CREATE TABLE company_sites (
  tenant_id text NOT NULL,
  slug text NOT NULL UNIQUE
    CHECK (slug ~ '^[a-z][a-z0-9-]{2,63}$'),
  status text NOT NULL DEFAULT 'draft'
    CHECK (status IN ('draft','in_review','publish_pending',
                      'published','withdrawn')),
  review_status text NOT NULL DEFAULT 'none'
    CHECK (review_status IN ('none','in_review',
                             'changes_requested')),
  display_name_bn text NOT NULL, display_name_en text NOT NULL,
  tagline_bn text NOT NULL, tagline_en text NOT NULL,
  about_bn text NOT NULL, about_en text NOT NULL,
  founded_year integer CHECK (founded_year BETWEEN 1800 AND 2100),
  logo_file_id text, logo_size_bytes integer
    CHECK (logo_size_bytes >= 1),
  created_by text NOT NULL,
  last_edited_by text NOT NULL,
  reviewed_by text,
  revision integer NOT NULL DEFAULT 1 CHECK (revision >= 1),
  content_revision integer NOT NULL DEFAULT 1
    CHECK (content_revision >= 1),
  published_revision integer CHECK (published_revision >= 1),
  pending_revision integer CHECK (pending_revision >= 1),
  publication_status text NOT NULL DEFAULT 'not_published',
  publication_ref text,
  domain_ref text,
  published_snapshot jsonb
    CHECK (published_snapshot IS NULL
           OR jsonb_typeof(published_snapshot) = 'object'),
  PRIMARY KEY (tenant_id, slug),
  CHECK ((logo_file_id IS NULL) = (logo_size_bytes IS NULL)),
  -- Published requires both port references and the snapshot;
  -- publish_pending (never published) carries none of them.
  CHECK (published_revision IS NULL
         OR (publication_ref IS NOT NULL AND domain_ref IS NOT NULL
             AND published_snapshot IS NOT NULL)),
  CHECK (status <> 'publish_pending'
         OR (published_revision IS NULL
             AND publication_ref IS NULL AND domain_ref IS NULL)),
  CHECK (status <> 'published' OR published_revision IS NOT NULL)
);
CREATE TABLE company_services (
  tenant_id text NOT NULL,
  slug text NOT NULL,
  service_id text NOT NULL
    CHECK (service_id ~ '^[a-z][a-z0-9_-]{1,63}$'),
  title_bn text NOT NULL, title_en text NOT NULL,
  summary_bn text NOT NULL, summary_en text NOT NULL,
  body_bn text NOT NULL, body_en text NOT NULL,
  sort_order integer NOT NULL DEFAULT 0
    CHECK (sort_order BETWEEN 0 AND 10000),
  visibility text NOT NULL DEFAULT 'public'
    CHECK (visibility IN ('public','hidden')),
  PRIMARY KEY (tenant_id, slug, service_id),
  FOREIGN KEY (tenant_id, slug)
    REFERENCES company_sites (tenant_id, slug)
);
CREATE TABLE company_team_members (
  tenant_id text NOT NULL,
  slug text NOT NULL,
  member_id text NOT NULL
    CHECK (member_id ~ '^[a-z][a-z0-9_-]{1,63}$'),
  person_name_bn text NOT NULL, person_name_en text NOT NULL,
  role_title_bn text NOT NULL, role_title_en text NOT NULL,
  bio_bn text NOT NULL, bio_en text NOT NULL,
  photo_file_id text, photo_size_bytes integer
    CHECK (photo_size_bytes >= 1),
  consent_flag boolean NOT NULL DEFAULT false,
  visibility text NOT NULL DEFAULT 'hidden'
    CHECK (visibility IN ('public','hidden')),
  PRIMARY KEY (tenant_id, slug, member_id),
  FOREIGN KEY (tenant_id, slug)
    REFERENCES company_sites (tenant_id, slug),
  CHECK ((photo_file_id IS NULL) = (photo_size_bytes IS NULL)),
  -- No public profile card without recorded consent.
  CHECK (visibility <> 'public' OR consent_flag = true)
);
CREATE TABLE company_contact_channels (
  tenant_id text NOT NULL,
  slug text NOT NULL,
  channel_id text NOT NULL
    CHECK (channel_id ~ '^[a-z][a-z0-9_-]{1,63}$'),
  channel_type text NOT NULL
    CHECK (channel_type IN ('email','phone','address','messaging')),
  label_bn text NOT NULL, label_en text NOT NULL,
  value_masked text NOT NULL
    CHECK (value_masked LIKE '%*%' OR value_masked LIKE '%•%'),
  is_public boolean NOT NULL DEFAULT false,
  PRIMARY KEY (tenant_id, slug, channel_id),
  FOREIGN KEY (tenant_id, slug)
    REFERENCES company_sites (tenant_id, slug)
);
CREATE TABLE company_claims (
  tenant_id text NOT NULL,
  slug text NOT NULL,
  claim_id text NOT NULL
    CHECK (claim_id ~ '^[a-z][a-z0-9_-]{1,63}$'),
  kind text NOT NULL
    CHECK (kind IN ('achievement','certificate','customer_count',
                    'testimonial')),
  text_bn text NOT NULL, text_en text NOT NULL,
  evidence_ref text,
  visibility text NOT NULL DEFAULT 'hidden'
    CHECK (visibility IN ('public','hidden')),
  PRIMARY KEY (tenant_id, slug, claim_id),
  FOREIGN KEY (tenant_id, slug)
    REFERENCES company_sites (tenant_id, slug),
  -- No public achievement/certificate/customer/testimonial claim
  -- without an evidence reference.
  CHECK (visibility <> 'public' OR evidence_ref IS NOT NULL)
);
CREATE TABLE company_page_revisions (
  tenant_id text NOT NULL,
  slug text NOT NULL,
  revision_no integer NOT NULL CHECK (revision_no >= 1),
  snapshot_json jsonb NOT NULL
    CHECK (jsonb_typeof(snapshot_json) = 'object'),
  author_id text NOT NULL,
  note text NOT NULL,
  PRIMARY KEY (tenant_id, slug, revision_no),
  FOREIGN KEY (tenant_id, slug)
    REFERENCES company_sites (tenant_id, slug)
);
CREATE TABLE company_contact_messages (
  tenant_id text NOT NULL,
  slug text NOT NULL,
  message_id text NOT NULL,
  idempotency_key text NOT NULL,
  sender_name text NOT NULL,
  sender_email text NOT NULL,
  subject text NOT NULL,
  message text NOT NULL,
  source_ref text,
  message_status text NOT NULL DEFAULT 'stored_in_inbox'
    CHECK (message_status = 'stored_in_inbox'),
  notification_status text NOT NULL
    DEFAULT 'pending_port_unbound',
  notification_ref text,
  read_status text NOT NULL DEFAULT 'unread'
    CHECK (read_status IN ('unread','read')),
  PRIMARY KEY (tenant_id, slug, message_id),
  UNIQUE (tenant_id, slug, idempotency_key),
  FOREIGN KEY (tenant_id, slug)
    REFERENCES company_sites (tenant_id, slug),
  CHECK (notification_status <> 'notified'
         OR notification_ref IS NOT NULL)
);
CREATE INDEX company_sites_status
  ON company_sites (tenant_id, status);
CREATE TABLE company_audit (
  seq bigint PRIMARY KEY,
  tenant_id text NOT NULL, actor_id text NOT NULL, role text NOT NULL,
  action text NOT NULL, target_id text NOT NULL,
  outcome text NOT NULL DEFAULT 'ok'
);
-- Row-level security is the production boundary: rows are visible
-- only inside their own tenant (another tenant's site or draft does
-- not exist). Staff roles have no policy path into tenant rows;
-- membership role checks stay in the service. With no tenant
-- setting present, no row matches. The public snapshot read is a
-- service-level path over published rows only.
ALTER TABLE company_sites ENABLE ROW LEVEL SECURITY;
ALTER TABLE company_sites FORCE ROW LEVEL SECURITY;
ALTER TABLE company_services ENABLE ROW LEVEL SECURITY;
ALTER TABLE company_services FORCE ROW LEVEL SECURITY;
ALTER TABLE company_team_members ENABLE ROW LEVEL SECURITY;
ALTER TABLE company_team_members FORCE ROW LEVEL SECURITY;
ALTER TABLE company_contact_channels ENABLE ROW LEVEL SECURITY;
ALTER TABLE company_contact_channels FORCE ROW LEVEL SECURITY;
ALTER TABLE company_claims ENABLE ROW LEVEL SECURITY;
ALTER TABLE company_claims FORCE ROW LEVEL SECURITY;
ALTER TABLE company_page_revisions ENABLE ROW LEVEL SECURITY;
ALTER TABLE company_page_revisions FORCE ROW LEVEL SECURITY;
ALTER TABLE company_contact_messages ENABLE ROW LEVEL SECURITY;
ALTER TABLE company_contact_messages FORCE ROW LEVEL SECURITY;
ALTER TABLE company_audit ENABLE ROW LEVEL SECURITY;
ALTER TABLE company_audit FORCE ROW LEVEL SECURITY;
CREATE POLICY company_sites_tenant ON company_sites
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
CREATE POLICY company_services_tenant ON company_services
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
CREATE POLICY company_team_members_tenant ON company_team_members
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
CREATE POLICY company_contact_channels_tenant
  ON company_contact_channels
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
CREATE POLICY company_claims_tenant ON company_claims
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
CREATE POLICY company_page_revisions_tenant
  ON company_page_revisions
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
CREATE POLICY company_contact_messages_tenant
  ON company_contact_messages
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
CREATE POLICY company_audit_tenant ON company_audit
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
