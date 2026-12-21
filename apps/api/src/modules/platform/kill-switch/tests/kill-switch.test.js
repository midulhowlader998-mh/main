// QA (steps 191-194): main flow, screen/API, edge cases. Built from
// the design doc, not from the developer's claims.
import assert from "node:assert/strict";
import test from "node:test";
import { createKillSwitchService } from "../service.js";
import { createKillSwitchRoutes } from "../routes.js";
import { screenForDisabled } from "../screen.js";

const admin = { accountId: "admin-1", role: "platform_admin" };
const member = { accountId: "user-1", role: "member", tenantId: "tenant-a" };
const FLAGS = [
  { key: "ai.completions", category: "provider",
    label: { bn: "এআই উত্তর", en: "AI completions" },
    tenantExceptionsAllowed: true },
  { key: "shop.checkout", category: "feature",
    label: { bn: "দোকানের কেনাকাটা", en: "Shop checkout" } },
];

function make(over = {}) {
  const audit = [];
  const svc = createKillSwitchService({
    flags: FLAGS,
    auditPort: { record: async (e) => { audit.push(e); } },
    ...over,
  });
  return { svc, audit };
}
const off = (svc, key = "ai.completions", extra = {}) =>
  svc.changeFlag(admin, key, { enabled: false, expectedVersion: 1,
    reason: "provider is returning errors for everyone", ...extra });

test("main flow: admin switches off with reason, users get honest message, reopen restores", async () => {
  const { svc, audit } = make();
  assert.equal(svc.evaluate("ai.completions").enabled, true);
  const r = await off(svc);
  assert.equal(r.changed, true);
  assert.equal(r.flag.enabled, false);
  assert.equal(r.flag.version, 2);
  assert.equal(audit.length, 1);
  assert.equal(audit[0].previousEnabled, true);
  assert.equal(audit[0].changedBy, "admin-1");
  const d = svc.evaluate("ai.completions", { tenantId: "tenant-a" });
  assert.equal(d.enabled, false);
  assert.equal(d.source, "global_off");
  assert.match(d.message.bn, /বন্ধ/);
  assert.match(d.message.en, /switched off/);
  assert.throws(() => svc.assertEnabled("ai.completions"),
    (e) => e.code === "FEATURE_DISABLED" && e.statusCode === 503);
  // Other features are untouched: only the broken part stops.
  assert.equal(svc.evaluate("shop.checkout").enabled, true);
  const back = await svc.changeFlag(admin, "ai.completions",
    { enabled: true, expectedVersion: 2,
      reason: "provider recovered and verified end to end" });
  assert.equal(back.flag.enabled, true);
  assert.equal(svc.evaluate("ai.completions").enabled, true);
  const list = svc.listFlags(admin);
  assert.equal(list.changeTotal, 2);
  assert.equal(list.changes[0].newEnabled, true);
});

test("no-op change is honest: no version bump, no audit spam", async () => {
  const { svc, audit } = make();
  const r = await svc.changeFlag(admin, "shop.checkout",
    { enabled: true, expectedVersion: 1,
      reason: "confirming it stays on during incident" });
  assert.equal(r.changed, false);
  assert.equal(r.flag.version, 1);
  assert.equal(audit.length, 0);
});

test("reason is required and bounded; secret-like reason rejected", async () => {
  const { svc } = make();
  for (const reason of [undefined, "short", "x".repeat(501),
                        "leaked api_key=abc123456789"]) {
    await assert.rejects(
      svc.changeFlag(admin, "ai.completions",
        { enabled: false, expectedVersion: 1, reason }),
      (e) => e.code === "VALIDATION_FAILED");
  }
  assert.equal(svc.evaluate("ai.completions").enabled, true);
});

test("tenant exception restricts one tenant only; clearing restores", async () => {
  const { svc } = make();
  const r = await svc.changeFlag(admin, "ai.completions",
    { enabled: false, expectedVersion: 1, scope: "tenant",
      tenantId: "tenant-a", reason: "tenant is abusing the provider path" });
  assert.equal(r.changed, true);
  assert.equal(svc.evaluate("ai.completions",
    { tenantId: "tenant-a" }).source, "tenant_exception");
  assert.equal(svc.evaluate("ai.completions",
    { tenantId: "tenant-b" }).enabled, true);
  const cleared = await svc.changeFlag(admin, "ai.completions",
    { enabled: true, expectedVersion: 2, scope: "tenant",
      tenantId: "tenant-a", reason: "abuse stopped, limits in place now" });
  assert.equal(cleared.flag.tenantOverrides.length, 0);
  assert.equal(svc.evaluate("ai.completions",
    { tenantId: "tenant-a" }).enabled, true);
});

