import test from "node:test";
import assert from "node:assert/strict";
import { SiteAnalyticsService, ROLES, EVENT_KINDS,
  SUPPRESSION_K } from "../service.js";
import { createSiteAnalyticsRoutes, SITE_ANALYTICS_ROUTES }
  from "../routes.js";
import { siteAnalyticsScreen } from "../screen.js";
import { errorMessages } from "../errors.js";

const owner = { tenantId: "t1", actorId: "owner-1", role: "member" };
const admin = { tenantId: "t1", actorId: "admin-1", role: "member" };
const viewer = { tenantId: "t1", actorId: "viewer-1", role: "member" };
const privacy = { tenantId: "t1", actorId: "privacy-1", role: "member" };
const outsider = { tenantId: "t1", actorId: "outsider-1", role: "member" };
const guest = { tenantId: "t1", actorId: "guest-1", role: "member" };
const otherTenant = { tenantId: "t2", actorId: "owner-1", role: "member" };
const ownershipPort = async ({ actorId }) =>
  actorId === "owner-1"
    ? { verified: true, ownerId: actorId,
        verificationRef: `own:${actorId}` }
    : { verified: false };
const collectionPort = async ({ pageRef }) => pageRef === "/bot"
  ? { verified: true, sourceRef: "src:1", dayLabel: "day-1",
      automated: true }
  : { verified: true, sourceRef: "src:1", dayLabel: "day-1",
      automated: false };
const body = { siteId: "site-1", nameBn: "আমার সাইট",
  nameEn: "My Site" };
const key = (n) => `visitor-key-${String(n).padStart(4, "0")}-abcdef`;
const rejects = async (fn, code) => {
  try { await fn(); assert.fail(`expected ${code}`); }
  catch (e) { assert.equal(e.code, code, e.message); }
};
async function seeded(opts = {}) {
  const svc = new SiteAnalyticsService(
    { siteOwnershipPort: ownershipPort, collectionPort, ...opts });
  await svc.registerSite(owner, body);
  svc.addMember(owner, "site-1",
    { userId: "admin-1", roleKey: "admin" });
  svc.addMember(owner, "site-1",
    { userId: "viewer-1", roleKey: "analytics_viewer" });
  svc.addMember(owner, "site-1",
    { userId: "privacy-1", roleKey: "privacy_reviewer" });
  return svc;
}
async function visit(svc, n, eventId, extra = {}) {
  svc.grantConsent(guest, "site-1",
    { visitorKey: key(n), ageBand: "adult" });
  return svc.recordEvent(guest, { siteId: "site-1", eventId,
    eventKind: "page_view", pageRef: "/home",
    languageLabel: "bn", deviceLabel: "mobile",
    visitorKey: key(n), ...extra });
}
async function fiveVisitors(svc) {
  for (let n = 1; n <= 5; n += 1)
    await visit(svc, n, `ev-${n}`);
}

test("মালিকানা যাচাই-পোর্ট অসংযুক্ত হলে সাইট বসে না, fail-closed", async () => {
  const svc = new SiteAnalyticsService();
  await rejects(() => svc.registerSite(owner, body),
    "OWNERSHIP_UNKNOWN");
  assert.equal(svc.listSites(owner).sites.length, 0);
  const lying = new SiteAnalyticsService({
    siteOwnershipPort: async () => ({ verified: true,
      ownerId: "someone-else", verificationRef: "own:x" }) });
  await rejects(() => lying.registerSite(owner, body),
    "OWNERSHIP_UNKNOWN");
});

test("সংগ্রহ-পোর্ট অসংযুক্ত হলে সংখ্যা unavailable/null, ভুয়া সংখ্যা নয়", async () => {
  const svc = new SiteAnalyticsService(
    { siteOwnershipPort: ownershipPort });
  await svc.registerSite(owner, body);
  const s = svc.summary(owner, "site-1");
  assert.equal(s.dataStatus, "unavailable");
  assert.equal(s.views, null);
  assert.equal(s.visitors, null);
  assert.equal(svc.pages(owner, "site-1").pages, null);
  assert.equal(svc.exportReport(owner, "site-1").report, null);
  svc.grantConsent(guest, "site-1",
    { visitorKey: key(1), ageBand: "adult" });
  await rejects(() => svc.recordEvent(guest,
    { siteId: "site-1", eventId: "ev-1", eventKind: "page_view",
      pageRef: "/home", languageLabel: "bn",
      deviceLabel: "mobile", visitorKey: key(1) }),
    "COLLECTION_UNAVAILABLE");
});

