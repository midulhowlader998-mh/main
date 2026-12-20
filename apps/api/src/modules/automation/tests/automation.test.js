import { test } from "node:test";
import assert from "node:assert/strict";
import { AutomationService, validateWorkflow, validateCron, signWebhook, verifyWebhook,
  DefinitionRegistry, evaluateCondition, resolveTemplates } from "../index.js";

const T = "tenant-1", U = "user-1";
function svc(opts = {}) {
  let clock = new Date("2026-12-20T10:00:00Z"); let n = 0;
  const s = new AutomationService({ now: () => clock, idGen: () => `id-${++n}`,
    sleep: async () => {}, ...opts });
  s.advance = (sec) => { clock = new Date(clock.getTime() + sec * 1000); };
  s.clock = () => clock;
  return s;
}
const simpleDef = (over = {}) => ({
  name: "Welcome flow",
  trigger: { type: "manual", config: {} },
  steps: [
    { id: "shape", action: "transform", config: { mapping: { greeting: "Hello {{trigger.name}}", amount: "{{trigger.amount}}" } }, next: "note" },
    { id: "note", action: "log", config: { message: "done {{steps.shape.output.greeting}}" } },
  ],
  ...over,
});
function enabled(s, def = simpleDef(), tenantId = T) {
  const wf = s.createWorkflow({ tenantId, actorId: U, definition: def });
  s.setWorkflowStatus({ tenantId, actorId: U, workflowId: wf.id, status: "enabled" });
  return wf;
}

// ---- validation ---------------------------------------------------------
test("valid workflow normalizes defaults and estimates cost", () => {
  const v = validateWorkflow(simpleDef(), new DefinitionRegistry());
  assert.equal(v.ok, true, v.errors.join(";"));
  assert.equal(v.value.entryStepId, "shape");
  assert.equal(v.estimatedMaxCostUnits, 2);
  assert.equal(v.value.steps[1].next, null);
});
test("code/script actions and keys are forbidden", () => {
  const r = new DefinitionRegistry();
  for (const action of ["code","script","eval","shell","sql"]) {
    const v = validateWorkflow(simpleDef({ steps: [{ id: "a", action, config: {} }] }), r);
    assert.equal(v.ok, false); assert.match(v.errors.join(" "), /forbidden/);
  }
  const v = validateWorkflow(simpleDef({ steps: [{ id: "a", action: "log", config: { message: "x", script: "evil()" } }] }), r);
  assert.equal(v.ok, false); assert.match(v.errors.join(" "), /forbidden key|unknown field/);
  assert.throws(() => r.register({ kind: "action", id: "mine", costUnits: 1, handler: "evil()" }), /must not carry handler/);
  assert.throws(() => r.register({ kind: "action", id: "eval", costUnits: 1 }), /forbidden/);
});
test("graph rules: cycle, unreachable, unknown ref, condition branches", () => {
  const r = new DefinitionRegistry();
  const cyc = validateWorkflow(simpleDef({ steps: [
    { id: "a", action: "log", config: { message: "x" }, next: "b" },
    { id: "b", action: "log", config: { message: "y" }, next: "a" }] }), r);
  assert.match(cyc.errors.join(" "), /cycle/);
  const un = validateWorkflow(simpleDef({ steps: [
    { id: "a", action: "log", config: { message: "x" } },
    { id: "b", action: "log", config: { message: "y" } }] }), r);
  assert.match(un.errors.join(" "), /unreachable/);
  const ref = validateWorkflow(simpleDef({ steps: [
    { id: "a", action: "log", config: { message: "x" }, next: "nope" }] }), r);
  assert.match(ref.errors.join(" "), /unknown step/);
  const cond = validateWorkflow(simpleDef({ steps: [
    { id: "a", action: "condition", config: { condition: { field: "trigger.x", op: "eq", value: 1 } } }] }), r);
  assert.match(cond.errors.join(" "), /onTrue is required/);
});
test("config schema strictness, cron, timezone, url, headers, templates", () => {
  const r = new DefinitionRegistry();
  assert.equal(validateCron("*/15 9-17 * * 1-5"), null);
  assert.match(validateCron("61 * * * *"), /out of range/);
  assert.match(validateCron("* * * *"), /5 fields/);
  const bad = (def) => validateWorkflow(def, r).errors.join(" ");
  assert.match(bad(simpleDef({ trigger: { type: "schedule", config: { cron: "0 9 * * *", timezone: "Mars/Olympus" } } })), /timezone/);
  assert.match(bad(simpleDef({ steps: [{ id: "a", action: "http_request",
    config: { url: "http://169.254.169.254/latest", method: "GET" } }] })), /public https/);
  assert.match(bad(simpleDef({ steps: [{ id: "a", action: "http_request",
    config: { url: "https://api.example.com", method: "GET", headers: { Authorization: "Bearer x" } } }] })), /forbidden header/);
  assert.match(bad(simpleDef({ steps: [{ id: "a", action: "log",
    config: { message: "{{trigger.constructor}}" } }] })), /invalid template/);
  assert.match(bad(simpleDef({ steps: [{ id: "a", action: "log",
    config: { message: "{{steps.ghost.output.x}}" } }] })), /unknown step/);
  assert.match(bad(simpleDef({ steps: [{ id: "a", action: "delay", config: { seconds: 99999999 } }] })), />=|<=/);
  assert.match(bad(simpleDef({ limits: { maxCostUnitsPerRun: 1 } })), /exceeds limits/);
});
test("expressions: typed whole-template, embedded, conditions", () => {
  const ctx = { trigger: { amount: 150, tags: ["a"] }, vars: {}, steps: {} };
  assert.equal(resolveTemplates("{{trigger.amount}}", ctx), 150);
  assert.equal(resolveTemplates("amt={{trigger.amount}}", ctx), "amt=150");
  assert.equal(evaluateCondition({ field: "trigger.amount", op: "gt", value: 100 }, ctx), true);
  assert.equal(evaluateCondition({ field: "trigger.tags", op: "contains", value: "a" }, ctx), true);
  assert.throws(() => evaluateCondition({ field: "trigger.amount", op: "gt", value: "x" }, ctx), /needs numbers/);
});