test("tenant exception not allowed where not justified", async () => {
  const { svc } = make();
  await assert.rejects(svc.changeFlag(admin, "shop.checkout",
    { enabled: false, expectedVersion: 1, scope: "tenant",
      tenantId: "tenant-a", reason: "trying to disable one tenant shop" }),
    (e) => e.code === "TENANT_EXCEPTION_NOT_ALLOWED");
});

test("edge: tenant exception cannot reopen a global kill (conflict rule)", async () => {
  const { svc } = make();
  await off(svc);
  await assert.rejects(svc.changeFlag(admin, "ai.completions",
    { enabled: true, expectedVersion: 2, scope: "tenant",
      tenantId: "tenant-a", reason: "vip tenant wants it back on now" }),
    (e) => e.code === "GLOBAL_DISABLED");
  assert.equal(svc.evaluate("ai.completions",
    { tenantId: "tenant-a" }).enabled, false);
});

test("edge: stale admin screen cannot toggle (wrong-switch guard)", async () => {
  const { svc } = make();
  await off(svc); // now version 2, off
  await assert.rejects(svc.changeFlag(admin, "ai.completions",
    { enabled: true, expectedVersion: 1,
      reason: "stale screen still shows version one" }),
    (e) => e.code === "VERSION_CONFLICT");
  assert.equal(svc.evaluate("ai.completions").enabled, false);
});

test("edge: stale cache gets current decision plus stale flag", async () => {
  const { svc } = make();
  const before = svc.evaluate("ai.completions");
  await off(svc);
  const d = svc.evaluate("ai.completions",
    { knownVersion: before.version });
  assert.equal(d.stale, true);
  assert.equal(d.enabled, false); // cached "on" never outlives the kill
  assert.equal(d.version, 2);
});

test("edge: in-flight work finishes, checkpoint says stop, no new work", async () => {
  const { svc } = make();
  const work = svc.beginWork("ai.completions", { tenantId: "tenant-a" });
  assert.equal(svc.checkpoint(work.id).shouldStop, false);
  await off(svc);
  assert.equal(svc.checkpoint(work.id).shouldStop, true);
  assert.throws(() => svc.beginWork("ai.completions"),
    (e) => e.code === "FEATURE_DISABLED");
  const done = svc.completeWork(work.id);
  assert.equal(done.status, "completed_after_disable");
  assert.throws(() => svc.completeWork(work.id),
    (e) => e.code === "WORK_NOT_FOUND");
});

test("edge: background jobs held while off, released in order on reopen", async () => {
  const { svc } = make();
  assert.equal(svc.enqueueBackground("ai.completions",
    { jobRef: "job-0" }).status, "admitted");
  await off(svc);
  const h1 = svc.enqueueBackground("ai.completions", { jobRef: "job-1" });
  const h2 = svc.enqueueBackground("ai.completions", { jobRef: "job-2" });
  assert.equal(h1.status, "held");
  assert.equal(svc.heldQueue(admin, "ai.completions").jobs.length, 2);
  const back = await svc.changeFlag(admin, "ai.completions",
    { enabled: true, expectedVersion: 2,
      reason: "provider recovered and verified end to end" });
  assert.deepEqual(back.releasedJobs.map((j) => j.jobRef),
    ["job-1", "job-2"]);
  assert.equal(svc.heldQueue(admin, "ai.completions").jobs.length, 0);
  assert.equal(h2.status, "held"); // snapshot, not mutated
});

test("edge: held queue full is an honest rejection, never a silent drop", async () => {
  const { svc } = make({ heldQueueCap: 2 });
  await off(svc);
  svc.enqueueBackground("ai.completions", { jobRef: "job-1" });
  svc.enqueueBackground("ai.completions", { jobRef: "job-2" });
  assert.throws(() => svc.enqueueBackground("ai.completions",
    { jobRef: "job-3" }), (e) => e.code === "HELD_QUEUE_FULL");
});

test("unknown flag fails closed with honest message; admin patch 404s", async () => {
  const { svc } = make();
  const d = svc.evaluate("no.such.flag");
  assert.equal(d.enabled, false);
  assert.equal(d.source, "unknown_flag");
  await assert.rejects(svc.changeFlag(admin, "no.such.flag",
    { enabled: false, expectedVersion: 1,
      reason: "trying to switch an unknown feature" }),
    (e) => e.code === "FLAG_NOT_FOUND" && e.statusCode === 404);
});

test("idempotent replay returns same change; different payload conflicts", async () => {
  const { svc, audit } = make();
  const body = { enabled: false, expectedVersion: 1,
    reason: "provider is returning errors for everyone",
    idempotencyKey: "req-1" };
  const first = await svc.changeFlag(admin, "ai.completions", body);
  const replay = await svc.changeFlag(admin, "ai.completions", body);
  assert.equal(replay.change.id, first.change.id);
  assert.equal(audit.length, 1);
  await assert.rejects(svc.changeFlag(admin, "ai.completions",
    { ...body, enabled: true }),
    (e) => e.code === "IDEMPOTENCY_CONFLICT");
});

