-- Error messages (steps 161-165): catalog of error codes and their
-- Bangla/English messages. The code catalog (catalog.js) is the source
-- of truth; these tables mirror it for admin/QA inspection. A code is
-- usable only with BOTH locales present -- registration enforces it in
-- code, the PK (code, locale) plus locale CHECK keep the mirror honest.
-- NOT YET RUN against a live PostgreSQL in this workspace -- static
-- reading only, see README.
BEGIN;

CREATE TABLE error_catalog (
  code TEXT PRIMARY KEY CHECK (code ~ '^[A-Z][A-Z0-9_]{1,63}$'),
  http_status INT NOT NULL CHECK (http_status BETWEEN 400 AND 599),
  category TEXT NOT NULL CHECK (category IN
    ('validation','auth','permission','not_found','conflict',
     'rate_limit','unavailable','network','internal')),
  retryable BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE error_messages_bn_en (
  code TEXT NOT NULL REFERENCES error_catalog(code) ON DELETE CASCADE,
  locale TEXT NOT NULL CHECK (locale IN ('bn','en')),
  title TEXT NOT NULL CHECK (char_length(title) BETWEEN 1 AND 80),
  message TEXT NOT NULL CHECK (char_length(message) BETWEEN 1 AND 280),
  guidance TEXT NOT NULL CHECK (char_length(guidance) BETWEEN 1 AND 280),
  PRIMARY KEY (code, locale)
);
CREATE INDEX error_messages_bn_en_locale_idx
  ON error_messages_bn_en (locale);

-- RLS: service-role only (no permissive policy for the app role under
-- FORCE). Users read messages through API envelopes, never the tables;
-- the admin catalog endpoint reads through the service. No tenant
-- column: messages are platform-wide and carry no tenant data.
ALTER TABLE error_catalog ENABLE ROW LEVEL SECURITY;
ALTER TABLE error_catalog FORCE ROW LEVEL SECURITY;
ALTER TABLE error_messages_bn_en ENABLE ROW LEVEL SECURITY;
ALTER TABLE error_messages_bn_en FORCE ROW LEVEL SECURITY;

COMMIT;
