import { test } from "node:test";
import assert from "node:assert/strict";
import { ThemeStructureService } from "../service.js";
import { validateThemeManifest, resolveSettings, checkCompatibility } from "../manifest.js";
import { themeGalleryScreen, siteThemeScreen } from "../screen.js";
import { createThemeStructureRoutes, THEME_STRUCTURE_ROUTES } from "../routes.js";
import { ERROR_TEXT } from "../errors.js";

const dev = { tenantId: "t-dev", actorId: "dev-1", role: "theme_developer" };
const dev2 = { tenantId: "t-dev2", actorId: "dev-2", role: "theme_developer" };
const owner = { tenantId: "t-school", actorId: "owner-1", role: "site_owner" };
const owner2 = { tenantId: "t-other", actorId: "owner-2", role: "site_owner" };
const reviewer = { tenantId: "t-ops", actorId: "rev-1", role: "reviewer" };
const admin = { tenantId: "t-ops", actorId: "root-1", role: "super_admin" };

const manifest = (over = {}) => ({
  slug: "sobuj-campus", nameBn: "সবুজ ক্যাম্পাস", nameEn: "Green Campus",
  version: "1.0.0", visibility: "public",
  originalWorkAttestation: true,
  sourceDeclaration: "নিজের হাতে নতুন করে বিন্যাস ও উপাদান সাজিয়ে তৈরি করা হয়েছে।",
  license: "proprietary", minPlatformVersion: "1.0.0", maxPlatformVersion: "3.0.0",
  supportedSiteTypes: ["institution", "course"],
  layouts: [{ id: "home", regions: ["header", "hero", "main", "footer"] },
            { id: "plain", regions: ["header", "main", "footer"] }],
  components: [{ id: "topbar", type: "header", region: "header" },
               { id: "notice-card", type: "card", region: "main" }],
  templates: [{ id: "front", layoutId: "home" }, { id: "page", layoutId: "plain" }],
  tokens: { "--color-primary": "#14532d", "--radius-card": "12px", "--font-body": "Hind Siliguri" },
  settingsSchema: [
    { key: "accent", type: "color", default: "#14532d" },
    { key: "tagline", type: "text", default: "শেখা সবার জন্য", maxLength: 60 },
    { key: "show_banner", type: "boolean", default: true },
    { key: "density", type: "enum", options: ["compact", "roomy"], default: "roomy" },
    { key: "columns", type: "number", min: 1, max: 4, default: 3 },
    { key: "help_url", type: "url", default: "https://example.com/help" },
  ],
  screenshotAltBn: "সবুজ শিরোনামসহ প্রতিষ্ঠানের প্রথম পৃষ্ঠা",
  screenshotAltEn: "Institution front page with a green header",
  ...over,
});
const site = (over = {}) => ({
  id: "site-1", siteType: "institution", platformVersion: "2.0.0",
  nameBn: "উদাহরণ বিদ্যালয়", nameEn: "Example School",
  contentFingerprint: "content-abc", ...over,
});
function seeded(opts = {}) {
  const s = new ThemeStructureService(opts);
  s.registerSite(owner, site());
  return s;
}
function published(s, over = {}, actor = dev) {
  const m = manifest(over);
  s.submitTheme(actor, m);
  s.reviewTheme(reviewer, m.slug, m.version, { decision: "approved" });
  s.publishTheme(actor, m.slug, m.version);
  return m;
}
const code = (fn) => { try { fn(); } catch (e) { return e.code; } return null; };
const acode = async (fn) => { try { await fn(); } catch (e) { return e.code; } return null; };

test("ঘোষণাপত্র: সঠিক থিম পাস, main অঞ্চল ছাড়া ব্যর্থ", () => {
  assert.equal(validateThemeManifest(manifest()).ok, true);
  const noMain = manifest({ layouts: [{ id: "x", regions: ["header", "footer"] }],
    templates: [{ id: "front", layoutId: "x" }] });
  assert.equal(validateThemeManifest(noMain).ok, false);
});

