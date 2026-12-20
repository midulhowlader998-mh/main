import { randomUUID } from "node:crypto";
import { fail } from "./errors.js";
import { KillSwitch } from "./kill-switch.js";
import {
  assertDate, assertEnum, assertId, assertMinutes, assertText, assertWeekday,
  daysBetween, optText, weekdayOf,
} from "./validation.js";

/**
 * Attendance: routine (weekly timetable) + attendance sessions + leave.
 *
 * Honest by construction:
 * - Unmarked is NOT absent. A roster member with no record is reported as
 *   `unmarked` everywhere; percentages are of marked records only and are
 *   `null` (not 0) when nothing is marked. Bulk-absent exists only as the
 *   explicit, reasoned `markUnmarkedAbsent` action.
 * - No future attendance: marking a session dated after today is refused,
 *   and self check-in is same-day only (no backdating yourself present).
 *   Backdated marker entries are allowed but flagged `lateEntry`.
 * - `excused` requires an APPROVED leave covering that person and date.
 *   A marker's say-so alone cannot manufacture an excuse; conversely a
 *   person marked present during approved leave is recorded as present
 *   with `leaveConflict: true`, never silently rewritten either way.
 * - Sessions snapshot slot title/teacher/times and the roster at creation,
 *   so editing a routine or membership later never rewrites history.
 * - Leave cannot be self-approved (approver != person and != requester),
 *   rejection needs a note, and there is NO invented leave balance or
 *   entitlement — summaries count recorded approved days only.
 * - Corrections need a reason and keep the previous status in the audit log.
 *
 * actorId / isAdmin are inputs from the parent's auth layer, not proof of
 * identity; the parent must authenticate and only then pass them.
 * `now` defines "today" (its UTC date): a parent in another timezone
 * injects a `now` shifted to the institution's local date.
 */
export const ROUTINE_STATUSES = Object.freeze(["draft", "published", "archived"]);
export const SESSION_STATUSES = Object.freeze(["open", "closed"]);
export const ATTENDANCE_STATUSES = Object.freeze(["present", "absent", "late", "excused"]);
export const LEAVE_TYPES = Object.freeze(["sick", "casual", "earned", "maternity", "paternity", "study", "unpaid", "other"]);
export const LEAVE_STATUSES = Object.freeze(["pending", "approved", "rejected", "cancelled"]);
const MAX_LEAVE_DAYS = 366;

const overlaps = (aStart, aEnd, bStart, bEnd) => aStart < bEnd && bStart < aEnd; // minutes or ISO dates

export class AttendanceService {
  constructor({ now = () => new Date().toISOString(), idGen = (p) => `${p}_${randomUUID()}`, killSwitch = {} } = {}) {
    this.now = now;
    this.idGen = idGen;
    this.killSwitch = killSwitch instanceof KillSwitch ? killSwitch : new KillSwitch({ now, ...killSwitch });
    this.routines = new Map();   // id -> routine
    this.slots = new Map();      // id -> slot
    this.members = new Map();    // id -> membership (group roster, effective-dated)
    this.sessions = new Map();   // id -> session (snapshot)
    this.records = new Map();    // `${sessionId}:${personId}` -> record
    this.leaves = new Map();     // id -> leave request
    this.audit = [];
  }
  _today() { return this.now().slice(0, 10); }
  _audit(action, entityId, detail = {}) {
    this.audit.push({ id: this.idGen("aud"), action, entityId, detail, at: this.now() });
  }
  listAudit() { return structuredClone(this.audit); }

