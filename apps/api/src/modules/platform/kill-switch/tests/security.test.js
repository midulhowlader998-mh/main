// Security (step 195): every attack goes straight at the service/API,
// bypassing any screen. Threat list from the spec: switch opens a
// security path; disabling another tenant's feature; deleting the
// change record; an ordinary member toggling a switch.
import assert from "node:assert/strict";
import test from "node:test";
import { createKillSwitchService, isSecurityKey } from "../service.js";
import { createKillSwitchRoutes } from "../routes.js";

const admin = { accountId: "admin-1", role: "platform_admin" };
const member = { accountId: "user-1", role: "member", tenantId: "tenant-a" };
const tenantAdmin = { accountId: "ta-1", role: "tenant_admin",
  tenantId: "tenant-a" };
const FLAGS = [
  { key: "ai.completions", category: "provider",
    label: { bn: "এআই উত্তর", en: "AI completions" },
    tenantExceptionsAllowed: true },
];
function make(over = {}) {
  return createKillSwitchService({ flags: FLAGS,
    auditPort: { record: async () => {} }, ...over });
}
const attempt = (svc, actor, extra = {}) => svc.changeFlag(
  actor, "ai.completions",
  { enabled: false, expectedVersion: 1,
    reason: "attacker trying to switch this off", ...extra });

test("security checks have no switch: registration and toggle both blocked", async () => {
  const svc = make();
  for (const key of ["auth.login", "security.mfa", "rbac.permissions",
                     "audit.log", "session.check", "rate-limit.global",
                     "payments.webhook-verify", "tenant-isolation.check"]) {
    assert.equal(isSecurityKey(key), true, key);
    assert.throws(() => svc.registerFlag({ key,
      label: { bn: "x", en: "x" } }),
      (e) => e.code === "SECURITY_FLAG_FORBIDDEN", key);
    await assert.rejects(svc.changeFlag(admin, key,
      { enabled: false, expectedVersion: 1,
        reason: "trying to disable a security check" }),
      (e) => e.code === "SECURITY_FLAG_FORBIDDEN", key);
    assert.throws(() => svc.evaluate(key),
      (e) => e.code === "SECURITY_FLAG_FORBIDDEN", key);
  }
  assert.throws(() => svc.registerFlag({ key: "misc.thing",
    category: "security", label: { bn: "x", en: "x" } }),
    (e) => e.code === "SECURITY_FLAG_FORBIDDEN");
});

test("ordinary member and tenant admin cannot toggle, even own tenant", async () => {
  const svc = make();
  await assert.rejects(attempt(svc, member),
    (e) => e.code === "FORBIDDEN" && e.statusCode === 403);
  await assert.rejects(attempt(svc, tenantAdmin),
    (e) => e.code === "FORBIDDEN");
  await assert.rejects(attempt(svc, tenantAdmin,
    { scope: "tenant", tenantId: "tenant-a" }),
    (e) => e.code === "FORBIDDEN");
  await assert.rejects(attempt(svc, null),
    (e) => e.code === "UNAUTHENTICATED");
  assert.equal(svc.evaluate("ai.completions").enabled, true);
});

test("disabling another tenant: only platform admin, recorded with target", async () => {
  const svc = make();
  await assert.rejects(attempt(svc, member,
    { scope: "tenant", tenantId: "tenant-b" }),
    (e) => e.code === "FORBIDDEN");
  const r = await attempt(svc, admin,
    { scope: "tenant", tenantId: "tenant-b" });
  assert.equal(r.change.tenantId, "tenant-b");
  assert.equal(r.change.changedBy, "admin-1");
  // The victim tenant sees an honest message, not the internal reason.
  const view = svc.effective({ ...member, tenantId: "tenant-b" });
  assert.ok(!JSON.stringify(view).includes("attacker trying"));
});

