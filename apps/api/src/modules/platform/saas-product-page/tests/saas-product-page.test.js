// ধাপ ৯৬১–৯৬৫ QA: মূল প্রবাহের পরীক্ষা, নাম বাংলায়।
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { SaasProductPageService, SAAS_ROLES, PAGE_STATES,
  REVIEW_STATES, CLAIM_SOURCE_KINDS, FEATURE_AVAILABILITY,
  BILLING_PERIODS, PRICE_STATES, RESERVED_SLUGS } from "../service.js";
import { saasProductPageScreen } from "../screen.js";
import { createSaasProductPageRoutes, SAAS_PRODUCT_PAGE_ROUTES }
  from "../routes.js";
import { ERROR_TEXT } from "../errors.js";

const admin = { tenantId: "school-1", actorId: "ta-1", role: "tenant_admin" };
const editor = { tenantId: "school-1", actorId: "ed-1", role: "editor" };
const billing = { tenantId: "school-1", actorId: "ba-1", role: "billing_admin" };
const viewer = { tenantId: "school-1", actorId: "v-1", role: "viewer" };
const code = (fn, expected) => assert.throws(fn,
  (e) => e.code === expected);
const rejects = async (fn, expected) => assert.rejects(fn,
  (e) => e.code === expected);
const LIMITS = {
  "plan:basic": { bn: "১টি প্রতিষ্ঠান, ৫০০ শিক্ষার্থী, ২ জন অ্যাডমিন",
    en: "1 institution, 500 students, 2 admins" },
  "plan:pro": { bn: "৩টি প্রতিষ্ঠান, ২০০০ শিক্ষার্থী, ১০ জন অ্যাডমিন",
    en: "3 institutions, 2000 students, 10 admins" },
};
const def = (over = {}) => ({
  slug: "school-suite", productName: "SchoolSuite",
  headlineBn: "প্রতিষ্ঠান চালানোর সফটওয়্যার",
  headlineEn: "Software to run your institution",
  summaryBn: "ভর্তি, উপস্থিতি ও ফলাফল এক জায়গায় রাখুন।",
  summaryEn: "Keep admission, attendance and results in one place.",
  features: [
    { featureId: "attendance", nameBn: "উপস্থিতি",
      nameEn: "Attendance",
      descriptionBn: "প্রতিদিনের উপস্থিতি লেখা যায়।",
      descriptionEn: "Daily attendance can be recorded.",
      availability: "available", sourceKind: "own_record",
      sourceRef: "record:feature-attendance" },
    { featureId: "sms-alerts", nameBn: "এসএমএস সতর্কবার্তা",
      nameEn: "SMS alerts",
      descriptionBn: "অভিভাবককে এসএমএস পাঠানো যাবে।",
      descriptionEn: "SMS will be sent to guardians.",
      availability: "coming_soon", sourceKind: "public_document",
      sourceRef: "doc:roadmap-sms" },
  ],
  plans: [
    { planId: "basic", billingPlanRef: "plan:basic",
      nameBn: "মৌলিক", nameEn: "Basic",
      limitsBn: LIMITS["plan:basic"].bn,
      limitsEn: LIMITS["plan:basic"].en, sortOrder: 1 },
    { planId: "pro", billingPlanRef: "plan:pro",
      nameBn: "পেশাদার", nameEn: "Pro",
      limitsBn: LIMITS["plan:pro"].bn,
      limitsEn: LIMITS["plan:pro"].en, sortOrder: 2 },
  ],
  faqs: [
    { faqId: "cancel-how", questionBn: "বাতিল করব কীভাবে?",
      questionEn: "How do I cancel?",
      answerBn: "সেটিংস থেকে যেকোনো সময় বাতিল করা যায়।",
      answerEn: "You can cancel any time from settings.",
      sourceKind: "own_record", sourceRef: "record:cancel-path",
      sortOrder: 1 },
  ],
  gettingStartedBn: "হিসাব খুলুন, প্রতিষ্ঠানের তথ্য দিন, তারপর পরিকল্পনা বাছুন।",
  gettingStartedEn: "Open an account, add institution details, then choose a plan.",
  termsBn: "সেবা ব্যবহারে এই শর্তগুলো প্রযোজ্য হবে সবার জন্য।",
  termsEn: "These terms apply to everyone using the service.",
  additionalFeesBn: "পরিকল্পনার মূল্যের বাইরে অতিরিক্ত কোনো ফি নেই।",
  additionalFeesEn: "There are no additional fees beyond the plan price.",
  cancellationBn: "সেটিংস থেকে বাতিল করলে চলতি মেয়াদ শেষে সেবা বন্ধ হবে।",
  cancellationEn: "Cancelling in settings ends the service at the end of the current period.",
  ...over });
