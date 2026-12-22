-- Steps 786-790 legal pages. Prefixed names avoid collisions with
-- other modules. Content is plain-text jsonb only: there is no column
-- for scripts, raw HTML, external links, an effective/backdated date,
-- a lawyer-review claim or a legal-advice claim, so a version cannot
-- carry them at rest. The service validates bilingual completeness;
-- the CHECKs below keep the publish gate honest even for a buggy
-- caller: published (or superseded/withdrawn) implies an independent
-- reviewer approved it, the gate passed and a content hash exists.
-- Acceptance rows are append-only records of an account's own
-- decision on one exact version; they do not prove identity or
-- guardian consent. NOT applied to any live database by this change.
CREATE TABLE legal_pages_versions (
  slug text NOT NULL
    CHECK (slug IN ('terms','privacy','refund','child-safety')),
  version text NOT NULL
    CHECK (version ~ '^[0-9]+\.[0-9]+\.[0-9]+$'),
  status text NOT NULL DEFAULT 'draft'
    CHECK (status IN ('draft','in_review','approved','rejected',
                      'published','superseded','withdrawn')),
  title_bn text NOT NULL DEFAULT '',
  title_en text NOT NULL DEFAULT '',
  content jsonb NOT NULL DEFAULT '{}'::jsonb
    CHECK (jsonb_typeof(content) = 'object'),
  material_change boolean NOT NULL DEFAULT false,
  content_hash text,
  gate_ok boolean NOT NULL DEFAULT false,
  revision integer NOT NULL DEFAULT 1 CHECK (revision >= 1),
  created_by text NOT NULL,
  submitted_by text,
  reviewer_id text,
  review_decision text CHECK (review_decision IN ('approved','rejected')),
  review_reason text,
  withdraw_reason text,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (slug, version),
  CHECK (status NOT IN ('approved','published','superseded','withdrawn')
         OR (review_decision = 'approved' AND reviewer_id IS NOT NULL
             AND gate_ok AND content_hash IS NOT NULL)),
  CHECK (reviewer_id IS NULL
         OR (reviewer_id <> created_by
             AND (submitted_by IS NULL OR reviewer_id <> submitted_by))),
  CHECK (status <> 'rejected'
         OR (review_decision = 'rejected' AND review_reason IS NOT NULL)),
  CHECK (status <> 'withdrawn' OR withdraw_reason IS NOT NULL)
);
CREATE INDEX legal_pages_versions_status
  ON legal_pages_versions (slug, status);
-- At most one current published pointer per page.
CREATE TABLE legal_pages_current (
  slug text PRIMARY KEY
    CHECK (slug IN ('terms','privacy','refund','child-safety')),
  version text,
  FOREIGN KEY (slug, version)
    REFERENCES legal_pages_versions (slug, version)
);
CREATE TABLE legal_pages_acceptances (
  seq bigint PRIMARY KEY,
  tenant_id text NOT NULL,
  actor_id text NOT NULL,
  slug text NOT NULL
    CHECK (slug IN ('terms','privacy','refund','child-safety')),
  version text NOT NULL,
  decision text NOT NULL CHECK (decision IN ('accepted','declined')),
  locale text NOT NULL CHECK (locale IN ('bn','en')),
  content_hash text NOT NULL,
  recorded_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (slug, version)
    REFERENCES legal_pages_versions (slug, version)
);
CREATE INDEX legal_pages_acceptances_actor
  ON legal_pages_acceptances (tenant_id, actor_id, slug, seq);
CREATE TABLE legal_pages_audit (
  seq bigint PRIMARY KEY,
  tenant_id text NOT NULL, actor_id text NOT NULL, role text NOT NULL,
  action text NOT NULL, target_id text NOT NULL,
  outcome text NOT NULL DEFAULT 'ok',
  at timestamptz NOT NULL DEFAULT now()
);
-- Row-level security is the production boundary: published, superseded
-- and withdrawn versions are readable by any session, drafts only when
-- the host marks the session as legal-pages staff (super-admin/reviewer
-- grant); acceptances are strictly the owning tenant+actor (staff may
-- read for support, never write for someone else); audit is staff-only.
-- With no setting present, no draft, acceptance or audit row matches.
ALTER TABLE legal_pages_versions ENABLE ROW LEVEL SECURITY;
ALTER TABLE legal_pages_versions FORCE ROW LEVEL SECURITY;
ALTER TABLE legal_pages_current ENABLE ROW LEVEL SECURITY;
ALTER TABLE legal_pages_current FORCE ROW LEVEL SECURITY;
ALTER TABLE legal_pages_acceptances ENABLE ROW LEVEL SECURITY;
ALTER TABLE legal_pages_acceptances FORCE ROW LEVEL SECURITY;
ALTER TABLE legal_pages_audit ENABLE ROW LEVEL SECURITY;
ALTER TABLE legal_pages_audit FORCE ROW LEVEL SECURITY;
CREATE POLICY legal_pages_versions_read ON legal_pages_versions
  FOR SELECT USING (status IN ('published','superseded','withdrawn')
    OR current_setting('app.legal_pages_staff', true) = 'true');
CREATE POLICY legal_pages_versions_write ON legal_pages_versions
  FOR ALL USING (current_setting('app.legal_pages_staff', true) = 'true')
  WITH CHECK (current_setting('app.legal_pages_staff', true) = 'true');
CREATE POLICY legal_pages_current_read ON legal_pages_current
  FOR SELECT USING (true);
CREATE POLICY legal_pages_current_write ON legal_pages_current
  FOR ALL USING (current_setting('app.legal_pages_staff', true) = 'true')
  WITH CHECK (current_setting('app.legal_pages_staff', true) = 'true');
CREATE POLICY legal_pages_acceptances_own ON legal_pages_acceptances
  FOR SELECT USING (
    (tenant_id = current_setting('app.tenant_id', true)
     AND actor_id = current_setting('app.actor_id', true))
    OR current_setting('app.legal_pages_staff', true) = 'true');
CREATE POLICY legal_pages_acceptances_insert ON legal_pages_acceptances
  FOR INSERT WITH CHECK (
    tenant_id = current_setting('app.tenant_id', true)
    AND actor_id = current_setting('app.actor_id', true));
CREATE POLICY legal_pages_audit_staff ON legal_pages_audit
  USING (current_setting('app.legal_pages_staff', true) = 'true')
  WITH CHECK (current_setting('app.legal_pages_staff', true) = 'true');
