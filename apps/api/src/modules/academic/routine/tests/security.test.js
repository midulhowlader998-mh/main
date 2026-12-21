// Step 240 Security: attacks run directly at service/API level,
// bypassing the screen. Child schedule visibility is member-only.
import { test } from "node:test";
import assert from "node:assert/strict";
import { RoutineService } from "../service.js";
import { createRoutineRoutes } from "../routes.js";

const admin = { accountId: "admin-1", tenantId: "t1", role: "admin" };
const otherAdmin = { accountId: "admin-9", tenantId: "t2", role: "admin" };
const teacher1 = { accountId: "teacher-1", tenantId: "t1", role: "teacher" };
const studentA = { accountId: "student-1", tenantId: "t1", role: "student",
  classIds: ["class-6"], sectionIds: ["sec-a"] };
const outsider = { accountId: "student-9", tenantId: "t1", role: "student",
  classIds: ["class-9"], sectionIds: ["sec-z"] };
const ops = { accountId: "ops-1", tenantId: "t1", role: "viewer",
  isOps: true };

const base = { tenantId: "t1", actor: admin, institutionId: "inst-1",
  academicYear: 2026, nameBn: "সাধারণ রুটিন", nameEn: "General routine" };
const slot = (over = {}) => ({ tenantId: "t1", actor: admin,
  classId: "class-6", sectionId: "sec-a", subjectId: "math",
  subjectNameBn: "গণিত", subjectNameEn: "Mathematics",
  teacherId: "teacher-1", mode: "physical", roomId: "room-1",
  dayOfWeek: 1, periodOrdinal: 1, startTime: "09:00", endTime: "09:45",
  ...over });
const throws = (fn, code) =>
  assert.throws(fn, (e) => e.code === code, `expected ${code}`);

function published() {
  const s = new RoutineService();
  const r = s.createRoutine(base);
  const a = s.addSlot({ ...slot(), routineId: r.id });
  s.addSlot({ ...slot({ sectionId: "sec-b", teacherId: "teacher-2",
    roomId: "room-2" }), routineId: r.id });
  s.publishRoutine({ tenantId: "t1", actor: admin, routineId: r.id });
  return { s, r, a };
}

test("240: cross-tenant read/edit/publish/audit are NOT_FOUND", () => {
  const { s, r, a } = published();
  for (const fn of [
    () => s.getRoutine({ tenantId: "t2", actor: otherAdmin, routineId: r.id }),
    () => s.getRoutine({ tenantId: "t1", actor: otherAdmin, routineId: r.id }),
    () => s.updateRoutine({ tenantId: "t2", actor: otherAdmin,
      routineId: r.id, nameBn: "হ্যাক" }),
    () => s.reviseRoutine({ tenantId: "t2", actor: otherAdmin,
      routineId: r.id }),
    () => s.addSubstitution({ tenantId: "t2", actor: otherAdmin,
      routineId: r.id, slotId: a.id, date: "2026-12-21",
      substituteTeacherId: "teacher-3" }),
    () => s.auditForRoutine({ tenantId: "t2", actor: otherAdmin,
      routineId: r.id }),
  ]) throws(fn, "NOT_FOUND");
  assert.equal(s.listRoutines({ tenantId: "t2", actor: otherAdmin,
    institutionId: "inst-1" }).total, 0);
});

test("240: non-managers cannot create, edit, publish or substitute", () => {
  const { s, r, a } = published();
  for (const actor of [teacher1, studentA,
    { accountId: "staff-1", tenantId: "t1", role: "staff" }, ops]) {
    throws(() => s.createRoutine({ ...base, actor, nameBn: "অন্য",
      nameEn: "Other" }), "FORBIDDEN");
    throws(() => s.reviseRoutine({ tenantId: "t1", actor, routineId: r.id }),
      "FORBIDDEN");
    throws(() => s.addSubstitution({ tenantId: "t1", actor,
      routineId: r.id, slotId: a.id, date: "2026-12-21",
      substituteTeacherId: "teacher-3" }), "FORBIDDEN");
  }
  throws(() => s.getRoutine({ tenantId: "t1", actor: null, routineId: r.id }),
    "UNAUTHENTICATED");
  // Ops may read, never mutate (above).
  assert.equal(s.getRoutine({ tenantId: "t1", actor: ops,
    routineId: r.id }).slotCount, 2);
});

