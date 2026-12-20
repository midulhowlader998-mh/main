import { test } from "node:test";
import assert from "node:assert/strict";
import {
  validateManifest, MiniAppRegistry, InstallService, buildSandboxPolicy,
  assertBridgeCall, createBridge, runWithTimeout, WindowQuota,
  compareSemver, platformSatisfies, addedScopes,
} from "../index.js";

const manifest = (over = {}) => ({
  slug: "study-timer", name: "Study Timer", description: "Pomodoro timer for study sessions",
  version: "1.0.0", entryUrl: "https://apps.example.com/study-timer/",
  category: "education", scopes: ["user.profile.read", "storage.read", "storage.write"],
  optionalScopes: ["notifications.send"], ...over,
});
const code = (fn, expected) => assert.throws(fn, (e) => e.code === expected);
function published(reg = new MiniAppRegistry(), m = manifest()) {
  reg.createApp("pub1", m);
  reg.submitForReview("pub1", m.slug, m.version);
  reg.startReview(m.slug, m.version, { reviewerId: "ops1" });
  reg.review(m.slug, m.version, { reviewerId: "ops1", decision: "approved" });
  reg.publish("pub1", m.slug, m.version);
  return reg;
}

// manifest
test("valid manifest passes", () => assert.deepEqual(validateManifest(manifest()), { ok: true, errors: [] }));
test("manifest rejects reserved/bad slug, bad category, short description", () => {
  const v = validateManifest(manifest({ slug: "admin", category: "games", description: "short" }));
  assert.equal(v.ok, false); assert.equal(v.errors.length, 3);
});
test("entryUrl must be public https (no http, localhost, private IP, credentials)", () => {
  for (const entryUrl of ["http://apps.example.com/", "https://localhost/app",
    "https://192.168.1.5/app", "https://user:pass@apps.example.com/", "not-a-url"])
    assert.equal(validateManifest(manifest({ entryUrl })).ok, false, entryUrl);
});
test("unknown scope, duplicate scope, scope in both lists rejected", () => {
  assert.equal(validateManifest(manifest({ scopes: ["fs.read"] })).ok, false);
  assert.equal(validateManifest(manifest({ scopes: ["storage.read", "storage.read"] })).ok, false);
  assert.equal(validateManifest(manifest({ optionalScopes: ["storage.read"] })).ok, false);
});
test("sensitive scope requires privacyPolicyUrl; storage.write requires read", () => {
  assert.equal(validateManifest(manifest({ scopes: ["user.email.read"] })).ok, false);
  assert.equal(validateManifest(manifest({ scopes: ["user.email.read"],
    privacyPolicyUrl: "https://example.com/privacy" })).ok, true);
  assert.equal(validateManifest(manifest({ scopes: ["storage.write"] })).ok, false);
});
test("manifest asking for fs/net/secrets fields is rejected, not ignored", () => {
  for (const banned of ["filesystem", "networkHosts", "secrets", "env"])
    assert.equal(validateManifest(manifest({ [banned]: true })).ok, false, banned);
});
test("addedScopes diffs required+optional", () => {
  assert.deepEqual(addedScopes(manifest(), manifest({ scopes: ["user.profile.read", "payments.request"],
    optionalScopes: [] })), ["payments.request"]);
});

// semver
test("semver compare incl prerelease; platformSatisfies", () => {
  assert.equal(compareSemver("1.0.0-alpha", "1.0.0"), -1);
  assert.equal(compareSemver("2.0.0", "1.9.9"), 1);
  assert.equal(platformSatisfies("1.2.0", "1.2.0"), true);
  assert.equal(platformSatisfies("1.1.0", "1.2.0"), false);
  assert.equal(platformSatisfies("0.0.1", undefined), true);
});

