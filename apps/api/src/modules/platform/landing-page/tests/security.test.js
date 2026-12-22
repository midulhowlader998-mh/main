// ধাপ ৯০০ Security যাচাই: অনুমতি, ভাড়াটে বিচ্ছিন্নতা, গোপন তথ্য ও
// অপব্যবহার-রোধ — নাম বাংলায়।
import test from "node:test";
import assert from "node:assert/strict";
import { LandingPageService } from "../service.js";
import { createLandingPageRoutes } from "../routes.js";

const admin = { tenantId: "school-1", actorId: "ta-1", role: "tenant_admin" };
const editor = { tenantId: "school-1", actorId: "ed-1", role: "editor" };
const viewer = { tenantId: "school-1", actorId: "v-1", role: "viewer" };
const prospect = { tenantId: "school-1", actorId: "p-1", role: "prospect" };
const otherAdmin = { tenantId: "school-2", actorId: "ta-9", role: "tenant_admin" };
const otherProspect = { tenantId: "school-2", actorId: "p-9", role: "prospect" };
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
  ctaKind: "lead_form", claims: [],
  variants: [{ variantId: "variant-a", headlineBn: "অনলাইনে শিখুন",
    headlineEn: "Learn online", messageBn: "ঘরে বসে ক্লাস করুন।",
    messageEn: "Join classes from home.",
    ctaLabelBn: "তথ্য জানুন", ctaLabelEn: "Get details" }],
  ...over });
const publishPort = async ({ slug, version, contentHash }) => ({
  published: true, slug, version, contentHash,
  publicationRef: `pub:${slug}:${version}` });
async function published(svc, over = {}) {
  svc.createPage(editor, def(over));
  svc.submitPage(editor, over.slug ?? "course-offer", {});
  return svc.publishPage(admin, over.slug ?? "course-offer", {});
}
const lead = (over = {}) => ({ leadId: "lead-1",
  variantId: "variant-a", name: "আগ্রহী ব্যক্তি",
  contactEmail: "person@example.com", consent: true, ...over });

test("কর্মী ভূমিকা staffGrant থাকলেও সব পথে denied", async () => {
  const svc = new LandingPageService({ publishPort });
  await published(svc);
  for (const role of ["staff", "super_admin", "qa", "verifier"]) {
    const staff = { tenantId: "school-1", actorId: "s-1", role,
      staffGrant: true };
    code(() => svc.listPages(staff), "FORBIDDEN");
    code(() => svc.createPage(staff, def({ slug: "other-page" })),
      "FORBIDDEN");
    code(() => svc.report(staff, "course-offer"), "FORBIDDEN");
    code(() => svc.listLeads(staff, "course-offer"), "FORBIDDEN");
    await rejects(() => svc.getPublished(staff, "course-offer"),
      "FORBIDDEN");
    await rejects(() => svc.recordEvent(staff, "course-offer",
      { eventId: "ev-1", type: "view", variantId: "variant-a" }),
      "FORBIDDEN");
    await rejects(() => svc.submitLead(staff, "course-offer", lead()),
      "FORBIDDEN");
  }
});

test("অন্য ভাড়াটের পৃষ্ঠা, প্রতিবেদন ও আগ্রহীর তথ্য সব পথে NOT_FOUND", async () => {
  const svc = new LandingPageService({ publishPort });
  await published(svc);
  await svc.submitLead(prospect, "course-offer", lead());
  code(() => svc.getPage(otherAdmin, "course-offer"), "NOT_FOUND");
  code(() => svc.report(otherAdmin, "course-offer"), "NOT_FOUND");
  code(() => svc.listLeads(otherAdmin, "course-offer"), "NOT_FOUND");
  await rejects(() => svc.getPublished(otherProspect, "course-offer"),
    "NOT_FOUND");
  await rejects(() => svc.recordEvent(otherProspect, "course-offer",
    { eventId: "ev-1", type: "view", variantId: "variant-a" }),
    "NOT_FOUND");
  await rejects(() => svc.submitLead(otherProspect, "course-offer",
    lead({ leadId: "lead-2" })), "NOT_FOUND");
  assert.equal(svc.listPages(otherAdmin).pages.length, 0);
});

test("দর্শক/সম্ভাব্য গ্রাহক খসড়া, প্রতিবেদন ও আগ্রহীর তালিকা দেখে না", async () => {
  const svc = new LandingPageService({ publishPort });
  svc.createPage(editor, def());
  code(() => svc.getPage(viewer, "course-offer"), "NOT_FOUND");
  code(() => svc.getPage(prospect, "course-offer"), "NOT_FOUND");
  code(() => svc.report(viewer, "course-offer"), "NOT_FOUND");
  code(() => svc.listLeads(prospect, "course-offer"), "NOT_FOUND");
  svc.submitPage(editor, "course-offer", {});
  await svc.publishPage(admin, "course-offer", {});
  await svc.submitLead(prospect, "course-offer", lead());
  code(() => svc.report(viewer, "course-offer"), "NOT_FOUND");
  code(() => svc.listLeads(viewer, "course-offer"), "NOT_FOUND");
  const leads = svc.listLeads(editor, "course-offer");
  assert.equal(leads.leads.length, 1);
});

