import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DeveloperAnalyticsService, ANALYTICS_SOURCES,
  ANALYTICS_METRICS, ANALYTICS_ROLES, SMALL_GROUP_K,
  DEVELOPER_ANALYTICS_ROUTES, analyticsScreen,
  createDeveloperAnalyticsRoutes, errorMessages } from "../index.js";

const NOW = Date.UTC(2026, 11, 22, 12);
const dev = { tenantId: "t1", actorId: "dev1", role: "developer" };
const dev2 = { tenantId: "t1", actorId: "dev2", role: "developer" };
const system = { tenantId: "t1", actorId: "sys1", role: "system" };
const reviewer = { tenantId: "t1", actorId: "rev1",
  role: "analytics_reviewer" };
const admin = { tenantId: "t1", actorId: "root1", role: "super_admin" };
let n = 0;
const ev = (over = {}) => ({ eventRef: `ev-${++n}`,
  developerActorId: "dev1", appSlug: "school-app", source: "usage",
  metric: "api_calls", occurredOn: "2026-12-20", subjectRef: "subj-1",
  ...over });
const svc = (opts = {}) =>
  new DeveloperAnalyticsService({ now: () => NOW, ...opts });
const seed = (s, count, over = {}) => {
  for (let i = 1; i <= count; i++)
    s.recordEvent(system, ev({ subjectRef: `subj-${i}`, ...over }));
};
const range = { from: "2026-12-18", to: "2026-12-22" };
const bySource = (o, source) => o.sources.find((x) => x.source === source);

test("গণনা বাঁধা: ৩ উৎস, মাপকাঠি, ৪ ভূমিকা, k=৫, ৯ পথ", () => {
  assert.deepEqual([...ANALYTICS_SOURCES], ["usage", "install", "revenue"]);
  assert.equal(Object.values(ANALYTICS_METRICS).flat().length, 7);
  assert.equal(ANALYTICS_ROLES.length, 4);
  assert.equal(SMALL_GROUP_K, 5);
  assert.equal(DEVELOPER_ANALYTICS_ROUTES.length, 9);
  assert.equal(new Set(DEVELOPER_ANALYTICS_ROUTES).size, 9);
});

test("পোর্ট অসংযুক্ত ও খাতা খালি: unavailable, সংখ্যা null, শূন্য নয়", () => {
  const o = svc().overview(dev, range);
  for (const s of o.sources) {
    assert.equal(s.state, "unavailable");
    assert.equal(s.eventCount, null);
    assert.equal(s.distinctSubjects, null);
    assert.equal(s.series, null);
    assert.equal(s.sourceBound, false);
  }
  const screen = analyticsScreen(o, "bn");
  assert.equal(screen.languageToggle.count, 1);
  assert.equal(screen.layout, "mobile-first");
  assert.ok(screen.emptyLabel);
  assert.ok(screen.cards.every((c) => c.eventCount === null
    && c.bars === null && c.canSync === false));
  assert.match(screen.cards[0].stateLabel, /যুক্ত নয়/);
  assert.match(analyticsScreen(o, "en").cards[0].stateLabel,
    /not connected/);
});

test("পোর্ট যুক্ত কিন্তু ভুক্তি নেই: আসল শূন্য ও শূন্যের সারি", () => {
  const s = svc({ sourcePorts: { usage: async () => ({ events: [] }) } });
  const o = s.overview(dev, range);
  const usage = bySource(o, "usage");
  assert.equal(usage.state, "empty");
  assert.equal(usage.eventCount, 0);
  assert.equal(usage.distinctSubjects, 0);
  assert.equal(usage.series.length, 5);
  assert.ok(usage.series.every((d) => d.eventCount === 0));
  assert.equal(bySource(o, "install").state, "unavailable");
});

test("খাতা গুনে হিসাব: ব্যবহার, ইনস্টল, আয় ও মুদ্রা আলাদা", () => {
  const s = svc();
  seed(s, 6);
  seed(s, 6, { source: "install", metric: "installs" });
  seed(s, 6, { source: "revenue", metric: "sales",
    amountMinor: 1000, currency: "BDT" });
  s.recordEvent(system, ev({ source: "revenue", metric: "refunds",
    amountMinor: 200, currency: "BDT", subjectRef: "subj-1" }));
  s.recordEvent(system, ev({ source: "revenue", metric: "sales",
    amountMinor: 500, currency: "USD", subjectRef: "subj-2" }));
  const o = s.overview(dev, range);
  assert.equal(bySource(o, "usage").eventCount, 6);
  assert.equal(bySource(o, "usage").distinctSubjects, 6);
  assert.deepEqual(bySource(o, "install").byMetric, { installs: 6 });
  const revenue = bySource(o, "revenue");
  assert.equal(revenue.eventCount, 8);
  assert.deepEqual(revenue.revenueByCurrency.BDT,
    { salesMinor: 6000, refundsMinor: 200, netMinor: 5800 });
  assert.deepEqual(revenue.revenueByCurrency.USD,
    { salesMinor: 500, refundsMinor: 0, netMinor: 500 });
});

