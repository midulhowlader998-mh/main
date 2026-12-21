// Mobile-learning QA (steps 356-359): main flow, screen/API match,
// offline queue and edge cases. Counts come from the test run,
// never estimated here.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  MobileLearningService, layoutForWidth, chooseVariant,
} from "../service.js";
import { createMobileLearningRoutes, MOBILE_LEARNING_ROUTES } from "../routes.js";
import {
  screenForMobileHome, screenForMobileLesson, screenForMobilePractice,
  screenForSyncStatus, bottomNavigation,
} from "../screen.js";

const learner = { tenantId: "t1", userId: "learner-1", role: "learner" };
const teacher = { tenantId: "t1", userId: "teacher-1", role: "teacher" };
const guardian = { tenantId: "t1", userId: "guardian-1", role: "guardian" };
const BASE = Date.UTC(2026, 0, 5, 12, 0, 0);

const acode = async (fn) => { try { await fn(); } catch (e) { return e.code; } return null; };

const LESSONS = [
  { lessonId: "lesson-1", titleBn: "ভগ্নাংশের যোগ", titleEn: "Adding fractions",
    state: "completed", positionSeconds: 600 },
  { lessonId: "lesson-2", titleBn: "দশমিক সংখ্যা", titleEn: "Decimal numbers",
    state: "in_progress", positionSeconds: 120 },
  { lessonId: "lesson-3", titleBn: "শতকরা", titleEn: "Percentages",
    state: "not_started", positionSeconds: 0 },
];

function fixture(over = {}) {
  const clock = { t: BASE };
  const recorded = [];
  const svc = new MobileLearningService({
    lessonCatalog: {
      getMobileHome: async () => ({ lessons: structuredClone(LESSONS) }),
      getLesson: async ({ lessonId }) => {
        const base = LESSONS.find((l) => l.lessonId === lessonId);
        if (!base) return null;
        return { ...structuredClone(base), durationSeconds: 900,
          mediaVariants: [
            { variantId: "v-high", kind: "video", quality: "high",
              bytes: 50_000_000, url: "https://cdn.example/v-high.mp4" },
            { variantId: "v-low", kind: "video", quality: "low",
              bytes: 4_000_000, url: "https://cdn.example/v-low.mp4" },
            { variantId: "v-std", kind: "video", quality: "standard",
              bytes: 15_000_000, url: "https://cdn.example/v-std.mp4" },
            { variantId: "v-evil", kind: "audio", quality: "low",
              bytes: 10, url: "javascript:alert(1)" },
          ] };
      },
    },
    progressRecorder: {
      record: async (ev) => {
        if (ev.lessonId === "lesson-refused") return { recorded: false };
        if (ev.lessonId === "lesson-error") throw new Error("down");
        recorded.push(ev);
        return { recorded: true, serverPositionSeconds: ev.positionSeconds,
          serverCompleted: ev.completed };
      },
    },
    deviceRegistry: { verify: async ({ deviceId }) => deviceId.startsWith("dev-") },
    guardianLinks: {
      isVerifiedGuardian: async (t, g, l) =>
        t === "t1" && g === "guardian-1" && l === "learner-1",
    },
    now: () => clock.t,
    ...over,
  });
  let seq = 0;
  const bind = async (actor = learner, deviceId = "dev-1") => {
    const reg = await svc.registerDevice(actor, { deviceId });
    return { deviceId, deviceToken: reg.deviceToken };
  };
  const ev = (over2 = {}) => ({
    clientEventId: `ev-${(seq += 1)}`, lessonId: "lesson-2",
    clientSeq: seq, positionSeconds: 100 + seq * 10, completed: false,
    ...over2,
  });
  return { svc, clock, recorded, bind, ev };
}

