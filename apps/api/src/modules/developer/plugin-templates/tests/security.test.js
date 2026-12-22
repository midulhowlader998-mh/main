// ধাপ ৬৮০ Security যাচাই: আক্রমণের চেষ্টা চালিয়ে দেখা।
import test from "node:test";
import assert from "node:assert/strict";
import { PluginTemplatesService } from "../service.js";
import { createPluginTemplatesRoutes } from "../routes.js";

const dev = { tenantId: "t1", actorId: "dev1",
  role: "plugin_developer" };
const owner = { tenantId: "t1", actorId: "own1", role: "site_owner" };
const reviewer = { tenantId: "t1", actorId: "rev1", role: "reviewer" };
const security = { tenantId: "t1", actorId: "sec1",
  role: "security_operator" };
const otherTenantDev = { tenantId: "t2", actorId: "dev9",
  role: "plugin_developer" };
const otherTenantOwner = { tenantId: "t2", actorId: "own9",
  role: "site_owner" };
const otherTenantSuper = { tenantId: "t2", actorId: "root9",
  role: "super_admin" };
const manifest = (over = {}) => ({
  slug: "secret-plugin", version: "1.0.0",
  titleBn: "গোপন ছাঁচ", category: "utility",
  declaredCapabilities: ["storage.kv"],
  hooks: [{ hook: "data.store", handler: "host.store",
    requires: ["storage.kv"] }],
  originalWorkAttestation: true,
  sourceDeclaration: "নিজের লেখা মৌলিক ছাঁচ বলে ঘোষণা করছি।",
  ...over,
});
const code = (fn) => {
  try { fn(); } catch (e) { return e.code; }
  return null;
};
const codeAsync = async (fn) => {
  try { await fn(); } catch (e) { return e.code; }
  return null;
};
function published(s = new PluginTemplatesService()) {
  s.createTemplate(dev, manifest());
  s.submit(dev, "secret-plugin", "1.0.0");
  s.review(reviewer, "secret-plugin", "1.0.0",
    { decision: "approved" });
  s.publish(dev, "secret-plugin", "1.0.0");
  return s;
}

test("অন্য ভাড়াটের অপ্রকাশিত ছাঁচ অস্তিত্বসহ লুকানো", () => {
  const s = new PluginTemplatesService();
  s.createTemplate(dev, manifest());
  assert.equal(code(() => s.getTemplate(otherTenantDev,
    "secret-plugin")), "NOT_FOUND");
  assert.equal(s.listTemplates(otherTenantDev).total, 6);
  s.submit(dev, "secret-plugin", "1.0.0");
  assert.equal(code(() => s.getTemplate(otherTenantOwner,
    "secret-plugin")), "NOT_FOUND");
  // প্রকাশের পর ক্যাটালগে দেখা যায়, কিন্তু মালিকের তথ্য নয়
  s.review(reviewer, "secret-plugin", "1.0.0",
    { decision: "approved" });
  s.publish(dev, "secret-plugin", "1.0.0");
  const view = s.getTemplate(otherTenantOwner, "secret-plugin");
  assert.equal(view.ownerTenantId, null);
  assert.equal(view.versions[0].copySuspectOf, null);
});

test("অন্য ভাড়াটের ইনস্টলেশন কর্মী/সুপার-অ্যাডমিনের কাছেও লুকানো", async () => {
  const s = published();
  const inst = s.install(owner, { templateSlug: "secret-plugin",
    siteId: "site1", grantedCapabilities: ["storage.kv"],
    consent: true });
  assert.equal(s.listInstallations(otherTenantOwner).total, 0);
  assert.equal(code(() => s.disableInstallation(otherTenantOwner,
    inst.id, {})), "NOT_FOUND");
  assert.equal(code(() => s.setGrants(otherTenantSuper, inst.id,
    { grantedCapabilities: [], consent: true })), "NOT_FOUND");
  assert.equal(await codeAsync(() => s.invoke(otherTenantOwner,
    inst.id, { hook: "data.store", input: {} })), "NOT_FOUND");
  assert.equal(code(() => s.invocationLedger(otherTenantSuper,
    inst.id)), "NOT_FOUND");
  // অডিট ও পরিসংখ্যান নিজের ভাড়াটেতেই সীমাবদ্ধ
  assert.equal(s.auditTrail({ ...security, tenantId: "t2" }).total, 0);
  assert.equal(s.stats(otherTenantSuper).templates, 0);
});

test("দেহে পরিচয়/অবস্থা/আটক ঢোকানো প্রত্যাখ্যান", () => {
  const s = new PluginTemplatesService();
  for (const field of ["tenantId", "actorId", "role", "ownerId",
    "state", "copyHold", "fingerprint", "origin"])
    assert.equal(code(() => s.createTemplate(dev,
      manifest({ [field]: "x" }))), "FORBIDDEN_FIELD", field);
  const inst = published(s).install(owner, {
    templateSlug: "secret-plugin", siteId: "site1",
    grantedCapabilities: [], consent: true });
  assert.equal(code(() => s.setGrants(owner, inst.id, {
    grantedCapabilities: [], consent: true, tenantId: "t2",
  })), "FORBIDDEN_FIELD");
});

