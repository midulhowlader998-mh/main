// ধাপ ৭৮৬–৭৯০ QA: মূল প্রবাহের পরীক্ষা, নাম বাংলায়।
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { LegalPagesService, LEGAL_ROLES, VERSION_STATES,
  contentHashOf } from "../service.js";
import { LEGAL_PAGES, PAGE_SLUGS, DISCLAIMER,
  evaluateLegalGate } from "../content.js";
import { legalPagesScreen } from "../screen.js";
import { createLegalPagesRoutes, LEGAL_PAGES_ROUTES }
  from "../routes.js";

const admin = { tenantId: "platform", actorId: "admin-1", role: "super_admin" };
const admin2 = { tenantId: "platform", actorId: "admin-2", role: "super_admin" };
const reviewer = { tenantId: "platform", actorId: "rev-1", role: "reviewer" };
const tenantAdmin = { tenantId: "school-1", actorId: "ta-1", role: "tenant_admin" };
const member = { tenantId: "school-1", actorId: "m-1", role: "member" };
const member2 = { tenantId: "school-2", actorId: "m-2", role: "member" };
const code = (fn, expected) => assert.throws(fn,
  (e) => e.code === expected);
const full = (over = {}) => ({
  titleBn: "শর্তাবলি", titleEn: "Terms",
  summaryBn: "এই সংস্করণের সারাংশ এখানে।",
  summaryEn: "Summary of this version here.",
  sections: [{ headingBn: "ব্যবহার", headingEn: "Use",
    bodyBn: "সেবাটি সৎভাবে ব্যবহার করতে হবে সবসময়।",
    bodyEn: "The service must always be used honestly." }],
  materialChange: true, ...over });
function publish(svc, slug = "terms", version = "1.0.0", over = {}) {
  svc.createVersion(admin, { slug, version, ...full(over) });
  svc.submitVersion(admin, slug, version, {});
  svc.reviewVersion(reviewer, slug, version, { decision: "approved" });
  return svc.publishVersion(admin, slug, version, {});
}

test("গণনা বাঁধা: পৃষ্ঠা ৪, ভূমিকা ৪, অবস্থা ৭, পথ ১৭", () => {
  assert.deepEqual([...PAGE_SLUGS],
    ["terms", "privacy", "refund", "child-safety"]);
  assert.equal(LEGAL_PAGES.filter((p) => p.acceptanceRequired).length, 2);
  assert.equal(LEGAL_ROLES.length, 4);
  assert.equal(VERSION_STATES.length, 7);
  assert.equal(LEGAL_PAGES_ROUTES.length, 17);
  assert.equal(new Set(LEGAL_PAGES_ROUTES).size, 17);
});

test("পুরো প্রবাহ: খসড়া থেকে পর্যালোচনা হয়ে প্রকাশ, সদস্য দুই ভাষায় পড়ে", () => {
  const svc = new LegalPagesService();
  code(() => svc.getPage(member, "terms"), "NO_PUBLISHED_PAGE");
  const pub = publish(svc);
  assert.equal(pub.status, "published");
  assert.equal(pub.isCurrentPublished, true);
  assert.equal(pub.legalAdvice, false);
  assert.equal(pub.lawyerReviewProven, false);
  assert.deepEqual(pub.disclaimer, { ...DISCLAIMER });
  const page = svc.getPage(member, "terms");
  assert.equal(page.content.titleBn, "শর্তাবলি");
  assert.equal(page.content.titleEn, "Terms");
  assert.equal(page.gate.ok, true);
  assert.equal(page.acceptance.state, "not_accepted");
  assert.equal(page.acceptance.needsAcceptance, true);
  assert.equal(svc.publishVersion(admin, "terms", "1.0.0", {})
    .alreadyPublished, true);
});

