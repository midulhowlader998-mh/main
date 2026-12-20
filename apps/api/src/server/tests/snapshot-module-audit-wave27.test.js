/**
 * Wave 27 Dev3: snapshot-module write audit guard.
 *
 * docs/db/SNAPSHOT-MODULE-AUDIT-WAVE27.md classifies the 26
 * snapshot-hydrate modules by tenant vs platform writes. This test
 * recounts the document against POSTGRES_SNAPSHOT_MODULES (every
 * module exactly once, category counts sum to 26) and re-checks
 * the evidence behind the classification, so the audit cannot
 * silently drift from the code:
 *  - A/B (app-path write-ready / money-sequenced): the postgres
 *    store really runs tenant writes through db.withTenant and
 *    its migrations really put FORCE RLS on the tables.
 *  - C (tenant rows, unsplit store): RLS migrations exist but the
 *    store has no withTenant write surface yet.
 *  - D (no tenant dimension): the store header states the
 *    no-tenant_id / no-RLS / platform-scoped design.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { POSTGRES_SNAPSHOT_MODULES } from "../postgres-wiring.js";

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = join(here, "..", "..", "..", "..", "..");
const modulesDir = join(repoRoot, "apps", "api", "src", "modules");

const auditDoc = readFileSync(
  join(repoRoot, "docs", "db", "SNAPSHOT-MODULE-AUDIT-WAVE27.md"), "utf8");

// Table rows: | module | category | tenant writes | platform | next |
const rows = [...auditDoc.matchAll(
  /^\| ([a-z][a-z-]*) \| ([ABCD]) \|/gm,
)].map((m) => ({ module: m[1], category: m[2] }));

function storeSource(module) {
  const dir = join(modulesDir, module);
  const file = readdirSync(dir)
    .find((f) => /^postgres-store\.(js|ts)$/.test(f));
  assert.ok(file, `${module} has a postgres-store`);
  return readFileSync(join(dir, file), "utf8");
}

function migrationSource(module) {
  const dir = join(modulesDir, module, "migrations");
  return readdirSync(dir)
    .filter((f) => f.endsWith(".sql") && !f.endsWith(".down.sql"))
    .map((f) => readFileSync(join(dir, f), "utf8"))
    .join("\n");
}

test("audit table covers exactly the 26 snapshot modules, counted", () => {
  assert.equal(POSTGRES_SNAPSHOT_MODULES.length, 26);
  assert.equal(rows.length, 26, "one audit row per snapshot module");
  assert.deepEqual(rows.map((r) => r.module).sort(),
    [...POSTGRES_SNAPSHOT_MODULES].sort());
  const counts = {};
  for (const r of rows) counts[r.category] = (counts[r.category] ?? 0) + 1;
  assert.deepEqual(counts, { A: 7, B: 2, C: 2, D: 15 });
  assert.ok(counts.A >= 5,
    "at least 5 modules are app-path write-eligible (category A)");
});

test("category A/B evidence: withTenant tenant writes + FORCE RLS", () => {
  for (const { module, category } of rows) {
    if (category !== "A" && category !== "B") continue;
    const store = storeSource(module);
    assert.match(store, /db\.withTenant\(/,
      `${module}: tenant writes run through db.withTenant`);
    assert.match(migrationSource(module), /FORCE ROW LEVEL SECURITY/,
      `${module}: migrations force RLS on tenant tables`);
    assert.match(migrationSource(module), /CREATE POLICY/,
      `${module}: migrations define tenant policies`);
  }
});

test("category C evidence: RLS exists, store write surface unsplit", () => {
  for (const { module, category } of rows) {
    if (category !== "C") continue;
    assert.match(migrationSource(module), /FORCE ROW LEVEL SECURITY/,
      `${module}: tenant RLS exists`);
    assert.doesNotMatch(storeSource(module), /db\.withTenant\(/,
      `${module}: store does not route tenant writes yet (refactor pending)`);
  }
});

test("category D evidence: no tenant dimension by design", () => {
  for (const { module, category } of rows) {
    if (category !== "D") continue;
    const header = storeSource(module).slice(0, 4000);
    assert.match(header,
      /no tenant_id|no RLS|NOT tenant-scoped|platform-level|no tenant dimension/i,
      `${module}: header states the no-tenant design`);
    assert.doesNotMatch(storeSource(module), /db\.withTenant\(/,
      `${module}: no tenant write surface to route`);
  }
});
