import { test } from "node:test";
import assert from "node:assert/strict";
import { AnalyticsService, AnalyticsStore, KillSwitch, findPii } from "../index.js";

const DAY = 86_400_000;
const NOW = Date.UTC(2026, 0, 15, 12); // Thu 2026-01-15 12:00 UTC
const at = (daysAgo, hour = 10) => new Date(NOW - daysAgo * DAY).toISOString().replace(/T.*/, `T${String(hour).padStart(2, "0")}:00:00.000Z`);
let seq = 0;
const ev = (over = {}) => ({
  tenantId: "tenant-a", name: "course_started", subjectId: "user-1",
  occurredAt: at(1), idempotencyKey: `idem-${++seq}-abcdefgh`, ...over,
});
const svc = (over = {}) => new AnalyticsService({ now: () => NOW, ...over });

// ---- ingestion & validation ---------------------------------------------

test("ingest: stores a valid event with server fields; summary counts it", () => {
  const s = svc();
  const r = s.ingest(ev({ properties: { course_id: "c1", lesson: 3 }, context: { platform: "web", locale: "bn-BD", country: "BD" } }));
  assert.equal(r.status, "stored");
  assert.ok(r.event.id); assert.equal(r.event.receivedAt, new Date(NOW).toISOString());
  assert.ok(Object.isFrozen(r.event));
  const sum = s.summary("tenant-a");
  assert.equal(sum.totalEvents, 1); assert.equal(sum.distinctSubjects, 1);
  assert.deepEqual(sum.byName, [{ name: "course_started", events: 1, distinctSubjects: 1 }]);
});

test("validation: bad name, unknown field, missing identity, bad tenant rejected", () => {
  const s = svc();
  assert.throws(() => s.ingest(ev({ name: "Course Started!" })), /event name/);
  assert.throws(() => s.ingest(ev({ extra: 1 })), /unknown event field/);
  assert.throws(() => s.ingest(ev({ subjectId: undefined })), /subjectId and\/or anonymousId/);
  assert.throws(() => s.ingest(ev({ tenantId: "" })), /tenantId/);
  assert.throws(() => s.ingest(ev({ tenantId: "a b" })), /tenantId/);
  assert.equal(s.count("tenant-a"), 0);
});

test("validation: future beyond skew and stale backfill rejected; within skew ok", () => {
  const s = svc();
  assert.throws(() => s.ingest(ev({ occurredAt: new Date(NOW + 3_600_000).toISOString() })), /future/);
  assert.throws(() => s.ingest(ev({ occurredAt: at(200) })), /backfill/);
  assert.equal(s.ingest(ev({ occurredAt: new Date(NOW + 60_000).toISOString() })).status, "stored");
});

test("validation: properties must be flat scalars, capped keys/string length", () => {
  const s = svc();
  assert.throws(() => s.ingest(ev({ properties: { nested: { a: 1 } } })), /scalar/);
  assert.throws(() => s.ingest(ev({ properties: { list: [1] } })), /scalar/);
  assert.throws(() => s.ingest(ev({ properties: { n: Infinity } })), /finite/);
  assert.throws(() => s.ingest(ev({ properties: { s: "x".repeat(257) } })), /256/);
  const many = Object.fromEntries(Array.from({ length: 33 }, (_, i) => [`k${i}`, i]));
  assert.throws(() => s.ingest(ev({ properties: many })), /at most 32/);
});

test("validation: context is an allowlist with coarse values only", () => {
  const s = svc();
  assert.throws(() => s.ingest(ev({ context: { userAgent: "Mozilla" } })), /PII|not allowed/);
  assert.throws(() => s.ingest(ev({ context: { city: "Dhaka" } })), /not allowed/);
  assert.throws(() => s.ingest(ev({ context: { platform: "smart-tv" } })), /platform/);
  assert.throws(() => s.ingest(ev({ context: { country: "Bangladesh" } })), /alpha-2/);
  assert.equal(s.ingest(ev({ context: { platform: "android", country: "BD" } })).status, "stored");
});

// ---- privacy --------------------------------------------------------------

test("privacy: PII keys rejected in any spelling, nested included", () => {
  const s = svc();
  for (const properties of [{ email: "x" }, { Email_Address: "x" }, { "phone-number": "x" },
      { fullName: "x" }, { ip_address: "1.2.3.4" }, { password: "x" }, { lat: 23.8 }])
    assert.throws(() => s.ingest(ev({ properties })), /PII/, JSON.stringify(properties));
  assert.equal(findPii({ a: { email: "x" } }), "properties.a.email");
  assert.equal(s.count("tenant-a"), 0); // rejected, not stripped-and-stored
});

