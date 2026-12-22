import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  ThemeTemplateService, CATEGORIES, THEME_TEMPLATE_ROUTES,
  validateTemplateManifest, contrastRatio, originalStarterTemplates,
  createThemeTemplateRoutes, templateGalleryScreen, siteTemplateScreen,
} from "../index.js";

const dev = { tenantId: "t-dev", actorId: "dev-1", role: "theme_developer" };
const dev2 = { tenantId: "t-dev2", actorId: "dev-2", role: "theme_developer" };
const owner = { tenantId: "t-site", actorId: "own-1", role: "site_owner" };
const reviewer = { tenantId: "t-ops", actorId: "rev-1", role: "reviewer" };
const admin = { tenantId: "t-ops", actorId: "adm-1", role: "super_admin" };
let seq = 0;
const svc = (opts = {}) => new ThemeTemplateService({
  now: () => "t", idGen: () => `id-${++seq}`, ...opts,
});
const manifest = (over = {}) => ({
  slug: "amar-shikkha", nameBn: "আমার শিক্ষা", nameEn: "My Education",
  category: "education", version: "1.0.0", visibility: "public",
  originalWorkAttestation: true,
  sourceDeclaration: "Designed from scratch by me as a plain declarative starter.",
  license: "own-license", siteTypes: ["institution", "course"],
  minPlatformVersion: "1.0.0", priceMinor: 0,
  layout: { regions: ["header", "nav", "main", "footer"], mobileStack: true },
  tokens: { "--bg": "#ffffff", "--ink": "#14201a", "--accent": "#0b5d3b", "--on-accent": "#ffffff" },
  contrastPairs: [
    { foreground: "--ink", background: "--bg" },
    { foreground: "--on-accent", background: "--accent" },
  ],
  settingsSchema: [{ key: "show_notice", type: "boolean", default: true }],
  pages: [{
    id: "home", path: "/", titleBn: "হোম", titleEn: "Home",
    sections: [{ id: "welcome", type: "hero", headingBn: "স্বাগতম", headingEn: "Welcome" }],
  }],
  screenshotAltBn: "পূর্বরূপ", screenshotAltEn: "Preview",
  ...over,
});
const siteBody = (over = {}) => ({
  id: "site-1", siteType: "institution", platformVersion: "1.2.0",
  nameBn: "আমার প্রতিষ্ঠান", contentFingerprint: "content-abc", ...over,
});
function published(s, over = {}, actor = dev) {
  const m = manifest(over);
  s.submitTemplate(actor, m);
  s.reviewTemplate(reviewer, m.slug, m.version, { decision: "approved" });
  s.publishTemplate(actor, m.slug, m.version);
  return m;
}
const code = (fn) => { try { fn(); } catch (e) { return e.code; } return null; };
const acode = async (p) => { try { await p; } catch (e) { return e.code; } return null; };

test("বিভাগ আটটি, পথ উনিশটি, ভূমিকা চারটি গণনায় বাঁধা", () => {
  assert.equal(CATEGORIES.length, 8);
  assert.equal(THEME_TEMPLATE_ROUTES.length, 19);
  assert.equal(new Set(THEME_TEMPLATE_ROUTES).size, 19);
  const s = svc();
  assert.equal(s.categories(owner).total, 8);
  assert.equal(code(() => s.listTemplates(owner, { category: "nope" })), "VALIDATION");
});

test("নিজেদের ছয়টি মৌলিক স্টার্টারই ঘোষণাপত্র যাচাই পাস করে ও অনুলিপি আলাদা", () => {
  const starters = originalStarterTemplates();
  assert.equal(starters.length, 6);
  for (const m of starters) {
    const v = validateTemplateManifest(m);
    assert.equal(v.ok, true, `${m.slug}: ${v.errors.join("; ")}`);
    assert.equal(m.originalWorkAttestation, true);
    assert.equal(m.priceMinor, 0);
  }
  starters[0].pages[0].id = "changed";
  assert.notEqual(originalStarterTemplates()[0].pages[0].id, "changed");
});

