// Attendance Security (step 245): every attack runs directly at the
// service/API layer, bypassing any screen. Child attendance data is
// sensitive: member-only visibility, no silent history edits.
import { test } from "node:test";
import assert from "node:assert/strict";
import { AttendanceService } from "../service.js";
import { createAttendanceRoutes } from "../routes.js";

const T = "tenant-1";
const now = () => new Date("2026-12-21T09:00:00Z");
const admin = { accountId: "admin-1", tenantId: T, role: "admin" };
const admin2 = { accountId: "admin-2", tenantId: T, role: "admin" };
const staff = { accountId: "staff-1", tenantId: T, role: "staff" };
const ops = { accountId: "ops-1", tenantId: T, role: "admin",
  isOps: true };
const teacher = { accountId: "teacher-1", tenantId: T, role: "teacher",
  classIds: ["class-6"], sectionIds: ["sec-a"] };
const otherTeacher = { accountId: "teacher-2", tenantId: T,
  role: "teacher", classIds: ["class-7"], sectionIds: ["sec-b"] };
const student1 = { accountId: "stu-1", tenantId: T, role: "student" };
const guardian1 = { accountId: "guard-1", tenantId: T, role: "guardian",
  childStudentIds: ["stu-1"] };
const foreignAdmin = { accountId: "admin-9", tenantId: "tenant-2",
  role: "admin" };

const entries = () => [
  { personId: "stu-1", status: "present" },
  { personId: "stu-2", status: "absent", reason: "গোপন-কারণ-XYZ" },
];
function seeded() {
  const svc = new AttendanceService({ now });
  const s = svc.submitSession({ tenantId: T, actor: teacher,
    institutionId: "inst-1", classId: "class-6", sectionId: "sec-a",
    date: "2026-12-21", entries: entries(),
    idempotencyKey: "secret-key-XYZ" });
  return { svc, s };
}
const code = (fn) => {
  try { fn(); } catch (e) { return e.code; }
  return null;
};

test("cross-tenant read/write/correct/decide/audit all NOT_FOUND", () => {
  const { svc, s } = seeded();
  const rec = s.records[0];
  assert.equal(code(() => svc.getSession({ tenantId: "tenant-2",
    actor: foreignAdmin, sessionId: s.id })), "NOT_FOUND");
  // Foreign actor claiming the victim tenant is still not a member.
  assert.equal(code(() => svc.getSession({ tenantId: T,
    actor: foreignAdmin, sessionId: s.id })), "NOT_FOUND");
  assert.equal(code(() => svc.requestCorrection({ tenantId: T,
    actor: foreignAdmin, recordId: rec.id, newStatus: "absent",
    reason: "x" })), "NOT_FOUND");
  const c = svc.requestCorrection({ tenantId: T, actor: teacher,
    recordId: rec.id, newStatus: "late", reason: "দেরি" });
  assert.equal(code(() => svc.decideCorrection({ tenantId: T,
    actor: foreignAdmin, correctionId: c.id, decision: "approve" })),
    "NOT_FOUND");
  assert.equal(code(() => svc.auditForSession({ tenantId: T,
    actor: foreignAdmin, sessionId: s.id })), "NOT_FOUND");
  assert.equal(svc.listSessions({ tenantId: "tenant-2",
    actor: foreignAdmin }).total, 0);
  const foreignReport = svc.report({ tenantId: "tenant-2",
    actor: foreignAdmin, dateFrom: "2026-12-21", dateTo: "2026-12-21" });
  assert.equal(foreignReport.recordCount, 0);
});