test("privacy: PII-shaped values rejected even under innocent keys", () => {
  const s = svc();
  assert.throws(() => s.ingest(ev({ properties: { note: "reach me at a@b.com" } })), /email/);
  assert.throws(() => s.ingest(ev({ properties: { ref: "4242 4242 4242 4242" } })), /card/);
  assert.throws(() => s.ingest(ev({ properties: { ref: "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.signature" } })), /JWT/);
  assert.throws(() => s.ingest(ev({ properties: { ref: "Bearer abc123" } })), /bearer/);
  assert.equal(s.ingest(ev({ properties: { ref: "order-12345" } })).status, "stored");
});

test("privacy: subject/anonymous ids must be pseudonymous, not email/phone", () => {
  const s = svc();
  assert.throws(() => s.ingest(ev({ subjectId: "a@b.com" })), /email/);
  assert.throws(() => s.ingest(ev({ subjectId: "+8801712345678" })), /phone/);
  assert.throws(() => s.ingest(ev({ subjectId: "has space" })), /opaque/);
  assert.equal(s.ingest(ev({ subjectId: undefined, anonymousId: "anon-9f2" })).status, "stored");
});

test("privacy: opt-out drops ingestion honestly; opt-in resumes; per-tenant", () => {
  const s = svc();
  s.optOut("tenant-a", "user-1");
  const r = s.ingest(ev());
  assert.equal(r.status, "dropped_opt_out"); assert.equal(r.event, null);
  assert.equal(s.count("tenant-a"), 0);
  // Same identity in another tenant is unaffected.
  assert.equal(s.ingest(ev({ tenantId: "tenant-b" })).status, "stored");
  s.optIn("tenant-a", "user-1");
  assert.equal(s.ingest(ev()).status, "stored");
});

test("privacy: eraseSubject deletes only that identity in that tenant", () => {
  const s = svc();
  s.ingest(ev()); s.ingest(ev({ name: "lesson_done" }));
  s.ingest(ev({ subjectId: "user-2" }));
  s.ingest(ev({ tenantId: "tenant-b" }));
  const r = s.eraseSubject("tenant-a", "user-1", { alsoOptOut: true });
  assert.equal(r.deleted, 2); assert.equal(r.optedOut, true);
  assert.equal(s.count("tenant-a"), 1); assert.equal(s.count("tenant-b"), 1);
  assert.equal(s.ingest(ev()).status, "dropped_opt_out");
});

// ---- idempotency & batch ----------------------------------------------------

test("idempotency: retry is duplicate, conflicting reuse throws, scoped per tenant", () => {
  const s = svc(); const e = ev();
  const first = s.ingest(e);
  const retry = s.ingest(e);
  assert.equal(retry.status, "duplicate"); assert.equal(retry.event.id, first.event.id);
  assert.equal(s.count("tenant-a"), 1);
  assert.throws(() => s.ingest({ ...e, name: "other_event" }), /different event/);
  assert.equal(s.ingest({ ...e, tenantId: "tenant-b" }).status, "stored");
});

test("batch: per-item outcomes, counts sum to batch size, nothing fake-stored", () => {
  const s = svc(); s.optOut("tenant-a", "user-9");
  const good = ev();
  const r = s.ingestBatch([good, good, ev({ subjectId: "user-9" }),
    ev({ properties: { email: "a@b.com" } }), ev({ name: "BAD NAME" })]);
  assert.deepEqual([r.accepted, r.duplicates, r.droppedOptOut, r.rejected], [1, 1, 1, 2]);
  assert.equal(r.accepted + r.duplicates + r.droppedOptOut + r.rejected, 5);
  assert.equal(r.results[3].code, "PII_REJECTED");
  assert.equal(s.count("tenant-a"), 1);
  assert.throws(() => s.ingestBatch([]), /batch/);
  assert.throws(() => s.ingestBatch(Array(501).fill(good)), /batch/);
});

test("capacity: full tenant refuses loudly instead of dropping history", () => {
  const s = svc({ store: new AnalyticsStore({ maxEventsPerTenant: 2 }) });
  s.ingest(ev()); s.ingest(ev());
  assert.throws(() => s.ingest(ev()), /capacity/);
  assert.equal(s.ingest(ev({ tenantId: "tenant-b" })).status, "stored");
});

