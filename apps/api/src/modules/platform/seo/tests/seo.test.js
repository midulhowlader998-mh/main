// ধাপ ৯৬৬–৯৭০ QA: মূল প্রবাহের পরীক্ষা, নাম বাংলায়।
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { SeoService, SEO_ROLES, VISIBILITIES, PAGE_STATES,
  SCHEMA_KINDS, ALTERNATE_LOCALES, FINDING_KINDS, SEVERITIES,
  SUBMISSION_STATES } from "../service.js";
import { seoScreen } from "../screen.js";
import { createSeoRoutes, SEO_ROUTES } from "../routes.js";

const admin = { tenantId: "school-1", actorId: "ta-1", role: "tenant_admin" };
const editor = { tenantId: "school-1", actorId: "ed-1", role: "editor" };
const member = { tenantId: "school-1", actorId: "m-1", role: "member" };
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

test("গণনা বাঁধা: ভূমিকা ৩, দৃশ্যমানতা ২, অবস্থা ২, স্কিমা ৫, ভাষা ৩, সমস্যা ১৩, জমা-অবস্থা ৫, পথ ১৬", () => {
  assert.equal(SEO_ROLES.length, 3);
  assert.equal(VISIBILITIES.length, 2);
  assert.equal(PAGE_STATES.length, 2);
  assert.equal(SCHEMA_KINDS.length, 5);
  assert.equal(ALTERNATE_LOCALES.length, 3);
  assert.equal(FINDING_KINDS.length, 13);
  assert.equal(SEVERITIES.length, 3);
  assert.equal(SUBMISSION_STATES.length, 5);
  assert.equal(SEO_ROUTES.length, 16);
  assert.equal(new Set(SEO_ROUTES).size, 16);
  assert.ok(SEO_ROUTES.every((r) =>
    r.includes("/api/platform/seo/")));
});

test("পুরো প্রবাহ: মেটা, কাঠামোবদ্ধ তথ্য, সাইটম্যাপ তৈরি ও জমা, অডিট পরিষ্কার", async () => {
  const svc = new SeoService({ submissionPort });
  svc.setSiteOrigin(admin, { siteOrigin: "https://school.example" });
  const meta = svc.upsertMeta(editor, "fraction-basics", page());
  assert.equal(meta.metaComplete, true);
  assert.equal(meta.sitemapEligible, true);
  assert.equal(meta.canonicalUrl, "/bn/fraction-basics");
  const structured = svc.putStructuredData(editor, "fraction-basics", {
    schemaKind: "Article",
    payload: { "@type": "Article", headline: "Fraction basics" } });
  assert.equal(structured.validationStatus, "validated");
  const rebuilt = await svc.rebuildSitemap(editor, {});
  assert.equal(rebuilt.entryCount, 1);
  assert.equal(rebuilt.submissionStatus, "submitted");
  assert.equal(rebuilt.submissionRef, "sub:sitemap-1");
  assert.equal(rebuilt.stale, false);
  const xml = svc.sitemapXml(member);
  assert.match(xml.body,
    /<loc>https:\/\/school\.example\/bn\/fraction-basics<\/loc>/);
  assert.equal(xml.entryCount, 1);
  const robots = svc.robotsTxt(member);
  assert.match(robots.body,
    /Sitemap: https:\/\/school\.example\/sitemap\.xml/);
  assert.equal(svc.auditReport(editor).total, 0);
  // হুবহু দ্বৈত জমায় একই ফল, দ্বৈত রেকর্ড নয়।
  const again = await svc.rebuildSitemap(editor, {});
  assert.equal(again.alreadySubmitted, true);
  assert.equal(again.revision, rebuilt.revision);
  const metaAgain = svc.upsertMeta(editor, "fraction-basics", page());
  assert.equal(metaAgain.alreadyExists, true);
  assert.equal(metaAgain.revision, meta.revision);
});

test("জমা-পোর্ট অসংযুক্ত: not_submitted, সূচিভুক্তির দাবি কোথাও নেই", async () => {
  const svc = new SeoService();
  svc.upsertMeta(editor, "fraction-basics", page());
  const rebuilt = await svc.rebuildSitemap(editor, {});
  assert.equal(rebuilt.entryCount, 1);
  assert.equal(rebuilt.submissionStatus, "not_submitted");
  assert.equal(rebuilt.submissionRef, null);
  assert.equal(rebuilt.submissionPortBound, false);
  const stats = svc.stats(admin);
  assert.equal(stats.submissionStatus, "not_submitted");
  assert.equal(stats.customers, 0);
  assert.equal(stats.revenue, 0);
  assert.equal(stats.pilot, 0);
  const screen = seoScreen(svc.screenData(editor), "bn");
  assert.match(screen.submissionLabel, /not_submitted/);
  assert.ok(screen.submissionPortLabel);
  assert.equal(screen.languageToggle.count, 1);
});

