// ধাপ ৯৭০ Security: অনুমতি, ভাড়াটে বিচ্ছিন্নতা, গোপন তথ্য ও
// কালো-টুপি রোধের পরীক্ষা, নাম বাংলায়।
import test from "node:test";
import assert from "node:assert/strict";
import { SeoService } from "../service.js";
import { createSeoRoutes } from "../routes.js";
import { errorMessages } from "../errors.js";

const admin = { tenantId: "school-1", actorId: "ta-1", role: "tenant_admin" };
const editor = { tenantId: "school-1", actorId: "ed-1", role: "editor" };
const member = { tenantId: "school-1", actorId: "m-1", role: "member" };
const otherAdmin = { tenantId: "school-2", actorId: "ta-9", role: "tenant_admin" };
const otherEditor = { tenantId: "school-2", actorId: "ed-9", role: "editor" };
const code = (fn, expected) => assert.throws(fn,
  (e) => e.code === expected);
const page = (over = {}) => ({
  urlPath: "/bn/fraction-basics", visibility: "public",
  titleBn: "ভগ্নাংশের মূল ধারণা", titleEn: "Fraction basics",
  descriptionBn: "ষষ্ঠ শ্রেণির জন্য ভগ্নাংশের সহজ পাঠ।",
  descriptionEn: "An easy fraction lesson for class six.",
  ...over });
const submissionPort = async ({ contentHash }) => ({
  submitted: true, contentHash, submissionRef: "sub:sitemap-1" });

test("দেহে পরিচয়, অবস্থা, জমা, র‍্যাংকিং, ট্রাফিক বা লুকানো লেখার দাবি ঢোকালে প্রত্যাখ্যান", async () => {
  const svc = new SeoService({ submissionPort });
  for (const forged of [
    { tenantId: "school-2" }, { role: "tenant_admin" },
    { staffGrant: true }, { status: "active" },
    { indexed: true }, { submissionRef: "sub:fake" },
    { submissionStatus: "submitted" }, { ranking: 1 },
    { traffic: 10000 }, { impressions: 5000 }, { clicks: 42 },
    { hiddenText: "গোপন শব্দ" }, { keywords: "math, math" },
    { cloaking: true }, { aggregateRating: 5 }, { price: 100 },
    { lastmod: "2026-01-01" }, { auditChain: true },
  ]) {
    code(() => svc.upsertMeta(editor, "fraction-basics",
      page(forged)), "FORBIDDEN_FIELD");
  }
  assert.equal(svc.listPages(editor).total, 0);
  code(() => svc.putStructuredData(editor, "fraction-basics", {
    schemaKind: "Article",
    payload: { headline: "x" }, validationStatus: "validated" }),
  "FORBIDDEN_FIELD");
});

test("কর্মী ভূমিকা staffGrant থাকলেও denied; সদস্য সম্পাদনা/অডিট পারে না", async () => {
  const svc = new SeoService({ submissionPort });
  svc.upsertMeta(editor, "fraction-basics", page());
  for (const role of ["staff", "super_admin", "qa", "verifier",
    "support", "platform_admin", "unknown"]) {
    const staff = { tenantId: "school-1", actorId: "s-1", role,
      staffGrant: true };
    code(() => svc.getMeta(staff, "fraction-basics"), "FORBIDDEN");
    code(() => svc.listPages(staff), "FORBIDDEN");
    code(() => svc.upsertMeta(staff, "x-page", page()), "FORBIDDEN");
    code(() => svc.auditReport(staff), "FORBIDDEN");
    code(() => svc.stats(staff), "FORBIDDEN");
    code(() => svc.auditTrail(staff), "FORBIDDEN");
    await assert.rejects(() => svc.rebuildSitemap(staff, {}),
      (e) => e.code === "FORBIDDEN");
  }
  code(() => svc.upsertMeta(member, "x-page", page()), "FORBIDDEN");
  code(() => svc.auditReport(member), "FORBIDDEN");
  code(() => svc.setSiteOrigin(editor,
    { siteOrigin: "https://school.example" }), "FORBIDDEN");
  // দর্শক প্রকাশ্য মেটা ও সাইটম্যাপ পড়তে পারে।
  assert.equal(svc.getMeta(member, "fraction-basics").pageRef,
    "fraction-basics");
  assert.equal(svc.sitemapXml(member).entryCount, 1);
});

