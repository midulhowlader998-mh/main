-- Steps 881-885 blog. Prefixed names avoid collisions with other
-- modules (chunk names blog_posts/blog_revisions/blog_authors/
-- blog_comments/blog_subscriptions map onto these). Own-site
-- writing only: no social feed, no follow wall, no importing
-- others' writing; originality attestation is a column check.
-- No popularity column anywhere; listing order is the
-- seq column (chronological); no clock column anywhere.
-- Published requires a publication reference from the bound
-- publish port and a reviewer different from the author;
-- publish_pending carries none, so an unconnected port can never
-- look published at rest. Approved comments likewise require a
-- moderation reference and a moderator different from the
-- commenter; moderation_pending carries none. Child-directed
-- posts are never public and never take comments. NOT applied to
-- any live database by this change.
CREATE TABLE platform_blog_authors (
  tenant_id text NOT NULL,
  author_id text NOT NULL,
  status text NOT NULL DEFAULT 'active'
    CHECK (status IN ('active','withdrawn')),
  display_name_bn text NOT NULL, display_name_en text NOT NULL,
  bio_bn text, bio_en text,
  revision integer NOT NULL DEFAULT 1 CHECK (revision >= 1),
  PRIMARY KEY (tenant_id, author_id)
);
CREATE TABLE platform_blog_posts (
  tenant_id text NOT NULL,
  slug text NOT NULL CHECK (slug ~ '^[a-z][a-z0-9-]{2,127}$'),
  seq bigint NOT NULL CHECK (seq >= 1),
  status text NOT NULL DEFAULT 'draft'
    CHECK (status IN ('draft','in_review','changes_requested',
                      'publish_pending','published','withdrawn')),
  author_id text NOT NULL,
  reviewed_by text,
  title_bn text NOT NULL, title_en text NOT NULL,
  body_bn text NOT NULL, body_en text NOT NULL,
  excerpt_bn text, excerpt_en text,
  category_keys jsonb NOT NULL DEFAULT '[]'::jsonb
    CHECK (jsonb_typeof(category_keys) = 'array'),
  tag_keys jsonb NOT NULL DEFAULT '[]'::jsonb
    CHECK (jsonb_typeof(tag_keys) = 'array'),
  cover_ref text,
  audience_class text NOT NULL DEFAULT 'general'
    CHECK (audience_class IN ('general','teen','child_directed',
                              'adult_only')),
  access_class text NOT NULL DEFAULT 'public'
    CHECK (access_class IN ('public','members','entitled')),
  publish_rule text NOT NULL DEFAULT 'review_required'
    CHECK (publish_rule IN ('review_required','editor_direct')),
  safeguarding_note_bn text, safeguarding_note_en text,
  comments_enabled boolean NOT NULL DEFAULT true,
  original_work boolean NOT NULL CHECK (original_work = true),
  content_hash text NOT NULL,
  publication_status text NOT NULL DEFAULT 'not_published',
  publication_ref text,
  revision integer NOT NULL DEFAULT 1 CHECK (revision >= 1),
  PRIMARY KEY (tenant_id, slug),
  UNIQUE (tenant_id, content_hash),
  FOREIGN KEY (tenant_id, author_id)
    REFERENCES platform_blog_authors (tenant_id, author_id),
  CHECK (audience_class <> 'child_directed'
         OR (access_class <> 'public'
             AND comments_enabled = false
             AND cover_ref IS NULL)),
  CHECK (audience_class = 'general'
         OR publish_rule = 'review_required'),
  CHECK (audience_class <> 'adult_only'
         OR access_class = 'entitled'),
  CHECK (audience_class NOT IN ('child_directed','teen')
         OR (safeguarding_note_bn IS NOT NULL
             AND safeguarding_note_en IS NOT NULL)),
  -- Publishing permission is separate from author permission, and a
  -- published post must carry the publish port's reference.
  CHECK (status <> 'published'
         OR (publication_ref IS NOT NULL
             AND reviewed_by IS NOT NULL
             AND reviewed_by <> author_id)),
  CHECK (status <> 'publish_pending' OR publication_ref IS NULL)
);
CREATE INDEX platform_blog_posts_order
  ON platform_blog_posts (tenant_id, status, seq);
