// Learning-streak QA (steps 326-329): main flow, screen/API match,
// edge cases. Counts come from the test run, never estimated here.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  StreakService, calculateStreak, localDateOf, DEFAULT_TIMEZONE,
} from "../service.js";
import { createStreakRoutes, STREAK_ROUTES } from "../routes.js";
import { screenForStreak, screenForStreakHistory } from "../screen.js";

const learner = { tenantId: "t1", userId: "learner-1", role: "learner" };
const guardian = { tenantId: "t1", userId: "guardian-1", role: "guardian" };
const DAY = 86_400_000;
// Midday UTC = evening in Asia/Dhaka, same local date.
const BASE = Date.UTC(2026, 0, 5, 12, 0, 0);

const acode = async (fn) => { try { await fn(); } catch (e) { return e.code; } return null; };

function fixture(over = {}) {
  const clock = { t: BASE };
  const profiles = new Map();
  const svc = new StreakService({
    activityVerifier: {
      verify: async ({ sourceRef }) => sourceRef.startsWith("ok-"),
    },
    guardianLinks: {
      isVerifiedGuardian: async (t, g, l) =>
        t === "t1" && g === "guardian-1" && l === "learner-1",
    },
    learnerProfiles: {
      getTimezone: async (t, l) => profiles.get(`${t}:${l}`) ?? null,
    },
    now: () => clock.t,
    ...over,
  });
  let seq = 0;
  const act = (type = "lesson_completed") =>
    svc.ping(learner, { type, sourceRef: `ok-${(seq += 1)}` });
  const advance = (days = 1) => { clock.t += days * DAY; };
  return { svc, clock, profiles, act, advance };
}

test("empty streak is honest zero with start encouragement, default timezone explicit", async () => {
  const { svc } = fixture();
  const v = await svc.getMyStreak(learner);
  assert.equal(v.currentStreak, 0);
  assert.equal(v.bestStreak, 0);
  assert.equal(v.state, "empty");
  assert.equal(v.empty, true);
  assert.equal(v.timezone, DEFAULT_TIMEZONE);
  assert.equal(v.timezone, "Asia/Dhaka");
  assert.equal(v.timezoneSource, "default");
  assert.equal(v.encouragement.key, "start");
  assert.ok(v.encouragement.message.bn.length > 0);
  assert.ok(v.encouragement.message.en.length > 0);
});

test("meaningful verified activity counts one day; opening a screen never counts", async () => {
  const { svc, act } = fixture();
  const opened = await svc.ping(learner, { type: "app_opened" });
  assert.equal(opened.counted, false);
  assert.equal(opened.reason, "not_meaningful");
  assert.equal(opened.currentStreak, 0);
  const viewed = await svc.ping(learner, { type: "page_viewed" });
  assert.equal(viewed.counted, false);
  assert.equal(svc.counts(learner).events, 0);
  assert.equal(svc.counts(learner).days, 0);

  const r = await act();
  assert.equal(r.counted, true);
  assert.equal(r.duplicate, false);
  assert.equal(r.currentStreak, 1);
  assert.equal(r.bestStreak, 1);
  assert.equal(r.activeToday, true);
  assert.equal(r.today, localDateOf(BASE, "Asia/Dhaka"));

  const again = await act("exercise_submitted");
  assert.equal(again.currentStreak, 1); // same local day counts once
  assert.equal(again.totalActiveDays, 1);
  assert.equal(svc.counts(learner).events, 2);
  assert.equal(svc.counts(learner).days, 1);
});

