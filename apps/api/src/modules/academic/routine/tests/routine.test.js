// Steps 236-239 QA: design rules, core flow, screen/API, edge cases.
import { test } from "node:test";
import assert from "node:assert/strict";
import { RoutineService, computeConflicts } from "../service.js";
import { createRoutineRoutes } from "../routes.js";
import { screenForRoutine } from "../screen.js";

const admin = { accountId: "admin-1", tenantId: "t1", role: "admin" };
const teacher1 = { accountId: "teacher-1", tenantId: "t1", role: "teacher" };
const teacher2 = { accountId: "teacher-2", tenantId: "t1", role: "teacher" };
const studentA = { accountId: "student-1", tenantId: "t1", role: "student",
  classIds: ["class-6"], sectionIds: ["sec-a"] };
const studentB = { accountId: "student-2", tenantId: "t1", role: "student",
  classIds: ["class-6"], sectionIds: ["sec-b"] };
const guardianA = { accountId: "guardian-1", tenantId: "t1",
  role: "guardian", classIds: ["class-6"], sectionIds: ["sec-a"] };

const base = { tenantId: "t1", actor: admin, institutionId: "inst-1",
  academicYear: 2026, nameBn: "সাধারণ রুটিন", nameEn: "General routine" };
const slot = (over = {}) => ({ tenantId: "t1", actor: admin,
  kind: "lesson", classId: "class-6", sectionId: "sec-a",
  subjectId: "math", subjectNameBn: "গণিত", subjectNameEn: "Mathematics",
  teacherId: "teacher-1", mode: "physical", roomId: "room-1",
  roomLabel: "১০১", dayOfWeek: 1, periodOrdinal: 1,
  startTime: "09:00", endTime: "09:45", ...over });
const throws = (fn, code) =>
  assert.throws(fn, (e) => e.code === code, `expected ${code}`);

function published(s = new RoutineService()) {
  const r = s.createRoutine(base);
  const a = s.addSlot({ ...slot(), routineId: r.id });
  const b = s.addSlot({ ...slot({ sectionId: "sec-b", subjectId: "bangla",
    subjectNameBn: "বাংলা", subjectNameEn: "Bangla",
    teacherId: "teacher-2", roomId: "room-2", roomLabel: "১০২" }),
    routineId: r.id });
  const c = s.addSlot({ ...slot({ periodOrdinal: 2, startTime: "09:45",
    endTime: "10:30", subjectId: "english", subjectNameBn: "ইংরেজি",
    subjectNameEn: "English", teacherId: "teacher-2" }), routineId: r.id });
  s.publishRoutine({ tenantId: "t1", actor: admin, routineId: r.id });
  return { s, r, a, b, c };
}

// ---- 237 core flow ------------------------------------------------------
test("237: draft -> slots -> publish -> role-scoped reads, counts", () => {
  const { s, r } = published();
  const adminView = s.getRoutine({ tenantId: "t1", actor: admin,
    routineId: r.id });
  assert.equal(adminView.status, "published");
  assert.equal(adminView.publishedVersion, 1);
  assert.equal(adminView.slotCount, 3);
  // Student/guardian see only their own section's published periods.
  for (const actor of [studentA, guardianA]) {
    const v = s.getRoutine({ tenantId: "t1", actor, routineId: r.id });
    assert.equal(v.slotCount, 2);
    assert.ok(v.slots.every((x) => x.sectionId === "sec-a"));
  }
  assert.equal(s.getRoutine({ tenantId: "t1", actor: studentB,
    routineId: r.id }).slotCount, 1);
  // Teacher sees only own periods.
  assert.equal(s.getRoutine({ tenantId: "t1", actor: teacher1,
    routineId: r.id }).slotCount, 1);
  assert.equal(s.getRoutine({ tenantId: "t1", actor: teacher2,
    routineId: r.id }).slotCount, 2);
  assert.deepEqual(s.counts({ tenantId: "t1", actor: admin,
    institutionId: "inst-1", academicYear: 2026 }),
    { routines: 1, draft: 0, published: 1, slots: 3,
      publishedVersions: 1, conflicts: 0, activeSubstitutions: 0,
      pendingNotifications: 1 });
  // Publish notification is a pending outbox intent, not a sent claim.
  const [n] = s.listNotifications({ tenantId: "t1", actor: admin,
    routineId: r.id });
  assert.equal(n.status, "pending");
  assert.deepEqual(n.sectionIds.sort(), ["sec-a", "sec-b"]);
});

