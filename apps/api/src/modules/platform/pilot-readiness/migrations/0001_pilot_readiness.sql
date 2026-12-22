-- Steps 801-805 pilot readiness. Prefixed names avoid collisions.
-- Preparation is a checklist/gate: a passed condition requires an
-- evidence reference (CHECK below), an open cohort requires the
-- gate-passed mark, and there is no column for a raw invitation
-- token (hash only), a ready/success claim, or a delivery claim.
-- No date/time columns anywhere; ordering is by seq only. The
-- invitation expiry instant is checked by the service clock; the
-- coordinator wiring to pg must either add an expiry column or
-- revoke expired invitations host-side (see design doc).
-- NOT applied to any live database by this change.
CREATE TABLE pilot_readiness_cohorts (
  tenant_id text NOT NULL,
  id text NOT NULL CHECK (id ~ '^[a-z][a-z0-9-]{0,63}$'),
  status text NOT NULL DEFAULT 'draft'
    CHECK (status IN ('draft','open','closed')),
  name_bn text NOT NULL, name_en text NOT NULL,
  purpose_bn text NOT NULL, purpose_en text NOT NULL,
  services text[] NOT NULL
    CHECK (cardinality(services) BETWEEN 1 AND 20),
  support_contact text NOT NULL DEFAULT '',
  consent_version text NOT NULL
    CHECK (consent_version ~ '^[0-9]+\.[0-9]+(\.[0-9]+)?$'),
  consent_text_bn text NOT NULL DEFAULT '',
  consent_text_en text NOT NULL DEFAULT '',
  max_members integer NOT NULL DEFAULT 50
    CHECK (max_members BETWEEN 1 AND 500),
  gate_passed boolean NOT NULL DEFAULT false,
  revision integer NOT NULL DEFAULT 1 CHECK (revision >= 1),
  created_by text NOT NULL,
  close_reason text,
  PRIMARY KEY (tenant_id, id),
  CHECK (status <> 'open' OR gate_passed),
  CHECK (status <> 'closed' OR close_reason IS NOT NULL)
);
CREATE TABLE pilot_readiness_members (
  tenant_id text NOT NULL,
  cohort_id text NOT NULL,
  member_actor_id text NOT NULL,
  status text NOT NULL DEFAULT 'invited'
    CHECK (status IN ('invited','consented','declined',
                      'withdrawn','removed')),
  token_hash text CHECK (token_hash ~ '^[0-9a-f]{64}$'),
  token_state text NOT NULL DEFAULT 'active'
    CHECK (token_state IN ('active','used','revoked')),
  consent_version text,
  locale text CHECK (locale IN ('bn','en')),
  PRIMARY KEY (tenant_id, cohort_id, member_actor_id),
  FOREIGN KEY (tenant_id, cohort_id)
    REFERENCES pilot_readiness_cohorts (tenant_id, id),
  CHECK (status <> 'consented' OR consent_version IS NOT NULL),
  CHECK (token_state = 'active' OR token_hash IS NULL)
);
CREATE INDEX pilot_readiness_members_actor
  ON pilot_readiness_members (tenant_id, member_actor_id, status);
CREATE TABLE pilot_readiness_consents (
  seq bigint PRIMARY KEY,
  tenant_id text NOT NULL,
  cohort_id text NOT NULL,
  actor_id text NOT NULL,
  decision text NOT NULL
    CHECK (decision IN ('accepted','declined','withdrawn')),
  consent_version text NOT NULL,
  locale text NOT NULL CHECK (locale IN ('bn','en')),
  consent_hash text NOT NULL CHECK (consent_hash ~ '^[0-9a-f]{64}$'),
  FOREIGN KEY (tenant_id, cohort_id)
    REFERENCES pilot_readiness_cohorts (tenant_id, id)
);
CREATE INDEX pilot_readiness_consents_actor
  ON pilot_readiness_consents (tenant_id, actor_id, cohort_id, seq);
