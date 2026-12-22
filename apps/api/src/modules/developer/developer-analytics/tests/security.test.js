import { test } from "node:test";
import assert from "node:assert/strict";
import { DeveloperAnalyticsService,
  createDeveloperAnalyticsRoutes } from "../index.js";

const NOW = Date.UTC(2026, 11, 22, 12);
const dev = { tenantId: "t1", actorId: "dev1", role: "developer" };
const dev2 = { tenantId: "t1", actorId: "dev2", role: "developer" };
const otherTenantDev = { tenantId: "t2", actorId: "dev1",
  role: "developer" };
const system = { tenantId: "t1", actorId: "sys1", role: "system" };
const system2 = { tenantId: "t2", actorId: "sys2", role: "system" };
const reviewer = { tenantId: "t1", actorId: "rev1",
  role: "analytics_reviewer" };
const admin = { tenantId: "t1", actorId: "root1", role: "super_admin" };
let n = 0;
const ev = (over = {}) => ({ eventRef: `sec-${++n}`,
  developerActorId: "dev1", appSlug: "school-app", source: "usage",
  metric: "api_calls", occurredOn: "2026-12-20", subjectRef: "subj-1",
  ...over });
const svc = (opts = {}) =>
  new DeveloperAnalyticsService({ now: () => NOW, ...opts });
const range = { from: "2026-12-18", to: "2026-12-22" };
const seed = (s, count, over = {}, actor = system) => {
  for (let i = 1; i <= count; i++)
    s.recordEvent(actor, ev({ subjectRef: `subj-${i}`, ...over }));
};

test("নিজের সংখ্যা ফোলানো যায় না: শুধু system ভুক্তি লেখে", () => {
  const s = svc();
  for (const actor of [dev, dev2, reviewer, admin,
    { tenantId: "t1", actorId: "m1", role: "member" },
    { role: "visitor" }, null])
    assert.throws(() => s.recordEvent(actor, ev()),
      (e) => e.code === "FORBIDDEN", JSON.stringify(actor));
  assert.equal(s.stats(admin).events, 0);
});

test("মোট/পরিচয়/ব্যক্তিগত ক্ষেত্র দেহে ঢোকালে প্রত্যাখ্যান", () => {
  const s = svc();
  for (const field of ["total", "count", "average", "growth",
    "distinctSubjects", "tenantId", "actorId", "role", "isAdmin",
    "email", "name", "phone", "ip", "customerId", "state"])
    assert.throws(() => s.recordEvent(system, ev({ [field]: 1 })),
      (e) => e.code === "FORBIDDEN_FIELD", field);
  assert.equal(s.stats(admin).events, 0);
});

test("জিজ্ঞাসায় ভাড়াটে/মোট দাবি প্রত্যাখ্যান", () => {
  const s = svc();
  for (const q of [{ tenantId: "t2" }, { total: "9" },
    { role: "super_admin" }])
    assert.throws(() => s.overview(dev, { ...range, ...q }),
      (e) => e.code === "FORBIDDEN_FIELD", JSON.stringify(q));
});

test("ভাড়াটে বিচ্ছিন্নতা: একই অভিনেতা-চিহ্ন, অন্য ভাড়াটে শূন্য নয়, অনুপলব্ধ", () => {
  const s = svc();
  seed(s, 6);
  const other = s.overview(otherTenantDev, range);
  assert.ok(other.sources.every((x) => x.state === "unavailable"
    && x.eventCount === null));
  assert.deepEqual(s.listApps(otherTenantDev).apps, []);
  seed(s, 6, {}, system2);
  assert.equal(s.overview(otherTenantDev, range).sources[0].eventCount, 6);
  assert.equal(s.overview(dev, range).sources[0].eventCount, 6);
});

test("মালিক বিচ্ছিন্নতা: একই ভাড়াটের অন্য ডেভেলপার কিছু দেখেন না", () => {
  const s = svc();
  seed(s, 6, { source: "revenue", metric: "sales",
    amountMinor: 9000, currency: "BDT" });
  const o = s.overview(dev2, range);
  assert.ok(o.sources.every((x) => x.state === "unavailable"));
  const app = s.appOverview(dev2, "school-app", range);
  assert.ok(app.sources.every((x) => x.eventCount === null));
  assert.deepEqual(s.listApps(dev2).apps, []);
  const csv = s.exportSummary(dev2, { ...range, format: "csv" });
  assert.ok(!csv.content.includes("9000"));
  assert.ok(!csv.content.includes("school-app"));
});