// ---- engine -------------------------------------------------------------
test("run succeeds end to end with outputs, logs, cost", async () => {
  const s = svc(); const wf = enabled(s);
  const { run } = s.triggerRun({ tenantId: T, workflowId: wf.id, payload: { name: "Midul", amount: 42 } });
  const done = await s.executeRun(T, run.id);
  assert.equal(done.status, "succeeded");
  assert.deepEqual(done.steps[0].output, { greeting: "Hello Midul", amount: 42 });
  assert.equal(done.logs[0].message, "done Hello Midul");
  assert.equal(done.costUnits, 2); assert.equal(done.executedSteps, 2);
  assert.equal(s.quotaUsage(T).usage.runs, 1);
  // terminal re-execute is a no-op
  assert.equal((await s.executeRun(T, run.id)).status, "succeeded");
  assert.equal(s.quotaUsage(T).usage.runs, 1);
});
test("condition branches and skipped step", async () => {
  const s = svc();
  const wf = enabled(s, simpleDef({ steps: [
    { id: "check", action: "condition", config: { condition: { field: "trigger.amount", op: "gte", value: 100 } },
      onTrue: "big", onFalse: "small" },
    { id: "big", action: "log", config: { message: "big" } },
    { id: "small", action: "log", config: { message: "small" } }] }));
  const { run } = s.triggerRun({ tenantId: T, workflowId: wf.id, payload: { amount: 5 } });
  const done = await s.executeRun(T, run.id);
  assert.equal(done.status, "succeeded");
  assert.equal(done.steps.find((x) => x.id === "small").status, "succeeded");
  assert.equal(done.steps.find((x) => x.id === "big").status, "skipped");
});
test("no handler = no_handler, never fake success", async () => {
  const s = svc();
  const wf = enabled(s, simpleDef({ steps: [
    { id: "mail", action: "send_email", config: { to: "a@b.com", subject: "Hi", body: "x" } }] }));
  const { run } = s.triggerRun({ tenantId: T, workflowId: wf.id, payload: {} });
  const done = await s.executeRun(T, run.id);
  assert.equal(done.status, "failed"); assert.equal(done.reason, "no_handler");
  assert.equal(done.steps[0].status, "no_handler");
});
test("handler gets stable idempotency key; retry on retryable only", async () => {
  const keys = []; let calls = 0;
  const s = svc({ handlers: { create_record: async (cfg, meta) => {
    keys.push(meta.idempotencyKey); calls++;
    if (calls === 1) throw Object.assign(new Error("boom"), { statusCode: 503 });
    return { id: "rec-1", ...cfg.fields };
  } } });
  const wf = enabled(s, simpleDef({ steps: [
    { id: "make", action: "create_record", config: { collection: "leads", fields: { name: "{{trigger.name}}" } },
      retry: { maxAttempts: 3, backoffMs: 1 } }] }));
  const { run } = s.triggerRun({ tenantId: T, workflowId: wf.id, payload: { name: "A" } });
  const done = await s.executeRun(T, run.id);
  assert.equal(done.status, "succeeded"); assert.equal(calls, 2);
  assert.equal(keys[0], keys[1]); assert.equal(keys[0], `${run.id}:make`);
  assert.equal(done.steps[0].attempts.length, 2);
  assert.equal(s.quotaUsage(T).usage.costUnits, 4); // both attempts metered
});
test("permanent handler error fails; onError continue proceeds", async () => {
  const s = svc({ handlers: { send_notification: async () => {
    throw Object.assign(new Error("bad recipient"), { statusCode: 400 }); } } });
  const wf = enabled(s, simpleDef({ steps: [
    { id: "n", action: "send_notification", config: { channel: "email", recipient: "x", templateId: "welcome" },
      onError: "continue", next: "after", retry: { maxAttempts: 3 } },
    { id: "after", action: "log", config: { message: "continued" } }] }));
  const { run } = s.triggerRun({ tenantId: T, workflowId: wf.id, payload: {} });
  const done = await s.executeRun(T, run.id);
  assert.equal(done.status, "succeeded");
  assert.equal(done.steps[0].status, "failed"); assert.equal(done.steps[0].attempts.length, 1);
});
test("delay parks as waiting, resumes after clock advances", async () => {
  const s = svc();
  const wf = enabled(s, simpleDef({ steps: [
    { id: "wait", action: "delay", config: { seconds: 3600 }, next: "note" },
    { id: "note", action: "log", config: { message: "after" } }] }));
  const { run } = s.triggerRun({ tenantId: T, workflowId: wf.id, payload: {} });
  const waiting = await s.executeRun(T, run.id);
  assert.equal(waiting.status, "waiting"); assert.ok(waiting.resumeAt);
  assert.equal((await s.executeRun(T, run.id)).status, "waiting"); // not due
  s.advance(3601);
  const done = await s.executeRun(T, run.id);
  assert.equal(done.status, "succeeded");
  assert.equal(done.steps[0].output.delayedSeconds, 3600);
});
test("idempotent trigger dedupes; payload conflict rejected", async () => {
  const s = svc(); const wf = enabled(s);
  const a = s.triggerRun({ tenantId: T, workflowId: wf.id, payload: { name: "A", amount: 1 }, idempotencyKey: "k1" });
  const b = s.triggerRun({ tenantId: T, workflowId: wf.id, payload: { name: "A", amount: 1 }, idempotencyKey: "k1" });
  assert.equal(b.deduplicated, true); assert.equal(a.run.id, b.run.id);
  assert.throws(() => s.triggerRun({ tenantId: T, workflowId: wf.id,
    payload: { name: "B", amount: 1 }, idempotencyKey: "k1" }), /different payload/);
});
test("quota caps: runs, cost mid-run, per-run limits, concurrency", async () => {
  const s = svc({ quotaDefaults: { maxRunsPerPeriod: 1, maxStepsPerPeriod: 100,
    maxCostUnitsPerPeriod: 100, maxConcurrentRuns: 5 } });
  const wf = enabled(s);
  const r1 = s.triggerRun({ tenantId: T, workflowId: wf.id, payload: { name: "A", amount: 1 } }).run;
  assert.equal((await s.executeRun(T, r1.id)).status, "succeeded");
  const r2 = s.triggerRun({ tenantId: T, workflowId: wf.id, payload: { name: "A", amount: 1 } }).run;
  const done2 = await s.executeRun(T, r2.id);
  assert.equal(done2.status, "quota_exceeded"); assert.equal(done2.reason, "quota_runs");
  assert.ok(done2.steps.every((x) => x.status === "skipped"));

  const s2 = svc({ quotaDefaults: { maxCostUnitsPerPeriod: 1 } });
  const wf2 = enabled(s2);
  const r3 = s2.triggerRun({ tenantId: T, workflowId: wf2.id, payload: { name: "A", amount: 1 } }).run;
  const done3 = await s2.executeRun(T, r3.id);
  assert.equal(done3.status, "quota_exceeded");
  assert.equal(done3.steps[0].status, "succeeded");       // cost 1 charged
  assert.equal(done3.steps[1].status, "quota_exceeded");  // never ran
});
test("kill-switch holds runs, resumes after re-enable; actor+reason required", async () => {
  const s = svc(); const wf = enabled(s);
  assert.throws(() => s.setKillSwitch("executions", false, { by: "ops" }), /reason/);
  s.setKillSwitch("executions", false, { by: "ops", reason: "incident" });
  const { run } = s.triggerRun({ tenantId: T, workflowId: wf.id, payload: { name: "A", amount: 1 } });
  assert.equal(run.status, "held_disabled");
  assert.equal((await s.executeRun(T, run.id)).status, "held_disabled");
  assert.equal(s.quotaUsage(T).usage.runs, 0); // not charged while held
  s.setKillSwitch("executions", true, { by: "ops" });
  assert.equal((await s.executeRun(T, run.id)).status, "succeeded");
});
test("cancel queued run; tenant isolation; trigger mismatch; event filter", async () => {
  const s = svc(); const wf = enabled(s);
  const { run } = s.triggerRun({ tenantId: T, workflowId: wf.id, payload: { name: "A", amount: 1 } });
  assert.equal(s.cancelRun({ tenantId: T, actorId: U, runId: run.id }).status, "cancelled");
  assert.throws(() => s.getRun("other-tenant", run.id), /not found/);
  assert.throws(() => s.triggerRun({ tenantId: T, workflowId: wf.id, payload: {}, source: "webhook" }), /cannot fire/);
  const ev = enabled(s, simpleDef({ trigger: { type: "event",
    config: { event: "order.paid", filter: { currency: "BDT" } } } }));
  assert.equal(s.triggerRun({ tenantId: T, workflowId: ev.id, payload: { currency: "USD" } }).matched, false);
  assert.equal(s.triggerRun({ tenantId: T, workflowId: ev.id, payload: { currency: "BDT", name: "A", amount: 1 } }).matched, true);
  const draft = s.createWorkflow({ tenantId: T, actorId: U, definition: simpleDef() });
  assert.throws(() => s.triggerRun({ tenantId: T, workflowId: draft.id, payload: {} }), /not enabled|is draft/);
});

