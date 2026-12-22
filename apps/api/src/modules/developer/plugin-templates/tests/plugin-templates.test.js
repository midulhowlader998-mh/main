// ধাপ ৬৭৬–৬৮০ প্লাগইন ছাঁচ: মূল প্রবাহের পরীক্ষা।
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { PluginTemplatesService, STARTER_TEMPLATES,
  NEVER_CAPABILITIES, ROLES, VERSION_STATES }
  from "../service.js";
import { createPluginTemplatesRoutes, PLUGIN_TEMPLATES_ROUTES }
  from "../routes.js";
import { pluginTemplatesScreen } from "../screen.js";

const dev = { tenantId: "t1", actorId: "dev1",
  role: "plugin_developer" };
const dev2 = { tenantId: "t1", actorId: "dev2",
  role: "plugin_developer" };
const owner = { tenantId: "t1", actorId: "own1", role: "site_owner" };
const reviewer = { tenantId: "t1", actorId: "rev1", role: "reviewer" };
const security = { tenantId: "t1", actorId: "sec1",
  role: "security_operator" };
const manifest = (over = {}) => ({
  slug: "my-notice-plugin", version: "1.0.0",
  titleBn: "আমার বিজ্ঞপ্তি প্লাগইন", titleEn: "My notice plugin",
  category: "notice",
  declaredCapabilities: ["content.read", "notify.send"],
  hooks: [{ hook: "notice.prepare", handler: "host.my_notice",
    requires: ["content.read", "notify.send"] }],
  configSchema: [{ key: "prefix", type: "string", required: false }],
  originalWorkAttestation: true,
  sourceDeclaration: "নিজের লেখা মৌলিক ছাঁচ, বাইরের নকল নয়।",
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
  s.submit(dev, "my-notice-plugin", "1.0.0");
  s.review(reviewer, "my-notice-plugin", "1.0.0",
    { decision: "approved" });
  s.publish(dev, "my-notice-plugin", "1.0.0");
  return s;
}

test("গণনা বাঁধা: স্টার্টার ৬, ভূমিকা ৫, অবস্থা ৬, পথ ২১", () => {
  assert.equal(STARTER_TEMPLATES.length, 6);
  assert.equal(ROLES.length, 5);
  assert.equal(VERSION_STATES.length, 6);
  assert.equal(PLUGIN_TEMPLATES_ROUTES.length, 21);
  assert.ok(NEVER_CAPABILITIES.includes("db.direct"));
  assert.ok(NEVER_CAPABILITIES.includes("network.raw"));
  const s = new PluginTemplatesService();
  const list = s.listTemplates(owner);
  assert.equal(list.total, 6);
  assert.ok(list.templates.every((t) => t.origin === "builtin"
    && t.currentPublished === "1.0.0"));
});

test("খসড়া থেকে প্রকাশ: পুরো গেট হেঁটে, প্রকাশের আগে বসানো নয়", () => {
  const s = new PluginTemplatesService();
  const draft = s.createTemplate(dev, manifest());
  assert.equal(draft.versions[0].state, "draft");
  // অপ্রকাশিত অন্যের ছাঁচ অস্তিত্বসহ লুকানো
  assert.equal(code(() => s.install(owner, {
    templateSlug: "my-notice-plugin", siteId: "site1",
    grantedCapabilities: ["content.read"], consent: true,
  })), "NOT_FOUND");
  s.submit(dev, "my-notice-plugin", "1.0.0");
  assert.equal(code(() => s.publish(dev, "my-notice-plugin", "1.0.0")),
    "INVALID_STATE");
  s.review(reviewer, "my-notice-plugin", "1.0.0",
    { decision: "approved" });
  assert.equal(code(() => s.install(owner, {
    templateSlug: "my-notice-plugin", siteId: "site1",
    grantedCapabilities: [], consent: true,
  })), "NOT_FOUND");
  const pub = s.publish(dev, "my-notice-plugin", "1.0.0");
  assert.equal(pub.currentPublished, "1.0.0");
  const inst = s.install(owner, {
    templateSlug: "my-notice-plugin", siteId: "site1",
    grantedCapabilities: ["content.read", "notify.send"],
    consent: true, config: { prefix: "নতুন" } });
  assert.equal(inst.state, "enabled");
  assert.equal(inst.config.prefix, "নতুন");
});

test("অ্যাটেস্টেশন ছাড়া ছাঁচ হয় না, কোড ও কখনো-নয় ক্ষমতা প্রত্যাখ্যান", () => {
  const s = new PluginTemplatesService();
  assert.equal(code(() => s.createTemplate(dev,
    manifest({ originalWorkAttestation: false }))),
    "ATTESTATION_REQUIRED");
  assert.equal(code(() => s.createTemplate(dev,
    manifest({ sourceDeclaration: "ছোট" }))),
    "ATTESTATION_REQUIRED");
  assert.equal(code(() => s.createTemplate(dev,
    manifest({ code: "process.exit()" }))), "CODE_NOT_ALLOWED");
  assert.equal(code(() => s.createTemplate(dev, manifest({
    hooks: [{ hook: "x.y", handler: "host.x", requires: [],
      handlerCode: "return 1" }] }))), "CODE_NOT_ALLOWED");
  for (const cap of ["db.read", "network.fetch", "fs.write",
    "secrets.read", "payment.charge", "tenant.cross"])
    assert.equal(code(() => s.createTemplate(dev, manifest({
      declaredCapabilities: [cap],
      hooks: [{ hook: "a.b", handler: "host.a", requires: [] }],
    }))), "CAPABILITY_NEVER", cap);
  assert.equal(code(() => s.createTemplate(dev, manifest({
    declaredCapabilities: ["magic.do"],
    hooks: [{ hook: "a.b", handler: "host.a", requires: [] }],
  }))), "CAPABILITY_UNKNOWN");
  assert.equal(s.listTemplates(dev).total, 6); // খাতায় কিছু পড়েনি
});

test("হুক অঘোষিত ক্ষমতা চাইলে ও অজানা ক্ষেত্রে প্রত্যাখ্যান", () => {
  const s = new PluginTemplatesService();
  assert.equal(code(() => s.createTemplate(dev, manifest({
    hooks: [{ hook: "a.b", handler: "host.a",
      requires: ["storage.kv"] }] }))), "CAPABILITY_NOT_DECLARED");
  assert.equal(code(() => s.createTemplate(dev,
    manifest({ surprise: true }))), "FORBIDDEN_FIELD");
  assert.equal(code(() => s.createTemplate(dev, manifest({
    configSchema: [{ key: "mode", type: "enum",
      options: ["a"], default: "b" }] }))), "INVALID_MANIFEST");
  assert.equal(code(() => s.createTemplate(dev, manifest({
    slug: "Bad Slug" }))), "INVALID_MANIFEST");
});

test("স্টার্টার থেকে উপসেটে নতুন ছাঁচ; বাড়ানো যায় না", () => {
  const s = new PluginTemplatesService();
  const derived = s.instantiate(dev, "kv-counter-starter", {
    newSlug: "my-counter", titleBn: "আমার গণনা",
    selectedCapabilities: ["storage.kv"],
    selectedHooks: ["counter.increment"],
    originalWorkAttestation: true,
    sourceDeclaration: "স্টার্টার থেকে কমিয়ে নিজের মতো সাজানো।",
  });
  assert.equal(derived.derivedFrom.slug, "kv-counter-starter");
  assert.deepEqual(
    derived.versions[0].declaredCapabilities, ["storage.kv"]);
  assert.equal(code(() => s.instantiate(dev, "kv-counter-starter", {
    newSlug: "my-counter-2",
    selectedCapabilities: ["storage.kv", "notify.send"],
    originalWorkAttestation: true,
    sourceDeclaration: "ক্ষমতা বাড়ানোর চেষ্টা করা হচ্ছে এখানে।",
  })), "CAPABILITY_NOT_DECLARED");
  assert.equal(code(() => s.instantiate(dev, "kv-counter-starter", {
    newSlug: "my-counter-3",
    sourceDeclaration: "অ্যাটেস্টেশন ছাড়া বানানোর চেষ্টা এখানে।",
  })), "ATTESTATION_REQUIRED");
});

test("হুবহু নকলে কপি-হোল্ড: অনুমোদন আটকায়, কারণসহ তুললে চলে", () => {
  const s = new PluginTemplatesService();
  s.instantiate(dev, "media-badge-starter", {
    newSlug: "badge-copy", titleBn: "ব্যাজ নকল",
    originalWorkAttestation: true,
    sourceDeclaration: "স্টার্টার হুবহু রেখে দেওয়া হয়েছে এখানে।",
  });
  const submitted = s.submit(dev, "badge-copy", "0.1.0");
  assert.equal(submitted.versions[0].copyHold, true);
  assert.equal(submitted.versions[0].copySuspectOf,
    "media-badge-starter");
  assert.equal(code(() => s.review(reviewer, "badge-copy", "0.1.0",
    { decision: "approved" })), "COPY_HOLD");
  assert.equal(code(() => s.clearCopyHold(reviewer, "badge-copy",
    "0.1.0", {})), "REASON_REQUIRED");
  s.clearCopyHold(reviewer, "badge-copy", "0.1.0",
    { note: "কাঠামো সাধারণ, মৌলিক বলে যাচাই হয়েছে" });
  const approved = s.review(reviewer, "badge-copy", "0.1.0",
    { decision: "approved" });
  assert.equal(approved.versions[0].state, "approved");
});

test("অন্যের প্রকাশিত ছাঁচের হুবহু কাঠামোতেও আটক; নিজেরটায় নয়", () => {
  const s = published();
  // নিজের পরের সংস্করণে একই কাঠামো আটক নয়
  s.createVersion(dev, "my-notice-plugin",
    manifest({ version: "1.1.0" }));
  const sub2 = s.submit(dev, "my-notice-plugin", "1.1.0");
  assert.equal(sub2.versions.find((v) => v.version === "1.1.0")
    .copyHold, false);
  s.createTemplate(dev2, manifest({ slug: "notice-clone" }));
  const sub = s.submit(dev2, "notice-clone", "1.0.0");
  assert.equal(sub.versions[0].copyHold, true);
});

test("পর্যালোচনা: নিজেরটা নিজে নয়, প্রত্যাখ্যানে কারণ বাধ্যতামূলক", () => {
  const s = new PluginTemplatesService();
  s.createTemplate(dev, manifest());
  s.submit(dev, "my-notice-plugin", "1.0.0");
  const selfReviewer = { ...dev, role: "reviewer" };
  assert.equal(code(() => s.review(selfReviewer, "my-notice-plugin",
    "1.0.0", { decision: "approved" })), "SELF_REVIEW");
  assert.equal(code(() => s.review(reviewer, "my-notice-plugin",
    "1.0.0", { decision: "rejected" })), "REASON_REQUIRED");
  const rejected = s.review(reviewer, "my-notice-plugin", "1.0.0",
    { decision: "rejected", note: "বিবরণ অসম্পূর্ণ" });
  assert.equal(rejected.versions[0].state, "rejected");
});

test("বসানো: সম্মতি বাধ্যতামূলক, উপসেট মাত্র, কনফিগ যাচাই", () => {
  const s = published();
  assert.equal(code(() => s.install(owner, {
    templateSlug: "my-notice-plugin", siteId: "site1",
    grantedCapabilities: ["content.read"],
  })), "CONSENT_REQUIRED");
  assert.equal(code(() => s.install(owner, {
    templateSlug: "my-notice-plugin", siteId: "site1",
    grantedCapabilities: ["storage.kv"], consent: true,
  })), "CAPABILITY_NOT_DECLARED");
  assert.equal(code(() => s.install(owner, {
    templateSlug: "my-notice-plugin", siteId: "site1",
    grantedCapabilities: ["db.read"], consent: true,
  })), "CAPABILITY_NEVER");
  assert.equal(code(() => s.install(owner, {
    templateSlug: "my-notice-plugin", siteId: "site1",
    grantedCapabilities: [], consent: true,
    config: { unknown: 1 } })), "FORBIDDEN_FIELD");
  const inst = s.install(owner, {
    templateSlug: "my-notice-plugin", siteId: "site1",
    grantedCapabilities: ["content.read"], consent: true });
  assert.deepEqual(inst.grantedCapabilities, ["content.read"]);
  // দ্বৈত বসানোয় একই ইনস্টলেশন
  const again = s.install(owner, {
    templateSlug: "my-notice-plugin", siteId: "site1",
    grantedCapabilities: ["content.read"], consent: true });
  assert.equal(again.id, inst.id);
});

test("স্টার্টার বসানো ও আবশ্যক কনফিগ ছাড়া প্রত্যাখ্যান", () => {
  const s = new PluginTemplatesService();
  assert.equal(code(() => s.install(owner, {
    templateSlug: "media-badge-starter", siteId: "site1",
    grantedCapabilities: ["media.read"], consent: true,
  })), "VALIDATION"); // badgeText আবশ্যক
  const inst = s.install(owner, {
    templateSlug: "media-badge-starter", siteId: "site1",
    grantedCapabilities: ["media.read", "ui.block.render"],
    consent: true, config: { badgeText: "নতুন" } });
  assert.equal(inst.templateSlug, "media-badge-starter");
});

test("হ্যান্ডলার অসংযুক্ত: সৎ ৫০৩, ব্যর্থতা-গণনা নয়, ভুয়া সাফল্য নয়", async () => {
  const s = new PluginTemplatesService(); // কোনো হ্যান্ডলার যুক্ত নয়
  const inst = s.install(owner, {
    templateSlug: "content-block-starter", siteId: "site1",
    grantedCapabilities: ["content.read", "ui.block.render"],
    consent: true });
  assert.equal(await codeAsync(() => s.invoke(owner, inst.id,
    { hook: "page.block.render", input: {} })), "HANDLER_UNBOUND");
  const rows = s.listInstallations(owner).installations;
  assert.equal(rows[0].state, "enabled");
  assert.equal(rows[0].failureCount, 0);
  const ledger = s.invocationLedger(owner, inst.id);
  assert.equal(ledger.total, 1);
  assert.equal(ledger.invocations[0].code, "HANDLER_UNBOUND");
  const view = s.getTemplate(owner, "content-block-starter");
  assert.equal(view.versions[0].hooks[0].handlerBound, false);
});

test("যুক্ত হ্যান্ডলার: শুধু সম্মত ক্ষমতাই প্রসঙ্গে থাকে", async () => {
  let seen = null;
  const s = new PluginTemplatesService({
    handlers: { "host.content_block": async (ctx, input) => {
      seen = ctx;
      return { ok: true, echo: input.x ?? null };
    } },
    hostApi: {
      "content.read": async () => [],
      "notify.send": async () => true,
    },
  });
  const inst = s.install(owner, {
    templateSlug: "content-block-starter", siteId: "site1",
    grantedCapabilities: ["content.read"], consent: true });
  // হুকের ui.block.render সম্মত নয় — আহ্বান আটকায়
  assert.equal(await codeAsync(() => s.invoke(owner, inst.id,
    { hook: "page.block.render", input: {} })),
    "CAPABILITY_NOT_GRANTED");
  s.setGrants(owner, inst.id, {
    grantedCapabilities: ["content.read", "ui.block.render"],
    consent: true });
  const out = await s.invoke(owner, inst.id,
    { hook: "page.block.render", input: { x: 7 } });
  assert.equal(out.output.echo, 7);
  assert.deepEqual(Object.keys(seen.host), ["content.read"]);
  assert.equal(seen.host["notify.send"], undefined);
  assert.equal(seen.host["db.read"], undefined);
});

test("বারবার ব্যর্থতায় সার্কিট খোলে, মূল অবস্থা সৎ, রিসেট চলে", async () => {
  const s = new PluginTemplatesService({
    handlers: { "host.content_block": async () => {
      throw new Error("ভিতরের গোপন বিবরণ");
    } },
  });
  const inst = s.install(owner, {
    templateSlug: "content-block-starter", siteId: "site1",
    grantedCapabilities: ["content.read", "ui.block.render"],
    consent: true });
  for (let i = 0; i < 3; i++)
    assert.equal(await codeAsync(() => s.invoke(owner, inst.id,
      { hook: "page.block.render", input: {} })), "HANDLER_FAILED");
  assert.equal(s.listInstallations(owner).installations[0].state,
    "circuit_open");
  assert.equal(await codeAsync(() => s.invoke(owner, inst.id,
    { hook: "page.block.render", input: {} })), "CIRCUIT_OPEN");
  s.resetCircuit(owner, inst.id);
  assert.equal(s.listInstallations(owner).installations[0].state,
    "enabled");
});

test("নতুন সংস্করণ: বড় হতে হবে, পুরোনো বদলানো যায় না", () => {
  const s = published();
  assert.equal(code(() => s.createVersion(dev, "my-notice-plugin",
    manifest())), "VERSION_IMMUTABLE");
  assert.equal(code(() => s.createVersion(dev, "my-notice-plugin",
    manifest({ version: "0.9.0" }))), "VERSION_NOT_NEWER");
  const v2 = s.createVersion(dev, "my-notice-plugin", manifest({
    version: "2.0.0",
    declaredCapabilities: ["content.read"],
    hooks: [{ hook: "notice.prepare", handler: "host.my_notice",
      requires: ["content.read"] }],
  }));
  assert.equal(v2.versions.length, 2);
  assert.equal(v2.currentPublished, "1.0.0");
});

test("প্রত্যাহারে আহ্বান বন্ধ, বন্ধ করা লেখা-বন্ধেও চলে", async () => {
  const s = published();
  const inst = s.install(owner, {
    templateSlug: "my-notice-plugin", siteId: "site1",
    grantedCapabilities: ["content.read", "notify.send"],
    consent: true });
  assert.equal(code(() => s.yank(dev, "my-notice-plugin", "1.0.0",
    {})), "REASON_REQUIRED");
  s.setModuleWrites(security,
    { enabled: false, reason: "নিরাপত্তা পরীক্ষা চলছে" });
  assert.equal(code(() => s.createTemplate(dev,
    manifest({ slug: "another-one" }))), "MODULE_DISABLED");
  assert.equal(code(() => s.install(owner, {
    templateSlug: "content-block-starter", siteId: "site2",
    grantedCapabilities: [], consent: true })), "MODULE_DISABLED");
  // নিরাপত্তার পথ তবু চলে
  s.yank(security, "my-notice-plugin", "1.0.0",
    { reason: "ঝুঁকি পাওয়া গেছে" });
  const disabled = s.disableInstallation(owner, inst.id, {});
  assert.equal(disabled.state, "disabled");
  s.setModuleWrites(security, { enabled: true });
  assert.equal(await codeAsync(() => s.invoke(owner, inst.id,
    { hook: "notice.prepare", input: {} })),
    "TEMPLATE_YANKED");
});

test("পুনরাবৃত্তি-চাবি: একই অনুরোধে একই ফল, ভিন্নে সংঘর্ষ", () => {
  const s = new PluginTemplatesService();
  const body = {
    newSlug: "counter-a", selectedCapabilities: ["storage.kv"],
    selectedHooks: ["counter.increment"],
    originalWorkAttestation: true,
    sourceDeclaration: "স্টার্টার কমিয়ে নিজের ছাঁচ বানানো হলো।",
    idempotencyKey: "k1",
  };
  const first = s.instantiate(dev, "kv-counter-starter", body);
  const again = s.instantiate(dev, "kv-counter-starter", body);
  assert.equal(again.slug, first.slug);
  assert.equal(code(() => s.instantiate(dev, "kv-counter-starter",
    { ...body, newSlug: "counter-b" })), "IDEMPOTENCY_CONFLICT");
});

test("পর্দা: বাংলা-ইংরেজি, এক বদল, অসংযুক্ত হ্যান্ডলার সৎ, মোবাইল", () => {
  const s = new PluginTemplatesService();
  const templates = s.listTemplates(owner).templates;
  const bn = pluginTemplatesScreen({ templates }, "bn");
  assert.equal(bn.languageToggle.count, 1);
  assert.equal(bn.layout, "mobile_first_cards");
  assert.equal(bn.minTouchTargetPx, 44);
  assert.equal(bn.total, 6);
  assert.ok(bn.neverNote.includes("কখনো"));
  assert.ok(bn.cards[0].hooks[0].handlerLabel.includes("যুক্ত নয়"));
  const en = pluginTemplatesScreen({ templates }, "en");
  assert.equal(en.headline, "Plugin templates");
  assert.ok(en.cards[0].capabilities[0].labelEn.length > 0);
  const empty = pluginTemplatesScreen({}, "bn");
  assert.equal(empty.state, "empty");
  assert.ok(empty.emptyLabel.length > 0);
});

test("পথ-কারখানা HTTP আকারে পুরো প্রবাহ ও ত্রুটির দুই ভাষা", async () => {
  const s = new PluginTemplatesService();
  const handle = createPluginTemplatesRoutes(s);
  const created = await handle({ method: "POST",
    path: "/api/developer/plugin-templates/templates",
    actor: dev, body: manifest() });
  assert.equal(created.status, 201);
  const submitted = await handle({ method: "POST",
    path: "/api/developer/plugin-templates/templates/my-notice-plugin/versions/1.0.0/submit",
    actor: dev, body: {} });
  assert.equal(submitted.status, 200);
  await handle({ method: "POST",
    path: "/api/developer/plugin-templates/templates/my-notice-plugin/versions/1.0.0/review",
    actor: reviewer, body: { decision: "approved" } });
  await handle({ method: "POST",
    path: "/api/developer/plugin-templates/templates/my-notice-plugin/versions/1.0.0/publish",
    actor: dev, body: {} });
  const installed = await handle({ method: "POST",
    path: "/api/developer/plugin-templates/installations",
    actor: owner, body: { templateSlug: "my-notice-plugin",
      siteId: "site1", grantedCapabilities: ["content.read"],
      consent: true } });
  assert.equal(installed.status, 201);
  const screen = await handle({ method: "GET",
    path: "/api/developer/plugin-templates/screen",
    actor: owner, query: { locale: "en" } });
  assert.equal(screen.body.screen.headline, "Plugin templates");
  const bad = await handle({ method: "DELETE",
    path: "/api/developer/plugin-templates/templates", actor: dev });
  assert.equal(bad.status, 405);
  assert.ok(bad.body.error.messages.bn.length > 0);
  assert.ok(bad.body.error.messages.en.length > 0);
  const missing = await handle({ method: "GET",
    path: "/api/developer/plugin-templates/templates/%E0%A4",
    actor: dev });
  assert.equal(missing.status, 404);
});

test("মাইগ্রেশন পাঠে: ৬ টেবিলে বাধ্যতামূলক RLS ও down, কোড-স্তম্ভ নেই", () => {
  const sql = readFileSync(new URL(
    "../migrations/0001_plugin_templates.sql", import.meta.url),
    "utf8");
  const down = readFileSync(new URL(
    "../migrations/0001_plugin_templates.down.sql", import.meta.url),
    "utf8");
  const tables = [...sql.matchAll(/CREATE TABLE (\w+)/g)]
    .map((m) => m[1]);
  assert.equal(tables.length, 6);
  for (const t of tables) {
    assert.ok(sql.includes(
      `ALTER TABLE ${t} FORCE ROW LEVEL SECURITY`), t);
    assert.ok(down.includes(`DROP TABLE IF EXISTS ${t}`), t);
  }
  assert.ok(sql.includes("original_work_attestation"));
  assert.ok(sql.includes("copy_hold"));
  assert.ok(!/\bcode\s+text\b/.test(sql));
  assert.ok(sql.includes("প্রয়োগ হয়নি"));
});

test("পরিসংখ্যানে গ্রাহক ০, আয় ০, পাইলট ০; অডিট শৃঙ্খল মিথ্যা নয়", () => {
  const s = published();
  const stats = s.stats(security);
  assert.equal(stats.customers, 0);
  assert.equal(stats.revenue, 0);
  assert.equal(stats.pilot, 0);
  assert.equal(stats.starterTemplates, 6);
  assert.equal(stats.auditChain, false);
  assert.equal(stats.handlersBound, 0);
  const audit = s.auditTrail(security);
  assert.equal(audit.auditChain, false);
  assert.ok(audit.total >= 4);
});

test("একই সাইটে দুই সংস্করণ একসঙ্গে চালু নয়, বন্ধের পর চলে", () => {
  const s = published();
  s.createVersion(dev, "my-notice-plugin", manifest({
    version: "2.0.0",
    declaredCapabilities: ["content.read"],
    hooks: [{ hook: "notice.prepare", handler: "host.my_notice",
      requires: ["content.read"] }],
  }));
  s.submit(dev, "my-notice-plugin", "2.0.0");
  s.review(reviewer, "my-notice-plugin", "2.0.0",
    { decision: "approved" });
  s.publish(dev, "my-notice-plugin", "2.0.0");
  const first = s.install(owner, {
    templateSlug: "my-notice-plugin", version: "1.0.0",
    siteId: "site1", grantedCapabilities: [], consent: true });
  assert.equal(code(() => s.install(owner, {
    templateSlug: "my-notice-plugin", version: "2.0.0",
    siteId: "site1", grantedCapabilities: [], consent: true,
  })), "INVALID_STATE");
  s.disableInstallation(owner, first.id, {});
  const second = s.install(owner, {
    templateSlug: "my-notice-plugin", version: "2.0.0",
    siteId: "site1", grantedCapabilities: [], consent: true });
  assert.equal(second.version, "2.0.0");
});

test("সম্মতি তুলে নিলে পরের আহ্বানেই আটকায়", async () => {
  let called = 0;
  const s = published(new PluginTemplatesService({
    handlers: { "host.my_notice": async () => {
      called += 1; return { ok: true };
    } },
  }));
  const inst = s.install(owner, {
    templateSlug: "my-notice-plugin", siteId: "site1",
    grantedCapabilities: ["content.read", "notify.send"],
    consent: true });
  await s.invoke(owner, inst.id, { hook: "notice.prepare", input: {} });
  s.setGrants(owner, inst.id,
    { grantedCapabilities: ["content.read"], consent: true });
  assert.equal(await codeAsync(() => s.invoke(owner, inst.id,
    { hook: "notice.prepare", input: {} })),
    "CAPABILITY_NOT_GRANTED");
  assert.equal(called, 1);
});

test("পর্দায় শিরোনামের HTML পালিয়ে যায়, বসানোর বোতাম সৎ", () => {
  const s = new PluginTemplatesService();
  s.createTemplate(dev, manifest({
    slug: "xss-plugin", titleBn: "<script>alert(1)</script>",
  }));
  s.submit(dev, "xss-plugin", "1.0.0");
  s.review(reviewer, "xss-plugin", "1.0.0", { decision: "approved" });
  s.publish(dev, "xss-plugin", "1.0.0");
  const screen = pluginTemplatesScreen(
    { templates: s.listTemplates(owner).templates }, "bn");
  const card = screen.cards.find((c) => c.slug === "xss-plugin");
  assert.ok(!card.title.includes("<script>"));
  assert.equal(card.canInstall, true);
  const frozen = pluginTemplatesScreen(
    { templates: s.listTemplates(owner).templates,
      writesFrozen: true }, "bn");
  assert.equal(frozen.cards.find((c) => c.slug === "xss-plugin")
    .canInstall, false);
  assert.ok(frozen.frozenLabel.length > 0);
});
