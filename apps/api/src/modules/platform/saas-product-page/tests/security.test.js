// ধাপ ৯৬৫ Security: আক্রমণ-পরীক্ষা, নাম বাংলায়।
import test from "node:test";
import assert from "node:assert/strict";
import { SaasProductPageService } from "../service.js";
import { createSaasProductPageRoutes } from "../routes.js";

const admin = { tenantId: "school-1", actorId: "ta-1", role: "tenant_admin" };
const editor = { tenantId: "school-1", actorId: "ed-1", role: "editor" };
const billing = { tenantId: "school-1", actorId: "ba-1", role: "billing_admin" };
const viewer = { tenantId: "school-1", actorId: "v-1", role: "viewer" };
const other = { tenantId: "school-2", actorId: "ta-2", role: "tenant_admin" };
const code = (fn, expected) => assert.throws(fn,
  (e) => e.code === expected);
const rejects = async (fn, expected) => assert.rejects(fn,
  (e) => e.code === expected);
const LIMITS_BN = "১টি প্রতিষ্ঠান, ৫০০ শিক্ষার্থী";
const LIMITS_EN = "1 institution, 500 students";
const def = (over = {}) => ({
  slug: "school-suite", productName: "SchoolSuite",
  headlineBn: "প্রতিষ্ঠান চালানোর সফটওয়্যার",
  headlineEn: "Software to run your institution",
  summaryBn: "ভর্তি ও উপস্থিতি এক জায়গায় রাখুন।",
  summaryEn: "Keep admission and attendance in one place.",
  features: [{ featureId: "attendance", nameBn: "উপস্থিতি",
    nameEn: "Attendance",
    descriptionBn: "প্রতিদিনের উপস্থিতি লেখা যায়।",
    descriptionEn: "Daily attendance can be recorded.",
    availability: "available", sourceKind: "own_record",
    sourceRef: "record:feature-attendance" }],
  plans: [{ planId: "basic", billingPlanRef: "plan:basic",
    nameBn: "মৌলিক", nameEn: "Basic",
    limitsBn: LIMITS_BN, limitsEn: LIMITS_EN, sortOrder: 1 }],
  faqs: [],
  gettingStartedBn: "হিসাব খুলুন, তথ্য দিন, পরিকল্পনা বাছুন।",
  gettingStartedEn: "Open an account, add details, choose a plan.",
  termsBn: "সেবা ব্যবহারে এই শর্তগুলো প্রযোজ্য হবে সবার জন্য।",
  termsEn: "These terms apply to everyone using the service.",
  additionalFeesBn: "পরিকল্পনার মূল্যের বাইরে অতিরিক্ত কোনো ফি নেই।",
  additionalFeesEn: "There are no additional fees beyond the plan price.",
  cancellationBn: "সেটিংস থেকে বাতিল করলে চলতি মেয়াদ শেষে সেবা বন্ধ হবে।",
  cancellationEn: "Cancelling in settings ends the service at the end of the current period.",
  ...over });
const billingPort = async ({ billingPlanRef }) => ({
  billingPlanRef, amountMinor: 49900, currency: "BDT",
  period: "month", limitsBn: LIMITS_BN, limitsEn: LIMITS_EN,
  billingRef: "billing:plan-basic" });
const publishPort = async ({ slug, version, contentHash }) => ({
  published: true, slug, version, contentHash,
  publicationRef: `pub:${slug}:${version}` });
async function published(svc) {
  svc.createPage(editor, def());
  svc.submitPage(editor, "school-suite", {});
  return svc.publishPage(admin, "school-suite", {});
}

test("কর্মী ভূমিকা staffGrant থাকলেও সব পথে denied", async () => {
  const svc = new SaasProductPageService({ billingPort, publishPort });
  await published(svc);
  for (const role of ["staff", "super_admin", "qa", "verifier"]) {
    const staff = { tenantId: "school-1", actorId: "s-1", role,
      staffGrant: true };
    code(() => svc.createPage(staff, def({ slug: "other-page" })),
      "FORBIDDEN");
    code(() => svc.getPage(staff, "school-suite"), "FORBIDDEN");
    code(() => svc.listPages(staff), "FORBIDDEN");
    code(() => svc.stats(staff), "FORBIDDEN");
    code(() => svc.auditTrail(staff), "FORBIDDEN");
    await rejects(() => svc.getPublished(staff, "school-suite"),
      "FORBIDDEN");
    await rejects(() => svc.selectPlan(staff, "school-suite",
      { planId: "basic" }), "FORBIDDEN");
    await rejects(() => svc.preview(staff, "school-suite", {}),
      "FORBIDDEN");
  }
});