test("জমা-পোর্ট অস্বীকার, ব্যর্থতা, অমিল — সব pending, জমা নয়", async () => {
  for (const [port, expected] of [
    [async () => ({ submitted: false }), "pending_port_declined"],
    [async () => { throw new Error("down"); }, "pending_port_failed"],
    [async () => ({ submitted: true, contentHash: "other",
      submissionRef: "sub:x" }), "pending_port_mismatch"],
    [async () => ({ submitted: true }), "pending_port_mismatch"],
  ]) {
    const svc = new SeoService({ submissionPort: port });
    svc.upsertMeta(editor, "fraction-basics", page());
    const rebuilt = await svc.rebuildSitemap(editor, {});
    assert.equal(rebuilt.submissionStatus, expected);
    assert.equal(rebuilt.submissionRef, null);
  }
});

test("গোপন, noindex, মেটা-অসম্পূর্ণ ও প্রত্যাহার করা পৃষ্ঠা সাইটম্যাপে আসে না", async () => {
  const svc = new SeoService({ submissionPort });
  svc.upsertMeta(editor, "public-page", page());
  svc.upsertMeta(editor, "secret-page", page({
    urlPath: "/bn/secret-page", visibility: "private",
    titleBn: "গোপন পৃষ্ঠা", titleEn: "Secret page" }));
  svc.upsertMeta(editor, "noindex-page", page({
    urlPath: "/bn/noindex-page", noindex: true,
    titleBn: "সূচি-বহির্ভূত পৃষ্ঠা", titleEn: "Noindex page" }));
  svc.upsertMeta(editor, "incomplete-page", page({
    urlPath: "/bn/incomplete-page", descriptionBn: null,
    descriptionEn: null, titleBn: "অসম্পূর্ণ পৃষ্ঠা",
    titleEn: "Incomplete page" }));
  svc.upsertMeta(editor, "gone-page", page({
    urlPath: "/bn/gone-page", titleBn: "মুছে যাওয়া পৃষ্ঠা",
    titleEn: "Gone page" }));
  svc.withdrawPage(editor, "gone-page", { reason: "পৃষ্ঠা সরানো হলো" });
  const rebuilt = await svc.rebuildSitemap(editor, {});
  assert.equal(rebuilt.entryCount, 1);
  assert.equal(rebuilt.entries[0].pageRef, "public-page");
  const xml = svc.sitemapXml(editor);
  assert.doesNotMatch(xml.body, /secret-page|noindex-page|gone-page/);
  // robots.txt-তেও গোপন ঠিকানা ফাঁস হয় না।
  assert.doesNotMatch(svc.robotsTxt(editor).body, /secret-page/);
  // দর্শকের কাছে গোপন/প্রত্যাহার করা পৃষ্ঠা অস্তিত্বহীন।
  code(() => svc.getMeta(member, "secret-page"), "NOT_FOUND");
  code(() => svc.getMeta(member, "gone-page"), "NOT_FOUND");
  assert.equal(svc.listPages(member).total, 3);
});

test("অডিট প্রতিবেদন: অনুপস্থিত মেটা, লম্বা বিবরণ, একই শিরোনাম, ভাঙা লিংক ধরা পড়ে", () => {
  const svc = new SeoService();
  svc.upsertMeta(editor, "page-one", page({
    descriptionBn: null, internalLinks: ["missing-page"],
    descriptionEn: "x".repeat(200) }));
  svc.upsertMeta(editor, "page-two", page({
    urlPath: "/bn/page-two" }));
  const audit = svc.auditReport(editor);
  const kinds = audit.findings.map((f) => f.findingKind);
  assert.ok(kinds.includes("missing_description_bn"));
  assert.ok(kinds.includes("description_too_long"));
  assert.ok(kinds.includes("duplicate_title"));
  assert.ok(kinds.includes("broken_internal_link"));
  assert.ok(kinds.includes("missing_structured_data"));
  assert.deepEqual(audit.missingMetaPages, ["page-one"]);
  // ঠিক করে আবার পরীক্ষা: সমস্যা কমে।
  svc.upsertMeta(editor, "page-one", page({
    titleBn: "ভিন্ন শিরোনাম এক", titleEn: "Different title one",
    internalLinks: [] }));
  svc.upsertMeta(editor, "page-two", page({
    urlPath: "/bn/page-two", titleBn: "ভিন্ন শিরোনাম দুই",
    titleEn: "Different title two" }));
  const second = svc.auditReport(editor);
  assert.ok(second.total < audit.total);
  assert.equal(second.byKind.duplicate_title, 0);
  assert.equal(second.byKind.broken_internal_link, 0);
});

