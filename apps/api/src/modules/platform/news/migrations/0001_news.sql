-- Steps 886-890 news. Prefixed names avoid collisions with other
-- modules (chunk names news_articles/news_revisions/news_corrections/
-- news_sources/news_sections map onto these). The tenant's own digital
-- news site: reporter draft, editorial source verification and
-- approval (never the author or last editor), publish only with a
-- publication reference from the bound publish port; publish_pending
-- carries none, so an unconnected port can never look published at
-- rest. Corrections are append-only rows beside the article; the
-- published body is never silently rewritten. No reader/view count
-- column exists anywhere: reader counts are not measured and never
-- invented. Source rows store public attribution only -- no contact,
-- phone, address or confidential-source identity columns. No date/time
-- column anywhere. NOT applied to any live database by this change.
CREATE TABLE platform_news_sections (
  tenant_id text NOT NULL,
  section_key text NOT NULL CHECK (section_key ~ '^[a-z][a-z0-9-]{2,63}$'),
  status text NOT NULL DEFAULT 'active'
    CHECK (status IN ('active','retired','withdrawn')),
  title_bn text NOT NULL, title_en text NOT NULL,
  description_bn text NOT NULL, description_en text NOT NULL,
  created_by text NOT NULL,
  revision integer NOT NULL DEFAULT 1 CHECK (revision >= 1),
  PRIMARY KEY (tenant_id, section_key)
);
CREATE TABLE platform_news_articles (
  tenant_id text NOT NULL,
  article_id text NOT NULL CHECK (article_id ~ '^[a-z][a-z0-9-]{2,63}$'),
  section_key text NOT NULL,
  status text NOT NULL DEFAULT 'draft'
    CHECK (status IN ('draft','in_review','changes_requested',
                      'approved','publish_pending','published',
                      'withdrawn')),
  headline_bn text, headline_en text,
  summary_bn text, summary_en text,
  body_bn text, body_en text,
  audience_class text NOT NULL DEFAULT 'general'
    CHECK (audience_class IN ('general','teen','child_directed',
                              'adult_only')),
  sensitivity text NOT NULL DEFAULT 'standard'
    CHECK (sensitivity IN ('standard','sensitive')),
  origin text NOT NULL DEFAULT 'own_reporting'
    CHECK (origin IN ('own_reporting','agency',
                      'other_media_rewrite','press_release')),
  minor_involved boolean NOT NULL DEFAULT false,
  minor_identification text NOT NULL DEFAULT 'none'
    CHECK (minor_identification IN ('none','named','photo',
                                    'location','contact')),
  safeguarding_note_bn text, safeguarding_note_en text,
  media_ref text, media_alt_bn text, media_alt_en text,
  author_id text NOT NULL,
  last_edited_by text NOT NULL,
  approved_by text,
  approved_hash text,
  publication_status text NOT NULL DEFAULT 'not_published',
  publication_ref text,
  withdraw_reason text,
  revision integer NOT NULL DEFAULT 1 CHECK (revision >= 1),
  PRIMARY KEY (tenant_id, article_id),
  FOREIGN KEY (tenant_id, section_key)
    REFERENCES platform_news_sections (tenant_id, section_key),
  -- Child safety bound in the schema: minor-involved or child/teen
  -- class rows carry safeguarding notes, never identify the minor and
  -- never carry a media reference.
  CHECK (NOT (minor_involved
              OR audience_class IN ('child_directed','teen'))
         OR (safeguarding_note_bn IS NOT NULL
             AND safeguarding_note_en IS NOT NULL
             AND minor_identification = 'none'
             AND media_ref IS NULL)),
  -- Approval and publishing are separate from authorship: approver is
  -- never the author or the last editor, and a published article must
  -- carry the publish port's reference and a complete bilingual body.
  CHECK (approved_by IS NULL
         OR (approved_by <> author_id
             AND approved_by <> last_edited_by)),
  CHECK (status NOT IN ('approved','publish_pending','published')
         OR (approved_by IS NOT NULL AND approved_hash IS NOT NULL
             AND headline_bn IS NOT NULL AND headline_en IS NOT NULL
             AND body_bn IS NOT NULL AND body_en IS NOT NULL)),
  CHECK (status <> 'published' OR publication_ref IS NOT NULL),
  CHECK (status <> 'publish_pending' OR publication_ref IS NULL)
);
CREATE INDEX platform_news_articles_section
  ON platform_news_articles (tenant_id, section_key, status);