// ---- tenant isolation ---------------------------------------------------------

test("isolation: summaries, funnels, exports never mix tenants", () => {
  const s = svc();
  s.ingest(ev({ subjectId: "shared-id" }));
  s.ingest(ev({ tenantId: "tenant-b", subjectId: "shared-id", name: "paid" }));
  s.ingest(ev({ tenantId: "tenant-b", subjectId: "b-only", name: "paid" }));
  assert.equal(s.summary("tenant-a").totalEvents, 1);
  assert.equal(s.summary("tenant-b").totalEvents, 2);
  assert.equal(s.summary("tenant-a").byName[0].name, "course_started");
  const exp = s.exportEvents("tenant-a");
  assert.equal(exp.totalMatching, 1); assert.equal(exp.data[0].tenantId, "tenant-a");
  assert.equal(s.summary("tenant-never-seen").totalEvents, 0);
  assert.throws(() => s.summary(), /tenantId/);
  assert.throws(() => s.exportEvents(""), /tenantId/);
});

// ---- aggregation ---------------------------------------------------------------

test("summary/timeseries: empty tenant is zeros and nulls, never invented numbers", () => {
  const s = svc();
  const sum = s.summary("tenant-a");
  assert.deepEqual([sum.totalEvents, sum.distinctSubjects, sum.firstEventAt, sum.lastEventAt, sum.byName],
    [0, 0, null, null, []]);
  assert.deepEqual(s.timeseries("tenant-a").rows, []);
  const f = s.funnel("tenant-a", { steps: ["a_event", "b_event"] });
  assert.equal(f.steps[0].subjects, 0);
  assert.equal(f.steps[1].conversionFromFirst, null);
  assert.equal(f.medianCompletionMs, null);
});

test("timeseries: zero-filled UTC day buckets over the range", () => {
  const s = svc();
  s.ingest(ev({ occurredAt: at(3) })); s.ingest(ev({ occurredAt: at(3), subjectId: "user-2" }));
  s.ingest(ev({ occurredAt: at(1) }));
  const { rows } = s.timeseries("tenant-a", { bucket: "day", from: at(3, 0), to: at(0, 0) });
  assert.deepEqual(rows.map((r) => r.events), [2, 0, 1]);
  assert.deepEqual(rows.map((r) => r.distinctSubjects), [2, 0, 1]);
  assert.throws(() => s.timeseries("tenant-a", { bucket: "minute" }), /bucket/);
  assert.throws(() => s.summary("tenant-a", { from: at(0), to: at(3) }), /to must be after from/);
});

test("funnel: ordered steps only; out-of-order and skipped steps do not convert", () => {
  const s = svc();
  const put = (subjectId, name, hour) => s.ingest(ev({ subjectId, name, occurredAt: at(1, hour) }));
  put("u1", "viewed", 1); put("u1", "started", 2); put("u1", "paid", 4);   // converts, 3h
  put("u2", "viewed", 1); put("u2", "paid", 2);                            // skipped step
  put("u3", "paid", 1); put("u3", "viewed", 2); put("u3", "started", 3);   // paid too early
  put("u4", "viewed", 1);                                                  // step 1 only
  const f = s.funnel("tenant-a", { steps: ["viewed", "started", "paid"] });
  assert.deepEqual(f.steps.map((x) => x.subjects), [4, 2, 1]);
  assert.equal(f.steps[2].conversionFromFirst, 0.25);
  assert.equal(f.steps[2].conversionFromPrevious, 0.5);
  assert.equal(f.medianCompletionMs, 3 * 3_600_000);
});

test("funnel: windowMs enforced, but a later restart can still convert", () => {
  const s = svc();
  const put = (name, day, hour) => s.ingest(ev({ name, occurredAt: at(day, hour) }));
  put("viewed", 3, 1); put("started", 1, 1); put("paid", 1, 2); // first attempt too slow
  put("viewed", 1, 3); put("started", 1, 4); put("paid", 1, 5); // restart converts in 2h
  const f = s.funnel("tenant-a", { steps: ["viewed", "started", "paid"], windowMs: DAY });
  assert.deepEqual(f.steps.map((x) => x.subjects), [1, 1, 1]);
  assert.equal(f.medianCompletionMs, 2 * 3_600_000);
  const noRestart = svc();
  noRestart.ingest(ev({ name: "viewed", occurredAt: at(3, 1) }));
  noRestart.ingest(ev({ name: "paid", occurredAt: at(1, 1) }));
  assert.deepEqual(noRestart.funnel("tenant-a",
    { steps: ["viewed", "paid"], windowMs: DAY }).steps.map((x) => x.subjects), [1, 0]);
});