test("237: draft is invisible to student/teacher until published", () => {
  const s = new RoutineService();
  const r = s.createRoutine(base);
  s.addSlot({ ...slot(), routineId: r.id });
  throws(() => s.getRoutine({ tenantId: "t1", actor: studentA,
    routineId: r.id }), "NOT_FOUND");
  throws(() => s.getRoutine({ tenantId: "t1", actor: teacher1,
    routineId: r.id }), "NOT_FOUND");
  assert.equal(s.listRoutines({ tenantId: "t1", actor: studentA,
    institutionId: "inst-1" }).total, 0);
});

test("237: teacher, section and room conflicts block publish", () => {
  const s = new RoutineService();
  const r = s.createRoutine(base);
  s.addSlot({ ...slot(), routineId: r.id });
  // Same teacher, overlapping clock time, different period number.
  s.addSlot({ ...slot({ sectionId: "sec-b", roomId: "room-9",
    periodOrdinal: 7, startTime: "09:30", endTime: "10:15" }),
    routineId: r.id });
  // Same room as first slot, another teacher/section.
  s.addSlot({ ...slot({ classId: "class-7", sectionId: "sec-c",
    teacherId: "teacher-9", startTime: "09:15", endTime: "10:00" }),
    routineId: r.id });
  // Same section as first slot, another teacher/room.
  s.addSlot({ ...slot({ teacherId: "teacher-8", roomId: "room-8",
    startTime: "09:10", endTime: "09:50" }), routineId: r.id });
  const check = s.checkConflicts({ tenantId: "t1", actor: admin,
    routineId: r.id });
  assert.deepEqual([...new Set(check.conflicts.map((c) => c.type))].sort(),
    ["room", "section", "teacher"]);
  assert.throws(() => s.publishRoutine({ tenantId: "t1", actor: admin,
    routineId: r.id }),
    (e) => e.code === "ROUTINE_CONFLICT" && e.extra.conflicts.length >= 3);
  assert.equal(s.getRoutine({ tenantId: "t1", actor: admin,
    routineId: r.id }).status, "draft");
});

test("237: adjacent periods and online rooms do not false-conflict", () => {
  const slots = [
    { id: "1", kind: "lesson", classId: "c", sectionId: "a",
      teacherId: "t", mode: "physical", roomId: "r1", onlineRoomId: null,
      dayOfWeek: 1, startTime: "09:00", endTime: "09:45" },
    { id: "2", kind: "lesson", classId: "c", sectionId: "a",
      teacherId: "t", mode: "physical", roomId: "r1", onlineRoomId: null,
      dayOfWeek: 1, startTime: "09:45", endTime: "10:30" },
    { id: "3", kind: "lesson", classId: "c2", sectionId: "b",
      teacherId: "t2", mode: "online", roomId: null, onlineRoomId: "meet-1",
      dayOfWeek: 1, startTime: "09:00", endTime: "09:45" },
    { id: "4", kind: "lesson", classId: "c3", sectionId: "d",
      teacherId: "t3", mode: "online", roomId: null, onlineRoomId: "meet-1",
      dayOfWeek: 1, startTime: "09:00", endTime: "09:45" },
  ];
  assert.deepEqual(computeConflicts(slots).map((c) => c.type), ["room"]);
});

test("237: assignment checker enforces teacher-subject-class match", () => {
  const s = new RoutineService({ assignmentChecker: ({ teacherId,
    subjectId }) => !(teacherId === "teacher-1" && subjectId === "bangla") });
  const r = s.createRoutine(base);
  throws(() => s.addSlot({ ...slot({ subjectId: "bangla" }),
    routineId: r.id }), "ASSIGNMENT_MISMATCH");
  const ok = s.addSlot({ ...slot(), routineId: r.id });
  assert.ok(ok.id);
});

