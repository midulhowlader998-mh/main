import { test } from "node:test";
import assert from "node:assert/strict";
import { AttendanceService } from "../index.js";

// Fixed clock: Wednesday 2026-12-16 (weekday 3).
let clock = "2026-12-16T09:00:00.000Z";
const svc = (opts = {}) => new AttendanceService({ now: () => clock, ...opts });
const code = (fn, expected) => assert.throws(fn, (e) => e.code === expected, `expected ${expected}`);

function setup(s = svc()) {
  clock = "2026-12-16T09:00:00.000Z";
  const r = s.createRoutine({ actorId: "admin1", scopeId: "inst1", groupId: "class6a",
    title: "Term routine", startsOn: "2026-12-01", endsOn: "2026-12-31" });
  const slot = s.addSlot(r.id, { actorId: "admin1", weekday: 3, startMinute: 540, endMinute: 600,
    title: "Math", teacherId: "teacher1" });
  s.publishRoutine(r.id, { actorId: "admin1" });
  for (const p of ["stu1", "stu2", "stu3"])
    s.addMember({ actorId: "admin1", isAdmin: true, scopeId: "inst1", groupId: "class6a", personId: p, joinedOn: "2026-12-01" });
  const session = s.createSessionFromSlot(slot.id, { actorId: "teacher1", date: "2026-12-16" });
  return { s, r, slot, session };
}

test("routine: draft->published, empty cannot publish, slots frozen after publish", () => {
  const s = svc();
  const r = s.createRoutine({ actorId: "a", scopeId: "i", groupId: "g", title: "T", startsOn: "2026-12-01", endsOn: "2026-12-31" });
  code(() => s.publishRoutine(r.id, { actorId: "a" }), "ROUTINE_EMPTY");
  code(() => s.addSlot(r.id, { actorId: "a", weekday: 3, startMinute: 600, endMinute: 540, title: "X" }), "VALIDATION_FAILED");
  code(() => s.addSlot(r.id, { actorId: "stranger", weekday: 3, startMinute: 540, endMinute: 600, title: "X" }), "FORBIDDEN");
  const slot = s.addSlot(r.id, { actorId: "a", weekday: 3, startMinute: 540, endMinute: 600, title: "Math", teacherId: "t1" });
  s.publishRoutine(r.id, { actorId: "a" });
  code(() => s.addSlot(r.id, { actorId: "a", weekday: 4, startMinute: 540, endMinute: 600, title: "Y" }), "ROUTINE_NOT_DRAFT");
  code(() => s.removeSlot(slot.id, { actorId: "a" }), "ROUTINE_NOT_DRAFT");
});

test("routine conflicts: same group and same teacher across routines; adjacent slots ok", () => {
  const { s } = setup();
  const r2 = s.createRoutine({ actorId: "admin1", scopeId: "inst1", groupId: "class6b",
    title: "Other", startsOn: "2026-12-01", endsOn: "2026-12-31" });
  // teacher1 already teaches Wed 09:00-10:00 in class6a
  code(() => s.addSlot(r2.id, { actorId: "admin1", weekday: 3, startMinute: 570, endMinute: 630, title: "Sci", teacherId: "teacher1" }), "ROUTINE_CONFLICT");
  // different teacher, different group: fine. Adjacent (10:00 start) for teacher1: fine.
  s.addSlot(r2.id, { actorId: "admin1", weekday: 3, startMinute: 570, endMinute: 630, title: "Sci", teacherId: "teacher2" });
  const r3 = s.createRoutine({ actorId: "admin1", scopeId: "inst1", groupId: "class6a",
    title: "Dup group", startsOn: "2026-12-01", endsOn: "2026-12-31" });
  code(() => s.addSlot(r3.id, { actorId: "admin1", weekday: 3, startMinute: 570, endMinute: 630, title: "X", teacherId: "teacher9" }), "ROUTINE_CONFLICT");
  // non-overlapping date range: no conflict
  const r4 = s.createRoutine({ actorId: "admin1", scopeId: "inst1", groupId: "class6a",
    title: "Next term", startsOn: "2027-01-01", endsOn: "2027-01-31" });
  s.addSlot(r4.id, { actorId: "admin1", weekday: 3, startMinute: 540, endMinute: 600, title: "Math", teacherId: "teacher1" });
});