test("অন্য ভাড়াটের পৃষ্ঠা সব পথে NOT_FOUND; খসড়া দর্শকের কাছে অস্তিত্বহীন", async () => {
  const svc = new SaasProductPageService({ billingPort, publishPort });
  svc.createPage(editor, def());
  code(() => svc.getPage(viewer, "school-suite"), "NOT_FOUND");
  code(() => svc.getPage(other, "school-suite"), "NOT_FOUND");
  code(() => svc.updatePage(other, "school-suite",
    def({ changeNoteBn: "দখল চেষ্টা", changeNoteEn: "Takeover try" })),
    "NOT_FOUND");
  code(() => svc.setPlans(other, "school-suite",
    { plans: [], changeNoteBn: "দখল", changeNoteEn: "Takeover" }),
    "NOT_FOUND");
  code(() => svc.withdrawPage(other, "school-suite", {}), "NOT_FOUND");
  code(() => svc.listRevisions(other, "school-suite"), "NOT_FOUND");
  await rejects(() => svc.getPublished(other, "school-suite"),
    "NOT_FOUND");
  await rejects(() => svc.preview(other, "school-suite", {}),
    "NOT_FOUND");
  assert.equal(svc.listPages(other).pages.length, 0);
  svc.submitPage(editor, "school-suite", {});
  await svc.publishPage(admin, "school-suite", {});
  // প্রকাশের পরেও অন্য ভাড়াটে দেখে না; নিজের দর্শক দেখে।
  await rejects(() => svc.getPublished(other, "school-suite"),
    "NOT_FOUND");
  assert.equal((await svc.getPublished(viewer, "school-suite")).status,
    "published");
});

test("বিলিং প্রশাসক মূল্য/বিষয় বসাতে বা প্রকাশ করতে পারে না; মিল দেখে পরিবর্তন চাইতে পারে", async () => {
  const svc = new SaasProductPageService({ billingPort, publishPort });
  code(() => svc.createPage(billing, def()), "FORBIDDEN");
  svc.createPage(editor, def());
  assert.equal(svc.getPage(billing, "school-suite").status, "draft");
  code(() => svc.setPlans(billing, "school-suite",
    { plans: [], changeNoteBn: "মূল্য বদল", changeNoteEn: "Price change" }),
    "FORBIDDEN");
  code(() => svc.updatePage(billing, "school-suite",
    def({ changeNoteBn: "বদল", changeNoteEn: "Change" })), "FORBIDDEN");
  svc.submitPage(editor, "school-suite", {});
  await rejects(() => svc.publishPage(billing, "school-suite", {}),
    "FORBIDDEN");
  const preview = await svc.preview(billing, "school-suite", {});
  assert.equal(preview.priceVerification[0].priceStatus, "verified");
  const asked = svc.requestChanges(billing, "school-suite",
    { reasonBn: "সীমা আবার দেখুন", reasonEn: "Recheck the limits" });
  assert.equal(asked.reviewStatus, "changes_requested");
  code(() => svc.listRevisions(viewer, "school-suite"), "NOT_FOUND");
});

test("দেহ থেকে ভূমিকা/ভাড়াটে/অবস্থা/মূল্য বসানো যায় না", () => {
  const svc = new SaasProductPageService();
  for (const extra of [{ role: "tenant_admin" },
    { tenantId: "school-2" }, { status: "published" },
    { priceStatus: "verified" }, { billingRef: "billing:x" },
    { publicationRef: "pub:x" }, { auditChain: true },
    { staffGrant: true }]) {
    code(() => svc.createPage(editor, def(extra)), "FORBIDDEN_FIELD");
  }
});