// ---- webhooks -----------------------------------------------------------
test("webhook sign/verify: ok, tamper, stale, malformed", () => {
  const { header, body } = signWebhook("test-only-webhook-secret-0123456789abcdef", { a: 1 }, 1000);
  assert.equal(verifyWebhook("test-only-webhook-secret-0123456789abcdef", body, header, { nowSec: 1100 }).ok, true);
  assert.equal(verifyWebhook("test-only-webhook-secret-0123456789abcdef", '{"a":2}', header, { nowSec: 1100 }).reason, "mismatch");
  assert.equal(verifyWebhook("test-only-webhook-secret-0123456789abcdef", body, header, { nowSec: 2000 }).reason, "stale");
  assert.equal(verifyWebhook("test-only-webhook-secret-0123456789abcdef", body, "junk", { nowSec: 1000 }).reason, "malformed");
});
test("SEC-26: empty/short webhook secret never signs or verifies", () => {
  for (const weak of ["", "x", "x".repeat(31)]) {
    assert.throws(() => signWebhook(weak, { a: 1 }, 1000), (e) => e.code === "WEAK_WEBHOOK_SECRET");
    assert.equal(verifyWebhook(weak, "{}", "t=1000,v1=" + "0".repeat(64), { nowSec: 1000 }).reason, "weak_secret");
  }
});
test("inbound webhook verifies, dedupes replay, rejects bad signature", async () => {
  const s = svc({ secretResolver: async (ref) => (ref === "wh-secret-1" ? "test-only-inbound-secret-0123456789abcdef" : null) });
  const wf = enabled(s, simpleDef({ trigger: { type: "webhook", config: { secretRef: "wh-secret-1" } } }));
  const body = JSON.stringify({ name: "Hook", amount: 7 });
  const { header } = signWebhook("test-only-inbound-secret-0123456789abcdef", body, Math.floor(s.clock().getTime() / 1000));
  const a = await s.receiveWebhook({ tenantId: T, workflowId: wf.id, rawBody: body, signatureHeader: header, eventId: "evt-1" });
  const b = await s.receiveWebhook({ tenantId: T, workflowId: wf.id, rawBody: body, signatureHeader: header, eventId: "evt-1" });
  assert.equal(b.deduplicated, true); assert.equal(a.run.id, b.run.id);
  assert.equal((await s.executeRun(T, a.run.id)).status, "succeeded");
  await assert.rejects(s.receiveWebhook({ tenantId: T, workflowId: wf.id, rawBody: body,
    signatureHeader: "t=1,v1=deadbeef", eventId: "evt-2" }), /signature/);
});
test("outbound send_webhook is engine-signed; no transport = no_handler", async () => {
  let delivered = null;
  const s = svc({ secretResolver: async () => "test-only-outbound-secret-0123456789abcde",
    handlers: { send_webhook: async (payload) => { delivered = payload; return { status: 200 }; } } });
  const wf = enabled(s, simpleDef({ steps: [
    { id: "hook", action: "send_webhook", config: { url: "https://hooks.example.com/x",
      secretRef: "out-1", payload: { total: "{{trigger.amount}}" } } }] }));
  const { run } = s.triggerRun({ tenantId: T, workflowId: wf.id, payload: { amount: 99 } });
  assert.equal((await s.executeRun(T, run.id)).status, "succeeded");
  const verdict = verifyWebhook("test-only-outbound-secret-0123456789abcde", delivered.body,
    delivered.headers["x-automation-signature"], { nowSec: Math.floor(s.clock().getTime() / 1000) });
  assert.equal(verdict.ok, true);
  assert.equal(JSON.parse(delivered.body).data.total, 99);
  assert.ok(!JSON.stringify(delivered).includes("test-only-outbound-secret-0123456789abcde"));
});

