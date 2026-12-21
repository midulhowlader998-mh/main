// Learning-streak Security (step 330): abuse attempts run as real
// service/route requests. Every attempt must be blocked; a pass
// here means the block held, counted from the run.
import { test } from "node:test";
import assert from "node:assert/strict";
import { StreakService, encouragementFor, calculateStreak } from "../service.js";
import { createStreakRoutes } from "../routes.js";
import { screenForStreak } from "../screen.js";

const learner = { tenantId: "t1", userId: "learner-1", role: "learner" };
const learner2 = { tenantId: "t1", userId: "learner-2", role: "learner" };
const guardian = { tenantId: "t1", userId: "guardian-1", role: "guardian" };
const strangerGuardian = { tenantId: "t1", userId: "guardian-9", role: "guardian" };
const teacher = { tenantId: "t1", userId: "teacher-1", role: "teacher" };
const admin = { tenantId: "t1", userId: "admin-1", role: "institution_admin" };
const ops = { tenantId: "t1", userId: "ops-1", role: "ops", isOps: true };
const BASE = Date.UTC(2026, 0, 5, 12, 0, 0);

const acode = async (fn) => { try { await fn(); } catch (e) { return e.code; } return null; };

function fixture(over = {}) {
  const svc = new StreakService({
    activityVerifier: {
      verify: async ({ sourceRef }) => sourceRef.startsWith("ok-"),
    },
    guardianLinks: {
      isVerifiedGuardian: async (t, g, l) =>
        t === "t1" && g === "guardian-1" && l === "learner-1",
    },
    now: () => BASE,
    ...over,
  });
  return svc;
}

test("unauthenticated and ops are refused everywhere", async () => {
  const svc = fixture();
  assert.equal(await acode(() => svc.getMyStreak(null)), "UNAUTHENTICATED");
  assert.equal(await acode(() => svc.getMyStreak({})), "VALIDATION");
  assert.equal(await acode(() => svc.getMyStreak(ops)), "FORBIDDEN");
  assert.equal(await acode(() => svc.ping(ops,
    { type: "lesson_completed", sourceRef: "ok-x" })), "FORBIDDEN");
  assert.equal(await acode(() => svc.getHistory(ops, { learnerId: "learner-1" })),
    "FORBIDDEN");
});

test("only own streak for learners; teacher/admin read nobody's", async () => {
  const svc = fixture();
  await svc.ping(learner, { type: "lesson_completed", sourceRef: "ok-1" });
  assert.equal(await acode(() => svc.getMyStreak(learner2, { learnerId: "learner-1" })),
    "FORBIDDEN");
  assert.equal(await acode(() => svc.getHistory(learner2, { learnerId: "learner-1" })),
    "FORBIDDEN");
  for (const actor of [teacher, admin]) {
    assert.equal(await acode(() => svc.getMyStreak(actor, { learnerId: "learner-1" })),
      "FORBIDDEN");
    assert.equal(await acode(() => svc.getHistory(actor, { learnerId: "learner-1" })),
      "FORBIDDEN");
    assert.equal(await acode(() => svc.ping(actor,
      { type: "lesson_completed", sourceRef: "ok-2" })), "FORBIDDEN");
  }
});

test("guardian needs a verified link; unbound port blocks honestly", async () => {
  const svc = fixture();
  await svc.ping(learner, { type: "lesson_completed", sourceRef: "ok-1" });
  assert.equal((await svc.getMyStreak(guardian, { learnerId: "learner-1" })).currentStreak, 1);
  assert.equal(await acode(() => svc.getMyStreak(strangerGuardian,
    { learnerId: "learner-1" })), "FORBIDDEN");
  assert.equal(await acode(() => svc.getMyStreak(guardian, { learnerId: "learner-2" })),
    "FORBIDDEN");
  const unbound = fixture({ guardianLinks: null });
  assert.equal(await acode(() => unbound.getMyStreak(guardian,
    { learnerId: "learner-1" })), "GUARDIAN_LINK_UNAVAILABLE");
  const failing = fixture({
    guardianLinks: { isVerifiedGuardian: async () => { throw new Error("down"); } },
  });
  assert.equal(await acode(() => failing.getMyStreak(guardian,
    { learnerId: "learner-1" })), "GUARDIAN_LINK_UNAVAILABLE");
  // A guardian can never fabricate the child's activity.
  assert.equal(await acode(() => svc.ping(guardian,
    { type: "lesson_completed", sourceRef: "ok-child" })), "FORBIDDEN");
});

