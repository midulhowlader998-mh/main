-- Wave 16 PG adapter: kill-switch flags the service keeps that 0001
-- had no table for.
BEGIN;

CREATE TABLE jobs_kill_switch (
  flag TEXT PRIMARY KEY CHECK (flag IN
    ('module','employerRegistration','verification','jobPosting',
     'applications','reports')),
  enabled BOOLEAN NOT NULL DEFAULT TRUE,
  changed_by TEXT,
  reason TEXT,
  changed_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

COMMIT;