test("দ্বৈত ভুক্তি একবারই গোনা; ভিন্ন তথ্যে সংঘর্ষ", () => {
  const s = svc();
  const body = ev({ eventRef: "fixed-1" });
  assert.equal(s.recordEvent(system, body).duplicate, false);
  assert.equal(s.recordEvent(system, body).duplicate, true);
  assert.equal(bySource(s.overview(dev, range), "usage").eventCount, 1);
  assert.throws(() => s.recordEvent(system,
    { ...body, metric: "app_opens" }), (e) => e.code === "EVENT_CONFLICT");
});

test("তারিখ-পরিসর ছাঁকনি: বাইরের ভুক্তি গোনায় নয়", () => {
  const s = svc();
  seed(s, 5, { occurredOn: "2026-12-10" });
  seed(s, 6, { occurredOn: "2026-12-21" });
  assert.equal(bySource(s.overview(dev, range), "usage").eventCount, 6);
  const wide = s.overview(dev, { from: "2026-12-01", to: "2026-12-22" });
  assert.equal(bySource(wide, "usage").eventCount, 11);
  assert.equal(bySource(wide, "usage").series.length, 22);
  const def = s.overview(dev, {});
  assert.equal(def.range.days, 30);
  assert.equal(def.range.to, "2026-12-22");
});

test("ভুল পরিসর প্রত্যাখ্যান: উল্টো, ভবিষ্যৎ, অতিবড়, ভাঙা আকার", () => {
  const s = svc();
  for (const q of [{ from: "2026-12-22", to: "2026-12-18" },
    { from: "2026-12-20", to: "2026-12-23" },
    { from: "2025-01-01", to: "2026-12-22" },
    { from: "20-12-2026", to: "2026-12-22" },
    { from: "2026-02-30", to: "2026-12-22" }])
    assert.throws(() => s.overview(dev, q),
      (e) => ["INVALID_RANGE", "RANGE_TOO_LARGE"].includes(e.code),
      JSON.stringify(q));
});

test("অ্যাপ ছাঁকনি ও তালিকা আসল ভুক্তি থেকে", () => {
  const s = svc();
  seed(s, 5);
  seed(s, 5, { appSlug: "exam-app", source: "install",
    metric: "installs" });
  assert.deepEqual(s.listApps(dev).apps.map((a) => a.slug),
    ["exam-app", "school-app"]);
  const app = s.appOverview(dev, "exam-app", range);
  assert.equal(bySource(app, "install").eventCount, 5);
  assert.equal(bySource(app, "usage").state, "unavailable");
  assert.equal(s.overview(dev, { ...range, appSlug: "school-app" })
    .appSlug, "school-app");
});

test("ভাঙনে ছোট-দল দমন ও পরিপূরক দমন (বিয়োগে বের হয় না)", () => {
  const s = svc();
  const dim = (value) => ({ dimension: { name: "country", value } });
  seed(s, 6, { source: "install", metric: "installs", ...dim("bd") });
  seed(s, 3, { source: "install", metric: "installs", ...dim("in") });
  seed(s, 7, { source: "install", metric: "installs", ...dim("us") });
  const b = s.breakdown(dev, { ...range, source: "install",
    dimension: "country" });
  const g = Object.fromEntries(b.groups.map((x) => [x.value, x]));
  assert.equal(g.in.suppressed, true);
  assert.equal(g.in.eventCount, null);
  assert.equal(g.bd.suppressed, true); // পরিপূরক: সবচেয়ে ছোট দেখানো ঘর
  assert.equal(g.bd.complementary, true);
  assert.equal(g.us.eventCount, 7);
  assert.equal(b.total.eventCount, 16);
});

test("দিনের সারিতে ছোট-দল দমন ও পরিপূরক দমন", () => {
  const s = svc();
  seed(s, 3, { source: "install", metric: "installs",
    occurredOn: "2026-12-20" });
  seed(s, 6, { source: "install", metric: "installs",
    occurredOn: "2026-12-21" });
  seed(s, 7, { source: "install", metric: "installs",
    occurredOn: "2026-12-22" });
  const install = bySource(s.overview(dev,
    { from: "2026-12-20", to: "2026-12-22" }), "install");
  assert.deepEqual(install.series.map((d) => d.eventCount),
    [null, null, 7]);
  assert.equal(install.eventCount, 16);
  const screen = analyticsScreen(s.overview(dev,
    { from: "2026-12-20", to: "2026-12-22" }), "en");
  const bars = screen.cards.find((c) => c.source === "install").bars;
  assert.deepEqual(bars.map((b) => b.heightPercent), [null, null, 100]);
});

