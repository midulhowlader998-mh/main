import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { SiteAnalyticsService } from "../service.js";
import { createSiteAnalyticsRoutes } from "../routes.js";

const owner = { tenantId: "t1", actorId: "owner-1", role: "member" };
const guest = { tenantId: "t1", actorId: "guest-1", role: "member" };
const owner2 = { tenantId: "t2", actorId: "owner-1", role: "member" };
const guest2 = { tenantId: "t2", actorId: "guest-1", role: "member" };
const ownershipPort = async ({ actorId }) =>
  ({ verified: true, ownerId: actorId,
     verificationRef: `own:${actorId}` });
const collectionPort = async () =>
  ({ verified: true, sourceRef: "src:1", dayLabel: "day-1",
     automated: false });
const key = (n) => `visitor-key-${String(n).padStart(4, "0")}-abcdef`;
const rejects = async (fn, code) => {
  try { await fn(); assert.fail(`expected ${code}`); }
  catch (e) { assert.equal(e.code, code, e.message); }
};
async function seeded(opts = {}) {
  const svc = new SiteAnalyticsService(
    { siteOwnershipPort: ownershipPort, collectionPort, ...opts });
  await svc.registerSite(owner,
    { siteId: "site-1", nameBn: "এক", nameEn: "One" });
  return svc;
}
async function visit(svc, actor, n, eventId) {
  svc.grantConsent(actor, "site-1",
    { visitorKey: key(n), ageBand: "adult" });
  return svc.recordEvent(actor, { siteId: "site-1", eventId,
    eventKind: "page_view", pageRef: "/home",
    languageLabel: "bn", deviceLabel: "mobile",
    visitorKey: key(n) });
}

test("অন্য ভাড়াটের সাইট সব পথে NOT_FOUND, অস্তিত্ব ফাঁস নয়", async () => {
  const svc = await seeded();
  for (const fn of [
    () => svc.getSite(owner2, "site-1"),
    () => svc.summary(owner2, "site-1"),
    () => svc.pages(owner2, "site-1"),
    () => svc.exportReport(owner2, "site-1"),
    () => svc.auditLog(owner2, "site-1"),
    () => svc.stats(owner2, "site-1"),
    () => svc.eraseSiteData(owner2, "site-1"),
    () => svc.listMembers(owner2, "site-1"),
  ]) assert.throws(fn, (e) => e.code === "NOT_FOUND");
  await rejects(() => visit(svc, guest2, 1, "ev-1"), "NOT_FOUND");
  assert.equal(svc.listSites(owner2).sites.length, 0);
});

test("audit/stats নিজের ভাড়াটের সারিতেই ছাঁকা, অন্যের গণনায় নিজের সারি নয়", async () => {
  const svc = await seeded();
  await svc.registerSite(owner2,
    { siteId: "site-1", nameBn: "দুই", nameEn: "Two" });
  svc.createGoal(owner, "site-1", { goalId: "g1",
    nameBn: "লক্ষ্য", nameEn: "Goal", eventKind: "signup" });
  svc.exportReport(owner, "site-1");
  const mine = svc.auditLog(owner, "site-1");
  const theirs = svc.auditLog(owner2, "site-1");
  assert.ok(mine.rows.every((r) => r.tenantId === "t1"));
  assert.ok(theirs.rows.every((r) => r.tenantId === "t2"));
  assert.equal(theirs.rowCount, 1); // শুধু নিজের নিবন্ধন
  assert.ok(mine.rowCount > theirs.rowCount);
  assert.equal(svc.stats(owner2, "site-1").auditRows, 1);
  assert.equal(svc.stats(owner2, "site-1").goalCount, 0);
  assert.equal(svc.stats(owner2, "site-1").exportCount, 0);
  assert.equal(svc.stats(owner, "site-1").exportCount, 1);
});

