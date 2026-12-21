// Attendance QA (steps 241-244): core flow, screens/API, edge cases.
// Fixed clock: 2026-12-21. Counts are asserted, not just success.
import { test } from "node:test";
import assert from "node:assert/strict";
import { AttendanceService } from "../service.js";
import { createAttendanceRoutes } from "../routes.js";
import { screenForReport, screenForSession } from "../screen.js";

const T = "tenant-1";
const now = () => new Date("2026-12-21T09:00:00Z");
const admin = { accountId: "admin-1", tenantId: T, role: "admin" };
const admin2 = { accountId: "admin-2", tenantId: T, role: "admin" };
const owner = { accountId: "owner-1", tenantId: T, role: "owner" };
const staff = { accountId: "staff-1", tenantId: T, role: "staff" };
const teacher = { accountId: "teacher-1", tenantId: T, role: "teacher",
  classIds: ["class-6"], sectionIds: ["sec-a"] };
const otherTeacher = { accountId: "teacher-2", tenantId: T,
  role: "teacher", classIds: ["class-7"], sectionIds: ["sec-b"] };
const student1 = { accountId: "stu-1", tenantId: T, role: "student" };
const guardian1 = { accountId: "guard-1", tenantId: T, role: "guardian",
  childStudentIds: ["stu-1"] };

const entries = () => [
  { personId: "stu-1", personNameBn: "রাহিম", personNameEn: "Rahim",
    status: "present" },
  { personId: "stu-2", personNameBn: "করিম", personNameEn: "Karim",
    status: "absent", reason: "অসুস্থ" },
  { personId: "stu-3", personNameBn: "সাকিব", personNameEn: "Sakib",
    status: "late" },
  { personId: "stu-4", personNameBn: "তানিয়া", personNameEn: "Tania",
    status: "on_leave", reason: "পারিবারিক কাজ" },
];
const submit = (svc, over = {}) => svc.submitSession({
  tenantId: T, actor: teacher, institutionId: "inst-1",
  classId: "class-6", sectionId: "sec-a", date: "2026-12-21",
  entries: entries(), ...over });
const code = (fn) => {
  try { fn(); } catch (e) { return e.code; }
  return null;
};

test("242 core: teacher submits own section; counts, views, outbox", () => {
  const svc = new AttendanceService({ now });
  const s = submit(svc);
  assert.equal(s.duplicate, false);
  assert.deepEqual(s.counts,
    { present: 1, absent: 1, late: 1, onLeave: 1, total: 4 });
  assert.deepEqual(svc.counts(), { sessions: 1, records: 4,
    corrections: { pending: 0, approved: 0, rejected: 0 },
    pendingNotifications: 1, auditEntries: 1 });
  // Guardian sees only own child; student only self.
  const g = svc.getSession({ tenantId: T, actor: guardian1,
    sessionId: s.id });
  assert.equal(g.records.length, 1);
  assert.equal(g.records[0].personId, "stu-1");
  assert.ok(!JSON.stringify(g).includes("stu-2"));
  const st = svc.getSession({ tenantId: T, actor: student1,
    sessionId: s.id });
  assert.equal(st.records.length, 1);
  // Other teacher cannot write this class; staff reads all.
  assert.equal(code(() => svc.submitSession({ tenantId: T,
    actor: otherTeacher, institutionId: "inst-1", classId: "class-6",
    sectionId: "sec-a", date: "2026-12-20", entries: entries() })),
    "FORBIDDEN");
  assert.equal(svc.getSession({ tenantId: T, actor: staff,
    sessionId: s.id }).records.length, 4);
  // Absence outbox intent is pending, never claimed sent.
  const notes = svc.listNotifications({ tenantId: T, actor: admin,
    sessionId: s.id });
  assert.equal(notes.total, 1);
  assert.equal(notes.items[0].kind, "guardian_absence");
  assert.equal(notes.items[0].delivery, "pending");
  assert.equal(notes.items[0].studentId, "stu-2");
  // Report reconciles with the submission.
  const r = svc.report({ tenantId: T, actor: admin,
    institutionId: "inst-1", dateFrom: "2026-12-21",
    dateTo: "2026-12-21" });
  assert.equal(r.sessionCount, 1);
  assert.equal(r.recordCount, 4);
  assert.deepEqual(r.totals,
    { present: 1, absent: 1, late: 1, onLeave: 1, total: 4 });
  assert.equal(r.people.find((p) => p.personId === "stu-1")
    .attendanceRate, 1);
  assert.equal(r.people.find((p) => p.personId === "stu-2")
    .attendanceRate, 0);
  // Guardian report is child-only.
  const gr = svc.report({ tenantId: T, actor: guardian1,
    dateFrom: "2026-12-21", dateTo: "2026-12-21" });
  assert.equal(gr.recordCount, 1);
  assert.equal(gr.people[0].personId, "stu-1");
});

