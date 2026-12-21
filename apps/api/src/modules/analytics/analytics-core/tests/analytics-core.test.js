import { test } from "node:test";
import assert from "node:assert/strict";
import { AnalyticsCoreService, createAnalyticsCoreRoutes } from "../index.js";

const svc = (opts = {}) => new AnalyticsCoreService({ today: () => "2026-12-21", ...opts });
const internal = { actorId: "svc-1", role: "internal_service", tenantId: "tenant-a" };
const admin = { actorId: "admin-1", role: "institution_admin", tenantId: "tenant-a" };
const teacher = { actorId: "t-1", role: "teacher", tenantId: "tenant-a", scopeId: "course-1" };
let seq = 0;
const ev = (over = {}) => ({ eventId: `e-${++seq}`, eventName: "enrollment_completed",
  subjectRef: "subj-1", scopeId: "course-1", day: "2026-12-20", ...over });
async function seed(s, n, over = {}, actor = internal) {
  for (let i = 1; i <= n; i++)
    await s.ingest(actor, ev({ subjectRef: `subj-${i}`, ...over }));
}

test("খালি প্রতিষ্ঠানে সব সংখ্যা সৎ শূন্য, হার বানানো নয়", async () => {
  const o = await svc().overview(admin);
  assert.equal(o.empty, true);
  for (const m of o.metrics) {
    if (m.key === "completion_rate") assert.equal(m.value, null);
    else assert.equal(m.value, 0, m.key);
    assert.equal(m.source, "recorded_events");
    assert.equal(m.definitionVersion, 1);
  }
});

test("জানা ঘটনা গণনা মেলে: ভর্তি ও সম্পন্ন আলাদা সংখ্যা", async () => {
  const s = svc();
  await seed(s, 10);
  await seed(s, 6, { eventName: "course_completed" });
  const o = await s.overview(admin);
  const by = Object.fromEntries(o.metrics.map((m) => [m.key, m]));
  assert.equal(by.enrollments.value, 10);
  assert.equal(by.completions.value, 6);
  assert.equal(by.completion_rate.value, 0.6);
  assert.equal(by.completion_rate.numerator, 6);
  assert.equal(by.completion_rate.denominator, 10);
});

test("একই ব্যক্তির দ্বৈত ঘটনা একবারই গণনা, দ্বৈত জমা সংখ্যা বাড়ায় না", async () => {
  const s = svc();
  const first = ev();
  assert.equal((await s.ingest(internal, first)).status, "recorded");
  assert.equal((await s.ingest(internal, first)).status, "duplicate");
  await seed(s, 5); // subj-1..5, subj-1 already present
  assert.equal((await s.metric(admin, "enrollments")).value, 5);
  await assert.rejects(s.ingest(internal, { ...first, day: "2026-12-19" }),
    (e) => e.code === "CONFLICT");
});

test("ছোট গোষ্ঠীর সংখ্যা লুকানো, শূন্য লুকানো নয়", async () => {
  const s = svc();
  await seed(s, 3);
  const m = await s.metric(admin, "enrollments");
  assert.equal(m.value, null); assert.equal(m.suppressed, true);
  assert.equal(m.distinctSubjects, null);
  assert.equal((await s.metric(admin, "completions")).value, 0);
  const rate = await s.metric(admin, "completion_rate");
  assert.equal(rate.value, null); assert.equal(rate.suppressed, true);
});

test("ভাগে ছোট গোষ্ঠী লুকালে বিয়োগে বের করা ঠেকাতে পরিপূরক লুকানো", async () => {
  const s = svc();
  await seed(s, 2, { dimensions: { category: "small-cat" } });
  for (let i = 10; i < 18; i++)
    await s.ingest(internal, ev({ subjectRef: `subj-${i}`, dimensions: { category: "big-cat" } }));
  for (let i = 20; i < 26; i++)
    await s.ingest(internal, ev({ subjectRef: `subj-${i}`, dimensions: { category: "mid-cat" } }));
  const m = await s.metric(admin, "enrollments", { dimension: "category" });
  const by = Object.fromEntries(m.breakdown.map((b) => [b.group, b]));
  assert.equal(by["small-cat"].suppressed, true);
  assert.equal(by["mid-cat"].suppressed, true); // complementary
  assert.equal(by["mid-cat"].complementary, true);
  assert.equal(by["big-cat"].value, 8);
});

test("অজানা ঘটনা গণনায় আসে না, ত্রুটি-তালিকায় থাকে", async () => {
  const s = svc();
  const r = await s.ingest(internal, ev({ eventName: "mystery_event" }));
  assert.deepEqual(r, { status: "quarantined", counted: false });
  assert.equal((await s.metric(admin, "enrollments")).value, 0);
  const dl = await s.deadLettersFor(admin);
  assert.equal(dl.items.length, 1);
  assert.equal(dl.items[0].eventName, "mystery_event");
});

test("শিক্ষক শুধু নিজের পরিধি দেখেন, বিক্রেতাও তাই", async () => {
  const s = svc();
  await seed(s, 6);
  for (let i = 20; i < 29; i++)
    await s.ingest(internal, ev({ subjectRef: `subj-${i}`, scopeId: "course-2" }));
  assert.equal((await s.metric(teacher, "enrollments")).value, 6);
  assert.equal((await s.metric(admin, "enrollments")).value, 15);
  const seller = { actorId: "s-1", role: "seller", tenantId: "tenant-a", scopeId: "store-1" };
  await seed(s, 7, { eventName: "order_completed", scopeId: "store-1" });
  await seed(s, 9, { eventName: "order_completed", scopeId: "store-2" });
  assert.equal((await s.metric(seller, "orders")).value, 7);
});