test("কর্মী-দাবি staffGrant ছাড়া denied; বাঁধা থাকলেও সদস্যপদ ছাড়া নয়", async () => {
  const svc = await seeded();
  for (const role of ["staff", "super_admin", "qa", "verifier"]) {
    const staff = { tenantId: "t1", actorId: "owner-1", role };
    assert.throws(() => svc.summary(staff, "site-1"),
      (e) => e.code === "FORBIDDEN", role);
    const bound = { ...staff, staffGrant: true };
    assert.equal(svc.summary(bound, "site-1").dataStatus, "empty");
    const boundOutsider = { tenantId: "t1",
      actorId: "staff-9", role, staffGrant: true };
    assert.throws(() => svc.summary(boundOutsider, "site-1"),
      (e) => e.code === "NOT_FOUND", role);
  }
});

test("দেহে ভূমিকা/গণনা/পরিচয় বসালে FORBIDDEN_FIELD", async () => {
  const svc = await seeded();
  for (const extra of [{ role: "owner" }, { staffGrant: true },
    { views: 9999 }, { visitorsCount: 9999 }, { ip: "1.2.3.4" },
    { email: "a@b.com" }, { phone: "01700000000" },
    { visitorHash: "x" }, { tenantId: "t2" },
    { consentStatus: "granted" }, { isBot: false }])
    await rejects(() => svc.recordEvent(guest,
      { siteId: "site-1", eventId: "ev-1",
        eventKind: "page_view", pageRef: "/home",
        languageLabel: "bn", deviceLabel: "mobile",
        visitorKey: key(1), ...extra }), "FORBIDDEN_FIELD");
});

test("কাঁচা IP/email/phone দর্শক-চাবি হিসেবে গৃহীত হয় না", async () => {
  const svc = await seeded();
  for (const visitorKey of ["someone@example.com",
    "+8801700000000", "192.168.0.1"])
    assert.throws(() => svc.grantConsent(guest, "site-1",
      { visitorKey, ageBand: "adult" }),
      (e) => e.code === "PII_NOT_ALLOWED", visitorKey);
});

test("pageRef-এ বাইরের লিংক বা প্রশ্ন-অংশ চলবে না", async () => {
  const svc = await seeded();
  svc.grantConsent(guest, "site-1",
    { visitorKey: key(1), ageBand: "adult" });
  for (const pageRef of ["https://evil.example/x",
    "/home?email=a@b.com", "/../secret", "home"])
    await rejects(() => svc.recordEvent(guest,
      { siteId: "site-1", eventId: "ev-1",
        eventKind: "page_view", pageRef, languageLabel: "bn",
        deviceLabel: "mobile", visitorKey: key(1) }),
      "VALIDATION");
});

test("ভুয়া ঘটনা: সংগ্রহ-উৎস অস্বীকার করলে গণনায় ঢোকে না", async () => {
  const svc = await seeded({
    collectionPort: async () => ({ verified: false }) });
  svc.grantConsent(guest, "site-1",
    { visitorKey: key(1), ageBand: "adult" });
  await rejects(() => svc.recordEvent(guest,
    { siteId: "site-1", eventId: "ev-1", eventKind: "page_view",
      pageRef: "/home", languageLabel: "bn",
      deviceLabel: "mobile", visitorKey: key(1) }),
    "COLLECTION_UNAVAILABLE");
  const failing = await seeded({
    collectionPort: async () => { throw new Error("down"); } });
  failing.grantConsent(guest, "site-1",
    { visitorKey: key(1), ageBand: "adult" });
  await rejects(() => failing.recordEvent(guest,
    { siteId: "site-1", eventId: "ev-1", eventKind: "page_view",
      pageRef: "/home", languageLabel: "bn",
      deviceLabel: "mobile", visitorKey: key(1) }),
    "COLLECTION_UNAVAILABLE");
});

