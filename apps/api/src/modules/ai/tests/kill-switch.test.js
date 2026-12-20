import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { AiService, CostLedger, KillSwitch, createRouter } from "../index.js";

function service() {
  const ledger = new CostLedger({ defaultBudgetMicro: 1_000_000 });
  const router = createRouter([{
    id: "m1", tasks: ["chat"], costPer1kMicro: 100, quality: 50,
    contextTokens: 8000,
  }]);
  let calls = 0;
  const provider = {
    complete: async () => { calls++; return { text: "ok", usageTokens: 10 }; },
  };
  return { svc: new AiService({ provider, router, ledger }), ledger, calls: () => calls };
}

test("kill switch: completions off fails loud, no provider call, no charge; revive works", async () => {
  const { svc, ledger, calls } = service();
  const ok = await svc.complete({ userId: "u1", task: "chat", prompt: "hello" });
  assert.equal(ok.text, "ok");
  assert.equal(calls(), 1);
  const spentBefore = ledger.usage("u1").spentMicro;

  svc.killSwitch.set("completions", false, { by: "ops-1", reason: "provider incident" });
  await assert.rejects(
    svc.complete({ userId: "u1", task: "chat", prompt: "hello" }),
    (err) => err.code === "MODULE_DISABLED");
  assert.equal(calls(), 1, "provider never touched while killed");
  assert.equal(ledger.usage("u1").spentMicro, spentBefore, "nothing charged");
  assert.equal(ledger.usage("u1").reservedMicro, 0, "nothing reserved");
  // Reads stay available.
  assert.equal(svc.killSwitch.snapshot().flags.completions, false);
  assert.ok(ledger.usage("u1").budgetMicro > 0);

  svc.killSwitch.set("completions", true, { by: "ops-1" });
  assert.equal((await svc.complete({ userId: "u1", task: "chat", prompt: "hi" })).text, "ok");
});

test("kill switch: module off implies completions off; actor/reason enforced", async () => {
  const { svc } = service();
  assert.throws(() => svc.killSwitch.set("module", false, { reason: "x" }),
    (err) => err.code === "ACTOR_REQUIRED");
  assert.throws(() => svc.killSwitch.set("module", false, { by: "ops-1" }),
    (err) => err.code === "REASON_REQUIRED");
  assert.throws(() => svc.killSwitch.set("nope", false, { by: "ops-1", reason: "x" }),
    (err) => err.code === "UNKNOWN_FLAG");
  svc.killSwitch.set("module", false, { by: "ops-1", reason: "freeze" });
  assert.equal(svc.killSwitch.isEnabled("completions"), false);
  await assert.rejects(
    svc.complete({ userId: "u1", task: "chat", prompt: "hello" }),
    (err) => err.code === "MODULE_DISABLED");
});

test("kill switch: history replay restores flags (latest per flag wins)", () => {
  const ks = new KillSwitch();
  ks.restoreHistory([
    { flag: "completions", value: false, by: "ops-1", reason: "a", at: "2026-12-20T00:00:00.000Z" },
    { flag: "completions", value: true, by: "ops-1", reason: null, at: "2026-12-20T01:00:00.000Z" },
    { flag: "module", value: false, by: "ops-2", reason: "b", at: "2026-12-20T02:00:00.000Z" },
  ]);
  assert.deepEqual(ks.snapshot().flags, { module: false, completions: true });
  assert.equal(ks.history.length, 3);
});

test("migration 0002: additive history table, platform classification, down drops only it", () => {
  const up = readFileSync(new URL("../migrations/0002_kill_switch_history.sql", import.meta.url), "utf8");
  const down = readFileSync(new URL("../migrations/0002_kill_switch_history.down.sql", import.meta.url), "utf8");
  assert.match(up, /CREATE TABLE ai_kill_switch_history/);
  assert.match(up, /flag IN \('module', 'completions'\)/);
  assert.match(up, /CHECK \(value OR reason IS NOT NULL\)/);
    assert.doesNotMatch(up, /ALTER TABLE \w+ (ENABLE|FORCE) ROW LEVEL SECURITY/,
      "platform module: history gains RLS only module-wide (rls-coverage gate)");
  assert.doesNotMatch(up, /CREATE POLICY/);
  assert.match(down, /DROP TABLE IF EXISTS ai_kill_switch_history/);
  assert.doesNotMatch(down, /DROP TABLE IF EXISTS ai_(models|budgets)/);
});