test("অন্য ভাড়াটের পৃষ্ঠা সব পথে NOT_FOUND; তার সাইটম্যাপে এখানকার ঠিকানা নয়", async () => {
  const svc = new SeoService({ submissionPort });
  svc.upsertMeta(editor, "fraction-basics", page());
  svc.upsertMeta(editor, "secret-page", page({
    urlPath: "/bn/secret-page", visibility: "private" }));
  code(() => svc.getMeta(otherAdmin, "fraction-basics"), "NOT_FOUND");
  code(() => svc.getStructuredData(otherAdmin, "fraction-basics"),
    "NOT_FOUND");
  code(() => svc.withdrawPage(otherEditor, "fraction-basics",
    { reason: "অন্যের পৃষ্ঠা" }), "NOT_FOUND");
  code(() => svc.setNoindex(otherEditor, "fraction-basics",
    { noindex: true }), "NOT_FOUND");
  assert.equal(svc.listPages(otherAdmin).total, 0);
  assert.equal(svc.auditReport(otherAdmin).total, 0);
  const otherSitemap = await svc.rebuildSitemap(otherEditor, {});
  assert.equal(otherSitemap.entryCount, 0);
  assert.doesNotMatch(svc.sitemapXml(otherAdmin).body,
    /fraction-basics|secret-page/);
  // একই pageRef অন্য ভাড়াটে আলাদা রেকর্ড, সংঘর্ষ নয়।
  const own = svc.upsertMeta(otherEditor, "fraction-basics", page());
  assert.equal(own.alreadyExists, false);
  assert.equal(svc.listPages(editor).total, 2);
});

test("কিল-সুইচ বন্ধে সম্পাদনা/জমা আটকায়, প্রত্যাহার ও noindex কড়া করা চলে", async () => {
  const svc = new SeoService({ submissionPort,
    killSwitch: { isEnabled: (name) => name !== "seo" } });
  // বন্ধ অবস্থায় নতুন মেটা নয়; আগে থেকে থাকা পৃষ্ঠা দিয়ে পরীক্ষা।
  const live = new SeoService({ submissionPort });
  live.upsertMeta(editor, "fraction-basics", page());
  code(() => svc.upsertMeta(editor, "fraction-basics", page()),
    "MODULE_DISABLED");
  await assert.rejects(() => svc.rebuildSitemap(editor, {}),
    (e) => e.code === "MODULE_DISABLED");
  const frozen = new SeoService({ submissionPort,
    writesEnabled: false });
  // একই সেবায় বন্ধ করার পথ: writesEnabled সরাসরি বদলে নয়,
  // killSwitch-এর উত্তর বদলে।
  let enabled = true;
  const svc2 = new SeoService({ submissionPort,
    killSwitch: { isEnabled: () => enabled } });
  svc2.upsertMeta(editor, "fraction-basics", page());
  enabled = false;
  code(() => svc2.upsertMeta(editor, "fraction-basics",
    page({ titleEn: "Changed title" })), "MODULE_DISABLED");
  code(() => svc2.putStructuredData(editor, "fraction-basics", {
    schemaKind: "Article", payload: { headline: "x" } }),
  "MODULE_DISABLED");
  await assert.rejects(() => svc2.rebuildSitemap(editor, {}),
    (e) => e.code === "MODULE_DISABLED");
  const tightened = svc2.setNoindex(editor, "fraction-basics",
    { noindex: true });
  assert.equal(tightened.noindex, true);
  const withdrawn = svc2.withdrawPage(editor, "fraction-basics",
    { reason: "জরুরি প্রত্যাহার" });
  assert.equal(withdrawn.status, "withdrawn");
  assert.equal(frozen.isFrozen(), true);
  // noindex শিথিলের পথ নেই।
  code(() => svc2.setNoindex(editor, "fraction-basics",
    { noindex: false }), "LOOSENING_FORBIDDEN");
});