// ---- marketplace --------------------------------------------------------
const tplArgs = (wfId, over = {}) => ({ tenantId: T, actorId: U, workflowId: wfId,
  slug: "welcome-flow", name: { bn: "স্বাগতম ফ্লো", en: "Welcome flow" },
  description: { bn: "বর্ণনা", en: "Description" }, category: "communication", ...over });
test("publish strips secrets, review gate, install maps secrets", async () => {
  const s = svc();
  const wf = enabled(s, simpleDef({ trigger: { type: "webhook", config: { secretRef: "my-real-ref" } },
    steps: [{ id: "hook", action: "send_webhook", config: { url: "https://hooks.example.com/x",
      secretRef: "my-real-ref", payload: { a: 1 } } }] }));
  const tpl = s.publishTemplate(tplArgs(wf.id));
  assert.equal(tpl.status, "pending_review");
  assert.ok(!JSON.stringify(tpl).includes("my-real-ref"));
  assert.equal(tpl.requiredSecrets.length, 1); // same ref deduped
  assert.throws(() => s.reviewTemplate({ reviewerId: U, templateId: tpl.id, decision: "approved" }), /own template/);
  assert.throws(() => s.installTemplate({ tenantId: "buyer", actorId: "b1", templateId: tpl.id,
    secretMapping: { secret_1: "buyer-ref" } }), /not found|not approved/);
  s.reviewTemplate({ reviewerId: "ops-1", templateId: tpl.id, decision: "approved" });
  assert.throws(() => s.installTemplate({ tenantId: "buyer", actorId: "b1", templateId: tpl.id }),
    /secret placeholders/);
  const { install, workflow } = s.installTemplate({ tenantId: "buyer", actorId: "b1",
    templateId: tpl.id, secretMapping: { secret_1: "buyer-ref" } });
  assert.equal(workflow.status, "draft");
  assert.equal(workflow.definition.trigger.config.secretRef, "buyer-ref");
  assert.equal(install.templateVersion, "1.0.0");
  assert.equal(s.listTemplates({ tenantId: "buyer" })[0].installs, 1);
  assert.throws(() => s.publishTemplate(tplArgs(wf.id)), /already at/);
});
test("paid template needs exact verified payment; BN+EN mandatory", () => {
  const s = svc(); const wf = enabled(s);
  assert.throws(() => s.publishTemplate(tplArgs(wf.id, { name: { en: "Only EN" } })), /bn and en/);
  const tpl = s.publishTemplate(tplArgs(wf.id, { priceMinor: 50000, currency: "BDT" }));
  s.reviewTemplate({ reviewerId: "ops-1", templateId: tpl.id, decision: "approved" });
  assert.throws(() => s.installTemplate({ tenantId: "buyer", actorId: "b1", templateId: tpl.id }), /PAYMENT|payment/);
  assert.throws(() => s.installTemplate({ tenantId: "buyer", actorId: "b1", templateId: tpl.id,
    paymentConfirmation: { provider: "bkash", reference: "r1", amountMinor: 1, currency: "BDT" } }), /payment/);
  const { install } = s.installTemplate({ tenantId: "buyer", actorId: "b1", templateId: tpl.id,
    paymentConfirmation: { provider: "bkash", reference: "r1", amountMinor: 50000, currency: "BDT" } });
  assert.equal(install.paymentReference, "r1");
});
test("custom definition registration + handler; stats", async () => {
  const s = svc({ handlers: { crm_upsert: async (cfg) => ({ ok: true, email: cfg.email }) } });
  s.registerDefinition({ kind: "action", id: "crm_upsert", costUnits: 3, scopes: ["records.write"],
    fields: { email: { type: "string", required: true, maxLength: 320 } } });
  assert.throws(() => s.registerDefinition({ kind: "action", id: "crm_upsert", costUnits: 1 }), /already/);
  const wf = enabled(s, simpleDef({ steps: [
    { id: "crm", action: "crm_upsert", config: { email: "{{trigger.email}}" } }] }));
  const { run } = s.triggerRun({ tenantId: T, workflowId: wf.id, payload: { email: "a@b.com" } });
  assert.equal((await s.executeRun(T, run.id)).status, "succeeded");
  const stats = s.stats(T);
  assert.equal(stats.runsByStatus.succeeded, 1);
  assert.equal(stats.killSwitch.executions, true);
});