test("মোটে স্বতন্ত্র বিষয় ১–৪ হলে সেই সংখ্যা লুকানো", () => {
  const s = svc();
  seed(s, 3, { source: "install", metric: "installs" });
  const install = bySource(s.overview(dev, range), "install");
  assert.equal(install.eventCount, 3);
  assert.equal(install.distinctSubjects, null);
  assert.equal(install.distinctSuppressed, true);
});

test("সমন্বয়: পোর্ট অসংযুক্তে সৎ ৫০৩, ভুয়া সংখ্যা নয়", async () => {
  const s = svc();
  await assert.rejects(() => s.syncSource(dev, "usage", range),
    (e) => e.code === "SOURCE_UNBOUND" && e.status === 503);
  assert.equal(bySource(s.overview(dev, range), "usage").state,
    "unavailable");
  assert.equal(s.auditTrail(reviewer).audit.at(-1).outcome,
    "source_unbound");
});

test("সমন্বয়: পোর্টের ভুক্তি গুনে হিসাব, দ্বৈত বাদ", async () => {
  const rows = Array.from({ length: 6 }, (_, i) => ev({
    eventRef: `port-${i}`, subjectRef: `subj-${i + 1}` }));
  const s = svc({ sourcePorts: { usage: async () => ({ events: rows }) } });
  assert.deepEqual(await s.syncSource(dev, "usage", range),
    { source: "usage", range: { ...range, days: 5 },
      accepted: 6, duplicates: 0 });
  const again = await s.syncSource(dev, "usage", range);
  assert.deepEqual([again.accepted, again.duplicates], [0, 6]);
  assert.equal(bySource(s.overview(dev, range), "usage").eventCount, 6);
});

test("সমন্বয়: একটি ভুল ভুক্তিতে পুরোটা বাতিল, আংশিক লেখা নয়", async () => {
  const rows = [ev({ eventRef: "ok-1" }),
    ev({ eventRef: "bad-1", metric: "installs" })];
  const s = svc({ sourcePorts: { usage: async () => ({ events: rows }) } });
  await assert.rejects(() => s.syncSource(dev, "usage", range),
    (e) => e.code === "SOURCE_INVALID");
  assert.equal(s.stats(admin).events, 0);
});

test("রপ্তানি JSON/CSV: শুধু সারাংশ, বিষয় বা ভুক্তি-সারি নয়", () => {
  const s = svc();
  seed(s, 6, { source: "revenue", metric: "sales",
    amountMinor: 1000, currency: "BDT" });
  const json = s.exportSummary(dev, { ...range, format: "json" });
  assert.equal(json.contentType, "application/json");
  assert.ok(!json.content.includes("subj-"));
  assert.ok(!json.content.includes("eventRef"));
  const parsed = JSON.parse(json.content);
  assert.equal(parsed.sources.find((x) => x.source === "usage").state,
    "unavailable");
  assert.equal(parsed.sources.find((x) => x.source === "usage")
    .eventCount, null);
  const csv = s.exportSummary(dev, { ...range, format: "csv" });
  assert.match(csv.content, /^source,state,event_count/);
  assert.match(csv.content, /usage,unavailable,,,,/);
  assert.match(csv.content, /revenue,ready,6,6,sales,6,BDT,6000,0,6000/);
  assert.ok(!csv.content.includes("subj-"));
  assert.throws(() => s.exportSummary(dev, { format: "xml" }),
    (e) => e.code === "VALIDATION");
});

test("রপ্তানি ও সমন্বয়ের হার-সীমা", async () => {
  const s = svc({ maxExportsPerWindow: 2, maxSyncsPerWindow: 1,
    sourcePorts: { usage: async () => ({ events: [] }) } });
  s.exportSummary(dev, range); s.exportSummary(dev, range);
  assert.throws(() => s.exportSummary(dev, range),
    (e) => e.code === "RATE_LIMITED" && e.status === 429);
  await s.syncSource(dev, "usage", range);
  await assert.rejects(() => s.syncSource(dev, "usage", range),
    (e) => e.code === "RATE_LIMITED");
});

