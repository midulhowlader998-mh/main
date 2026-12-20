import { test } from "node:test";
import assert from "node:assert/strict";
// Real packages/db adapter over a recording fake pool. No live
// PostgreSQL is claimed.
import { createPostgresAdapter } from "../../../../../../packages/db/src/index.js";
import { PostgresAiStore } from "../postgres-store.js";

function fakeStore(script) {
  const calls = [];
  const queue = [...script];
  async function query(text, params = []) {
    calls.push({ sql: text, params });
    if (["BEGIN", "COMMIT", "ROLLBACK"].includes(text.trim()) ||
        text.includes("set_config('app.tenant_id'")) {
      return { rows: [], rowCount: 0 };
    }
    const entry = queue.shift();
    assert.ok(entry, `unscripted statement: ${text}`);
    assert.ok(text.includes(entry.match),
      `expected statement containing ${JSON.stringify(entry.match)}, got: ${text}`);
    if (entry.error) throw entry.error;
    return { rows: entry.rows ?? [], rowCount: (entry.rows ?? []).length };
  }
  const pool = {
    query,
    async connect() { return { query, release() {} }; },
    async end() {},
  };
  return { store: new PostgresAiStore(createPostgresAdapter({ pool })), calls, queue };
}

const AT = "2026-12-20T10:00:00.000Z";
const modelRow = {
  id: "model-a", tasks: ["tutor"], cost_per_1k_micro: "500",
  quality: "80.00", context_tokens: 8192, active: true,
  created_at: new Date(AT), updated_at: new Date(AT),
};
const reservationRow = {
  id: "res_3", user_id: "user-1", model_id: "model-a", task: "tutor",
  estimated_micro: "1000", status: "reserved", actual_micro: null,
  charged_micro: null, capped: false, created_at: new Date(AT),
  settled_at: null, released_at: null,
};

test("constructor refuses a missing packages/db adapter", () => {
  assert.throws(() => new PostgresAiStore(null), TypeError);
  assert.throws(() => new PostgresAiStore({}), TypeError);
});

test("hydrateRouter: no active model is null, never a fake default", async () => {
  const empty = fakeStore([{ match: "FROM ai_models WHERE active", rows: [] }]);
  assert.equal(await empty.store.hydrateRouter(), null);
  const { store } = fakeStore([
    { match: "FROM ai_models WHERE active", rows: [modelRow] }]);
  const router = await store.hydrateRouter();
  assert.equal(router.choose({ task: "tutor" }).id, "model-a");
  assert.equal(router.estimateCostMicro({ costPer1kMicro: 500 }, 2000), 1000);
});

test("reserve ensures budget row first; trigger overspend maps to BUDGET_EXCEEDED", async () => {
  const ok = fakeStore([
    { match: "INSERT INTO ai_budgets" },
    { match: "INSERT INTO ai_reservations", rows: [reservationRow] },
  ]);
  const reserved = await ok.store.reserve({
    id: "res_3", userId: "user-1", modelId: "model-a", task: "tutor",
    estimatedMicro: 1000, defaultBudgetMicro: 5000, at: AT });
  assert.equal(reserved.estimatedMicro, 1000);
  assert.deepEqual(ok.calls[1].params, ["user-1", 5000]);

  const denied = Object.assign(
    new Error("ai budget exceeded for user user-1"), { code: "23514" });
  const { store } = fakeStore([
    { match: "INSERT INTO ai_budgets" },
    { match: "INSERT INTO ai_reservations", error: denied },
  ]);
  await assert.rejects(store.reserve({
    id: "res_4", userId: "user-1", estimatedMicro: 99999,
    defaultBudgetMicro: 5000, at: AT }),
  (err) => err.code === "BUDGET_EXCEEDED");
});

test("settle caps charged at remaining budget and moves spent atomically", async () => {
  const { store, calls } = fakeStore([
    { match: "FROM ai_reservations WHERE id = $1 FOR UPDATE", rows: [reservationRow] },
    { match: "FROM ai_budgets", rows: [{ budget_micro: "5000", spent_micro: "4500" }] },
    { match: "sum(estimated_micro)", rows: [{ held: "200" }] },
    { match: "UPDATE ai_reservations SET status = 'settled'" },
    { match: "UPDATE ai_budgets SET spent_micro" },
  ]);
  // Remaining = 5000 - 4500 - 200 = 300; actual 900 caps to 300.
  assert.deepEqual(await store.settle("res_3", 900, { at: AT }),
    { chargedMicro: 300, capped: true });
  const spent = calls.find((c) => c.sql.includes("spent_micro = spent_micro"));
  assert.deepEqual(spent.params, ["user-1", 300]);
  assert.equal(calls.at(-1).sql, "COMMIT");
});

test("second settle is UNKNOWN_RESERVATION, never a double charge", async () => {
  const { store, calls } = fakeStore([
    { match: "FROM ai_reservations WHERE id = $1 FOR UPDATE",
      rows: [{ ...reservationRow, status: "settled" }] },
  ]);
  await assert.rejects(store.settle("res_3", 100, { at: AT }),
    (err) => err.code === "UNKNOWN_RESERVATION");
  assert.equal(calls.some((c) => c.sql.includes("spent_micro = spent_micro")), false);
  assert.equal(calls.at(-1).sql, "ROLLBACK");
});

test("recordRequest refuses prompt/response text fields before any SQL", async () => {
  const { store, calls } = fakeStore([]);
  await assert.rejects(store.recordRequest({
    id: "req_1", userId: "user-1", task: "tutor", status: "failed",
    errorCode: "AI_TIMEOUT", prompt: "secret learner text" }),
  (err) => err.code === "INVALID_REQUEST");
  assert.equal(calls.length, 0);
});

test("hydrateLedger restores budgets, spend, live holds and seq", async () => {
  const { store, queue } = fakeStore([
    { match: "FROM ai_models", rows: [modelRow] },
    { match: "FROM ai_budgets ORDER BY", rows: [
      { user_id: "user-1", budget_micro: "5000", spent_micro: "1200",
        created_at: new Date(AT), updated_at: new Date(AT) }] },
    { match: "FROM ai_reservations", rows: [reservationRow] },
    { match: "substring(id from", rows: [{ seq: "3" }] },
  ]);
  const ledger = await store.hydrateLedger({ defaultBudgetMicro: 0 });
  assert.equal(queue.length, 0);
  assert.deepEqual(ledger.usage("user-1"),
    { budgetMicro: 5000, spentMicro: 1200, reservedMicro: 1000 });
  // Next reservation id continues the sequence, never re-mints res_3.
  assert.equal(ledger.reserve("user-1", 100), "res_4");
  assert.throws(() => ledger.reserve("user-1", 99999),
    (err) => err.code === "BUDGET_EXCEEDED");
});