test("consecutive days grow, pending today keeps streak, gap breaks honestly, best kept", async () => {
  const { svc, act, advance } = fixture();
  await act(); advance(); await act(); advance();
  const third = await act();
  assert.equal(third.currentStreak, 3);
  advance(); // today not yet practised
  const pending = await svc.getMyStreak(learner);
  assert.equal(pending.state, "pending_today");
  assert.equal(pending.currentStreak, 3);
  assert.equal(pending.pendingToday, true);
  advance(2); // gap with no freeze credit
  const broken = await svc.getMyStreak(learner);
  assert.equal(broken.state, "broken");
  assert.equal(broken.currentStreak, 0);
  assert.equal(broken.bestStreak, 3);
  assert.equal(broken.encouragement.key, "broken");
  const back = await act(); // long-break return: fresh start, best intact
  assert.equal(back.currentStreak, 1);
  assert.equal(back.bestStreak, 3);
  assert.equal(back.totalActiveDays, 4);
});

test("freeze earned at 7 covered days bridges exactly one missed day, audited, never active", async () => {
  const { svc, act, advance } = fixture();
  let r;
  for (let i = 0; i < 7; i += 1) { r = await act(); advance(); }
  assert.equal(r.currentStreak, 7);
  assert.equal(r.freezeCredits, 1);
  assert.equal(r.encouragement.key, "milestone");
  // clock is now the day after day 7: pending; skip it entirely
  advance();
  const rescuable = await svc.getMyStreak(learner);
  assert.equal(rescuable.state, "freeze_pending");
  assert.equal(rescuable.currentStreak, 7);
  const bridged = await act();
  assert.equal(bridged.currentStreak, 9); // 7 + frozen + today
  assert.equal(bridged.totalActiveDays, 8); // frozen day is not active
  assert.equal(bridged.totalFrozenDays, 1);
  assert.equal(bridged.freezeCredits, 0);
  assert.equal(svc.counts(learner).freezes, 1);
  assert.ok(svc.state.audit.some((x) => x.action === "streak.freeze_applied"));
  const history = await svc.getHistory(learner, { days: 10 });
  assert.equal(history.entries.filter((e) => e.state === "frozen").length, 1);
  assert.equal(history.windowFrozenDays, 1);
});

test("freeze does not bridge two missed days; credit is retained", async () => {
  const { svc, act, advance } = fixture();
  for (let i = 0; i < 7; i += 1) { await act(); advance(); }
  advance(2); // two missed days
  const broken = await svc.getMyStreak(learner);
  assert.equal(broken.state, "broken");
  assert.equal(broken.currentStreak, 0);
  const back = await act();
  assert.equal(back.currentStreak, 1);
  assert.equal(back.bestStreak, 7);
  assert.equal(back.totalFrozenDays, 0);
  assert.equal(back.freezeCredits, 1);
});

test("freeze bank is capped at 2", async () => {
  const { svc, act, advance } = fixture();
  let r;
  for (let i = 0; i < 21; i += 1) { r = await act(); advance(); }
  assert.equal(r.currentStreak, 21);
  assert.equal(r.freezeCredits, 2);
});

test("history window states and bounds", async () => {
  const { svc, act, advance } = fixture();
  await act(); advance(2); await act();
  const h = await svc.getHistory(learner, { days: 4 });
  assert.deepEqual(h.entries.map((e) => e.state),
    ["none", "active", "missed", "active"]);
  assert.equal(h.windowActiveDays, 2);
  const def = await svc.getHistory(learner);
  assert.equal(def.days, 84);
  assert.equal(def.entries.length, 84);
  assert.equal(def.entries.at(-1).state, "active");
  for (const bad of [0, 181, 1.5, "x", -3])
    assert.equal(await acode(() => svc.getHistory(learner, { days: bad })),
      "VALIDATION", String(bad));
});

test("idempotency key and sourceRef replay count once; conflicting key refused", async () => {
  const { svc } = fixture();
  const first = await svc.ping(learner,
    { type: "lesson_completed", sourceRef: "ok-a", idempotencyKey: "k1" });
  const replay = await svc.ping(learner,
    { type: "lesson_completed", sourceRef: "ok-a", idempotencyKey: "k1" });
  assert.equal(replay.duplicate, true);
  assert.equal(replay.currentStreak, first.currentStreak);
  assert.equal(await acode(() => svc.ping(learner,
    { type: "exercise_submitted", sourceRef: "ok-b", idempotencyKey: "k1" })),
  "IDEMPOTENCY_CONFLICT");
  const sameSource = await svc.ping(learner,
    { type: "lesson_completed", sourceRef: "ok-a" });
  assert.equal(sameSource.duplicate, true);
  assert.equal(svc.counts(learner).events, 1);
  assert.equal(svc.counts(learner).days, 1);
});