test("home counts and next lesson come from the catalog; empty is honest", async () => {
  const { svc } = fixture();
  const home = await svc.getHome(learner, { width: 320 });
  assert.deepEqual(home.counts,
    { total: 3, notStarted: 1, inProgress: 1, completed: 1 });
  assert.equal(home.nextLessonId, "lesson-2");
  assert.equal(home.empty, false);
  assert.equal(home.layout.breakpoint, "compact");
  assert.equal(home.layout.columns, 1);
  assert.equal(home.layout.navigation, "bottom");
  assert.equal(home.preferences.source, "default");
  assert.deepEqual(home.queue, { applied: 0, conflict: 0, rejected: 0, pending: 0 });

  const emptySvc = new MobileLearningService({
    lessonCatalog: { getMobileHome: async () => ({ lessons: [] }) },
  });
  const empty = await emptySvc.getHome(learner);
  assert.equal(empty.empty, true);
  assert.equal(empty.nextLessonId, null);
  assert.ok(screenForMobileHome(empty, "bn").includes("এখনো কোনো পাঠ"));
  assert.ok(screenForMobilePractice(empty, "en").includes("no next lesson"));
});

test("catalog unbound or failing is honest blocked, never stale data", async () => {
  const bare = new MobileLearningService({});
  assert.equal(await acode(() => bare.getHome(learner)),
    "LESSON_CATALOG_UNAVAILABLE");
  assert.equal(await acode(() => bare.getLesson(learner, "lesson-1")),
    "LESSON_CATALOG_UNAVAILABLE");
  const down = new MobileLearningService({
    lessonCatalog: {
      getMobileHome: async () => { throw new Error("down"); },
      getLesson: async () => { throw new Error("down"); },
    },
  });
  assert.equal(await acode(() => down.getHome(learner)),
    "LESSON_CATALOG_UNAVAILABLE");
});

test("media variant follows connection; offline chooses nothing; non-https dropped", async () => {
  const { svc } = fixture();
  const slow = await svc.getLesson(learner, "lesson-2", { connection: "slow" });
  assert.equal(slow.media.length, 1); // audio javascript: variant dropped
  assert.equal(slow.media[0].chosen.variantId, "v-low");
  assert.equal(slow.media[0].chosenReason, "smallest_for_slow_connection");
  const fast = await svc.getLesson(learner, "lesson-2", { connection: "fast" });
  assert.equal(fast.media[0].chosen.variantId, "v-std");
  const off = await svc.getLesson(learner, "lesson-2", { connection: "offline" });
  assert.equal(off.media[0].chosen, null);
  assert.equal(off.media[0].chosenReason, "offline_no_media");
  assert.ok(screenForMobileLesson(off, "bn").includes("সংযোগ নেই"));
  assert.equal(await acode(() => svc.getLesson(learner, "lesson-404")),
    "NOT_FOUND");
  assert.equal(chooseVariant([], "fast"), null);
});

test("device binding then preferences roundtrip; data-saver drives slow default", async () => {
  const { svc, bind } = fixture();
  const dev = await bind();
  const updated = await svc.updatePreferences(learner,
    { ...dev, locale: "en", dataSaver: true, textScale: 1.15 });
  assert.equal(updated.preferences.source, "device");
  assert.equal(updated.preferences.locale, "en");
  const lesson = await svc.getLesson(learner, "lesson-2", { ...dev });
  assert.equal(lesson.connection, "slow");
  assert.equal(lesson.media[0].chosen.variantId, "v-low");
  assert.equal(await acode(() => svc.updatePreferences(learner,
    { ...dev, textScale: 2 })), "VALIDATION");
  assert.equal(await acode(() => svc.updatePreferences(learner,
    { ...dev, locale: "fr" })), "VALIDATION");
});