const PRICES = { "plan:basic": 49900, "plan:pro": 99900 };
const billingPort = async ({ billingPlanRef }) => ({
  billingPlanRef, amountMinor: PRICES[billingPlanRef],
  currency: "BDT", period: "month",
  limitsBn: LIMITS[billingPlanRef].bn,
  limitsEn: LIMITS[billingPlanRef].en,
  billingRef: `billing:${billingPlanRef}` });
const publishPort = async ({ slug, version, contentHash }) => ({
  published: true, slug, version, contentHash,
  publicationRef: `pub:${slug}:${version}` });
async function published(svc, over = {}) {
  svc.createPage(editor, def(over));
  svc.submitPage(editor, over.slug ?? "school-suite", {});
  return svc.publishPage(admin, over.slug ?? "school-suite", {});
}

test("গণনা বাঁধা: ভূমিকা ৪, অবস্থা ৪+৩, উৎস ৩, প্রাপ্যতা ২, মেয়াদ ৩, মূল্য-অবস্থা ৩, পথ ১৮", () => {
  assert.equal(SAAS_ROLES.length, 4);
  assert.equal(PAGE_STATES.length, 4);
  assert.equal(REVIEW_STATES.length, 3);
  assert.equal(CLAIM_SOURCE_KINDS.length, 3);
  assert.equal(FEATURE_AVAILABILITY.length, 2);
  assert.equal(BILLING_PERIODS.length, 3);
  assert.equal(PRICE_STATES.length, 3);
  assert.equal(SAAS_PRODUCT_PAGE_ROUTES.length, 18);
  assert.ok(RESERVED_SLUGS.includes("billing"));
  assert.ok(!CLAIM_SOURCE_KINDS.includes("customer_quote"));
  for (const v of Object.values(ERROR_TEXT)) {
    assert.ok(v.bn.length > 3 && v.en.length > 3);
  }
});

test("পুরো প্রবাহ: তৈরি, বিলিং-মিল প্রিভিউ, জমা, প্রকাশ, দর্শকের পড়া, পরিকল্পনা বাছাই, ইতিহাস", async () => {
  const svc = new SaasProductPageService({ billingPort, publishPort });
  const created = svc.createPage(editor, def());
  assert.equal(created.status, "draft");
  assert.equal(created.plans[0].priceStatus, "pending");
  assert.equal(created.plans[0].priceLabelEn, null);
  await rejects(() => svc.getPublished(viewer, "school-suite"),
    "NOT_FOUND");
  const preview = await svc.preview(billing, "school-suite",
    { viewport: "mobile" });
  assert.equal(preview.viewport, "mobile");
  assert.equal(preview.priceVerification.length, 2);
  assert.ok(preview.priceVerification
    .every((v) => v.priceStatus === "verified"));
  assert.equal(preview.page.plans[0].priceLabelEn, "BDT 499.00 / month");
  assert.ok(preview.page.plans[0].priceLabelBn.includes("৪৯৯"));
  assert.equal(preview.claimSources.length, 3);
  svc.submitPage(editor, "school-suite", {});
  const pub = await svc.publishPage(admin, "school-suite", {});
  assert.equal(pub.status, "published");
  assert.equal(pub.publishOutcome, "published");
  const seen = await svc.getPublished(viewer, "school-suite");
  assert.equal(seen.plans[1].priceLabelEn, "BDT 999.00 / month");
  assert.equal(seen.features[1].availability, "coming_soon");
  assert.equal(seen.termsProminence, "same_as_body");
  assert.equal(seen.customers, 0);
  assert.equal(seen.revenue, 0);
  assert.equal(seen.pilot, 0);
  const chosen = await svc.selectPlan(viewer, "school-suite",
    { planId: "pro" });
  assert.equal(chosen.signupPath, "/signup?plan=plan%3Apro");
  assert.equal(chosen.checkoutStatus, "not_started");
  assert.equal(chosen.paymentCollected, false);
  const history = svc.listRevisions(admin, "school-suite");
  assert.deepEqual(history.revisions.map((r) => r.kind),
    ["create", "published"]);
  const stats = svc.stats(admin);
  assert.equal(stats.published, 1);
  assert.equal(stats.plans, 2);
  assert.equal(stats.billingPortBound, true);
});

