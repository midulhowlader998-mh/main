// ধাপ ৮৯৬–৯০০ QA: মূল প্রবাহের পরীক্ষা, নাম বাংলায়।
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { LandingPageService, LANDING_ROLES, AUDIENCE_CLASSES,
  ACCESS_CLASSES, PAGE_STATES, REVIEW_STATES, CLAIM_SOURCE_KINDS,
  CTA_KINDS, EVENT_TYPES, RESERVED_SLUGS } from "../service.js";
import { landingPageScreen } from "../screen.js";
import { createLandingPageRoutes, LANDING_PAGE_ROUTES }
  from "../routes.js";
import { ERROR_TEXT } from "../errors.js";

const admin = { tenantId: "school-1", actorId: "ta-1", role: "tenant_admin" };
const editor = { tenantId: "school-1", actorId: "ed-1", role: "editor" };
const viewer = { tenantId: "school-1", actorId: "v-1", role: "viewer" };
const prospect = { tenantId: "school-1", actorId: "p-1", role: "prospect" };
const code = (fn, expected) => assert.throws(fn,
  (e) => e.code === expected);
const rejects = async (fn, expected) => assert.rejects(fn,
  (e) => e.code === expected);
const def = (over = {}) => ({
  slug: "course-offer", titleBn: "কোর্সের প্রস্তাব",
  titleEn: "Course offer",
  offerBn: "অনলাইন কোর্সে ভর্তির তথ্য জানুন।",
  offerEn: "Learn about enrolling in the online course.",
  audienceClass: "general", accessClass: "public",
  leadCollection: true,
  leadPurposeBn: "ভর্তির তথ্য পাঠাতে আপনার যোগাযোগ ব্যবহার হবে।",
  leadPurposeEn: "Your contact will be used to send enrolment details.",
  ctaKind: "lead_form",
  claims: [{ claimId: "claim-1", textBn: "কোর্সটি অনলাইনে চলে।",
    textEn: "The course runs online.", sourceKind: "own_record",
    sourceRef: "record:course-1" }],
  variants: [
    { variantId: "variant-a", headlineBn: "অনলাইনে শিখুন",
      headlineEn: "Learn online", messageBn: "ঘরে বসে ক্লাস করুন।",
      messageEn: "Join classes from home.",
      ctaLabelBn: "তথ্য জানুন", ctaLabelEn: "Get details" },
    { variantId: "variant-b", headlineBn: "নিজের গতিতে শিখুন",
      headlineEn: "Learn at your pace",
      messageBn: "রেকর্ড করা পাঠ দেখুন।",
      messageEn: "Watch recorded lessons.",
      ctaLabelBn: "তথ্য জানুন", ctaLabelEn: "Get details" },
  ], ...over });
const publishPort = async ({ slug, version, contentHash }) => ({
  published: true, slug, version, contentHash,
  publicationRef: `pub:${slug}:${version}` });
const leadPort = async ({ leadId }) => ({
  sent: true, leadId, deliveryRef: `del:${leadId}` });
async function published(svc, over = {}) {
  svc.createPage(editor, def(over));
  svc.submitPage(editor, over.slug ?? "course-offer", {});
  return svc.publishPage(admin, over.slug ?? "course-offer", {});
}
const lead = (over = {}) => ({ leadId: "lead-1",
  variantId: "variant-a", name: "আগ্রহী ব্যক্তি",
  contactEmail: "person@example.com", consent: true, ...over });

test("গণনা বাঁধা: ভূমিকা ৪, শ্রেণি ৪, প্রবেশ ৩, অবস্থা ৪+৩, উৎস ৪, আহ্বান ৩, ঘটনা ২, পথ ১৮", () => {
  assert.equal(LANDING_ROLES.length, 4);
  assert.equal(AUDIENCE_CLASSES.length, 4);
  assert.equal(ACCESS_CLASSES.length, 3);
  assert.equal(PAGE_STATES.length, 4);
  assert.equal(REVIEW_STATES.length, 3);
  assert.equal(CLAIM_SOURCE_KINDS.length, 4);
  assert.equal(CTA_KINDS.length, 3);
  assert.equal(EVENT_TYPES.length, 2);
  assert.equal(LANDING_PAGE_ROUTES.length, 18);
  assert.ok(RESERVED_SLUGS.includes("admin"));
  for (const v of Object.values(ERROR_TEXT)) {
    assert.ok(v.bn.length > 3 && v.en.length > 3);
  }
});