test("দেহ থেকে ভূমিকা/ভাড়াটে/অবস্থা/গণনা বসানো যায় না", async () => {
  const svc = new LandingPageService({ publishPort });
  for (const extra of [{ role: "tenant_admin" },
    { tenantId: "school-2" }, { status: "published" },
    { viewCount: 9999 }, { leads: [] }, { auditChain: true }])
    code(() => svc.createPage(editor, def(extra)), "FORBIDDEN_FIELD");
  await published(svc);
  await rejects(() => svc.recordEvent(prospect, "course-offer",
    { eventId: "ev-1", type: "view", variantId: "variant-a",
      viewCount: 5 }), "FORBIDDEN_FIELD");
  await rejects(() => svc.submitLead(prospect, "course-offer",
    lead({ deliveryStatus: "sent" })), "FORBIDDEN_FIELD");
});

test("স্ক্রিপ্ট/HTML বসে না; পৃষ্ঠায় স্ক্রিপ্ট বসিয়ে তথ্য চুরি বা ভুয়া গণনা নয়", () => {
  const svc = new LandingPageService();
  code(() => svc.createPage(editor, def({
    offerBn: "<script>alert(1)</script>" })), "PLAIN_TEXT_ONLY");
  code(() => svc.createPage(editor, def({ variants: [
    { variantId: "variant-a", headlineBn: "শিরোনাম",
      headlineEn: "Headline", messageBn: "বার্তা",
      messageEn: "Message", ctaLabelBn: "যান",
      ctaLabelEn: "Go", onClick: "steal()" }] })), "FORBIDDEN_FIELD");
});

test("পাসওয়ার্ড/কার্ড সংগ্রহ নয়: ক্ষেত্রও নয়, মানের ভেতরেও নয়, কিছুই থাকে না", async () => {
  const svc = new LandingPageService({ publishPort });
  await published(svc);
  await rejects(() => svc.submitLead(prospect, "course-offer",
    lead({ password: "secret123" })), "FORBIDDEN_FIELD");
  await rejects(() => svc.submitLead(prospect, "course-offer",
    lead({ cardNumber: "4111111111111111" })), "FORBIDDEN_FIELD");
  await rejects(() => svc.submitLead(prospect, "course-offer",
    lead({ message: "আমার কার্ড 4111 1111 1111 1111" })),
    "SENSITIVE_FIELD");
  assert.equal(svc.listLeads(admin, "course-offer").leads.length, 0);
  // লম্বা বাংলাদেশি ফোন নম্বর ভুলে কার্ড ভেবে আটকায় না।
  const ok = await svc.submitLead(prospect, "course-offer",
    lead({ contactEmail: undefined, contactPhone: "+8801712345678" }));
  assert.equal(ok.collected, true);
});

test("শিশু সুরক্ষা: শিশু-নির্দেশিতে তথ্য/ঘটনা বন্ধ, কিশোরে অভিভাবকের সম্মতি", async () => {
  const svc = new LandingPageService({ publishPort });
  code(() => svc.createPage(editor, def({
    audienceClass: "child_directed", accessClass: "public",
    leadCollection: false, leadPurposeBn: undefined,
    leadPurposeEn: undefined, ctaKind: "signup",
    safeguardingNoteBn: "শিশুদের জন্য নিরাপদ পৃষ্ঠা।",
    safeguardingNoteEn: "A safe page for children." })),
    "CHILD_SAFETY");
  await published(svc, { slug: "kids-page",
    audienceClass: "child_directed", accessClass: "members",
    leadCollection: false, leadPurposeBn: undefined,
    leadPurposeEn: undefined, ctaKind: "signup",
    safeguardingNoteBn: "শিশুদের জন্য নিরাপদ পৃষ্ঠা।",
    safeguardingNoteEn: "A safe page for children." });
  await rejects(() => svc.recordEvent(viewer, "kids-page",
    { eventId: "ev-1", type: "view", variantId: "variant-a" }),
    "CHILD_SAFETY");
  await rejects(() => svc.submitLead(viewer, "kids-page", lead()),
    "CHILD_SAFETY");
  await published(svc, { slug: "teen-page", audienceClass: "teen",
    safeguardingNoteBn: "কিশোরদের জন্য সুরক্ষা-নোট।",
    safeguardingNoteEn: "Safeguarding note for teens." });
  await rejects(() => svc.submitLead(prospect, "teen-page", lead()),
    "CHILD_SAFETY");
  const ok = await svc.submitLead(prospect, "teen-page",
    lead({ guardianConsent: true }));
  assert.equal(ok.collected, true);
});