test("মৌলিক কাজের ঘোষণা ছাড়া জমা হয় না", () => {
  const s = seeded();
  assert.equal(code(() => s.submitTheme(dev, manifest({ originalWorkAttestation: false }))),
    "ORIGINALITY_REQUIRED");
  assert.equal(code(() => s.submitTheme(dev, manifest({ sourceDeclaration: "কপি" }))),
    "ORIGINALITY_REQUIRED");
  assert.equal(s.listThemes(dev).total, 0);
});

test("পর্যালোচনা-গেট: অনুমোদন ও প্রকাশ ছাড়া প্রয়োগ নয়, নিজে পর্যালোচনা নয়", async () => {
  const s = seeded();
  s.submitTheme(dev, manifest());
  assert.equal(await acode(() => s.applyTheme(owner, "site-1", { slug: "sobuj-campus" })),
    "NOT_FOUND"); // অপ্রকাশিত থিমের অস্তিত্ব অন্য ভাড়াটের কাছে ফাঁস নয়
  assert.equal(code(() => s.publishTheme(dev, "sobuj-campus", "1.0.0")), "INVALID_STATE");
  const selfReviewer = { tenantId: "t-ops", actorId: "dev-1", role: "reviewer" };
  assert.equal(code(() => s.reviewTheme(selfReviewer, "sobuj-campus", "1.0.0",
    { decision: "approved" })), "SELF_REVIEW");
  assert.equal(code(() => s.reviewTheme(reviewer, "sobuj-campus", "1.0.0",
    { decision: "rejected" })), "REASON_REQUIRED");
  s.reviewTheme(reviewer, "sobuj-campus", "1.0.0", { decision: "approved" });
  assert.equal(await acode(() => s.applyTheme(owner, "site-1", { slug: "sobuj-campus" })),
    "NOT_FOUND"); // অপ্রকাশিত থিমের অস্তিত্ব অন্য ভাড়াটের কাছে ফাঁস নয়
  s.publishTheme(dev, "sobuj-campus", "1.0.0");
  const applied = await s.applyTheme(owner, "site-1", { slug: "sobuj-campus" });
  assert.equal(applied.slug, "sobuj-campus");
  assert.equal(applied.contentFingerprint, "content-abc");
});

test("প্রত্যাখ্যাত থিম প্রকাশ বা প্রয়োগ হয় না", async () => {
  const s = seeded();
  s.submitTheme(dev, manifest());
  s.reviewTheme(reviewer, "sobuj-campus", "1.0.0",
    { decision: "rejected", reason: "বিন্যাসে বিষয়বস্তু ঢাকা পড়ে" });
  assert.equal(code(() => s.publishTheme(dev, "sobuj-campus", "1.0.0")), "INVALID_STATE");
  assert.equal(await acode(() => s.applyTheme(owner, "site-1", { slug: "sobuj-campus" })),
    "NOT_FOUND"); // অপ্রকাশিত থিমের অস্তিত্ব অন্য ভাড়াটের কাছে ফাঁস নয়
  assert.equal(s.listThemes(owner).total, 0);
});

test("প্রয়োগ পারমাণবিক: ব্যর্থ প্রয়োগে আগের থিম ও বিষয়বস্তু অক্ষত", async () => {
  const s = seeded();
  published(s);
  published(s, { slug: "nil-akash", nameBn: "নীল আকাশ",
    tokens: { "--color-primary": "#1d4ed8" } });
  await s.applyTheme(owner, "site-1", { slug: "sobuj-campus" });
  assert.equal(await acode(() => s.applyTheme(owner, "site-1",
    { slug: "nil-akash", settings: { accent: "red; } body{display:none" } })),
    "INVALID_SETTINGS");
  const now = s.getSiteTheme(owner, "site-1");
  assert.equal(now.slug, "sobuj-campus");
  assert.equal(now.contentFingerprint, "content-abc");
});

