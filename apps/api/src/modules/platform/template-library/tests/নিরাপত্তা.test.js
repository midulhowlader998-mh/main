// ধাপ ৮৮০ Security যাচাই: অনুমতি, ভাড়াটে বিচ্ছিন্নতা,
// গোপন তথ্য ও অপব্যবহার-রোধের পরীক্ষা, নাম বাংলায়।
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { TemplateLibraryService }
  from "../service.js";
import { ERROR_TEXT } from "../errors.js";

const creator = { tenantId: "school-1", actorId: "c-1", role: "member" };
const creatorMate = { tenantId: "school-1", actorId: "m-9", role: "member" };
const buyerAdmin = { tenantId: "shop-1", actorId: "ta-2", role: "tenant_admin" };
const buyerMember = { tenantId: "shop-1", actorId: "m-2", role: "member" };
const buyerReadonly = { tenantId: "shop-1", actorId: "r-2", role: "readonly_member" };
const ops = { tenantId: "platform-1", actorId: "ops-1", role: "ops_observer", staffGrant: true };
const opsNoGrant = { tenantId: "platform-1", actorId: "ops-1", role: "ops_observer" };
const superAdmin = { tenantId: "platform-1", actorId: "sa-1", role: "super_admin", staffGrant: true };
const superNoGrant = { tenantId: "platform-1", actorId: "sa-1", role: "super_admin" };
const code = (fn, expected) => assert.throws(fn, (e) => e.code === expected);
const rejects = async (fn, expected) => assert.rejects(fn, (e) => e.code === expected);
const HASH = "b".repeat(64);
const checks = { originalityChecked: true, licenceChecked: true,
  assetSafetyChecked: true };
const payload = (over = {}) => ({
  name: "দোকানের পৃষ্ঠা", category: "shop-home",
  siteTypes: ["ecommerce"], priceTier: "free",
  licenceType: "own_original", originalWork: true,
  blocks: [{ slotKey: "hero", type: "hero",
    sampleHeading: "নমুনা দোকান", sampleBody: "নমুনা" }],
  assets: [], ...over,
});
const ports = () => ({
  entitlementPort: async () => ({ entitled: true }),
  storagePort: { get: async ({ contentHash }) =>
    ({ contentHash, sizeBytes: 1 }) },
  assetVerifyPort: async ({ assets }) => ({
    results: assets.map((a) => ({ assetKey: a.assetKey,
      verified: true })) }),
  applyPort: async ({ snapshotHash }) =>
    ({ applied: true, snapshotHash }),
});
async function published(svc, over = {}) {
  const t = svc.createTemplate(creator, payload(over));
  svc.submitVersion(creator, t.templateId, 1);
  await svc.reviewVersion(ops, t.templateId, 1,
    { decision: "approve", checks });
  return t.templateId;
}

test("কর্মী grant ছাড়া সব কর্মী-কাজে denied", async () => {
  const svc = new TemplateLibraryService(ports());
  const t = svc.createTemplate(creator, payload());
  svc.submitVersion(creator, t.templateId, 1);
  await rejects(() => svc.reviewVersion(opsNoGrant, t.templateId, 1,
    { decision: "approve", checks }), "FORBIDDEN");
  code(() => svc.listReviewQueue(opsNoGrant), "FORBIDDEN");
  code(() => svc.stats(superNoGrant), "FORBIDDEN");
  code(() => svc.auditTrail(superNoGrant), "FORBIDDEN");
  code(() => svc.suspendTemplate(superNoGrant, t.templateId,
    { reason: "কারণ লেখা আছে" }), "FORBIDDEN");
  // grant ছাড়া কর্মী জমা-দেওয়া ছাঁচও দেখেন না।
  code(() => svc.getTemplate(opsNoGrant, t.templateId), "NOT_FOUND");
});

test("grant-বাঁধা কর্মী ছাঁচ বানান, বসান বা লেখা বসান না", async () => {
  const svc = new TemplateLibraryService(ports());
  code(() => svc.createTemplate(ops, payload()), "FORBIDDEN");
  code(() => svc.createTemplate(superAdmin, payload()), "FORBIDDEN");
  const id = await published(svc);
  await rejects(() => svc.installTemplate(superAdmin, id,
    { siteId: "site-1", clientRequestKey: "req-001" }), "FORBIDDEN");
  const inst = await svc.installTemplate(buyerAdmin, id,
    { siteId: "site-1", clientRequestKey: "req-001" });
  // কর্মী অন্য ভাড়াটের অনুলিপি পথে পান না।
  code(() => svc.getInstallation(superAdmin, inst.installationId),
    "NOT_FOUND");
  code(() => svc.setOwnContent(superAdmin, inst.installationId,
    { slotKey: "hero", heading: "লেখা" }), "NOT_FOUND");
});

