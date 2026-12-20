import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { TENANT_KINDS } from "./types.ts";
import { RESERVED_SLUGS } from "./slug.ts";

// Static migration proof: no live PostgreSQL exists in this workspace, so
// these tests pin the SQL to the code (enums, reserved slugs, table set,
// rollback completeness) instead of claiming a server applied it. The
// runner-level proof lives in packages/db/tests/apply-proof.test.js.

const up = readFileSync(new URL("./migrations/0001_tenant.sql", import.meta.url), "utf8");
const down = readFileSync(new URL("./migrations/0001_tenant.down.sql", import.meta.url), "utf8");

const tablesOf = (sql: string, verb: string) =>
  [...sql.matchAll(new RegExp(`${verb} TABLE (?:IF EXISTS )?([a-z_]+)`, "g"))].map((m) => m[1]);

test("migration shape: wrapper, prefix, down drops exactly what up creates", () => {
  for (const sql of [up, down]) {
    assert.match(sql, /\nBEGIN;\n/);
    assert.match(sql.trimEnd(), /COMMIT;$/);
    assert.doesNotMatch(sql, /CONCURRENTLY|CREATE EXTENSION/);
  }
  const created = tablesOf(up, "CREATE");
  assert.deepEqual(created, ["tenant_tenants", "tenant_memberships"]);
  assert.deepEqual(tablesOf(down, "DROP"), [...created].reverse());
  // No cross-module FK: every REFERENCES target is a table created here.
  for (const m of up.matchAll(/REFERENCES ([a-z_]+)/g))
    assert.ok(created.includes(m[1]), `foreign reference to ${m[1]}`);
});

test("SQL enums and reserved slugs equal the code exactly (no drift)", () => {
  for (const kind of TENANT_KINDS) assert.ok(up.includes(`'${kind}'`), kind);
  for (const status of ["draft", "pending_review", "active", "suspended", "closed"])
    assert.ok(up.includes(`'${status}'`), status);
  for (const role of ["owner", "admin", "manager", "member", "viewer"])
    assert.ok(up.includes(`'${role}'`), role);
  for (const slug of RESERVED_SLUGS) assert.ok(up.includes(`'${slug}'`), slug);
});

test("isolation invariants are in the schema, not only the service", () => {
  assert.match(up, /slug\s+text NOT NULL UNIQUE/);
  assert.match(up, /UNIQUE \(tenant_id, account_id\)/);
  assert.match(up, /tenant_memberships_quota/);
  assert.match(up, /tenant_memberships_last_owner/);
  assert.match(up, /ALTER TABLE tenant_tenants\s+ENABLE ROW LEVEL SECURITY/);
  assert.match(up, /ALTER TABLE tenant_memberships ENABLE ROW LEVEL SECURITY/);
  assert.equal([...up.matchAll(/CREATE POLICY tenant_isolation/g)].length, 2);
  // Suspension preserves data: no DELETE/cascade path in the schema.
  assert.doesNotMatch(up, /ON DELETE CASCADE/);
});