test("session: weekday/range/duplicate enforced, roster+slot snapshot frozen", () => {
  const { s, slot, session } = setup();
  assert.deepEqual(session.roster, ["stu1", "stu2", "stu3"]);
  assert.equal(session.title, "Math");
  code(() => s.createSessionFromSlot(slot.id, { actorId: "teacher1", date: "2026-12-16" }), "SESSION_EXISTS");
  code(() => s.createSessionFromSlot(slot.id, { actorId: "teacher1", date: "2026-12-17" }), "WEEKDAY_MISMATCH"); // Thu
  code(() => s.createSessionFromSlot(slot.id, { actorId: "teacher1", date: "2027-01-06" }), "DATE_OUT_OF_RANGE"); // Wed, out of range
  code(() => s.createSessionFromSlot(slot.id, { actorId: "stranger", date: "2026-12-23" }), "FORBIDDEN");
  // member joining later is NOT retro-added to the snapshot
  s.addMember({ actorId: "admin1", isAdmin: true, scopeId: "inst1", groupId: "class6a", personId: "stu4", joinedOn: "2026-12-01" });
  assert.deepEqual(s.getSession(session.id).roster, ["stu1", "stu2", "stu3"]);
  code(() => s.mark(session.id, { actorId: "teacher1", personId: "stu4", status: "present" }), "NOT_IN_ROSTER");
  s.addPersonToSession(session.id, { actorId: "teacher1", personId: "stu4", reason: "joined class today" });
  assert.equal(s.mark(session.id, { actorId: "teacher1", personId: "stu4", status: "present" }).status, "present");
});

test("unmarked is not absent; percent is of marked only, null when none marked", () => {
  const { s, session } = setup();
  let sum = s.sessionSummary(session.id);
  assert.deepEqual([sum.roster, sum.unmarked, sum.absent, sum.presentPercentOfMarked], [3, 3, 0, null]);
  assert.equal(s.listRecords(session.id)[0].status, "unmarked");
  s.mark(session.id, { actorId: "teacher1", personId: "stu1", status: "present" });
  s.mark(session.id, { actorId: "teacher1", personId: "stu2", status: "late" });
  sum = s.sessionSummary(session.id);
  assert.deepEqual([sum.present, sum.late, sum.unmarked, sum.presentPercentOfMarked], [1, 1, 1, 100]);
  const bulk = s.markUnmarkedAbsent(session.id, { actorId: "teacher1", reason: "class ended, stu3 never arrived" });
  assert.equal(bulk.markedAbsent, 1);
  sum = s.sessionSummary(session.id);
  assert.deepEqual([sum.absent, sum.unmarked], [1, 0]);
  assert.equal(s.listRecords(session.id).find((r) => r.personId === "stu3").source, "marker_bulk");
});

test("marking guards: future date, unauthorized marker, correction needs reason + audit", () => {
  const { s, slot, session } = setup();
  const future = s.createSessionFromSlot(slot.id, { actorId: "teacher1", date: "2026-12-23" });
  code(() => s.mark(future.id, { actorId: "teacher1", personId: "stu1", status: "present" }), "FUTURE_SESSION");
  code(() => s.mark(session.id, { actorId: "stu1", personId: "stu1", status: "present" }), "MARKER_NOT_AUTHORIZED");
  const rec = s.mark(session.id, { actorId: "teacher1", personId: "stu1", status: "absent" });
  assert.equal(s.mark(session.id, { actorId: "teacher1", personId: "stu1", status: "absent" }).id, rec.id); // idempotent
  code(() => s.mark(session.id, { actorId: "teacher1", personId: "stu1", status: "present" }), "CORRECTION_REASON_REQUIRED");
  const fixed = s.mark(session.id, { actorId: "teacher1", personId: "stu1", status: "present", correctionReason: "arrived late, seen in class" });
  assert.equal(fixed.status, "present");
  const corr = s.listAudit().find((a) => a.action === "attendance.corrected");
  assert.equal(corr.detail.previousStatus, "absent");
  // backdated marking is flagged
  clock = "2026-12-18T09:00:00.000Z";
  assert.equal(s.mark(session.id, { actorId: "teacher1", personId: "stu2", status: "present" }).lateEntry, true);
});

test("self check-in: same-day, roster-only, cannot override a marker record", () => {
  const { s, session } = setup();
  const rec = s.selfCheckIn(session.id, { actorId: "stu1" });
  assert.deepEqual([rec.status, rec.source], ["present", "self_checkin"]);
  assert.equal(s.selfCheckIn(session.id, { actorId: "stu1" }).id, rec.id);
  code(() => s.selfCheckIn(session.id, { actorId: "outsider" }), "NOT_IN_ROSTER");
  s.mark(session.id, { actorId: "teacher1", personId: "stu2", status: "absent" });
  code(() => s.selfCheckIn(session.id, { actorId: "stu2" }), "ALREADY_MARKED");
  clock = "2026-12-17T09:00:00.000Z"; // next day: no backdating yourself
  code(() => s.selfCheckIn(session.id, { actorId: "stu3" }), "CHECKIN_DATE_MISMATCH");
});