test("ভূমিকা: সদস্য বসান না, শুধু-পড়া বানান/বসান না, সদস্য পর্যালোচনা নয়", async () => {
  const svc = new TemplateLibraryService(ports());
  const id = await published(svc);
  await rejects(() => svc.installTemplate(buyerMember, id,
    { siteId: "site-1", clientRequestKey: "req-001" }), "FORBIDDEN");
  await rejects(() => svc.installTemplate(buyerReadonly, id,
    { siteId: "site-1", clientRequestKey: "req-001" }), "FORBIDDEN");
  code(() => svc.createTemplate(buyerReadonly, payload()), "FORBIDDEN");
  assert.equal(svc.previewTemplate(buyerReadonly, id)
    .blocks[0].isSample, true);
  const t = svc.createTemplate(creator, payload());
  svc.submitVersion(creator, t.templateId, 1);
  await rejects(() => svc.reviewVersion(buyerMember, t.templateId, 1,
    { decision: "approve", checks }), "FORBIDDEN");
});

test("অন্য ভাড়াটে খসড়া/জমা/প্রত্যাখ্যাত ও অনুলিপি সব পথে NOT_FOUND", async () => {
  const svc = new TemplateLibraryService(ports());
  const t = svc.createTemplate(creator, payload());
  code(() => svc.getTemplate(buyerAdmin, t.templateId), "NOT_FOUND");
  code(() => svc.getTemplate(creatorMate, t.templateId), "NOT_FOUND");
  await rejects(() => svc.installTemplate(buyerAdmin, t.templateId,
    { siteId: "site-1", clientRequestKey: "req-001" }), "NOT_FOUND");
  svc.submitVersion(creator, t.templateId, 1);
  code(() => svc.previewTemplate(buyerAdmin, t.templateId),
    "NOT_FOUND");
  await svc.reviewVersion(ops, t.templateId, 1,
    { decision: "reject", reason: "মান যথেষ্ট নয়" });
  code(() => svc.getTemplate(buyerAdmin, t.templateId), "NOT_FOUND");
  const id = await published(svc);
  const inst = await svc.installTemplate(buyerAdmin, id,
    { siteId: "site-1", clientRequestKey: "req-002" });
  const stranger = { tenantId: "clinic-1", actorId: "ta-3",
    role: "tenant_admin" };
  code(() => svc.getInstallation(stranger, inst.installationId),
    "NOT_FOUND");
  code(() => svc.setOwnContent(stranger, inst.installationId,
    { slotKey: "hero", heading: "লেখা" }), "NOT_FOUND");
  code(() => svc.revokeInstallation(stranger, inst.installationId),
    "NOT_FOUND");
  assert.equal(svc.listInstallations(stranger).total, 0);
});

test("স্ক্রিপ্ট, বাইরের লিংক ও অনিরাপদ খণ্ড জমাতেই প্রত্যাখ্যান", () => {
  const svc = new TemplateLibraryService(ports());
  const bad = [
    { sampleHeading: "<script>alert(1)</script>" },
    { sampleBody: "ক্লিক করুন https://example.com" },
    { sampleBody: "javascript:alert(1)" },
    { sampleHeading: "শিরোনাম", sampleBody: "x onclick=evil()" },
    { sampleBody: "www.example.com দেখুন" },
  ];
  for (const b of bad)
    code(() => svc.createTemplate(creator, payload({
      blocks: [{ slotKey: "hero", type: "hero",
        sampleHeading: "ঠিক আছে", sampleBody: "ঠিক", ...b }] })),
      "TEMPLATE_UNSAFE");
  code(() => svc.createTemplate(creator, payload({
    blocks: [{ slotKey: "hero", type: "form",
      sampleHeading: "ফর্ম" }] })), "VALIDATION");
  code(() => svc.createTemplate(creator, payload({
    blocks: [{ slotKey: "hero", type: "image",
      sampleHeading: "ছবি" }] })), "VALIDATION");
  code(() => svc.createTemplate(creator, payload({
    blocks: [{ slotKey: "hero", type: "hero",
      sampleHeading: "শিরোনাম", assetKey: "undeclared" }] })),
    "VALIDATION");
  code(() => svc.createTemplate(creator, payload({
    blocks: [
      { slotKey: "hero", type: "hero", sampleHeading: "এক" },
      { slotKey: "hero", type: "text", sampleHeading: "দুই" },
    ] })), "VALIDATION");
});