// ---- 238 screen / API ---------------------------------------------------
test("238: API flow, payload role/status dropped, bn/en screens", async () => {
  const s = new RoutineService();
  const handle = createRoutineRoutes(s);
  const created = await handle({ method: "POST",
    path: "/api/academic/routines", actor: admin, tenantId: "t1",
    body: { institutionId: "inst-1", academicYear: 2026,
      nameBn: "সাধারণ রুটিন", nameEn: "General routine",
      status: "published", tenantId: "evil", role: "owner" } });
  assert.equal(created.status, 201);
  assert.equal(created.body.data.status, "draft");
  assert.equal(created.body.data.tenantId, "t1");
  const id = created.body.data.id;
  const added = await handle({ method: "POST",
    path: `/api/academic/routines/${id}/slots`, actor: admin,
    tenantId: "t1", body: { ...slot(), tenantId: undefined,
      actor: undefined, status: "published" } });
  assert.equal(added.status, 201);
  const pub = await handle({ method: "POST",
    path: `/api/academic/routines/${id}/publish`, actor: admin,
    tenantId: "t1", body: {} });
  assert.equal(pub.status, 200);
  assert.equal(pub.body.data.publishedVersion, 1);
  const bn = await handle({ method: "GET",
    path: `/api/academic/routines/${id}`, actor: studentA, tenantId: "t1",
    query: {} });
  assert.match(bn.body.screen, /সোমবার/);
  assert.match(bn.body.screen, /গণিত/);
  assert.match(bn.body.screen, /প্রকাশিত/);
  assert.match(bn.body.screen, /min-height:44px/);
  const en = await handle({ method: "GET",
    path: `/api/academic/routines/${id}`, actor: studentA, tenantId: "t1",
    query: { locale: "en" } });
  assert.match(en.body.screen, /Monday/);
  assert.match(en.body.screen, /Mathematics/);
  const missing = await handle({ method: "GET",
    path: "/api/academic/routines/nope", actor: admin, tenantId: "t1" });
  assert.equal(missing.status, 404);
  const del = await handle({ method: "DELETE",
    path: `/api/academic/routines/${id}`, actor: admin, tenantId: "t1" });
  assert.equal(del.status, 405); // no hard-delete route for routines
});

test("238: empty screen is honest; names are HTML-escaped", () => {
  assert.match(screenForRoutine(null, "bn"), /এখনো কোনো রুটিন নেই/);
  const s = new RoutineService();
  const r = s.createRoutine({ ...base, nameBn: "<script>x</script>",
    nameEn: "X" });
  const html = screenForRoutine(
    s.getRoutine({ tenantId: "t1", actor: admin, routineId: r.id }), "bn");
  assert.ok(!html.includes("<script>"));
  assert.match(html, /এখনো কোনো পর্ব বসানো হয়নি/);
});

// ---- 239 edge cases -----------------------------------------------------
test("239: empty, subjectless, teacherless, roomless cannot publish", () => {
  const s = new RoutineService();
  const r = s.createRoutine(base);
  throws(() => s.publishRoutine({ tenantId: "t1", actor: admin,
    routineId: r.id }), "EMPTY_ROUTINE");
  const incomplete = s.addSlot({ ...slot({ subjectId: null,
    subjectNameBn: null, subjectNameEn: null }), routineId: r.id });
  assert.throws(() => s.publishRoutine({ tenantId: "t1", actor: admin,
    routineId: r.id }),
    (e) => e.code === "INCOMPLETE_SLOT" &&
      e.extra.slotIds.includes(incomplete.id));
  s.updateSlot({ tenantId: "t1", actor: admin, routineId: r.id,
    slotId: incomplete.id, subjectId: "math", teacherId: null });
  throws(() => s.publishRoutine({ tenantId: "t1", actor: admin,
    routineId: r.id }), "INCOMPLETE_SLOT");
  s.updateSlot({ tenantId: "t1", actor: admin, routineId: r.id,
    slotId: incomplete.id, teacherId: "teacher-1", mode: null,
    roomId: null });
  throws(() => s.publishRoutine({ tenantId: "t1", actor: admin,
    routineId: r.id }), "INCOMPLETE_SLOT");
  s.updateSlot({ tenantId: "t1", actor: admin, routineId: r.id,
    slotId: incomplete.id, mode: "online",
    onlineUrl: "https://meet.example.com/room-1" });
  assert.equal(s.publishRoutine({ tenantId: "t1", actor: admin,
    routineId: r.id }).status, "published");
});

