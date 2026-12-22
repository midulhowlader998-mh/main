-- Steps 896-900 landing page. Prefixed names avoid collisions with
-- other modules (chunk names landing_pages/landing_variants/
-- landing_events/landing_leads map onto these). One digital offer
-- page: message, sourced claims and a call to action, measured by
-- raw recorded counts only. There is no testimonial/logo column, no
-- conversion-rate column and no password/card column anywhere; a
-- published version requires the publish port's reference and a
-- reviewer different from the author, publish_pending carries none,
-- and a lead is 'sent' only with the lead port's delivery reference
-- (otherwise not_sent). Consent is required at rest; child-directed
-- pages are never public and never collect leads. No calendar/clock
-- column anywhere. NOT applied to any live database by this change.
CREATE TABLE platform_landing_pages (
  tenant_id text NOT NULL,
  slug text NOT NULL CHECK (slug ~ '^[a-z][a-z0-9-]{2,63}$'),
  status text NOT NULL DEFAULT 'draft'
    CHECK (status IN ('draft','publish_pending','published',
                      'withdrawn')),
  review_status text NOT NULL DEFAULT 'none'
    CHECK (review_status IN ('none','in_review','changes_requested')),
  title_bn text NOT NULL, title_en text NOT NULL,
  offer_bn text NOT NULL, offer_en text NOT NULL,
  audience_class text NOT NULL
    CHECK (audience_class IN ('general','teen','child_directed',
                              'adult_only')),
  access_class text NOT NULL DEFAULT 'public'
    CHECK (access_class IN ('public','members','entitled')),
  lead_collection boolean NOT NULL DEFAULT false,
  lead_purpose_bn text, lead_purpose_en text,
  cta_kind text NOT NULL
    CHECK (cta_kind IN ('internal_page','lead_form','signup')),
  cta_target_slug text
    CHECK (cta_target_slug ~ '^[a-z][a-z0-9-]{2,63}$'),
  claims jsonb NOT NULL DEFAULT '[]'::jsonb
    CHECK (jsonb_typeof(claims) = 'array'),
  safeguarding_note_bn text, safeguarding_note_en text,
  author_id text NOT NULL,
  last_edited_by text NOT NULL,
  reviewed_by text,
  current_version integer NOT NULL DEFAULT 1
    CHECK (current_version >= 1),
  published_version integer CHECK (published_version >= 1),
  pending_version integer CHECK (pending_version >= 1),
  publication_status text NOT NULL DEFAULT 'not_published',
  publication_ref text,
  revision integer NOT NULL DEFAULT 1 CHECK (revision >= 1),
  PRIMARY KEY (tenant_id, slug),
  CHECK (audience_class <> 'child_directed'
         OR access_class <> 'public'),
  CHECK (audience_class <> 'child_directed'
         OR lead_collection = false),
  CHECK (audience_class <> 'adult_only'
         OR access_class = 'entitled'),
  CHECK (audience_class NOT IN ('child_directed','teen')
         OR (safeguarding_note_bn IS NOT NULL
             AND safeguarding_note_en IS NOT NULL)),
  -- Lead collection requires the stated purpose in both languages.
  CHECK (lead_collection = false
         OR (lead_purpose_bn IS NOT NULL
             AND lead_purpose_en IS NOT NULL)),
  CHECK (cta_kind <> 'internal_page' OR cta_target_slug IS NOT NULL),
  CHECK (cta_kind = 'internal_page' OR cta_target_slug IS NULL),
  CHECK (cta_kind <> 'lead_form' OR lead_collection = true),
  -- A published version must carry the publish port's reference and
  -- a reviewer different from the author; pending never does.
  CHECK (published_version IS NULL
         OR (publication_ref IS NOT NULL
             AND reviewed_by IS NOT NULL
             AND reviewed_by <> author_id)),
  CHECK (status <> 'publish_pending'
         OR (published_version IS NULL AND publication_ref IS NULL)),
  CHECK (status <> 'published' OR published_version IS NOT NULL)
);
CREATE TABLE platform_landing_variants (
  tenant_id text NOT NULL,
  slug text NOT NULL,
  version integer NOT NULL CHECK (version >= 1),
  variant_id text NOT NULL
    CHECK (variant_id ~ '^[a-z][a-z0-9_-]{1,63}$'),
  headline_bn text NOT NULL, headline_en text NOT NULL,
  message_bn text NOT NULL, message_en text NOT NULL,
  cta_label_bn text NOT NULL, cta_label_en text NOT NULL,
  PRIMARY KEY (tenant_id, slug, version, variant_id),
  FOREIGN KEY (tenant_id, slug)
    REFERENCES platform_landing_pages (tenant_id, slug)
);
CREATE TABLE platform_landing_events (
  tenant_id text NOT NULL,
  slug text NOT NULL,
  event_id text NOT NULL
    CHECK (event_id ~ '^[a-z][a-z0-9_-]{1,63}$'),
  event_type text NOT NULL CHECK (event_type IN ('view','cta_click')),
  variant_id text NOT NULL,
  actor_id text NOT NULL,
  version integer NOT NULL CHECK (version >= 1),
  PRIMARY KEY (tenant_id, slug, event_id),
  FOREIGN KEY (tenant_id, slug)
    REFERENCES platform_landing_pages (tenant_id, slug)
);
CREATE TABLE platform_landing_leads (
  tenant_id text NOT NULL,
  slug text NOT NULL,
  lead_id text NOT NULL
    CHECK (lead_id ~ '^[a-z][a-z0-9_-]{1,63}$'),
  variant_id text NOT NULL,
  lead_name text NOT NULL,
  contact_kind text NOT NULL CHECK (contact_kind IN ('email','phone')),
  contact text NOT NULL,
  message text,
  consent boolean NOT NULL CHECK (consent = true),
  guardian_consent boolean NOT NULL DEFAULT false,
  actor_id text NOT NULL,
  version integer NOT NULL CHECK (version >= 1),
  delivery_status text NOT NULL DEFAULT 'not_sent'
    CHECK (delivery_status IN ('not_sent','sent')),
  delivery_ref text,
  PRIMARY KEY (tenant_id, slug, lead_id),
  FOREIGN KEY (tenant_id, slug)
    REFERENCES platform_landing_pages (tenant_id, slug),
  -- Sent only with the lead port's reference; not_sent never has one.
  CHECK (delivery_status <> 'sent' OR delivery_ref IS NOT NULL),
  CHECK (delivery_status <> 'not_sent' OR delivery_ref IS NULL)
);
CREATE TABLE platform_landing_audit (
  tenant_id text NOT NULL,
  seq integer NOT NULL CHECK (seq >= 1),
  actor_id text NOT NULL, role text NOT NULL,
  action text NOT NULL, target_id text NOT NULL,
  outcome text NOT NULL DEFAULT 'ok',
  PRIMARY KEY (tenant_id, seq)
);
-- Row-level security is the production boundary: rows are visible
-- only inside their own tenant (another tenant's page, events or
-- leads do not exist). Staff roles have no policy path into tenant
-- rows; membership role checks stay in the service. With no tenant
-- setting present, no row matches.
ALTER TABLE platform_landing_pages ENABLE ROW LEVEL SECURITY;
ALTER TABLE platform_landing_pages FORCE ROW LEVEL SECURITY;
ALTER TABLE platform_landing_variants ENABLE ROW LEVEL SECURITY;
ALTER TABLE platform_landing_variants FORCE ROW LEVEL SECURITY;
ALTER TABLE platform_landing_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE platform_landing_events FORCE ROW LEVEL SECURITY;
ALTER TABLE platform_landing_leads ENABLE ROW LEVEL SECURITY;
ALTER TABLE platform_landing_leads FORCE ROW LEVEL SECURITY;
ALTER TABLE platform_landing_audit ENABLE ROW LEVEL SECURITY;
ALTER TABLE platform_landing_audit FORCE ROW LEVEL SECURITY;
CREATE POLICY platform_landing_pages_tenant
  ON platform_landing_pages
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
CREATE POLICY platform_landing_variants_tenant
  ON platform_landing_variants
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
CREATE POLICY platform_landing_events_tenant
  ON platform_landing_events
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
CREATE POLICY platform_landing_leads_tenant
  ON platform_landing_leads
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
CREATE POLICY platform_landing_audit_tenant
  ON platform_landing_audit
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