test("fake activity cannot raise the streak", async () => {
  const svc = fixture();
  assert.equal(await acode(() => svc.ping(learner,
    { type: "lesson_completed", sourceRef: "forged-1" })), "EVENT_NOT_VERIFIED");
  assert.equal(await acode(() => svc.ping(learner,
    { type: "lesson_completed" })), "VALIDATION");
  assert.equal(await acode(() => svc.ping(learner,
    { type: "streak_boost", sourceRef: "ok-1" })), "VALIDATION");
  assert.equal((await svc.getMyStreak(learner)).currentStreak, 0);
  assert.equal(svc.counts(learner).events, 0);

  const unbound = fixture({ activityVerifier: null });
  assert.equal(await acode(() => unbound.ping(learner,
    { type: "lesson_completed", sourceRef: "ok-1" })),
  "ACTIVITY_VERIFIER_UNAVAILABLE");
  const failing = fixture({
    activityVerifier: { verify: async () => { throw new Error("down"); } },
  });
  assert.equal(await acode(() => failing.ping(learner,
    { type: "lesson_completed", sourceRef: "ok-1" })), "EVENT_NOT_VERIFIED");
});

test("payload claims (streak, date, tenant, role) are dropped by routes", async () => {
  const svc = fixture();
  const handle = createStreakRoutes(svc);
  const opened = await handle({
    method: "POST", path: "/api/learning/activity/ping", actor: learner,
    body: {
      type: "app_opened", currentStreak: 999, streak: 999,
      localDate: "2020-01-01", tenantId: "t2", role: "institution_admin",
    },
  });
  assert.equal(opened.body.data.counted, false);
  assert.equal(opened.body.data.currentStreak, 0);
  const backdated = await handle({
    method: "POST", path: "/api/learning/activity/ping", actor: learner,
    body: {
      type: "lesson_completed", sourceRef: "ok-real",
      localDate: "2020-01-01", date: "2020-01-01", currentStreak: 999,
    },
  });
  assert.equal(backdated.status, 201);
  assert.equal(backdated.body.data.currentStreak, 1);
  assert.notEqual(backdated.body.data.today, "2020-01-01");
  assert.equal(svc.state.days[0].localDate, backdated.body.data.today);
});

test("recording activity for someone else is refused", async () => {
  const svc = fixture();
  assert.equal(await acode(() => svc.ping(learner, {
    type: "lesson_completed", sourceRef: "ok-1", learnerId: "learner-2",
  })), "FORBIDDEN");
  assert.equal(svc.counts(learner).events, 0);
});

test("tenant isolation: same learner id in another tenant is separate", async () => {
  const svc = fixture();
  await svc.ping(learner, { type: "lesson_completed", sourceRef: "ok-1" });
  const otherTenant = { tenantId: "t2", userId: "learner-1", role: "learner" };
  const v = await svc.getMyStreak(otherTenant);
  assert.equal(v.currentStreak, 0);
  assert.equal(v.empty, true);
  const guardianT2 = { tenantId: "t2", userId: "guardian-1", role: "guardian" };
  assert.equal(await acode(() => svc.getMyStreak(guardianT2,
    { learnerId: "learner-1" })), "FORBIDDEN");
  assert.equal(svc.counts(otherTenant).events, 0);
});

test("source reference is hashed at rest and never echoed", async () => {
  const svc = fixture();
  const r = await svc.ping(learner,
    { type: "lesson_completed", sourceRef: "ok-secret-ref" });
  assert.ok(!JSON.stringify(r).includes("ok-secret-ref"));
  assert.ok(!JSON.stringify(svc.state).includes("ok-secret-ref"));
  const handle = createStreakRoutes(svc);
  const err = await handle({
    method: "POST", path: "/api/learning/activity/ping", actor: learner,
    body: { type: "lesson_completed", sourceRef: "forged-secret" },
  });
  assert.equal(err.status, 422);
  assert.ok(!JSON.stringify(err.body).includes("forged-secret"));
  assert.ok(err.body.error.message.bn.length > 0);
  assert.ok(err.body.error.message.en.length > 0);
});

test("replayed source reference with a different type conflicts", async () => {
  const svc = fixture();
  await svc.ping(learner, { type: "lesson_completed", sourceRef: "ok-1" });
  assert.equal(await acode(() => svc.ping(learner,
    { type: "assessment_submitted", sourceRef: "ok-1" })), "IDEMPOTENCY_CONFLICT");
  assert.equal(svc.counts(learner).events, 1);
});

test("no manual freeze/repair route exists; wrong method and path refused", async () => {
  const svc = fixture();
  const handle = createStreakRoutes(svc);
  for (const path of [
    "/api/learning/streak/freeze", "/api/learning/streak/repair",
    "/api/learning/streak/me/learner-2",
  ]) {
    const r = await handle({ method: "POST", path, actor: learner, body: {} });
    assert.equal(r.status, 404, path);
  }
  const wrong = await handle({
    method: "DELETE", path: "/api/learning/streak/me", actor: learner,
  });
  assert.equal(wrong.status, 405);
});