test("ক্ষতিকর স্ক্রিপ্ট, বাইরের লিংক, গোপন তথ্য ও কার্ড-সংখ্যা পৃষ্ঠায় বসে না", () => {
  const svc = new SaasProductPageService();
  code(() => svc.createPage(editor, def({
    summaryEn: "<script>alert(1)</script> hello" })),
    "PLAIN_TEXT_ONLY");
  code(() => svc.createPage(editor, def({
    summaryEn: "Visit https://example.com now" })),
    "PLAIN_TEXT_ONLY");
  code(() => svc.createPage(editor, def({
    termsEn: "api_key=abc123 applies to everyone here" })),
    "SECRET_IN_CONTENT");
  code(() => svc.createPage(editor, def({
    summaryEn: "Card 4111 1111 1111 1111 accepted here" })),
    "SENSITIVE_FIELD");
  code(() => svc.createPage(editor, def({ password: "x" })),
    "FORBIDDEN_FIELD");
});

test("slug সংরক্ষিত/সংঘর্ষ; হুবহু দ্বৈত জমায় একই ফল; সংস্করণ-সংঘর্ষ ধরা পড়ে", () => {
  const svc = new SaasProductPageService();
  code(() => svc.createPage(editor, def({ slug: "billing" })),
    "SLUG_RESERVED");
  const first = svc.createPage(editor, def());
  const again = svc.createPage(editor, def());
  assert.equal(again.revision, first.revision);
  code(() => svc.createPage(editor, def({
    headlineEn: "A different headline here" })), "SLUG_EXISTS");
  code(() => svc.updatePage(editor, "school-suite",
    def({ changeNoteBn: "বদল", changeNoteEn: "Change",
      expectedRevision: 99 })), "REVISION_CONFLICT");
});

test("কিল-সুইচে তৈরি/বদল/প্রকাশ/বাছাই বন্ধ, প্রত্যাহার ও পরিবর্তন-চাওয়া চলে", async () => {
  let enabled = true;
  const svc = new SaasProductPageService({ billingPort, publishPort,
    killSwitch: { isEnabled: (flag) =>
      flag === "saas_product_page" ? enabled : true } });
  await published(svc);
  svc.createPage(editor, def({ slug: "second-suite" }));
  svc.submitPage(editor, "second-suite", {});
  enabled = false;
  code(() => svc.createPage(editor, def({ slug: "third-suite" })),
    "MODULE_DISABLED");
  code(() => svc.updatePage(editor, "school-suite",
    def({ changeNoteBn: "বদল", changeNoteEn: "Change" })),
    "MODULE_DISABLED");
  await rejects(() => svc.publishPage(admin, "second-suite", {}),
    "MODULE_DISABLED");
  await rejects(() => svc.selectPlan(viewer, "school-suite",
    { planId: "basic" }), "MODULE_DISABLED");
  const asked = svc.requestChanges(admin, "second-suite",
    { reasonBn: "আগে ঠিক করুন", reasonEn: "Fix this first" });
  assert.equal(asked.reviewStatus, "changes_requested");
  const withdrawn = svc.withdrawPage(editor, "school-suite", {});
  assert.equal(withdrawn.status, "withdrawn");
  await rejects(() => svc.getPublished(viewer, "school-suite"),
    "NOT_FOUND");
});