test("চার পৃষ্ঠাই আলাদা সংস্করণ-ইতিহাস রাখে; একটা প্রকাশে বাকি অপ্রকাশিতই থাকে", () => {
  const svc = new LegalPagesService();
  publish(svc, "privacy", "1.0.0");
  const list = svc.listPages(member);
  assert.equal(list.total, 4);
  assert.equal(list.pages.find((p) => p.slug === "privacy").status,
    "published");
  for (const slug of ["terms", "refund", "child-safety"])
    assert.equal(list.pages.find((p) => p.slug === slug).status,
      "not_published");
  code(() => svc.getPage(member, "refund"), "NO_PUBLISHED_PAGE");
  code(() => svc.getPage(member, "cookies"), "UNKNOWN_PAGE");
});

test("অসম্পূর্ণ খসড়া থাকতে পারে, কিন্তু গেট ছাড়া জমা হয় না", () => {
  const svc = new LegalPagesService();
  const draft = svc.createVersion(admin,
    { slug: "terms", version: "1.0.0", titleBn: "শর্তাবলি" });
  assert.equal(draft.status, "draft");
  assert.equal(draft.gate.ok, false);
  assert.deepEqual(draft.gate.failures.map((f) => f.code),
    ["TITLE_EN", "SUMMARY_BN", "SUMMARY_EN", "SECTIONS"]);
  code(() => svc.submitVersion(admin, "terms", "1.0.0", {}),
    "GATE_FAILED");
  const patched = svc.patchVersion(admin, "terms", "1.0.0", full());
  assert.equal(patched.gate.ok, true);
  assert.equal(svc.submitVersion(admin, "terms", "1.0.0", {}).status,
    "in_review");
});

test("শুধু এক ভাষা সম্পূর্ণ হলে গেট আটকায়; কোনো ভাষা বিকল্প নয়", () => {
  const bnOnly = full({ titleEn: "", summaryEn: "",
    sections: [{ headingBn: "ব্যবহার", headingEn: "",
      bodyBn: "সেবাটি সৎভাবে ব্যবহার করতে হবে সবসময়।", bodyEn: "" }] });
  const gate = evaluateLegalGate(bnOnly);
  assert.equal(gate.ok, false);
  assert.ok(gate.failures.some((f) => f.code === "TITLE_EN"));
  const svc = new LegalPagesService();
  svc.createVersion(admin, { slug: "terms", version: "1.0.0", ...bnOnly });
  code(() => svc.submitVersion(admin, "terms", "1.0.0", {}),
    "GATE_FAILED");
});

test("নমুনা লেখা ও আইনি-পরামর্শের দাবি গেটে আটকায়", () => {
  for (const bodyEn of ["TODO write this section properly later.",
    "We provide legal advice to every user of this service.",
    "This text was reviewed by a lawyer before publishing.",
    "Our service is fully legally compliant everywhere."]) {
    const gate = evaluateLegalGate(full({ sections: [{
      headingBn: "ব্যবহার", headingEn: "Use",
      bodyBn: "সেবাটি সৎভাবে ব্যবহার করতে হবে সবসময়।", bodyEn }] }));
    assert.equal(gate.ok, false, bodyEn);
  }
  const bnClaim = evaluateLegalGate(full({ sections: [{
    headingBn: "ব্যবহার", headingEn: "Use",
    bodyBn: "এই লেখা আইনজীবী দ্বারা পর্যালোচিত হয়েছে।",
    bodyEn: "The service must always be used honestly." }] }));
  assert.equal(bnClaim.ok, false);
});

test("স্ক্রিপ্ট, HTML বা বাইরের লিংক খসড়াতেই ঢোকে না", () => {
  const svc = new LegalPagesService();
  for (const bodyEn of ["<script>alert(1)</script> hello there world",
    "Read more at https://example.invalid/page for details.",
    "Click [here](javascript:alert(1)) for more details."])
    code(() => svc.createVersion(admin, { slug: "terms",
      version: "1.0.0", ...full({ sections: [{ headingBn: "ব্যবহার",
        headingEn: "Use",
        bodyBn: "সেবাটি সৎভাবে ব্যবহার করতে হবে সবসময়।", bodyEn }] }) }),
      "PLAIN_TEXT_ONLY");
  assert.equal(svc.listVersions(admin, "terms").total, 0);
});