CREATE TABLE platform_blog_revisions (
  tenant_id text NOT NULL,
  slug text NOT NULL,
  revision integer NOT NULL CHECK (revision >= 1),
  edited_by text NOT NULL,
  title_bn text NOT NULL, body_bn text NOT NULL,
  PRIMARY KEY (tenant_id, slug, revision),
  FOREIGN KEY (tenant_id, slug)
    REFERENCES platform_blog_posts (tenant_id, slug)
);
CREATE TABLE platform_blog_comments (
  tenant_id text NOT NULL,
  slug text NOT NULL,
  comment_id text NOT NULL,
  seq bigint NOT NULL CHECK (seq >= 1),
  status text NOT NULL DEFAULT 'pending_moderation'
    CHECK (status IN ('pending_moderation','moderation_pending',
                      'approved','rejected','spam','withdrawn')),
  commenter_id text NOT NULL,
  body text NOT NULL,
  moderated_by text,
  moderation_status text NOT NULL DEFAULT 'awaiting_moderation',
  moderation_ref text,
  revision integer NOT NULL DEFAULT 1 CHECK (revision >= 1),
  PRIMARY KEY (tenant_id, slug, comment_id),
  FOREIGN KEY (tenant_id, slug)
    REFERENCES platform_blog_posts (tenant_id, slug),
  -- Moderation is separate from commenting, and an approved
  -- comment must carry the moderation port's reference.
  CHECK (status <> 'approved'
         OR (moderation_ref IS NOT NULL
             AND moderated_by IS NOT NULL
             AND moderated_by <> commenter_id)),
  CHECK (status <> 'moderation_pending' OR moderation_ref IS NULL)
);
CREATE INDEX platform_blog_comments_post
  ON platform_blog_comments (tenant_id, slug, status, seq);
CREATE TABLE platform_blog_subscriptions (
  tenant_id text NOT NULL,
  actor_id text NOT NULL,
  status text NOT NULL DEFAULT 'active'
    CHECK (status IN ('active','unsubscribed')),
  delivery_status text NOT NULL DEFAULT 'pending_unwired'
    CHECK (delivery_status = 'pending_unwired'),
  revision integer NOT NULL DEFAULT 1 CHECK (revision >= 1),
  PRIMARY KEY (tenant_id, actor_id)
);
CREATE TABLE platform_blog_audit (
  seq bigint PRIMARY KEY,
  tenant_id text NOT NULL, actor_id text NOT NULL, role text NOT NULL,
  action text NOT NULL, target_id text NOT NULL,
  outcome text NOT NULL DEFAULT 'ok'
);
-- Row-level security is the production boundary: rows are visible
-- only inside their own tenant (another tenant's draft or comment
-- does not exist). Staff roles have no policy path into tenant
-- rows; membership role checks stay in the service. With no tenant
-- setting present, no row matches.
ALTER TABLE platform_blog_authors ENABLE ROW LEVEL SECURITY;
ALTER TABLE platform_blog_authors FORCE ROW LEVEL SECURITY;
ALTER TABLE platform_blog_posts ENABLE ROW LEVEL SECURITY;
ALTER TABLE platform_blog_posts FORCE ROW LEVEL SECURITY;
ALTER TABLE platform_blog_revisions ENABLE ROW LEVEL SECURITY;
ALTER TABLE platform_blog_revisions FORCE ROW LEVEL SECURITY;
ALTER TABLE platform_blog_comments ENABLE ROW LEVEL SECURITY;
ALTER TABLE platform_blog_comments FORCE ROW LEVEL SECURITY;
ALTER TABLE platform_blog_subscriptions ENABLE ROW LEVEL SECURITY;
ALTER TABLE platform_blog_subscriptions FORCE ROW LEVEL SECURITY;
ALTER TABLE platform_blog_audit ENABLE ROW LEVEL SECURITY;
ALTER TABLE platform_blog_audit FORCE ROW LEVEL SECURITY;
CREATE POLICY platform_blog_authors_tenant ON platform_blog_authors
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
CREATE POLICY platform_blog_posts_tenant ON platform_blog_posts
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
CREATE POLICY platform_blog_revisions_tenant
  ON platform_blog_revisions
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
CREATE POLICY platform_blog_comments_tenant ON platform_blog_comments
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
CREATE POLICY platform_blog_subscriptions_tenant
  ON platform_blog_subscriptions
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
CREATE POLICY platform_blog_audit_tenant ON platform_blog_audit
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
