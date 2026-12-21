// Mobile-learning Security (step 360): abuse attempts run for
// real — pulling another learner's data through the mobile API and
// faking a device identity to seize a session are the named
// attacks; every attempt must be refused.
import { test } from "node:test";
import assert from "node:assert/strict";
import { MobileLearningService, MAX_FAILED_TOKEN_ATTEMPTS } from "../service.js";
import { createMobileLearningRoutes } from "../routes.js";

const learner = { tenantId: "t1", userId: "learner-1", role: "learner" };
const other = { tenantId: "t1", userId: "learner-2", role: "learner" };
const teacher = { tenantId: "t1", userId: "teacher-1", role: "teacher" };
const guardian = { tenantId: "t1", userId: "guardian-1", role: "guardian" };
const admin = { tenantId: "t1", userId: "admin-1", role: "admin" };
const ops = { tenantId: "t1", userId: "ops-1", role: "ops", isOps: true };
const BASE = Date.UTC(2026, 0, 5, 12, 0, 0);

const acode = async (fn) => { try { await fn(); } catch (e) { return e.code; } return null; };

function fixture(over = {}) {
  const svc = new MobileLearningService({
    lessonCatalog: {
      getMobileHome: async () => ({ lessons: [
        { lessonId: "lesson-1", titleBn: "পাঠ", titleEn: "Lesson",
          state: "in_progress", positionSeconds: 10 },
      ] }),
      getLesson: async ({ lessonId }) => lessonId === "lesson-1"
        ? { lessonId, titleBn: "পাঠ", titleEn: "Lesson",
            state: "in_progress", positionSeconds: 10,
            durationSeconds: 900, mediaVariants: [] }
        : null,
    },
    progressRecorder: { record: async (ev) => ({
      recorded: true, serverPositionSeconds: ev.positionSeconds,
      serverCompleted: ev.completed }) },
    deviceRegistry: { verify: async ({ deviceId }) => deviceId.startsWith("dev-") },
    guardianLinks: {
      isVerifiedGuardian: async (t, g, l) =>
        t === "t1" && g === "guardian-1" && l === "learner-1",
    },
    now: () => BASE,
    ...over,
  });
  const bind = async (actor = learner, deviceId = "dev-1") => {
    const reg = await svc.registerDevice(actor, { deviceId });
    return { deviceId, deviceToken: reg.deviceToken };
  };
  return { svc, bind };
}

test("another learner's data cannot be pulled through the mobile API", async () => {
  const { svc, bind } = fixture();
  const dev = await bind();
  await svc.sync(learner, { ...dev, events: [
    { clientEventId: "ev-1", lessonId: "lesson-1", clientSeq: 1,
      positionSeconds: 100, completed: false }] });
  assert.equal(await acode(() => svc.getHome(other,
    { learnerId: "learner-1" })), "FORBIDDEN");
  // Another learner presenting the victim's device id + stolen token
  // still fails: the binding belongs to the victim's account.
  assert.equal(await acode(() => svc.sync(other, { ...dev, events: [] })),
    "DEVICE_BINDING_INVALID");
  assert.equal(await acode(() => svc.getSyncStatus(other, { ...dev })),
    "DEVICE_BINDING_INVALID");
  assert.equal(await acode(() => svc.getLesson(other, "lesson-1", { ...dev })),
    "DEVICE_BINDING_INVALID");
  const own = await svc.getHome(other);
  assert.deepEqual(own.queue, { applied: 0, conflict: 0, rejected: 0, pending: 0 });
});

test("teacher, guardian, admin and ops cannot write learner progress", async () => {
  const { svc, bind } = fixture();
  for (const actor of [teacher, guardian, admin, ops]) {
    assert.equal(await acode(() => svc.sync(actor,
      { deviceId: "dev-1", deviceToken: "x", events: [] })), "FORBIDDEN");
    assert.equal(await acode(() => svc.submitProgress(actor,
      { deviceId: "dev-1", deviceToken: "x", clientEventId: "ev-1",
        lessonId: "lesson-1", clientSeq: 1, positionSeconds: 1,
        completed: true })), "FORBIDDEN");
  }
  assert.equal(await acode(() => svc.registerDevice(guardian,
    { deviceId: "dev-1" })), "FORBIDDEN");
  assert.equal(await acode(() => svc.getHome(admin)), "FORBIDDEN");
  assert.equal(await acode(() => svc.getHome(ops)), "FORBIDDEN");
  assert.equal(await acode(() => svc.getLesson(admin, "lesson-1")), "FORBIDDEN");
  const dev = await bind(teacher, "dev-t");
  assert.ok(dev.deviceToken); // teacher may bind own device, still no writes
  assert.equal(await acode(() => svc.sync(teacher, { ...dev, events: [] })),
    "FORBIDDEN");
});