test("নিজের সংস্করণ নিজে পর্যালোচনা নয়; কারণ ছাড়া প্রত্যাখ্যান নয়; প্রত্যাখ্যাত আবার খসড়া", () => {
  const svc = new LegalPagesService();
  svc.createVersion(admin, { slug: "terms", version: "1.0.0", ...full() });
  svc.submitVersion(admin, "terms", "1.0.0", {});
  code(() => svc.reviewVersion(admin, "terms", "1.0.0",
    { decision: "approved" }), "SELF_REVIEW");
  code(() => svc.reviewVersion(reviewer, "terms", "1.0.0",
    { decision: "rejected" }), "REASON_REQUIRED");
  assert.equal(svc.reviewVersion(reviewer, "terms", "1.0.0",
    { decision: "rejected", reason: "সারাংশ অস্পষ্ট" }).status, "rejected");
  code(() => svc.publishVersion(admin, "terms", "1.0.0", {}),
    "INVALID_STATE");
  assert.equal(svc.reopenVersion(admin, "terms", "1.0.0", {}).status,
    "draft");
  svc.submitVersion(admin, "terms", "1.0.0", {});
  // অন্য সুপার-অ্যাডমিন পর্যালোচনা করতে পারেন, স্রষ্টা নন বলে।
  assert.equal(svc.reviewVersion(admin2, "terms", "1.0.0",
    { decision: "approved" }).status, "approved");
});

test("অনুমোদন মানেই প্রকাশ নয়; অনুমোদিত সংস্করণ সদস্য দেখে না", () => {
  const svc = new LegalPagesService();
  svc.createVersion(admin, { slug: "terms", version: "1.0.0", ...full() });
  svc.submitVersion(admin, "terms", "1.0.0", {});
  svc.reviewVersion(reviewer, "terms", "1.0.0", { decision: "approved" });
  code(() => svc.getPage(member, "terms"), "NO_PUBLISHED_PAGE");
  code(() => svc.getVersion(member, "terms", "1.0.0"), "NOT_FOUND");
  assert.equal(svc.listVersions(member, "terms").total, 0);
  code(() => svc.patchVersion(admin, "terms", "1.0.0",
    { titleEn: "New" }), "INVALID_STATE");
});

test("সংস্করণ: দ্বৈত জমায় একই ফল, একই চাবিতে ভিন্ন তথ্যে সংঘর্ষ, ছোট সংস্করণ নয়", () => {
  const svc = new LegalPagesService();
  const a = svc.createVersion(admin, { slug: "terms", version: "1.0.0",
    ...full(), idempotencyKey: "k1" });
  const b = svc.createVersion(admin, { slug: "terms", version: "1.0.0",
    ...full(), idempotencyKey: "k1" });
  assert.equal(a.version, b.version);
  code(() => svc.createVersion(admin, { slug: "terms", version: "2.0.0",
    ...full(), idempotencyKey: "k1" }), "IDEMPOTENCY_CONFLICT");
  code(() => svc.createVersion(admin, { slug: "terms", version: "1.0.0",
    ...full() }), "VERSION_EXISTS");
  code(() => svc.createVersion(admin, { slug: "terms", version: "0.9.0",
    ...full() }), "VERSION_NOT_NEWER");
  code(() => svc.createVersion(admin, { slug: "terms", version: "v2",
    ...full() }), "VALIDATION");
  // অন্য পৃষ্ঠায় একই সংস্করণ-সংখ্যা চলবে।
  assert.equal(svc.createVersion(admin, { slug: "privacy",
    version: "1.0.0", ...full() }).slug, "privacy");
});

