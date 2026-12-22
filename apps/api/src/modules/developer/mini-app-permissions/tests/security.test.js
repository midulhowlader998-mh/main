import { test } from "node:test";
import assert from "node:assert/strict";
import { createMiniAppPermissionService, NEVER_CAPABILITIES } from "../service.js";

const dev = { actorId: "dev1", role: "mini_app_developer", tenantId: null };
const reviewer = { actorId: "rev1", role: "reviewer", tenantId: null };
const owner = { actorId: "own1", role: "user", tenantId: "t1" };
const owner2 = { actorId: "own2", role: "user", tenantId: "t1" };
const otherTenant = { actorId: "own1", role: "user", tenantId: "t2" };
const security = { actorId: "sec1", role: "security_operator", tenantId: null };
const declaration = {
  slug: "study-timer", version: "1.0.0", titleBn: "পড়ার টাইমার",
  declaredCapabilities: [
    { capability: "ui.render", purposeBn: "টাইমার দেখাতে" },
    { capability: "storage.kv", purposeBn: "সেটিং রাখতে" },
  ],
};
function setup(extra = {}) {
  const svc = createMiniAppPermissionService({
    handlers: extra.handlers ?? {
      "timer.show": async (ctx) => ({ hostKeys: Object.keys(ctx.host), ctxKeys: Object.keys(ctx) }),
    },
    hostApi: extra.hostApi ?? {},
  });
  svc.declareMiniApp(dev, declaration);
  svc.reviewMiniApp(reviewer, "study-timer", { decision: "approve" });
  return svc;
}

test("কখনো-নয় ক্ষমতা প্রতিটিই নাম ধরে প্রত্যাখ্যাত: db/network/fs/secrets/পেমেন্ট/ভাড়াটে/শিশু", () => {
  const svc = createMiniAppPermissionService({});
  for (const cap of NEVER_CAPABILITIES)
    assert.throws(
      () => svc.declareMiniApp(dev, { ...declaration, declaredCapabilities: [{ capability: cap, purposeBn: "x" }] }),
      (e) => e.code === "CAPABILITY_NEVER", cap);
  for (const cap of ["db.anything", "network.anything", "fs.anything", "secrets.anything",
    "tenant.anything", "child.anything", "children.anything", "minor.anything",
    "profile.*", "payment.*", "*.*", "admin.anything"])
    assert.throws(
      () => svc.declareMiniApp(dev, { ...declaration, declaredCapabilities: [{ capability: cap, purposeBn: "x" }] }),
      (e) => e.code === "CAPABILITY_NEVER", cap);
  assert.throws(
    () => svc.declareMiniApp(dev, { ...declaration, declaredCapabilities: [{ capability: "whatever.read", purposeBn: "x" }] }),
    (e) => e.code === "CAPABILITY_UNKNOWN");
});

test("উদ্দেশ্য ছাড়া ক্ষমতা ঘোষণা নয়; কোড-ক্ষেত্রের সব পথ বন্ধ", () => {
  const svc = createMiniAppPermissionService({});
  assert.throws(
    () => svc.declareMiniApp(dev, { ...declaration, declaredCapabilities: [{ capability: "ui.render" }] }),
    (e) => e.code === "PURPOSE_REQUIRED");
  for (const bad of [
    { ...declaration, code: "process.exit()" },
    { ...declaration, script: "x" },
    { ...declaration, declaredCapabilities: [{ capability: "ui.render", purposeBn: "x", eval: "1" }] },
    { ...declaration, config: { nested: { command: "rm" } } },
  ]) assert.throws(() => svc.declareMiniApp(dev, bad), (e) => e.code === "CODE_NOT_ALLOWED");
});