test("কিল-সুইচে নতুন সংগ্রহ/সেটিং বন্ধ, প্রত্যাহার ও মোছা চলে", async () => {
  const svc = await seeded();
  for (let n = 1; n <= 5; n += 1) await visit(svc, guest, n, `ev-${n}`);
  const frozen = new SiteAnalyticsService(
    { siteOwnershipPort: ownershipPort, collectionPort,
      writesEnabled: false });
  await rejects(() => frozen.registerSite(owner,
    { siteId: "site-9", nameBn: "x", nameEn: "x" }),
    "MODULE_DISABLED");
  // একই সেবায় সুইচ বন্ধ করে যাচাই
  svc.writesEnabled = false;
  await rejects(() => visit(svc, guest, 6, "ev-6"),
    "MODULE_DISABLED");
  assert.throws(() => svc.createGoal(owner, "site-1",
    { goalId: "g1", nameBn: "x", nameEn: "x",
      eventKind: "signup" }), (e) => e.code === "MODULE_DISABLED");
  assert.equal(svc.withdrawConsent(guest, "site-1",
    { visitorKey: key(1) }).collectionStopped, true);
  assert.equal(svc.deleteVisitorData(guest, "site-1",
    { visitorKey: key(2) }).removedEvents, 1);
  assert.ok(svc.eraseSiteData(owner, "site-1").removedEvents >= 3);
  assert.equal(svc.summary(owner, "site-1").views, 0);
});

test("শেষ মালিক সরানো যায় না; অসদস্য সদস্য-তালিকা দেখে না", async () => {
  const svc = await seeded();
  assert.throws(() => svc.removeMember(owner, "site-1", "owner-1"),
    (e) => e.code === "LAST_OWNER");
  assert.throws(() => svc.listMembers(guest, "site-1"),
    (e) => e.code === "NOT_FOUND");
});

test("পথ স্তরেও অন্য ভাড়াটে NOT_FOUND ও কর্মী denied", async () => {
  const svc = await seeded();
  const handle = createSiteAnalyticsRoutes(svc);
  const base = "/api/platform/site-analytics";
  let r = await handle({ method: "GET",
    path: `${base}/sites/site-1/export`, actor: owner2 });
  assert.equal(r.status, 404);
  r = await handle({ method: "GET",
    path: `${base}/sites/site-1/summary`,
    actor: { tenantId: "t1", actorId: "owner-1",
      role: "super_admin" } });
  assert.equal(r.status, 403);
  r = await handle({ method: "POST", path: `${base}/events`,
    actor: guest, body: { siteId: "site-1", eventId: "ev-1",
      eventKind: "page_view", pageRef: "/home",
      languageLabel: "bn", deviceLabel: "mobile",
      visitorKey: key(1), views: 100000 } });
  assert.equal(r.body.error.code, "FORBIDDEN_FIELD");
});

test("মাইগ্রেশন: ৮ টেবিলে RLS ENABLE+FORCE+নীতি, তারিখ/সময় কলাম নেই", () => {
  const sql = readFileSync(new URL(
    "../migrations/0001_site_analytics.sql", import.meta.url),
    "utf8");
  assert.equal((sql.match(/CREATE TABLE/g) ?? []).length, 8);
  assert.equal((sql.match(/ENABLE ROW LEVEL SECURITY/g) ?? [])
    .length, 8);
  assert.equal((sql.match(/FORCE ROW LEVEL SECURITY/g) ?? [])
    .length, 8);
  assert.equal((sql.match(/CREATE POLICY/g) ?? []).length, 8);
  const ddl = sql.split("\n")
    .filter((l) => !l.trimStart().startsWith("--")).join("\n");
  assert.ok(!/timestamp|created_at|updated_at/i.test(ddl));
  assert.ok(!/\bip_address\b|\bemail\b|\bphone\b/i.test(ddl));
  const down = readFileSync(new URL(
    "../migrations/0001_site_analytics.down.sql", import.meta.url),
    "utf8");
  assert.equal((down.match(/DROP TABLE/g) ?? []).length, 8);
});