test("পূর্বরূপ আলাদা: আসল সাইট বদলায় না, অন্য ভাড়াটে দেখতে পায় না", async () => {
  const s = seeded();
  published(s);
  const p = s.previewTheme(owner, "site-1",
    { slug: "sobuj-campus", settings: { tagline: "ঝলক মাত্র" } });
  assert.equal(p.settings.tagline, "ঝলক মাত্র");
  assert.equal(s.getSiteTheme(owner, "site-1").slug, null);
  assert.equal(code(() => s.getPreview(owner2, "site-1", p.id)), "NOT_FOUND");
  assert.equal(s.getPreview(owner, "site-1", p.id).slug, "sobuj-campus");
});

test("সেটিংস যাচাই: অজানা চাবি, ভুল রঙ, ক্ষতিকর লিংক প্রত্যাখ্যান", async () => {
  const s = seeded();
  published(s);
  await s.applyTheme(owner, "site-1", { slug: "sobuj-campus" });
  assert.equal(code(() => s.updateSettings(owner, "site-1",
    { settings: { unknown_key: 1 } })), "INVALID_SETTINGS");
  assert.equal(code(() => s.updateSettings(owner, "site-1",
    { settings: { help_url: "javascript:alert(1)" } })), "INVALID_SETTINGS");
  assert.equal(code(() => s.updateSettings(owner, "site-1",
    { settings: { columns: 99 } })), "INVALID_SETTINGS");
  const ok = s.updateSettings(owner, "site-1",
    { settings: { tagline: "বাংলা ও English মিশ্র শিরোনাম", density: "compact" } });
  assert.equal(ok.settings.density, "compact");
  assert.equal(ok.settings.accent, "#14532d");
});

test("মিল যাচাই: সাইটের ধরন ও প্ল্যাটফর্ম-সংস্করণ দুটোই", async () => {
  const s = seeded();
  s.registerSite(owner, site({ id: "shop-1", siteType: "shop" }));
  s.registerSite(owner, site({ id: "old-1", platformVersion: "0.9.0" }));
  published(s);
  assert.equal(await acode(() => s.applyTheme(owner, "shop-1", { slug: "sobuj-campus" })),
    "INCOMPATIBLE");
  assert.equal(await acode(() => s.applyTheme(owner, "old-1", { slug: "sobuj-campus" })),
    "INCOMPATIBLE");
  assert.equal(checkCompatibility(manifest(), site()).ok, true);
});

test("আগের থিমে ফেরা ও মূল রূপে প্রত্যাহার, বিষয়বস্তু অক্ষত", async () => {
  const s = seeded();
  published(s);
  published(s, { slug: "nil-akash", tokens: { "--color-primary": "#1d4ed8" } });
  await s.applyTheme(owner, "site-1", { slug: "sobuj-campus" });
  await s.applyTheme(owner, "site-1", { slug: "nil-akash" });
  const back = s.rollbackTheme(owner, "site-1");
  assert.equal(back.slug, "sobuj-campus");
  assert.equal(back.contentFingerprint, "content-abc");
  const cleared = s.revertToDefault(owner, "site-1");
  assert.equal(cleared.slug, null);
  assert.equal(cleared.hadTheme, true);
  assert.equal(cleared.contentFingerprint, "content-abc");
  assert.equal(code(() => s.rollbackTheme(owner, "site-1")), "NO_PREVIOUS_THEME");
});

test("দ্বৈত জমা: একই চাবিতে একই ফল, ভিন্ন তথ্যে সংঘাত", async () => {
  const s = seeded();
  published(s);
  const first = await s.applyTheme(owner, "site-1",
    { slug: "sobuj-campus", idempotencyKey: "req-1" });
  const again = await s.applyTheme(owner, "site-1",
    { slug: "sobuj-campus", idempotencyKey: "req-1" });
  assert.deepEqual(again, first);
  assert.equal(await acode(() => s.applyTheme(owner, "site-1",
    { slug: "sobuj-campus", settings: { columns: 2 }, idempotencyKey: "req-1" })),
    "IDEMPOTENCY_CONFLICT");
  const same = await s.applyTheme(owner, "site-1", { slug: "sobuj-campus" });
  assert.equal(same.alreadyApplied, true);
});