// registry / review states
test("full lifecycle draft->submitted->in_review->approved->published", () => {
  const reg = published();
  assert.equal(reg.getApp("study-timer").currentVersion, "1.0.0");
  assert.deepEqual(reg.listPublished().map((a) => a.slug), ["study-timer"]);
  assert.ok(reg.auditLog().length >= 5);
});
test("cannot publish unapproved, cannot review draft, no self-review", () => {
  const reg = new MiniAppRegistry();
  reg.createApp("pub1", manifest());
  code(() => reg.publish("pub1", "study-timer", "1.0.0"), "INVALID_TRANSITION");
  code(() => reg.review("study-timer", "1.0.0", { reviewerId: "ops1", decision: "approved" }), "INVALID_TRANSITION");
  reg.submitForReview("pub1", "study-timer", "1.0.0");
  code(() => reg.review("study-timer", "1.0.0", { reviewerId: "pub1", decision: "approved" }), "SELF_REVIEW");
  code(() => reg.startReview("study-timer", "1.0.0", { reviewerId: "pub1" }), "SELF_REVIEW");
});
test("rejection needs reason; rejected version can be resubmitted", () => {
  const reg = new MiniAppRegistry();
  reg.createApp("pub1", manifest());
  reg.submitForReview("pub1", "study-timer", "1.0.0");
  code(() => reg.review("study-timer", "1.0.0", { reviewerId: "ops1", decision: "rejected" }), "REASON_REQUIRED");
  reg.review("study-timer", "1.0.0", { reviewerId: "ops1", decision: "rejected", reason: "broken entry" });
  reg.submitForReview("pub1", "study-timer", "1.0.0");
  assert.equal(reg.getApp("study-timer").versions[0].status, "submitted");
});
test("duplicate slug, non-owner, immutable and non-increasing versions blocked", () => {
  const reg = published();
  code(() => reg.createApp("pub2", manifest()), "DUPLICATE_SLUG");
  code(() => reg.submitVersion("pub2", "study-timer", manifest({ version: "1.1.0" })), "FORBIDDEN");
  code(() => reg.submitVersion("pub1", "study-timer", manifest()), "VERSION_IMMUTABLE");
  code(() => reg.submitVersion("pub1", "study-timer", manifest({ version: "0.9.0" })), "VERSION_NOT_NEWER");
});
test("yank rolls current back to previous published; yank needs reason", () => {
  const reg = published();
  const v2 = manifest({ version: "1.1.0" });
  reg.submitVersion("pub1", "study-timer", v2);
  reg.submitForReview("pub1", "study-timer", "1.1.0");
  reg.review("study-timer", "1.1.0", { reviewerId: "ops1", decision: "approved" });
  reg.publish("pub1", "study-timer", "1.1.0");
  code(() => reg.yankVersion("study-timer", "1.1.0", { actorId: "ops1" }), "REASON_REQUIRED");
  reg.yankVersion("study-timer", "1.1.0", { actorId: "ops1", reason: "data loss bug" });
  assert.equal(reg.getApp("study-timer").currentVersion, "1.0.0");
});
test("review record flags scope expansion vs published version", () => {
  const reg = published();
  const v2 = manifest({ version: "2.0.0", scopes: [...manifest().scopes, "payments.request"],
    privacyPolicyUrl: "https://example.com/privacy" });
  reg.submitVersion("pub1", "study-timer", v2);
  reg.submitForReview("pub1", "study-timer", "2.0.0");
  const app = reg.review("study-timer", "2.0.0", { reviewerId: "ops1", decision: "approved" });
  assert.deepEqual(app.versions.at(-1).review.addedScopes, ["payments.request"]);
});
test("listPublished filters category/query and hides unpublished", () => {
  const reg = published();
  reg.createApp("pub1", manifest({ slug: "draft-app", name: "Draft App" }));
  assert.equal(reg.listPublished({ category: "finance" }).length, 0);
  assert.equal(reg.listPublished({ query: "pomodoro" }).length, 1);
  assert.equal(reg.listPublished().length, 1);
});