test("পর্যালোচক শুধু অডিট, সুপার-অ্যাডমিন অডিট+পরিসংখ্যান; বিশ্লেষণ নয়", () => {
  const s = svc();
  seed(s, 2);
  for (const actor of [reviewer, admin, system]) {
    assert.throws(() => s.overview(actor, range),
      (e) => e.code === "FORBIDDEN");
    assert.throws(() => s.exportSummary(actor, range),
      (e) => e.code === "FORBIDDEN");
  }
  assert.throws(() => s.stats(reviewer), (e) => e.code === "FORBIDDEN");
  assert.throws(() => s.auditTrail(dev), (e) => e.code === "FORBIDDEN");
  assert.equal(s.auditTrail(admin).total, 8); // ২ ভুক্তি + ৬ বাতিল চেষ্টা
});

test("পোর্ট অন্য ডেভেলপার/উৎস/পরিসরের বাইরের ভুক্তি ঢোকাতে পারে না", async () => {
  const cases = [
    [ev({ developerActorId: "dev2" })],
    [ev({ source: "install", metric: "installs" })],
    [ev({ occurredOn: "2026-12-01" })],
    [ev({ occurredOn: "2026-12-23" })],
  ];
  for (const rows of cases) {
    const s = svc({ sourcePorts: { usage: async () => ({ events: rows }) } });
    await assert.rejects(() => s.syncSource(dev, "usage", range),
      (e) => e.code === "SOURCE_INVALID");
    assert.equal(s.stats(admin).events, 0);
  }
});

test("পোর্ট মোট পাঠালে বা ভেঙে পড়লে ভুয়া সাফল্য নয়", async () => {
  for (const port of [async () => ({ total: 100 }),
    async () => ({ events: [], total: 100 }),
    async () => { throw new Error("down"); },
    async () => null,
    async () => ({ events: "many" })]) {
    const s = svc({ sourcePorts: { usage: port } });
    await assert.rejects(() => s.syncSource(dev, "usage", range),
      (e) => e.code === "SOURCE_INVALID" && e.status === 502);
    assert.equal(s.stats(admin).events, 0);
  }
});

test("ভুক্তির আকার-বাধা: ভবিষ্যৎ, টাকা ভুল উৎসে, বিষয়হীন ইনস্টল", () => {
  const s = svc();
  const bad = [
    ev({ occurredOn: "2026-12-23" }),
    ev({ amountMinor: 100, currency: "BDT" }),
    ev({ source: "revenue", metric: "sales" }),
    ev({ source: "revenue", metric: "sales", amountMinor: -5,
      currency: "BDT" }),
    ev({ source: "revenue", metric: "sales", amountMinor: 10.5,
      currency: "BDT" }),
    ev({ source: "install", metric: "installs", subjectRef: undefined }),
    ev({ source: "install", metric: "api_calls" }),
    ev({ appSlug: "Bad Slug" }),
    ev({ dimension: { name: "email", value: "a@b" } }),
    ev({ dimension: { name: "country", value: "bd", extra: 1 } }),
    ev({ dimension: { name: "email", value: "bd" } }),
    ev({ dimension: { name: "customer", value: "bd" } }),
  ];
  for (const body of bad)
    assert.throws(() => s.recordEvent(system, body),
      (e) => e.code === "VALIDATION", JSON.stringify(body));
  assert.equal(s.stats(admin).events, 0);
});

test("একই চিহ্নে আয়ের অঙ্ক বদলে ফেলা যায় না", () => {
  const s = svc();
  const body = ev({ eventRef: "sale-1", source: "revenue",
    metric: "sales", amountMinor: 1000, currency: "BDT" });
  s.recordEvent(system, body);
  assert.throws(() => s.recordEvent(system,
    { ...body, amountMinor: 999999 }),
    (e) => e.code === "EVENT_CONFLICT");
  const revenue = s.overview(dev, range).sources
    .find((x) => x.source === "revenue");
  assert.equal(revenue.revenueByCurrency.BDT.netMinor, 1000);
});