test("profile timezone decides the local day and is echoed", async () => {
  const { svc, clock, profiles } = fixture();
  clock.t = Date.UTC(2026, 0, 5, 2, 0, 0); // Dhaka Jan 5 morning, New York Jan 4 evening
  profiles.set("t1:learner-1", "America/New_York");
  const r = await svc.ping(learner, { type: "lesson_completed", sourceRef: "ok-tz" });
  assert.equal(r.timezone, "America/New_York");
  assert.equal(r.timezoneSource, "profile");
  assert.equal(r.today, "2026-01-04");
  assert.equal(localDateOf(clock.t, "Asia/Dhaka"), "2026-01-05");
});

test("timezone change never rewrites a recorded day or double-counts it", async () => {
  const { svc, clock, profiles, act } = fixture();
  const first = await act(); // Dhaka local date at BASE
  clock.t += 12 * 60 * 60_000; // next UTC date; still the recorded date in New York
  profiles.set("t1:learner-1", "America/New_York");
  const second = await act("practice_completed");
  assert.equal(second.today, first.today);
  assert.equal(second.totalActiveDays, 1);
  assert.equal(second.currentStreak, 1);
  assert.equal(svc.state.days[0].timezone, "Asia/Dhaka"); // history untouched
});

test("client clock never moves the day; far-off device clock is refused", async () => {
  const { svc, clock } = fixture();
  const yesterday = new Date(clock.t - DAY).toISOString();
  const r = await svc.ping(learner, {
    type: "lesson_completed", sourceRef: "ok-clock", clientTime: yesterday,
  });
  assert.equal(r.today, localDateOf(BASE, "Asia/Dhaka")); // server day, no backdating
  assert.equal(await acode(() => svc.ping(learner, {
    type: "lesson_completed", sourceRef: "ok-future",
    clientTime: new Date(clock.t + 2 * DAY).toISOString(),
  })), "VALIDATION");
  assert.equal(await acode(() => svc.ping(learner, {
    type: "lesson_completed", sourceRef: "ok-past",
    clientTime: new Date(clock.t - 30 * DAY).toISOString(),
  })), "VALIDATION");
  assert.equal(svc.counts(learner).events, 1);
});

test("verified guardian reads the learner streak and history", async () => {
  const { svc, act } = fixture();
  await act();
  const v = await svc.getMyStreak(guardian, { learnerId: "learner-1" });
  assert.equal(v.currentStreak, 1);
  const h = await svc.getHistory(guardian, { learnerId: "learner-1", days: 7 });
  assert.equal(h.entries.length, 7);
  assert.equal(await acode(() => svc.getMyStreak(guardian)), "VALIDATION");
});