// kill-switch
test("app kill-switch blocks install+launch+listing; revive restores", () => {
  const reg = published(); const svc = new InstallService(reg);
  svc.installForUser({ tenantId: "t1", userId: "u1", slug: "study-timer" });
  code(() => reg.killApp("study-timer", { actorId: "ops1" }), "REASON_REQUIRED");
  reg.killApp("study-timer", { actorId: "ops1", reason: "security incident" });
  code(() => reg.killApp("study-timer", { actorId: "ops1", reason: "again" }), "ALREADY_KILLED");
  assert.equal(reg.listPublished().length, 0);
  assert.equal(svc.canLaunch({ tenantId: "t1", userId: "u1", slug: "study-timer" }).allowed, false);
  code(() => svc.installForUser({ tenantId: "t1", userId: "u2", slug: "study-timer" }), "APP_KILLED");
  code(() => svc.launch({ tenantId: "t1", userId: "u1", slug: "study-timer" }), "LAUNCH_DENIED");
  reg.reviveApp("study-timer", { actorId: "ops1", reason: "patched" });
  assert.equal(svc.canLaunch({ tenantId: "t1", userId: "u1", slug: "study-timer" }).allowed, true);
});
test("platform kill-switch blocks everything", () => {
  const reg = published(); const svc = new InstallService(reg);
  reg.setPlatformKillSwitch({ actorId: "ops1", reason: "incident", killed: true });
  code(() => svc.installForUser({ tenantId: "t1", userId: "u1", slug: "study-timer" }), "PLATFORM_KILLED");
  assert.equal(reg.listPublished().length, 0);
  reg.setPlatformKillSwitch({ actorId: "ops1", reason: "resolved", killed: false });
  assert.equal(reg.listPublished().length, 1);
});