test("সংস্করণ অপরিবর্তনীয় ও ক্রমবর্ধমান", () => {
  const s = seeded();
  s.submitTheme(dev, manifest());
  assert.equal(code(() => s.submitVersion(dev, "sobuj-campus", manifest())),
    "VERSION_IMMUTABLE");
  assert.equal(code(() => s.submitVersion(dev, "sobuj-campus",
    manifest({ version: "0.9.0" }))), "VERSION_NOT_NEWER");
  s.submitVersion(dev, "sobuj-campus", manifest({ version: "1.1.0" }));
  assert.equal(s.getTheme(dev, "sobuj-campus").versions.length, 2);
});

test("ব্যক্তিগত থিম শুধু মালিক-ভাড়াটের, গ্যালারিতে অন্যের কাছে নেই", async () => {
  const s = new ThemeStructureService();
  const devOwner = { tenantId: "t-dev", actorId: "owner-9", role: "site_owner" };
  s.registerSite(devOwner, site());
  published(s, { slug: "gopon-rup", visibility: "private" });
  assert.equal(s.listThemes(owner).total, 0);
  assert.equal(code(() => s.getTheme(owner, "gopon-rup")), "NOT_FOUND");
  const applied = await s.applyTheme(devOwner, "site-1", { slug: "gopon-rup" });
  assert.equal(applied.slug, "gopon-rup");
});

test("মূল্যসহ থিম: অধিকার-পোর্ট অযুক্ত থাকলে সৎ ব্যর্থতা, ভুয়া সাফল্য নয়", async () => {
  const s = seeded();
  published(s, { priceMinor: 49900, currency: "BDT" });
  assert.equal(await acode(() => s.applyTheme(owner, "site-1", { slug: "sobuj-campus" })),
    "ENTITLEMENT_UNBOUND");
  assert.equal(s.getSiteTheme(owner, "site-1").slug, null);
  const bound = seeded({ entitlementVerifier: async (q) =>
    ({ entitled: true, slug: q.slug, priceMinor: q.priceMinor, currency: q.currency }) });
  published(bound, { priceMinor: 49900, currency: "BDT" });
  const ok = await bound.applyTheme(owner, "site-1", { slug: "sobuj-campus" });
  assert.equal(ok.slug, "sobuj-campus");
  const lying = seeded({ entitlementVerifier: async () =>
    ({ entitled: true, slug: "onno", priceMinor: 1, currency: "BDT" }) });
  published(lying, { priceMinor: 49900, currency: "BDT" });
  assert.equal(await acode(() => lying.applyTheme(owner, "site-1", { slug: "sobuj-campus" })),
    "ENTITLEMENT_DENIED");
});

test("প্রত্যাহৃত থিম: নতুন প্রয়োগ বন্ধ, চলতি সাইটে মূল রূপের পথ খোলা", async () => {
  const s = seeded();
  published(s);
  await s.applyTheme(owner, "site-1", { slug: "sobuj-campus" });
  const yanked = s.yankTheme(admin, "sobuj-campus", "1.0.0",
    { reason: "নকল প্রমাণিত হয়েছে" });
  assert.equal(yanked.affectedInstallations, 1);
  assert.equal(s.getSiteTheme(owner, "site-1").fallbackRequired, true);
  assert.equal(await acode(() => s.applyTheme(owner, "site-1", { slug: "sobuj-campus" })),
    "THEME_YANKED");
  assert.equal(s.revertToDefault(owner, "site-1").slug, null);
});

