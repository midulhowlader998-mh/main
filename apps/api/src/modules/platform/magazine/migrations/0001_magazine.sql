-- Steps 891-895 magazine. Prefixed names avoid collisions with other
-- modules (chunk names magazine_issues/magazine_sections/
-- magazine_articles/magazine_contributors map onto these). A digital
-- magazine arranged by issue and section: editor arranges, authors
-- submit their own articles, cover and contributor credits are bound,
-- publish only with a publication reference from the bound publish
-- port; publish_pending carries none, so an unconnected port can
-- never look published at rest. Archived back issues keep their
-- reference and stay readable; corrections are append-only rows
-- beside the issue, the published body is never silently rewritten.
-- No reader/view/sales count column exists anywhere: reader and
-- sales counts are not measured and never invented, and there is no
-- print-distribution column. Contributor rows store public credit
-- only -- no contact, phone, email or address columns. No date/time
-- column anywhere. NOT applied to any live database by this change.
CREATE TABLE platform_magazine_issues (
  tenant_id text NOT NULL,
  issue_key text NOT NULL CHECK (issue_key ~ '^[a-z][a-z0-9-]{2,63}$'),
  issue_number integer NOT NULL CHECK (issue_number >= 1),
  status text NOT NULL DEFAULT 'draft'
    CHECK (status IN ('draft','in_review','changes_requested',
                      'approved','publish_pending','published',
                      'archived','withdrawn')),
  title_bn text NOT NULL, title_en text NOT NULL,
  subtitle_bn text, subtitle_en text,
  cover_ref text, cover_alt_bn text, cover_alt_en text,
  cover_minor_depicted boolean NOT NULL DEFAULT false,
  audience_class text NOT NULL DEFAULT 'general'
    CHECK (audience_class IN ('general','teen','child_directed',
                              'adult_only')),
  access_class text NOT NULL DEFAULT 'public'
    CHECK (access_class IN ('public','members','entitled')),
  safeguarding_note_bn text, safeguarding_note_en text,
  created_by text NOT NULL,
  last_edited_by text NOT NULL,
  approved_by text,
  approved_hash text,
  publication_status text NOT NULL DEFAULT 'not_published',
  publication_ref text,
  withdraw_reason text,
  revision integer NOT NULL DEFAULT 1 CHECK (revision >= 1),
  PRIMARY KEY (tenant_id, issue_key),
  UNIQUE (tenant_id, issue_number),
  -- Child safety bound in the schema: child/teen class rows carry
  -- safeguarding notes, a child-directed issue is never public, an
  -- adult-only issue is always entitled, and no cover depicts a
  -- minor.
  CHECK (cover_minor_depicted = false),
  CHECK (audience_class <> 'child_directed'
         OR access_class <> 'public'),
  CHECK (audience_class <> 'adult_only'
         OR access_class = 'entitled'),
  CHECK (audience_class NOT IN ('child_directed','teen')
         OR (safeguarding_note_bn IS NOT NULL
             AND safeguarding_note_en IS NOT NULL)),
  CHECK (cover_ref IS NULL
         OR (cover_alt_bn IS NOT NULL AND cover_alt_en IS NOT NULL)),
  -- Approval and publishing are separate from creation: the approver
  -- is never the creator or the last editor, and a published or
  -- archived issue must carry the publish port's reference and a
  -- cover; publish_pending carries no reference.
  CHECK (approved_by IS NULL
         OR (approved_by <> created_by
             AND approved_by <> last_edited_by)),
  CHECK (status NOT IN ('approved','publish_pending','published',
                        'archived')
         OR (approved_by IS NOT NULL AND approved_hash IS NOT NULL
             AND cover_ref IS NOT NULL)),
  CHECK (status NOT IN ('published','archived')
         OR publication_ref IS NOT NULL),
  CHECK (status <> 'publish_pending' OR publication_ref IS NULL)
);
CREATE TABLE platform_magazine_sections (
  tenant_id text NOT NULL,
  issue_key text NOT NULL,
  section_key text NOT NULL
    CHECK (section_key ~ '^[a-z][a-z0-9-]{2,63}$'),
  position integer NOT NULL CHECK (position >= 1),
  title_bn text NOT NULL, title_en text NOT NULL,
  description_bn text, description_en text,
  editor_id text,
  PRIMARY KEY (tenant_id, issue_key, section_key),
  UNIQUE (tenant_id, issue_key, position),
  FOREIGN KEY (tenant_id, issue_key)
    REFERENCES platform_magazine_issues (tenant_id, issue_key)
);
CREATE TABLE platform_magazine_articles (
  tenant_id text NOT NULL,
  article_key text NOT NULL
    CHECK (article_key ~ '^[a-z][a-z0-9-]{2,63}$'),
  issue_key text NOT NULL,
  section_key text NOT NULL,
  position integer NOT NULL CHECK (position >= 1),
  title_bn text NOT NULL, title_en text NOT NULL,
  summary_bn text, summary_en text,
  body_bn text, body_en text,
  origin text NOT NULL DEFAULT 'own_work'
    CHECK (origin IN ('own_work','commissioned','public_domain')),
  rights_note_bn text, rights_note_en text,
  minor_involved boolean NOT NULL DEFAULT false,
  minor_identification text NOT NULL DEFAULT 'none'
    CHECK (minor_identification IN ('none','named','photo',
                                    'location','contact')),
  safeguarding_note_bn text, safeguarding_note_en text,
  media_ref text, media_alt_bn text, media_alt_en text,
  author_id text NOT NULL,
  last_edited_by text NOT NULL,
  PRIMARY KEY (tenant_id, article_key),
  -- One article sits in exactly one section of one issue: the
  -- tenant-wide article key plus the composite section reference
  -- make the same article in two sections unrepresentable.
  UNIQUE (tenant_id, issue_key, section_key, position),
  UNIQUE (tenant_id, issue_key, article_key),
  FOREIGN KEY (tenant_id, issue_key, section_key)
    REFERENCES platform_magazine_sections
      (tenant_id, issue_key, section_key),
  CHECK (origin <> 'public_domain'
         OR (rights_note_bn IS NOT NULL
             AND rights_note_en IS NOT NULL)),
  -- Minor-involved articles carry safeguarding notes, never
  -- identify the minor and never carry a media reference.
  CHECK (NOT minor_involved
         OR (safeguarding_note_bn IS NOT NULL
             AND safeguarding_note_en IS NOT NULL
             AND minor_identification = 'none'
             AND media_ref IS NULL)),
  CHECK (media_ref IS NULL
         OR (media_alt_bn IS NOT NULL AND media_alt_en IS NOT NULL))
);
CREATE INDEX platform_magazine_articles_issue
  ON platform_magazine_articles (tenant_id, issue_key, section_key);