test("239: break slot has no teacher/subject but section-conflicts", () => {
  const s = new RoutineService();
  const r = s.createRoutine(base);
  s.addSlot({ ...slot(), routineId: r.id });
  const brk = s.addSlot({ ...slot({ kind: "break", periodOrdinal: 2,
    startTime: "09:45", endTime: "10:00", mode: null, roomId: null }),
    routineId: r.id });
  assert.equal(brk.teacherId, null);
  assert.equal(brk.subjectId, null);
  s.addSlot({ ...slot({ kind: "break", periodOrdinal: 3,
    startTime: "09:50", endTime: "10:05", mode: null, roomId: null }),
    routineId: r.id });
  const check = s.checkConflicts({ tenantId: "t1", actor: admin,
    routineId: r.id });
  assert.deepEqual(check.conflicts.map((c) => c.type), ["section"]);
});

test("239: published is locked; revise keeps old version live; revert", () => {
  const { s, r, a } = published();
  throws(() => s.addSlot({ ...slot({ dayOfWeek: 2 }), routineId: r.id }),
    "ROUTINE_PUBLISHED");
  throws(() => s.removeSlot({ tenantId: "t1", actor: admin,
    routineId: r.id, slotId: a.id }), "ROUTINE_PUBLISHED");
  s.reviseRoutine({ tenantId: "t1", actor: admin, routineId: r.id });
  s.updateSlot({ tenantId: "t1", actor: admin, routineId: r.id,
    slotId: a.id, startTime: "08:00", endTime: "08:45" });
  // Student still sees published v1 time during revision.
  const during = s.getRoutine({ tenantId: "t1", actor: studentA,
    routineId: r.id });
  assert.equal(during.status, "published");
  assert.ok(during.slots.some((x) => x.startTime === "09:00"));
  assert.ok(!during.slots.some((x) => x.startTime === "08:00"));
  const v2 = s.publishRoutine({ tenantId: "t1", actor: admin,
    routineId: r.id });
  assert.equal(v2.publishedVersion, 2);
  assert.deepEqual(s.listVersions({ tenantId: "t1", actor: admin,
    routineId: r.id }).map((v) => [v.version, v.slotCount]),
    [[1, 3], [2, 3]]);
  // Revert to v1 lands as draft; v2 stays live until republished.
  const reverted = s.revertRoutine({ tenantId: "t1", actor: admin,
    routineId: r.id, version: 1 });
  assert.equal(reverted.status, "draft");
  assert.ok(reverted.slots.some((x) => x.startTime === "09:00"));
  assert.ok(s.getRoutine({ tenantId: "t1", actor: studentA,
    routineId: r.id }).slots.some((x) => x.startTime === "08:00"));
  assert.equal(s.publishRoutine({ tenantId: "t1", actor: admin,
    routineId: r.id }).publishedVersion, 3);
});