test("পর্দা বাংলা/ইংরেজি একই তথ্য, একটিমাত্র বদল", () => {
  const s = svc();
  seed(s, 6);
  const o = s.overview(dev, range);
  const bn = analyticsScreen(o, "bn"), en = analyticsScreen(o, "en");
  assert.equal(bn.headline, "ডেভেলপার বিশ্লেষণ");
  assert.equal(en.headline, "Developer analytics");
  assert.equal(bn.cards[0].eventCount, en.cards[0].eventCount);
  assert.equal(bn.languageToggle.selected, "bn");
  assert.equal(en.languageToggle.selected, "en");
  assert.match(bn.smallGroupLabel, /৫/);
  assert.match(en.smallGroupLabel, /5/);
});

test("পথ-কারখানা পুরো প্রবাহ ও ত্রুটির আকার", async () => {
  const s = svc();
  const handle = createDeveloperAnalyticsRoutes(s);
  const made = await handle({ method: "POST",
    path: "/api/system/developer/analytics/events", actor: system,
    body: ev({ eventRef: "route-1" }) });
  assert.equal(made.status, 201);
  const over = await handle({ method: "GET",
    path: "/api/developer/analytics/overview", actor: dev,
    query: { ...range, locale: "en" } });
  assert.equal(over.status, 200);
  assert.equal(over.body.screen.locale, "en");
  assert.equal(over.body.screen.languageToggle.count, 1);
  const sync = await handle({ method: "POST",
    path: "/api/developer/analytics/sync/install", actor: dev,
    query: range });
  assert.equal(sync.status, 503);
  assert.equal(sync.body.error.code, "SOURCE_UNBOUND");
  assert.ok(sync.body.error.messages.bn && sync.body.error.messages.en);
  assert.equal((await handle({ method: "DELETE",
    path: "/api/developer/analytics/overview", actor: dev })).status, 405);
  assert.equal((await handle({ method: "GET",
    path: "/api/developer/analytics/apps/%E0%A4%A", actor: dev })).status,
    400); // ভাঙা শতাংশ-লেখা: ৫০০ নয়, যাচাই-ত্রুটি
  assert.equal((await handle({ method: "GET", path: "/nope",
    actor: dev })).status, 404);
});

test("লেখা বন্ধ: ভুক্তি ও সমন্বয় আটকায়, পড়া ও রপ্তানি চলে", async () => {
  const s = svc({ writesEnabled: false,
    sourcePorts: { usage: async () => ({ events: [] }) } });
  assert.throws(() => s.recordEvent(system, ev()),
    (e) => e.code === "MODULE_DISABLED" && e.status === 503);
  await assert.rejects(() => s.syncSource(dev, "usage", range),
    (e) => e.code === "MODULE_DISABLED");
  assert.equal(s.overview(dev, range).sources.length, 3);
  assert.ok(s.exportSummary(dev, range).content);
});

test("পরিসংখ্যানে ০/০/০ ও পোর্টের সৎ অবস্থা; অডিট শৃঙ্খল নয়", () => {
  const s = svc({ sourcePorts: { install: async () => ({ events: [] }) } });
  seed(s, 2);
  const stats = s.stats(admin);
  assert.deepEqual([stats.customers, stats.revenue, stats.pilot], [0, 0, 0]);
  assert.deepEqual(stats.sourceBound,
    { usage: false, install: true, revenue: false });
  assert.equal(stats.bySource.usage, 2);
  const audit = s.auditTrail(reviewer);
  assert.equal(audit.auditChain, false);
  assert.equal(audit.total, 2);
});

test("মাইগ্রেশন পাঠে: ৩ টেবিলে বাধ্যতামূলক RLS, down, মোটের কলাম নেই", () => {
  const sql = readFileSync(new URL(
    "../migrations/0001_developer_analytics.sql", import.meta.url), "utf8");
  const down = readFileSync(new URL(
    "../migrations/0001_developer_analytics.down.sql",
    import.meta.url), "utf8");
  for (const t of ["developer_analytics_events",
    "developer_analytics_syncs", "developer_analytics_audit"]) {
    assert.ok(sql.includes(`CREATE TABLE ${t}`), t);
    assert.ok(sql.includes(`ALTER TABLE ${t} FORCE ROW LEVEL SECURITY`), t);
    assert.ok(down.includes(`DROP TABLE IF EXISTS ${t}`), t);
  }
  assert.match(sql, /NOT applied to any live database/);
  assert.ok(!/\b(total|average|percentage|growth)\b/i.test(
    sql.replace(/--[^\n]*/g, "")));
  assert.ok(!/email|phone|ip_address/.test(sql.replace(/--[^\n]*/g, "")));
});

test("ত্রুটি-বার্তা দুই ভাষাতেই", () => {
  for (const code of ["VALIDATION", "FORBIDDEN", "SOURCE_UNBOUND",
    "INVALID_RANGE", "MODULE_DISABLED"]) {
    const m = errorMessages(code);
    assert.ok(m.bn && m.en && m.bn !== m.en, code);
  }
});