test("retention: weekly cohorts from first-ever event; future cells are null", () => {
  const s = svc();
  // Cohort week Mon 2025-12-29: u1,u2 first seen; u1 returns next week.
  const put = (subjectId, iso) => s.ingest(ev({ subjectId, occurredAt: iso }));
  put("u1", "2025-12-30T10:00:00.000Z"); put("u2", "2025-12-31T10:00:00.000Z");
  put("u1", "2026-01-06T10:00:00.000Z");               // week +1
  put("u3", "2026-01-06T10:00:00.000Z");               // cohort week Mon 2026-01-05
  put("u1", "2026-01-13T10:00:00.000Z");               // week +2 for u1's cohort
  const { cohorts } = s.retention("tenant-a", { period: "week", periods: 4, to: "2026-01-15T12:00:00.000Z" });
  assert.equal(cohorts.length, 2);
  assert.equal(cohorts[0].cohortStart, "2025-12-29T00:00:00.000Z");
  assert.equal(cohorts[0].cohortSize, 2);
  assert.deepEqual(cohorts[0].cells.map((c) => c.retained), [2, 1, 1, null]);
  assert.deepEqual(cohorts[0].cells.map((c) => c.rate), [1, 0.5, 0.5, null]);
  assert.equal(cohorts[0].cells[2].complete, false); // current week not finished
  assert.equal(cohorts[1].cohortSize, 1);
  assert.deepEqual(cohorts[1].cells.map((c) => c.retained), [1, 0, null, null]);
});

test("retention: cohortEvent/returnEvent and pre-range history respected", () => {
  const s = svc();
  const put = (subjectId, name, iso) => s.ingest(ev({ subjectId, name, occurredAt: iso }));
  put("old", "signed_up", "2025-12-01T10:00:00.000Z"); // before cohort range
  put("old", "signed_up", "2026-01-13T10:00:00.000Z"); // repeat, not a new cohort member
  put("new", "signed_up", "2026-01-13T10:00:00.000Z");
  put("new", "lesson_done", "2026-01-14T10:00:00.000Z");
  const { cohorts } = s.retention("tenant-a", {
    period: "week", periods: 2, cohortEvent: "signed_up", returnEvent: "lesson_done",
    from: "2026-01-12T00:00:00.000Z", to: "2026-01-15T12:00:00.000Z",
  });
  assert.equal(cohorts.length, 1);
  assert.equal(cohorts[0].cohortSize, 1); // only "new"
  assert.equal(cohorts[0].cells[0].retained, 1);
});

test("breakdown: by property and context, missing is null group, truncation honest", () => {
  const s = svc();
  s.ingest(ev({ properties: { plan: "free" }, context: { platform: "web" } }));
  s.ingest(ev({ subjectId: "user-2", properties: { plan: "free" }, context: { platform: "android" } }));
  s.ingest(ev({ subjectId: "user-3", properties: { plan: "pro" } }));
  s.ingest(ev({ subjectId: "user-4" }));
  const b = s.breakdown("tenant-a", { property: "plan" });
  assert.deepEqual(b.rows.map((r) => [r.value, r.events]), [["free", 2], ["pro", 1], [null, 1]]);
  assert.equal(b.rows[0].distinctSubjects, 2);
  const c = s.breakdown("tenant-a", { property: "context.platform", limit: 1 });
  assert.equal(c.totalGroups, 3); assert.equal(c.truncated, true); assert.equal(c.rows.length, 1);
});

test("range filtering applies to aggregation and export ([from, to))", () => {
  const s = svc();
  s.ingest(ev({ occurredAt: at(5) })); s.ingest(ev({ occurredAt: at(1) }));
  assert.equal(s.summary("tenant-a", { from: at(2, 0) }).totalEvents, 1);
  assert.equal(s.summary("tenant-a", { to: at(2, 0) }).totalEvents, 1);
  assert.equal(s.exportEvents("tenant-a", { from: at(2, 0) }).totalMatching, 1);
});

// ---- export -------------------------------------------------------------------