test("billing/publish পোর্ট অসংযুক্ত: মূল্য pending, প্রকাশ publish_pending, ভুয়া সাফল্য নয়", async () => {
  const svc = new SaasProductPageService();
  svc.createPage(editor, def());
  const preview = await svc.preview(editor, "school-suite", {});
  assert.ok(preview.priceVerification
    .every((v) => v.priceStatus === "pending"
      && v.reason === "billing_port_unbound"
      && v.priceLabelEn === null));
  svc.submitPage(editor, "school-suite", {});
  const pub = await svc.publishPage(admin, "school-suite", {});
  assert.equal(pub.status, "publish_pending");
  assert.equal(pub.publishOutcome, "publish_pending");
  assert.equal(pub.publishReason, "billing_pending");
  assert.equal(pub.publicationRef, null);
  await rejects(() => svc.getPublished(viewer, "school-suite"),
    "NOT_FOUND");
  const screen = saasProductPageScreen(
    await svc.screenData(editor, "school-suite"), "bn");
  assert.ok(screen.planCards[0].priceLabel.includes("pending"));
  assert.ok(screen.billingPortLabel.includes("সংযুক্ত নয়"));
  assert.ok(screen.publishPortLabel.includes("সংযুক্ত নয়"));
  // বিলিং আছে, প্রকাশ-পোর্ট নেই: তবু publish_pending।
  const svc2 = new SaasProductPageService({ billingPort });
  svc2.createPage(editor, def());
  svc2.submitPage(editor, "school-suite", {});
  const pub2 = await svc2.publishPage(admin, "school-suite", {});
  assert.equal(pub2.publishReason, "port_unbound");
  assert.equal(pub2.status, "publish_pending");
});

test("সীমা বিলিংয়ের সঙ্গে না মিললে mismatch: মূল্য লুকানো, প্রকাশ আটকে, বাছাই আটকে", async () => {
  let drift = false;
  const port = async (args) => {
    const r = await billingPort(args);
    return drift ? { ...r, limitsEn: "1 institution, 100 students, 2 admins" } : r;
  };
  const svc = new SaasProductPageService(
    { billingPort: port, publishPort });
  await published(svc);
  drift = true;
  const seen = await svc.getPublished(viewer, "school-suite");
  assert.equal(seen.plans[0].priceStatus, "mismatch");
  assert.equal(seen.plans[0].priceLabelEn, null);
  await rejects(() => svc.selectPlan(viewer, "school-suite",
    { planId: "basic" }), "PRICE_MISMATCH");
  // খসড়া বদলে আবার প্রকাশের চেষ্টাও অমিলে আটকায়।
  svc.updatePage(editor, "school-suite", def({
    headlineBn: "নতুন শিরোনাম এখানে", headlineEn: "A new headline here",
    changeNoteBn: "শিরোনাম বদল", changeNoteEn: "Headline change" }));
  svc.submitPage(editor, "school-suite", {});
  const pub = await svc.publishPage(admin, "school-suite", {});
  assert.equal(pub.publishOutcome, "publish_pending");
  assert.equal(pub.publishReason, "billing_limits_mismatch");
  assert.equal(pub.publishedVersion, 1);
});

test("বিলিংয়ে মূল্য বদলালে প্রকাশ্য পৃষ্ঠাতেও বদলায়", async () => {
  const svc = new SaasProductPageService({ billingPort, publishPort });
  await published(svc);
  const before = await svc.getPublished(viewer, "school-suite");
  assert.equal(before.plans[0].priceLabelEn, "BDT 499.00 / month");
  PRICES["plan:basic"] = 54900;
  try {
    const after = await svc.getPublished(viewer, "school-suite");
    assert.equal(after.plans[0].priceLabelEn, "BDT 549.00 / month");
  } finally { PRICES["plan:basic"] = 49900; }
});