test("progress applies only through the recorder; duplicate and id-conflict rules", async () => {
  const { svc, bind, ev, recorded } = fixture();
  const dev = await bind();
  const first = ev();
  const out = await svc.sync(learner, { ...dev, events: [first] });
  assert.equal(out.results[0].status, "applied");
  assert.equal(recorded.length, 1);
  assert.equal(out.queue.applied, 1);

  const again = await svc.sync(learner, { ...dev, events: [first] });
  assert.equal(again.results[0].status, "duplicate");
  assert.equal(again.results[0].originalStatus, "applied");
  assert.equal(recorded.length, 1); // not recorded twice

  const clash = await svc.sync(learner,
    { ...dev, events: [{ ...first, positionSeconds: 999 }] });
  assert.equal(clash.results[0].status, "conflict");
  assert.equal(clash.results[0].reason, "idempotency_conflict");
  assert.equal(recorded.length, 1);
});

test("offline queue stays pending without recorder, drains in seq order when bound", async () => {
  const { svc, bind, ev } = fixture({ progressRecorder: null });
  const dev = await bind();
  const e1 = ev({ positionSeconds: 200 });
  const e2 = ev({ positionSeconds: 300, completed: true });
  const out = await svc.sync(learner, { ...dev, events: [e1, e2] });
  assert.deepEqual(out.results.map((r) => r.status), ["pending", "pending"]);
  assert.equal(out.recorderBound, false);
  assert.equal(out.queue.pending, 2);
  // Nothing is claimed recorded or completed while pending.
  const lesson = await svc.getLesson(learner, "lesson-2", { ...dev });
  assert.equal(lesson.recordedProgress, null);
  const status = await svc.getSyncStatus(learner, { ...dev });
  assert.ok(screenForSyncStatus(status, "bn").includes("অপেক্ষমাণ"));
  assert.ok(screenForSyncStatus(status, "bn").includes("2"));

  const order = [];
  svc.progressRecorder = { record: async (e) => {
    order.push(e.clientEventId);
    return { recorded: true, serverPositionSeconds: e.positionSeconds,
      serverCompleted: e.completed };
  } };
  const drained = await svc.sync(learner, { ...dev, events: [] });
  assert.deepEqual(order, [e1.clientEventId, e2.clientEventId]);
  assert.deepEqual(drained.results.map((r) => r.status),
    ["applied", "applied"]);
  assert.equal(drained.queue.pending, 0);
  const after = await svc.getLesson(learner, "lesson-2", { ...dev });
  assert.deepEqual(after.recordedProgress,
    { positionSeconds: 300, completed: true, source: "progress_recorder" });
});

test("conflict rules: stale position, already completed, out-of-order seq", async () => {
  const { svc, bind, ev } = fixture();
  const dev = await bind();
  await svc.sync(learner, { ...dev, events: [ev({ positionSeconds: 500 })] });
  const stale = await svc.sync(learner,
    { ...dev, events: [ev({ positionSeconds: 100 })] });
  assert.equal(stale.results[0].status, "conflict");
  assert.equal(stale.results[0].reason, "stale_position");

  await svc.sync(learner,
    { ...dev, events: [ev({ positionSeconds: 600, completed: true })] });
  const uncomplete = await svc.sync(learner,
    { ...dev, events: [ev({ positionSeconds: 700, completed: false })] });
  assert.equal(uncomplete.results[0].status, "conflict");
  assert.equal(uncomplete.results[0].reason, "already_completed");

  const late = ev({ positionSeconds: 800, completed: true });
  late.clientSeq = 1; // regressed sequence, new event id
  const ooo = await svc.sync(learner, { ...dev, events: [late] });
  assert.equal(ooo.results[0].status, "conflict");
  assert.equal(ooo.results[0].reason, "out_of_order");

  const lesson = await svc.getLesson(learner, "lesson-2", { ...dev });
  assert.equal(lesson.recordedProgress.positionSeconds, 600);
  assert.equal(lesson.recordedProgress.completed, true);
});