test("ক্যানোনিকাল: ভুল বা বাইরের পৃষ্ঠার দিকে নয়; অন্য পৃষ্ঠার দিকে হলে সাইটম্যাপের বাইরে", async () => {
  const svc = new SeoService({ submissionPort });
  svc.upsertMeta(editor, "main-page", page());
  code(() => svc.upsertMeta(editor, "copy-page", page({
    urlPath: "/bn/copy-page", canonicalUrl: "/bn/nowhere" })),
  "CANONICAL_INVALID");
  code(() => svc.upsertMeta(editor, "copy-page", page({
    urlPath: "/bn/copy-page",
    canonicalUrl: "https://other.example/page" })),
  "CANONICAL_INVALID");
  const copy = svc.upsertMeta(editor, "copy-page", page({
    urlPath: "/bn/copy-page", titleBn: "অনুলিপি পৃষ্ঠা",
    titleEn: "Copy page", canonicalUrl: "/bn/fraction-basics" }));
  assert.equal(copy.sitemapEligible, false);
  const audit = svc.auditReport(editor);
  assert.ok(audit.findings.some((f) =>
    f.findingKind === "canonical_elsewhere"
    && f.pageRef === "copy-page"));
  const rebuilt = await svc.rebuildSitemap(editor, {});
  assert.equal(rebuilt.entryCount, 1);
});

test("ভাষা-সংযোগ দুই দিকেই: একমুখী হলে অডিটে ধরা পড়ে, সাইটম্যাপে hreflang বসে", () => {
  const svc = new SeoService();
  svc.setSiteOrigin(admin, { siteOrigin: "https://school.example" });
  svc.upsertMeta(editor, "page-bn", page({
    alternates: [{ locale: "bn", pageRef: "page-bn" },
      { locale: "en", pageRef: "page-en" }] }));
  svc.upsertMeta(editor, "page-en", page({
    urlPath: "/en/fraction-basics", titleBn: "ভগ্নাংশ ইংরেজি",
    titleEn: "Fraction basics English" }));
  let audit = svc.auditReport(editor);
  assert.ok(audit.findings.some((f) =>
    f.findingKind === "hreflang_one_way"));
  svc.upsertMeta(editor, "page-en", page({
    urlPath: "/en/fraction-basics", titleBn: "ভগ্নাংশ ইংরেজি",
    titleEn: "Fraction basics English",
    alternates: [{ locale: "en", pageRef: "page-en" },
      { locale: "bn", pageRef: "page-bn" }] }));
  audit = svc.auditReport(editor);
  assert.equal(audit.byKind.hreflang_one_way, 0);
  const xml = svc.sitemapXml(editor);
  assert.match(xml.body, /hreflang="en"/);
  assert.match(xml.body, /hreflang="bn"/);
});

test("কাঠামোবদ্ধ তথ্য: ভুয়া রিভিউ, রেটিং, দাম ও ভুল ধরন প্রত্যাখ্যাত", () => {
  const svc = new SeoService();
  svc.upsertMeta(editor, "fraction-basics", page());
  for (const payload of [
    { "@type": "Article", headline: "x",
      aggregateRating: { ratingValue: 5 } },
    { "@type": "Article", headline: "x",
      review: { author: "fake" } },
    { "@type": "Article", headline: "x",
      offers: { price: 100 } },
    { "@type": "Product", name: "x" },
    { headline: "<script>alert(1)</script>" },
    { other: "no name or headline" },
  ]) {
    code(() => svc.putStructuredData(editor, "fraction-basics", {
      schemaKind: "Article", payload }), "STRUCTURED_DATA_INVALID");
  }
  code(() => svc.putStructuredData(editor, "fraction-basics", {
    schemaKind: "Product", payload: { name: "x" } }), "VALIDATION");
  assert.equal(
    svc.getStructuredData(editor, "fraction-basics").total, 0);
});