test("240: child schedule — other section invisible, no full board", () => {
  const { s, r } = published();
  throws(() => s.getRoutine({ tenantId: "t1", actor: outsider,
    routineId: r.id }), "NOT_FOUND");
  const mine = s.getRoutine({ tenantId: "t1", actor: studentA,
    routineId: r.id });
  assert.equal(mine.slotCount, 1);
  assert.ok(!JSON.stringify(mine).includes("sec-b"));
  assert.ok(!JSON.stringify(mine).includes("teacher-2"));
  // Teacher likewise sees only own periods, not the whole board.
  const own = s.getRoutine({ tenantId: "t1", actor: teacher1,
    routineId: r.id });
  assert.equal(own.slotCount, 1);
  assert.ok(!JSON.stringify(own).includes("sec-b"));
});

test("240: mass-assignment via API body cannot publish or retenant", async () => {
  const s = new RoutineService();
  const handle = createRoutineRoutes(s);
  const asStudent = await handle({ method: "POST",
    path: "/api/academic/routines", actor: studentA, tenantId: "t1",
    body: { institutionId: "inst-1", academicYear: 2026, nameBn: "x",
      nameEn: "x", role: "admin", isOps: true } });
  assert.equal(asStudent.status, 403);
  const created = await handle({ method: "POST",
    path: "/api/academic/routines", actor: admin, tenantId: "t1",
    body: { institutionId: "inst-1", academicYear: 2026,
      nameBn: "সাধারণ রুটিন", nameEn: "General routine",
      status: "published", publishedVersion: 99, tenantId: "t2" } });
  assert.equal(created.body.data.status, "draft");
  assert.equal(created.body.data.publishedVersion, 0);
  assert.equal(created.body.data.tenantId, "t1");
  // Conflict warning cannot be bypassed with a force flag.
  const id = created.body.data.id;
  await handle({ method: "POST", path: `/api/academic/routines/${id}/slots`,
    actor: admin, tenantId: "t1", body: slot() });
  await handle({ method: "POST", path: `/api/academic/routines/${id}/slots`,
    actor: admin, tenantId: "t1",
    body: slot({ sectionId: "sec-b", roomId: "room-2" }) });
  const forced = await handle({ method: "POST",
    path: `/api/academic/routines/${id}/publish`, actor: admin,
    tenantId: "t1", body: { force: true, ignoreConflicts: true } });
  assert.equal(forced.status, 409);
  assert.equal(forced.body.error.code, "ROUTINE_CONFLICT");
  assert.ok(forced.body.error.detail.conflicts.length >= 1);
});

test("240: draft revision never leaks to students or teachers", () => {
  const { s, r, a } = published();
  s.reviseRoutine({ tenantId: "t1", actor: admin, routineId: r.id });
  s.updateSlot({ tenantId: "t1", actor: admin, routineId: r.id,
    slotId: a.id, roomId: "room-secret", startTime: "07:00",
    endTime: "07:45" });
  for (const actor of [studentA, teacher1]) {
    const v = s.getRoutine({ tenantId: "t1", actor, routineId: r.id });
    assert.ok(!JSON.stringify(v).includes("room-secret"));
    assert.ok(!JSON.stringify(v).includes("07:00"));
  }
});

test("240: audit is manager/ops only and carries no idempotency key", () => {
  const s = new RoutineService();
  const r = s.createRoutine({ ...base, idempotencyKey: "secret-key-1" });
  s.addSlot({ ...slot(), routineId: r.id, idempotencyKey: "secret-key-2" });
  s.publishRoutine({ tenantId: "t1", actor: admin, routineId: r.id });
  throws(() => s.auditForRoutine({ tenantId: "t1", actor: teacher1,
    routineId: r.id }), "FORBIDDEN");
  throws(() => s.listNotifications({ tenantId: "t1", actor: studentA,
    routineId: r.id }), "FORBIDDEN");
  const audit = s.auditForRoutine({ tenantId: "t1", actor: admin,
    routineId: r.id });
  assert.deepEqual(audit.map((x) => x.action),
    ["routine.create", "routine.slot.add", "routine.publish"]);
  assert.ok(!JSON.stringify(audit).includes("secret-key"));
});

test("240: mutation rate limit stops brute-force editing", () => {
  let t = new Date("2026-12-21T00:00:00Z").getTime();
  const s = new RoutineService({ now: () => new Date(t) });
  const r = s.createRoutine(base);
  for (let i = 0; i < 119; i++)
    s.addSlot({ ...slot({ dayOfWeek: i % 7, periodOrdinal: (i % 20) + 1 }),
      routineId: r.id });
  throws(() => s.addSlot({ ...slot(), routineId: r.id }), "RATE_LIMITED");
  t += 61_000;
  assert.ok(s.addSlot({ ...slot({ dayOfWeek: 3 }), routineId: r.id }).id);
});

test("240: guessing the routine name as id yields nothing", () => {
  const { s } = published();
  throws(() => s.getRoutine({ tenantId: "t1", actor: admin,
    routineId: "General routine" }), "NOT_FOUND");
});