test("গোপন পৃষ্ঠার ঠিকানা সাইটম্যাপ, robots ও অডিটে ফাঁস হয় না", async () => {
  const svc = new SeoService({ submissionPort });
  svc.setSiteOrigin(admin, { siteOrigin: "https://school.example" });
  svc.upsertMeta(editor, "public-page", page());
  svc.upsertMeta(editor, "secret-page", page({
    urlPath: "/bn/secret-page", visibility: "private",
    titleBn: null, titleEn: null,
    descriptionBn: null, descriptionEn: null }));
  await svc.rebuildSitemap(editor, {});
  assert.doesNotMatch(svc.sitemapXml(editor).body, /secret/);
  assert.doesNotMatch(svc.robotsTxt(editor).body, /secret/);
  // গোপন পৃষ্ঠার অনুপস্থিত মেটা অডিটে ত্রুটি নয়।
  const audit = svc.auditReport(editor);
  assert.ok(!audit.findings.some((f) =>
    f.pageRef === "secret-page"));
  // প্রকাশ্য পৃষ্ঠা গোপন পৃষ্ঠার দিকে লিংক করলে ভাঙা লিংক।
  svc.upsertMeta(editor, "public-page", page({
    internalLinks: ["secret-page"] }));
  assert.ok(svc.auditReport(editor).findings.some((f) =>
    f.findingKind === "broken_internal_link"));
});

test("একই ঠিকানায় ভিন্ন পৃষ্ঠা নয়; সংশোধন-সংঘর্ষে তথ্য অপরিবর্তিত", () => {
  const svc = new SeoService();
  const first = svc.upsertMeta(editor, "fraction-basics", page());
  code(() => svc.upsertMeta(editor, "other-page", page()),
    "URL_EXISTS");
  code(() => svc.upsertMeta(editor, "fraction-basics",
    page({ titleEn: "Changed", expectedRevision: 99 })),
  "REVISION_CONFLICT");
  assert.equal(svc.getMeta(editor, "fraction-basics").titleEn,
    "Fraction basics");
  assert.equal(svc.getMeta(editor, "fraction-basics").revision,
    first.revision);
});

test("ত্রুটির বার্তা বাংলা ও ইংরেজি দুটোই; অডিট খাতায় মেটার মান নেই", async () => {
  for (const codeName of ["VALIDATION", "FORBIDDEN_FIELD",
    "FORBIDDEN", "NOT_FOUND", "CANONICAL_INVALID",
    "BLACK_HAT_FORBIDDEN", "STRUCTURED_DATA_INVALID",
    "MODULE_DISABLED"]) {
    const messages = errorMessages(codeName);
    assert.ok(messages.bn.length > 3);
    assert.ok(messages.en.length > 3);
  }
  const svc = new SeoService({ submissionPort });
  svc.upsertMeta(editor, "fraction-basics", page());
  await svc.rebuildSitemap(editor, {});
  const trail = svc.auditTrail(admin);
  assert.ok(trail.total >= 2);
  assert.equal(trail.auditChain, false);
  assert.doesNotMatch(JSON.stringify(trail),
    /ভগ্নাংশের মূল ধারণা|Fraction basics/);
  code(() => svc.auditTrail(editor), "FORBIDDEN");
});

test("পথে দেহ থেকে ভূমিকা/ভাড়াটে নেওয়া হয় না", async () => {
  const svc = new SeoService();
  const handle = createSeoRoutes(svc);
  const forged = await handle({ method: "PUT",
    path: "/api/platform/seo/pages/fraction-basics/meta",
    actor: member, body: page({ role: "tenant_admin" }) });
  assert.equal(forged.status, 403);
  const ok = await handle({ method: "PUT",
    path: "/api/platform/seo/pages/fraction-basics/meta",
    actor: editor, body: page() });
  assert.equal(ok.status, 200);
  const otherTenant = await handle({ method: "GET",
    path: "/api/platform/seo/pages/fraction-basics/meta",
    actor: otherAdmin, body: { tenantId: "school-1" } });
  assert.equal(otherTenant.status, 404);
});