test("ভূমিকার সীমা: মালিক ছাঁচ বানান না, ডেভেলপার বসান না, পর্যালোচক লেখেন না", () => {
  const s = published();
  assert.equal(code(() => s.createTemplate(owner,
    manifest({ slug: "owner-made" }))), "FORBIDDEN");
  assert.equal(code(() => s.install(dev, {
    templateSlug: "secret-plugin", siteId: "site1",
    grantedCapabilities: [], consent: true })), "FORBIDDEN");
  assert.equal(code(() => s.createTemplate(reviewer,
    manifest({ slug: "reviewer-made" }))), "FORBIDDEN");
  assert.equal(code(() => s.review(dev, "secret-plugin", "1.0.0",
    { decision: "approved" })), "FORBIDDEN");
  assert.equal(code(() => s.setModuleWrites(owner,
    { enabled: false, reason: "বন্ধ করার চেষ্টা" })), "FORBIDDEN");
  assert.equal(code(() => s.stats(owner)), "FORBIDDEN");
  assert.equal(code(() => s.listTemplates(
    { tenantId: "t1", actorId: "x", role: "member" })), "FORBIDDEN");
  assert.equal(code(() => s.listTemplates(null)), "FORBIDDEN");
});

test("স্যান্ডবক্স ভাঙার চেষ্টা: কোড, গোপন ক্ষেত্র, বিপজ্জনক চাবি", () => {
  const s = new PluginTemplatesService();
  assert.equal(code(() => s.createTemplate(dev, manifest({
    configSchema: [{ key: "apiKey", type: "string" }],
  }))), "INVALID_MANIFEST"); // গোপন নামের কনফিগও নয়? চাবি আকার ঠিক, কিন্তু
  assert.equal(code(() => s.createTemplate(dev, manifest({
    hooks: [{ hook: "a.b", handler: "host.a", requires: [],
      script: "x" }] }))), "CODE_NOT_ALLOWED");
  const evil = JSON.parse('{"__proto__":{"polluted":true}}');
  assert.equal(code(() => s.createTemplate(dev,
    { ...manifest(), configSchema: [evil] })), "FORBIDDEN_FIELD");
  assert.equal({}.polluted, undefined);
  assert.equal(code(() => s.createTemplate(dev, manifest({
    declaredCapabilities: ["storage.kv", "admin.act"],
  }))), "CAPABILITY_NEVER");
});

test("ক্ষমতা বাড়ানো: বসানো ও সম্মতি বদলে অঘোষিত ক্ষমতা নয়", () => {
  const s = published();
  const inst = s.install(owner, { templateSlug: "secret-plugin",
    siteId: "site1", grantedCapabilities: [], consent: true });
  assert.equal(code(() => s.setGrants(owner, inst.id, {
    grantedCapabilities: ["notify.send"], consent: true,
  })), "CAPABILITY_NOT_DECLARED");
  assert.equal(code(() => s.setGrants(owner, inst.id, {
    grantedCapabilities: ["storage.kv"],
  })), "CONSENT_REQUIRED");
});

test("সম্মতি ছাড়া ক্ষমতার হুক আহ্বান হয় না, হ্যান্ডলার ডাকাই হয় না", async () => {
  let called = 0;
  const s = published(new PluginTemplatesService({
    handlers: { "host.store": async () => { called += 1; return {}; } },
  }));
  const inst = s.install(owner, { templateSlug: "secret-plugin",
    siteId: "site1", grantedCapabilities: [], consent: true });
  assert.equal(await codeAsync(() => s.invoke(owner, inst.id,
    { hook: "data.store", input: {} })), "CAPABILITY_NOT_GRANTED");
  assert.equal(called, 0);
});

test("হ্যান্ডলারের ভিতরের ত্রুটি ও কোড-উত্তর ফাঁস হয় না", async () => {
  const s = published(new PluginTemplatesService({
    handlers: { "host.store": async () => {
      throw new Error("db password hunter2");
    } },
  }));
  const inst = s.install(owner, { templateSlug: "secret-plugin",
    siteId: "site1", grantedCapabilities: ["storage.kv"],
    consent: true });
  let message = "";
  try {
    await s.invoke(owner, inst.id, { hook: "data.store", input: {} });
  } catch (e) { message = e.message; }
  assert.ok(!message.includes("hunter2"));
  const s2 = published(new PluginTemplatesService({
    handlers: { "host.store": async () => ({ code: "evil" }) },
  }));
  const inst2 = s2.install(owner, { templateSlug: "secret-plugin",
    siteId: "site1", grantedCapabilities: ["storage.kv"],
    consent: true });
  assert.equal(await codeAsync(() => s2.invoke(owner, inst2.id,
    { hook: "data.store", input: {} })), "CODE_NOT_ALLOWED");
});