test("পুরো প্রবাহ: তৈরি, মোবাইল-পূর্বদর্শন, জমা, প্রকাশ, দেখা, আহ্বান, সম্মতিসহ জমা, প্রতিবেদন", async () => {
  const svc = new LandingPageService({ publishPort, leadPort });
  const created = svc.createPage(editor, def());
  assert.equal(created.status, "draft");
  await rejects(() => svc.getPublished(prospect, "course-offer"),
    "NOT_FOUND");
  const preview = svc.preview(editor, "course-offer",
    { viewport: "mobile" });
  assert.equal(preview.viewport, "mobile");
  svc.submitPage(editor, "course-offer", {});
  const pub = await svc.publishPage(admin, "course-offer", {});
  assert.equal(pub.status, "published");
  assert.equal(pub.publishOutcome, "published");
  const seen = await svc.getPublished(prospect, "course-offer");
  assert.equal(seen.claims[0].sourceRef, "record:course-1");
  await svc.recordEvent(prospect, "course-offer",
    { eventId: "ev-1", type: "view", variantId: "variant-a" });
  await svc.recordEvent(prospect, "course-offer",
    { eventId: "ev-2", type: "cta_click", variantId: "variant-a" });
  const sent = await svc.submitLead(prospect, "course-offer", lead());
  assert.equal(sent.collected, true);
  assert.equal(sent.deliveryStatus, "sent");
  const report = svc.report(admin, "course-offer");
  assert.deepEqual(report.counts, { views: 1, ctaClicks: 1,
    leads: 1, leadsSent: 1, leadsNotSent: 0 });
  assert.equal(report.byVariant[0].views, 1);
  assert.equal(report.byVariant[1].views, 0);
  assert.equal(report.conversionRate, null);
  assert.equal(report.customers, 0);
  assert.equal(report.revenue, 0);
  assert.equal(report.pilot, 0);
  assert.equal(report.claimSources[0].sourceKind, "own_record");
  assert.ok(report.leadPurposeBn.length > 5);
});

test("প্রকাশ ও lead পোর্ট অসংযুক্ত: publish_pending ও not_sent, ভুয়া সাফল্য নয়", async () => {
  const svc = new LandingPageService();
  svc.createPage(editor, def());
  svc.submitPage(editor, "course-offer", {});
  const pub = await svc.publishPage(admin, "course-offer", {});
  assert.equal(pub.status, "publish_pending");
  assert.equal(pub.publishOutcome, "publish_pending");
  assert.equal(pub.publicationRef, null);
  await rejects(() => svc.getPublished(prospect, "course-offer"),
    "NOT_FOUND");
  // প্রকাশ-পোর্ট আছে, lead-পোর্ট নেই: জমা থাকে, পাঠানো হয়নি।
  const svc2 = new LandingPageService({ publishPort });
  await published(svc2);
  const got = await svc2.submitLead(prospect, "course-offer", lead());
  assert.equal(got.collected, true);
  assert.equal(got.deliveryStatus, "not_sent");
  assert.equal(got.deliveryRef, null);
  assert.equal(svc2.report(admin, "course-offer").counts.leadsNotSent, 1);
  const screen = landingPageScreen(svc2.screenData(admin), "bn");
  assert.ok(screen.leadPortLabel.includes("not_sent"));
  assert.equal(screen.report.conversionRate, null);
});

test("পোর্ট অস্বীকার/অমিল/ব্যর্থ: প্রকাশ pending, lead not_sent", async () => {
  for (const bad of [
    async () => ({ published: false }),
    async () => ({ published: true, slug: "other-page",
      publicationRef: "pub:x" }),
    async () => { throw new Error("down"); },
  ]) {
    const svc = new LandingPageService({ publishPort: bad });
    svc.createPage(editor, def());
    svc.submitPage(editor, "course-offer", {});
    const pub = await svc.publishPage(admin, "course-offer", {});
    assert.equal(pub.status, "publish_pending");
  }
  const svc = new LandingPageService({ publishPort,
    leadPort: async () => ({ sent: true, leadId: "lead-other",
      deliveryRef: "del:x" }) });
  await published(svc);
  const got = await svc.submitLead(prospect, "course-offer", lead());
  assert.equal(got.deliveryStatus, "not_sent");
  assert.equal(got.deliveryReason, "port_mismatch");
});