test("দাবির উৎস আবশ্যিক; মূল্য/ছাড়/গ্রাহক/প্রশংসা/লোগো ক্ষেত্রই নেই", () => {
  const svc = new SaasProductPageService();
  const noSource = def();
  delete noSource.features[0].sourceRef;
  code(() => svc.createPage(editor, noSource),
    "CLAIM_SOURCE_REQUIRED");
  const quoteSource = def();
  quoteSource.features[0].sourceKind = "customer_quote";
  code(() => svc.createPage(editor, quoteSource),
    "CLAIM_SOURCE_REQUIRED");
  const faqNoSource = def();
  delete faqNoSource.faqs[0].sourceKind;
  code(() => svc.createPage(editor, faqNoSource),
    "CLAIM_SOURCE_REQUIRED");
  for (const extra of [{ price: 100 }, { discount: 50 },
    { customerCount: 1000 }, { testimonial: "দারুণ" },
    { logo: "x" }, { countdown: "আজই" }, { revenue: 5 }]) {
    code(() => svc.createPage(editor, def(extra)), "FORBIDDEN_FIELD");
  }
  const planPrice = def();
  planPrice.plans[0].priceLabel = "BDT 100";
  code(() => svc.createPage(editor, planPrice), "FORBIDDEN_FIELD");
  code(() => svc.createPage(editor, def({
    headlineBn: "এখন ছাড় চলছে সবার জন্য",
    headlineEn: "Discount running for everyone" })), "FAKE_DISCOUNT");
  code(() => svc.createPage(editor, def({
    headlineEn: "Only today, hurry and join" })), "FALSE_URGENCY");
});

test("সীমা অস্পষ্ট হলে নয়; শর্ত/ফি/বাতিল ছাড়া পৃষ্ঠা নয়", () => {
  const svc = new SaasProductPageService();
  const vague = def();
  vague.plans[0].limitsBn = "সীমাহীন শিক্ষার্থী";
  vague.plans[0].limitsEn = "Unlimited students";
  code(() => svc.createPage(editor, vague), "LIMITS_VAGUE");
  const noNumber = def();
  noNumber.plans[0].limitsBn = "অনেক শিক্ষার্থী রাখা যায়";
  noNumber.plans[0].limitsEn = "Many students can be kept";
  code(() => svc.createPage(editor, noNumber), "LIMITS_VAGUE");
  for (const field of ["termsBn", "additionalFeesEn",
    "cancellationBn"]) {
    const bad = def(); bad[field] = "";
    code(() => svc.createPage(editor, bad), "TERMS_REQUIRED");
  }
});

test("পরিকল্পনা ও প্রশ্নোত্তর সাজানো নতুন সংস্করণ; খসড়া বদলে প্রকাশিত রূপ বদলায় না", async () => {
  const svc = new SaasProductPageService({ billingPort, publishPort });
  await published(svc);
  const plans = def().plans;
  plans[0].sortOrder = 5;
  const updated = svc.setPlans(editor, "school-suite",
    { plans, changeNoteBn: "ক্রম বদল", changeNoteEn: "Order change" });
  assert.equal(updated.currentVersion, 2);
  assert.equal(updated.plans[0].planId, "pro");
  assert.equal(updated.hasUnpublishedChanges, true);
  const seen = await svc.getPublished(viewer, "school-suite");
  assert.equal(seen.plans[0].planId, "basic");
  const faqs = svc.setFaqs(editor, "school-suite",
    { faqs: [], changeNoteBn: "প্রশ্ন সরানো",
      changeNoteEn: "FAQs removed" });
  assert.equal(faqs.currentVersion, 3);
  assert.equal(faqs.faqs.length, 0);
  const history = svc.listRevisions(billing, "school-suite");
  assert.deepEqual(history.revisions.map((r) => r.kind),
    ["create", "published", "plans_updated", "faqs_updated"]);
  // হুবহু একই বদলে নতুন সংস্করণ নয়।
  const same = svc.setFaqs(editor, "school-suite",
    { faqs: [], changeNoteBn: "প্রশ্ন সরানো",
      changeNoteEn: "FAQs removed" });
  assert.equal(same.currentVersion, 3);
});

test("নিজের পৃষ্ঠা নিজে প্রকাশ নয়; পর্যালোচনা ছাড়া প্রকাশ নয়; পরিকল্পনা ছাড়া জমা নয়", async () => {
  const svc = new SaasProductPageService({ billingPort, publishPort });
  svc.createPage(editor, def());
  await rejects(() => svc.publishPage(admin, "school-suite", {}),
    "INVALID_STATE");
  svc.submitPage(editor, "school-suite", {});
  await rejects(() => svc.publishPage(editor, "school-suite", {}),
    "SELF_PUBLISH");
  const svc2 = new SaasProductPageService({ billingPort, publishPort });
  svc2.createPage(editor, def({ plans: [] }));
  code(() => svc2.submitPage(editor, "school-suite", {}),
    "INVALID_STATE");
});