CREATE TABLE platform_magazine_contributors (
  tenant_id text NOT NULL,
  issue_key text NOT NULL,
  contributor_key text NOT NULL
    CHECK (contributor_key ~ '^[a-z][a-z0-9-]{2,63}$'),
  name_bn text NOT NULL, name_en text NOT NULL,
  credit_role text NOT NULL
    CHECK (credit_role IN ('writer','photographer','illustrator',
                           'translator','editor')),
  article_key text,
  consent_confirmed boolean NOT NULL DEFAULT false,
  is_minor boolean NOT NULL DEFAULT false,
  safeguarding_note_bn text, safeguarding_note_en text,
  PRIMARY KEY (tenant_id, issue_key, contributor_key),
  FOREIGN KEY (tenant_id, issue_key)
    REFERENCES platform_magazine_issues (tenant_id, issue_key),
  FOREIGN KEY (tenant_id, issue_key, article_key)
    REFERENCES platform_magazine_articles
      (tenant_id, issue_key, article_key),
  -- A credit exists only with confirmed consent; a minor
  -- contributor carries safeguarding notes (the service withholds
  -- the name from readers).
  CHECK (consent_confirmed = true),
  CHECK (NOT is_minor
         OR (safeguarding_note_bn IS NOT NULL
             AND safeguarding_note_en IS NOT NULL))
);
CREATE TABLE platform_magazine_corrections (
  tenant_id text NOT NULL,
  issue_key text NOT NULL,
  seq integer NOT NULL CHECK (seq >= 1),
  article_key text,
  correction_bn text NOT NULL, correction_en text NOT NULL,
  reason text NOT NULL,
  corrected_by text NOT NULL,
  corrected_by_role text NOT NULL,
  PRIMARY KEY (tenant_id, issue_key, seq),
  FOREIGN KEY (tenant_id, issue_key)
    REFERENCES platform_magazine_issues (tenant_id, issue_key),
  FOREIGN KEY (tenant_id, issue_key, article_key)
    REFERENCES platform_magazine_articles
      (tenant_id, issue_key, article_key)
);
CREATE TABLE platform_magazine_revisions (
  tenant_id text NOT NULL,
  issue_key text NOT NULL,
  revision integer NOT NULL CHECK (revision >= 1),
  edited_by text NOT NULL,
  status text NOT NULL,
  PRIMARY KEY (tenant_id, issue_key, revision),
  FOREIGN KEY (tenant_id, issue_key)
    REFERENCES platform_magazine_issues (tenant_id, issue_key)
);
CREATE TABLE platform_magazine_audit (
  seq bigint PRIMARY KEY,
  tenant_id text NOT NULL, actor_id text NOT NULL, role text NOT NULL,
  action text NOT NULL, target_id text NOT NULL,
  outcome text NOT NULL DEFAULT 'ok'
);
-- Row-level security is the production boundary: rows are visible
-- only inside their own tenant (another tenant's draft issue does
-- not exist). Staff roles have no policy path into tenant rows;
-- membership role checks stay in the service. With no tenant setting
-- present, no row matches.
ALTER TABLE platform_magazine_issues ENABLE ROW LEVEL SECURITY;
ALTER TABLE platform_magazine_issues FORCE ROW LEVEL SECURITY;
ALTER TABLE platform_magazine_sections ENABLE ROW LEVEL SECURITY;
ALTER TABLE platform_magazine_sections FORCE ROW LEVEL SECURITY;
ALTER TABLE platform_magazine_articles ENABLE ROW LEVEL SECURITY;
ALTER TABLE platform_magazine_articles FORCE ROW LEVEL SECURITY;
ALTER TABLE platform_magazine_contributors ENABLE ROW LEVEL SECURITY;
ALTER TABLE platform_magazine_contributors FORCE ROW LEVEL SECURITY;
ALTER TABLE platform_magazine_corrections ENABLE ROW LEVEL SECURITY;
ALTER TABLE platform_magazine_corrections FORCE ROW LEVEL SECURITY;
ALTER TABLE platform_magazine_revisions ENABLE ROW LEVEL SECURITY;
ALTER TABLE platform_magazine_revisions FORCE ROW LEVEL SECURITY;
ALTER TABLE platform_magazine_audit ENABLE ROW LEVEL SECURITY;
ALTER TABLE platform_magazine_audit FORCE ROW LEVEL SECURITY;
CREATE POLICY platform_magazine_issues_tenant
  ON platform_magazine_issues
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
CREATE POLICY platform_magazine_sections_tenant
  ON platform_magazine_sections
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
CREATE POLICY platform_magazine_articles_tenant
  ON platform_magazine_articles
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
CREATE POLICY platform_magazine_contributors_tenant
  ON platform_magazine_contributors
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
CREATE POLICY platform_magazine_corrections_tenant
  ON platform_magazine_corrections
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
CREATE POLICY platform_magazine_revisions_tenant
  ON platform_magazine_revisions
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
CREATE POLICY platform_magazine_audit_tenant
  ON platform_magazine_audit
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
