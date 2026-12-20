import { test } from "node:test";
import assert from "node:assert/strict";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { loadMigrations } from "../src/migrations.js";

/**
 * Wave 21 (SEC-13 tail): the platform roles/grants migration.
 * Static gate only — no real PostgreSQL in this workspace, so this
 * proves the file parses through the real loader and carries the
 * exact least-privilege contract; applying it (and the cross-tenant
 * RLS denial proof as main_app) is the operator proof in
 * docs/db/migration-apply-proof-plan.md.
 */

const dir = join(dirname(fileURLToPath(import.meta.url)), "..", "migrations");

test("roles/grants migration loads via the real loader with a down file", async () => {
  const migrations = await loadMigrations(dir);
  assert.deepEqual(migrations.map((m) => m.id), ["0001_db_roles_grants"]);
  assert.ok(migrations[0].downSql, "down SQL required for rollback");
  assert.equal(migrations[0].transactional, true);
});

test("roles are NOLOGIN, least-privilege, password-free; service alone bypasses RLS", async () => {
  const [{ upSql: up, downSql: down }] = await loadMigrations(dir);
  for (const role of ["main_migrator", "main_app", "main_service"]) {
    assert.match(up, new RegExp(`CREATE ROLE ${role} NOLOGIN`), role);
    assert.match(up, new RegExp(`ALTER ROLE ${role} NOLOGIN NOSUPERUSER`), role);
  }
  assert.match(up, /ALTER ROLE main_app[^;]*NOBYPASSRLS/);
  assert.match(up, /ALTER ROLE main_migrator[^;]*NOBYPASSRLS/);
  assert.match(up, /ALTER ROLE main_service[^;]*\bBYPASSRLS/);
  assert.doesNotMatch(up, /ALTER ROLE main_service[^;]*NOBYPASSRLS/);
  // No credential material in a migration, ever (comments show the
  // ops shape with a placeholder, which must stay a placeholder).
  assert.doesNotMatch(up.replace(/--.*$/gm, ""), /PASSWORD/i);
  assert.doesNotMatch(up.replace(/--.*$/gm, ""), /(?<!NO)\bLOGIN\b/);
  // Idempotent role creation: re-running must not fail or widen.
  assert.match(up, /IF NOT EXISTS \(SELECT 1 FROM pg_roles/);
  // Down drops roles only after revoking, and never restores PUBLIC.
  const downCode = down.replace(/--.*$/gm, "");
  assert.ok(downCode.indexOf("REVOKE") < downCode.indexOf("DROP ROLE"));
  assert.doesNotMatch(down, /GRANT[^;]*TO PUBLIC/);
  for (const role of ["main_service", "main_app", "main_migrator"])
    assert.match(down, new RegExp(`DROP ROLE IF EXISTS ${role}`), role);
});

test("grants: PUBLIC revoked, DML for app/service, audit append-only, migrations locked", async () => {
  const [{ upSql: up }] = await loadMigrations(dir);
  assert.match(up, /REVOKE ALL ON SCHEMA public FROM PUBLIC/);
  assert.match(up, /REVOKE ALL ON ALL TABLES IN SCHEMA public FROM PUBLIC/);
  assert.match(up, /REVOKE ALL ON ALL SEQUENCES IN SCHEMA public FROM PUBLIC/);
  assert.match(up,
    /GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public\s+TO main_app, main_service/);
  assert.match(up, /GRANT USAGE, CREATE ON SCHEMA public TO main_migrator/);
  // Future tables from the same migration owner inherit the contract.
  assert.match(up, /ALTER DEFAULT PRIVILEGES IN SCHEMA public\s+GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO main_app, main_service/);
  assert.match(up, /ALTER DEFAULT PRIVILEGES IN SCHEMA public\s+REVOKE ALL ON TABLES FROM PUBLIC/);
  // Narrowing exceptions come after the blanket grant.
  const blanket = up.indexOf("GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES");
  assert.ok(up.indexOf("REVOKE ALL ON TABLE schema_migrations FROM main_app, main_service") > blanket);
  for (const table of ["audit_entries", "audit_anchors", "audit_legal_holds"])
    assert.match(up, new RegExp(`REVOKE UPDATE, DELETE ON TABLE ${table} FROM main_app`), table);
  // Shared rate-limit buckets: hashed keys only, prunable by reset_at.
  assert.match(up, /CREATE TABLE IF NOT EXISTS rate_limit_buckets/);
  assert.match(up, /bucket_key\s+text NOT NULL CHECK \(bucket_key ~ '\^\[0-9a-f\]\{64\}\$'\)/);
  assert.match(up, /PRIMARY KEY \(bucket_key, window_start\)/);
  // Balanced parentheses outside comments (cheap syntax tripwire).
  const code = up.replace(/--.*$/gm, "").replace(/'[^']*'/g, "''");
  let depth = 0;
  for (const ch of code) {
    if (ch === "(") depth++;
    else if (ch === ")") depth--;
    assert.ok(depth >= 0, "unbalanced )");
  }
  assert.equal(depth, 0, "unbalanced (");
});
