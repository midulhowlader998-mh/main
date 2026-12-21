import { test } from "node:test";
import assert from "node:assert/strict";
import { AnalyticsCoreService, createAnalyticsCoreRoutes } from "../index.js";

const svc = (opts = {}) => new AnalyticsCoreService({ today: () => "2026-12-21", ...opts });
const internalA = { actorId: "svc-1", role: "internal_service", tenantId: "tenant-a" };
const adminA = { actorId: "admin-1", role: "institution_admin", tenantId: "tenant-a" };
const adminB = { actorId: "admin-2", role: "institution_admin", tenantId: "tenant-b" };
let seq = 0;
const ev = (over = {}) => ({ eventId: `e-${++seq}`, eventName: "enrollment_completed",
  subjectRef: "subj-1", scopeId: "course-1", day: "2026-12-20", ...over });
async function seed(s, n, actor = internalA, over = {}) {
  for (let i = 1; i <= n; i++)
    await s.ingest(actor, ev({ subjectRef: `subj-${i}`, ...over }));
}

test("অন্য ভাড়াটের সংখ্যা কোনো পথেই আসে না", async () => {
  const s = svc();
  await seed(s, 10);
  const o = await s.overview(adminB);
  assert.equal(o.empty, true);
  assert.equal((await s.metric(adminB, "enrollments")).value, 0);
  assert.equal((await s.dailyRollup(adminB)).rows.length, 0);
  assert.equal((await s.deadLettersFor(adminB)).items.length, 0);
});

test("অন্য ভাড়াটের রপ্তানি অস্তিত্বহীন রপ্তানির মতোই উত্তর দেয়", async () => {
  const s = svc();
  await seed(s, 6);
  const exp = await s.createExport(adminA, {});
  await assert.rejects(s.getExport(adminB, exp.exportId), (e) => e.code === "NOT_FOUND");
  await assert.rejects(s.getExport(adminA, "00000000-0000-0000-0000-000000000000"),
    (e) => e.code === "NOT_FOUND");
  assert.match(exp.exportId, /^[0-9a-f-]{36}$/); // unguessable
});

test("body দিয়ে ভাড়াটে বা ভূমিকা বদলানো যায় না", async () => {
  const s = svc();
  await assert.rejects(s.ingest(internalA, ev({ tenantId: "tenant-b" })),
    (e) => e.code === "VALIDATION_FAILED");
  await assert.rejects(s.ingest(internalA, ev({ role: "super_admin" })),
    (e) => e.code === "VALIDATION_FAILED");
  const handle = createAnalyticsCoreRoutes(s);
  const r = await handle({ method: "GET", path: "/analytics/overview",
    actor: adminB, query: { tenantId: "tenant-a" } });
  assert.equal(r.body.tenantId, "tenant-b"); // query tenant ignored
});

test("ব্যক্তিগত তথ্য কোনো ক্ষেত্রেই ঢোকে না, প্রত্যাখ্যাত হয়", async () => {
  const s = svc();
  for (const bad of [
    ev({ email: "a@example.com" }),
    ev({ subjectRef: "a@example.com" }),
    ev({ subjectRef: "+8801712345678" }),
    ev({ dimensions: { email: "a-example-com" } }),
    ev({ dimensions: { category: "A Person Name" } }),
    ev({ dimensions: { note: "free-text" } }),
    ev({ name: "someone" }),
  ]) await assert.rejects(s.ingest(internalA, bad),
    (e) => e.code === "VALIDATION_FAILED");
  assert.equal(s.events.length, 0);
});

test("সংরক্ষিত রেকর্ডে কাঁচা বিষয়-পরিচয় নেই, শুধু hash", async () => {
  const s = svc();
  await seed(s, 6);
  const dump = JSON.stringify(s.events);
  assert.ok(!dump.includes("subj-1"));
  assert.match(s.events[0].subjectHash, /^[0-9a-f]{64}$/);
  const exp = await s.createExport(adminA, { format: "csv" });
  assert.ok(!exp.content.includes("subj"));
  assert.ok(!JSON.stringify(exp.rows).includes("subjectHash"));
});

test("শেষ ব্যবহারকারী ঘটনা ঢোকাতে বা সংজ্ঞা বদলাতে পারেন না", async () => {
  const s = svc();
  const teacher = { actorId: "t-1", role: "teacher", tenantId: "tenant-a", scopeId: "course-1" };
  await assert.rejects(s.ingest(teacher, ev()), (e) => e.code === "FORBIDDEN");
  await assert.rejects(s.defineMetric(teacher, { key: "x_metric",
    eventName: "lesson_started", kind: "events", labelBn: "ক", labelEn: "X",
    expectedVersion: 0 }), (e) => e.code === "FORBIDDEN");
  await assert.rejects(s.overview({ actorId: "u-1", role: "student", tenantId: "tenant-a" }),
    (e) => e.code === "FORBIDDEN");
  await assert.rejects(s.overview(null), (e) => e.code === "UNAUTHENTICATED");
  await assert.rejects(s.overview({ actorId: "t-2", role: "teacher", tenantId: "tenant-a" }),
    (e) => e.code === "FORBIDDEN"); // scoped role, no scope
});

test("অন্য পরিধির শিক্ষক রপ্তানি পড়তে পারেন না", async () => {
  const s = svc();
  await seed(s, 6);
  const t1 = { actorId: "t-1", role: "teacher", tenantId: "tenant-a", scopeId: "course-1" };
  const t2 = { actorId: "t-2", role: "teacher", tenantId: "tenant-a", scopeId: "course-2" };
  const exp = await s.createExport(t1, {});
  await assert.rejects(s.getExport(t2, exp.exportId), (e) => e.code === "NOT_FOUND");
});

test("সুপার-অ্যাডমিনের পড়াও audit হয়, বার্তা বাংলা ও ইংরেজিতে", async () => {
  const seen = [];
  const s = svc({ audit: async (e) => { seen.push(e); } });
  await seed(s, 6);
  const root = { actorId: "root-1", role: "super_admin", tenantId: "tenant-a" };
  assert.equal((await s.metric(root, "enrollments")).value, 6);
  const read = seen.find((e) => e.action === "metric_read");
  assert.ok(read.messageBn && read.messageEn);
  assert.ok(!JSON.stringify(seen).includes("subj-"));
});

test("audit ব্যর্থ হলে পড়া ও রপ্তানি দুটোই বন্ধ, তথ্য ফাঁস নয়", async () => {
  const s = svc({ audit: async () => { throw new Error("down"); } });
  await assert.rejects(s.overview(adminA), (e) => e.code === "SERVICE_UNAVAILABLE");
  await assert.rejects(s.createExport(adminA, {}), (e) => e.code === "SERVICE_UNAVAILABLE");
  assert.equal(s.exports.size, 0);
});

test("ত্রুটি-বার্তায় ভেতরের বিবরণ বা অন্যের অস্তিত্ব ফাঁস হয় না", async () => {
  const s = svc();
  const handle = createAnalyticsCoreRoutes(s);
  const r = await handle({ method: "GET", path: "/analytics/metrics/nope", actor: adminA });
  assert.equal(r.status, 404);
  assert.deepEqual(Object.keys(r.body.error).sort(), ["code", "messages"]);
  assert.ok(r.body.error.messages.bn && r.body.error.messages.en);
});