test("অনুমতিহীন সম্পদ ও ঘোষণা ছাড়া জমা হয় না", () => {
  const svc = new TemplateLibraryService(ports());
  code(() => svc.createTemplate(creator,
    payload({ originalWork: false })), "LICENCE_REQUIRED");
  code(() => svc.createTemplate(creator,
    payload({ licenceType: "copied" })), "LICENCE_REQUIRED");
  code(() => svc.createTemplate(creator,
    payload({ licenceType: "licensed" })), "LICENCE_REQUIRED");
  const asset = { assetKey: "img", kind: "image",
    altText: "ছবি", contentHash: HASH };
  code(() => svc.createTemplate(creator, payload({
    blocks: [{ slotKey: "hero", type: "image",
      sampleHeading: "ছবি", assetKey: "img" }],
    assets: [asset] })), "LICENCE_REQUIRED");
  code(() => svc.createTemplate(creator, payload({
    blocks: [{ slotKey: "hero", type: "image",
      sampleHeading: "ছবি", assetKey: "img" }],
    assets: [{ ...asset, licence: "licensed" }] })),
    "LICENCE_REQUIRED");
  const ok = svc.createTemplate(creator, payload({
    licenceType: "licensed",
    licenceNote: "নির্মাতার কাছ থেকে লিখিত অনুমতি আছে",
    blocks: [{ slotKey: "hero", type: "image",
      sampleHeading: "ছবি", assetKey: "img" }],
    assets: [{ ...asset, licence: "licensed",
      licenceNote: "ছবির মালিকের লিখিত অনুমতি আছে" }] }));
  assert.equal(ok.status, "draft");
});

test("বানানো গণনা ও অবস্থা দেহ থেকে পাঠানো যায় না", async () => {
  const svc = new TemplateLibraryService(ports());
  for (const f of ["installCount", "rating", "salesCount",
    "popularity", "status", "tenantId", "staffGrant", "published",
    "entitled"])
    code(() => svc.createTemplate(creator,
      { ...payload(), [f]: 999 }), "FORBIDDEN_FIELD");
  const id = await published(svc);
  await rejects(() => svc.installTemplate(buyerAdmin, id,
    { siteId: "site-1", clientRequestKey: "req-001",
      entitled: true }), "FORBIDDEN_FIELD");
});

test("প্রকাশে তিন যাচাই-চিহ্ন বাধ্যতামূলক", async () => {
  const svc = new TemplateLibraryService(ports());
  const t = svc.createTemplate(creator, payload());
  svc.submitVersion(creator, t.templateId, 1);
  await rejects(() => svc.reviewVersion(ops, t.templateId, 1,
    { decision: "approve" }), "REVIEW_CHECKS_REQUIRED");
  await rejects(() => svc.reviewVersion(ops, t.templateId, 1,
    { decision: "approve",
      checks: { originalityChecked: true, licenceChecked: true } }),
    "REVIEW_CHECKS_REQUIRED");
  assert.equal(svc.listTemplates(buyerAdmin).total, 0);
});

test("নিজের লেখায় স্ক্রিপ্ট নয়, অজানা slot নয়", async () => {
  const svc = new TemplateLibraryService(ports());
  const id = await published(svc);
  const inst = await svc.installTemplate(buyerAdmin, id,
    { siteId: "site-1", clientRequestKey: "req-001" });
  code(() => svc.setOwnContent(buyerAdmin, inst.installationId,
    { slotKey: "hero", heading: "<script>x</script>" }),
    "TEMPLATE_UNSAFE");
  code(() => svc.setOwnContent(buyerAdmin, inst.installationId,
    { slotKey: "nope", heading: "লেখা" }), "VALIDATION");
  // বসানো সদস্যের কাছে দৃশ্যমান নয়, তাই NOT_FOUND।
  code(() => svc.setOwnContent(buyerMember, inst.installationId,
    { slotKey: "hero", heading: "লেখা" }), "NOT_FOUND");
});