test("export: JSON shape, CSV escaping + formula-injection guard, truncation flag", () => {
  const s = svc();
  s.ingest(ev({ properties: { note: '=SUM(A1:A2), "quoted"' } }));
  s.ingest(ev({ subjectId: "=cmd-injection" }));
  const json = s.exportEvents("tenant-a", { limit: 1 });
  assert.deepEqual([json.totalMatching, json.exported, json.truncated], [2, 1, true]);
  assert.equal(json.data[0].properties.note, '=SUM(A1:A2), "quoted"');
  const csv = s.exportEvents("tenant-a", { format: "csv" });
  assert.ok(csv.data.startsWith("id,tenant_id,name,"));
  assert.ok(csv.data.includes("'=cmd-injection")); // formula neutralized
  assert.ok(csv.data.includes('""note""'));        // CSV quote-doubling
  assert.throws(() => s.exportEvents("tenant-a", { format: "xml" }), /format/);
  assert.throws(() => s.exportEvents("tenant-a", { limit: 0 }), /limit/);
});

// ---- kill-switch & retention purge ----------------------------------------------

test("kill-switch: flags gate ingest/aggregate/export; privacy ops never gated", () => {
  const s = svc();
  s.ingest(ev());
  assert.throws(() => s.killSwitch.set("ingestion", false, { by: "ops" }), /reason/);
  assert.throws(() => s.killSwitch.set("ingestion", false, { reason: "incident" }), /actor/);
  assert.throws(() => s.killSwitch.set("nope", false, { by: "ops", reason: "x" }), /unknown/);
  s.killSwitch.set("ingestion", false, { by: "ops", reason: "incident" });
  assert.throws(() => s.ingest(ev()), /disabled \(ingestion\)/);
  assert.throws(() => s.ingestBatch([ev()]), /disabled/);
  assert.equal(s.summary("tenant-a").totalEvents, 1); // aggregation still on
  s.killSwitch.set("module", false, { by: "ops", reason: "full stop" });
  assert.throws(() => s.summary("tenant-a"), /disabled/);
  assert.throws(() => s.exportEvents("tenant-a"), /disabled/);
  // Erasure / opt-out / purge still work while everything is off.
  assert.equal(s.eraseSubject("tenant-a", "user-1").deleted, 1);
  s.optOut("tenant-a", "user-2"); assert.equal(s.isOptedOut("tenant-a", "user-2"), true);
  assert.equal(s.killSwitch.snapshot().history.length, 2);
  s.killSwitch.set("module", true, { by: "ops" });
  s.killSwitch.set("ingestion", true, { by: "ops" });
  assert.equal(s.ingest(ev()).status, "stored");
});

test("purgeExpired: drops only events past the horizon, reports count", () => {
  const s = svc({ maxAgeMs: 400 * DAY });
  s.ingest(ev({ occurredAt: at(300) })); s.ingest(ev({ occurredAt: at(10) }));
  const r = s.purgeExpired("tenant-a", { retentionDays: 90 });
  assert.equal(r.deleted, 1); assert.equal(s.count("tenant-a"), 1);
  assert.equal(s.purgeExpired("tenant-a", { retentionDays: 90 }).deleted, 0);
});

test("SEC-17: idempotency scope is tenant+identity+operation, no cross-subject conflict/loss", () => {
  const s = svc();
  const mine = s.ingest(ev({ subjectId: "user-1", idempotencyKey: "sec17-shared-key" }));
  assert.equal(mine.status, "stored");
  // Same key, different subject, different payload: stored as its
  // own event — not a conflict, not silently lost.
  const theirs = s.ingest(ev({ subjectId: "user-2", name: "lesson_done",
    idempotencyKey: "sec17-shared-key" }));
  assert.equal(theirs.status, "stored");
  assert.notEqual(theirs.event.id, mine.event.id);
  // Anonymous identity is its own principal too.
  const anon = s.ingest(ev({ subjectId: undefined, anonymousId: "anon-1",
    idempotencyKey: "sec17-shared-key" }));
  assert.equal(anon.status, "stored");
  assert.equal(s.count("tenant-a"), 3);
  // Own retry duplicates; own conflicting reuse conflicts.
  const retry = s.ingest(ev({ subjectId: "user-1", idempotencyKey: "sec17-shared-key",
    occurredAt: mine.event.occurredAt }));
  assert.equal(retry.status, "duplicate");
  assert.equal(retry.event.id, mine.event.id);
  assert.throws(() => s.ingest(ev({ subjectId: "user-1", name: "other_event",
    idempotencyKey: "sec17-shared-key" })), /different event/);
  assert.equal(s.count("tenant-a"), 3);
});
