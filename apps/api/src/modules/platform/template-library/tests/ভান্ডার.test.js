// ধাপ ৮৭৬–৮৮০ QA: মূল প্রবাহের পরীক্ষা, নাম বাংলায়।
import test from "node:test";
import assert from "node:assert/strict";
import { TemplateLibraryService }
  from "../service.js";
import { templateLibraryScreen } from "../screen.js";
import { createTemplateLibraryRoutes, TEMPLATE_LIBRARY_ROUTES }
  from "../routes.js";

const creator = { tenantId: "school-1", actorId: "c-1", role: "member" };
const creatorAdmin = { tenantId: "school-1", actorId: "ta-1", role: "tenant_admin" };
const buyerAdmin = { tenantId: "shop-1", actorId: "ta-2", role: "tenant_admin" };
const buyerMember = { tenantId: "shop-1", actorId: "m-2", role: "member" };
const ops = { tenantId: "platform-1", actorId: "ops-1", role: "ops_observer", staffGrant: true };
const superAdmin = { tenantId: "platform-1", actorId: "sa-1", role: "super_admin", staffGrant: true };
const code = (fn, expected) => assert.throws(fn, (e) => e.code === expected);
const rejects = async (fn, expected) => assert.rejects(fn, (e) => e.code === expected);
const HASH = "a".repeat(64);
const checks = { originalityChecked: true, licenceChecked: true,
  assetSafetyChecked: true };

