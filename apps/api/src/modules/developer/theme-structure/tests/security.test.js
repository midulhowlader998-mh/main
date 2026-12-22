import { test } from "node:test";
import assert from "node:assert/strict";
import { ThemeStructureService } from "../service.js";
import { createThemeStructureRoutes } from "../routes.js";

const dev = { tenantId: "t-dev", actorId: "dev-1", role: "theme_developer" };
const dev2 = { tenantId: "t-dev2", actorId: "dev-2", role: "theme_developer" };
const owner = { tenantId: "t-school", actorId: "owner-1", role: "site_owner" };
const owner2 = { tenantId: "t-other", actorId: "owner-2", role: "site_owner" };
const reviewer = { tenantId: "t-ops", actorId: "rev-1", role: "reviewer" };
const admin = { tenantId: "t-ops", actorId: "root-1", role: "super_admin" };

const manifest = (over = {}) => ({
  slug: "sobuj-campus", nameBn: "সবুজ ক্যাম্পাস", nameEn: "Green Campus",
  version: "1.0.0", visibility: "public", originalWorkAttestation: true,
  sourceDeclaration: "নিজের হাতে নতুন করে বিন্যাস ও উপাদান সাজিয়ে তৈরি করা হয়েছে।",
  license: "proprietary", minPlatformVersion: "1.0.0",
  supportedSiteTypes: ["institution"],
  layouts: [{ id: "home", regions: ["header", "main", "footer"] }],
  components: [{ id: "topbar", type: "header", region: "header" }],
  templates: [{ id: "front", layoutId: "home" }],
  tokens: { "--color-primary": "#14532d" },
  settingsSchema: [
    { key: "tagline", type: "text", default: "শেখা সবার জন্য", maxLength: 60 },
    { key: "help_url", type: "url", default: "https://example.com/help" },
  ],
  ...over,
});
function seeded(opts = {}) {
  const s = new ThemeStructureService(opts);
  s.registerSite(owner, { id: "site-1", siteType: "institution",
    platformVersion: "2.0.0", nameBn: "উদাহরণ বিদ্যালয়", contentFingerprint: "content-abc" });
  s.registerSite(owner2, { id: "site-1", siteType: "institution",
    platformVersion: "2.0.0", nameBn: "অন্য বিদ্যালয়", contentFingerprint: "content-xyz" });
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

test("ভাড়াটে বিচ্ছিন্নতা: অন্যের সাইটে প্রয়োগ, সেটিংস, প্রত্যাহার সব NOT_FOUND", async () => {
  const s = seeded(); published(s);
  await s.applyTheme(owner, "site-1", { slug: "sobuj-campus" });
  // একই siteId, ভিন্ন ভাড়াটে: নিজের সাইটেই কাজ হয়, অন্যেরটায় নয়।
  const other = await s.applyTheme(owner2, "site-1", { slug: "sobuj-campus" });
  assert.equal(other.contentFingerprint, "content-xyz");
  const stranger = { tenantId: "t-none", actorId: "x", role: "site_owner" };
  assert.equal(await acode(() => s.applyTheme(stranger, "site-1", { slug: "sobuj-campus" })),
    "NOT_FOUND");
  assert.equal(code(() => s.getSiteTheme(stranger, "site-1")), "NOT_FOUND");
  assert.equal(code(() => s.updateSettings(stranger, "site-1", { settings: {} })), "NOT_FOUND");
  assert.equal(code(() => s.revertToDefault(stranger, "site-1")), "NOT_FOUND");
  assert.equal(s.getSiteTheme(owner, "site-1").contentFingerprint, "content-abc");
});

test("ভূমিকা-সীমা: ডেভেলপার প্রয়োগ নয়, মালিক পর্যালোচনা নয়, পর্যালোচক জমা নয়", async () => {
  const s = seeded();
  assert.equal(code(() => s.submitTheme(owner, manifest())), "FORBIDDEN");
  assert.equal(code(() => s.submitTheme(reviewer, manifest())), "FORBIDDEN");
  s.submitTheme(dev, manifest());
  assert.equal(code(() => s.reviewTheme(owner, "sobuj-campus", "1.0.0",
    { decision: "approved" })), "FORBIDDEN");
  assert.equal(code(() => s.publishTheme(reviewer, "sobuj-campus", "1.0.0")), "FORBIDDEN");
  s.reviewTheme(reviewer, "sobuj-campus", "1.0.0", { decision: "approved" });
  s.publishTheme(dev, "sobuj-campus", "1.0.0");
  assert.equal(await acode(() => s.applyTheme(dev, "site-1", { slug: "sobuj-campus" })),
    "FORBIDDEN");
  assert.equal(code(() => s.yankTheme(dev, "sobuj-campus", "1.0.0", { reason: "কারণ" })),
    "FORBIDDEN");
  assert.equal(code(() => s.auditTrail(reviewer)), "FORBIDDEN");
  assert.equal(code(() => s.stats(owner)), "FORBIDDEN");
});

test("অপ্রকাশিত থিম অন্য ভাড়াটের কাছে অস্তিত্বহীন, গ্যালারিতেও নেই", () => {
  const s = seeded();
  s.submitTheme(dev, manifest());
  assert.equal(s.listThemes(owner).total, 0);
  assert.equal(code(() => s.getTheme(owner, "sobuj-campus")), "NOT_FOUND");
  assert.equal(s.listThemes(reviewer).total, 1);
});

test("ঘোষণামূলক সীমা: স্ক্রিপ্ট, কাঁচা HTML/CSS, অনুমতি, পেমেন্ট-নিয়ম প্রত্যাখ্যান", () => {
  const s = seeded();
  const attacks = [
    manifest({ script: "alert(1)" }),
    manifest({ layouts: [{ id: "home", regions: ["main"], html: "<b>x</b>" }] }),
    manifest({ tokens: { "--x": "red; } </style><script>alert(1)</script>" } }),
    manifest({ tokens: { "--bg": "url(https://evil.example/x)" } }),
    manifest({ permissions: ["payments.charge"] }),
    manifest({ payment: { bypass: true } }),
    manifest({ components: [{ id: "c", type: "header", onclick: "steal()" }] }),
    manifest({ settingsSchema: [{ key: "u", type: "url", default: "javascript:alert(1)" }] }),
    manifest({ nameEn: "<script>alert(1)</script>" }),
  ];
  for (const a of attacks)
    assert.equal(code(() => s.submitTheme(dev, a)), "DECLARATIVE_ONLY", JSON.stringify(a).slice(0, 80));
  assert.equal(s.listThemes(dev).total, 0);
});

test("সেটিংসে স্ক্রিপ্ট-ঢোকানো ও ক্ষতিকর লিংক বন্ধ", async () => {
  const s = seeded(); published(s);
  await s.applyTheme(owner, "site-1", { slug: "sobuj-campus" });
  assert.equal(code(() => s.updateSettings(owner, "site-1",
    { settings: { tagline: "<img src=x onerror=alert(1)>" } })), "INVALID_SETTINGS");
  assert.equal(code(() => s.updateSettings(owner, "site-1",
    { settings: { help_url: "https://user:pass@evil.example/" } })), "INVALID_SETTINGS");
  assert.equal(code(() => s.updateSettings(owner, "site-1",
    { settings: { help_url: "http://example.com/" } })), "INVALID_SETTINGS");
});

test("নকল-সন্দেহ: অন্যের হুবহু কাঠামো অনুমোদন পায় না নকল-যাচাই ছাড়া", () => {
  const s = seeded(); published(s);
  // দ্বিতীয় ডেভেলপার একই বিন্যাস/উপাদান/টোকেন, শুধু নাম আলাদা।
  s.submitTheme(dev2, manifest({ slug: "sobuj-copy", nameBn: "সবুজ নকল" }));
  const view = s.getTheme(reviewer, "sobuj-copy");
  assert.equal(view.versions[0].copySuspectOf, "sobuj-campus");
  assert.equal(code(() => s.reviewTheme(reviewer, "sobuj-copy", "1.0.0",
    { decision: "approved" })), "COPY_REVIEW_REQUIRED");
  s.reviewTheme(reviewer, "sobuj-copy", "1.0.0", { decision: "approved",
    copyReview: { cleared: true, reason: "মালিকানা-নথি যাচাই করে মৌলিক বলে নিশ্চিত" } });
  // সন্দেহের তথ্য সাধারণ মালিকের কাছে ফাঁস হয় না।
  s.publishTheme(dev2, "sobuj-copy", "1.0.0");
  const publicView = s.getTheme(owner, "sobuj-copy");
  assert.equal(publicView.versions[0].copySuspectOf, undefined);
  assert.equal(publicView.versions[0].fingerprint, undefined);
  assert.equal(publicView.ownerId, undefined);
});

test("মূল অংশে পরিচয় বসানো প্রত্যাখ্যান: ভাড়াটে, ভূমিকা, অবস্থা", async () => {
  const s = seeded(); published(s);
  assert.equal(await acode(() => s.applyTheme(owner, "site-1",
    { slug: "sobuj-campus", tenantId: "t-other" })), "FORBIDDEN_FIELD");
  assert.equal(code(() => s.submitTheme(dev2,
    manifest({ slug: "onno-theme", status: "published" }))), "FORBIDDEN_FIELD");
  assert.equal(code(() => s.reviewTheme(reviewer, "sobuj-campus", "1.0.0",
    { decision: "approved", reviewerId: "root-1" })), "FORBIDDEN_FIELD");
  const handle = createThemeStructureRoutes(s);
  const r = await handle({ method: "POST", path: "/api/sites/site-1/theme/apply",
    actor: owner, body: { slug: "sobuj-campus", role: "super_admin" } });
  assert.equal(r.status, 400);
  assert.equal(r.body.error.code, "FORBIDDEN_FIELD");
  assert.ok(r.body.error.messages.bn.length > 3);
  assert.ok(r.body.error.messages.en.length > 3);
});

test("অন্য ডেভেলপারের থিমে সংস্করণ বা প্রকাশ নয়", () => {
  const s = seeded();
  s.submitTheme(dev, manifest());
  assert.equal(code(() => s.submitVersion(dev2, "sobuj-campus",
    manifest({ version: "1.1.0" }))), "NOT_FOUND");
  s.reviewTheme(reviewer, "sobuj-campus", "1.0.0", { decision: "approved" });
  assert.equal(code(() => s.publishTheme(dev2, "sobuj-campus", "1.0.0")), "NOT_FOUND");
});

test("বন্ধ অবস্থায় নতুন লেখা বন্ধ, প্রত্যাহার ও মূল রূপ তবু চলে", async () => {
  const live = seeded(); published(live);
  await live.applyTheme(owner, "site-1", { slug: "sobuj-campus" });
  live.writesEnabled = false;
  assert.equal(code(() => live.submitTheme(dev2, manifest({ slug: "notun-theme" }))),
    "MODULE_DISABLED");
  assert.equal(await acode(() => live.applyTheme(owner, "site-1", { slug: "sobuj-campus" })),
    "MODULE_DISABLED");
  assert.equal(code(() => live.previewTheme(owner, "site-1", { slug: "sobuj-campus" })),
    "MODULE_DISABLED");
  live.yankTheme(admin, "sobuj-campus", "1.0.0", { reason: "নিরাপত্তা কারণ" });
  assert.equal(live.revertToDefault(owner, "site-1").slug, null);
});

test("পূর্বরূপের তথ্য আসল সাইটে ফাঁস হয় না, সীমা মানা হয়", async () => {
  const s = seeded({ maxPreviewsPerSite: 2 }); published(s);
  await s.applyTheme(owner, "site-1",
    { slug: "sobuj-campus", settings: { tagline: "আসল শিরোনাম" } });
  s.previewTheme(owner, "site-1",
    { slug: "sobuj-campus", settings: { tagline: "ঝলকের শিরোনাম" } });
  assert.equal(s.getSiteTheme(owner, "site-1").settings.tagline, "আসল শিরোনাম");
  s.previewTheme(owner, "site-1", { slug: "sobuj-campus" });
  assert.equal(code(() => s.previewTheme(owner, "site-1", { slug: "sobuj-campus" })),
    "LIMIT_REACHED");
});

test("অডিটে প্রতিটি অবস্থা-বদল, নিজের ভাড়াটের বাইরে নয়", async () => {
  const s = seeded(); published(s);
  await s.applyTheme(owner, "site-1", { slug: "sobuj-campus" });
  const all = s.auditTrail(admin);
  const actions = all.entries.map((e) => e.action);
  for (const a of ["theme.submitted", "theme.approved", "theme.published", "theme.applied"])
    assert.ok(actions.includes(a), a);
  const mine = s.myAudit(owner);
  assert.ok(mine.entries.every((e) => e.tenantId === "t-school"));
  assert.ok(mine.total < all.total);
});