// installs
test("user install grants required scopes, optional only when named; consent recorded", () => {
  const svc = new InstallService(published());
  const rec = svc.installForUser({ tenantId: "t1", userId: "u1", slug: "study-timer" });
  assert.deepEqual(rec.grantedScopes, manifest().scopes);
  assert.equal(rec.version, "1.0.0");
  assert.equal(rec.consentHistory.length, 1);
  code(() => svc.installForUser({ tenantId: "t1", userId: "u1", slug: "study-timer" }), "ALREADY_INSTALLED");
  const rec2 = svc.installForUser({ tenantId: "t1", userId: "u2", slug: "study-timer",
    grantedOptionalScopes: ["notifications.send"] });
  assert.ok(rec2.grantedScopes.includes("notifications.send"));
  code(() => svc.installForUser({ tenantId: "t1", userId: "u3", slug: "study-timer",
    grantedOptionalScopes: ["user.email.read"] }), "SCOPE_NOT_REQUESTED");
});
test("tenant install covers its users only; tenants isolated", () => {
  const svc = new InstallService(published());
  svc.installForTenant({ tenantId: "t1", slug: "study-timer", installedBy: "admin1" });
  assert.ok(svc.effectiveInstall({ tenantId: "t1", userId: "anyone", slug: "study-timer" }));
  assert.equal(svc.effectiveInstall({ tenantId: "t2", userId: "anyone", slug: "study-timer" }), null);
  assert.equal(svc.canLaunch({ tenantId: "t2", userId: "anyone", slug: "study-timer" }).allowed, false);
  code(() => svc.installForTenant({ tenantId: "t2", slug: "study-timer" }), "INVALID_ACTOR");
});
test("uninstall blocks launch, keeps consent history, reinstall works", () => {
  const svc = new InstallService(published());
  svc.installForUser({ tenantId: "t1", userId: "u1", slug: "study-timer" });
  svc.uninstallForUser({ tenantId: "t1", userId: "u1", slug: "study-timer" });
  assert.equal(svc.canLaunch({ tenantId: "t1", userId: "u1", slug: "study-timer" }).allowed, false);
  assert.equal(svc.listInstalls({ tenantId: "t1", userId: "u1" }).length, 0);
  const rec = svc.installForUser({ tenantId: "t1", userId: "u1", slug: "study-timer" });
  assert.equal(rec.consentHistory.length, 2);
  code(() => svc.uninstallForUser({ tenantId: "t1", userId: "u9", slug: "study-timer" }), "NOT_INSTALLED");
});
test("install of unpublished app and too-old platform refused honestly", () => {
  const reg = new MiniAppRegistry({ platformVersion: "1.0.0" });
  reg.createApp("pub1", manifest());
  const svc = new InstallService(reg);
  code(() => svc.installForUser({ tenantId: "t1", userId: "u1", slug: "study-timer" }), "NOT_PUBLISHED");
  const reg2 = published(new MiniAppRegistry({ platformVersion: "1.0.0" }),
    manifest({ minPlatformVersion: "2.0.0" }));
  code(() => new InstallService(reg2).installForUser({ tenantId: "t1", userId: "u1", slug: "study-timer" }),
    "PLATFORM_TOO_OLD");
});
test("upgrade: scope expansion needs consent; plain upgrade does not", () => {
  const reg = published(); const svc = new InstallService(reg);
  svc.installForUser({ tenantId: "t1", userId: "u1", slug: "study-timer" });
  assert.equal(svc.checkUpdate({ tenantId: "t1", userId: "u1", slug: "study-timer" }).updateAvailable, false);
  const v2 = manifest({ version: "2.0.0", scopes: [...manifest().scopes, "user.email.read"],
    privacyPolicyUrl: "https://example.com/privacy" });
  reg.submitVersion("pub1", "study-timer", v2);
  reg.submitForReview("pub1", "study-timer", "2.0.0");
  reg.review("study-timer", "2.0.0", { reviewerId: "ops1", decision: "approved" });
  reg.publish("pub1", "study-timer", "2.0.0");
  const chk = svc.checkUpdate({ tenantId: "t1", userId: "u1", slug: "study-timer" });
  assert.deepEqual(chk.addedScopes, ["user.email.read"]);
  code(() => svc.upgradeInstall({ tenantId: "t1", userId: "u1", slug: "study-timer" }), "CONSENT_REQUIRED");
  const rec = svc.upgradeInstall({ tenantId: "t1", userId: "u1", slug: "study-timer",
    consentToAddedScopes: ["user.email.read"] });
  assert.equal(rec.version, "2.0.0");
  assert.deepEqual(rec.consentHistory.at(-1).sensitiveScopes, ["user.email.read"]);
  code(() => svc.upgradeInstall({ tenantId: "t1", userId: "u1", slug: "study-timer" }), "NO_UPDATE");
});
test("launch returns sandbox policy; yanked pinned version blocks launch", () => {
  const reg = published(); const svc = new InstallService(reg);
  svc.installForUser({ tenantId: "t1", userId: "u1", slug: "study-timer" });
  const launch = svc.launch({ tenantId: "t1", userId: "u1", slug: "study-timer" });
  assert.equal(launch.sandbox.iframeSandbox, "allow-scripts");
  reg.yankVersion("study-timer", "1.0.0", { actorId: "ops1", reason: "bad build" });
  const gate = svc.canLaunch({ tenantId: "t1", userId: "u1", slug: "study-timer" });
  assert.equal(gate.allowed, false);
  assert.match(gate.reasons.join(" "), /yanked/);
});