test("পর্দা: একটিমাত্র বাংলা|EN, মোবাইল কার্ড, শর্ত একই আকারে, ০/০/০ সৎ লেখা", async () => {
  const svc = new SaasProductPageService({ billingPort, publishPort });
  await published(svc);
  const bn = saasProductPageScreen(
    await svc.screenData(viewer, "school-suite"), "bn");
  assert.equal(bn.languageToggle.count, 1);
  assert.deepEqual(bn.languageToggle.options, ["bn", "en"]);
  assert.equal(bn.layout, "mobile_first_cards");
  assert.equal(bn.minTouchTargetPx, 44);
  assert.equal(bn.planCards.length, 2);
  assert.ok(bn.planCards[0].priceLabel.includes("৪৯৯"));
  assert.equal(bn.featureCards[1].availability, "coming_soon");
  assert.ok(bn.featureCards[1].availabilityLabel.includes("এখনো"));
  assert.equal(bn.termsProminence, "same_as_body");
  assert.ok(bn.terms.length > 5 && bn.cancellation.length > 5);
  assert.ok(bn.honestNote.includes("গ্রাহক ০"));
  assert.equal(bn.customers, 0);
  assert.equal(bn.auditChain, false);
  assert.equal(bn.live, false);
  const en = saasProductPageScreen(
    await svc.screenData(viewer, "school-suite"), "en");
  assert.equal(en.planCards[0].priceLabel, "BDT 499.00 / month");
  const empty = saasProductPageScreen(
    await new SaasProductPageService().screenData(admin), "bn");
  assert.equal(empty.state, "empty");
  assert.ok(empty.emptyLabel.length > 3);
});

test("পথ-কারখানা (unwired) দিয়ে তৈরি/জমা/প্রকাশ/প্রকাশ্য/বাছাই চলে; ত্রুটিতে বাংলা+ইংরেজি", async () => {
  const svc = new SaasProductPageService({ billingPort, publishPort });
  const handle = createSaasProductPageRoutes(svc);
  const created = await handle({ method: "POST",
    path: "/api/platform/saas-product-page/pages",
    actor: editor, body: def() });
  assert.equal(created.status, 201);
  const base = "/api/platform/saas-product-page/pages/school-suite";
  assert.equal((await handle({ method: "POST",
    path: `${base}/submit`, actor: editor, body: {} })).status, 200);
  const pub = await handle({ method: "POST", path: `${base}/publish`,
    actor: admin, body: {} });
  assert.equal(pub.body.publishOutcome, "published");
  const seen = await handle({ method: "GET",
    path: "/api/platform/saas-product-page/published/school-suite",
    actor: viewer });
  assert.equal(seen.status, 200);
  assert.equal(seen.body.plans[0].priceStatus, "verified");
  const chosen = await handle({ method: "POST",
    path: `${base}/select-plan`, actor: viewer,
    body: { planId: "basic" } });
  assert.equal(chosen.body.checkoutStatus, "not_started");
  const missing = await handle({ method: "GET",
    path: "/api/platform/saas-product-page/pages/nope", actor: admin });
  assert.equal(missing.status, 404);
  assert.ok(missing.body.error.messages.bn.length > 3);
  assert.ok(missing.body.error.messages.en.length > 3);
  assert.equal(missing.body.screen.languageToggle.count, 1);
});

test("মাইগ্রেশন: ৫ টেবিল, ৫টিতেই FORCE RLS, তারিখ/সময় কলাম নেই, মূল্য-লেবেল শুধু যাচাইয়ে, down-এ ৫ DROP", () => {
  const sql = readFileSync(new URL(
    "../migrations/0001_saas_product_page.sql", import.meta.url), "utf8");
  const down = readFileSync(new URL(
    "../migrations/0001_saas_product_page.down.sql",
    import.meta.url), "utf8");
  assert.equal((sql.match(/CREATE TABLE/g) ?? []).length, 5);
  assert.equal((sql.match(/FORCE ROW LEVEL SECURITY/g) ?? []).length, 5);
  assert.equal((sql.match(/CREATE POLICY/g) ?? []).length, 5);
  assert.ok(!/\b(timestamp|timestamptz|date|time)\b/i.test(sql));
  assert.ok(!/customer_count|testimonial|discount|password|card_/.test(sql));
  assert.ok(sql.includes("price_status <> 'verified'"));
  assert.ok(sql.includes("reviewed_by <> author_id"));
  assert.equal((down.match(/DROP TABLE/g) ?? []).length, 5);
});
