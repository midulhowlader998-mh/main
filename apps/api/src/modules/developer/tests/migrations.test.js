import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { PERMISSIONS, RESERVED_SLUGS } from "../manifest.js";

// Static migration proof: no live PostgreSQL exists in this workspace, so
// these tests pin the SQL to manifest.js/registry.js instead of claiming
// a server applied it. Runner-level proof:
// packages/db/tests/apply-proof.test.js.

const up = readFileSync(new URL("../migrations/0001_developer.sql", import.meta.url), "utf8");
const down = readFileSync(new URL("../migrations/0001_developer.down.sql", import.meta.url), "utf8");
const tablesOf = (sql, verb) =>
  [...sql.matchAll(new RegExp(`${verb} TABLE (?:IF EXISTS )?([a-z_]+)`, "g"))].map((m) => m[1]);

test("migration shape: wrapper, prefix, down drops exactly what up creates", () => {
  for (const sql of [up, down]) {
    assert.match(sql, /\nBEGIN;\n/);
    assert.match(sql.trimEnd(), /COMMIT;$/);
    assert.doesNotMatch(sql, /CONCURRENTLY|CREATE EXTENSION/);
  }
  const created = tablesOf(up, "CREATE");
  assert.deepEqual(created, [
    "developer_developers", "developer_listings",
    "developer_listing_versions", "developer_listing_publications",
    "developer_api_keys",
  ]);
  assert.deepEqual(tablesOf(down, "DROP"), [...created].reverse());
  for (const m of up.matchAll(/REFERENCES ([a-z_]+)/g))
    assert.ok(created.includes(m[1]), `foreign reference to ${m[1]}`);
});

test("permissions, reserved slugs and statuses equal the code (no drift)", () => {
  for (const p of PERMISSIONS) assert.ok(up.includes(`'${p}'`), p);
  for (const slug of RESERVED_SLUGS) assert.ok(up.includes(`'${slug}'`), slug);
  for (const status of ["submitted", "approved", "rejected", "published", "yanked"])
    assert.ok(up.includes(`'${status}'`), status);
  for (const kind of ["theme", "plugin"]) assert.ok(up.includes(`'${kind}'`), kind);
});

test("immutability, state machine, self-review and hashed keys are in SQL", () => {
  assert.match(up, /developer_versions_guard/);
  assert.match(up, /developer_versions_no_delete/);
  assert.match(up, /OLD\.status = 'submitted' AND NEW\.status IN \('approved','rejected'\)/);
  assert.match(up, /OLD\.status = 'approved' AND NEW\.status = 'published'/);
  assert.match(up, /OLD\.status = 'published' AND NEW\.status = 'yanked'/);
  assert.match(up, /cannot review their own submission/);
  assert.match(up, /key_hash\s+text NOT NULL UNIQUE CHECK \(key_hash ~ '\^\[0-9a-f\]\{64\}\$'\)/);
  assert.doesNotMatch(up, /^\s+(raw_key|api_key|secret)\s+text/m);
  assert.match(up, /network\.fetch' = ANY \(permissions\)/);
  assert.doesNotMatch(up, /ON DELETE CASCADE/);
});
