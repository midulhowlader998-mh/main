import test from "node:test";
import assert from "node:assert/strict";
import { ThemeTemplateService, createThemeTemplateRoutes } from "../index.js";

const dev = { tenantId: "t-dev", actorId: "dev-1", role: "theme_developer" };
const owner = { tenantId: "t-site", actorId: "own-1", role: "site_owner" };
const otherOwner = { tenantId: "t-other", actorId: "own-2", role: "site_owner" };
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
  license: "own-license", siteTypes: ["institution"],
  minPlatformVersion: "1.0.0", priceMinor: 0,
  layout: { regions: ["header", "main", "footer"], mobileStack: true },
  tokens: { "--bg": "#ffffff", "--ink": "#14201a" },
  contrastPairs: [{ foreground: "--ink", background: "--bg" }],
  settingsSchema: [],
  pages: [{ id: "home", path: "/", titleEn: "Home",
    sections: [{ id: "welcome", type: "hero", headingEn: "Welcome" }] }],
  ...over,
});
const siteBody = (over = {}) => ({
  id: "site-1", siteType: "institution", platformVersion: "1.2.0",
  nameEn: "My Institution", contentFingerprint: "content-abc", ...over,
});
function published(s, over = {}) {
  const m = manifest(over);
  s.submitTemplate(dev, m);
  s.reviewTemplate(reviewer, m.slug, m.version, { decision: "approved" });
  s.publishTemplate(dev, m.slug, m.version);
  return m;
}
const code = (fn) => { try { fn(); } catch (e) { return e.code; } return null; };
const acode = async (p) => { try { await p; } catch (e) { return e.code; } return null; };

test("ভাড়াটে, অভিনেতা বা ভূমিকা দেহে পাঠালে প্রত্যাখ্যান, কিছু লেখা হয় না", () => {
  const s = svc();
  for (const field of ["tenantId", "actorId", "role", "ownerId", "status", "approved", "entitlement"])
    assert.equal(code(() => s.submitTemplate(dev, manifest({ [field]: "x" }))), "FORBIDDEN_FIELD", field);
  assert.equal(s.listTemplates(dev).total, 0);
  assert.equal(code(() => s.registerSite(owner, siteBody({ tenantId: "t-other" }))), "FORBIDDEN_FIELD");
});

test("অধিবেশন ছাড়া বা ভুল ভূমিকায় সব কাজ আটকায়", async () => {
  const s = svc();
  published(s);
  s.registerSite(owner, siteBody());
  assert.equal(code(() => s.listTemplates({})), "FORBIDDEN");
  assert.equal(code(() => s.listTemplates({ tenantId: "t", actorId: "a", role: "member" })), "FORBIDDEN");
  assert.equal(code(() => s.submitTemplate(owner, manifest({ slug: "owner-made" }))), "FORBIDDEN");
  assert.equal(code(() => s.reviewTemplate(owner, "amar-shikkha", "1.0.0", { decision: "approved" })), "FORBIDDEN");
  assert.equal(code(() => s.yankTemplate(dev, "amar-shikkha", "1.0.0", { reason: "mine" })), "FORBIDDEN");
  assert.equal(await acode(s.applyTemplate(dev, "site-1", { slug: "amar-shikkha" })), "FORBIDDEN");
  assert.equal(code(() => s.auditTrail(reviewer)), "FORBIDDEN");
});

test("অন্য ভাড়াটের সাইট, বরাদ্দ ও পূর্বরূপের অস্তিত্ব ফাঁস হয় না", async () => {
  const s = svc();
  published(s);
  s.registerSite(owner, siteBody());
  const preview = s.previewTemplate(owner, "site-1", { slug: "amar-shikkha" });
  await s.applyTemplate(owner, "site-1", { slug: "amar-shikkha" });
  assert.equal(code(() => s.getSiteTemplate(otherOwner, "site-1")), "NOT_FOUND");
  assert.equal(code(() => s.getPreview(otherOwner, "site-1", preview.id)), "NOT_FOUND");
  assert.equal(code(() => s.revertToDefault(otherOwner, "site-1")), "NOT_FOUND");
  assert.equal(code(() => s.rollbackTemplate(otherOwner, "site-1")), "NOT_FOUND");
  assert.equal(s.getSiteTemplate(owner, "site-1").slug, "amar-shikkha");
});