test("স্টার্টারও একই গেট পেরিয়ে তবেই প্রয়োগ হয়, লাইভ দাবি নয়", async () => {
  const s = svc();
  const starter = originalStarterTemplates()[0];
  s.registerSite(owner, siteBody());
  s.submitTemplate(dev, starter);
  assert.equal(await acode(s.applyTemplate(owner, "site-1", { slug: starter.slug })), "NOT_FOUND");
  s.reviewTemplate(reviewer, starter.slug, starter.version, { decision: "approved" });
  assert.equal(await acode(s.applyTemplate(owner, "site-1", { slug: starter.slug })), "NOT_FOUND");
  s.publishTemplate(dev, starter.slug, starter.version);
  const applied = await s.applyTemplate(owner, "site-1", { slug: starter.slug });
  assert.equal(applied.slug, starter.slug);
  assert.equal(applied.live, false);
  assert.equal(applied.materialization, "pending_unbound");
  assert.equal(applied.contentFingerprint, "content-abc");
});

test("মৌলিকতার ঘোষণা বা উৎস-বিবরণ ছাড়া জমা হয় না", () => {
  const s = svc();
  assert.equal(code(() => s.submitTemplate(dev, manifest({ originalWorkAttestation: false }))),
    "ORIGINALITY_REQUIRED");
  assert.equal(code(() => s.submitTemplate(dev, manifest({ sourceDeclaration: "mine" }))),
    "ORIGINALITY_REQUIRED");
  assert.equal(s.listTemplates(dev).total, 0);
});

test("স্ক্রিপ্ট, কাঁচা HTML/CSS, বাইরের ঠিকানা ও অজানা ক্ষেত্র প্রত্যাখ্যান", () => {
  const s = svc();
  assert.equal(code(() => s.submitTemplate(dev, manifest({ script: "x" }))), "DECLARATIVE_ONLY");
  const withUrl = manifest();
  withUrl.pages[0].sections[0].headingEn = "see https://example.com";
  assert.equal(code(() => s.submitTemplate(dev, withUrl)), "DECLARATIVE_ONLY");
  assert.equal(code(() => s.submitTemplate(dev, manifest({ surprise: 1 }))), "INVALID_MANIFEST");
  const rawCss = manifest({ tokens: { "--bg": "#fff; } body { display:none" } });
  assert.notEqual(code(() => s.submitTemplate(dev, rawCss)), null);
});

test("অপঠনযোগ্য রঙের বৈপরীত্য, main ছাড়া বিন্যাস ও মোবাইল-স্তূপ ছাড়া প্রত্যাখ্যান", () => {
  const s = svc();
  assert.ok(contrastRatio("#000000", "#ffffff") > 20);
  assert.ok(contrastRatio("#777777", "#888888") < 2);
  const pale = manifest({ tokens: { "--bg": "#ffffff", "--ink": "#eeeeee", "--accent": "#0b5d3b", "--on-accent": "#ffffff" } });
  assert.equal(code(() => s.submitTemplate(dev, pale)), "INVALID_MANIFEST");
  const noMain = manifest({ layout: { regions: ["header", "footer"], mobileStack: true } });
  assert.equal(code(() => s.submitTemplate(dev, noMain)), "INVALID_MANIFEST");
  const noStack = manifest({ layout: { regions: ["main"], mobileStack: false } });
  assert.equal(code(() => s.submitTemplate(dev, noStack)), "INVALID_MANIFEST");
  const noPairs = manifest({ contrastPairs: [] });
  assert.equal(code(() => s.submitTemplate(dev, noPairs)), "INVALID_MANIFEST");
});

test("পর্যালোচনা-গেট: নিজেরটা নিজে নয়, প্রত্যাখ্যানে কারণ, অনুমোদন ছাড়া প্রকাশ নয়", () => {
  const s = svc();
  s.submitTemplate(dev, manifest());
  const selfReviewer = { tenantId: "t-x", actorId: "dev-1", role: "reviewer" };
  assert.equal(code(() => s.reviewTemplate(selfReviewer, "amar-shikkha", "1.0.0", { decision: "approved" })), "SELF_REVIEW");
  assert.equal(code(() => s.reviewTemplate(reviewer, "amar-shikkha", "1.0.0", { decision: "rejected" })), "REASON_REQUIRED");
  assert.equal(code(() => s.publishTemplate(dev, "amar-shikkha", "1.0.0")), "INVALID_STATE");
  s.reviewTemplate(reviewer, "amar-shikkha", "1.0.0", { decision: "rejected", reason: "needs work" });
  assert.equal(code(() => s.publishTemplate(dev, "amar-shikkha", "1.0.0")), "INVALID_STATE");
  assert.equal(s.listTemplates(owner).total, 0);
});