test("পর্দা: বাংলা-ইংরেজি, একটিমাত্র ভাষা-নিয়ন্ত্রণ, সৎ খালি অবস্থা", () => {
  const emptyBn = themeGalleryScreen({ themes: [], total: 0 }, "bn");
  assert.equal(emptyBn.state, "empty");
  assert.equal(emptyBn.languageToggle.count, 1);
  assert.match(emptyBn.emptyLabel, /কোনো অনুমোদিত থিম নেই/);
  const s = seeded(); published(s);
  const bn = themeGalleryScreen(s.listThemes(owner), "bn");
  const en = themeGalleryScreen(s.listThemes(owner), "en");
  assert.equal(bn.cards[0].name, "সবুজ ক্যাম্পাস");
  assert.equal(en.cards[0].name, "Green Campus");
  assert.equal(bn.cards[0].priceLabel, "বিনামূল্যে");
  const def = siteThemeScreen({ slug: null, version: null, settings: {}, previous: null }, "bn");
  assert.equal(def.state, "default");
  assert.match(def.message, /মূল রূপ/);
});

test("ছবি না থাকলে ও লম্বা নামে পর্দা ভাঙে না", () => {
  const s = seeded();
  published(s, { screenshotAltBn: undefined, screenshotAltEn: undefined,
    nameBn: "অ".repeat(80) });
  const screen = themeGalleryScreen(s.listThemes(owner), "bn");
  assert.equal(screen.cards[0].screenshotAlt, "পূর্বরূপের ছবি নেই");
  assert.equal(screen.cards[0].name.length, 80);
});

test("প্রান্তবিন্দু: মূল পাঁচটি চুক্তি ও পুরো প্রবাহ", async () => {
  for (const r of ["GET /api/themes", "GET /api/themes/:slug",
    "POST /api/developer/themes", "POST /api/sites/:id/theme/apply",
    "POST /api/sites/:id/theme/preview"])
    assert.ok(THEME_STRUCTURE_ROUTES.includes(r), r);
  const s = new ThemeStructureService();
  const handle = createThemeStructureRoutes(s);
  let r = await handle({ method: "POST", path: "/api/sites", actor: owner, body: site() });
  assert.equal(r.status, 201);
  r = await handle({ method: "POST", path: "/api/developer/themes", actor: dev, body: manifest() });
  assert.equal(r.status, 201);
  r = await handle({ method: "POST",
    path: "/api/developer/themes/sobuj-campus/versions/1.0.0/review",
    actor: reviewer, body: { decision: "approved" } });
  assert.equal(r.status, 200);
  r = await handle({ method: "POST",
    path: "/api/developer/themes/sobuj-campus/versions/1.0.0/publish", actor: dev });
  assert.equal(r.status, 200);
  r = await handle({ method: "GET", path: "/api/themes", actor: owner });
  assert.equal(r.body.total, 1);
  r = await handle({ method: "POST", path: "/api/sites/site-1/theme/preview",
    actor: owner, body: { slug: "sobuj-campus" } });
  assert.equal(r.status, 201);
  r = await handle({ method: "POST", path: "/api/sites/site-1/theme/apply",
    actor: owner, body: { slug: "sobuj-campus" } });
  assert.equal(r.status, 200);
  assert.equal(r.body.slug, "sobuj-campus");
  r = await handle({ method: "GET", path: "/api/themes/screen",
    actor: owner, query: { locale: "en" } });
  assert.equal(r.body.screen.headline, "Theme gallery");
});

test("সব ত্রুটি-বার্তা বাংলা ও ইংরেজি দুটোতেই আছে", () => {
  for (const [codeName, text] of Object.entries(ERROR_TEXT)) {
    assert.ok(text.bn.length > 3, codeName);
    assert.ok(text.en.length > 3, codeName);
  }
  assert.deepEqual(resolveSettings(manifest().settingsSchema, {}).density, "roomy");
});

test("গণনা সৎ: গ্রাহক, আয় ও পাইলট শূন্য", async () => {
  const s = seeded(); published(s);
  await s.applyTheme(owner, "site-1", { slug: "sobuj-campus" });
  const stats = s.stats(admin);
  assert.equal(stats.themes, 1);
  assert.equal(stats.installations, 1);
  assert.equal(stats.customers, 0);
  assert.equal(stats.revenueMinor, 0);
  assert.equal(stats.pilotSites, 0);
  assert.ok(s.auditTrail(admin).total >= 4);
});