test("242 teacher attendance: admin writes, teacher sees only own", () => {
  const svc = new AttendanceService({ now });
  const s = svc.submitSession({ tenantId: T, actor: admin,
    institutionId: "inst-1", kind: "teacher", date: "2026-12-21",
    entries: [
      { personId: "teacher-1", status: "present" },
      { personId: "teacher-2", status: "absent", reason: "অসুস্থ" },
    ] });
  assert.equal(s.counts.total, 2);
  const own = svc.getSession({ tenantId: T, actor: teacher,
    sessionId: s.id });
  assert.equal(own.records.length, 1);
  assert.equal(own.records[0].personId, "teacher-1");
  // No guardian notification for teacher absence.
  assert.equal(svc.counts().pendingNotifications, 0);
  // Class fields on a teacher session are invalid.
  assert.equal(code(() => svc.submitSession({ tenantId: T, actor: admin,
    institutionId: "inst-1", kind: "teacher", classId: "class-6",
    date: "2026-12-20",
    entries: [{ personId: "teacher-1", status: "present" }] })),
    "VALIDATION");
});

test("242/244 duplicate submit and correction history", () => {
  const svc = new AttendanceService({ now });
  const s = submit(svc, { idempotencyKey: "key-1" });
  const replay = submit(svc, { idempotencyKey: "key-1" });
  assert.equal(replay.duplicate, true);
  assert.equal(replay.id, s.id);
  assert.equal(svc.counts().records, 4); // no double write
  const changed = entries();
  changed[0] = { ...changed[0], status: "absent", reason: "ভুল" };
  assert.equal(code(() => submit(svc,
    { idempotencyKey: "key-1", entries: changed })),
    "IDEMPOTENCY_CONFLICT");
  // Plain resubmission never silently overwrites.
  assert.equal(code(() => submit(svc)), "SESSION_ALREADY_RECORDED");
  assert.equal(svc.counts().records, 4);

  // Correction: stu-2 was actually present. Teacher requests, a
  // different admin approves; history keeps old -> new.
  const rec = s.records.find((r) => r.personId === "stu-2");
  const c = svc.requestCorrection({ tenantId: T, actor: teacher,
    recordId: rec.id, newStatus: "present",
    reason: "হাজিরা নেওয়ার সময় বাইরে ছিল" });
  assert.equal(c.oldStatus, "absent");
  assert.equal(code(() => svc.requestCorrection({ tenantId: T,
    actor: admin, recordId: rec.id, newStatus: "late",
    reason: "আরেকটি" })), "CORRECTION_PENDING");
  const decided = svc.decideCorrection({ tenantId: T, actor: admin,
    correctionId: c.id, decision: "approve" });
  assert.equal(decided.record.status, "present");
  assert.equal(decided.record.reason, null);
  assert.equal(decided.record.version, 2);
  assert.equal(code(() => svc.decideCorrection({ tenantId: T,
    actor: admin2, correctionId: c.id, decision: "reject" })),
    "CORRECTION_DECIDED");
  const history = svc.listCorrections({ tenantId: T, actor: admin,
    sessionId: s.id });
  assert.equal(history.total, 1);
  assert.equal(history.items[0].status, "approved");
  assert.equal(history.items[0].oldStatus, "absent");
  // Report now reconciles: absent 0, present 2.
  const r = svc.report({ tenantId: T, actor: admin,
    dateFrom: "2026-12-21", dateTo: "2026-12-21" });
  assert.deepEqual(r.totals,
    { present: 2, absent: 0, late: 1, onLeave: 1, total: 4 });
  // Guardian of stu-2 was notified of absence and of the correction.
  assert.equal(svc.counts().pendingNotifications, 2);

  // Rejected correction changes nothing; self-approval is blocked.
  const rec1 = s.records.find((r) => r.personId === "stu-1");
  const c2 = svc.requestCorrection({ tenantId: T, actor: admin,
    recordId: rec1.id, newStatus: "absent", reason: "সন্দেহ" });
  assert.equal(code(() => svc.decideCorrection({ tenantId: T,
    actor: admin, correctionId: c2.id, decision: "approve" })),
    "SELF_APPROVAL");
  svc.decideCorrection({ tenantId: T, actor: owner,
    correctionId: c2.id, decision: "reject", note: "প্রমাণ নেই" });
  assert.equal(svc.getSession({ tenantId: T, actor: admin,
    sessionId: s.id }).records.find((x) => x.personId === "stu-1")
    .status, "present");
  assert.deepEqual(svc.counts().corrections,
    { pending: 0, approved: 1, rejected: 1 });
});