test("concurrency cap queues second run; kill-switch mid-run holds", async () => {
  let release; const gate = new Promise((r) => { release = r; });
  const s = svc({ quotaDefaults: { maxConcurrentRuns: 1 },
    handlers: { create_record: async () => { await gate; return { id: "x" }; } } });
  const wf = enabled(s, simpleDef({ steps: [
    { id: "make", action: "create_record", config: { collection: "leads", fields: {} }, next: "note" },
    { id: "note", action: "log", config: { message: "hi" } }] }));
  const r1 = s.triggerRun({ tenantId: T, workflowId: wf.id, payload: {} }).run;
  const r2 = s.triggerRun({ tenantId: T, workflowId: wf.id, payload: {} }).run;
  const p1 = s.executeRun(T, r1.id);
  const queued = await s.executeRun(T, r2.id);
  assert.equal(queued.status, "queued"); assert.equal(queued.reason, "concurrency_limit");
  s.setKillSwitch("executions", false, { by: "ops", reason: "pause" });
  release();
  const held = await p1; // handler finished, next step held by kill-switch
  assert.equal(held.status, "held_disabled");
  assert.equal(held.steps[0].status, "succeeded");
  s.setKillSwitch("executions", true, { by: "ops" });
  assert.equal((await s.executeRun(T, r1.id)).status, "succeeded");
  assert.equal((await s.executeRun(T, r2.id)).status, "succeeded");
});
test("onError goto, version conflict, template-injected SSRF, oversize output", async () => {
  const s = svc({ handlers: {
    send_email: async () => { throw Object.assign(new Error("nope"), { statusCode: 400 }); },
    http_request: async () => ({ ok: true }),
    create_record: async () => ({ blob: "x".repeat(70000) }),
  } });
  const wf = enabled(s, simpleDef({ steps: [
    { id: "mail", action: "send_email", config: { to: "a@b.com", subject: "s", body: "b" },
      onError: { goto: "fallback" }, next: "never" },
    { id: "never", action: "log", config: { message: "never" } },
    { id: "fallback", action: "log", config: { message: "fallback" } }] }));
  const { run } = s.triggerRun({ tenantId: T, workflowId: wf.id, payload: {} });
  const done = await s.executeRun(T, run.id);
  assert.equal(done.status, "succeeded");
  assert.equal(done.steps.find((x) => x.id === "fallback").status, "succeeded");
  assert.equal(done.steps.find((x) => x.id === "never").status, "skipped");
  assert.throws(() => s.updateWorkflow({ tenantId: T, actorId: U, workflowId: wf.id,
    definition: simpleDef(), expectedVersion: 99 }), /version/);

  const wf2 = enabled(s, simpleDef({ steps: [
    { id: "call", action: "http_request", config: { url: "{{trigger.url}}", method: "GET" } }] }));
  const r2 = s.triggerRun({ tenantId: T, workflowId: wf2.id,
    payload: { url: "https://127.0.0.1/admin" } }).run;
  const done2 = await s.executeRun(T, r2.id);
  // SEC-21: schema url validation now refuses the private host at
  // config-check time (CONFIG_INVALID) before the engine's own guard.
  assert.equal(done2.status, "failed"); assert.equal(done2.steps[0].errorCode, "CONFIG_INVALID");

  const wf3 = enabled(s, simpleDef({ steps: [
    { id: "make", action: "create_record", config: { collection: "leads", fields: {} } }] }));
  const r3 = s.triggerRun({ tenantId: T, workflowId: wf3.id, payload: {} }).run;
  const done3 = await s.executeRun(T, r3.id);
  assert.equal(done3.steps[0].errorCode, "OUTPUT_TOO_LARGE");
});