test("body/query role and tenant smuggling does not grant anything", async () => {
  const svc = make();
  const handle = createKillSwitchRoutes(svc);
  const r = await handle({ method: "PATCH",
    path: "/api/admin/flags/ai.completions", actor: member,
    query: { role: "platform_admin" },
    body: { enabled: false, expectedVersion: 1,
      reason: "smuggling a platform admin role in body",
      role: "platform_admin", accountId: "admin-1" } });
  assert.equal(r.status, 403);
  assert.equal(svc.evaluate("ai.completions").enabled, true);
  const list = await handle({ method: "GET", path: "/api/admin/flags",
    actor: member, query: { role: "platform_admin" } });
  assert.equal(list.status, 403);
});

test("change record cannot be deleted or rewritten through the API", async () => {
  const svc = make();
  const handle = createKillSwitchRoutes(svc);
  await attempt(svc, admin);
  for (const method of ["DELETE", "PUT", "POST"]) {
    const r = await handle({ method, path: "/api/admin/flags",
      actor: admin, body: {} });
    assert.equal(r.status, 405, method);
  }
  const list = svc.listFlags(admin);
  assert.equal(list.changeTotal, 1);
  // Returned records are copies: mutating them rewrites nothing.
  list.changes[0].reason = "rewritten";
  list.flags[0].enabled = true;
  const again = svc.listFlags(admin);
  assert.notEqual(again.changes[0].reason, "rewritten");
  assert.equal(again.flags[0].enabled, false);
  assert.equal(typeof svc.deleteChange, "undefined");
  assert.equal(typeof svc.deleteFlag, "undefined");
});

test("admin list is staff-only; effective view leaks no internals", async () => {
  const svc = make();
  await attempt(svc, admin);
  assert.throws(() => svc.listFlags(member),
    (e) => e.code === "FORBIDDEN");
  assert.throws(() => svc.heldQueue(member, "ai.completions"),
    (e) => e.code === "FORBIDDEN");
  for (const role of ["architect", "qa_engineer", "security_auditor"]) {
    assert.equal(svc.listFlags({ accountId: "s-1", role }).flagTotal, 1);
  }
  const view = JSON.stringify(svc.effective(member));
  assert.ok(!view.includes("attacker trying"));
  assert.ok(!view.includes("admin-1"));
  assert.ok(!view.includes("tenantOverrides"));
});

test("rate limit: repeated change attempts (incl. forbidden) are capped", async () => {
  const svc = make({ changeLimitPerHour: 3 });
  for (let i = 0; i < 3; i += 1) {
    await assert.rejects(attempt(svc, member),
      (e) => e.code === "FORBIDDEN");
  }
  await assert.rejects(attempt(svc, member),
    (e) => e.code === "RATE_LIMITED" && e.statusCode === 429);
});

test("malformed keys, scopes and tenant ids are rejected, state intact", async () => {
  const svc = make();
  for (const bad of ["../etc", "AI.Completions", "a", "x".repeat(200),
                     "ai completions", ""]) {
    await assert.rejects(svc.changeFlag(admin, bad,
      { enabled: false, expectedVersion: 1,
        reason: "malformed key should never switch" }),
      (e) => ["VALIDATION_FAILED", "FLAG_NOT_FOUND"].includes(e.code), bad);
  }
  await assert.rejects(attempt(svc, admin, { scope: "everyone" }),
    (e) => e.code === "VALIDATION_FAILED");
  await assert.rejects(attempt(svc, admin,
    { scope: "tenant", tenantId: "../../etc" }),
    (e) => e.code === "VALIDATION_FAILED");
  await assert.rejects(attempt(svc, admin, { enabled: "off" }),
    (e) => e.code === "VALIDATION_FAILED");
  assert.equal(svc.evaluate("ai.completions").enabled, true);
  assert.equal(svc.listFlags(admin).changeTotal, 0);
});

test("duplicate registration and smuggled definition fields are dropped", () => {
  const svc = make();
  assert.throws(() => svc.registerFlag(FLAGS[0]),
    (e) => e.code === "FLAG_ALREADY_REGISTERED");
  const view = svc.registerFlag({ key: "chat.rooms",
    label: { bn: "চ্যাট", en: "Chat" },
    enabled: false, version: 99, tenantOverrides: { "tenant-a": {} },
    role: "platform_admin" });
  assert.equal(view.enabled, true);   // default, not smuggled state
  assert.equal(view.version, 1);
  assert.equal(view.tenantOverrides.length, 0);
});
