import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

// Static migration proof: no live PostgreSQL exists in this workspace, so
// these tests pin the SQL to the module's honesty rules instead of
// claiming a server applied it. Runner-level proof:
// packages/db/tests/apply-proof.test.js.

const up = readFileSync(new URL("../migrations/0001_ai.sql", import.meta.url), "utf8");
const down = readFileSync(new URL("../migrations/0001_ai.down.sql", import.meta.url), "utf8");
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
    "ai_models", "ai_budgets", "ai_reservations",
    "ai_requests", "ai_eval_runs", "ai_eval_results",
  ]);
  assert.deepEqual(tablesOf(down, "DROP"), [...created].reverse());
  for (const m of up.matchAll(/REFERENCES ([a-z_]+)/g))
    assert.ok(created.includes(m[1]), `foreign reference to ${m[1]}`);
});

test("no invented catalogue, no learner text, integer micro-USD only", () => {
  assert.doesNotMatch(up, /INSERT INTO ai_models/);
  assert.doesNotMatch(up, /^\s+(prompt|response|completion_text|body)\s+text/m);
  assert.doesNotMatch(up, /^\s+\w+\s+(real|double precision|float)\b/mi);
  assert.match(up, /cost_per_1k_micro bigint NOT NULL CHECK \(cost_per_1k_micro >= 0\)/);
  assert.match(up, /quality\s+numeric\(5,2\) NOT NULL CHECK \(quality BETWEEN 0 AND 100\)/);
});

test("budget ledger invariants mirror quota.js", () => {
  for (const status of ["reserved", "settled", "released"])
    assert.ok(up.includes(`'${status}'`), status);
  assert.match(up, /ai_reservations_budget_guard/);
  assert.match(up, /spent \+ held \+ NEW\.estimated_micro > budget/);
  assert.match(up, /charged_micro <= actual_micro/);
  assert.match(up, /NOT capped OR charged_micro < actual_micro/);
  // Success requires model + usage + charge; failures must name an error.
  assert.match(up, /status <> 'succeeded'/);
  assert.match(up, /status = 'succeeded' OR error_code IS NOT NULL/);
  assert.doesNotMatch(up, /ON DELETE CASCADE/);
});