test("cross-tenant binding, queue and progress are invisible", async () => {
  const { svc, bind } = fixture();
  const dev = await bind();
  await svc.sync(learner, { ...dev, events: [
    { clientEventId: "ev-1", lessonId: "lesson-1", clientSeq: 1,
      positionSeconds: 100, completed: true }] });
  const alien = { tenantId: "t2", userId: "learner-1", role: "learner" };
  assert.equal(await acode(() => svc.sync(alien, { ...dev, events: [] })),
    "DEVICE_BINDING_INVALID");
  assert.equal(await acode(() => svc.revokeDevice(alien, "dev-1")), "NOT_FOUND");
  assert.deepEqual(svc.counts(alien),
    { sessions: 0, preferences: 0, variants: 0, queue: 0, progress: 0,
      pushSubs: 0, audit: 0 });
  const home = await svc.getHome(alien);
  assert.equal(home.queue.applied, 0);
});

test("fake device identity: unverified or unbound registry makes no binding", async () => {
  const { svc } = fixture();
  assert.equal(await acode(() => svc.registerDevice(learner,
    { deviceId: "stolen-phone" })), "DEVICE_NOT_VERIFIED");
  assert.equal(svc.counts(learner).sessions, 0);
  const bare = new MobileLearningService({});
  assert.equal(await acode(() => bare.registerDevice(learner,
    { deviceId: "dev-1" })), "DEVICE_REGISTRY_UNAVAILABLE");
  assert.equal(bare.counts(learner).sessions, 0);
  const down = fixture({ deviceRegistry: {
    verify: async () => { throw new Error("down"); } } }).svc;
  assert.equal(await acode(() => down.registerDevice(learner,
    { deviceId: "dev-1" })), "DEVICE_REGISTRY_UNAVAILABLE");
});

test("wrong tokens are counted, lock the binding, rotation kills the old token", async () => {
  const { svc, bind } = fixture();
  const dev = await bind();
  for (let i = 0; i < MAX_FAILED_TOKEN_ATTEMPTS - 1; i += 1)
    assert.equal(await acode(() => svc.sync(learner,
      { deviceId: "dev-1", deviceToken: "wrong", events: [] })),
      "DEVICE_BINDING_INVALID");
  assert.equal(await acode(() => svc.sync(learner,
    { deviceId: "dev-1", deviceToken: "wrong", events: [] })),
    "DEVICE_LOCKED");
  // Even the correct token is refused while locked.
  assert.equal(await acode(() => svc.sync(learner, { ...dev, events: [] })),
    "DEVICE_LOCKED");
  const rotated = await svc.registerDevice(learner, { deviceId: "dev-1" });
  assert.notEqual(rotated.deviceToken, dev.deviceToken);
  assert.equal(await acode(() => svc.sync(learner, { ...dev, events: [] })),
    "DEVICE_BINDING_INVALID"); // old token dead
  const ok = await svc.sync(learner,
    { deviceId: "dev-1", deviceToken: rotated.deviceToken, events: [] });
  assert.equal(ok.queue.pending, 0);
});

test("revoked device token dies at once; device list carries no secrets", async () => {
  const { svc, bind } = fixture();
  const dev = await bind();
  const list = await svc.listDevices(learner);
  assert.equal(list.devices.length, 1);
  assert.ok(!JSON.stringify(list).includes(dev.deviceToken));
  assert.ok(!JSON.stringify(list).includes("tokenHash"));
  await svc.revokeDevice(learner, "dev-1");
  assert.equal(await acode(() => svc.sync(learner, { ...dev, events: [] })),
    "DEVICE_BINDING_INVALID");
  assert.equal((await svc.listDevices(learner)).devices.length, 0);
  assert.equal(await acode(() => svc.revokeDevice(other, "dev-1")), "NOT_FOUND");
});