  /* ---------------- routine ---------------- */
  _routine(id) { const r = this.routines.get(id); if (!r) fail("ROUTINE_NOT_FOUND", `routine not found: ${id}`); return r; }
  _slot(id) { const s = this.slots.get(id); if (!s) fail("SLOT_NOT_FOUND", `slot not found: ${id}`); return s; }
  _assertRoutineOwner(r, actorId, isAdmin) {
    assertId(actorId, "actorId");
    if (!isAdmin && actorId !== r.createdBy) fail("FORBIDDEN", "only the routine creator or an admin may change it");
  }
  createRoutine({ actorId, scopeId, groupId, title, startsOn, endsOn } = {}) {
    this.killSwitch.assertEnabled("routine");
    assertId(actorId, "actorId"); assertId(scopeId, "scopeId"); assertId(groupId, "groupId");
    assertDate(startsOn, "startsOn"); assertDate(endsOn, "endsOn");
    if (endsOn < startsOn) fail("VALIDATION_FAILED", "endsOn must be on/after startsOn");
    const r = { id: this.idGen("rou"), scopeId, groupId, title: assertText(title, "title"),
      startsOn, endsOn, status: "draft", createdBy: actorId, createdAt: this.now(), publishedAt: null };
    this.routines.set(r.id, r);
    this._audit("routine.created", r.id, { scopeId, groupId, by: actorId });
    return structuredClone(r);
  }
  getRoutine(id) { return structuredClone(this._routine(id)); }
  /** Single-slot read (Wave 12 HTTP scope checks: slot -> routine -> scope). */
  getSlot(id) { return structuredClone(this._slot(id)); }
  listRoutines({ scopeId, groupId, status } = {}) {
    return [...this.routines.values()]
      .filter((r) => (!scopeId || r.scopeId === scopeId) && (!groupId || r.groupId === groupId) && (!status || r.status === status))
      .map((r) => structuredClone(r));
  }
  /** Conflict = same weekday, overlapping minutes, overlapping routine dates,
   *  and (same group OR same teacher) within the same scope. Checked across
   *  all non-archived routines, not just this one — a teacher cannot be in
   *  two rooms at once because two drafts each looked fine alone. */
  _assertNoSlotConflict(routine, cand, ignoreSlotId = null) {
    for (const s of this.slots.values()) {
      if (s.id === ignoreSlotId || s.weekday !== cand.weekday) continue;
      if (!overlaps(cand.startMinute, cand.endMinute, s.startMinute, s.endMinute)) continue;
      const other = this.routines.get(s.routineId);
      if (!other || other.status === "archived" || other.scopeId !== routine.scopeId) continue;
      if (routine.endsOn < other.startsOn || other.endsOn < routine.startsOn) continue;
      if (other.groupId === routine.groupId)
        fail("ROUTINE_CONFLICT", "group already has a slot at that time", { conflictingSlotId: s.id, kind: "group" });
      if (cand.teacherId && s.teacherId === cand.teacherId)
        fail("ROUTINE_CONFLICT", "teacher already has a slot at that time", { conflictingSlotId: s.id, kind: "teacher" });
    }
  }
  addSlot(routineId, { actorId, isAdmin = false, weekday, startMinute, endMinute, title, teacherId = null, room = null } = {}) {
    this.killSwitch.assertEnabled("routine");
    const r = this._routine(routineId);
    this._assertRoutineOwner(r, actorId, isAdmin);
    if (r.status !== "draft") fail("ROUTINE_NOT_DRAFT", "slots change only while the routine is a draft; archive and recreate to change a published routine");
    assertWeekday(weekday); assertMinutes(startMinute, "startMinute"); assertMinutes(endMinute, "endMinute");
    if (endMinute <= startMinute) fail("VALIDATION_FAILED", "endMinute must be after startMinute (overnight slots are not supported)");
    if (teacherId !== null) assertId(teacherId, "teacherId");
    const slot = { id: this.idGen("slt"), routineId, weekday, startMinute, endMinute,
      title: assertText(title, "title"), teacherId, room: optText(room, "room", 200), createdAt: this.now() };
    this._assertNoSlotConflict(r, slot);
    this.slots.set(slot.id, slot);
    this._audit("routine.slot_added", slot.id, { routineId, by: actorId });
    return structuredClone(slot);
  }
  removeSlot(slotId, { actorId, isAdmin = false } = {}) {
    this.killSwitch.assertEnabled("routine");
    const s = this._slot(slotId); const r = this._routine(s.routineId);
    this._assertRoutineOwner(r, actorId, isAdmin);
    if (r.status !== "draft") fail("ROUTINE_NOT_DRAFT", "slots change only while the routine is a draft");
    this.slots.delete(slotId);
    this._audit("routine.slot_removed", slotId, { routineId: r.id, by: actorId });
    return { removed: true, slotId };
  }
  listSlots(routineId) {
    this._routine(routineId);
    return [...this.slots.values()].filter((s) => s.routineId === routineId)
      .sort((a, b) => a.weekday - b.weekday || a.startMinute - b.startMinute)
      .map((s) => structuredClone(s));
  }
  publishRoutine(routineId, { actorId, isAdmin = false } = {}) {
    this.killSwitch.assertEnabled("routine");
    const r = this._routine(routineId);
    this._assertRoutineOwner(r, actorId, isAdmin);
    if (r.status !== "draft") fail("INVALID_STATE", `routine is ${r.status}, not draft`);
    if (![...this.slots.values()].some((s) => s.routineId === routineId))
      fail("ROUTINE_EMPTY", "a routine with no slots cannot be published");
    r.status = "published"; r.publishedAt = this.now();
    this._audit("routine.published", r.id, { by: actorId });
    return structuredClone(r);
  }
  archiveRoutine(routineId, { actorId, isAdmin = false } = {}) {
    this.killSwitch.assertEnabled("routine");
    const r = this._routine(routineId);
    this._assertRoutineOwner(r, actorId, isAdmin);
    if (r.status === "archived") return structuredClone(r);
    r.status = "archived";
    this._audit("routine.archived", r.id, { by: actorId });
    return structuredClone(r);
  }