test("হালনাগাদে অধিকার/সংরক্ষণ অসংযুক্ত হলে পুরোনো অনুলিপি থাকে", async () => {
  const svc = new TemplateLibraryService(ports());
  const id = await published(svc, { priceTier: "paid" });
  const inst = await svc.installTemplate(buyerAdmin, id,
    { siteId: "site-1", clientRequestKey: "req-001" });
  svc.addVersion(creator, id, {
    blocks: [{ slotKey: "hero", type: "hero",
      sampleHeading: "নতুন নমুনা" }], assets: [] });
  svc.submitVersion(creator, id, 2);
  await svc.reviewVersion(ops, id, 2,
    { decision: "approve", checks });
  svc.entitlementPort = null;
  await rejects(() => svc.upgradeInstallation(buyerAdmin,
    inst.installationId), "ENTITLEMENT_UNBOUND");
  assert.equal(svc.getInstallation(buyerAdmin,
    inst.installationId).version, 1);
});

test("সীমা ও revision সংঘর্ষ", async () => {
  const svc = new TemplateLibraryService({ ...ports(),
    maxTemplatesPerTenant: 1, maxBlocks: 1 });
  const t = svc.createTemplate(creator, payload());
  code(() => svc.createTemplate(creator, payload()),
    "LIMIT_REACHED");
  code(() => svc.submitVersion(creator, t.templateId, 1,
    { expectedRevision: 99 }), "REVISION_CONFLICT");
  const svc2 = new TemplateLibraryService({ ...ports(),
    maxBlocks: 1 });
  code(() => svc2.createTemplate(creator, payload({
    blocks: [
      { slotKey: "a", type: "text", sampleHeading: "এক" },
      { slotKey: "b", type: "text", sampleHeading: "দুই" },
    ] })), "VALIDATION");
});

test("সব ত্রুটির বাংলা ও ইংরেজি বার্তা, সময়ের প্রতিশ্রুতি নয়", () => {
  for (const [codeName, text] of Object.entries(ERROR_TEXT)) {
    assert.ok(text.bn.length > 3, codeName);
    assert.ok(text.en.length > 3, codeName);
    assert.ok(!/শীঘ্রই|মিনিট|ঘণ্টা|দিনের মধ্যে/.test(text.bn),
      codeName);
    assert.ok(!/soon|within \d|minutes|hours/i.test(text.en),
      codeName);
  }
});

test("মাইগ্রেশন: RLS, তারিখ/সময় স্তম্ভ নয়, বানানো গণনার স্তম্ভ নয়", () => {
  const sql = readFileSync(new URL(
    "../migrations/0001_template_library.sql", import.meta.url),
    "utf8");
  const down = readFileSync(new URL(
    "../migrations/0001_template_library.down.sql", import.meta.url),
    "utf8");
  for (const table of ["template_library_templates",
    "template_library_versions", "template_library_assets",
    "template_library_reviews", "template_library_installations",
    "template_library_audit"]) {
    assert.ok(sql.includes(`CREATE TABLE ${table}`), table);
    assert.ok(sql.includes(
      `ALTER TABLE ${table} ENABLE ROW LEVEL SECURITY`), table);
    assert.ok(down.includes(`DROP TABLE IF EXISTS ${table}`), table);
  }
  assert.ok(!/timestamp|created_at|updated_at|expires_at/i.test(sql));
  assert.ok(!/popularity|rating|sales_count|install_count/i
    .test(sql));
  assert.ok(sql.includes("originality_checked"));
  assert.ok(sql.includes("app.template_library_staff"));
});

test("স্থগিত ছাঁচ নতুন সংস্করণ প্রকাশ করে স্থগিত এড়াতে পারে না", async () => {
  const svc = new TemplateLibraryService(ports());
  const id = await published(svc);
  svc.addVersion(creator, id, {
    blocks: [{ slotKey: "hero", type: "hero",
      sampleHeading: "নতুন নমুনা" }], assets: [] });
  svc.submitVersion(creator, id, 2);
  svc.suspendTemplate(superAdmin, id,
    { reason: "অভিযোগ যাচাই চলছে" });
  await rejects(() => svc.reviewVersion(ops, id, 2,
    { decision: "approve", checks }), "INVALID_STATE");
  assert.equal(svc.listTemplates(buyerAdmin).total, 0);
  // প্রত্যাখ্যান তবু চলবে।
  const rejected = await svc.reviewVersion(ops, id, 2,
    { decision: "reject", reason: "স্থগিত অবস্থায় প্রকাশ নয়" });
  assert.equal(rejected.status, "suspended");
});
