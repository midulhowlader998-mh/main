import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

// Static proof for migration 0006 (no live PostgreSQL here): shape,
// RLS posture, idempotency uniqueness, rollback completeness.
const up = readFileSync(
  new URL("../migrations/0006_tenant_creation.sql", import.meta.url), "utf8");
const down = readFileSync(
  new URL("../migrations/0006_tenant_creation.down.sql", import.meta.url),
  "utf8");

const tablesOf = (sql: string, verb: string) =>
  [...sql.matchAll(new RegExp(`${verb} TABLE (?:IF EXISTS )?([a-z_]+)`, "g"))]
    .map((m) => m[1]);

test("0006 shape: wrapper, four tables, down drops exactly reversed", () => {
  for (const sql of [up, down]) {
    assert.match(sql, /\nBEGIN;\n/);
    assert.match(sql.trimEnd(), /COMMIT;$/);
    assert.doesNotMatch(sql, /CONCURRENTLY|CREATE EXTENSION/);
  }
  const created = tablesOf(up, "CREATE");
  assert.deepEqual(created, [
    "tenant_settings", "tenant_creation_requests",
    "tenant_creation_attempts", "tenant_creation_audit_outbox",
  ]);
  assert.deepEqual(tablesOf(down, "DROP"), [...created].reverse());
  // FKs only to this module's own tables.
  for (const m of up.matchAll(/REFERENCES ([a-z_]+)/g)) {
    assert.equal(m[1], "tenant_tenants");
  }
  assert.doesNotMatch(up, /ON DELETE CASCADE/);
});

test("0006 invariants: idempotency PK, honest states, RLS fail-closed", () => {
  assert.match(up, /PRIMARY KEY \(account_id, idempotency_key\)/);
  assert.match(up, /status IN \('completed','failed','orphaned'\)/);
  assert.match(up, /status <> 'completed' OR tenant_id IS NOT NULL/);
  assert.match(up, /idempotency_key ~ '\^\[A-Za-z0-9_-\]\{16,128\}\$'/);
  assert.match(up, /fingerprint ~ '\^\[0-9a-f\]\{64\}\$'/);
  assert.equal([...up.matchAll(/ENABLE ROW LEVEL SECURITY/g)].length, 4);
  assert.equal([...up.matchAll(/FORCE ROW LEVEL SECURITY/g)].length, 4);
  // Tenant-scoped tables get narrow policies; account-scoped creation
  // tables deliberately have none (app role fails closed). The audit
  // outbox is append-only for the app role: SELECT policy only.
  assert.equal([...up.matchAll(/CREATE POLICY tenant_isolation/g)].length, 3);
  assert.match(up, /CREATE POLICY tenant_isolation_select ON tenant_settings/);
  assert.match(up, /CREATE POLICY tenant_isolation_update ON tenant_settings/);
  assert.match(
    up, /CREATE POLICY tenant_isolation_select ON tenant_creation_audit_outbox/);
  assert.doesNotMatch(
    up, /CREATE POLICY [a-z_]+ ON tenant_creation_audit_outbox\s+FOR (INSERT|UPDATE|DELETE|ALL)/);
  assert.match(up, /delivered_at timestamptz/);
  assert.match(up, /tenant_tenants_creator_immutable/);
  assert.match(down, /DROP TRIGGER tenant_tenants_creator_immutable/);
});