test("অন্যের হুবহু কাঠামো নকল-আটকে থাকে, কারণসহ ছাড়লেই অনুমোদন", () => {
  const s = svc();
  published(s);
  const copy = manifest({ slug: "onno-shikkha", nameBn: "অন্য শিক্ষা", nameEn: "Other Education" });
  const view = s.submitTemplate(dev2, copy);
  assert.equal(view.versions[0].copyHoldOf, "amar-shikkha");
  assert.equal(code(() => s.reviewTemplate(reviewer, "onno-shikkha", "1.0.0", { decision: "approved" })), "COPY_HOLD");
  assert.equal(code(() => s.reviewTemplate(reviewer, "onno-shikkha", "1.0.0",
    { decision: "approved", copyReview: { cleared: true } })), "COPY_HOLD");
  const ok = s.reviewTemplate(reviewer, "onno-shikkha", "1.0.0",
    { decision: "approved", copyReview: { cleared: true, reason: "generic structure, own wording" } });
  assert.equal(ok.versions[0].status, "approved");
  // জনসাধারণের কাছে নকল-আটকের ভিতরের তথ্য যায় না
  assert.equal("copyHoldOf" in s.getTemplate(owner, "amar-shikkha").versions[0], false);
});

test("শুধু রঙ ও নাম বদলে তোলা কাঠামোও নকল-আটকে থাকে", () => {
  const s = svc();
  published(s);
  const recolored = manifest({
    slug: "rong-bodlano", nameBn: "রঙ বদলানো", nameEn: "Recoloured",
    tokens: { "--bg": "#101418", "--ink": "#f2f5f7", "--accent": "#7a1f1f", "--on-accent": "#ffffff" },
    pages: [{ id: "start", path: "/start", titleEn: "Start",
      sections: [{ id: "intro", type: "hero", headingEn: "Hello" }] }],
  });
  const view = s.submitTemplate(dev2, recolored);
  assert.equal(view.versions[0].copyHoldOf, "amar-shikkha");
});

test("সংস্করণ অপরিবর্তনীয়, নতুনটি বড় হতে হয়, বিভাগ বদলায় না", () => {
  const s = svc();
  published(s);
  assert.equal(code(() => s.submitVersion(dev, "amar-shikkha", manifest())), "VERSION_IMMUTABLE");
  assert.equal(code(() => s.submitVersion(dev, "amar-shikkha", manifest({ version: "0.9.0" }))), "VERSION_NOT_NEWER");
  assert.equal(code(() => s.submitVersion(dev, "amar-shikkha",
    manifest({ version: "1.1.0", category: "shop" }))), "INVALID_MANIFEST");
  assert.equal(code(() => s.submitVersion(dev2, "amar-shikkha", manifest({ version: "1.1.0" }))), "NOT_FOUND");
  const v2 = s.submitVersion(dev, "amar-shikkha", manifest({ version: "1.1.0" }));
  assert.equal(v2.versions.length, 2);
});

test("বিভাগ ও সাইট-ধরন ধরে তালিকা ছাঁকা যায়, ব্যক্তিগত ছাঁচ অন্যে দেখে না", () => {
  const s = svc();
  published(s);
  published(s, {
    slug: "amar-dokan", category: "shop", siteTypes: ["shop"],
    pages: [{ id: "home", path: "/", titleEn: "Home",
      sections: [{ id: "featured", type: "cards", headingEn: "Featured" }] }],
  });
  published(s, { slug: "gopon-chhanch", visibility: "private",
    pages: [{ id: "home", path: "/", titleEn: "Home",
      sections: [{ id: "intro", type: "text", headingEn: "Intro" }] }] });
  assert.equal(s.listTemplates(owner).total, 2);
  assert.equal(s.listTemplates(owner, { category: "shop" }).total, 1);
  assert.equal(s.listTemplates(owner, { siteType: "institution" }).total, 1);
  assert.equal(code(() => s.getTemplate(owner, "gopon-chhanch")), "NOT_FOUND");
  assert.equal(s.listTemplates(dev).total, 3);
});