test("প্রাপ্তবয়স্ক/entitled: entitlement পোর্ট ছাড়া বিষয়বস্তু আটকে থাকে", async () => {
  const svc = new LandingPageService({ publishPort });
  await published(svc, { audienceClass: "adult_only",
    accessClass: "entitled",
    safeguardingNoteBn: undefined, safeguardingNoteEn: undefined });
  const listed = svc.listPages(viewer).pages[0];
  assert.equal(listed.contentWithheld, true);
  assert.equal(listed.variants.length, 0);
  assert.equal(svc.getPage(viewer, "course-offer").claims.length, 0);
  const withheld = await svc.getPublished(viewer, "course-offer");
  assert.equal(withheld.contentWithheld, true);
  assert.equal(withheld.withheldReason, "pending_port_unbound");
  assert.equal(withheld.variants.length, 0);
  await rejects(() => svc.submitLead(viewer, "course-offer", lead()),
    "FORBIDDEN");
  const svc2 = new LandingPageService({ publishPort,
    entitlementPort: async ({ slug }) => ({ entitled: true, slug,
      entitlementRef: "ent:1" }) });
  await published(svc2, { audienceClass: "adult_only",
    accessClass: "entitled" });
  const seen = await svc2.getPublished(viewer, "course-offer");
  assert.equal(seen.contentWithheld, false);
});

test("কিল-সুইচ: নতুন কাজ বন্ধ, প্রত্যাহার/কড়া করা/পরিবর্তন-চাওয়া চলে", async () => {
  let enabled = true;
  const svc = new LandingPageService({ publishPort,
    killSwitch: { isEnabled: (flag) =>
      flag === "landing_page" ? enabled : true } });
  await published(svc);
  svc.createPage(editor, def({ slug: "second-page" }));
  svc.submitPage(editor, "second-page", {});
  enabled = false;
  code(() => svc.createPage(editor, def({ slug: "third-page" })),
    "MODULE_DISABLED");
  await rejects(() => svc.recordEvent(prospect, "course-offer",
    { eventId: "ev-1", type: "view", variantId: "variant-a" }),
    "MODULE_DISABLED");
  await rejects(() => svc.submitLead(prospect, "course-offer", lead()),
    "MODULE_DISABLED");
  const changed = svc.requestChanges(admin, "second-page",
    { reasonBn: "বার্তা বদলান।", reasonEn: "Change the message." });
  assert.equal(changed.reviewStatus, "changes_requested");
  const tightened = svc.tightenPage(admin, "course-offer",
    { accessClass: "members" });
  assert.equal(tightened.accessClass, "members");
  const withdrawn = svc.withdrawPage(admin, "course-offer", {});
  assert.equal(withdrawn.status, "withdrawn");
  await rejects(() => svc.getPublished(viewer, "course-offer"),
    "NOT_FOUND");
});

test("শিথিল করা যায় না; অডিটে আগ্রহীর তথ্য বা দাবির লেখা থাকে না", async () => {
  const svc = new LandingPageService({ publishPort });
  await published(svc, { accessClass: "members" });
  code(() => svc.tightenPage(admin, "course-offer",
    { accessClass: "public" }), "LOOSENING_FORBIDDEN");
  await svc.submitLead(viewer, "course-offer",
    lead({ message: "গোপন বার্তা" }));
  const audit = svc.auditTrail(admin);
  assert.equal(audit.auditChain, false);
  const text = JSON.stringify(audit);
  assert.ok(!text.includes("person@example.com"));
  assert.ok(!text.includes("গোপন বার্তা"));
  assert.ok(!text.includes("আগ্রহী ব্যক্তি"));
  code(() => svc.auditTrail(editor), "FORBIDDEN");
});

test("পথে দেহের ভূমিকা উপেক্ষিত: অধিবেশনের সদস্যপদই সত্য", async () => {
  const svc = new LandingPageService({ publishPort });
  const handle = createLandingPageRoutes(svc);
  const res = await handle({ method: "POST",
    path: "/api/platform/landing-page/pages", actor: prospect,
    body: def({ role: "tenant_admin" }) });
  assert.equal(res.status, 403);
  const stats = svc.stats(admin);
  assert.equal(stats.customers, 0);
  assert.equal(stats.revenue, 0);
  assert.equal(stats.pilot, 0);
  assert.equal(stats.conversionRate, null);
});