test("243 API + screens bn/en, honest empty, escape, no edit route", async () => {
  const svc = new AttendanceService({ now });
  const handle = createAttendanceRoutes(svc);
  const created = await handle({ method: "POST",
    path: "/api/academic/attendance/sessions", actor: teacher,
    tenantId: T, body: { institutionId: "inst-1", classId: "class-6",
      sectionId: "sec-a", date: "2026-12-21", entries: entries(),
      status: "published", tenantId: "tenant-9", role: "admin",
      force: true } });
  assert.equal(created.status, 201);
  assert.equal(created.body.data.counts.total, 4);
  assert.ok(created.body.screen.includes("উপস্থিতি"));
  assert.ok(created.body.screen.includes("রাহিম"));
  assert.ok(created.body.screen.includes("অনুপস্থিত"));
  assert.ok(created.body.screen.includes("44px"));
  const id = created.body.data.id;
  const en = await handle({ method: "GET",
    path: `/api/academic/attendance/sessions/${id}`, actor: admin,
    tenantId: T, query: { locale: "en" } });
  assert.ok(en.body.screen.includes("Attendance"));
  assert.ok(en.body.screen.includes("Rahim"));
  assert.ok(en.body.screen.includes("On leave"));
  const report = await handle({ method: "GET",
    path: "/api/academic/attendance/report", actor: admin,
    tenantId: T, query: { dateFrom: "2026-12-21", dateTo: "2026-12-21",
      locale: "bn" } });
  assert.equal(report.status, 200);
  assert.ok(report.body.screen.includes("উপস্থিতি প্রতিবেদন"));
  // No direct edit/delete path exists.
  for (const method of ["PATCH", "DELETE", "PUT"]) {
    const res = await handle({ method,
      path: `/api/academic/attendance/sessions/${id}`, actor: admin,
      tenantId: T, body: {} });
    assert.equal(res.status, 405);
  }
  const missing = await handle({ method: "GET",
    path: "/api/academic/attendance/sessions/nope-1", actor: admin,
    tenantId: T });
  assert.equal(missing.status, 404);
  // Honest empty states and HTML escaping.
  assert.ok(screenForSession(null, "bn").includes("এখনো কোনো হাজিরা"));
  assert.ok(screenForReport({ people: [] }, "en")
    .includes("No attendance records"));
  const evil = screenForSession({ date: "2026-12-21", periodOrdinal: 0,
    counts: { present: 1, absent: 0, late: 0, onLeave: 0 },
    records: [{ personId: "x", personNameBn: "<script>1</script>",
      status: "present", reason: null }] }, "bn");
  assert.ok(!evil.includes("<script>"));
  assert.ok(evil.includes("&lt;script&gt;"));
});

test("244 roster completeness: new admission cannot be silently dropped", () => {
  const roster = ["stu-1", "stu-2", "stu-3", "stu-4", "stu-5"];
  const svc = new AttendanceService({ now,
    rosterChecker: () => roster });
  let err;
  try { submit(svc); } catch (e) { err = e; }
  assert.equal(err.code, "ROSTER_INCOMPLETE");
  assert.deepEqual(err.extra, { missingCount: 1, missingIds: ["stu-5"] });
  assert.equal(svc.counts().sessions, 0); // no partial write
  const full = [...entries(),
    { personId: "stu-5", status: "present" }];
  assert.equal(submit(svc, { entries: full }).counts.total, 5);
  const svc2 = new AttendanceService({ now,
    rosterChecker: () => ["stu-1"] });
  assert.equal(code(() => submit(svc2)), "NOT_ON_ROSTER");
  assert.equal(svc2.counts().sessions, 0);
});