  /* ---------------- roster ---------------- */
  addMember({ actorId, isAdmin = false, scopeId, groupId, personId, joinedOn, leftOn = null } = {}) {
    this.killSwitch.assertEnabled("attendance");
    assertId(actorId, "actorId"); assertId(scopeId, "scopeId"); assertId(groupId, "groupId"); assertId(personId, "personId");
    if (!isAdmin && actorId !== personId) fail("FORBIDDEN", "only an admin may add someone else to a roster");
    assertDate(joinedOn, "joinedOn");
    if (leftOn !== null) { assertDate(leftOn, "leftOn"); if (leftOn < joinedOn) fail("VALIDATION_FAILED", "leftOn must be on/after joinedOn"); }
    for (const m of this.members.values()) {
      if (m.scopeId !== scopeId || m.groupId !== groupId || m.personId !== personId) continue;
      const mEnd = m.leftOn ?? "9999-12-31", end = leftOn ?? "9999-12-31";
      if (joinedOn <= mEnd && m.joinedOn <= end)
        fail("MEMBER_OVERLAP", "person already has an overlapping membership in this group", { membershipId: m.id });
    }
    const m = { id: this.idGen("mem"), scopeId, groupId, personId, joinedOn, leftOn, createdAt: this.now() };
    this.members.set(m.id, m);
    this._audit("roster.member_added", m.id, { scopeId, groupId, personId, by: actorId });
    return structuredClone(m);
  }
  endMembership(membershipId, { actorId, isAdmin = false, leftOn } = {}) {
    this.killSwitch.assertEnabled("attendance");
    const m = this.members.get(membershipId);
    if (!m) fail("MEMBER_NOT_FOUND", `membership not found: ${membershipId}`);
    assertId(actorId, "actorId");
    if (!isAdmin && actorId !== m.personId) fail("FORBIDDEN", "only an admin or the person may end a membership");
    assertDate(leftOn, "leftOn");
    if (leftOn < m.joinedOn) fail("VALIDATION_FAILED", "leftOn must be on/after joinedOn");
    m.leftOn = leftOn;
    this._audit("roster.membership_ended", m.id, { leftOn, by: actorId });
    return structuredClone(m);
  }
  /** Single-membership read (Wave 12 HTTP scope checks). */
  getMember(id) {
    const m = this.members.get(id);
    if (!m) fail("MEMBER_NOT_FOUND", `membership not found: ${id}`);
    return structuredClone(m);
  }
  _rosterOn(scopeId, groupId, date) {
    return [...this.members.values()]
      .filter((m) => m.scopeId === scopeId && m.groupId === groupId
        && m.joinedOn <= date && (m.leftOn === null || date <= m.leftOn))
      .map((m) => m.personId).sort();
  }
  listMembers({ scopeId, groupId, onDate = null } = {}) {
    assertId(scopeId, "scopeId"); assertId(groupId, "groupId");
    if (onDate !== null) assertDate(onDate, "onDate");
    return [...this.members.values()]
      .filter((m) => m.scopeId === scopeId && m.groupId === groupId
        && (onDate === null || (m.joinedOn <= onDate && (m.leftOn === null || onDate <= m.leftOn))))
      .map((m) => structuredClone(m));
  }