test("অতিবড় ইনপুট ও অজানা হুক প্রত্যাখ্যান, খাতা সৎ", async () => {
  const s = published(new PluginTemplatesService({
    handlers: { "host.store": async () => ({ ok: true }) },
    maxPayloadBytes: 64,
  }));
  const inst = s.install(owner, { templateSlug: "secret-plugin",
    siteId: "site1", grantedCapabilities: ["storage.kv"],
    consent: true });
  assert.equal(await codeAsync(() => s.invoke(owner, inst.id,
    { hook: "data.store", input: { blob: "x".repeat(200) } })),
    "PAYLOAD_TOO_LARGE");
  assert.equal(await codeAsync(() => s.invoke(owner, inst.id,
    { hook: "no.such", input: {} })), "VALIDATION");
  assert.equal(s.invocationLedger(owner, inst.id).total, 0);
});

test("স্টার্টার বদলানো/প্রত্যাহার করা যায় না, নাম দখলও নয়", () => {
  const s = new PluginTemplatesService();
  assert.equal(code(() => s.createTemplate(dev,
    manifest({ slug: "content-block-starter" }))), "DUPLICATE");
  assert.equal(code(() => s.yank(security, "content-block-starter",
    "1.0.0", { reason: "বন্ধ করার চেষ্টা" })), "NOT_FOUND");
  assert.equal(code(() => s.createVersion(dev,
    "content-block-starter",
    manifest({ slug: "content-block-starter", version: "2.0.0" }))),
    "NOT_FOUND");
  assert.equal(code(() => s.instantiate(dev, "content-block-starter", {
    newSlug: "content-block-starter",
    originalWorkAttestation: true,
    sourceDeclaration: "একই নামে নকল বানানোর চেষ্টা এখানে।",
  })), "DUPLICATE");
});

test("অন্য ডেভেলপার মালিকের ছাঁচে হাত দিতে পারেন না", () => {
  const s = new PluginTemplatesService();
  s.createTemplate(dev, manifest());
  const dev2 = { tenantId: "t1", actorId: "dev2",
    role: "plugin_developer" };
  assert.equal(code(() => s.submit(dev2, "secret-plugin", "1.0.0")),
    "NOT_FOUND");
  assert.equal(code(() => s.createVersion(dev2, "secret-plugin",
    manifest({ version: "2.0.0" }))), "NOT_FOUND");
  assert.equal(code(() => s.publish(dev2, "secret-plugin", "1.0.0")),
    "NOT_FOUND");
});

test("পথ-স্তরে ভূমিকা-দাবি ও ভুয়া সাফল্যের অনুপস্থিতি", async () => {
  const s = new PluginTemplatesService();
  const handle = createPluginTemplatesRoutes(s);
  const forged = await handle({ method: "POST",
    path: "/api/developer/plugin-templates/installations",
    actor: owner, body: { templateSlug: "content-block-starter",
      siteId: "site1", grantedCapabilities: [], consent: true,
      role: "super_admin" } });
  assert.equal(forged.status, 400);
  const installed = await handle({ method: "POST",
    path: "/api/developer/plugin-templates/installations",
    actor: owner, body: { templateSlug: "content-block-starter",
      siteId: "site1",
      grantedCapabilities: ["content.read", "ui.block.render"],
      consent: true } });
  assert.equal(installed.status, 201);
  const invoked = await handle({ method: "POST",
    path: `/api/developer/plugin-templates/installations/${installed.body.id}/invoke`,
    actor: owner, body: { hook: "page.block.render", input: {} } });
  assert.equal(invoked.status, 503);
  assert.equal(invoked.body.error.code, "HANDLER_UNBOUND");
  assert.ok(invoked.body.error.messages.bn.includes("যুক্ত নয়"));
});

test("লেখা বন্ধে নিরাপত্তার পথ চলে, নতুন কাজ আটকায়", async () => {
  const s = published();
  const inst = s.install(owner, { templateSlug: "secret-plugin",
    siteId: "site1", grantedCapabilities: ["storage.kv"],
    consent: true });
  s.setModuleWrites(security,
    { enabled: false, reason: "জরুরি বন্ধ করা হলো" });
  assert.equal(await codeAsync(() => s.invoke(owner, inst.id,
    { hook: "data.store", input: {} })), "MODULE_DISABLED");
  assert.equal(code(() => s.submit(dev, "secret-plugin", "1.0.0")),
    "MODULE_DISABLED");
  assert.equal(s.disableInstallation(owner, inst.id, {}).state,
    "disabled");
  assert.equal(s.yank(security, "secret-plugin", "1.0.0",
    { reason: "জরুরি প্রত্যাহার" }).versions[0].state, "yanked");
});