test("খালি সাইটে সংগ্রহ সংযুক্ত থাকলে সৎ শূন্য", async () => {
  const svc = await seeded();
  const s = svc.summary(owner, "site-1");
  assert.equal(s.dataStatus, "empty");
  assert.equal(s.views, 0);
  assert.equal(s.visitors, 0);
  assert.deepEqual(svc.pages(owner, "site-1").pages, []);
});

test("সম্মতি ছাড়া অনুসরণ নয়; অজানা বয়স ও শিশু হলে সম্মতিও নয়", async () => {
  const svc = await seeded();
  await rejects(() => svc.recordEvent(guest,
    { siteId: "site-1", eventId: "ev-1", eventKind: "page_view",
      pageRef: "/home", languageLabel: "bn",
      deviceLabel: "mobile", visitorKey: key(1) }),
    "CONSENT_REQUIRED");
  for (const ageBand of ["child", "unknown"])
    assert.throws(() => svc.grantConsent(guest, "site-1",
      { visitorKey: key(2), ageBand }),
      (e) => e.code === "AGE_NOT_ADULT");
  assert.equal(svc.summary(owner, "site-1").views, 0);
});

test("সম্মতির ভিত্তিতে ঘটনা জমা হয়, গণনা আসল ঘটনার সঙ্গে মেলে", async () => {
  const svc = await seeded();
  await fiveVisitors(svc);
  await visit(svc, 1, "ev-6"); // একই দর্শক আবার: view বাড়ে, visitor নয়
  const s = svc.summary(owner, "site-1");
  assert.equal(s.views, 6);
  assert.equal(s.visitors, 5);
  assert.equal(s.byLanguage[0].label, "bn");
  assert.equal(s.byLanguage[0].views, 6);
  assert.equal(s.byDevice[0].visitors, 5);
  assert.equal(s.byDay[0].label, "day-1");
  const pages = svc.pages(owner, "site-1").pages;
  assert.equal(pages[0].pageRef, "/home");
  assert.equal(pages[0].views, 6);
});

test("ছোট দলে k=৫ suppression: সংখ্যা null, শূন্য বলে ভান নয়", async () => {
  assert.equal(SUPPRESSION_K, 5);
  const svc = await seeded();
  await visit(svc, 1, "ev-1");
  await visit(svc, 2, "ev-2");
  const s = svc.summary(owner, "site-1");
  assert.equal(s.suppressed, true);
  assert.equal(s.views, null);
  assert.equal(s.visitors, null);
  assert.equal(svc.pages(owner, "site-1").pages[0].suppressed, true);
});

test("সম্মতি প্রত্যাহারে সংগ্রহ বন্ধ হয়; নিজের তথ্য মোছা যায়", async () => {
  const svc = await seeded();
  await fiveVisitors(svc);
  svc.withdrawConsent(guest, "site-1", { visitorKey: key(1) });
  await rejects(() => svc.recordEvent(guest,
    { siteId: "site-1", eventId: "ev-9", eventKind: "page_view",
      pageRef: "/home", languageLabel: "bn",
      deviceLabel: "mobile", visitorKey: key(1) }),
    "CONSENT_WITHDRAWN");
  const del = svc.deleteVisitorData(guest, "site-1",
    { visitorKey: key(2) });
  assert.equal(del.removedEvents, 1);
  // ৪ দর্শক বাকি: suppression চালু, সংখ্যা ফাঁস নয়
  assert.equal(svc.summary(owner, "site-1").suppressed, true);
});

test("দ্বৈত জমা একবারই গণনা হয়; ভাষা বদলালে সংঘর্ষ, দ্বৈত নয়", async () => {
  const svc = await seeded();
  await fiveVisitors(svc);
  const dup = await visit(svc, 1, "ev-1");
  assert.equal(dup.duplicate, true);
  assert.equal(svc.summary(owner, "site-1").views, 5);
  await rejects(() => visit(svc, 1, "ev-1",
    { languageLabel: "en" }), "EVENT_CONFLICT");
  assert.equal(svc.summary(owner, "site-1").views, 5);
});

test("রোবটের দেখা মানুষের গণনায় ঢোকে না", async () => {
  const svc = await seeded();
  await fiveVisitors(svc);
  await rejects(() => visit(svc, 1, "ev-bot", { pageRef: "/bot" }),
    "BOT_EVENT");
  assert.equal(svc.summary(owner, "site-1").views, 5);
});