test("একই সঙ্গে বদলে সংস্করণ-সংঘর্ষ; ব্যর্থ বদলে আগের মান অক্ষত", () => {
  const svc = new LegalPagesService();
  svc.createVersion(admin, { slug: "terms", version: "1.0.0", ...full() });
  code(() => svc.patchVersion(admin, "terms", "1.0.0",
    { titleEn: "Changed", expectedRevision: 9 }), "REVISION_CONFLICT");
  code(() => svc.patchVersion(admin, "terms", "1.0.0",
    { sections: [{ headingBn: "x", headingEn: "Use",
      bodyBn: "সেবাটি সৎভাবে ব্যবহার করতে হবে সবসময়।",
      bodyEn: "<b>bold</b> text here for the section" }] }),
    "PLAIN_TEXT_ONLY");
  assert.equal(svc.getVersion(admin, "terms", "1.0.0")
    .content.titleEn, "Terms");
});

test("সম্মতি: চলতি সংস্করণে হ্যাশসহ নথিভুক্ত, দ্বৈত জমায় একই রেকর্ড", () => {
  const svc = new LegalPagesService();
  const pub = publish(svc);
  const res = svc.acceptPage(member, "terms",
    { version: "1.0.0", locale: "bn" });
  assert.equal(res.state, "accepted_current");
  assert.equal(res.needsAcceptance, false);
  assert.equal(res.alreadyRecorded, false);
  assert.equal(res.record.contentHash, pub.contentHash);
  assert.equal(res.record.contentHash,
    contentHashOf("terms", "1.0.0", pub.content));
  assert.equal(res.record.locale, "bn");
  assert.equal(res.identityProven, false);
  assert.equal(res.guardianConsentProven, false);
  const again = svc.acceptPage(member, "terms",
    { version: "1.0.0", locale: "en" });
  assert.equal(again.alreadyRecorded, true);
  assert.equal(svc.myAcceptances(member).records.length, 1);
  assert.deepEqual(svc.myAcceptances(member).requiredAcceptances, []);
});

test("পুরনো বা অপ্রকাশিত সংস্করণে সম্মতি হয় না", () => {
  const svc = new LegalPagesService();
  code(() => svc.acceptPage(member, "terms",
    { version: "1.0.0", locale: "bn" }), "NO_PUBLISHED_PAGE");
  publish(svc);
  publish(svc, "terms", "2.0.0");
  code(() => svc.acceptPage(member, "terms",
    { version: "1.0.0", locale: "bn" }), "STALE_VERSION");
  code(() => svc.acceptPage(member, "terms",
    { version: "2.0.0", locale: "fr" }), "VALIDATION");
});

test("গুরুত্বপূর্ণ নতুন সংস্করণে আবার সম্মতি লাগে; পুরনো রেকর্ড ও সংস্করণ থাকে", () => {
  const svc = new LegalPagesService();
  publish(svc);
  svc.acceptPage(member, "terms", { version: "1.0.0", locale: "bn" });
  const pub2 = publish(svc, "terms", "2.0.0");
  assert.equal(pub2.supersededVersion, "1.0.0");
  const mine = svc.myAcceptances(member);
  assert.equal(mine.pages.find((p) => p.slug === "terms").state,
    "accepted_outdated_material");
  assert.deepEqual(mine.requiredAcceptances, ["terms"]);
  assert.equal(mine.records.length, 1);
  assert.equal(mine.records[0].version, "1.0.0");
  // পুরনো সংস্করণের লিংক ভাঙে না, তবে চলতি বলে চালানো হয় না।
  const old = svc.getVersion(member, "terms", "1.0.0");
  assert.equal(old.status, "superseded");
  assert.equal(old.isCurrentPublished, false);
  svc.acceptPage(member, "terms", { version: "2.0.0", locale: "en" });
  assert.equal(svc.myAcceptances(member).records.length, 2);
  assert.deepEqual(svc.myAcceptances(member).requiredAcceptances, []);
});