test("completion at a lower position is accepted; position stays at the max", async () => {
  const { svc, bind, ev } = fixture();
  const dev = await bind();
  await svc.sync(learner, { ...dev, events: [ev({ positionSeconds: 500 })] });
  const done = await svc.sync(learner,
    { ...dev, events: [ev({ positionSeconds: 450, completed: true })] });
  assert.equal(done.results[0].status, "applied");
  const lesson = await svc.getLesson(learner, "lesson-2", { ...dev });
  assert.equal(lesson.recordedProgress.positionSeconds, 500);
  assert.equal(lesson.recordedProgress.completed, true);
});

test("batch partial success is honest per event; oversized batch refused", async () => {
  const { svc, bind, ev } = fixture();
  const dev = await bind();
  const good = ev();
  const bad = ev({ positionSeconds: -5 });
  const unkeyable = { lessonId: "lesson-2", clientSeq: 99,
    positionSeconds: 10, completed: false };
  const out = await svc.sync(learner, { ...dev, events: [bad, good, unkeyable] });
  assert.deepEqual(out.results.map((r) => r.status),
    ["rejected", "applied", "rejected"]);
  assert.equal(out.counts.applied, 1);
  assert.equal(out.counts.rejected, 2);
  const huge = Array.from({ length: 101 }, () => ev());
  assert.equal(await acode(() => svc.sync(learner, { ...dev, events: huge })),
    "BATCH_TOO_LARGE");
  assert.equal(await acode(() => svc.sync(learner, { ...dev, events: "x" })),
    "VALIDATION");
});

test("recorder refusal rejects, recorder error pends; mirror never invents", async () => {
  const { svc, bind, ev } = fixture();
  const dev = await bind();
  const refused = await svc.sync(learner,
    { ...dev, events: [ev({ lessonId: "lesson-refused", completed: true })] });
  assert.equal(refused.results[0].status, "rejected");
  assert.equal(refused.results[0].reason, "recorder_refused");
  const errored = await svc.sync(learner,
    { ...dev, events: [ev({ lessonId: "lesson-error", completed: true })] });
  assert.equal(errored.results[0].status, "pending");
  assert.equal(errored.results[0].reason, "recorder_error");
  assert.equal(svc.counts(learner).progress, 0);
});

test("guardian sees summary only; unverified and unbound are refused honestly", async () => {
  const { svc } = fixture();
  const home = await svc.getHome(guardian, { learnerId: "learner-1" });
  assert.equal(home.summaryOnly, true);
  assert.equal(home.counts.total, 3);
  assert.equal(home.queue, undefined);
  assert.equal(home.preferences, undefined);
  assert.ok(screenForMobileHome(home, "bn").includes("সারাংশ"));
  assert.equal(await acode(() => svc.getHome(guardian,
    { learnerId: "learner-2" })), "FORBIDDEN");
  assert.equal(await acode(() => svc.getHome(guardian, {})), "VALIDATION");
  assert.equal(await acode(() => svc.getLesson(guardian, "lesson-1")),
    "FORBIDDEN");
  const bare = new MobileLearningService({
    lessonCatalog: { getMobileHome: async () => ({ lessons: [] }) },
  });
  assert.equal(await acode(() => bare.getHome(guardian,
    { learnerId: "learner-1" })), "GUARDIAN_LINK_UNAVAILABLE");
});

test("teacher gets own home; layout rotates without losing state", async () => {
  const { svc } = fixture();
  const narrow = await svc.getHome(teacher, { width: 320 });
  const wide = await svc.getHome(teacher, { width: 900 });
  assert.deepEqual(narrow.counts, wide.counts);
  assert.equal(narrow.nextLessonId, wide.nextLessonId);
  assert.equal(wide.layout.breakpoint, "wide");
  assert.equal(wide.layout.columns, 2);
  assert.equal(wide.queue, null); // teachers do not submit learner progress
  assert.equal(layoutForWidth(240).breakpoint, "compact");
  assert.equal(layoutForWidth(360).breakpoint, "regular");
  assert.equal(layoutForWidth(undefined).width, 360);
  assert.equal(layoutForWidth(320).touchTargetPx, 44);
});