test("ভূমিকা সীমানা: নিজের পর্যালোচনা নয়, অন্যের পক্ষে সম্মতি নয়, লগইন ছাড়া নয়", () => {
  const svc = createMiniAppPermissionService({});
  svc.declareMiniApp(dev, declaration);
  assert.throws(() => svc.reviewMiniApp({ actorId: "dev1", role: "reviewer" }, "study-timer", { decision: "approve" }),
    (e) => e.code === "FORBIDDEN");
  assert.throws(() => svc.reviewMiniApp(owner, "study-timer", { decision: "approve" }), (e) => e.code === "FORBIDDEN");
  svc.reviewMiniApp(reviewer, "study-timer", { decision: "approve" });
  const inst = svc.install(owner, "study-timer", {});
  // নিরাপত্তা পরিচালক বা পর্যালোচক মালিকের পক্ষে সম্মতি দিতে পারেন না
  assert.throws(() => svc.consent(security, inst.id, { grantedCapabilities: ["ui.render"] }), (e) => e.code === "FORBIDDEN");
  assert.throws(() => svc.consent(reviewer, inst.id, { grantedCapabilities: ["ui.render"] }), (e) => e.code === "FORBIDDEN");
  assert.throws(() => svc.revokeGrant(security, inst.id, "ui.render"), (e) => e.code === "FORBIDDEN");
  assert.throws(() => svc.install(reviewer, "study-timer", {}), (e) => e.code === "FORBIDDEN");
  assert.throws(() => svc.getPermissions({ actorId: null, role: null }, "study-timer"), (e) => e.code === "FORBIDDEN");
  assert.throws(() => svc.stats(owner), (e) => e.code === "FORBIDDEN");
});

test("অন্য ব্যবহারকারী ও অন্য ভাড়াটের grant ব্যবহার/বদল বন্ধ, NOT_FOUND", async () => {
  const svc = setup();
  const inst = svc.install(owner, "study-timer", { grantedCapabilities: ["ui.render"] });
  for (const intruder of [owner2, otherTenant]) {
    assert.throws(() => svc.consent(intruder, inst.id, { grantedCapabilities: [] }), (e) => e.code === "NOT_FOUND");
    assert.throws(() => svc.revokeGrant(intruder, inst.id, "ui.render"), (e) => e.code === "NOT_FOUND");
    assert.throws(() => svc.getPermissions(intruder, inst.id), (e) => e.code === "NOT_FOUND");
    await assert.rejects(
      svc.call(intruder, inst.id, { capability: "ui.render", handler: "timer.show", input: {} }),
      (e) => e.code === "NOT_FOUND");
  }
  // মালিকের অনুমতি অক্ষত
  const r = await svc.call(owner, inst.id, { capability: "ui.render", handler: "timer.show", input: {} });
  assert.ok(r.output);
});

test("বডিতে পরিচয়/ভাড়াটে/অবস্থা বসিয়ে ক্ষমতা বাড়ানো যায় না", () => {
  const svc = setup();
  const inst = svc.install(owner, "study-timer", {});
  for (const bad of [{ tenantId: "t2" }, { role: "super_admin" }, { actorId: "x" },
    { ownerId: "own2" }, { state: "enabled" }, { grantedBy: "own1" }])
    assert.throws(() => svc.consent(owner, inst.id, { grantedCapabilities: ["ui.render"], ...bad }),
      (e) => e.code === "FORBIDDEN_FIELD");
  assert.throws(() => svc.consent(owner, inst.id, JSON.parse('{"__proto__":{"polluted":true}}')),
    (e) => e.code === "FORBIDDEN_FIELD");
  assert.equal({}.polluted, undefined);
});

test("চলমান ডাকের মাঝপথে প্রত্যাহার হলে পরের হোস্ট-ব্যবহারও বন্ধ", async () => {
  let svcRef, instId;
  const svc = setup({
    handlers: {
      "timer.show": async (ctx) => {
        ctx.host["storage.kv"].set("a", 1);
        svcRef.revokeGrant(owner, instId, "storage.kv"); // মাঝপথে প্রত্যাহার
        try {
          ctx.host["storage.kv"].get("a");
          return { leaked: true };
        } catch (e) {
          return { leaked: false, errCode: e.code };
        }
      },
    },
  });
  svcRef = svc;
  const inst = svc.install(owner, "study-timer", { grantedCapabilities: ["ui.render", "storage.kv"] });
  instId = inst.id;
  const r = await svc.call(owner, inst.id, { capability: "ui.render", handler: "timer.show", input: {} });
  assert.equal(r.output.leaked, false);
  assert.equal(r.output.errCode, "CAPABILITY_NOT_GRANTED");
});

test("প্রসঙ্গে গোপন/ডেটাবেস/নেটওয়ার্ক চাবি থাকেই না", async () => {
  const svc = setup();
  const inst = svc.install(owner, "study-timer", { grantedCapabilities: ["ui.render", "storage.kv"] });
  const r = await svc.call(owner, inst.id, { capability: "ui.render", handler: "timer.show", input: {} });
  for (const k of ["db", "network", "fs", "env", "secrets", "process"])
    assert.ok(!r.output.ctxKeys.includes(k) && !r.output.hostKeys.includes(k), k);
});

