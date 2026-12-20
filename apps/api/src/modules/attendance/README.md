# Attendance module (routine · attendance · leave)

Plain JS ESM, no dependencies, in-memory reference store.
Run: `node --test tests/*.test.js` (13 tests)

```js
import { AttendanceService } from "./index.js";
const svc = new AttendanceService();
const routine = svc.createRoutine({ actorId: adminId, scopeId: institutionId,
  groupId: "class-6a", title: "Term routine", startsOn: "2026-12-01", endsOn: "2026-12-31" });
const slot = svc.addSlot(routine.id, { actorId: adminId, weekday: 3, // Wed
  startMinute: 540, endMinute: 600, title: "Math", teacherId });
svc.publishRoutine(routine.id, { actorId: adminId });
svc.addMember({ actorId: adminId, isAdmin: true, scopeId: institutionId,
  groupId: "class-6a", personId: studentId, joinedOn: "2026-12-01" });
const session = svc.createSessionFromSlot(slot.id, { actorId: teacherId, date: "2026-12-16" });
svc.mark(session.id, { actorId: teacherId, personId: studentId, status: "present" });
svc.selfCheckIn(session.id, { actorId: otherStudentId });       // same-day only
const leave = svc.requestLeave({ actorId: studentId, scopeId: institutionId,
  type: "sick", startsOn: "2026-12-16", endsOn: "2026-12-17", reason: "fever" });
svc.decideLeave(leave.id, { actorId: adminId, isAdmin: true, decision: "approved" });
svc.applyApprovedLeave(session.id, { actorId: teacherId });     // unmarked -> excused
svc.sessionSummary(session.id); // counts + unmarked, percent of marked only
```

## Honest by construction

- **Unmarked is not absent.** A roster member with no record is reported as
  `unmarked` in `listRecords`, `sessionSummary` and `personSummary`;
  `presentPercentOfMarked` is computed over marked records only and is
  `null` — never a fake 0 — when nothing is marked. The only bulk path to
  absent is the explicit, reasoned `markUnmarkedAbsent` (source
  `marker_bulk`, distinguishable from individually marked records).
- **No future or self-backdated attendance.** Marking a session dated after
  today throws `FUTURE_SESSION`; `selfCheckIn` is same-day only and cannot
  override a marker's record (`ALREADY_MARKED`). Backdated marker entries
  are allowed but flagged `lateEntry: true` with `markedAt`/`markedBy`.
- **Excused means approved leave.** `status: "excused"` requires a `leaveId`
  that is approved, for that person, in that scope, covering the session
  date (`LEAVE_REQUIRED` / `LEAVE_NOT_APPROVED`). `applyApprovedLeave`
  excuses only unmarked members and never overwrites present/absent/late.
  A person marked present during approved leave stays present with
  `leaveConflict: true` — surfaced, never silently rewritten either way.
- **History is snapshotted.** A session copies slot title/teacher/times and
  the roster (members effective on that date) at creation. Later routine or
  membership changes do not alter it; adding someone to a session is an
  explicit, reasoned, audited action. Published routines' slots are frozen.
- **Routine conflicts are real.** Same group *or* same teacher, same weekday,
  overlapping minutes and overlapping routine date ranges — checked across
  all non-archived routines in the scope (`ROUTINE_CONFLICT`). Adjacent
  slots (end == start) are fine; overnight slots are rejected, not wrapped.
- **Leave cannot be self-approved.** The decider must hold the approver role
  (`isAdmin` from the parent) and be neither the person nor the requester
  (`SELF_APPROVAL_FORBIDDEN`); rejection requires a note; overlapping
  pending/approved leave is refused; on-behalf requests are flagged
  `onBehalf`; retrospective requests are flagged, not hidden. Cancelling
  approved leave that has started needs an admin, and already-written
  excused records are counted in `affectedExcusedRecords`, not rewritten.
- **No invented balance.** There is no leave entitlement/balance in this
  module: `leaveSummary` returns recorded approved days (clipped to the
  range, by type) with `balance: null`. The institution's policy lives with
  the parent; this module will not fabricate one.
- **Corrections keep their past.** Re-marking the same status is idempotent;
  changing a status requires `correctionReason` and the audit log keeps the
  previous status. Closed sessions refuse changes until an admin reopens
  with a reason. Only the session teacher/creator or an admin may mark.

## Kill-switch

Flags: `module`, `routine`, `attendance`, `leave`. Disabling requires actor
+ reason and is audit-logged. Reads — routines, slots, members, sessions,
records, leave, summaries — stay available while disabled.

## Honest limits

Storage is an in-memory reference implementation; `migrations/` holds the
matching PostgreSQL schema (up/down: excused⇔leave CHECK, no-self-approval
CHECK, one session per slot+date, one record per session+person; unmarked =
no row) but it has not been applied to a live database here. Slot/membership/
leave overlap checks live in `service.js` (DB exclusion constraints would
need `btree_gist`). HTTP is wired (Wave 12, `routes.js` +
`server/education-wiring.js`, 31 routes under `/api/v1/attendance`):
`tenant.attendance.read` own records, `.self` check-in/leave,
`.write` staff marking, `.manage` roster/leave decisions;
scope/actor/isAdmin are session+membership-derived and cross-tenant
ids are 404. The parent must still wire notifications,
and any QR/biometric/geolocation proof behind self check-in — this module
records who claimed presence and how (`source`), it cannot prove a body was
in the room. "Today" is the UTC date of the injected `now`; a parent in
another timezone injects a `now` shifted to the institution's local date.
Nothing here claims a live institution, a real timetable, or a leave policy.

## PostgreSQL adapter (Wave 16)

`postgres-store.js` exports `PostgresAttendanceStore` over the `packages/db` adapter port,
persisting routines/slots/members/leave/sessions/records scoped by `scope_id` RLS, audit and kill-switch history. Migration `0003_attendance_pg_adapter.sql` adds `attendance_kill_switch_history`. Unmarked stays unmarked — no record is invented. `hydrate()` loads a snapshot at boot into the existing
synchronous service; the write methods persist each record in the exact
shapes the service produces. Honest scope: this is the durable layer
beside the in-memory service, not yet a drop-in database-backed service —
wiring every mutation through to these writes (and the service/BYPASSRLS
connection for hydrate) is host/coordinator work. Tests
(`tests/postgres-store.test.js`) run the real `packages/db` adapter over a
recording fake pool; no live PostgreSQL has been exercised.