test("routes and screen match API numbers in bn and en", async () => {
  const { svc, act, advance } = fixture();
  await act(); advance(); await act();
  const handle = createStreakRoutes(svc);
  assert.deepEqual([...STREAK_ROUTES], [
    "GET /api/learning/streak/me",
    "POST /api/learning/activity/ping",
    "GET /api/learning/streak/history",
    "PUT /api/learning/streak/settings",
    "POST /api/learning/streak/pauses",
    "DELETE /api/learning/streak/pauses/{pauseId}",
    "GET /api/learning/streak/courses/{courseId}/summary",
  ]);
  const api = await handle({ method: "GET", path: "/api/learning/streak/me", actor: learner });
  assert.equal(api.status, 200);
  assert.equal(api.body.data.currentStreak, 2);
  const bn = await handle({
    method: "GET", path: "/api/learning/streak/me", actor: learner,
    query: { format: "screen", locale: "bn" },
  });
  assert.ok(bn.body.html.includes("2 দিন"));
  assert.ok(bn.body.html.includes("বর্তমান ধারা"));
  const en = await handle({
    method: "GET", path: "/api/learning/streak/history", actor: learner,
    query: { format: "screen", locale: "en", days: "3" },
  });
  assert.ok(en.body.html.includes("Practice calendar"));
  assert.ok(en.body.html.includes("Practised"));
  assert.ok(en.body.html.includes("2 days"));
  const pinged = await handle({
    method: "POST", path: "/api/learning/activity/ping", actor: learner,
    body: { type: "review_completed", sourceRef: "ok-route" },
  });
  assert.equal(pinged.status, 201);
  const opened = await handle({
    method: "POST", path: "/api/learning/activity/ping", actor: learner,
    body: { type: "app_opened" },
  });
  assert.equal(opened.status, 200);
  assert.equal(opened.body.data.counted, false);
  // Direct screen renderers agree with the same view object.
  const view = await svc.getMyStreak(learner);
  assert.ok(screenForStreak(view, "bn").includes(`${view.currentStreak} দিন`));
  const hist = await svc.getHistory(learner, { days: 3 });
  assert.ok(screenForStreakHistory(hist, "en").includes("Current streak"));
  assert.ok(screenForStreak(null, "bn").includes("দেখানো যাচ্ছে না"));
  assert.ok(screenForStreak({ empty: true, encouragement: view.encouragement }, "en")
    .includes("No practice days yet"));
});

test("audit sink failure rolls the whole ping back", async () => {
  const { svc } = fixture({ auditSink: () => { throw new Error("down"); } });
  assert.equal(await acode(() => svc.ping(learner,
    { type: "lesson_completed", sourceRef: "ok-audit" })), "AUDIT_UNAVAILABLE");
  assert.deepEqual(svc.counts(learner),
    { events: 0, days: 0, snapshots: 0, freezes: 0, pauses: 0, audit: 0 });
});

test("calculator unit edges: empty, duplicate dates, freeze earning boundary", () => {
  assert.equal(calculateStreak([], "2026-01-05").state, "empty");
  const dup = calculateStreak(["2026-01-05", "2026-01-05"], "2026-01-05");
  assert.equal(dup.currentStreak, 1);
  assert.equal(dup.totalActiveDays, 1);
  const six = calculateStreak(
    ["2026-01-01", "2026-01-02", "2026-01-03", "2026-01-04", "2026-01-05", "2026-01-06"],
    "2026-01-06");
  assert.equal(six.freezeCredits, 0);
  const seven = calculateStreak(
    ["2026-01-01", "2026-01-02", "2026-01-03", "2026-01-04", "2026-01-05",
      "2026-01-06", "2026-01-07"], "2026-01-07");
  assert.equal(seven.freezeCredits, 1);
});

test("weekly goal: default 5, learner-set 1-7, counted Mon-Sun in local week", async () => {
  const { svc, act, advance } = fixture(); // BASE = Monday 2026-01-05
  let v = await svc.getMyStreak(learner);
  assert.equal(v.weeklyGoalDays, 5);
  assert.equal(v.weekStart, "2026-01-05");
  assert.equal(v.activeDaysThisWeek, 0);
  assert.equal(v.goalMet, false);
  v = await svc.updateSettings(learner, { weeklyGoalDays: 2 });
  assert.equal(v.weeklyGoalDays, 2);
  await act(); advance(); v = await act();
  assert.equal(v.activeDaysThisWeek, 2);
  assert.equal(v.goalMet, true);
  assert.equal(v.encouragement.key, "weekly_goal_met");
  advance(6); // next Monday: new week, honest zero again
  v = await svc.getMyStreak(learner);
  assert.equal(v.weekStart, "2026-01-12");
  assert.equal(v.activeDaysThisWeek, 0);
  assert.equal(await acode(() => svc.updateSettings(learner, { weeklyGoalDays: 0 })), "VALIDATION");
  assert.equal(await acode(() => svc.updateSettings(learner, { weeklyGoalDays: 8 })), "VALIDATION");
  assert.equal(await acode(() => svc.updateSettings(guardian, { weeklyGoalDays: 3 })), "FORBIDDEN");
});