test("কিল সুইচ: লেখা বন্ধ থাকলেও প্রত্যাহার ও বন্ধ করা চলে, ডাক বন্ধ", async () => {
  const svc = setup();
  const inst = svc.install(owner, "study-timer", { grantedCapabilities: ["ui.render"] });
  svc.setModuleWrites(security, { enabled: false, reason: "জরুরি" });
  await assert.rejects(
    svc.call(owner, inst.id, { capability: "ui.render", handler: "timer.show", input: {} }),
    (e) => e.code === "MODULE_DISABLED");
  assert.throws(() => svc.consent(owner, inst.id, { grantedCapabilities: ["ui.render"] }),
    (e) => e.code === "MODULE_DISABLED");
  const r = svc.revokeGrant(owner, inst.id, "ui.render"); // প্রত্যাহার সব অবস্থায়
  assert.equal(r.changed, true);
  svc.disableInstallation(owner, inst.id, {});
  svc.setModuleWrites(security, { enabled: true });
  await assert.rejects(
    svc.call(owner, inst.id, { capability: "ui.render", handler: "timer.show", input: {} }),
    (e) => e.code === "INSTALLATION_DISABLED");
});

test("অ্যাপ প্ল্যাটফর্মে বন্ধ হলেও প্রত্যাহার চলে; প্রত্যাখ্যান অডিটে থাকে", async () => {
  const svc = setup();
  const inst = svc.install(owner, "study-timer", { grantedCapabilities: ["ui.render"] });
  await assert.rejects(
    svc.call(owner, inst.id, { capability: "storage.kv", handler: "timer.show", input: {} }),
    (e) => e.code === "CAPABILITY_NOT_GRANTED");
  assert.ok(svc.auditTrail(security).entries.some((e) => e.type === "call.denied" && e.code === "CAPABILITY_NOT_GRANTED"));
  svc.setAppDisabled(security, "study-timer", { disabled: true, reason: "অপব্যবহার" });
  await assert.rejects(
    svc.call(owner, inst.id, { capability: "ui.render", handler: "timer.show", input: {} }),
    (e) => e.code === "APP_DISABLED");
  assert.equal(svc.revokeGrant(owner, inst.id, "ui.render").changed, true);
});

test("হ্যান্ডলারের ভিতরের ত্রুটি-বিবরণ বাইরে ফাঁস হয় না", async () => {
  const svc = setup({
    handlers: { "timer.show": async () => { throw new Error("secret-internal-detail"); } },
  });
  const inst = svc.install(owner, "study-timer", { grantedCapabilities: ["ui.render"] });
  await assert.rejects(
    svc.call(owner, inst.id, { capability: "ui.render", handler: "timer.show", input: {} }),
    (e) => e.code === "HANDLER_FAILED" && !e.message.includes("secret-internal-detail"));
});

test("দ্বৈত বসানো একই বসানো ফেরত দেয়, অনুমতি বদলায় না", () => {
  const svc = setup();
  const a = svc.install(owner, "study-timer", { grantedCapabilities: ["ui.render"] });
  const b = svc.install(owner, "study-timer", { grantedCapabilities: [] });
  assert.equal(a.id, b.id);
  assert.deepEqual(b.grantedCapabilities, ["ui.render"]);
});

test("বন্ধ বসানো সংস্করণ-বিস্তারে নিজে থেকে চালু হয় না", async () => {
  const svc = setup();
  const inst = svc.install(owner, "study-timer", { grantedCapabilities: ["ui.render"] });
  svc.disableInstallation(owner, inst.id, {});
  svc.declareMiniApp(dev, {
    ...declaration, version: "2.0.0",
    declaredCapabilities: [...declaration.declaredCapabilities,
      { capability: "content.read", purposeBn: "পাঠ পড়তে" }],
  });
  svc.reviewMiniApp(reviewer, "study-timer", { decision: "approve" });
  assert.equal(svc.getPermissions(owner, inst.id).installation.state, "disabled");
  const again = svc.install(owner, "study-timer", {});
  assert.equal(again.state, "needs_reconsent"); // আবার সম্মতি না দিলে চলবে না
  await assert.rejects(
    svc.call(owner, inst.id, { capability: "ui.render", handler: "timer.show", input: {} }),
    (e) => e.code === "RECONSENT_REQUIRED");
});
