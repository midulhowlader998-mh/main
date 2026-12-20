-- Identity 0003: session tenant binding + last-rotation stamp
-- (session design 2.2/2.7). The PostgreSQL adapter's SESSION_COLS and
-- the in-memory reference both carry tenant_id / last_rotated_at;
-- without this migration every session INSERT/SELECT naming them
-- fails against a real server. Existing rows are unbound and
-- never-rotated, which is exactly what NULL means here.
BEGIN;

ALTER TABLE identity_sessions
  ADD COLUMN tenant_id TEXT
    CHECK (tenant_id IS NULL OR char_length(tenant_id) BETWEEN 1 AND 128),
  ADD COLUMN last_rotated_at TIMESTAMPTZ
    CHECK (last_rotated_at IS NULL
           OR (last_rotated_at >= created_at
               AND last_rotated_at <= expires_at));

COMMIT;