const payload = (over = {}) => ({
  name: "বিদ্যালয়ের মূল পৃষ্ঠা", category: "school-home",
  siteTypes: ["school"], priceTier: "free",
  licenceType: "own_original", originalWork: true,
  blocks: [
    { slotKey: "hero", type: "hero",
      sampleHeading: "নমুনা বিদ্যালয়", sampleBody: "নমুনা পরিচিতি",
      assetKey: "hero_img" },
    { slotKey: "about", type: "text",
      sampleHeading: "আমাদের সম্পর্কে", sampleBody: "নমুনা লেখা" },
  ],
  assets: [{ assetKey: "hero_img", kind: "image",
    licence: "own_original", altText: "বিদ্যালয় ভবন",
    contentHash: HASH }],
  ...over,
});
const ports = () => ({
  entitlementPort: async () => ({ entitled: true }),
  storagePort: { get: async ({ contentHash }) =>
    ({ contentHash, sizeBytes: 123 }) },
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

test("খসড়া অন্য ভাড়াটে দেখে না, প্রকাশের পর ভান্ডারে ওঠে", async () => {
  const svc = new TemplateLibraryService(ports());
  const t = svc.createTemplate(creator, payload());
  assert.equal(t.status, "draft");
  assert.equal(svc.listTemplates(buyerAdmin).total, 0);
  code(() => svc.previewTemplate(buyerAdmin, t.templateId), "NOT_FOUND");
  svc.submitVersion(creator, t.templateId, 1);
  assert.equal(svc.listReviewQueue(ops).total, 1);
  assert.equal(svc.listTemplates(buyerAdmin).total, 0);
  const done = await svc.reviewVersion(ops, t.templateId, 1,
    { decision: "approve", checks });
  assert.equal(done.status, "published");
  assert.equal(done.installCount, 0);
  const list = svc.listTemplates(buyerAdmin);
  assert.equal(list.total, 1);
  assert.equal(list.templates[0].installCount, 0);
  const preview = svc.previewTemplate(buyerAdmin, t.templateId);
  assert.equal(preview.blocks[0].isSample, true);
  assert.equal(preview.blocks[0].sampleHeading, "নমুনা বিদ্যালয়");
});

test("বসানো নিজের অনুলিপি; নমুনা চিহ্নিত, নিজের লেখা বসে", async () => {
  const svc = new TemplateLibraryService(ports());
  const id = await published(svc);
  const inst = await svc.installTemplate(buyerAdmin, id,
    { siteId: "site-1", clientRequestKey: "req-001" });
  assert.equal(inst.status, "installed");
  assert.equal(inst.siteApplyState, "applied");
  assert.equal(inst.sampleRemaining, 2);
  assert.equal(inst.blocks[0].isSample, true);
  const after = svc.setOwnContent(buyerAdmin, inst.installationId,
    { slotKey: "hero", heading: "আমাদের বিদ্যালয়",
      body: "আসল পরিচিতি" });
  assert.equal(after.sampleRemaining, 1);
  assert.equal(after.blocks[0].isSample, false);
  assert.equal(after.blocks[0].heading, "আমাদের বিদ্যালয়");
  assert.equal(after.blocks[1].isSample, true);
  assert.equal(svc.listTemplates(buyerAdmin)
    .templates[0].installCount, 1);
});

test("নতুন সংস্করণে অনুলিপি বদলায় না, হালনাগাদে নিজের লেখা থাকে", async () => {
  const svc = new TemplateLibraryService(ports());
  const id = await published(svc);
  const inst = await svc.installTemplate(buyerAdmin, id,
    { siteId: "site-1", clientRequestKey: "req-001" });
  svc.setOwnContent(buyerAdmin, inst.installationId,
    { slotKey: "hero", heading: "আমাদের বিদ্যালয়", body: "আসল" });
  svc.addVersion(creator, id, {
    blocks: [
      { slotKey: "hero", type: "hero",
        sampleHeading: "নতুন নমুনা", sampleBody: "নতুন" },
      { slotKey: "notice", type: "text",
        sampleHeading: "বিজ্ঞপ্তি", sampleBody: "নমুনা বিজ্ঞপ্তি" },
    ], assets: [] });
  svc.submitVersion(creator, id, 2);
  const reviewed = await svc.reviewVersion(ops, id, 2,
    { decision: "approve", checks });
  assert.equal(reviewed.installersNotified, 1);
  const before = svc.getInstallation(buyerAdmin, inst.installationId);
  assert.equal(before.version, 1);
  assert.equal(before.updateAvailable, true);
  assert.equal(before.blocks[0].heading, "আমাদের বিদ্যালয়");
  const upgraded = await svc.upgradeInstallation(buyerAdmin,
    inst.installationId);
  assert.equal(upgraded.version, 2);
  assert.equal(upgraded.blocks[0].heading, "আমাদের বিদ্যালয়");
  assert.equal(upgraded.blocks[1].slotKey, "notice");
  assert.equal(upgraded.blocks[1].isSample, true);
  await rejects(() => svc.upgradeInstallation(buyerAdmin,
    inst.installationId), "NO_UPDATE");
});

test("একই সাইটে আবার বসালে দ্বৈত অনুলিপি হয় না", async () => {
  const svc = new TemplateLibraryService(ports());
  const id = await published(svc);
  const first = await svc.installTemplate(buyerAdmin, id,
    { siteId: "site-1", clientRequestKey: "req-001" });
  const again = await svc.installTemplate(buyerAdmin, id,
    { siteId: "site-1", clientRequestKey: "req-002" });
  assert.equal(again.alreadyInstalled, true);
  assert.equal(again.installationId, first.installationId);
  const sameKey = await svc.installTemplate(buyerAdmin, id,
    { siteId: "site-1", clientRequestKey: "req-001" });
  assert.equal(sameKey.alreadyRequested, true);
  await rejects(() => svc.installTemplate(buyerAdmin, id,
    { siteId: "site-2", clientRequestKey: "req-001" }),
    "INSTALL_CONFLICT");
  assert.equal(svc.listInstallations(buyerAdmin).total, 1);
});

test("paid ছাঁচে অধিকার পোর্ট অসংযুক্ত হলে সৎ pending", async () => {
  const p = ports(); delete p.entitlementPort;
  const svc = new TemplateLibraryService(p);
  const id = await published(svc, { priceTier: "paid" });
  const inst = await svc.installTemplate(buyerAdmin, id,
    { siteId: "site-1", clientRequestKey: "req-001" });
  assert.equal(inst.status, "pending_entitlement");
  assert.equal(inst.pendingReason, "entitlement_unbound");
  assert.equal(svc.listTemplates(buyerAdmin)
    .templates[0].installCount, 0);
  svc.entitlementPort = async () => ({ entitled: true });
  const done = await svc.processInstallation(buyerAdmin,
    inst.installationId);
  assert.equal(done.status, "installed");
});

test("অধিকার না পেলে entitlement_denied, ভুয়া বসানো নয়", async () => {
  const p = ports();
  p.entitlementPort = async () => ({ entitled: false });
  const svc = new TemplateLibraryService(p);
  const id = await published(svc, { priceTier: "paid" });
  const inst = await svc.installTemplate(buyerAdmin, id,
    { siteId: "site-1", clientRequestKey: "req-001" });
  assert.equal(inst.status, "entitlement_denied");
});

test("সংরক্ষণ অসংযুক্ত বা সম্পদ অনুপস্থিত হলে pending_storage", async () => {
  const p = ports(); delete p.storagePort;
  const svc = new TemplateLibraryService(p);
  const id = await published(svc);
  const inst = await svc.installTemplate(buyerAdmin, id,
    { siteId: "site-1", clientRequestKey: "req-001" });
  assert.equal(inst.status, "pending_storage");
  svc.storagePort = { get: async () => null };
  const still = await svc.processInstallation(buyerAdmin,
    inst.installationId);
  assert.equal(still.status, "pending_storage");
  assert.equal(still.pendingReason, "asset_missing");
  svc.storagePort = { get: async ({ contentHash }) =>
    ({ contentHash, sizeBytes: 5 }) };
  const done = await svc.processInstallation(buyerAdmin,
    inst.installationId);
  assert.equal(done.status, "installed");
});

test("সম্পদ-যাচাই অসংযুক্ত হলে প্রকাশ 503, যাচাই ব্যর্থ হলে আটকায়", async () => {
  const p = ports(); delete p.assetVerifyPort;
  const svc = new TemplateLibraryService(p);
  const t = svc.createTemplate(creator, payload());
  svc.submitVersion(creator, t.templateId, 1);
  await rejects(() => svc.reviewVersion(ops, t.templateId, 1,
    { decision: "approve", checks }),
    "ASSET_VERIFICATION_UNBOUND");
  assert.equal(svc.getTemplate(creator, t.templateId)
    .status, "in_review");
  svc.assetVerifyPort = async ({ assets }) => ({
    results: assets.map((a) => ({ assetKey: a.assetKey,
      verified: false })) });
  await rejects(() => svc.reviewVersion(ops, t.templateId, 1,
    { decision: "approve", checks }), "ASSET_INVALID");
  assert.equal(svc.listTemplates(buyerAdmin).total, 0);
});

test("প্রত্যাখ্যানে কারণ লাগে, আবার জমা দিয়ে প্রকাশ হয়", async () => {
  const svc = new TemplateLibraryService(ports());
  const t = svc.createTemplate(creator, payload());
  svc.submitVersion(creator, t.templateId, 1);
  await rejects(() => svc.reviewVersion(ops, t.templateId, 1,
    { decision: "reject" }), "REASON_REQUIRED");
  const rejected = await svc.reviewVersion(ops, t.templateId, 1,
    { decision: "reject", reason: "অনুমতিপত্রের তথ্য অসম্পূর্ণ" });
  assert.equal(rejected.status, "rejected");
  svc.submitVersion(creator, t.templateId, 1);
  const done = await svc.reviewVersion(ops, t.templateId, 1,
    { decision: "approve", checks });
  assert.equal(done.status, "published");
});

test("apply পোর্ট অসংযুক্ত হলে সাইট বদলের দাবি নয়", async () => {
  const p = ports(); delete p.applyPort;
  const svc = new TemplateLibraryService(p);
  const id = await published(svc);
  const inst = await svc.installTemplate(buyerAdmin, id,
    { siteId: "site-1", clientRequestKey: "req-001" });
  assert.equal(inst.status, "installed");
  assert.equal(inst.siteApplyState, "pending_unbound");
});

test("স্থগিতে ভান্ডার থেকে ওঠে, অনুলিপি থাকে; পুনর্বহাল হয়", async () => {
  const svc = new TemplateLibraryService(ports());
  const id = await published(svc);
  const inst = await svc.installTemplate(buyerAdmin, id,
    { siteId: "site-1", clientRequestKey: "req-001" });
  svc.suspendTemplate(superAdmin, id,
    { reason: "অনুমতিপত্র নিয়ে অভিযোগ যাচাই হচ্ছে" });
  assert.equal(svc.listTemplates(buyerAdmin).total, 0);
  code(() => svc.previewTemplate(buyerAdmin, id), "NOT_FOUND");
  const kept = svc.getInstallation(buyerAdmin, inst.installationId);
  assert.equal(kept.status, "installed");
  assert.equal(kept.templateSuspended, true);
  svc.reinstateTemplate(superAdmin, id,
    { reason: "যাচাইয়ে অনুমতিপত্র ঠিক পাওয়া গেছে" });
  assert.equal(svc.listTemplates(buyerAdmin).total, 1);
});

test("প্রত্যাহারে অনুলিপি মুছে যায়, কিল-সুইচেও চলে", async () => {
  let enabled = true;
  const svc = new TemplateLibraryService({ ...ports(),
    killSwitch: { isEnabled: () => enabled } });
  const id = await published(svc);
  const inst = await svc.installTemplate(buyerAdmin, id,
    { siteId: "site-1", clientRequestKey: "req-001" });
  enabled = false;
  code(() => svc.createTemplate(creator, payload()),
    "MODULE_DISABLED");
  await rejects(() => svc.installTemplate(buyerAdmin, id,
    { siteId: "site-9", clientRequestKey: "req-009" }),
    "MODULE_DISABLED");
  const revoked = svc.revokeInstallation(buyerAdmin,
    inst.installationId);
  assert.equal(revoked.status, "revoked");
  assert.equal(revoked.blocks.length, 0);
  const again = svc.revokeInstallation(buyerAdmin,
    inst.installationId);
  assert.equal(again.alreadyRevoked, true);
});

test("পর্দা: একটিমাত্র বাংলা|EN, নমুনা ও pending সৎভাবে", async () => {
  const svc = new TemplateLibraryService({});
  const empty = templateLibraryScreen(svc.screenData(buyerAdmin), "bn");
  assert.equal(empty.state, "empty");
  assert.equal(empty.languageToggle.count, 1);
  assert.ok(empty.emptyLabel.includes("কোনো প্রকাশিত ছাঁচ নেই"));
  assert.ok(empty.portLabel);
  assert.equal(empty.auditChain, false);
  assert.equal(empty.layout, "mobile_first_cards");
  const svc2 = new TemplateLibraryService(ports());
  const id = await published(svc2);
  await svc2.installTemplate(buyerAdmin, id,
    { siteId: "site-1", clientRequestKey: "req-001" });
  const bn = templateLibraryScreen(svc2.screenData(buyerAdmin), "bn");
  assert.equal(bn.templateCards[0].installCount, 1);
  assert.equal(bn.installationCards[0].sampleRemaining, 2);
  assert.ok(bn.installationCards[0].sampleLabel.includes("নমুনা"));
  const en = templateLibraryScreen(svc2.screenData(buyerAdmin), "en");
  assert.equal(en.languageToggle.selected, "en");
  assert.ok(en.installationCards[0].sampleLabel.includes("Sample"));
});

test("পথ-কারখানা: অধিবেশন থেকে ভূমিকা, দেহ থেকে নয়", async () => {
  const svc = new TemplateLibraryService(ports());
  const handle = createTemplateLibraryRoutes(svc);
  assert.equal(TEMPLATE_LIBRARY_ROUTES.length, 21);
  const created = await handle({ method: "POST",
    path: "/api/platform/template-library/templates",
    actor: creator, body: payload() });
  assert.equal(created.status, 201);
  const id = created.body.templateId;
  const forged = await handle({ method: "POST",
    path: "/api/platform/template-library/templates",
    actor: creator, body: { ...payload(), tenantId: "shop-1" } });
  assert.equal(forged.status, 400);
  assert.equal(forged.body.error.code, "FORBIDDEN_FIELD");
  assert.ok(forged.body.error.messages.bn);
  assert.ok(forged.body.error.messages.en);
  await handle({ method: "POST",
    path: `/api/platform/template-library/templates/${id}/versions/1/submit`,
    actor: creator, body: {} });
  const reviewed = await handle({ method: "POST",
    path: `/api/admin/platform/template-library/templates/${id}/versions/1/review`,
    actor: ops, body: { decision: "approve", checks } });
  assert.equal(reviewed.status, 200);
  const preview = await handle({ method: "GET",
    path: `/api/platform/template-library/templates/${id}/preview`,
    actor: buyerMember });
  assert.equal(preview.status, 200);
  assert.equal(preview.body.blocks[0].isSample, true);
  const installed = await handle({ method: "POST",
    path: `/api/platform/template-library/templates/${id}/install`,
    actor: buyerAdmin,
    body: { siteId: "site-1", clientRequestKey: "req-001" } });
  assert.equal(installed.status, 201);
  const screen = await handle({ method: "GET",
    path: "/api/platform/template-library/screen",
    actor: buyerAdmin, query: { locale: "en" } });
  assert.equal(screen.body.screen.languageToggle.count, 1);
  const wrongMethod = await handle({ method: "GET",
    path: "/api/platform/template-library/nope", actor: buyerAdmin });
  assert.equal(wrongMethod.status, 405);
  const unknown = await handle({ method: "GET",
    path: "/api/elsewhere", actor: buyerAdmin });
  assert.equal(unknown.status, 404);
});

test("পরিসংখ্যান ও অডিট: আসল গণনা, ০/০/০, বিষয়বস্তু অডিটে নয়", async () => {
  const svc = new TemplateLibraryService(ports());
  const id = await published(svc);
  await svc.installTemplate(buyerAdmin, id,
    { siteId: "site-1", clientRequestKey: "req-001" });
  const stats = svc.stats(ops);
  assert.equal(stats.templates, 1);
  assert.equal(stats.byTemplateStatus.published, 1);
  assert.equal(stats.byInstallationStatus.installed, 1);
  assert.equal(stats.customers, 0);
  assert.equal(stats.revenue, 0);
  assert.equal(stats.pilot, 0);
  assert.equal(stats.auditChain, false);
  const audit = svc.auditTrail(superAdmin);
  const text = JSON.stringify(audit.entries);
  assert.ok(!text.includes("নমুনা বিদ্যালয়"));
  assert.ok(!text.includes(HASH));
  assert.ok(audit.total >= 4);
});

test("নির্মাতা-অ্যাডমিন নিজের ভাড়াটের খসড়া দেখেন", async () => {
  const svc = new TemplateLibraryService(ports());
  const t = svc.createTemplate(creator, payload());
  assert.equal(svc.getTemplate(creatorAdmin, t.templateId)
    .status, "draft");
  assert.equal(svc.listTemplates(creator).total, 1);
});