test("timezone port failure blocks instead of guessing; invalid value falls back explicitly", async () => {
  const failing = fixture({
    learnerProfiles: { getTimezone: async () => { throw new Error("down"); } },
  });
  assert.equal(await acode(() => failing.getMyStreak(learner)), "TIMEZONE_UNAVAILABLE");
  assert.equal(await acode(() => failing.ping(learner,
    { type: "lesson_completed", sourceRef: "ok-1" })), "TIMEZONE_UNAVAILABLE");
  assert.equal(failing.counts(learner).events, 0);
  const invalid = fixture({
    learnerProfiles: { getTimezone: async () => "Not/AZone" },
  });
  const v = await invalid.getMyStreak(learner);
  assert.equal(v.timezone, "Asia/Dhaka");
  assert.equal(v.timezoneSource, "default");
});

test("rate limit stops ping flooding", async () => {
  const svc = fixture();
  let code = null;
  for (let i = 0; i < 300 && code === null; i += 1)
    code = await acode(() => svc.ping(learner, { type: "app_opened" }));
  assert.equal(code, "RATE_LIMITED");
});

test("encouragement never threatens, shames, or compares", () => {
  const calcs = [
    calculateStreak([], "2026-01-05"),
    calculateStreak(["2026-01-05"], "2026-01-05"),
    calculateStreak(["2026-01-04"], "2026-01-05"),
    calculateStreak(
      ["2026-01-01", "2026-01-02", "2026-01-03", "2026-01-04",
        "2026-01-05", "2026-01-06", "2026-01-07"], "2026-01-09"),
    calculateStreak(["2026-01-01"], "2026-01-20"),
  ];
  for (const calc of calcs) {
    const { message } = encouragementFor(calc);
    for (const text of [message.bn, message.en])
      assert.ok(!/হারা|লজ্জা|শাস্তি|lose|lost|shame|punish|behind others/i.test(text), text);
  }
});

test("screen escapes injected values", () => {
  const html = screenForStreak({
    empty: false, state: "active_today", currentStreak: 1, bestStreak: 1,
    totalActiveDays: 1, totalFrozenDays: 0, freezeCredits: 0,
    encouragement: { key: "x", message: { bn: "<script>alert(1)</script>", en: "x" } },
  }, "bn");
  assert.ok(!html.includes("<script>"));
  assert.ok(html.includes("&lt;script&gt;"));
});

test("pause cannot rescue a broken streak; nobody pauses or sets goals for another", async () => {
  const clock = { t: BASE };
  const svc = fixture({ now: () => clock.t });
  await svc.ping(learner, { type: "lesson_completed", sourceRef: "ok-1" });
  clock.t += 5 * 86_400_000;
  assert.equal(await acode(() => svc.createPause(learner,
    { startDate: "2026-01-06", endDate: "2026-01-09" })), "PAUSE_IN_PAST");
  const v = await svc.getMyStreak(learner);
  assert.equal(v.state, "broken");
  assert.equal(v.bestStreak, 1);
  assert.equal(await acode(() => svc.createPause(learner,
    { startDate: "2026-01-20", endDate: "2026-01-21", learnerId: "learner-2" })), "FORBIDDEN");
  assert.equal(await acode(() => svc.updateSettings(learner,
    { weeklyGoalDays: 1, learnerId: "learner-2" })), "FORBIDDEN");
  for (const actor of [guardian, teacher, admin])
    assert.equal(await acode(() => svc.createPause(actor,
      { startDate: "2026-01-20", endDate: "2026-01-21" })), "FORBIDDEN");
});

test("calendar gaming: timezone jump leaves honest days, jump back never double-counts", async () => {
  const profiles = new Map();
  const svc = fixture({
    learnerProfiles: { getTimezone: async (t, l) => profiles.get(`${t}:${l}`) ?? null },
  });
  await svc.ping(learner, { type: "lesson_completed", sourceRef: "ok-1" });
  profiles.set("t1:learner-1", "Pacific/Kiritimati");
  const jumped = await svc.ping(learner, { type: "lesson_completed", sourceRef: "ok-2" });
  assert.equal(jumped.today, "2026-01-06");
  assert.equal(jumped.totalActiveDays, 2);
  profiles.set("t1:learner-1", "Pacific/Niue");
  const back = await svc.ping(learner, { type: "lesson_completed", sourceRef: "ok-3" });
  assert.equal(back.today, "2026-01-05");
  assert.equal(back.totalActiveDays, 2);
});