test("দাবির উৎস আবশ্যিক: উৎসহীন দাবি ও সম্মতিহীন গ্রাহক-উদ্ধৃতি বসে না", () => {
  const svc = new LandingPageService();
  code(() => svc.createPage(editor, def({ claims: [
    { claimId: "claim-1", textBn: "সেরা কোর্স।",
      textEn: "The best course.", sourceKind: "own_record" }] })),
    "CLAIM_SOURCE_REQUIRED");
  code(() => svc.createPage(editor, def({ claims: [
    { claimId: "claim-1", textBn: "খুব ভালো।", textEn: "Very good.",
      sourceKind: "customer_quote", sourceRef: "quote:1" }] })),
    "CLAIM_SOURCE_REQUIRED");
  const ok = svc.createPage(editor, def({ claims: [
    { claimId: "claim-1", textBn: "খুব ভালো।", textEn: "Very good.",
      sourceKind: "customer_quote", sourceRef: "quote:1",
      consentRef: "consent:1" }] }));
  assert.equal(ok.claims[0].consentRef, "consent:1");
});

test("ভুয়া সাক্ষ্য/লোগো/রূপান্তর/জরুরিত্ব ক্ষেত্র বসে না", () => {
  const svc = new LandingPageService();
  for (const extra of [{ testimonial: "great" },
    { customerLogos: ["x"] }, { conversionRate: 42 },
    { customerCount: 1000 }, { countdown: "01:00" },
    { password: "x" }, { cardNumber: "4111111111111111" }])
    code(() => svc.createPage(editor, def(extra)), "FORBIDDEN_FIELD");
  code(() => svc.createPage(editor, def({
    offerBn: "মাত্র আজই ভর্তি হোন।" })), "FALSE_URGENCY");
  code(() => svc.createPage(editor, def({
    offerEn: "Limited time offer." })), "FALSE_URGENCY");
});

test("সম্মতি ছাড়া তথ্য নয়; উদ্দেশ্য ছাড়া তথ্য-সংগ্রহের পৃষ্ঠা নয়", async () => {
  const svc = new LandingPageService({ publishPort });
  code(() => svc.createPage(editor, def({ leadPurposeBn: undefined })),
    "VALIDATION");
  await published(svc);
  await rejects(() => svc.submitLead(prospect, "course-offer",
    lead({ consent: false })), "CONSENT_REQUIRED");
  assert.equal(svc.report(admin, "course-offer").counts.leads, 0);
});

test("দ্বৈত ঘটনা ও দ্বৈত জমা একবারই গণনা; ভিন্ন তথ্যে সংঘর্ষ", async () => {
  const svc = new LandingPageService({ publishPort });
  await published(svc);
  const ev = { eventId: "ev-1", type: "view", variantId: "variant-a" };
  await svc.recordEvent(prospect, "course-offer", ev);
  const again = await svc.recordEvent(prospect, "course-offer", ev);
  assert.equal(again.deduplicated, true);
  await rejects(() => svc.recordEvent(prospect, "course-offer",
    { ...ev, type: "cta_click" }), "EVENT_EXISTS");
  await svc.submitLead(prospect, "course-offer", lead());
  const dup = await svc.submitLead(prospect, "course-offer", lead());
  assert.equal(dup.deduplicated, true);
  await rejects(() => svc.submitLead(prospect, "course-offer",
    lead({ contactEmail: "other@example.com" })), "LEAD_EXISTS");
  const report = svc.report(admin, "course-offer");
  assert.equal(report.counts.views, 1);
  assert.equal(report.counts.leads, 1);
});

test("ভাঙা আহ্বান: বাইরের লিংক ও ঠিকানাহীন অভ্যন্তরীণ আহ্বান বসে না", () => {
  const svc = new LandingPageService();
  code(() => svc.createPage(editor, def({ ctaKind: "internal_page" })),
    "VALIDATION");
  code(() => svc.createPage(editor, def({
    ctaKind: "internal_page", ctaTargetSlug: "https://x.example" })),
    "VALIDATION");
  const ok = svc.createPage(editor, def({
    ctaKind: "internal_page", ctaTargetSlug: "about-us" }));
  assert.equal(ok.ctaTargetSlug, "about-us");
});

