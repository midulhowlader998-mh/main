-- Progress report (steps 376-380): progress_report_reports,
-- progress_report_snapshots, progress_report_exports,
-- progress_report_recipients, progress_report_audit. The spec names
-- (progress_reports, report_snapshots, report_exports,
-- report_recipients) carry the progress_report_ prefix because
-- neighbouring learning topics work in the same module in parallel.
-- A snapshot is the stored copy of one computation from recorded
-- source rows, frozen at creation: no UPDATE path exists in the
-- service, and the small-group suppression rule is bound at the data
-- layer (an aggregate average for fewer than 5 learners cannot be
-- stored). Snapshot payloads may not carry learner name/contact/age
-- keys. A failed export cannot carry a file reference, and a ready
-- export must. Every row carries tenant_id; RLS is enabled and
-- forced with no permissive policy for the app role (service sets
-- app.tenant_id and the Coordinator adds the scoped policy when
-- wiring). NOT YET RUN against a live PostgreSQL in this workspace.
BEGIN;

CREATE TABLE progress_report_reports (
  id UUID PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  subject_type TEXT NOT NULL
    CHECK (subject_type IN ('learner', 'class', 'institution')),
  learner_id TEXT,
  class_id TEXT,
  learner_count INT CHECK (learner_count >= 0),
  locale TEXT NOT NULL DEFAULT 'bn' CHECK (locale IN ('bn', 'en')),
  period_start TIMESTAMPTZ,
  period_end TIMESTAMPTZ,
  status TEXT NOT NULL CHECK (status IN ('complete', 'partial')),
  degraded BOOLEAN NOT NULL DEFAULT FALSE,
  created_by TEXT NOT NULL,
  creator_role TEXT NOT NULL,
  idempotency_key TEXT,
  at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  CHECK (period_start IS NULL OR period_end IS NULL
         OR period_start <= period_end),
  CHECK ((subject_type = 'learner' AND learner_id IS NOT NULL)
         OR (subject_type = 'class' AND class_id IS NOT NULL)
         OR subject_type = 'institution'),
  -- Small-group suppression: an aggregate under 5 learners stores no
  -- learner count.
  CHECK (subject_type = 'learner' OR learner_count IS NULL
         OR learner_count >= 5)
);
CREATE UNIQUE INDEX progress_report_reports_idem_idx
  ON progress_report_reports (tenant_id, created_by, idempotency_key)
  WHERE idempotency_key IS NOT NULL;
CREATE INDEX progress_report_reports_subject_idx
  ON progress_report_reports (tenant_id, subject_type, learner_id, class_id);

CREATE TABLE progress_report_snapshots (
  tenant_id TEXT NOT NULL,
  report_id UUID NOT NULL,
  section TEXT NOT NULL
    CHECK (section IN ('progress', 'assessment', 'mistakes')),
  status TEXT NOT NULL
    CHECK (status IN ('ok', 'empty', 'blocked', 'suppressed')),
  learner_count INT CHECK (learner_count >= 0),
  average_percent NUMERIC(5, 1)
    CHECK (average_percent BETWEEN 0 AND 100),
  payload JSONB NOT NULL,
  at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, report_id, section),
  FOREIGN KEY (tenant_id, report_id)
    REFERENCES progress_report_reports (tenant_id, id),
  -- Small-group suppression and honest blocked sections at rest:
  -- no stored average under 5 learners, none for blocked/suppressed.
  CHECK (average_percent IS NULL OR learner_count >= 5),
  CHECK (status NOT IN ('blocked', 'suppressed')
         OR average_percent IS NULL),
  -- Child-data minimisation: no name/contact/age/device keys, and
  -- no letter-grade key is ever stored.
  CHECK (NOT (payload ?| ARRAY['learnerName', 'name', 'contact',
                                'email', 'phone', 'age', 'deviceId',
                                'grade', 'letterGrade']))
);

CREATE TABLE progress_report_exports (
  id UUID PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  report_id UUID NOT NULL,
  format TEXT NOT NULL CHECK (format IN ('pdf', 'csv')),
  status TEXT NOT NULL CHECK (status IN ('ready', 'failed')),
  file_ref TEXT,
  content_type TEXT,
  requested_by TEXT NOT NULL,
  idempotency_key TEXT,
  at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, report_id)
    REFERENCES progress_report_reports (tenant_id, id),
  -- A failed export never carries an invented file reference.
  CHECK ((status = 'ready' AND file_ref IS NOT NULL)
         OR (status = 'failed' AND file_ref IS NULL))
);
CREATE UNIQUE INDEX progress_report_exports_idem_idx
  ON progress_report_exports
    (tenant_id, report_id, requested_by, idempotency_key)
  WHERE idempotency_key IS NOT NULL AND status = 'ready';

CREATE TABLE progress_report_recipients (
  tenant_id TEXT NOT NULL,
  report_id UUID NOT NULL,
  recipient_id TEXT NOT NULL,
  recipient_role TEXT NOT NULL
    CHECK (recipient_role IN ('learner', 'guardian', 'teacher',
                              'institution_admin')),
  at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, report_id, recipient_id, recipient_role),
  FOREIGN KEY (tenant_id, report_id)
    REFERENCES progress_report_reports (tenant_id, id)
);

CREATE TABLE progress_report_audit (
  id UUID PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  actor_id TEXT NOT NULL,
  role TEXT NOT NULL,
  action TEXT NOT NULL,
  report_id UUID,
  at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id)
);

ALTER TABLE progress_report_reports ENABLE ROW LEVEL SECURITY;
ALTER TABLE progress_report_reports FORCE ROW LEVEL SECURITY;
ALTER TABLE progress_report_snapshots ENABLE ROW LEVEL SECURITY;
ALTER TABLE progress_report_snapshots FORCE ROW LEVEL SECURITY;
ALTER TABLE progress_report_exports ENABLE ROW LEVEL SECURITY;
ALTER TABLE progress_report_exports FORCE ROW LEVEL SECURITY;
ALTER TABLE progress_report_recipients ENABLE ROW LEVEL SECURITY;
ALTER TABLE progress_report_recipients FORCE ROW LEVEL SECURITY;
ALTER TABLE progress_report_audit ENABLE ROW LEVEL SECURITY;
ALTER TABLE progress_report_audit FORCE ROW LEVEL SECURITY;

COMMIT;