test("অপ্রকাশিত ও ব্যক্তিগত ছাঁচ বাইরের কাছে নেই বলেই উত্তর", async () => {
  const s = svc();
  s.submitTemplate(dev, manifest());
  assert.equal(code(() => s.getTemplate(owner, "amar-shikkha")), "NOT_FOUND");
  s.registerSite(owner, siteBody());
  assert.equal(code(() => s.previewTemplate(owner, "site-1", { slug: "amar-shikkha" })), "NOT_FOUND");
  assert.equal(await acode(s.applyTemplate(owner, "site-1", { slug: "amar-shikkha" })), "NOT_FOUND");
  assert.equal(s.getTemplate(reviewer, "amar-shikkha").slug, "amar-shikkha");
});

test("মুখের কথায় অধিকার, অনুমোদন বা নকল-ছাড় দাবি করা যায় না", async () => {
  const s = svc();
  published(s, { slug: "dami-chhanch", priceMinor: 1000, currency: "BDT" });
  s.registerSite(owner, siteBody());
  assert.equal(await acode(s.applyTemplate(owner, "site-1",
    { slug: "dami-chhanch", entitlement: { entitled: true } })), "FORBIDDEN_FIELD");
  assert.equal(await acode(s.applyTemplate(owner, "site-1",
    { slug: "dami-chhanch" })), "ENTITLEMENT_UNBOUND");
  assert.equal(s.getSiteTemplate(owner, "site-1").slug, null);
});

test("ক্ষতিকর লেখা সব স্তরে আটকায়: শিরোনাম, টোকেন, সেটিংস ও পথ", async () => {
  const s = svc();
  const badHeading = manifest();
  badHeading.pages[0].sections[0].headingEn = "<script>alert(1)</script>";
  assert.equal(code(() => s.submitTemplate(dev, badHeading)), "DECLARATIVE_ONLY");
  const badPath = manifest();
  badPath.pages[0].path = "/../secret";
  assert.notEqual(code(() => s.submitTemplate(dev, badPath)), null);
  const badToken = manifest({ tokens: { "--bg": "#ffffff", "--ink": "url(evil)" } });
  assert.notEqual(code(() => s.submitTemplate(dev, badToken)), null);
  published(s, { settingsSchema: [{ key: "note", type: "text", default: "hello" }] });
  s.registerSite(owner, siteBody());
  assert.equal(await acode(s.applyTemplate(owner, "site-1",
    { slug: "amar-shikkha", settings: { note: "<b>x</b>" } })), "INVALID_SETTINGS");
  assert.equal(await acode(s.applyTemplate(owner, "site-1",
    { slug: "amar-shikkha", settings: { unknown: 1 } })), "INVALID_SETTINGS");
});

test("পর্দায় নাম এস্কেপ হয়, কাঁচা HTML বেরোয় না", async () => {
  const s = svc();
  const handle = createThemeTemplateRoutes(s);
  published(s, { nameEn: "A & B <School>", nameBn: "ক ও খ" });
  const res = await handle({
    method: "GET", path: "/api/developer/theme-templates/screen",
    actor: owner, query: { locale: "en" },
  });
  assert.equal(res.status, 200);
  assert.equal(res.body.screen.cards[0].name, "A &amp; B &lt;School&gt;");
});

test("সীমা: ডেভেলপারের ছাঁচ ও সাইটের পূর্বরূপ ছাড়ালে প্রত্যাখ্যান", () => {
  const s = svc({ maxTemplatesPerDeveloper: 1, maxPreviewsPerSite: 1 });
  published(s);
  assert.equal(code(() => s.submitTemplate(dev, manifest({ slug: "ditiyo-chhanch" }))), "LIMIT_REACHED");
  s.registerSite(owner, siteBody());
  s.previewTemplate(owner, "site-1", { slug: "amar-shikkha" });
  assert.equal(code(() => s.previewTemplate(owner, "site-1", { slug: "amar-shikkha" })), "LIMIT_REACHED");
});

test("অডিটে নিজের ভাড়াটেরটাই, সুপার-অ্যাডমিন সব দেখেন, শৃঙ্খল দাবি নেই", async () => {
  const s = svc();
  published(s);
  s.registerSite(owner, siteBody());
  await s.applyTemplate(owner, "site-1", { slug: "amar-shikkha" });
  const mine = s.myAudit(owner);
  assert.ok(mine.entries.every((e) => e.tenantId === "t-site"));
  assert.equal(mine.auditChain, false);
  const all = s.auditTrail(admin);
  assert.ok(all.total > mine.total);
  assert.equal(all.auditChain, false);
});

test("সংরক্ষিত নাম ছাঁচের নাম হতে পারে না, পথের সঙ্গে সংঘর্ষ নয়", () => {
  const s = svc();
  for (const slug of ["screen", "categories", "sites", "admin"])
    assert.equal(code(() => s.submitTemplate(dev, manifest({ slug }))), "INVALID_MANIFEST", slug);
});
