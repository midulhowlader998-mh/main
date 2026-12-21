-- Audit ledger safeguards (steps 66-70). 0001/0002 are NOT edited
-- (checksum drift would block already-applied databases).
--
-- 1. Deep redaction backstop: 0001's audit_has_unredacted_pii only
--    inspected top-level keys with exact names, so a nested or compound
--    key ({"a":{"userEmail":"x"}}, {"passwordHash":"x"}) passed the
--    database even though the app redacts it. This recursive check
--    mirrors the app stems, including a key that is itself an email.
-- 2. Context key allowlist: only requestId/correlationId/ipHash may
--    be stored (0001 only forbade a raw ip key).
-- 3. Size bounds and meaningful reasons, matching service validation,
--    so a direct writer cannot bypass them.
-- 4. Secret-shaped actor/resource/idempotency ids are refused.
-- 5. Outcome filter index (query filters by outcome).
--
-- Pre-production note: if a database already holds rows violating
-- these checks, constraint creation fails loudly instead of silently
-- accepting them; clean or redact those rows first.
BEGIN;

CREATE FUNCTION audit_has_unredacted_pii_deep(doc JSONB) RETURNS boolean
LANGUAGE sql IMMUTABLE AS $$
  WITH RECURSIVE walk(node) AS (
    SELECT doc
    UNION ALL
    SELECT child FROM walk, LATERAL (
      SELECT value AS child
        FROM jsonb_each(CASE WHEN jsonb_typeof(node) = 'object'
                             THEN node ELSE '{}'::jsonb END)
      UNION ALL
      SELECT value
        FROM jsonb_array_elements(CASE WHEN jsonb_typeof(node) = 'array'
                                      THEN node ELSE '[]'::jsonb END)
    ) AS c
  )
  SELECT EXISTS (
    SELECT 1
    FROM walk,
         jsonb_each(CASE WHEN jsonb_typeof(node) = 'object'
                         THEN node ELSE '{}'::jsonb END) AS kv
    WHERE kv.value <> '"[REDACTED]"'::jsonb
      AND (
        kv.key ~ '@'
        OR (
          regexp_replace(lower(kv.key), '[^a-z0-9]', '', 'g') ~
            '(password|passwd|secret|token|apikey|authorization|cookie|session|privatekey|seedphrase|mnemonic|email|phone|mobile|msisdn|whatsapp|fullname|firstname|lastname|dateofbirth|passport|bkash|nagad|cardnumber|creditcard|debitcard|bankaccount|accountnumber|iban|ipaddress|fingerprint|biometric|credential|verificationcode|resetcode|recoverycode|magiclink|passphrase|otp|cvv|cvc|nid|ssn)'
          AND NOT (
            regexp_replace(lower(kv.key), '[^a-z0-9]', '', 'g') ~
              '(count|total|limit|used|remaining|quota|sent|verified|enabled|status)$'
            AND regexp_replace(lower(kv.key), '[^a-z0-9]', '', 'g') !~
              '(password|secret|apikey|privatekey|credential)'
          )
        )
      )
  );
$$;

ALTER TABLE audit_entries ADD CONSTRAINT audit_metadata_redacted_deep
  CHECK (NOT audit_has_unredacted_pii_deep(metadata));
ALTER TABLE audit_entries ADD CONSTRAINT audit_changes_redacted_deep
  CHECK (changes IS NULL OR NOT audit_has_unredacted_pii_deep(changes));
ALTER TABLE audit_entries ADD CONSTRAINT audit_context_allowlist
  CHECK ((context - 'requestId' - 'correlationId' - 'ipHash') = '{}'::jsonb);
ALTER TABLE audit_entries ADD CONSTRAINT audit_metadata_size
  CHECK (octet_length(metadata::text) <= 32768);
ALTER TABLE audit_entries ADD CONSTRAINT audit_changes_size
  CHECK (changes IS NULL OR octet_length(changes::text) <= 32768);
ALTER TABLE audit_entries ADD CONSTRAINT audit_actor_not_secret
  CHECK (actor_id !~ '^(sk|rk|whsec|ghp|gho|github_pat|xox[baprs]|AKIA|AIza)[-_A-Za-z0-9]{8,}$'
     AND actor_id !~ '^eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{4,}\.[A-Za-z0-9_-]{4,}$');
ALTER TABLE audit_entries ADD CONSTRAINT audit_resource_not_secret
  CHECK (resource_id IS NULL
     OR (resource_id !~ '^(sk|rk|whsec|ghp|gho|github_pat|xox[baprs]|AKIA|AIza)[-_A-Za-z0-9]{8,}$'
     AND resource_id !~ '^eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{4,}\.[A-Za-z0-9_-]{4,}$'));
ALTER TABLE audit_entries ADD CONSTRAINT audit_idempotency_not_secret
  CHECK (idempotency_key IS NULL
     OR idempotency_key !~ '^(sk|rk|whsec|ghp|gho|github_pat|xox[baprs]|AKIA|AIza)[-_A-Za-z0-9]{8,}$');

ALTER TABLE audit_legal_holds ADD CONSTRAINT audit_legal_hold_reason
  CHECK (char_length(btrim(reason)) BETWEEN 4 AND 1000
     AND char_length(held_by) BETWEEN 1 AND 128
     AND held_by !~ '\s' AND held_by !~ '@');
ALTER TABLE audit_anchors ADD CONSTRAINT audit_anchor_reason
  CHECK (char_length(btrim(reason)) BETWEEN 4 AND 1000
     AND char_length(purged_by) BETWEEN 1 AND 128
     AND purged_by !~ '\s' AND purged_by !~ '@');
ALTER TABLE audit_kill_switch_history ADD CONSTRAINT audit_kill_switch_reason
  CHECK ((reason IS NULL OR char_length(btrim(reason)) BETWEEN 4 AND 1000)
     AND char_length(actor) BETWEEN 1 AND 128
     AND actor !~ '\s' AND actor !~ '@');

CREATE INDEX audit_entries_outcome_idx
  ON audit_entries (tenant_id, outcome, seq);

COMMIT;