test("239: substitute teacher for a date, conflict and cancel", () => {
  const { s, r, a } = published();
  // 2026-12-21 is a Monday (dayOfWeek 1), matching slot a.
  const sub = s.addSubstitution({ tenantId: "t1", actor: admin,
    routineId: r.id, slotId: a.id, date: "2026-12-21",
    substituteTeacherId: "teacher-3", reason: "অসুস্থ" });
  assert.equal(sub.originalTeacherId, "teacher-1");
  const again = s.addSubstitution({ tenantId: "t1", actor: admin,
    routineId: r.id, slotId: a.id, date: "2026-12-21",
    substituteTeacherId: "teacher-3" });
  assert.equal(again.duplicate, true);
  // teacher-2 already teaches sec-b at the same time.
  throws(() => s.addSubstitution({ tenantId: "t1", actor: admin,
    routineId: r.id, slotId: a.id, date: "2026-12-28",
    substituteTeacherId: "teacher-2" }), "ROUTINE_CONFLICT");
  // Wrong weekday and self-substitution are invalid.
  throws(() => s.addSubstitution({ tenantId: "t1", actor: admin,
    routineId: r.id, slotId: a.id, date: "2026-12-22",
    substituteTeacherId: "teacher-3" }), "VALIDATION");
  throws(() => s.addSubstitution({ tenantId: "t1", actor: admin,
    routineId: r.id, slotId: a.id, date: "2026-12-28",
    substituteTeacherId: "teacher-1" }), "VALIDATION");
  const cancelled = s.cancelSubstitution({ tenantId: "t1", actor: admin,
    routineId: r.id, substitutionId: sub.id });
  assert.equal(cancelled.status, "cancelled");
  assert.equal(s.counts({ tenantId: "t1", actor: admin,
    institutionId: "inst-1", academicYear: 2026 }).activeSubstitutions, 0);
});

test("239: duplicate name, idempotency, two editors, audit rollback", () => {
  const s = new RoutineService();
  const r = s.createRoutine({ ...base, idempotencyKey: "k1" });
  assert.equal(s.createRoutine({ ...base, idempotencyKey: "k1" }).duplicate,
    true);
  throws(() => s.createRoutine({ ...base, nameEn: "Other",
    idempotencyKey: "k1" }), "IDEMPOTENCY_CONFLICT");
  throws(() => s.createRoutine(base), "DUPLICATE_NAME");
  const a = s.addSlot({ ...slot(), routineId: r.id, idempotencyKey: "s1" });
  assert.equal(s.addSlot({ ...slot(), routineId: r.id,
    idempotencyKey: "s1" }).id, a.id);
  const view = s.getRoutine({ tenantId: "t1", actor: admin, routineId: r.id });
  throws(() => s.updateRoutine({ tenantId: "t1", actor: admin,
    routineId: r.id, nameBn: "নতুন", expectedVersion: view.version + 5 }),
    "VERSION_CONFLICT");
  const failing = new RoutineService({
    auditSink: () => { throw new Error("down"); } });
  throws(() => failing.createRoutine(base), "AUDIT_UNAVAILABLE");
  assert.equal(failing.listRoutines({ tenantId: "t1", actor: admin,
    institutionId: "inst-1" }).total, 0);
});

test("239: invalid day/time/url rejected with nothing written", () => {
  const s = new RoutineService();
  const r = s.createRoutine(base);
  for (const over of [{ dayOfWeek: 7 }, { periodOrdinal: 0 },
    { startTime: "9:00" }, { startTime: "10:00", endTime: "09:00" },
    { startTime: "00:00", endTime: "23:59" },
    { mode: "online", onlineUrl: "http://meet.example.com/x" },
    { mode: "online", onlineUrl: "https://user:pass@meet.example.com/x" },
    { classId: "" }, { kind: "exam" }])
    throws(() => s.addSlot({ ...slot(over), routineId: r.id }), "VALIDATION");
  assert.equal(s.getRoutine({ tenantId: "t1", actor: admin,
    routineId: r.id }).slotCount, 0);
});

test("239: removing a draft slot frees its conflict", () => {
  const s = new RoutineService();
  const r = s.createRoutine(base);
  s.addSlot({ ...slot(), routineId: r.id });
  const clash = s.addSlot({ ...slot({ sectionId: "sec-b",
    roomId: "room-2" }), routineId: r.id });
  assert.equal(s.checkConflicts({ tenantId: "t1", actor: admin,
    routineId: r.id }).conflictCount, 1); // teacher
  s.removeSlot({ tenantId: "t1", actor: admin, routineId: r.id,
    slotId: clash.id });
  assert.equal(s.checkConflicts({ tenantId: "t1", actor: admin,
    routineId: r.id }).conflictCount, 0);
  assert.equal(s.publishRoutine({ tenantId: "t1", actor: admin,
    routineId: r.id }).status, "published");
});