test("খসড়া বদলে প্রকাশিত রূপ বদলায় না; আবার প্রকাশে নতুন রূপ", async () => {
  const svc = new LandingPageService({ publishPort });
  await published(svc);
  const { slug, ...rest } = def({ titleBn: "নতুন শিরোনাম" });
  const updated = svc.updatePage(editor, "course-offer", rest);
  assert.equal(updated.hasUnpublishedChanges, true);
  const seen = await svc.getPublished(prospect, "course-offer");
  assert.equal(seen.titleBn, "কোর্সের প্রস্তাব");
  svc.submitPage(editor, "course-offer", {});
  await svc.publishPage(admin, "course-offer", {});
  const seen2 = await svc.getPublished(prospect, "course-offer");
  assert.equal(seen2.titleBn, "নতুন শিরোনাম");
});

test("নিজের পৃষ্ঠা নিজে প্রকাশ নয়; পর্যালোচনা ছাড়া প্রকাশ নয়", async () => {
  const svc = new LandingPageService({ publishPort });
  svc.createPage(editor, def());
  await rejects(() => svc.publishPage(admin, "course-offer", {}),
    "INVALID_STATE");
  svc.submitPage(editor, "course-offer", {});
  await rejects(() => svc.publishPage(editor, "course-offer", {}),
    "SELF_PUBLISH");
});

test("পর্দা: একটিমাত্র বাংলা|EN, মোবাইল-পূর্বদর্শন, সৎ pending লেখা", async () => {
  const svc = new LandingPageService();
  svc.createPage(editor, def());
  const bn = landingPageScreen(svc.screenData(admin), "bn");
  assert.equal(bn.languageToggle.count, 1);
  assert.deepEqual(bn.languageToggle.options, ["bn", "en"]);
  assert.ok(bn.publishPortLabel.includes("pending"));
  assert.ok(bn.consentLabel.includes("সম্মতি"));
  assert.equal(bn.auditChain, false);
  assert.equal(bn.live, false);
  const en = landingPageScreen(svc.screenData(admin), "en");
  assert.equal(en.headline, "Landing page");
  assert.equal(en.variantCards[0].ctaLabel, "Get details");
});

test("পথ-কারখানা unwired: তৈরি, প্রকাশ, ঘটনা, প্রতিবেদন পথে চলে", async () => {
  const svc = new LandingPageService({ publishPort });
  const handle = createLandingPageRoutes(svc);
  const made = await handle({ method: "POST",
    path: "/api/platform/landing-page/pages", actor: editor,
    body: def() });
  assert.equal(made.status, 201);
  await handle({ method: "POST",
    path: "/api/platform/landing-page/pages/course-offer/submit",
    actor: editor, body: {} });
  const pub = await handle({ method: "POST",
    path: "/api/platform/landing-page/pages/course-offer/publish",
    actor: admin, body: {} });
  assert.equal(pub.body.status, "published");
  const ev = await handle({ method: "POST",
    path: "/api/platform/landing-page/pages/course-offer/events",
    actor: prospect,
    body: { eventId: "ev-1", type: "view", variantId: "variant-a" } });
  assert.equal(ev.status, 201);
  const rep = await handle({ method: "GET",
    path: "/api/platform/landing-page/pages/course-offer/report",
    actor: admin });
  assert.equal(rep.body.counts.views, 1);
  const missing = await handle({ method: "GET",
    path: "/api/platform/landing-page/pages/nope-page/report",
    actor: admin });
  assert.equal(missing.status, 404);
  assert.ok(missing.body.error.messages.bn.length > 3);
  assert.ok(missing.body.error.messages.en.length > 3);
});

test("মাইগ্রেশন: ৫ টেবিল, RLS, তারিখ/সময় ও রূপান্তর/কার্ড কলাম নেই", () => {
  const sql = readFileSync(new URL(
    "../migrations/0001_landing_page.sql", import.meta.url), "utf8");
  assert.equal((sql.match(/CREATE TABLE/g) ?? []).length, 5);
  assert.equal((sql.match(/FORCE ROW LEVEL SECURITY/g) ?? []).length, 5);
  assert.ok(!/timestamp|timestamptz|\bdate\b|\btime\b/i.test(sql));
  assert.ok(!/conversion_rate|card_number|password_hash|testimonial_text/i.test(sql));
  assert.ok(sql.includes("consent = true"));
  const down = readFileSync(new URL(
    "../migrations/0001_landing_page.down.sql", import.meta.url),
    "utf8");
  assert.equal((down.match(/DROP TABLE/g) ?? []).length, 5);
});