test("অগুরুত্বপূর্ণ বদলে আবার সম্মতি বাধ্যতামূলক নয়, শুধু অবস্থা জানানো হয়", () => {
  const svc = new LegalPagesService();
  publish(svc);
  svc.acceptPage(member, "terms", { version: "1.0.0", locale: "bn" });
  publish(svc, "terms", "1.0.1", { materialChange: false });
  const state = svc.myAcceptances(member).pages
    .find((p) => p.slug === "terms");
  assert.equal(state.state, "accepted_outdated_nonmaterial");
  assert.equal(state.needsAcceptance, false);
});

test("ফেরত ও শিশু-নিরাপত্তায় সম্মতি আবশ্যিক নয়, তবু রেকর্ড হয়", () => {
  const svc = new LegalPagesService();
  publish(svc, "refund", "1.0.0");
  publish(svc, "child-safety", "1.0.0");
  const mine = svc.myAcceptances(member);
  assert.deepEqual(mine.requiredAcceptances, []);
  assert.equal(mine.pages.find((p) => p.slug === "refund").state,
    "not_accepted");
  const res = svc.acceptPage(member, "child-safety",
    { version: "1.0.0", locale: "bn" });
  assert.equal(res.state, "accepted_current");
  assert.equal(res.guardianConsentProven, false);
});

test("প্রত্যাখ্যান নথিভুক্ত হয়, পরে সম্মতি দিলে দুটো রেকর্ডই থাকে", () => {
  const svc = new LegalPagesService();
  publish(svc);
  const declined = svc.declinePage(member, "terms",
    { version: "1.0.0", locale: "bn" });
  assert.equal(declined.state, "declined_current");
  assert.equal(declined.needsAcceptance, true);
  assert.equal(declined.serviceRestriction, "not_determined_here");
  svc.acceptPage(member, "terms", { version: "1.0.0", locale: "bn" });
  const mine = svc.myAcceptances(member);
  assert.equal(mine.records.length, 2);
  assert.deepEqual(mine.records.map((r) => r.decision),
    ["declined", "accepted"]);
});

test("প্রত্যাহারে আগের প্রকাশিত রূপে ফেরা; শেষটিও গেলে সৎ অপ্রকাশিত", () => {
  const svc = new LegalPagesService();
  publish(svc);
  publish(svc, "terms", "2.0.0");
  code(() => svc.withdrawVersion(admin, "terms", "2.0.0", {}),
    "REASON_REQUIRED");
  const withdrawn = svc.withdrawVersion(reviewer, "terms", "2.0.0",
    { reason: "ভুল লেখা গেছে" });
  assert.equal(withdrawn.status, "withdrawn");
  assert.equal(withdrawn.currentPublished, "1.0.0");
  assert.equal(svc.getPage(member, "terms").version, "1.0.0");
  assert.equal(svc.getVersion(member, "terms", "2.0.0").status,
    "withdrawn");
  svc.withdrawVersion(admin, "terms", "1.0.0", { reason: "সব প্রত্যাহার" });
  code(() => svc.getPage(member, "terms"), "NO_PUBLISHED_PAGE");
  assert.equal(svc.listPages(member).pages
    .find((p) => p.slug === "terms").status, "not_published");
});

test("লেখা বন্ধ থাকলে তৈরি আটকায়, প্রত্যাহার ও সম্মতি চলে", () => {
  const svc = new LegalPagesService();
  publish(svc);
  svc.writesEnabled = false;
  code(() => svc.createVersion(admin, { slug: "terms", version: "2.0.0",
    ...full() }), "MODULE_DISABLED");
  assert.equal(svc.acceptPage(member, "terms",
    { version: "1.0.0", locale: "bn" }).state, "accepted_current");
  assert.equal(svc.withdrawVersion(admin, "terms", "1.0.0",
    { reason: "বন্ধ অবস্থায় প্রত্যাহার" }).status, "withdrawn");
  const killed = new LegalPagesService(
    { killSwitch: { isEnabled: () => false } });
  code(() => killed.createVersion(admin, { slug: "terms",
    version: "1.0.0", ...full() }), "MODULE_DISABLED");
});