test("244 holiday, future, backdating, reason and shape edges", () => {
  const closed = new AttendanceService({ now,
    calendarChecker: ({ date }) => date === "2026-12-21" });
  assert.equal(code(() => submit(closed)), "INSTITUTION_CLOSED");
  assert.equal(closed.counts().sessions, 0);

  const svc = new AttendanceService({ now });
  assert.equal(code(() => submit(svc, { date: "2026-12-22" })),
    "VALIDATION"); // future
  assert.equal(code(() => submit(svc, { date: "2026-12-10" })),
    "BACKDATED_SESSION"); // teacher beyond 7 days
  const old = svc.submitSession({ tenantId: T, actor: admin,
    institutionId: "inst-1", classId: "class-6", sectionId: "sec-a",
    date: "2026-12-10", entries: entries() });
  assert.equal(old.counts.total, 4); // admin may backfill within a year
  assert.equal(code(() => svc.submitSession({ tenantId: T, actor: admin,
    institutionId: "inst-1", classId: "class-6", date: "2025-01-01",
    entries: entries() })), "BACKDATED_SESSION");

  const noReason = entries();
  noReason[1] = { personId: "stu-2", status: "absent" };
  assert.equal(code(() => submit(svc, { entries: noReason })),
    "REASON_REQUIRED");
  const dup = [...entries(), { personId: "stu-1", status: "late" }];
  assert.equal(code(() => submit(svc, { entries: dup })), "VALIDATION");
  assert.equal(code(() => submit(svc, { entries: [] })), "VALIDATION");
  assert.equal(code(() => submit(svc,
    { entries: [{ personId: "stu-1", status: "sick" }] })), "VALIDATION");
  assert.equal(code(() => submit(svc, { date: "2026-02-30" })),
    "VALIDATION");
  assert.equal(code(() => submit(svc, { periodOrdinal: 21 })),
    "VALIDATION");
  assert.equal(svc.counts().sessions, 1); // only the admin backfill
});

test("244 section change keeps old records; long absence flagged", () => {
  const svc = new AttendanceService({ now });
  // stu-9 absent 19, 20, 21 Dec in sec-a (admin submits history).
  for (const date of ["2026-12-19", "2026-12-20", "2026-12-21"]) {
    svc.submitSession({ tenantId: T, actor: admin,
      institutionId: "inst-1", classId: "class-6", sectionId: "sec-a",
      date, entries: [
        { personId: "stu-9", status: "absent", reason: "খবর নেই" },
        { personId: "stu-1", status: "present" }] });
  }
  const notes = svc.counts();
  assert.equal(notes.pendingNotifications, 3);
  const day3 = svc.listSessions({ tenantId: T, actor: admin,
    date: "2026-12-21" }).items[0];
  const day3Notes = svc.listNotifications({ tenantId: T, actor: admin,
    sessionId: day3.id });
  assert.equal(day3Notes.items[0].kind, "guardian_long_absence");
  const r = svc.report({ tenantId: T, actor: admin,
    dateFrom: "2026-12-19", dateTo: "2026-12-21" });
  assert.deepEqual(r.longAbsence,
    [{ personId: "stu-9", longestAbsentStreak: 3 }]);
  // Student moves to sec-b: new session there, old sec-a history stays.
  svc.submitSession({ tenantId: T, actor: admin,
    institutionId: "inst-1", classId: "class-6", sectionId: "sec-b",
    date: "2026-12-21",
    entries: [{ personId: "stu-9", status: "present" }] });
  const guardian9 = { accountId: "guard-9", tenantId: T,
    role: "guardian", childStudentIds: ["stu-9"] };
  const seen = svc.listSessions({ tenantId: T, actor: guardian9 });
  assert.equal(seen.total, 4); // 3 old + 1 new, each child-only
  assert.ok(seen.items.every((s) => s.records.length === 1));
});

test("244 audit sink failure rolls the whole submission back", () => {
  const svc = new AttendanceService({ now,
    auditSink: () => { throw new Error("down"); } });
  assert.equal(code(() => submit(svc)), "AUDIT_UNAVAILABLE");
  assert.deepEqual(svc.counts(), { sessions: 0, records: 0,
    corrections: { pending: 0, approved: 0, rejected: 0 },
    pendingNotifications: 0, auditEntries: 0 });
});

test("244 report range validation", () => {
  const svc = new AttendanceService({ now });
  assert.equal(code(() => svc.report({ tenantId: T, actor: admin,
    dateFrom: "2026-12-21", dateTo: "2026-12-20" })), "VALIDATION");
  assert.equal(code(() => svc.report({ tenantId: T, actor: admin,
    dateFrom: "2025-01-01", dateTo: "2026-12-21" })), "VALIDATION");
  const empty = svc.report({ tenantId: T, actor: admin,
    dateFrom: "2026-12-21", dateTo: "2026-12-21" });
  assert.equal(empty.sessionCount, 0);
  assert.equal(empty.recordCount, 0);
  assert.deepEqual(empty.people, []);
});