test("বিষয়-চিহ্ন কোনো উত্তরে আসে না", () => {
  const s = svc();
  seed(s, 6, { dimension: { name: "country", value: "bd" } });
  const outputs = JSON.stringify([
    s.overview(dev, range), s.listApps(dev),
    s.breakdown(dev, { ...range, source: "usage", dimension: "country" }),
    s.exportSummary(dev, range), s.stats(admin), s.auditTrail(admin)]);
  assert.ok(!outputs.includes("subj-"));
  assert.ok(!outputs.includes("subjectHash"));
});

test("ছোট দল রপ্তানিতেও লুকানো; অনুপলব্ধ শূন্য সাজে না", () => {
  const s = svc();
  seed(s, 3, { source: "install", metric: "installs" });
  const parsed = JSON.parse(s.exportSummary(dev, range).content);
  const install = parsed.sources.find((x) => x.source === "install");
  assert.equal(install.distinctSubjects, null);
  const usage = parsed.sources.find((x) => x.source === "usage");
  assert.deepEqual([usage.state, usage.eventCount],
    ["unavailable", null]);
});

test("পথ-স্তরে দেহের ভূমিকা-দাবি কাজ করে না", async () => {
  const s = svc();
  const handle = createDeveloperAnalyticsRoutes(s);
  const res = await handle({ method: "POST",
    path: "/api/system/developer/analytics/events", actor: dev,
    body: { ...ev(), role: "system" } });
  assert.equal(res.status, 400);
  assert.equal(res.body.error.code, "FORBIDDEN_FIELD");
  const res2 = await handle({ method: "POST",
    path: "/api/system/developer/analytics/events", actor: dev,
    body: ev() });
  assert.equal(res2.status, 403);
  assert.equal(s.stats(admin).events, 0);
});

test("অজানা উৎস/ভাঙন প্রত্যাখ্যান, অস্তিত্ব ফাঁস নয়", async () => {
  const s = svc();
  seed(s, 6);
  await assert.rejects(() => s.syncSource(dev, "ads", range),
    (e) => e.code === "VALIDATION");
  assert.throws(() => s.breakdown(dev, { ...range, source: "usage" }),
    (e) => e.code === "VALIDATION");
  assert.throws(() => s.overview(dev, { ...range, source: "ads" }),
    (e) => e.code === "VALIDATION");
  const unknown = s.breakdown(dev2, { ...range, source: "usage",
    dimension: "country" });
  assert.deepEqual([unknown.state, unknown.groups],
    ["unavailable", null]);
});

test("একটিমাত্র ছোট দল: ভাঙনের মোটও লুকানো, বিয়োগে বের হয় না", () => {
  const s = svc();
  seed(s, 3, { source: "install", metric: "installs",
    dimension: { name: "country", value: "in" } });
  const b = s.breakdown(dev, { ...range, source: "install",
    dimension: "country" });
  assert.equal(b.groups[0].suppressed, true);
  assert.equal(b.total.suppressed, true);
  assert.equal(b.total.eventCount, null);
});

test("একদিনেই ছোট দল: সারির সব ঘর লুকানো, দিন চেনা যায় না", () => {
  const s = svc();
  seed(s, 3, { source: "install", metric: "installs" });
  const install = s.overview(dev, range).sources
    .find((x) => x.source === "install");
  assert.ok(install.series.every((d) => d.suppressed
    && d.eventCount === null));
  assert.equal(install.eventCount, 3); // মালিকের নিজের মোট
});

test("সমন্বয়ের দেহে মোট পাঠালে পথ-স্তরেই প্রত্যাখ্যান", async () => {
  const s = svc({ sourcePorts: { usage: async () => ({ events: [] }) } });
  const handle = createDeveloperAnalyticsRoutes(s);
  const res = await handle({ method: "POST",
    path: "/api/developer/analytics/sync/usage", actor: dev,
    body: { total: 100 }, query: range });
  assert.equal(res.status, 400);
  assert.equal(res.body.error.code, "FORBIDDEN_FIELD");
});
