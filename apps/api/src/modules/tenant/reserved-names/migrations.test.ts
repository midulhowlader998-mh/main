import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { RESERVED_CATEGORIES } from "./catalog.ts";

// Static proof for reserved-names/0001 (no live PostgreSQL here):
// shape, category CHECK pinned to the code catalog, RLS fail-closed,
// rollback completeness.
const up = readFileSync(
  new URL("./migrations/0001_reserved_names.sql", import.meta.url), "utf8");
const down = readFileSync(
  new URL("./migrations/0001_reserved_names.down.sql", import.meta.url),
  "utf8");

const tablesOf = (sql: string, verb: string) =>
  [...sql.matchAll(new RegExp(`${verb} TABLE (?:IF EXISTS )?([a-z_]+)`, "g"))]
    .map((m) => m[1]);

test("0001 shape: wrapper, two tables, down drops exactly reversed", () => {
  for (const sql of [up, down]) {
    assert.match(sql, /\nBEGIN;\n/);
    assert.match(sql.trimEnd(), /COMMIT;$/);
    assert.doesNotMatch(sql, /CONCURRENTLY|CREATE EXTENSION/);
  }
  const created = tablesOf(up, "CREATE");
  assert.deepEqual(created, [
    "tenant_reserved_names", "tenant_reserved_names_audit",
  ]);
  assert.deepEqual(tablesOf(down, "DROP"), [...created].reverse());
  assert.doesNotMatch(up, /REFERENCES|ON DELETE CASCADE/);
  // Static catalog is code, never seeded into the DB (no drift copy).
  assert.doesNotMatch(up, /INSERT INTO/);
});

test("0001 invariants: categories equal code, RLS fail-closed, audit actions", () => {
  const check = /category IN \(([^)]+)\)/.exec(up);
  assert.ok(check);
  const sqlCategories = [...check[1]!.matchAll(/'([a-zA-Z]+)'/g)]
    .map((m) => m[1]).sort();
  assert.deepEqual(sqlCategories, Object.keys(RESERVED_CATEGORIES).sort());
  assert.match(up, /name ~ '\^\[a-z0-9\]\+\(\[-_\]\[a-z0-9\]\+\)\*\$'/);
  assert.match(up, /action IN \('reserved\.added','reserved\.removed'\)/);
  assert.equal([...up.matchAll(/ENABLE ROW LEVEL SECURITY/g)].length, 2);
  assert.equal([...up.matchAll(/FORCE ROW LEVEL SECURITY/g)].length, 2);
  // No app-role policy at all: fail closed, service connection only.
  assert.doesNotMatch(up, /^CREATE POLICY/m);
});