test("পূর্বরূপ স্ন্যাপশট ভাড়াটে-বাঁধা, বরাদ্দ বদলায় না, অনুলিপি বদলালে ভিতর বদলায় না", async () => {
  const s = svc();
  published(s);
  s.registerSite(owner, siteBody());
  const preview = s.previewTemplate(owner, "site-1", { slug: "amar-shikkha" });
  assert.equal(preview.live, false);
  assert.equal(preview.snapshot.pages[0].sections[0].headingBn, "স্বাগতম");
  preview.snapshot.pages[0].id = "hacked";
  const again = s.getPreview(owner, "site-1", preview.id);
  assert.equal(again.snapshot.pages[0].id, "home");
  assert.equal(s.getSiteTemplate(owner, "site-1").slug, null);
  const other = { tenantId: "t-other", actorId: "own-2", role: "site_owner" };
  assert.equal(code(() => s.getPreview(other, "site-1", preview.id)), "NOT_FOUND");
  assert.equal(code(() => s.previewTemplate(other, "site-1", { slug: "amar-shikkha" })), "NOT_FOUND");
});

test("প্রয়োগ পারমাণবিক ও পুনরাবৃত্তি-নিরাপদ; ব্যর্থতায় আগের ছাঁচ অক্ষত", async () => {
  const s = svc();
  published(s);
  published(s, { slug: "ditiyo-chhanch", nameEn: "Second",
    pages: [{ id: "home", path: "/", titleEn: "Home",
      sections: [{ id: "intro", type: "text", headingEn: "Intro" }] }] });
  s.registerSite(owner, siteBody());
  const first = await s.applyTemplate(owner, "site-1",
    { slug: "amar-shikkha", idempotencyKey: "k-1" });
  assert.equal(first.alreadyApplied, false);
  const replay = await s.applyTemplate(owner, "site-1",
    { slug: "amar-shikkha", idempotencyKey: "k-1" });
  assert.deepEqual(replay, first);
  const again = await s.applyTemplate(owner, "site-1", { slug: "amar-shikkha" });
  assert.equal(again.alreadyApplied, true);
  assert.equal(again.previous, null);
  assert.equal(await acode(s.applyTemplate(owner, "site-1",
    { slug: "ditiyo-chhanch", idempotencyKey: "k-1" })), "IDEMPOTENCY_CONFLICT");
  assert.equal(await acode(s.applyTemplate(owner, "site-1",
    { slug: "ditiyo-chhanch", settings: { show_notice: "yes" } })), "INVALID_SETTINGS");
  assert.equal(s.getSiteTemplate(owner, "site-1").slug, "amar-shikkha");
  const second = await s.applyTemplate(owner, "site-1", { slug: "ditiyo-chhanch" });
  assert.equal(second.previous.slug, "amar-shikkha");
  const back = s.rollbackTemplate(owner, "site-1");
  assert.equal(back.slug, "amar-shikkha");
  assert.equal(back.contentFingerprint, "content-abc");
});

test("মূল্যসহ ছাঁচে অধিকার-পোর্ট অযুক্ত হলে অপেক্ষমাণ, প্রয়োগ হয় না", async () => {
  const s = svc();
  published(s, { slug: "dami-chhanch", priceMinor: 50000, currency: "BDT" });
  s.registerSite(owner, siteBody());
  const preview = s.previewTemplate(owner, "site-1", { slug: "dami-chhanch" });
  assert.equal(preview.entitlementState, "pending");
  let caught;
  try { await s.applyTemplate(owner, "site-1", { slug: "dami-chhanch" }); }
  catch (e) { caught = e; }
  assert.equal(caught.code, "ENTITLEMENT_UNBOUND");
  assert.equal(caught.status, 503);
  assert.equal(caught.details.entitlementState, "pending");
  assert.equal(s.getSiteTemplate(owner, "site-1").slug, null);
  assert.equal(s.getTemplate(owner, "dami-chhanch").versions[0].entitlementState, "pending");
});