CREATE TABLE platform_news_sources (
  tenant_id text NOT NULL,
  article_id text NOT NULL,
  source_key text NOT NULL CHECK (source_key ~ '^[a-z][a-z0-9-]{2,63}$'),
  kind text NOT NULL
    CHECK (kind IN ('primary_document','official_statement',
                    'eyewitness','expert','interview','data',
                    'agency_wire','other_media','confidential')),
  label_bn text NOT NULL, label_en text NOT NULL,
  reference text,
  verification text NOT NULL DEFAULT 'unverified'
    CHECK (verification IN ('unverified','verified','disputed')),
  verified_by text,
  verification_note text,
  PRIMARY KEY (tenant_id, article_id, source_key),
  FOREIGN KEY (tenant_id, article_id)
    REFERENCES platform_news_articles (tenant_id, article_id),
  -- A confidential source stores no identifying reference at all;
  -- every other kind must cite one. Verification is editorial, so a
  -- verified/disputed row names its verifier.
  CHECK (kind <> 'confidential' OR reference IS NULL),
  CHECK (kind = 'confidential' OR reference IS NOT NULL),
  CHECK (verification = 'unverified' OR verified_by IS NOT NULL)
);
CREATE TABLE platform_news_revisions (
  tenant_id text NOT NULL,
  article_id text NOT NULL,
  revision integer NOT NULL CHECK (revision >= 1),
  edited_by text NOT NULL,
  status text NOT NULL,
  PRIMARY KEY (tenant_id, article_id, revision),
  FOREIGN KEY (tenant_id, article_id)
    REFERENCES platform_news_articles (tenant_id, article_id)
);
CREATE TABLE platform_news_corrections (
  tenant_id text NOT NULL,
  article_id text NOT NULL,
  seq integer NOT NULL CHECK (seq >= 1),
  correction_bn text NOT NULL, correction_en text NOT NULL,
  reason text NOT NULL,
  corrected_by text NOT NULL,
  corrected_by_role text NOT NULL,
  PRIMARY KEY (tenant_id, article_id, seq),
  FOREIGN KEY (tenant_id, article_id)
    REFERENCES platform_news_articles (tenant_id, article_id)
);
CREATE TABLE platform_news_audit (
  seq bigint PRIMARY KEY,
  tenant_id text NOT NULL, actor_id text NOT NULL, role text NOT NULL,
  action text NOT NULL, target_id text NOT NULL,
  outcome text NOT NULL DEFAULT 'ok'
);
-- Row-level security is the production boundary: rows are visible
-- only inside their own tenant (another tenant's draft or source does
-- not exist). Staff roles have no policy path into tenant rows;
-- membership role checks stay in the service. With no tenant setting
-- present, no row matches.
ALTER TABLE platform_news_sections ENABLE ROW LEVEL SECURITY;
ALTER TABLE platform_news_sections FORCE ROW LEVEL SECURITY;
ALTER TABLE platform_news_articles ENABLE ROW LEVEL SECURITY;
ALTER TABLE platform_news_articles FORCE ROW LEVEL SECURITY;
ALTER TABLE platform_news_sources ENABLE ROW LEVEL SECURITY;
ALTER TABLE platform_news_sources FORCE ROW LEVEL SECURITY;
ALTER TABLE platform_news_revisions ENABLE ROW LEVEL SECURITY;
ALTER TABLE platform_news_revisions FORCE ROW LEVEL SECURITY;
ALTER TABLE platform_news_corrections ENABLE ROW LEVEL SECURITY;
ALTER TABLE platform_news_corrections FORCE ROW LEVEL SECURITY;
ALTER TABLE platform_news_audit ENABLE ROW LEVEL SECURITY;
ALTER TABLE platform_news_audit FORCE ROW LEVEL SECURITY;
CREATE POLICY platform_news_sections_tenant ON platform_news_sections
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
CREATE POLICY platform_news_articles_tenant ON platform_news_articles
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
CREATE POLICY platform_news_sources_tenant ON platform_news_sources
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
CREATE POLICY platform_news_revisions_tenant ON platform_news_revisions
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
CREATE POLICY platform_news_corrections_tenant
  ON platform_news_corrections
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
CREATE POLICY platform_news_audit_tenant ON platform_news_audit
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