test("পর্দা: একটিমাত্র ভাষা-বদল, মোবাইল-প্রথম, সতর্কবার্তা ও সৎ খালি অবস্থা", () => {
  const svc = new LegalPagesService();
  const empty = legalPagesScreen(svc.screenData(member, "terms"), "bn");
  assert.equal(empty.state, "empty");
  assert.equal(empty.languageToggle.count, 1);
  assert.equal(empty.layout, "mobile_first_cards");
  assert.equal(empty.minTouchTargetPx, 44);
  assert.ok(empty.emptyLabel.includes("প্রকাশিত হয়নি"));
  assert.equal(empty.disclaimer, DISCLAIMER.bn);
  assert.equal(empty.pageCards.length, 4);
  assert.equal(empty.versionCards.length, 0);
  publish(svc);
  const bn = legalPagesScreen(svc.screenData(member, "terms"), "bn");
  assert.equal(bn.title, "শর্তাবলি");
  assert.equal(bn.canAccept, true);
  assert.equal(bn.needsAcceptance ?? bn.pageCards[0].needsAcceptance, true);
  const en = legalPagesScreen(svc.screenData(member, "terms"), "en");
  assert.equal(en.title, "Terms");
  assert.equal(en.disclaimer, DISCLAIMER.en);
  assert.equal(en.sectionCards[0].heading, "Use");
  svc.acceptPage(member, "terms", { version: "1.0.0", locale: "bn" });
  const after = legalPagesScreen(svc.screenData(member, "terms"), "bn");
  assert.equal(after.canAccept, false);
  assert.ok(after.acceptanceLabel.includes("নথিভুক্ত"));
});

test("কর্মীর পর্দায় খসড়া স্পষ্ট লেবেলসহ; নিজের সংস্করণে পর্যালোচনা-বোতাম নেই", () => {
  const svc = new LegalPagesService();
  svc.createVersion(admin, { slug: "terms", version: "1.0.0",
    titleBn: "খসড়া" });
  const staff = legalPagesScreen(svc.screenData(admin, "terms"), "bn");
  assert.equal(staff.versionCards.length, 1);
  assert.ok(staff.versionCards[0].statusLabel.includes("প্রকাশিত নয়"));
  assert.equal(staff.versionCards[0].gateOk, false);
  assert.equal(staff.versionCards[0].canSubmit, false);
  const memberScreen = legalPagesScreen(
    svc.screenData(member, "terms"), "bn");
  assert.equal(memberScreen.versionCards.length, 0);
  assert.equal(memberScreen.historyCards.length, 0);
});

test("পথ-কারখানা HTTP আকারে পুরো প্রবাহ; ভুল পদ্ধতিতে ৪০৫, অজানা পথে ৪০৪", async () => {
  const svc = new LegalPagesService();
  const handle = createLegalPagesRoutes(svc);
  const base = "/api/platform/legal-pages";
  let r = await handle({ method: "POST", path: `${base}/versions`,
    actor: admin, body: { slug: "terms", version: "1.0.0", ...full() } });
  assert.equal(r.status, 201);
  r = await handle({ method: "POST",
    path: `${base}/pages/terms/versions/1.0.0/submit`,
    actor: admin, body: {} });
  assert.equal(r.status, 200);
  r = await handle({ method: "POST",
    path: `${base}/pages/terms/versions/1.0.0/review`,
    actor: reviewer, body: { decision: "approved" } });
  assert.equal(r.status, 200);
  r = await handle({ method: "POST",
    path: `${base}/pages/terms/versions/1.0.0/publish`,
    actor: admin, body: {} });
  assert.equal(r.body.status, "published");
  r = await handle({ method: "GET", path: `${base}/pages/terms`,
    actor: member });
  assert.equal(r.body.version, "1.0.0");
  r = await handle({ method: "POST", path: `${base}/pages/terms/accept`,
    actor: member, body: { version: "1.0.0", locale: "en" } });
  assert.equal(r.body.state, "accepted_current");
  r = await handle({ method: "GET", path: `${base}/me/acceptances`,
    actor: member });
  assert.equal(r.body.records.length, 1);
  r = await handle({ method: "GET", path: `${base}/screen`,
    actor: member, query: { slug: "terms", locale: "en" } });
  assert.equal(r.body.screen.title, "Terms");
  r = await handle({ method: "DELETE", path: `${base}/pages`,
    actor: member });
  assert.equal(r.status, 405);
  r = await handle({ method: "GET", path: "/api/other", actor: member });
  assert.equal(r.status, 404);
  assert.ok(r.body.error.messages.bn.length > 0);
  assert.ok(r.body.error.messages.en.length > 0);
});