test("অধিকার-পোর্ট যুক্ত থাকলে হুবহু মিলেই প্রয়োগ, ভুল মানে প্রত্যাখ্যান", async () => {
  const good = svc({ entitlementVerifier: async (q) =>
    ({ entitled: true, slug: q.slug, priceMinor: q.priceMinor, currency: q.currency }) });
  published(good, { slug: "dami-chhanch", priceMinor: 50000, currency: "BDT" });
  good.registerSite(owner, siteBody());
  assert.equal((await good.applyTemplate(owner, "site-1", { slug: "dami-chhanch" })).slug, "dami-chhanch");
  const bad = svc({ entitlementVerifier: async (q) =>
    ({ entitled: true, slug: q.slug, priceMinor: 1, currency: q.currency }) });
  published(bad, { slug: "dami-chhanch", priceMinor: 50000, currency: "BDT" });
  bad.registerSite(owner, siteBody());
  assert.equal(await acode(bad.applyTemplate(owner, "site-1", { slug: "dami-chhanch" })),
    "ENTITLEMENT_DENIED");
  assert.equal(bad.getSiteTemplate(owner, "site-1").slug, null);
});

test("অমিল সাইট-ধরন ও সংস্করণে পূর্বরূপ/প্রয়োগ দুটোই আটকায়", async () => {
  const s = svc();
  published(s);
  s.registerSite(owner, siteBody({ id: "shop-1", siteType: "shop" }));
  assert.equal(code(() => s.previewTemplate(owner, "shop-1", { slug: "amar-shikkha" })), "INCOMPATIBLE");
  assert.equal(await acode(s.applyTemplate(owner, "shop-1", { slug: "amar-shikkha" })), "INCOMPATIBLE");
  s.registerSite(owner, siteBody({ id: "old-1", platformVersion: "0.9.0" }));
  assert.equal(await acode(s.applyTemplate(owner, "old-1", { slug: "amar-shikkha" })), "INCOMPATIBLE");
});

test("প্রত্যাহারে বরাদ্দ চিহ্নিত হয়, মূল রূপে ফেরা ও আগেরটিতে ফেরা খোলা থাকে", async () => {
  const s = svc();
  published(s);
  s.registerSite(owner, siteBody());
  await s.applyTemplate(owner, "site-1", { slug: "amar-shikkha" });
  assert.equal(code(() => s.yankTemplate(reviewer, "amar-shikkha", "1.0.0", {})), "REASON_REQUIRED");
  const yanked = s.yankTemplate(reviewer, "amar-shikkha", "1.0.0", { reason: "copy complaint" });
  assert.equal(yanked.affectedAssignments, 1);
  assert.equal(s.getSiteTemplate(owner, "site-1").fallbackRequired, true);
  assert.equal(await acode(s.applyTemplate(owner, "site-1", { slug: "amar-shikkha" })), "TEMPLATE_YANKED");
  const reverted = s.revertToDefault(owner, "site-1");
  assert.equal(reverted.slug, null);
  assert.equal(reverted.hadTemplate, true);
  assert.equal(reverted.contentFingerprint, "content-abc");
});

test("লেখা বন্ধ থাকলে নতুন কাজ আটকায়, প্রত্যাহার ও মূল রূপে ফেরা চলে", async () => {
  const s = svc();
  published(s);
  s.registerSite(owner, siteBody());
  await s.applyTemplate(owner, "site-1", { slug: "amar-shikkha" });
  s.writesEnabled = false;
  assert.equal(code(() => s.submitTemplate(dev, manifest({ slug: "notun-chhanch" }))), "MODULE_DISABLED");
  assert.equal(code(() => s.previewTemplate(owner, "site-1", { slug: "amar-shikkha" })), "MODULE_DISABLED");
  assert.equal(await acode(s.applyTemplate(owner, "site-1", { slug: "amar-shikkha" })), "MODULE_DISABLED");
  assert.equal(s.yankTemplate(reviewer, "amar-shikkha", "1.0.0", { reason: "safety" }).affectedAssignments, 1);
  assert.equal(s.revertToDefault(owner, "site-1").hadTemplate, true);
});

test("পর্দা: একটিমাত্র ভাষা-বদল, মোবাইল-প্রথম, সৎ খালি ও অপেক্ষমাণ অবস্থা", () => {
  const empty = templateGalleryScreen({ templates: [], total: 0 }, "bn");
  assert.equal(empty.state, "empty");
  assert.equal(empty.languageToggle.count, 1);
  assert.equal(empty.layout, "mobile_first_cards");
  assert.ok(empty.emptyLabel.length > 0);
  const s = svc();
  published(s, { slug: "dami-chhanch", priceMinor: 50000, currency: "BDT" });
  const screen = templateGalleryScreen(s.listTemplates(owner), "en");
  assert.equal(screen.cards[0].categoryLabel, "Education");
  assert.equal(screen.cards[0].entitlementLabel, "Entitlement check pending");
  assert.equal(screen.cards[0].canApply, false);
  assert.equal(screen.cards[0].canPreview, true);
  const site = siteTemplateScreen(
    { slug: "x", version: "1.0.0", category: "shop", settings: {}, previous: null, fallbackRequired: false }, "bn");
  assert.equal(site.live, false);
  assert.ok(site.message.includes("লাইভ নয়"));
});