test("device limit and idempotent replay never re-shows the token", async () => {
  const { svc, bind } = fixture();
  const first = await svc.registerDevice(learner,
    { deviceId: "dev-1", idempotencyKey: "reg-1" });
  const replay = await svc.registerDevice(learner,
    { deviceId: "dev-1", idempotencyKey: "reg-1" });
  assert.equal(replay.duplicate, true);
  assert.equal(replay.deviceToken, null);
  assert.equal(replay.tokenShown, false);
  assert.equal(await acode(() => svc.registerDevice(learner,
    { deviceId: "dev-2", idempotencyKey: "reg-1" })), "IDEMPOTENCY_CONFLICT");
  for (const id of ["dev-2", "dev-3", "dev-4", "dev-5"]) await bind(learner, id);
  assert.equal(await acode(() => svc.registerDevice(learner,
    { deviceId: "dev-6" })), "DEVICE_LIMIT");
  assert.ok(first.deviceToken);
});

test("mass assignment dropped: body tenant/role/location never reach the service", async () => {
  const { svc } = fixture();
  const handle = createMobileLearningRoutes(svc);
  const reg = await handle({ method: "POST",
    path: "/api/learning/mobile/devices", actor: learner,
    body: { deviceId: "dev-1", tenantId: "t2", role: "admin",
      location: "23.7,90.4", model: "Phone X", serial: "IMEI-1" } });
  assert.equal(reg.status, 201);
  const session = svc.state.sessions[0];
  assert.equal(session.tenantId, "t1");
  assert.ok(!("location" in session) && !("model" in session) &&
    !("serial" in session));
  const prog = await handle({ method: "POST",
    path: "/api/learning/mobile/sync", actor: learner,
    body: { deviceId: "dev-1", deviceToken: reg.body.data.deviceToken,
      tenantId: "t2", events: [
        { clientEventId: "ev-1", lessonId: "lesson-1", clientSeq: 1,
          positionSeconds: 50, completed: false, tenantId: "t2",
          learnerId: "learner-2", role: "admin" }] } });
  assert.equal(prog.body.data.results[0].status, "applied");
  assert.equal(svc.state.queue[0].tenantId, "t1");
  assert.equal(svc.state.queue[0].learnerId, "learner-1");
  assert.ok(!JSON.stringify(svc.state.audit).includes(reg.body.data.deviceToken));
  assert.ok(!JSON.stringify(svc.state).includes(reg.body.data.deviceToken));
});

test("audit failure rolls back registration and sync — no partial writes", async () => {
  const { svc, bind } = fixture({
    auditSink: () => { throw new Error("audit down"); },
  });
  assert.equal(await acode(() => svc.registerDevice(learner,
    { deviceId: "dev-1" })), "AUDIT_UNAVAILABLE");
  assert.equal(svc.counts(learner).sessions, 0);

  const ok = fixture();
  const dev = await ok.bind();
  ok.svc.auditSink = () => { throw new Error("audit down"); };
  assert.equal(await acode(() => ok.svc.sync(learner, { ...dev, events: [
    { clientEventId: "ev-1", lessonId: "lesson-1", clientSeq: 1,
      positionSeconds: 100, completed: true }] })), "AUDIT_UNAVAILABLE");
  assert.equal(ok.svc.counts(learner).queue, 0);
  assert.equal(ok.svc.counts(learner).progress, 0);
});

test("unauthenticated and malformed actors are refused before anything else", async () => {
  const { svc } = fixture();
  assert.equal(await acode(() => svc.getHome(null)), "UNAUTHENTICATED");
  assert.equal(await acode(() => svc.getHome({})), "VALIDATION");
  assert.equal(await acode(() => svc.sync(learner,
    { deviceId: "dev-1", events: [] })), "DEVICE_BINDING_INVALID");
  const handle = createMobileLearningRoutes(svc);
  const res = await handle({ method: "GET", path: "/api/learning/mobile/home",
    actor: null });
  assert.equal(res.status, 401);
  assert.ok(res.body.error.message.bn.length > 0);
  assert.ok(res.body.error.message.en.length > 0);
});