test("বিলিং-পোর্টের ভুল উত্তর pending; ছাড়ের ক্ষেত্র পোর্ট দিলেও দেখানো হয় না; ফ্রি পরিকল্পনা সৎ লেবেল", async () => {
  const badPorts = [
    async () => ({ billingPlanRef: "plan:other", amountMinor: 1,
      currency: "BDT", period: "month", limitsBn: LIMITS_BN,
      limitsEn: LIMITS_EN, billingRef: "billing:x" }),
    async () => ({ billingPlanRef: "plan:basic", amountMinor: -5,
      currency: "BDT", period: "month", limitsBn: LIMITS_BN,
      limitsEn: LIMITS_EN, billingRef: "billing:x" }),
    async () => ({ billingPlanRef: "plan:basic", amountMinor: 100,
      currency: "taka", period: "month", limitsBn: LIMITS_BN,
      limitsEn: LIMITS_EN, billingRef: "billing:x" }),
    async () => { throw new Error("down"); },
  ];
  for (const port of badPorts) {
    const svc = new SaasProductPageService(
      { billingPort: port, publishPort });
    svc.createPage(editor, def());
    const preview = await svc.preview(editor, "school-suite", {});
    assert.equal(preview.priceVerification[0].priceStatus, "pending");
    assert.equal(preview.page.plans[0].priceLabelEn, null);
  }
  const discountPort = async () => ({
    billingPlanRef: "plan:basic", amountMinor: 49900,
    currency: "BDT", period: "month", limitsBn: LIMITS_BN,
    limitsEn: LIMITS_EN, billingRef: "billing:x",
    compareAtPrice: 99900, discountPercent: 50 });
  const svc = new SaasProductPageService(
    { billingPort: discountPort, publishPort });
  await published(svc);
  const seen = await svc.getPublished(viewer, "school-suite");
  assert.equal(seen.plans[0].priceLabelEn, "BDT 499.00 / month");
  assert.ok(!JSON.stringify(seen).includes("999"));
  const freePort = async () => ({
    billingPlanRef: "plan:basic", amountMinor: 0, currency: "BDT",
    period: "month", limitsBn: LIMITS_BN, limitsEn: LIMITS_EN,
    billingRef: "billing:free" });
  const svc2 = new SaasProductPageService(
    { billingPort: freePort, publishPort });
  await published(svc2);
  const free = await svc2.getPublished(viewer, "school-suite");
  assert.equal(free.plans[0].priceLabelEn, "Free");
  assert.equal(free.plans[0].priceLabelBn, "ফ্রি");
});

test("প্রকাশ-পোর্ট অমিলে publish_pending; অজানা পরিকল্পনা বাছাই NOT_FOUND", async () => {
  const badPublish = async () => ({ published: true,
    slug: "other", version: 1, publicationRef: "pub:x" });
  const svc = new SaasProductPageService(
    { billingPort, publishPort: badPublish });
  svc.createPage(editor, def());
  svc.submitPage(editor, "school-suite", {});
  const pub = await svc.publishPage(admin, "school-suite", {});
  assert.equal(pub.publishOutcome, "publish_pending");
  assert.equal(pub.publishReason, "port_mismatch");
  const svc2 = new SaasProductPageService({ billingPort, publishPort });
  await published(svc2);
  await rejects(() => svc2.selectPlan(viewer, "school-suite",
    { planId: "nope" }), "NOT_FOUND");
  await rejects(() => svc2.selectPlan(viewer, "school-suite",
    { planId: "basic", price: 1 }), "FORBIDDEN_FIELD");
});

test("অডিটে দাবির লেখা/মূল্য থাকে না, ভাড়াটে-বিচ্ছিন্ন, auditChain false", async () => {
  const svc = new SaasProductPageService({ billingPort, publishPort });
  await published(svc);
  await svc.selectPlan(viewer, "school-suite", { planId: "basic" });
  const trail = svc.auditTrail(admin);
  assert.equal(trail.auditChain, false);
  const text = JSON.stringify(trail);
  assert.ok(!text.includes("উপস্থিতি"));
  assert.ok(!text.includes("499"));
  assert.ok(trail.audit.every((a) => a.tenantId === "school-1"));
  assert.equal(svc.auditTrail(other).audit.length, 0);
  code(() => svc.auditTrail(editor), "FORBIDDEN");
});

test("পথে অধিবেশনের সদস্যপদই সত্য; দেহের ভূমিকা কাজ করে না", async () => {
  const svc = new SaasProductPageService({ billingPort, publishPort });
  const handle = createSaasProductPageRoutes(svc);
  const denied = await handle({ method: "POST",
    path: "/api/platform/saas-product-page/pages",
    actor: { tenantId: "school-1", actorId: "s-1", role: "staff" },
    body: def() });
  assert.equal(denied.status, 403);
  assert.ok(denied.body.error.messages.bn.length > 3);
  const created = await handle({ method: "POST",
    path: "/api/platform/saas-product-page/pages",
    actor: editor, body: def() });
  assert.equal(created.status, 201);
  const patched = await handle({ method: "PATCH",
    path: "/api/platform/saas-product-page/pages/school-suite",
    actor: editor,
    body: def({ headlineEn: "Patched headline here",
      changeNoteBn: "শিরোনাম", changeNoteEn: "Headline" }) });
  assert.equal(patched.status, 200);
  assert.equal(patched.body.currentVersion, 2);
});