test("only scoped writers write; ops/staff/student/guardian never", () => {
  const { svc } = seeded();
  const attempt = (actor, over = {}) => code(() => svc.submitSession({
    tenantId: T, actor, institutionId: "inst-1", classId: "class-6",
    sectionId: "sec-a", date: "2026-12-20", entries: entries(),
    ...over }));
  assert.equal(attempt(student1), "FORBIDDEN");
  assert.equal(attempt(guardian1), "FORBIDDEN");
  assert.equal(attempt(staff), "FORBIDDEN");
  assert.equal(attempt(ops), "FORBIDDEN");
  assert.equal(attempt(otherTeacher), "FORBIDDEN"); // another's class
  // Teacher cannot mark teacher attendance (no self-marking).
  assert.equal(attempt(teacher, { kind: "teacher", classId: undefined,
    sectionId: undefined }), "FORBIDDEN");
  assert.equal(code(() => svc.submitSession({ tenantId: T, actor: null,
    institutionId: "inst-1", classId: "class-6", date: "2026-12-21",
    entries: entries() })), "UNAUTHENTICATED");
  assert.equal(svc.counts().sessions, 1);
});

test("child data stays member-only in session, list and report", () => {
  const { svc, s } = seeded();
  const g = svc.getSession({ tenantId: T, actor: guardian1,
    sessionId: s.id });
  const gJson = JSON.stringify(g);
  assert.ok(!gJson.includes("stu-2"));
  assert.ok(!gJson.includes("গোপন-কারণ-XYZ"));
  const stJson = JSON.stringify(svc.getSession({ tenantId: T,
    actor: student1, sessionId: s.id }));
  assert.ok(!stJson.includes("stu-2"));
  // A guardian with no linked child sees nothing at all.
  const stranger = { accountId: "guard-9", tenantId: T,
    role: "guardian", childStudentIds: ["stu-99"] };
  assert.equal(code(() => svc.getSession({ tenantId: T, actor: stranger,
    sessionId: s.id })), "NOT_FOUND");
  assert.equal(svc.listSessions({ tenantId: T, actor: stranger }).total,
    0);
  // Other teacher cannot read this class's hajira either.
  assert.equal(code(() => svc.getSession({ tenantId: T,
    actor: otherTeacher, sessionId: s.id })), "NOT_FOUND");
  // Corrections list is filtered to visible records too.
  const rec2 = s.records.find((r) => r.personId === "stu-2");
  svc.requestCorrection({ tenantId: T, actor: teacher,
    recordId: rec2.id, newStatus: "present", reason: "ভুল" });
  assert.equal(svc.listCorrections({ tenantId: T, actor: guardian1,
    sessionId: s.id }).total, 0);
  assert.equal(svc.listCorrections({ tenantId: T, actor: admin,
    sessionId: s.id }).total, 1);
});

test("history cannot be edited silently or self-approved", async () => {
  const { svc, s } = seeded();
  const handle = createAttendanceRoutes(svc);
  const rec = s.records.find((r) => r.personId === "stu-2");
  // Resubmission with force flags still cannot flip absent -> present.
  const forced = await handle({ method: "POST",
    path: "/api/academic/attendance/sessions", actor: admin,
    tenantId: T, body: { institutionId: "inst-1", classId: "class-6",
      sectionId: "sec-a", date: "2026-12-21", force: true,
      overwrite: true, entries: [
        { personId: "stu-1", status: "present" },
        { personId: "stu-2", status: "present" }] } });
  assert.equal(forced.status, 409);
  assert.equal(forced.body.error.code, "SESSION_ALREADY_RECORDED");
  assert.equal(svc.getSession({ tenantId: T, actor: admin,
    sessionId: s.id }).records.find((r) => r.personId === "stu-2")
    .status, "absent");
  // Teacher requests but cannot decide; requester-admin cannot either.
  const c = svc.requestCorrection({ tenantId: T, actor: teacher,
    recordId: rec.id, newStatus: "present", reason: "ভুল লেখা" });
  assert.equal(code(() => svc.decideCorrection({ tenantId: T,
    actor: teacher, correctionId: c.id, decision: "approve" })),
    "FORBIDDEN");
  assert.equal(code(() => svc.decideCorrection({ tenantId: T, actor: ops,
    correctionId: c.id, decision: "approve" })), "FORBIDDEN");
  const c2svc = seeded().svc;
  const c2session = c2svc.listSessions({ tenantId: T, actor: admin })
    .items[0];
  const own = c2svc.requestCorrection({ tenantId: T, actor: admin,
    recordId: c2session.records[0].id, newStatus: "late",
    reason: "নিজের" });
  assert.equal(code(() => c2svc.decideCorrection({ tenantId: T,
    actor: admin, correctionId: own.id, decision: "approve" })),
    "SELF_APPROVAL");
  // A second admin can approve the teacher's correction; old status
  // remains in history.
  svc.decideCorrection({ tenantId: T, actor: admin2,
    correctionId: c.id, decision: "approve" });
  const history = svc.listCorrections({ tenantId: T, actor: admin,
    sessionId: s.id });
  assert.equal(history.items[0].oldStatus, "absent");
  assert.equal(history.items[0].newStatus, "present");
});