test("closed session: no marking until admin reopens with reason", () => {
  const { s, session } = setup();
  s.closeSession(session.id, { actorId: "teacher1" });
  code(() => s.mark(session.id, { actorId: "teacher1", personId: "stu1", status: "present" }), "SESSION_CLOSED");
  code(() => s.reopenSession(session.id, { actorId: "teacher1", reason: "fix" }), "FORBIDDEN");
  s.reopenSession(session.id, { actorId: "admin1", isAdmin: true, reason: "stu1 record missing" });
  assert.equal(s.mark(session.id, { actorId: "teacher1", personId: "stu1", status: "present" }).status, "present");
});

test("leave: no self-approval, rejection needs note, overlap blocked, on-behalf flagged", () => {
  const { s } = setup();
  const l = s.requestLeave({ actorId: "stu1", scopeId: "inst1", type: "sick", startsOn: "2026-12-16", endsOn: "2026-12-17", reason: "fever" });
  assert.deepEqual([l.status, l.days, l.onBehalf], ["pending", 2, false]);
  code(() => s.requestLeave({ actorId: "stu1", scopeId: "inst1", type: "casual", startsOn: "2026-12-17", endsOn: "2026-12-18", reason: "x" }), "LEAVE_OVERLAP");
  code(() => s.decideLeave(l.id, { actorId: "stu1", isAdmin: true, decision: "approved" }), "SELF_APPROVAL_FORBIDDEN");
  code(() => s.decideLeave(l.id, { actorId: "teacher1", decision: "approved" }), "FORBIDDEN"); // not approver role
  code(() => s.decideLeave(l.id, { actorId: "admin1", isAdmin: true, decision: "rejected" }), "REASON_REQUIRED");
  const ok = s.decideLeave(l.id, { actorId: "admin1", isAdmin: true, decision: "approved" });
  assert.equal(ok.status, "approved");
  code(() => s.decideLeave(l.id, { actorId: "admin2", isAdmin: true, decision: "rejected", note: "x" }), "INVALID_STATE");
  code(() => s.requestLeave({ actorId: "stu2", scopeId: "inst1", personId: "stu3", type: "sick", startsOn: "2026-12-20", endsOn: "2026-12-20", reason: "x" }), "FORBIDDEN");
  const behalf = s.requestLeave({ actorId: "admin1", isAdmin: true, scopeId: "inst1", personId: "stu3", type: "sick", startsOn: "2026-12-20", endsOn: "2026-12-20", reason: "parent phoned" });
  assert.equal(behalf.onBehalf, true);
  code(() => s.decideLeave(behalf.id, { actorId: "admin1", isAdmin: true, decision: "approved" }), "SELF_APPROVAL_FORBIDDEN"); // requester
  code(() => s.requestLeave({ actorId: "stu2", scopeId: "inst1", type: "sick", startsOn: "2026-02-30", endsOn: "2026-03-01", reason: "x" }), "VALIDATION_FAILED");
});

test("excused requires approved leave; applyApprovedLeave never overwrites; present-on-leave flagged", () => {
  const { s, session } = setup();
  code(() => s.mark(session.id, { actorId: "teacher1", personId: "stu1", status: "excused" }), "LEAVE_REQUIRED");
  const l = s.requestLeave({ actorId: "stu1", scopeId: "inst1", type: "sick", startsOn: "2026-12-16", endsOn: "2026-12-16", reason: "fever" });
  code(() => s.mark(session.id, { actorId: "teacher1", personId: "stu1", status: "excused", leaveId: l.id }), "LEAVE_NOT_APPROVED"); // still pending
  s.decideLeave(l.id, { actorId: "admin1", isAdmin: true, decision: "approved" });
  const l2 = s.requestLeave({ actorId: "stu2", scopeId: "inst1", type: "casual", startsOn: "2026-12-16", endsOn: "2026-12-16", reason: "family" });
  s.decideLeave(l2.id, { actorId: "admin1", isAdmin: true, decision: "approved" });
  s.mark(session.id, { actorId: "teacher1", personId: "stu2", status: "present" }); // came anyway
  const applied = s.applyApprovedLeave(session.id, { actorId: "teacher1" });
  assert.equal(applied.excused, 1); // stu1 only; stu2's present record untouched
  const recs = Object.fromEntries(s.listRecords(session.id).map((r) => [r.personId, r]));
  assert.deepEqual([recs.stu1.status, recs.stu1.source, recs.stu1.leaveId], ["excused", "approved_leave", l.id]);
  assert.deepEqual([recs.stu2.status, recs.stu2.leaveConflict], ["present", true]);
  assert.equal(recs.stu3.status, "unmarked");
});