// sandbox
test("sandbox policy: no fs/net/secrets, CSP connect-src none, opaque origin", () => {
  const p = buildSandboxPolicy(manifest(), manifest().scopes, { tenantId: "t1", userId: "u1" });
  assert.equal(p.filesystemAccess, false);
  assert.equal(p.directNetworkAccess, false);
  assert.equal(p.secretsExposed, false);
  assert.match(p.contentSecurityPolicy, /connect-src 'none'/);
  assert.match(p.contentSecurityPolicy, /default-src 'none'/);
  assert.ok(!p.iframeSandbox.includes("allow-same-origin"));
  assert.ok(p.allowedBridgeMethods.includes("storage.get"));
  assert.ok(!p.allowedBridgeMethods.includes("user.getEmail"));
  code(() => buildSandboxPolicy(manifest(), ["fs.read"], { tenantId: "t1", userId: "u1" }), "UNKNOWN_SCOPE");
});
test("bridge gate: fs/net/secrets methods do not exist; scope enforced", async () => {
  for (const m of ["fs.readFile", "net.fetch", "secrets.get", "env.get", "shell.exec"])
    code(() => assertBridgeCall(["storage.read"], m), "BRIDGE_METHOD_DENIED");
  code(() => assertBridgeCall([], "storage.get"), "PERMISSION_DENIED");
  assert.equal(assertBridgeCall([], "app.getLaunchContext"), null);
  const bridge = createBridge({ grantedScopes: ["storage.read"],
    handlers: { "storage.get": async (k) => `v:${k}`, "storage.set": async () => "ok" } });
  assert.equal(await bridge["storage.get"]("a"), "v:a");
  await assert.rejects(bridge["storage.set"]("a", 1), (e) => e.code === "PERMISSION_DENIED");
});
test("timeout and quota", async () => {
  assert.equal(await runWithTimeout(async () => 7, 1000), 7);
  await assert.rejects(runWithTimeout(() => new Promise(() => {}), 20),
    (e) => e.code === "SANDBOX_TIMEOUT");
  let t = 0;
  const q = new WindowQuota({ limit: 2, windowMs: 1000, now: () => t });
  assert.equal(q.tryConsume("u1"), true);
  assert.equal(q.tryConsume("u1"), true);
  assert.equal(q.tryConsume("u1"), false);
  t = 1001;
  assert.equal(q.tryConsume("u1"), true);
});

test("SEC-27: sandbox rejects http/private entryUrl and unscoped namespace", () => {
  for (const entryUrl of ["http://apps.example.com/", "https://localhost/app",
    "https://192.168.1.5/app", "https://user:pass@apps.example.com/", "not-a-url", undefined])
    code(() => buildSandboxPolicy(manifest({ entryUrl }), [], { tenantId: "t1", userId: "u1" }),
      "INVALID_ENTRY_URL");
  code(() => buildSandboxPolicy(manifest(), []), "NAMESPACE_UNSCOPED");
  code(() => buildSandboxPolicy(manifest(), [], { tenantId: "t1" }), "NAMESPACE_UNSCOPED");
  const a = buildSandboxPolicy(manifest(), [], { tenantId: "t1", userId: "u1" });
  const b = buildSandboxPolicy(manifest(), [], { tenantId: "t2", userId: "u1" });
  const c = buildSandboxPolicy(manifest(), [], { tenantId: "t1", userId: "u2" });
  assert.notEqual(a.storageNamespace, b.storageNamespace);
  assert.notEqual(a.storageNamespace, c.storageNamespace);
  assert.ok(a.storageNamespace.includes("t1") && a.storageNamespace.includes("u1"));
});
test("SEC-27: bridge/policy scopes frozen at creation (mutation grants nothing)", async () => {
  const scopes = ["storage.read"];
  const bridge = createBridge({ grantedScopes: scopes,
    handlers: { "storage.get": async () => "v", "payments.request": async () => "paid" } });
  scopes.push("payments.request"); // the Wave-17 probe: this used to succeed
  assert.equal(await bridge["storage.get"](), "v");
  await assert.rejects(bridge["payments.request"](), (e) => e.code === "PERMISSION_DENIED");
  const policyScopes = ["storage.read"];
  const p = buildSandboxPolicy(manifest(), policyScopes, { tenantId: "t1", userId: "u1" });
  policyScopes.push("payments.request");
  assert.ok(!p.grantedScopes.includes("payments.request"));
  assert.ok(!p.allowedBridgeMethods.includes("payments.request"));
  assert.ok(Object.isFrozen(p.grantedScopes));
});
test("SEC-27: quota map bounded with eviction", () => {
  let t = 0;
  const q = new WindowQuota({ limit: 5, windowMs: 1000, maxKeys: 3, now: () => t });
  for (const k of ["a", "b", "c", "d", "e", "f"]) assert.ok(q.tryConsume(k));
  assert.ok(q.hits.size <= 3, `hits bounded, got ${q.hits.size}`);
  t = 2000; // all expired: pruned, not kept forever
  assert.ok(q.tryConsume("z"));
  assert.equal(q.hits.size, 1);
});