  /* ---------------- sessions ---------------- */
  _session(id) { const s = this.sessions.get(id); if (!s) fail("SESSION_NOT_FOUND", `session not found: ${id}`); return s; }
  _newSession(fields) {
    const s = { id: this.idGen("ses"), status: "open", createdAt: this.now(),
      roster: this._rosterOn(fields.scopeId, fields.groupId, fields.date), ...fields };
    this.sessions.set(s.id, s);
    this._audit("attendance.session_created", s.id, { date: s.date, groupId: s.groupId, rosterSize: s.roster.length });
    return structuredClone(s);
  }
  createSessionFromSlot(slotId, { actorId, isAdmin = false, date } = {}) {
    this.killSwitch.assertEnabled("attendance");
    const slot = this._slot(slotId); const r = this._routine(slot.routineId);
    assertId(actorId, "actorId"); assertDate(date, "date");
    if (!isAdmin && actorId !== r.createdBy && actorId !== slot.teacherId)
      fail("FORBIDDEN", "only the routine creator, the slot teacher, or an admin may open a session");
    if (r.status !== "published") fail("ROUTINE_NOT_PUBLISHED", "sessions come only from a published routine");
    if (date < r.startsOn || date > r.endsOn) fail("DATE_OUT_OF_RANGE", "date is outside the routine's range");
    if (weekdayOf(date) !== slot.weekday)
      fail("WEEKDAY_MISMATCH", `slot is weekday ${slot.weekday}, ${date} is weekday ${weekdayOf(date)}`);
    for (const s of this.sessions.values())
      if (s.slotId === slotId && s.date === date)
        fail("SESSION_EXISTS", "a session for this slot and date already exists", { sessionId: s.id });
    return this._newSession({ scopeId: r.scopeId, groupId: r.groupId, date, title: slot.title,
      teacherId: slot.teacherId, startMinute: slot.startMinute, endMinute: slot.endMinute,
      routineId: r.id, slotId, createdBy: actorId });
  }
  createAdHocSession({ actorId, isAdmin = false, scopeId, groupId, date, title, teacherId = null, startMinute = null, endMinute = null } = {}) {
    this.killSwitch.assertEnabled("attendance");
    assertId(actorId, "actorId"); assertId(scopeId, "scopeId"); assertId(groupId, "groupId"); assertDate(date, "date");
    if (startMinute !== null) assertMinutes(startMinute, "startMinute");
    if (endMinute !== null) assertMinutes(endMinute, "endMinute");
    if (startMinute !== null && endMinute !== null && endMinute <= startMinute)
      fail("VALIDATION_FAILED", "endMinute must be after startMinute");
    return this._newSession({ scopeId, groupId, date, title: assertText(title, "title"),
      teacherId: teacherId ?? actorId, startMinute, endMinute, routineId: null, slotId: null, createdBy: actorId });
  }
  getSession(id) { return structuredClone(this._session(id)); }
  listSessions({ scopeId, groupId, from = null, to = null } = {}) {
    if (from !== null) assertDate(from, "from");
    if (to !== null) assertDate(to, "to");
    return [...this.sessions.values()]
      .filter((s) => (!scopeId || s.scopeId === scopeId) && (!groupId || s.groupId === groupId)
        && (from === null || s.date >= from) && (to === null || s.date <= to))
      .sort((a, b) => a.date.localeCompare(b.date) || (a.startMinute ?? 0) - (b.startMinute ?? 0))
      .map((s) => structuredClone(s));
  }
  _assertMarker(session, actorId, isAdmin) {
    assertId(actorId, "actorId");
    if (!isAdmin && actorId !== session.teacherId && actorId !== session.createdBy)
      fail("MARKER_NOT_AUTHORIZED", "only the session teacher/creator or an admin may mark attendance");
  }
  addPersonToSession(sessionId, { actorId, isAdmin = false, personId, reason } = {}) {
    this.killSwitch.assertEnabled("attendance");
    const s = this._session(sessionId);
    this._assertMarker(s, actorId, isAdmin);
    assertId(personId, "personId"); assertText(reason, "reason");
    if (s.status !== "open") fail("SESSION_CLOSED", "session is closed");
    if (s.roster.includes(personId)) return structuredClone(s);
    s.roster.push(personId); s.roster.sort();
    this._audit("attendance.roster_added", s.id, { personId, reason, by: actorId });
    return structuredClone(s);
  }
  closeSession(sessionId, { actorId, isAdmin = false } = {}) {
    this.killSwitch.assertEnabled("attendance");
    const s = this._session(sessionId);
    this._assertMarker(s, actorId, isAdmin);
    if (s.status === "closed") return structuredClone(s);
    s.status = "closed"; s.closedAt = this.now(); s.closedBy = actorId;
    this._audit("attendance.session_closed", s.id, { by: actorId, ...this._counts(s) });
    return structuredClone(s);
  }
  reopenSession(sessionId, { actorId, isAdmin = false, reason } = {}) {
    this.killSwitch.assertEnabled("attendance");
    const s = this._session(sessionId);
    assertId(actorId, "actorId");
    if (!isAdmin) fail("FORBIDDEN", "only an admin may reopen a closed session");
    assertText(reason, "reason");
    if (s.status !== "closed") fail("INVALID_STATE", "session is not closed");
    s.status = "open"; delete s.closedAt; delete s.closedBy;
    this._audit("attendance.session_reopened", s.id, { by: actorId, reason });
    return structuredClone(s);
  }