test("mass-assignment: body role/tenant/status/force never trusted", async () => {
  const svc = new AttendanceService({ now });
  const handle = createAttendanceRoutes(svc);
  const asStudent = await handle({ method: "POST",
    path: "/api/academic/attendance/sessions", actor: student1,
    tenantId: T, body: { institutionId: "inst-1", classId: "class-6",
      sectionId: "sec-a", date: "2026-12-21", role: "admin",
      isOps: true, tenantId: T, entries: entries() } });
  assert.equal(asStudent.status, 403);
  // Entry-level smuggled fields drop; absent without reason still fails
  // even with force in the entry.
  const noReason = await handle({ method: "POST",
    path: "/api/academic/attendance/sessions", actor: teacher,
    tenantId: T, body: { institutionId: "inst-1", classId: "class-6",
      sectionId: "sec-a", date: "2026-12-21", entries: [
        { personId: "stu-1", status: "present", version: 99 },
        { personId: "stu-2", status: "absent", force: true,
          reason: undefined }] } });
  assert.equal(noReason.status, 422);
  assert.equal(noReason.body.error.code, "REASON_REQUIRED");
  assert.equal(svc.counts().sessions, 0);
});

test("audit and notifications are privileged; secrets never leak", () => {
  const { svc, s } = seeded();
  for (const actor of [teacher, staff, guardian1, student1]) {
    assert.equal(code(() => svc.auditForSession({ tenantId: T, actor,
      sessionId: s.id })), "FORBIDDEN");
    assert.equal(code(() => svc.listNotifications({ tenantId: T, actor,
      sessionId: s.id })), "FORBIDDEN");
  }
  assert.equal(svc.auditForSession({ tenantId: T, actor: ops,
    sessionId: s.id }).total, 1);
  const auditJson = JSON.stringify(svc.auditForSession(
    { tenantId: T, actor: admin, sessionId: s.id }));
  assert.ok(!auditJson.includes("গোপন-কারণ-XYZ")); // reason not in audit
  assert.ok(!auditJson.includes("secret-key-XYZ"));
  assert.ok(!JSON.stringify(s).includes("secret-key-XYZ"));
  assert.ok(!JSON.stringify(s).includes("scopeKey"));
});

test("rate limit caps mutation abuse per actor", () => {
  let clock = new Date("2026-12-21T09:00:00Z").getTime();
  const svc = new AttendanceService({ now: () => new Date(clock) });
  for (let i = 0; i < 120; i++) {
    svc.submitSession({ tenantId: T, actor: admin,
      institutionId: "inst-1", classId: `class-${i}`,
      date: "2026-12-21",
      entries: [{ personId: "stu-1", status: "present" }] });
  }
  assert.equal(code(() => svc.submitSession({ tenantId: T, actor: admin,
    institutionId: "inst-1", classId: "class-x", date: "2026-12-21",
    entries: [{ personId: "stu-1", status: "present" }] })),
    "RATE_LIMITED");
  clock += 61_000; // window passes, work resumes
  const ok = svc.submitSession({ tenantId: T, actor: admin,
    institutionId: "inst-1", classId: "class-x", date: "2026-12-21",
    entries: [{ personId: "stu-1", status: "present" }] });
  assert.equal(ok.counts.total, 1);
});

test("ids are unguessable; name lookup finds nothing", () => {
  const { svc, s } = seeded();
  assert.match(s.id,
    /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  assert.equal(code(() => svc.getSession({ tenantId: T, actor: admin,
    sessionId: "class-6" })), "NOT_FOUND");
});