test("সংজ্ঞা বদল সংস্করণসহ, পুরোনো সংস্করণে পুরোনো অর্থ", async () => {
  const s = svc();
  await seed(s, 6, { eventName: "lesson_started" });
  const v2 = await s.defineMetric(admin, { key: "enrollments",
    eventName: "lesson_started", kind: "distinct_subjects",
    labelBn: "ভর্তি", labelEn: "Enrollments", expectedVersion: 1 });
  assert.equal(v2.version, 2);
  assert.equal((await s.metric(admin, "enrollments")).value, 6);
  assert.equal((await s.metric(admin, "enrollments", { definitionVersion: 1 })).value, 0);
  await assert.rejects(s.defineMetric(admin, { key: "enrollments",
    eventName: "lesson_started", kind: "events", labelBn: "ভর্তি",
    labelEn: "Enrollments", expectedVersion: 1 }), (e) => e.code === "CONFLICT");
  const defs = await s.listDefinitions(admin);
  assert.equal(defs.items.find((d) => d.key === "enrollments").history.length, 2);
});

test("দেরিতে আসা ঘটনা নিজের দিনে বসে, রোলআপ আবার চালালে একই ফল", async () => {
  const s = svc();
  await seed(s, 6, { day: "2026-12-20" });
  for (let i = 30; i < 35; i++)
    await s.ingest(internal, ev({ subjectRef: `late-${i}`, day: "2026-12-10" }));
  const a = await s.dailyRollup(admin);
  const b = await s.dailyRollup(admin);
  assert.deepEqual(a, b);
  assert.deepEqual(a.rows.map((r) => [r.day, r.distinctSubjects]),
    [["2026-12-10", 5], ["2026-12-20", 6]]);
});

test("রপ্তানির সংখ্যা পর্দার সঙ্গে মেলে, লুকানো সংখ্যা রপ্তানিতেও লুকানো", async () => {
  const s = svc();
  await seed(s, 3);
  const exp = await s.createExport(admin, { format: "csv" });
  assert.equal(exp.truncated, false);
  assert.equal(exp.totalMatching, exp.exported);
  const row = exp.rows.find((r) => r.metric === "enrollments");
  assert.equal(row.value, null); assert.equal(row.suppressed, true);
  assert.match(exp.content, /enrollments,1,,true,recorded_events/);
  const again = await s.getExport(admin, exp.exportId);
  assert.deepEqual(again.rows, exp.rows);
});

test("পথ দিয়ে পুরো প্রবাহ ও পর্দায় সৎ খালি অবস্থা দুই ভাষায়", async () => {
  const s = svc();
  const handle = createAnalyticsCoreRoutes(s);
  const empty = await handle({ method: "GET", path: "/analytics/overview", actor: admin });
  assert.equal(empty.status, 200);
  assert.equal(empty.body.screen.state, "empty");
  assert.match(empty.body.screen.emptyLabel.label, /শূন্য/);
  assert.equal(empty.body.screen.minTouchTargetPx, 44);
  const en = await handle({ method: "GET", path: "/analytics/overview", actor: admin,
    query: { locale: "en" } });
  assert.match(en.body.screen.emptyLabel.label, /zero/);
  for (let i = 1; i <= 6; i++) {
    const r = await handle({ method: "POST", path: "/analytics/events", actor: internal,
      body: ev({ subjectRef: `subj-${i}` }) });
    assert.equal(r.body.status, "recorded");
  }
  const m = await handle({ method: "GET", path: "/analytics/metrics/enrollments", actor: admin });
  assert.equal(m.body.value, 6);
  const bad = await handle({ method: "GET", path: "/analytics/nope", actor: admin });
  assert.equal(bad.status, 404);
  assert.ok(bad.body.error.messages.bn && bad.body.error.messages.en);
  const wrong = await handle({ method: "DELETE", path: "/analytics/overview", actor: admin });
  assert.equal(wrong.status, 405);
});

test("ভুল দিন, উল্টো পরিসর ও ধারণক্ষমতা পূর্ণ হলে সৎ ত্রুটি, তথ্য অক্ষত", async () => {
  const s = svc({ maxEventsPerTenant: 2 });
  await assert.rejects(s.ingest(internal, ev({ day: "2026-02-30" })),
    (e) => e.code === "VALIDATION_FAILED");
  await assert.rejects(s.ingest(internal, ev({ day: "2027-01-01" })),
    (e) => e.code === "VALIDATION_FAILED");
  await assert.rejects(s.overview(admin, { fromDay: "2026-12-20", toDay: "2026-12-01" }),
    (e) => e.code === "VALIDATION_FAILED");
  await s.ingest(internal, ev()); await s.ingest(internal, ev({ subjectRef: "subj-2" }));
  await assert.rejects(s.ingest(internal, ev({ subjectRef: "subj-3" })),
    (e) => e.code === "CAPACITY_EXCEEDED");
  assert.equal(s.events.length, 2); // nothing deleted to make room
});