test("শব্দ ভরানো, স্ক্রিপ্ট ও গোপন তথ্য মেটায় ঢোকে না", () => {
  const svc = new SeoService();
  code(() => svc.upsertMeta(editor, "stuffed-page", page({
    titleEn: "math math math math math math math math" })),
  "BLACK_HAT_FORBIDDEN");
  code(() => svc.upsertMeta(editor, "script-page", page({
    titleBn: "<script>alert(1)</script>" })), "PLAIN_TEXT_ONLY");
  code(() => svc.upsertMeta(editor, "secret-page", page({
    descriptionEn: "api_key=abc123" })), "SECRET_IN_CONTENT");
  assert.equal(svc.listPages(editor).total, 0);
});

test("পর্দা: একটিমাত্র বাংলা|EN, মোবাইল-প্রথম, র‍্যাংকিং/ট্রাফিক নেই", async () => {
  const svc = new SeoService();
  svc.upsertMeta(editor, "fraction-basics", page());
  await svc.rebuildSitemap(editor, {});
  for (const locale of ["bn", "en"]) {
    const screen = seoScreen(svc.screenData(editor), locale);
    assert.equal(screen.languageToggle.count, 1);
    assert.equal(screen.layout, "mobile_first_cards");
    assert.equal(screen.minTouchTargetPx, 44);
    assert.equal(screen.auditChain, false);
    assert.equal(screen.live, false);
    assert.equal(screen.pageCards.length, 1);
    const flat = JSON.stringify(screen);
    assert.doesNotMatch(flat, /ranking|traffic|impressions/);
  }
  const empty = seoScreen(new SeoService().screenData(editor), "bn");
  assert.equal(empty.state, "empty");
  assert.ok(empty.emptyLabel);
});

test("পথ-কারখানা: মেটা, সাইটম্যাপ, robots, অডিট ও পর্দা একই নাম-স্থানে", async () => {
  const svc = new SeoService();
  const handle = createSeoRoutes(svc);
  const put = await handle({ method: "PUT",
    path: "/api/platform/seo/pages/fraction-basics/meta",
    actor: editor, body: page() });
  assert.equal(put.status, 200);
  const rebuilt = await handle({ method: "POST",
    path: "/api/platform/seo/sitemap/rebuild",
    actor: editor, body: {} });
  assert.equal(rebuilt.body.submissionStatus, "not_submitted");
  const xml = await handle({ method: "GET",
    path: "/api/platform/seo/sitemap.xml", actor: member });
  assert.equal(xml.body.entryCount, 1);
  assert.equal(xml.body.originStatus, "pending_domain");
  const robots = await handle({ method: "GET",
    path: "/api/platform/seo/robots.txt", actor: member });
  assert.match(robots.body.body, /User-agent: \*/);
  const audit = await handle({ method: "GET",
    path: "/api/platform/seo/audit", actor: member });
  assert.equal(audit.status, 403);
  const screen = await handle({ method: "GET",
    path: "/api/platform/seo/screen", actor: editor,
    query: { locale: "en" } });
  assert.equal(screen.body.screen.languageToggle.selected, "en");
  const missing = await handle({ method: "GET",
    path: "/api/platform/seo/nope", actor: editor });
  assert.equal(missing.status, 405);
  assert.ok(missing.body.error.messages.bn);
  assert.ok(missing.body.error.messages.en);
});

test("মাইগ্রেশন: RLS, জমা-রেফারেন্সের বাঁধা শর্ত, তারিখ/র‍্যাংকিং স্তম্ভ নেই", () => {
  const sql = readFileSync(new URL(
    "../migrations/0001_seo.sql", import.meta.url), "utf8");
  const down = readFileSync(new URL(
    "../migrations/0001_seo.down.sql", import.meta.url), "utf8");
  for (const table of ["platform_seo_settings",
    "platform_seo_page_meta", "platform_seo_structured_data",
    "platform_seo_sitemap_state", "platform_seo_sitemap_entries",
    "platform_seo_audit_findings", "platform_seo_audit"]) {
    assert.match(sql, new RegExp(`CREATE TABLE ${table}`));
    assert.match(sql, new RegExp(
      `ALTER TABLE ${table} FORCE ROW LEVEL SECURITY`));
    assert.match(down, new RegExp(`DROP TABLE IF EXISTS ${table}`));
  }
  assert.match(sql, /submission_status = 'submitted'/);
  assert.doesNotMatch(sql,
    /timestamptz|timestamp|created_at|updated_at|ranking|traffic|impressions|hidden_text/);
});