test("মাইগ্রেশন পাঠে যাচাই: ৪ টেবিলে বাধ্যতামূলক সারি-নিরাপত্তা ও down", () => {
  const sql = readFileSync(new URL(
    "../migrations/0001_legal_pages.sql", import.meta.url), "utf8");
  const down = readFileSync(new URL(
    "../migrations/0001_legal_pages.down.sql", import.meta.url), "utf8");
  for (const t of ["legal_pages_versions", "legal_pages_current",
    "legal_pages_acceptances", "legal_pages_audit"]) {
    assert.ok(sql.includes(`CREATE TABLE ${t}`), t);
    assert.ok(sql.includes(`ALTER TABLE ${t} ENABLE ROW LEVEL SECURITY`), t);
    assert.ok(sql.includes(`ALTER TABLE ${t} FORCE ROW LEVEL SECURITY`), t);
    assert.ok(down.includes(`DROP TABLE IF EXISTS ${t}`), t);
  }
  assert.ok(sql.includes("reviewer_id <> created_by"));
  assert.ok(sql.includes("gate_ok AND content_hash IS NOT NULL"));
  assert.ok(sql.includes("app.legal_pages_staff"));
  assert.ok(sql.includes("app.actor_id"));
  assert.ok(sql.includes("NOT applied to any live database"));
  assert.ok(!/effective_|lawyer_reviewed|legal_advice/.test(sql));
});

test("পরিসংখ্যানে গ্রাহক ০, আয় ০, পাইলট ০; অডিটে লেখার মূল পাঠ নেই", () => {
  const svc = new LegalPagesService();
  publish(svc);
  svc.acceptPage(member, "terms", { version: "1.0.0", locale: "bn" });
  const stats = svc.stats(admin);
  assert.equal(stats.customers, 0);
  assert.equal(stats.revenue, 0);
  assert.equal(stats.pilot, 0);
  assert.equal(stats.pages, 4);
  assert.equal(stats.publishedPages, 1);
  assert.equal(stats.acceptanceRecords, 1);
  assert.equal(stats.auditChain, false);
  const audit = svc.auditTrail(admin);
  assert.ok(!JSON.stringify(audit).includes("সৎভাবে ব্যবহার"));
  code(() => svc.stats(member), "FORBIDDEN");
  code(() => svc.auditTrail(reviewer), "FORBIDDEN");
});

test("অন্যের সম্মতি-রেকর্ড দেখা যায় না; ভাড়াটে অ্যাডমিনও শুধু নিজেরটা", () => {
  const svc = new LegalPagesService();
  publish(svc);
  svc.acceptPage(member, "terms", { version: "1.0.0", locale: "bn" });
  assert.equal(svc.myAcceptances(member2).records.length, 0);
  assert.equal(svc.myAcceptances(tenantAdmin).records.length, 0);
  assert.equal(svc.getPage(member2, "terms").acceptance.state,
    "not_accepted");
});