test("push subscription keeps only the subscription id; unbound is blocked", async () => {
  const { svc, bind } = fixture();
  const dev = await bind();
  assert.equal(await acode(() => svc.subscribePush(learner,
    { ...dev, pushToken: "push-secret-1" })), "PUSH_UNAVAILABLE");
  svc.pushPort = { register: async () => ({ subscriptionId: "sub-1" }) };
  const out = await svc.subscribePush(learner,
    { ...dev, pushToken: "push-secret-1" });
  assert.deepEqual(out, { deviceId: "dev-1", subscribed: true });
  assert.ok(!JSON.stringify(svc.state).includes("push-secret-1"));
  assert.equal(svc.counts(learner).pushSubs, 1);
});

test("routes flow matches screens bn/en; status codes honest; 404/405", async () => {
  const { svc } = fixture();
  const handle = createMobileLearningRoutes(svc);
  assert.equal(MOBILE_LEARNING_ROUTES.length, 10);
  const reg = await handle({ method: "POST", path: "/api/learning/mobile/devices",
    actor: learner, body: { deviceId: "dev-1" } });
  assert.equal(reg.status, 201);
  const token = reg.body.data.deviceToken;
  const prog = await handle({ method: "POST",
    path: "/api/learning/mobile/progress", actor: learner,
    body: { deviceId: "dev-1", deviceToken: token, clientEventId: "ev-r1",
      lessonId: "lesson-2", clientSeq: 1, positionSeconds: 200,
      completed: false } });
  assert.equal(prog.status, 201);
  assert.equal(prog.body.data.status, "applied");
  assert.equal(prog.body.data.recordedProgress.positionSeconds, 200);

  const home = await handle({ method: "GET", path: "/api/learning/mobile/home",
    actor: learner, query: { width: "320" } });
  assert.equal(home.status, 200);
  const bn = await handle({ method: "GET", path: "/api/learning/mobile/home",
    actor: learner, query: { format: "screen" } });
  assert.ok(bn.body.html.includes("মোবাইল শেখা"));
  assert.ok(bn.body.html.includes(String(home.body.data.counts.total)));
  assert.ok(bn.body.html.includes("min-height:44px"));
  assert.ok(bn.body.html.includes("overflow-wrap:anywhere"));
  const en = await handle({ method: "GET", path: "/api/learning/mobile/home",
    actor: learner, query: { format: "screen", locale: "en" } });
  assert.ok(en.body.html.includes("Mobile learning"));
  assert.ok(bottomNavigation("en", "queue", { pending: 3 }).includes("(3)"));

  const missing = await handle({ method: "GET", path: "/api/nope",
    actor: learner });
  assert.equal(missing.status, 404);
  const wrong = await handle({ method: "DELETE",
    path: "/api/learning/mobile/home", actor: learner });
  assert.equal(wrong.status, 405);
});

test("single progress without recorder is 202 pending, never claimed applied", async () => {
  const { svc } = fixture({ progressRecorder: null });
  const handle = createMobileLearningRoutes(svc);
  const reg = await handle({ method: "POST", path: "/api/learning/mobile/devices",
    actor: learner, body: { deviceId: "dev-1" } });
  const prog = await handle({ method: "POST",
    path: "/api/learning/mobile/progress", actor: learner,
    body: { deviceId: "dev-1", deviceToken: reg.body.data.deviceToken,
      clientEventId: "ev-p1", lessonId: "lesson-2", clientSeq: 1,
      positionSeconds: 200, completed: true } });
  assert.equal(prog.status, 202);
  assert.equal(prog.body.data.status, "pending");
  assert.equal(prog.body.data.recordedProgress, null);
  assert.equal(prog.body.data.queue.pending, 1);
});