test("লক্ষ্য আলাদা করে গণনা হয়; দর্শক লক্ষ্য বানাতে পারে না", async () => {
  const svc = await seeded();
  svc.createGoal(owner, "site-1", { goalId: "goal-1",
    nameBn: "কেনাকাটা", nameEn: "Purchase",
    eventKind: "purchase" });
  for (let n = 1; n <= 5; n += 1)
    await visit(svc, n, `buy-${n}`, { eventKind: "purchase",
      pageRef: "/checkout" });
  const goals = svc.listGoals(viewer, "site-1").goals;
  assert.equal(goals[0].completions, 5);
  assert.equal(goals[0].visitors, 5);
  assert.throws(() => svc.createGoal(viewer, "site-1",
    { goalId: "goal-2", nameBn: "x", nameEn: "x",
      eventKind: "signup" }), (e) => e.code === "FORBIDDEN");
});

test("রপ্তানিতে শুধু সমষ্টি; ব্যক্তিগত তথ্য বা হ্যাশ ঢোকে না", async () => {
  const svc = await seeded();
  await fiveVisitors(svc);
  const out = svc.exportReport(admin, "site-1");
  const text = JSON.stringify(out);
  assert.equal(out.report.aggregateOnly, true);
  assert.equal(out.report.total.views, 5);
  assert.ok(!text.includes(key(1)));
  assert.ok(!/[0-9a-f]{64}/.test(text));
  assert.ok(!text.includes("visitorHash"));
  assert.equal(out.exportCount, 1);
  assert.throws(() => svc.exportReport(viewer, "site-1"),
    (e) => e.code === "FORBIDDEN");
});

test("ভূমিকা অনুযায়ী সীমা: গোপনীয়তা পর্যালোচক সারসংক্ষেপ দেখে না", async () => {
  const svc = await seeded();
  assert.equal(Object.keys(ROLES).length, 4);
  assert.ok(EVENT_KINDS.includes("purchase"));
  assert.throws(() => svc.summary(privacy, "site-1"),
    (e) => e.code === "FORBIDDEN");
  assert.ok(svc.stats(privacy, "site-1").memberCount >= 4);
  assert.throws(() => svc.summary(outsider, "site-1"),
    (e) => e.code === "NOT_FOUND");
  assert.throws(() => svc.eraseSiteData(admin, "site-1"),
    (e) => e.code === "FORBIDDEN");
});

test("পর্দা: একটিমাত্র বাংলা|EN toggle, মোবাইল-প্রথম, সৎ অবস্থা", async () => {
  const svc = await seeded();
  await fiveVisitors(svc);
  const bn = siteAnalyticsScreen(svc.screenData(owner, "site-1"), "bn");
  assert.equal(bn.languageToggle.count, 1);
  assert.equal(bn.layout, "mobile_first_cards");
  assert.equal(bn.views, 5);
  assert.equal(bn.auditChain, false);
  const en = siteAnalyticsScreen(svc.screenData(viewer, "site-1"), "en");
  assert.equal(en.canExport, false);
  assert.match(en.headline, /Site analytics/);
  const empty = siteAnalyticsScreen(
    svc.screenData(outsider), "bn");
  assert.equal(empty.state, "empty");
});

test("পথ-কারখানা: ২০ পথ, খণ্ডের API নাম-স্থানের নিচে", async () => {
  assert.equal(SITE_ANALYTICS_ROUTES.length, 20);
  const svc = await seeded();
  const handle = createSiteAnalyticsRoutes(svc);
  const base = "/api/platform/site-analytics";
  let r = await handle({ method: "GET",
    path: `${base}/sites/site-1/summary`, actor: owner });
  assert.equal(r.status, 200);
  r = await handle({ method: "POST", path: `${base}/events`,
    actor: guest, body: { siteId: "site-1", eventId: "ev-x",
      eventKind: "page_view", pageRef: "/home",
      languageLabel: "bn", deviceLabel: "mobile",
      visitorKey: key(9) } });
  assert.equal(r.status, 403);
  assert.equal(r.body.error.code, "CONSENT_REQUIRED");
  assert.ok(r.body.error.messages.bn.length > 0);
  assert.ok(r.body.error.messages.en.length > 0);
  r = await handle({ method: "GET", path: `${base}/screen`,
    actor: owner, query: { siteId: "site-1", locale: "en" } });
  assert.equal(r.body.screen.languageToggle.count, 1);
  r = await handle({ method: "GET", path: "/nope", actor: owner });
  assert.equal(r.status, 404);
});

test("প্রতিটি ত্রুটির বাংলা ও ইংরেজি বার্তা আছে", () => {
  for (const code of ["VALIDATION", "FORBIDDEN", "NOT_FOUND",
    "CONSENT_REQUIRED", "AGE_NOT_ADULT", "COLLECTION_UNAVAILABLE",
    "MODULE_DISABLED", "PII_NOT_ALLOWED", "BOT_EVENT"]) {
    const m = errorMessages(code);
    assert.ok(m.bn.length > 0 && m.en.length > 0, code);
  }
});
