import { test } from "node:test";
import assert from "node:assert/strict";
// Real packages/db adapter over a recording fake pool. No live
// PostgreSQL is claimed.
import { createPostgresAdapter } from "../../../../../../packages/db/src/index.js";
import { PostgresAutomationStore } from "../postgres-store.js";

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
  return { store: new PostgresAutomationStore(createPostgresAdapter({ pool })), calls, queue };
}

const AT = "2026-12-20T10:00:00.000Z";
const definition = {
  name: "Welcome flow",
  trigger: { type: "manual", config: {} },
  steps: [{ id: "s1", action: "notify.send", config: {} }],
};
const workflow = {
  id: "wf_1", tenantId: "tenant-1", ownerId: "owner-1", name: "Welcome flow",
  status: "enabled", version: 1, definition, estimatedMaxCostUnits: 5,
  createdAt: AT, updatedAt: AT,
};
const run = {
  id: "run_1", tenantId: "tenant-1", workflowId: "wf_1", workflowVersion: 1,
  status: "queued", reason: null, source: "manual",
  idempotencyKey: "key-1", payloadHash: "hash-1",
  context: { trigger: {}, vars: {}, steps: { s1: { output: null, status: "pending" } } },
  steps: [{ id: "s1", action: "notify.send", status: "pending", attempts: [],
    output: null, error: null, errorCode: null, reason: null,
    startedAt: null, finishedAt: null }],
  logs: [], executedSteps: 0, costUnits: 0, runQuotaCharged: false,
  cancelRequested: false, nextStepId: null, resumeAt: null,
  createdAt: AT, updatedAt: AT, startedAt: null, finishedAt: null,
};
const runRow = {
  id: "run_1", tenant_id: "tenant-1", workflow_id: "wf_1",
  workflow_version: 1, status: "queued", reason: null, source: "manual",
  idempotency_key: "key-1", payload_hash: "hash-1", context: run.context,
  logs: [], executed_steps: 0, cost_units: 0, run_quota_charged: false,
  cancel_requested: false, next_step_id: null, resume_at: null,
  created_at: new Date(AT), updated_at: new Date(AT),
  started_at: null, finished_at: null,
};

test("constructor refuses a missing packages/db adapter", () => {
  assert.throws(() => new PostgresAutomationStore(null), TypeError);
  assert.throws(() => new PostgresAutomationStore({}), TypeError);
});

test("upsertWorkflow runs in tenant RLS context", async () => {
  const { store, calls } = fakeStore([
    { match: "INSERT INTO automation_workflows", rows: [{
      id: "wf_1", tenant_id: "tenant-1", owner_id: "owner-1",
      name: "Welcome flow", status: "enabled", version: 1,
      definition, estimated_max_cost_units: 5,
      created_at: new Date(AT), updated_at: new Date(AT) }] },
  ]);
  assert.deepEqual(await store.upsertWorkflow(workflow), workflow);
  assert.match(calls[1].sql, /set_config\('app\.tenant_id'/);
  assert.deepEqual(calls[1].params, ["tenant-1"]);
});

test("saveRun insertOnly deduplicates by key+payload, conflicts on new payload", async () => {
  const { store } = fakeStore([
    { match: "INSERT INTO automation_runs", rows: [runRow] },
    { match: "DELETE FROM automation_run_steps" },
    { match: "INSERT INTO automation_run_steps" },
    { match: "INSERT INTO automation_runs", rows: [] },
    { match: "FROM automation_runs WHERE tenant_id", rows: [runRow] },
    { match: "INSERT INTO automation_runs", rows: [] },
    { match: "FROM automation_runs WHERE tenant_id",
      rows: [{ ...runRow, payload_hash: "hash-2" }] },
  ]);
  assert.equal((await store.saveRun(run, { insertOnly: true })).deduplicated, false);
  assert.equal((await store.saveRun(run, { insertOnly: true })).deduplicated, true);
  await assert.rejects(store.saveRun(run, { insertOnly: true }),
    (err) => err.code === "IDEMPOTENCY_CONFLICT");
});

test("hydrate: workflow/run/quota/kill-switch restored, idempotency index rebuilt", async () => {
  const { store, queue } = fakeStore([
    { match: "FROM automation_workflows ORDER BY", rows: [{
      id: "wf_1", tenant_id: "tenant-1", owner_id: "owner-1",
      name: "Welcome flow", status: "enabled", version: 1, definition,
      estimated_max_cost_units: 5, created_at: new Date(AT),
      updated_at: new Date(AT) }] },
    { match: "FROM automation_templates ORDER BY", rows: [] },
    { match: "FROM automation_installs ORDER BY", rows: [] },
    { match: "FROM automation_runs ORDER BY", rows: [runRow] },
    { match: "FROM automation_run_steps ORDER BY", rows: [{
      run_id: "run_1", step_id: "s1", action: "notify.send",
      status: "pending", attempts: [], output: null, error: null,
      error_code: null, reason: null, started_at: null, finished_at: null }] },
    { match: "FROM automation_quota_usage ORDER BY", rows: [{
      tenant_id: "tenant-1", period: "2026-12", runs: 3, steps: 7,
      cost_units: 42, limits: { maxRunsPerPeriod: 10, maxStepsPerPeriod: 100,
        maxCostUnitsPerPeriod: 1000, maxConcurrentRuns: 2 } }] },
    { match: "FROM automation_audit_log ORDER BY", rows: [] },
    { match: "FROM automation_kill_switches", rows: [
      { scope: "executions", enabled: false }] },
  ]);
  const service = await store.hydrate({
    serviceOptions: { now: () => new Date(AT) } });
  assert.equal(queue.length, 0);
  assert.equal(service.getWorkflow("tenant-1", "wf_1").status, "enabled");
  assert.equal(service.getRun("tenant-1", "run_1").steps[0].action, "notify.send");
  assert.equal(service.quotaUsage("tenant-1").usage.runs, 3);
  assert.equal(service.quotaUsage("tenant-1").limits.maxRunsPerPeriod, 10);
  assert.equal(service.killSwitch.isEnabled("executions"), false);
  // Another tenant cannot see the workflow.
  assert.throws(() => service.getWorkflow("tenant-2", "wf_1"),
    (err) => err.code === "WORKFLOW_NOT_FOUND");
});