test("পথ-কারখানা দিয়ে পুরো প্রবাহ ও বাংলা-ইংরেজি ত্রুটি", async () => {
  const s = svc();
  const handle = createThemeTemplateRoutes(s);
  const call = (method, path, actor, body = {}, query = {}) =>
    handle({ method, path, actor, body, query });
  assert.equal((await call("POST", "/api/developer/theme-templates", dev, manifest())).status, 201);
  assert.equal((await call("POST", "/api/developer/theme-templates/amar-shikkha/versions/1.0.0/review",
    reviewer, { decision: "approved" })).status, 200);
  assert.equal((await call("POST", "/api/developer/theme-templates/amar-shikkha/versions/1.0.0/publish",
    dev)).status, 200);
  assert.equal((await call("POST", "/api/developer/theme-templates/sites", owner, siteBody())).status, 201);
  const preview = await call("POST", "/api/developer/theme-templates/sites/site-1/preview",
    owner, { slug: "amar-shikkha" }, { locale: "en" });
  assert.equal(preview.status, 201);
  assert.equal(preview.body.screen.languageToggle.count, 1);
  const applied = await call("POST", "/api/developer/theme-templates/sites/site-1/apply",
    owner, { slug: "amar-shikkha", idempotencyKey: "route-1" });
  assert.equal(applied.status, 200);
  assert.equal(applied.body.live, false);
  const missing = await call("GET", "/api/developer/theme-templates/nope-chhanch", owner);
  assert.equal(missing.status, 404);
  assert.ok(missing.body.error.messages.bn.length > 0);
  assert.ok(missing.body.error.messages.en.length > 0);
  assert.equal((await call("DELETE", "/api/developer/theme-templates", owner)).status, 405);
  assert.equal((await call("GET", "/api/other", owner)).status, 404);
  assert.equal((await call("GET", "/api/developer/theme-templates/%E0%A4%A", owner)).status, 404);
});

test("মাইগ্রেশনে ছয় টেবিল, বাধ্যতামূলক সারি-নিরাপত্তা, down ও লাইভ-মিথ্যা বাধা", () => {
  const sql = readFileSync(new URL("../migrations/0001_theme_templates.sql", import.meta.url), "utf8");
  const down = readFileSync(new URL("../migrations/0001_theme_templates.down.sql", import.meta.url), "utf8");
  const tables = [...sql.matchAll(/CREATE TABLE (theme_templates_\w+)/g)].map((m) => m[1]);
  assert.equal(tables.length, 6);
  for (const t of tables) {
    assert.ok(sql.includes(`ALTER TABLE ${t} FORCE ROW LEVEL SECURITY`), t);
    assert.ok(down.includes(`DROP TABLE IF EXISTS ${t};`), t);
  }
  assert.ok(sql.includes("original_work_attestation = true"));
  assert.ok(sql.includes("copy_hold_of IS NULL OR status <> 'published' OR copy_review_cleared"));
  assert.equal((sql.match(/is_live = false/g) ?? []).length, 2);
  assert.ok(sql.includes("NOT applied to any"));
});

test("পরিসংখ্যানে আসল গণনা ও গ্রাহক/আয়/পাইলট শূন্য", async () => {
  const s = svc();
  published(s);
  s.registerSite(owner, siteBody());
  await s.applyTemplate(owner, "site-1", { slug: "amar-shikkha" });
  const stats = s.stats(admin);
  assert.equal(stats.templates, 1);
  assert.equal(stats.publishedVersions, 1);
  assert.equal(stats.assignments, 1);
  assert.equal(stats.entitlementPort, "unbound_pending");
  assert.equal(stats.materializationPort, "unbound_pending");
  assert.equal(stats.auditChain, false);
  assert.deepEqual([stats.customers, stats.revenueMinor, stats.pilotSites], [0, 0, 0]);
  assert.equal(code(() => s.stats(owner)), "FORBIDDEN");
});