CREATE TABLE pilot_readiness_checklist_items (
  tenant_id text NOT NULL,
  cohort_id text NOT NULL,
  item_key text NOT NULL CHECK (item_key IN (
    'identity_roles','tenant_isolation','mail_honest_state',
    'audit_log','feature_flag_kill_switch','consent_bilingual',
    'support_contact','evidence_plan')),
  state text NOT NULL DEFAULT 'pending'
    CHECK (state IN ('pending','passed','failed','unknown')),
  evidence_ref text,
  note text,
  revision integer NOT NULL DEFAULT 1 CHECK (revision >= 1),
  set_by text,
  PRIMARY KEY (tenant_id, cohort_id, item_key),
  FOREIGN KEY (tenant_id, cohort_id)
    REFERENCES pilot_readiness_cohorts (tenant_id, id),
  -- Passed or unknown without an evidence reference cannot exist;
  -- the service still re-verifies through the evidence port.
  CHECK (state NOT IN ('passed','unknown') OR evidence_ref IS NOT NULL),
  CHECK (state <> 'failed' OR note IS NOT NULL),
  CHECK (state <> 'pending' OR evidence_ref IS NULL)
);
CREATE TABLE pilot_readiness_evidence (
  seq bigint PRIMARY KEY,
  tenant_id text NOT NULL,
  cohort_id text NOT NULL,
  kind text NOT NULL,
  ref text,
  actor_id text NOT NULL,
  FOREIGN KEY (tenant_id, cohort_id)
    REFERENCES pilot_readiness_cohorts (tenant_id, id)
);
CREATE TABLE pilot_readiness_audit (
  seq bigint PRIMARY KEY,
  tenant_id text NOT NULL, actor_id text NOT NULL, role text NOT NULL,
  action text NOT NULL, target_id text NOT NULL,
  outcome text NOT NULL DEFAULT 'ok'
);
-- Row-level security is the production boundary. The host sets
-- app.tenant_id / app.actor_id from tenant membership and
-- app.pilot_staff / app.pilot_observer only for bound staff grants
-- and observer membership; with no setting present, no row matches.
-- Members see only their own member/consent rows; observers never
-- get member rows; audit is staff-only.
ALTER TABLE pilot_readiness_cohorts ENABLE ROW LEVEL SECURITY;
ALTER TABLE pilot_readiness_cohorts FORCE ROW LEVEL SECURITY;
ALTER TABLE pilot_readiness_members ENABLE ROW LEVEL SECURITY;
ALTER TABLE pilot_readiness_members FORCE ROW LEVEL SECURITY;
ALTER TABLE pilot_readiness_consents ENABLE ROW LEVEL SECURITY;
ALTER TABLE pilot_readiness_consents FORCE ROW LEVEL SECURITY;
ALTER TABLE pilot_readiness_checklist_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE pilot_readiness_checklist_items FORCE ROW LEVEL SECURITY;
ALTER TABLE pilot_readiness_evidence ENABLE ROW LEVEL SECURITY;
ALTER TABLE pilot_readiness_evidence FORCE ROW LEVEL SECURITY;
ALTER TABLE pilot_readiness_audit ENABLE ROW LEVEL SECURITY;
ALTER TABLE pilot_readiness_audit FORCE ROW LEVEL SECURITY;
CREATE POLICY pilot_readiness_cohorts_read ON pilot_readiness_cohorts
  FOR SELECT USING (
    tenant_id = current_setting('app.tenant_id', true)
    OR current_setting('app.pilot_staff', true) = 'true');
CREATE POLICY pilot_readiness_cohorts_write ON pilot_readiness_cohorts
  FOR ALL USING (current_setting('app.pilot_staff', true) = 'true')
  WITH CHECK (current_setting('app.pilot_staff', true) = 'true');
CREATE POLICY pilot_readiness_members_read ON pilot_readiness_members
  FOR SELECT USING (
    (tenant_id = current_setting('app.tenant_id', true)
     AND member_actor_id = current_setting('app.actor_id', true))
    OR current_setting('app.pilot_staff', true) = 'true');
CREATE POLICY pilot_readiness_members_write ON pilot_readiness_members
  FOR ALL USING (
    (tenant_id = current_setting('app.tenant_id', true)
     AND member_actor_id = current_setting('app.actor_id', true))
    OR current_setting('app.pilot_staff', true) = 'true')
  WITH CHECK (
    (tenant_id = current_setting('app.tenant_id', true)
     AND member_actor_id = current_setting('app.actor_id', true))
    OR current_setting('app.pilot_staff', true) = 'true');
CREATE POLICY pilot_readiness_consents_read ON pilot_readiness_consents
  FOR SELECT USING (
    (tenant_id = current_setting('app.tenant_id', true)
     AND actor_id = current_setting('app.actor_id', true))
    OR current_setting('app.pilot_staff', true) = 'true');
CREATE POLICY pilot_readiness_consents_insert ON pilot_readiness_consents
  FOR INSERT WITH CHECK (
    tenant_id = current_setting('app.tenant_id', true)
    AND actor_id = current_setting('app.actor_id', true));
CREATE POLICY pilot_readiness_checklist_read
  ON pilot_readiness_checklist_items
  FOR SELECT USING (
    tenant_id = current_setting('app.tenant_id', true)
    OR current_setting('app.pilot_staff', true) = 'true');
CREATE POLICY pilot_readiness_checklist_write
  ON pilot_readiness_checklist_items
  FOR ALL USING (current_setting('app.pilot_staff', true) = 'true')
  WITH CHECK (current_setting('app.pilot_staff', true) = 'true');
CREATE POLICY pilot_readiness_evidence_read ON pilot_readiness_evidence
  FOR SELECT USING (
    current_setting('app.pilot_staff', true) = 'true'
    OR (tenant_id = current_setting('app.tenant_id', true)
        AND current_setting('app.pilot_observer', true) = 'true'));
CREATE POLICY pilot_readiness_evidence_write ON pilot_readiness_evidence
  FOR ALL USING (current_setting('app.pilot_staff', true) = 'true')
  WITH CHECK (current_setting('app.pilot_staff', true) = 'true');
CREATE POLICY pilot_readiness_audit_staff ON pilot_readiness_audit
  USING (current_setting('app.pilot_staff', true) = 'true')
  WITH CHECK (current_setting('app.pilot_staff', true) = 'true');