test("cancelling started approved leave: admin only, excused records reported not rewritten", () => {
  const { s, session } = setup();
  const l = s.requestLeave({ actorId: "stu1", scopeId: "inst1", type: "sick", startsOn: "2026-12-16", endsOn: "2026-12-16", reason: "fever" });
  s.decideLeave(l.id, { actorId: "admin1", isAdmin: true, decision: "approved" });
  s.applyApprovedLeave(session.id, { actorId: "teacher1" });
  code(() => s.cancelLeave(l.id, { actorId: "stu1", reason: "better now" }), "FORBIDDEN"); // started today
  const cancelled = s.cancelLeave(l.id, { actorId: "admin1", isAdmin: true, reason: "leave withdrawn" });
  assert.equal(cancelled.affectedExcusedRecords, 1);
  assert.equal(s.listRecords(session.id).find((r) => r.personId === "stu1").status, "excused"); // history kept
});

test("summaries count recorded state only; leave balance is null, never invented", () => {
  const { s, session } = setup();
  s.mark(session.id, { actorId: "teacher1", personId: "stu1", status: "present" });
  const p = s.personSummary({ scopeId: "inst1", personId: "stu1", from: "2026-12-01", to: "2026-12-31" });
  assert.deepEqual([p.sessions, p.present, p.unmarked, p.presentPercentOfMarked], [1, 1, 0, 100]);
  const none = s.personSummary({ scopeId: "inst1", personId: "ghost", from: "2026-12-01", to: "2026-12-31" });
  assert.deepEqual([none.sessions, none.presentPercentOfMarked], [0, null]);
  const l = s.requestLeave({ actorId: "stu1", scopeId: "inst1", type: "sick", startsOn: "2026-12-20", endsOn: "2026-12-22", reason: "x" });
  s.decideLeave(l.id, { actorId: "admin1", isAdmin: true, decision: "approved" });
  const ls = s.leaveSummary({ scopeId: "inst1", personId: "stu1", from: "2026-12-21", to: "2026-12-31" });
  assert.deepEqual([ls.approvedDays, ls.byType.sick, ls.balance], [2, 2, null]); // clipped to range
});

test("roster membership: overlap blocked, effective dates respected", () => {
  const { s } = setup();
  code(() => s.addMember({ actorId: "admin1", isAdmin: true, scopeId: "inst1", groupId: "class6a", personId: "stu1", joinedOn: "2026-12-10" }), "MEMBER_OVERLAP");
  const m = s.listMembers({ scopeId: "inst1", groupId: "class6a" }).find((x) => x.personId === "stu1");
  s.endMembership(m.id, { actorId: "admin1", isAdmin: true, leftOn: "2026-12-20" });
  assert.equal(s.listMembers({ scopeId: "inst1", groupId: "class6a", onDate: "2026-12-21" }).length, 2);
  s.addMember({ actorId: "admin1", isAdmin: true, scopeId: "inst1", groupId: "class6a", personId: "stu1", joinedOn: "2026-12-21" }); // rejoin after leaving
});

test("kill-switch: flags gate mutations, reads stay available, reason+actor required", () => {
  const { s, session } = setup();
  code(() => s.killSwitch.set("leave", false, { by: "ops" }), "REASON_REQUIRED");
  code(() => s.killSwitch.set("nope", false, { by: "ops", reason: "x" }), "UNKNOWN_FLAG");
  s.killSwitch.set("leave", false, { by: "ops", reason: "leave policy review" });
  code(() => s.requestLeave({ actorId: "stu1", scopeId: "inst1", type: "sick", startsOn: "2026-12-20", endsOn: "2026-12-20", reason: "x" }), "MODULE_DISABLED");
  // attendance still works while only leave is off
  s.mark(session.id, { actorId: "teacher1", personId: "stu1", status: "present" });
  s.killSwitch.set("module", false, { by: "ops", reason: "incident" });
  code(() => s.mark(session.id, { actorId: "teacher1", personId: "stu2", status: "present" }), "MODULE_DISABLED");
  code(() => s.createRoutine({ actorId: "a", scopeId: "i", groupId: "g", title: "T", startsOn: "2026-12-01", endsOn: "2026-12-31" }), "MODULE_DISABLED");
  // reads survive
  assert.equal(s.sessionSummary(session.id).present, 1);
  assert.equal(s.listRoutines({ scopeId: "inst1" }).length >= 1, true);
  assert.equal(s.killSwitch.snapshot().history.length, 2);
});