test("pause: declared holiday bridges without counting or spending freeze", async () => {
  const { svc, act, advance } = fixture();
  await act(); // Mon 2026-01-05 active
  const created = await svc.createPause(learner,
    { startDate: "2026-01-06", endDate: "2026-01-07" });
  assert.ok(created.pause.id);
  advance(2); // Wed, pause day
  let v = await svc.getMyStreak(learner);
  assert.equal(v.state, "pause_today");
  assert.equal(v.currentStreak, 1);
  assert.equal(v.encouragement.key, "pause_today");
  advance(); v = await act(); // Thu active again
  assert.equal(v.currentStreak, 2, "pause days bridge, never count");
  assert.equal(v.totalActiveDays, 2);
  assert.equal(v.totalFrozenDays, 0);
  const h = await svc.getHistory(learner, { days: 4 });
  assert.deepEqual(h.entries.map((e) => e.state),
    ["active", "pause", "pause", "active"]);
  assert.equal(h.windowPauseDays, 2);
});

test("pause rules: no backdating, max 14 days, no overlap, cancel future", async () => {
  const { svc, act } = fixture();
  await act(); // today active: pause starting today refused
  assert.equal(await acode(() => svc.createPause(learner,
    { startDate: "2026-01-05", endDate: "2026-01-06" })), "PAUSE_IN_PAST");
  assert.equal(await acode(() => svc.createPause(learner,
    { startDate: "2026-01-01", endDate: "2026-01-02" })), "PAUSE_IN_PAST");
  assert.equal(await acode(() => svc.createPause(learner,
    { startDate: "2026-01-06", endDate: "2026-01-25" })), "PAUSE_TOO_LONG");
  assert.equal(await acode(() => svc.createPause(learner,
    { startDate: "2026-02-30", endDate: "2026-03-01" })), "VALIDATION");
  const { pause } = await svc.createPause(learner,
    { startDate: "2026-01-10", endDate: "2026-01-12" });
  assert.equal(await acode(() => svc.createPause(learner,
    { startDate: "2026-01-12", endDate: "2026-01-13" })), "PAUSE_OVERLAP");
  const v = await svc.cancelPause(learner, pause.id);
  assert.equal(v.currentStreak, 1);
  assert.equal(svc.counts(learner).pauses, 0);
  assert.equal(await acode(() => svc.cancelPause(learner, pause.id)), "NOT_FOUND");
});

test("activity on a pause day counts as active (work wins over rest)", async () => {
  const { svc, act, advance } = fixture();
  await svc.createPause(learner, { startDate: "2026-01-05", endDate: "2026-01-06" });
  let v = await act();
  assert.equal(v.state, "active_today");
  advance(); v = await svc.getMyStreak(learner);
  assert.equal(v.state, "pause_today");
  assert.equal(v.currentStreak, 1);
});

test("teacher class summary is aggregate counts only, scope-port bound", async () => {
  const teacher = { tenantId: "t1", userId: "teacher-1", role: "teacher" };
  const { svc, act } = fixture({
    teacherScope: { listLearners: async (t, te, c) =>
      (t === "t1" && te === "teacher-1" && c === "course-1")
        ? ["learner-1", "learner-2"] : [] },
  });
  await act();
  const sum = await svc.getClassSummary(teacher, "course-1");
  assert.deepEqual(sum, { courseId: "course-1", learnerCount: 2,
    activeTodayCount: 1, activeThisWeekCount: 1 });
  assert.equal(JSON.stringify(sum).includes("learner-"), false);
  const unbound = fixture().svc;
  assert.equal(await acode(() => unbound.getClassSummary(teacher, "course-1")),
    "TEACHER_SCOPE_UNAVAILABLE");
  assert.equal(await acode(() => svc.getClassSummary(learner, "course-1")), "FORBIDDEN");
});