  /* ---------------- marking ---------------- */
  _approvedLeaveCovering(scopeId, personId, date) {
    return [...this.leaves.values()].find((l) => l.scopeId === scopeId && l.personId === personId
      && l.status === "approved" && l.startsOn <= date && date <= l.endsOn) ?? null;
  }
  _writeRecord(session, { personId, status, source, markedBy, leaveId = null, note = null }) {
    const key = `${session.id}:${personId}`;
    const covering = this._approvedLeaveCovering(session.scopeId, personId, session.date);
    const rec = { id: this.idGen("att"), sessionId: session.id, personId, status, source,
      markedBy, markedAt: this.now(), lateEntry: this._today() > session.date,
      leaveId, note, leaveConflict: Boolean(covering) && status !== "excused" };
    this.records.set(key, rec);
    return rec;
  }
  mark(sessionId, { actorId, isAdmin = false, personId, status, leaveId = null, note = null, correctionReason = null } = {}) {
    this.killSwitch.assertEnabled("attendance");
    const s = this._session(sessionId);
    this._assertMarker(s, actorId, isAdmin);
    assertId(personId, "personId"); assertEnum(status, ATTENDANCE_STATUSES, "status");
    if (s.status !== "open") fail("SESSION_CLOSED", "session is closed; an admin must reopen it to change records");
    if (s.date > this._today()) fail("FUTURE_SESSION", "attendance cannot be marked for a future date");
    if (!s.roster.includes(personId)) fail("NOT_IN_ROSTER", "person is not on this session's roster snapshot");
    if (status === "excused") {
      if (!leaveId) fail("LEAVE_REQUIRED", "excused requires an approved leaveId covering this date");
      const l = this.leaves.get(leaveId);
      if (!l || l.status !== "approved" || l.personId !== personId || l.scopeId !== s.scopeId
          || s.date < l.startsOn || s.date > l.endsOn)
        fail("LEAVE_NOT_APPROVED", "leaveId is not an approved leave for this person covering the session date");
    } else if (leaveId !== null) {
      fail("VALIDATION_FAILED", "leaveId is only for excused records");
    }
    const existing = this.records.get(`${s.id}:${personId}`);
    if (existing && existing.status === status) return structuredClone(existing); // idempotent
    if (existing && !correctionReason)
      fail("CORRECTION_REASON_REQUIRED", `already marked ${existing.status}; changing it needs correctionReason`,
        { previousStatus: existing.status });
    const rec = this._writeRecord(s, { personId, status, source: "marker", markedBy: actorId,
      leaveId, note: optText(note, "note") });
    this._audit(existing ? "attendance.corrected" : "attendance.marked", rec.id,
      { sessionId: s.id, personId, status, previousStatus: existing?.status ?? null,
        correctionReason, by: actorId, leaveConflict: rec.leaveConflict });
    return structuredClone(rec);
  }
  selfCheckIn(sessionId, { actorId } = {}) {
    this.killSwitch.assertEnabled("attendance");
    const s = this._session(sessionId);
    assertId(actorId, "actorId");
    if (s.status !== "open") fail("SESSION_CLOSED", "session is closed");
    if (s.date !== this._today()) fail("CHECKIN_DATE_MISMATCH", "self check-in is same-day only; a marker records other days");
    if (!s.roster.includes(actorId)) fail("NOT_IN_ROSTER", "you are not on this session's roster snapshot");
    const existing = this.records.get(`${s.id}:${actorId}`);
    if (existing) {
      if (existing.status === "present") return structuredClone(existing);
      fail("ALREADY_MARKED", `already marked ${existing.status}; a marker must correct it`, { previousStatus: existing.status });
    }
    const rec = this._writeRecord(s, { personId: actorId, status: "present", source: "self_checkin", markedBy: actorId });
    this._audit("attendance.self_checkin", rec.id, { sessionId: s.id, personId: actorId });
    return structuredClone(rec);
  }
  /** Explicit bulk action — the ONLY way unmarked becomes absent en masse. */
  markUnmarkedAbsent(sessionId, { actorId, isAdmin = false, reason } = {}) {
    this.killSwitch.assertEnabled("attendance");
    const s = this._session(sessionId);
    this._assertMarker(s, actorId, isAdmin);
    assertText(reason, "reason");
    if (s.status !== "open") fail("SESSION_CLOSED", "session is closed");
    if (s.date > this._today()) fail("FUTURE_SESSION", "attendance cannot be marked for a future date");
    let marked = 0;
    for (const personId of s.roster) {
      if (this.records.has(`${s.id}:${personId}`)) continue;
      this._writeRecord(s, { personId, status: "absent", source: "marker_bulk", markedBy: actorId, note: reason });
      marked++;
    }
    this._audit("attendance.unmarked_marked_absent", s.id, { marked, reason, by: actorId });
    return { sessionId: s.id, markedAbsent: marked };
  }
  /** Excuse unmarked roster members who hold approved leave for the date.
   *  Never overwrites an existing present/absent/late record. */
  applyApprovedLeave(sessionId, { actorId, isAdmin = false } = {}) {
    this.killSwitch.assertEnabled("attendance");
    const s = this._session(sessionId);
    this._assertMarker(s, actorId, isAdmin);
    if (s.status !== "open") fail("SESSION_CLOSED", "session is closed");
    if (s.date > this._today()) fail("FUTURE_SESSION", "attendance cannot be marked for a future date");
    let excused = 0;
    for (const personId of s.roster) {
      if (this.records.has(`${s.id}:${personId}`)) continue;
      const l = this._approvedLeaveCovering(s.scopeId, personId, s.date);
      if (!l) continue;
      this._writeRecord(s, { personId, status: "excused", source: "approved_leave", markedBy: actorId, leaveId: l.id });
      excused++;
    }
    this._audit("attendance.approved_leave_applied", s.id, { excused, by: actorId });
    return { sessionId: s.id, excused };
  }
  listRecords(sessionId) {
    const s = this._session(sessionId);
    return s.roster.map((personId) => {
      const r = this.records.get(`${s.id}:${personId}`);
      return r ? structuredClone(r) : { sessionId: s.id, personId, status: "unmarked" };
    });
  }
  _counts(session) {
    const c = { roster: session.roster.length, present: 0, absent: 0, late: 0, excused: 0, unmarked: 0 };
    for (const personId of session.roster) {
      const r = this.records.get(`${session.id}:${personId}`);
      if (r) c[r.status]++; else c.unmarked++;
    }
    return c;
  }
  sessionSummary(sessionId) {
    const s = this._session(sessionId);
    const c = this._counts(s);
    const marked = c.roster - c.unmarked;
    return { sessionId: s.id, date: s.date, status: s.status, ...c, marked,
      presentPercentOfMarked: marked === 0 ? null : Math.round(((c.present + c.late) / marked) * 10000) / 100,
      source: "recorded_records_only" };
  }
  personSummary({ scopeId, personId, from, to } = {}) {
    assertId(scopeId, "scopeId"); assertId(personId, "personId");
    assertDate(from, "from"); assertDate(to, "to");
    if (to < from) fail("VALIDATION_FAILED", "to must be on/after from");
    const c = { sessions: 0, present: 0, absent: 0, late: 0, excused: 0, unmarked: 0 };
    for (const s of this.sessions.values()) {
      if (s.scopeId !== scopeId || s.date < from || s.date > to || !s.roster.includes(personId)) continue;
      c.sessions++;
      const r = this.records.get(`${s.id}:${personId}`);
      if (r) c[r.status]++; else c.unmarked++;
    }
    const marked = c.sessions - c.unmarked;
    return { scopeId, personId, from, to, ...c, marked,
      presentPercentOfMarked: marked === 0 ? null : Math.round(((c.present + c.late) / marked) * 10000) / 100,
      source: "recorded_records_only" };
  }