test("audit absent or failing: switch does not move (honest 503)", async () => {
  const noAudit = createKillSwitchService({ flags: FLAGS });
  await assert.rejects(off(noAudit),
    (e) => e.code === "AUDIT_NOT_CONFIGURED" && e.statusCode === 503);
  assert.equal(noAudit.evaluate("ai.completions").enabled, true);
  const badAudit = createKillSwitchService({ flags: FLAGS,
    auditPort: { record: async () => {
      throw new Error("postgres://user:pass@host/db down"); } } });
  await assert.rejects(off(badAudit),
    (e) => e.code === "AUDIT_UNAVAILABLE"
      && !JSON.stringify(e).includes("postgres://"));
  assert.equal(badAudit.evaluate("ai.completions").enabled, true);
  assert.equal(badAudit.listFlags(admin).changeTotal, 0);
});

test("effective view: own tenant only, no reason/who/other-tenant leak", async () => {
  const { svc } = make();
  await svc.changeFlag(admin, "ai.completions",
    { enabled: false, expectedVersion: 1, scope: "tenant",
      tenantId: "tenant-b", reason: "tenant b is abusing provider path" });
  const mine = svc.effective(member); // tenant-a
  const ai = mine.flags.find((f) => f.key === "ai.completions");
  assert.equal(ai.enabled, true);
  const text = JSON.stringify(mine);
  assert.ok(!text.includes("abusing"));
  assert.ok(!text.includes("tenant-b"));
  assert.ok(!text.includes("admin-1"));
  const theirs = svc.effective({ ...member, tenantId: "tenant-b" });
  const aiB = theirs.flags.find((f) => f.key === "ai.completions");
  assert.equal(aiB.enabled, false);
  assert.match(aiB.message.bn, /বন্ধ/);
});

test("API + screens: list, patch, effective, bn/en, 44px, 404/405", async () => {
  const { svc } = make();
  const handle = createKillSwitchRoutes(svc);
  const list = await handle({ method: "GET", path: "/api/admin/flags",
    actor: admin });
  assert.equal(list.status, 200);
  assert.equal(list.body.screen.state, "list");
  assert.equal(list.body.screen.minTouchTargetPx, 44);
  assert.equal(list.body.screen.flags[0].stateLabel, "চালু");
  assert.match(list.body.screen.flags[0].warning, /সব ভাড়াটে/);
  const patched = await handle({ method: "PATCH",
    path: "/api/admin/flags/ai.completions", actor: admin,
    query: { locale: "en" },
    body: { enabled: false, expectedVersion: 1,
      reason: "provider is returning errors for everyone",
      role: "member", status: "on" } }); // smuggled fields ignored
  assert.equal(patched.status, 200);
  assert.equal(patched.body.flag.enabled, false);
  assert.equal(patched.body.screen.flags[0].stateLabel, "Off");
  const eff = await handle({ method: "GET",
    path: "/api/flags/effective", actor: member,
    body: { tenantId: "tenant-b" } }); // body tenant ignored
  assert.equal(eff.status, 200);
  assert.equal(eff.body.tenantId, "tenant-a");
  assert.equal(eff.body.flags[0].enabled, false);
  assert.match(eff.body.screen.flags[0].message, /বন্ধ/);
  const disabled = screenForDisabled(
    svc.evaluate("ai.completions"), "en");
  assert.equal(disabled.state, "disabled");
  assert.match(disabled.message, /switched off/);
  assert.ok(!JSON.stringify(disabled).includes("provider is returning"));
  assert.equal((await handle({ method: "GET", path: "/api/nope",
    actor: admin })).status, 404);
  assert.equal((await handle({ method: "DELETE",
    path: "/api/admin/flags", actor: admin })).status, 405);
  assert.equal((await handle({ method: "GET",
    path: "/api/flags/effective" })).status, 401);
});

test("empty registry renders honest empty screen", async () => {
  const svc = createKillSwitchService(
    { auditPort: { record: async () => {} } });
  const handle = createKillSwitchRoutes(svc);
  const r = await handle({ method: "GET", path: "/api/admin/flags",
    actor: admin });
  assert.equal(r.body.screen.state, "empty");
  assert.equal(r.body.flagTotal, 0);
});

test("observability: blocked evaluations counted and recorded", async () => {
  const { svc } = make();
  await off(svc);
  svc.evaluate("ai.completions", { tenantId: "tenant-a" });
  svc.evaluate("ai.completions", { tenantId: "tenant-b" });
  svc.evaluate("shop.checkout");
  const list = svc.listFlags(admin);
  const ai = list.flags.find((f) => f.key === "ai.completions");
  assert.equal(ai.evaluations.blocked, 2);
  assert.equal(svc.evaluations.length, 2);
  assert.equal(svc.evaluations[0].source, "global_off");
});