  /* ---------------- leave ---------------- */
  _leave(id) { const l = this.leaves.get(id); if (!l) fail("LEAVE_NOT_FOUND", `leave not found: ${id}`); return l; }
  requestLeave({ actorId, isAdmin = false, scopeId, personId = null, type, startsOn, endsOn, reason } = {}) {
    this.killSwitch.assertEnabled("leave");
    assertId(actorId, "actorId"); assertId(scopeId, "scopeId");
    const person = personId ?? actorId;
    assertId(person, "personId");
    if (person !== actorId && !isAdmin) fail("FORBIDDEN", "only an admin may request leave for someone else");
    assertEnum(type, LEAVE_TYPES, "type");
    assertDate(startsOn, "startsOn"); assertDate(endsOn, "endsOn");
    if (endsOn < startsOn) fail("VALIDATION_FAILED", "endsOn must be on/after startsOn");
    const days = daysBetween(startsOn, endsOn) + 1;
    if (days > MAX_LEAVE_DAYS) fail("VALIDATION_FAILED", `leave range exceeds ${MAX_LEAVE_DAYS} days`);
    for (const l of this.leaves.values()) {
      if (l.scopeId !== scopeId || l.personId !== person) continue;
      if (l.status !== "pending" && l.status !== "approved") continue;
      if (startsOn <= l.endsOn && l.startsOn <= endsOn)
        fail("LEAVE_OVERLAP", "an overlapping pending/approved leave already exists", { leaveId: l.id, status: l.status });
    }
    const l = { id: this.idGen("lev"), scopeId, personId: person, requestedBy: actorId,
      onBehalf: person !== actorId, type, startsOn, endsOn, days,
      reason: assertText(reason, "reason", 2000), status: "pending",
      retrospective: endsOn < this._today(),
      decidedBy: null, decidedAt: null, decisionNote: null, createdAt: this.now() };
    this.leaves.set(l.id, l);
    this._audit("leave.requested", l.id, { personId: person, by: actorId, onBehalf: l.onBehalf, retrospective: l.retrospective });
    return structuredClone(l);
  }
  decideLeave(leaveId, { actorId, isAdmin = false, decision, note = null } = {}) {
    this.killSwitch.assertEnabled("leave");
    const l = this._leave(leaveId);
    assertId(actorId, "actorId");
    assertEnum(decision, ["approved", "rejected"], "decision");
    if (!isAdmin) fail("FORBIDDEN", "only an approver (admin role from the parent) may decide leave");
    if (actorId === l.personId || actorId === l.requestedBy)
      fail("SELF_APPROVAL_FORBIDDEN", "leave cannot be decided by the person or the requester");
    if (l.status !== "pending") fail("INVALID_STATE", `leave is ${l.status}, not pending`);
    if (decision === "rejected" && !note) fail("REASON_REQUIRED", "rejecting leave requires a note");
    if (decision === "approved") {
      for (const o of this.leaves.values()) {
        if (o.id === l.id || o.scopeId !== l.scopeId || o.personId !== l.personId || o.status !== "approved") continue;
        if (l.startsOn <= o.endsOn && o.startsOn <= l.endsOn)
          fail("LEAVE_OVERLAP", "an overlapping approved leave already exists", { leaveId: o.id });
      }
    }
    l.status = decision; l.decidedBy = actorId; l.decidedAt = this.now();
    l.decisionNote = optText(note, "note", 2000);
    this._audit(`leave.${decision}`, l.id, { by: actorId, personId: l.personId });
    return structuredClone(l);
  }
  cancelLeave(leaveId, { actorId, isAdmin = false, reason } = {}) {
    this.killSwitch.assertEnabled("leave");
    const l = this._leave(leaveId);
    assertId(actorId, "actorId"); assertText(reason, "reason");
    if (!isAdmin && actorId !== l.personId && actorId !== l.requestedBy)
      fail("FORBIDDEN", "only the person, the requester, or an admin may cancel leave");
    if (l.status === "cancelled" || l.status === "rejected")
      fail("INVALID_STATE", `leave is already ${l.status}`);
    if (l.status === "approved" && l.startsOn <= this._today() && !isAdmin)
      fail("FORBIDDEN", "cancelling approved leave that has started requires an admin");
    // Excused records already written stay written — reported, not rewritten.
    const affectedExcusedRecords = [...this.records.values()]
      .filter((r) => r.leaveId === l.id && r.status === "excused").length;
    l.status = "cancelled"; l.cancelledBy = actorId; l.cancelledAt = this.now(); l.cancelReason = reason;
    this._audit("leave.cancelled", l.id, { by: actorId, reason, affectedExcusedRecords });
    return { ...structuredClone(l), affectedExcusedRecords };
  }
  getLeave(id) { return structuredClone(this._leave(id)); }
  listLeave({ scopeId, personId = null, status = null } = {}) {
    assertId(scopeId, "scopeId");
    if (status !== null) assertEnum(status, LEAVE_STATUSES, "status");
    return [...this.leaves.values()]
      .filter((l) => l.scopeId === scopeId && (personId === null || l.personId === personId)
        && (status === null || l.status === status))
      .sort((a, b) => a.startsOn.localeCompare(b.startsOn))
      .map((l) => structuredClone(l));
  }
  /** Recorded approved days in range (clipped). No balance/entitlement is
   *  invented: this module does not know the institution's leave policy. */
  leaveSummary({ scopeId, personId, from, to } = {}) {
    assertId(scopeId, "scopeId"); assertId(personId, "personId");
    assertDate(from, "from"); assertDate(to, "to");
    if (to < from) fail("VALIDATION_FAILED", "to must be on/after from");
    const byType = {}; let approvedDays = 0, pending = 0;
    for (const l of this.leaves.values()) {
      if (l.scopeId !== scopeId || l.personId !== personId) continue;
      if (l.status === "pending" && l.startsOn <= to && from <= l.endsOn) pending++;
      if (l.status !== "approved") continue;
      const a = l.startsOn < from ? from : l.startsOn;
      const b = l.endsOn > to ? to : l.endsOn;
      if (b < a) continue;
      const d = daysBetween(a, b) + 1;
      approvedDays += d; byType[l.type] = (byType[l.type] ?? 0) + d;
    }
    return { scopeId, personId, from, to, approvedDays, byType, pendingRequests: pending,
      balance: null, source: "recorded_approved_leave_only" };
  }
}
