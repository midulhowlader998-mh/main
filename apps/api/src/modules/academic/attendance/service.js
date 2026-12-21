// Attendance service (steps 241-245): student attendance per
// class/section and teacher attendance per institution, absence
// reasons, correction history with separate approval, guardian
// notification outbox intents, and role-scoped reports. In-memory
// reference store; migrations/ mirrors it in PostgreSQL (not yet run
// live). Actor comes from the host session argument only; tenant,
// role or status in caller payloads are never trusted. Teacher scope
// comes from host-session classIds/sectionIds claims, guardian scope
// from childStudentIds (coordinator binds them from membership).
// A submitted session is never silently overwritten and there is no
// force flag: changes go through corrections that keep history.
import { randomUUID, createHash } from "node:crypto";
import { fail } from "./errors.js";

export const ATTENDANCE_STATUSES = Object.freeze(
  ["present", "absent", "late", "on_leave"]);
export const SESSION_KINDS = Object.freeze(["student", "teacher"]);
const MANAGERS = new Set(["owner", "admin"]);
const READ_ALL = new Set(["owner", "admin", "staff"]);
const ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const RATE_LIMIT = 120; // mutations per actor per minute
const RATE_WINDOW_MS = 60_000;
const TEACHER_BACKDATE_DAYS = 7;
const MANAGER_BACKDATE_DAYS = 366;
const LONG_ABSENCE_DAYS = 3;

const fingerprint = (obj) =>
  createHash("sha256").update(JSON.stringify(obj)).digest("hex");
const dayMs = 86_400_000;
const dateToMs = (d) => Date.parse(`${d}T00:00:00Z`);
const msToDate = (ms) => new Date(ms).toISOString().slice(0, 10);

function reqString(v, max) {
  if (typeof v !== "string") fail("VALIDATION");
  const t = v.trim().replace(/\s+/g, " ");
  if (!t || t.length > max) fail("VALIDATION");
  return t;
}
function optString(v, max) {
  if (v === undefined || v === null) return null;
  return reqString(v, max);
}
function optId(v) {
  if (v === undefined || v === null) return null;
  if (typeof v !== "string" || !ID_RE.test(v)) fail("VALIDATION");
  return v;
}
function reqId(v) {
  const id = optId(v);
  if (!id) fail("VALIDATION");
  return id;
}
function reqDate(v) {
  if (typeof v !== "string" || !DATE_RE.test(v)) fail("VALIDATION");
  const ms = dateToMs(v);
  if (Number.isNaN(ms) || msToDate(ms) !== v) fail("VALIDATION");
  return v;
}
function reqStatus(v) {
  if (!ATTENDANCE_STATUSES.includes(v)) fail("VALIDATION");
  return v;
}
function reasonFor(status, v) {
  if (status === "absent" || status === "on_leave") {
    if (typeof v !== "string" || !v.trim()) fail("REASON_REQUIRED");
    return reqString(v, 500);
  }
  return optString(v, 500);
}

export class AttendanceService {
  // auditSink(entry) optional host port; if it throws, the mutation is
  // rolled back and AUDIT_UNAVAILABLE is raised — no silent change.
  // rosterChecker({tenantId, institutionId, kind, classId, sectionId})
  // optional host port returning the expected personIds array, or
  // null/undefined when unknown; without it roster completeness is
  // honestly not checked (coordinator binds it when wiring).
  // calendarChecker({tenantId, institutionId, date}) optional host
  // port returning true when the institution is closed that date;
  // without it closed days are honestly not checked.
  constructor({ now = () => new Date(), auditSink = null,
    rosterChecker = null, calendarChecker = null } = {}) {
    this.now = now;
    this.auditSink = auditSink;
    this.rosterChecker = rosterChecker;
    this.calendarChecker = calendarChecker;
    this.sessions = new Map();
    this.records = new Map();
    this.corrections = new Map();
    this.notifications = []; // outbox intents, status pending
    this.audit = [];
    this.idempotency = new Map();
    this.rate = new Map();
  }

  // ---- actor / permission helpers -------------------------------------
  #actor(tenantId, actor) {
    if (!actor || typeof actor.accountId !== "string" || !actor.accountId)
      fail("UNAUTHENTICATED");
    if (!tenantId || actor.tenantId !== tenantId) fail("NOT_FOUND");
    return actor;
  }
  #manager(tenantId, actor) {
    this.#actor(tenantId, actor);
    if (actor.isOps || !MANAGERS.has(actor.role)) fail("FORBIDDEN");
    return actor;
  }
  #rateLimit(actor) {
    const t = this.now().getTime();
    const hits = (this.rate.get(actor.accountId) ?? []).filter(
      (x) => t - x < RATE_WINDOW_MS);
    if (hits.length >= RATE_LIMIT) fail("RATE_LIMITED");
    hits.push(t);
    this.rate.set(actor.accountId, hits);
  }
  #session(tenantId, sessionId) {
    const s = this.sessions.get(sessionId);
    if (!s || s.tenantId !== tenantId) fail("NOT_FOUND");
    return s;
  }
  #record(tenantId, recordId) {
    const r = this.records.get(recordId);
    if (!r || r.tenantId !== tenantId) fail("NOT_FOUND");
    return r;
  }
  #sessionRecords(sessionId) {
    return [...this.records.values()]
      .filter((r) => r.sessionId === sessionId)
      .sort((a, b) => a.personId.localeCompare(b.personId));
  }
  // Teacher scope: a class claim covers its sections; a section claim
  // covers that section. No claim, no scope.
  #teacherInScope(actor, classId, sectionId) {
    const classIds = Array.isArray(actor.classIds) ? actor.classIds : [];
    const sectionIds = Array.isArray(actor.sectionIds)
      ? actor.sectionIds : [];
    if (classId && classIds.includes(classId)) return true;
    if (sectionId && sectionIds.includes(sectionId)) return true;
    return false;
  }
  // Records of a session this actor may see; null = session invisible.
  #visibleRecords(actor, session) {
    const records = this.#sessionRecords(session.id);
    if (actor.isOps || READ_ALL.has(actor.role)) return records;
    if (actor.role === "teacher") {
      if (session.kind === "student" &&
          this.#teacherInScope(actor, session.classId, session.sectionId))
        return records;
      if (session.kind === "teacher")
        return records.filter((r) => r.personId === actor.accountId);
      return [];
    }
    if (actor.role === "student" && session.kind === "student")
      return records.filter((r) => r.personId === actor.accountId);
    if (actor.role === "guardian" && session.kind === "student") {
      const childIds = new Set(Array.isArray(actor.childStudentIds)
        ? actor.childStudentIds : []);
      return records.filter((r) => childIds.has(r.personId));
    }
    return [];
  }
  #countsOf(records) {
    const counts = { present: 0, absent: 0, late: 0, onLeave: 0,
      total: records.length };
    for (const r of records) {
      if (r.status === "on_leave") counts.onLeave += 1;
      else counts[r.status] += 1;
    }
    return counts;
  }
  #view(actor, session) {
    const records = this.#visibleRecords(actor, session);
    if (!records.length) return null;
    return { ...structuredClone(session),
      records: structuredClone(records), counts: this.#countsOf(records) };
  }
  #getVisible(tenantId, actor, sessionId) {
    this.#actor(tenantId, actor);
    const session = this.#session(tenantId, sessionId);
    const view = this.#view(actor, session);
    if (!view) fail("NOT_FOUND");
    return { session, view };
  }

  // Consecutive absent dates ending at `date` for one student,
  // counting a date absent when any record that date is absent and
  // none shows present/late. Includes records already stored plus an
  // optional not-yet-stored status for `date`.
  #absentStreak(tenantId, institutionId, personId, date, extraStatus) {
    const byDate = new Map();
    for (const r of this.records.values()) {
      if (r.tenantId !== tenantId || r.personId !== personId) continue;
      const s = this.sessions.get(r.sessionId);
      if (!s || s.kind !== "student" ||
          s.institutionId !== institutionId) continue;
      const cur = byDate.get(s.date) ?? { absent: false, here: false };
      if (r.status === "absent") cur.absent = true;
      if (r.status === "present" || r.status === "late") cur.here = true;
      byDate.set(s.date, cur);
    }
    if (extraStatus !== undefined) {
      const cur = byDate.get(date) ?? { absent: false, here: false };
      if (extraStatus === "absent") cur.absent = true;
      if (extraStatus === "present" || extraStatus === "late")
        cur.here = true;
      byDate.set(date, cur);
    }
    let streak = 0;
    for (let ms = dateToMs(date); ; ms -= dayMs) {
      const cur = byDate.get(msToDate(ms));
      if (!cur || !cur.absent || cur.here) break;
      streak += 1;
    }
    return streak;
  }
  #notify(session, record, kind) {
    this.notifications.push({
      id: randomUUID(), tenantId: session.tenantId,
      sessionId: session.id, recordId: record.id,
      studentId: record.personId, date: session.date,
      status: record.status, kind, delivery: "pending",
      createdAt: this.now().toISOString(),
    });
  }

  // Mutation wrapper: snapshot, apply, audit; audit failure rolls back.
  // Audit detail carries counts only — never reasons or names.
  #mutate(actor, tenantId, action, sessionId, detail, apply) {
    const snap = {
      sessions: structuredClone(this.sessions),
      records: structuredClone(this.records),
      corrections: structuredClone(this.corrections),
      notifications: structuredClone(this.notifications),
      idempotency: structuredClone(this.idempotency),
      auditLen: this.audit.length,
    };
    const result = apply();
    const entry = {
      id: randomUUID(), tenantId, actorId: actor.accountId, action,
      sessionId: sessionId ?? null, detail,
      at: this.now().toISOString(),
    };
    try {
      if (this.auditSink) this.auditSink(structuredClone(entry));
    } catch {
      this.sessions = snap.sessions; this.records = snap.records;
      this.corrections = snap.corrections;
      this.notifications = snap.notifications;
      this.idempotency = snap.idempotency;
      this.audit.length = snap.auditLen;
      fail("AUDIT_UNAVAILABLE");
    }
    this.audit.push(entry);
    return result;
  }

  // ---- submit (step 242 core flow) ------------------------------------
  submitSession({ tenantId, actor, institutionId, kind = "student",
    classId, sectionId, date, periodOrdinal = 0, entries,
    idempotencyKey } = {}) {
    this.#actor(tenantId, actor);
    if (actor.isOps) fail("FORBIDDEN");
    const isManager = MANAGERS.has(actor.role);
    if (!isManager && actor.role !== "teacher") fail("FORBIDDEN");
    if (!SESSION_KINDS.includes(kind)) fail("VALIDATION");
    // Teachers record students in their own scope only — never teacher
    // attendance (no self-marking), never another teacher's class.
    if (!isManager && kind !== "student") fail("FORBIDDEN");
    institutionId = reqId(institutionId);
    date = reqDate(date);
    if (!Number.isInteger(periodOrdinal) || periodOrdinal < 0 ||
        periodOrdinal > 20) fail("VALIDATION");
    if (kind === "student") {
      classId = reqId(classId);
      sectionId = optId(sectionId);
    } else {
      if (classId !== undefined && classId !== null) fail("VALIDATION");
      if (sectionId !== undefined && sectionId !== null) fail("VALIDATION");
      classId = null; sectionId = null;
    }
    if (!isManager &&
        !this.#teacherInScope(actor, classId, sectionId)) fail("FORBIDDEN");
    const todayMs = dateToMs(msToDate(this.now().getTime()));
    const ageDays = (todayMs - dateToMs(date)) / dayMs;
    if (ageDays < 0) fail("VALIDATION"); // future date
    if (ageDays > (isManager ? MANAGER_BACKDATE_DAYS
        : TEACHER_BACKDATE_DAYS)) fail("BACKDATED_SESSION");
    if (this.calendarChecker?.({ tenantId, institutionId, date }))
      fail("INSTITUTION_CLOSED");
    if (!Array.isArray(entries) || entries.length === 0 ||
        entries.length > 500) fail("VALIDATION");
    const seen = new Set();
    const clean = entries.map((e) => {
      if (!e || typeof e !== "object") fail("VALIDATION");
      const personId = reqId(e.personId);
      if (seen.has(personId)) fail("VALIDATION"); // same person twice
      seen.add(personId);
      const status = reqStatus(e.status);
      return { personId, status, reason: reasonFor(status, e.reason),
        personNameBn: optString(e.personNameBn, 120),
        personNameEn: optString(e.personNameEn, 120) };
    });
    if (this.rosterChecker) {
      const roster = this.rosterChecker({ tenantId, institutionId, kind,
        classId, sectionId });
      if (Array.isArray(roster)) {
        const rosterSet = new Set(roster);
        const missing = roster.filter((id) => !seen.has(id));
        if (missing.length) fail("ROSTER_INCOMPLETE",
          { missingCount: missing.length,
            missingIds: missing.slice(0, 50) });
        const extra = [...seen].filter((id) => !rosterSet.has(id));
        if (extra.length) fail("NOT_ON_ROSTER",
          { extraCount: extra.length, extraIds: extra.slice(0, 50) });
      }
    }
    const scopeKey = [tenantId, institutionId, kind, classId ?? "",
      sectionId ?? "", date, periodOrdinal].join("|");
    const payload = { institutionId, kind, classId, sectionId, date,
      periodOrdinal,
      entries: [...clean].sort((a, b) =>
        a.personId.localeCompare(b.personId)) };
    if (idempotencyKey !== undefined) {
      reqString(idempotencyKey, 128);
      const prior = this.idempotency.get(
        `${tenantId}|${actor.accountId}|${idempotencyKey}`);
      if (prior) {
        if (prior.fingerprint !== fingerprint(payload))
          fail("IDEMPOTENCY_CONFLICT");
        const view = this.#view(actor, this.#session(tenantId,
          prior.sessionId));
        const { scopeKey: _drop, ...pub } = view;
        return { ...pub, duplicate: true };
      }
    }
    for (const s of this.sessions.values()) {
      if (s.scopeKey === scopeKey) fail("SESSION_ALREADY_RECORDED");
    }
    this.#rateLimit(actor);
    const session = {
      id: randomUUID(), tenantId, institutionId, kind, classId,
      sectionId, date, periodOrdinal, scopeKey,
      submittedBy: actor.accountId,
      submittedAt: this.now().toISOString(),
    };
    return this.#mutate(actor, tenantId, "session.submit", session.id,
      { kind, date, periodOrdinal, recordCount: clean.length }, () => {
        this.sessions.set(session.id, session);
        for (const e of clean) {
          const record = { id: randomUUID(), tenantId,
            sessionId: session.id, ...e, version: 1,
            createdAt: this.now().toISOString(),
            updatedAt: this.now().toISOString() };
          this.records.set(record.id, record);
          if (kind === "student" && e.status === "absent") {
            const streak = this.#absentStreak(tenantId, institutionId,
              e.personId, date);
            this.#notify(session, record, streak >= LONG_ABSENCE_DAYS
              ? "guardian_long_absence" : "guardian_absence");
          }
        }
        if (idempotencyKey !== undefined) {
          this.idempotency.set(
            `${tenantId}|${actor.accountId}|${idempotencyKey}`,
            { fingerprint: fingerprint(payload), sessionId: session.id });
        }
        const { scopeKey: _drop, ...pub } = session;
        const records = this.#sessionRecords(session.id);
        return { ...structuredClone(pub),
          records: structuredClone(records),
          counts: this.#countsOf(records), duplicate: false };
      });
  }

  // ---- reads ------------------------------------------------------------
  getSession({ tenantId, actor, sessionId } = {}) {
    const { view } = this.#getVisible(tenantId, actor, reqId(sessionId));
    const { scopeKey: _drop, ...pub } = view;
    return pub;
  }

  listSessions({ tenantId, actor, institutionId, kind, classId,
    sectionId, date, limit = 50, offset = 0 } = {}) {
    this.#actor(tenantId, actor);
    if (kind !== undefined && !SESSION_KINDS.includes(kind))
      fail("VALIDATION");
    if (date !== undefined) reqDate(date);
    if (!Number.isInteger(limit) || limit < 1 || limit > 200 ||
        !Number.isInteger(offset) || offset < 0) fail("VALIDATION");
    const items = [];
    for (const s of this.sessions.values()) {
      if (s.tenantId !== tenantId) continue;
      if (institutionId !== undefined &&
          s.institutionId !== institutionId) continue;
      if (kind !== undefined && s.kind !== kind) continue;
      if (classId !== undefined && s.classId !== classId) continue;
      if (sectionId !== undefined && s.sectionId !== sectionId) continue;
      if (date !== undefined && s.date !== date) continue;
      const view = this.#view(actor, s);
      if (!view) continue;
      const { scopeKey: _drop, ...pub } = view;
      items.push(pub);
    }
    items.sort((a, b) => b.date.localeCompare(a.date) ||
      a.periodOrdinal - b.periodOrdinal);
    return { items: items.slice(offset, offset + limit),
      total: items.length, limit, offset };
  }

  // ---- corrections ------------------------------------------------------
  requestCorrection({ tenantId, actor, recordId, newStatus, reason } = {}) {
    this.#actor(tenantId, actor);
    if (actor.isOps) fail("FORBIDDEN");
    const record = this.#record(tenantId, reqId(recordId));
    const session = this.#session(tenantId, record.sessionId);
    const isManager = MANAGERS.has(actor.role);
    const teacherMay = actor.role === "teacher" &&
      session.kind === "student" &&
      this.#teacherInScope(actor, session.classId, session.sectionId);
    if (!isManager && !teacherMay) fail("FORBIDDEN");
    newStatus = reqStatus(newStatus);
    if (newStatus === record.status) fail("VALIDATION");
    reason = reqString(reason, 500);
    // The new status must also carry its absence/leave reason basis:
    // the correction reason serves as it when approving to absent.
    for (const c of this.corrections.values()) {
      if (c.recordId === record.id && c.status === "pending")
        fail("CORRECTION_PENDING");
    }
    this.#rateLimit(actor);
    const correction = {
      id: randomUUID(), tenantId, sessionId: session.id,
      recordId: record.id, personId: record.personId,
      oldStatus: record.status, newStatus, reason,
      requestedBy: actor.accountId, status: "pending",
      decidedBy: null, decisionNote: null,
      createdAt: this.now().toISOString(), decidedAt: null,
    };
    return this.#mutate(actor, tenantId, "correction.request", session.id,
      { recordId: record.id, oldStatus: correction.oldStatus,
        newStatus }, () => {
        this.corrections.set(correction.id, correction);
        return structuredClone(correction);
      });
  }

  decideCorrection({ tenantId, actor, correctionId, decision,
    note } = {}) {
    this.#manager(tenantId, actor);
    const correction = this.corrections.get(reqId(correctionId));
    if (!correction || correction.tenantId !== tenantId)
      fail("NOT_FOUND");
    if (decision !== "approve" && decision !== "reject")
      fail("VALIDATION");
    if (correction.status !== "pending") fail("CORRECTION_DECIDED");
    if (correction.requestedBy === actor.accountId)
      fail("SELF_APPROVAL");
    const session = this.#session(tenantId, correction.sessionId);
    const record = this.#record(tenantId, correction.recordId);
    this.#rateLimit(actor);
    return this.#mutate(actor, tenantId, "correction.decide", session.id,
      { correctionId: correction.id, decision,
        oldStatus: correction.oldStatus,
        newStatus: correction.newStatus }, () => {
        correction.status = decision === "approve"
          ? "approved" : "rejected";
        correction.decidedBy = actor.accountId;
        correction.decisionNote = optString(note, 500);
        correction.decidedAt = this.now().toISOString();
        if (decision === "approve") {
          const wasAbsent = record.status === "absent";
          record.status = correction.newStatus;
          if (correction.newStatus === "absent" ||
              correction.newStatus === "on_leave") {
            record.reason = correction.reason;
          } else if (wasAbsent || record.reason) {
            record.reason = null;
          }
          record.version += 1;
          record.updatedAt = this.now().toISOString();
          if (session.kind === "student" &&
              (wasAbsent || record.status === "absent")) {
            const streak = this.#absentStreak(tenantId,
              session.institutionId, record.personId, session.date);
            this.#notify(session, record,
              record.status === "absent" && streak >= LONG_ABSENCE_DAYS
                ? "guardian_long_absence" : "guardian_absence");
          }
        }
        return { correction: structuredClone(correction),
          record: structuredClone(record) };
      });
  }

  listCorrections({ tenantId, actor, sessionId } = {}) {
    const { session, view } = this.#getVisible(tenantId, actor,
      reqId(sessionId));
    const visibleRecordIds = new Set(view.records.map((r) => r.id));
    const items = [...this.corrections.values()]
      .filter((c) => c.sessionId === session.id &&
        visibleRecordIds.has(c.recordId))
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
    return { items: structuredClone(items), total: items.length };
  }

  // ---- report -------------------------------------------------------------
  report({ tenantId, actor, institutionId, kind = "student", classId,
    sectionId, dateFrom, dateTo } = {}) {
    this.#actor(tenantId, actor);
    if (!SESSION_KINDS.includes(kind)) fail("VALIDATION");
    dateFrom = reqDate(dateFrom);
    dateTo = reqDate(dateTo);
    const spanDays = (dateToMs(dateTo) - dateToMs(dateFrom)) / dayMs;
    if (spanDays < 0 || spanDays > 366) fail("VALIDATION");
    const perPerson = new Map();
    const absentDates = new Map(); // personId -> Map(date -> {absent,here})
    let sessionCount = 0;
    let recordCount = 0;
    for (const s of this.sessions.values()) {
      if (s.tenantId !== tenantId || s.kind !== kind) continue;
      if (institutionId !== undefined &&
          s.institutionId !== institutionId) continue;
      if (classId !== undefined && s.classId !== classId) continue;
      if (sectionId !== undefined && s.sectionId !== sectionId) continue;
      if (s.date < dateFrom || s.date > dateTo) continue;
      const records = this.#visibleRecords(actor, s);
      if (!records.length) continue;
      sessionCount += 1;
      for (const r of records) {
        recordCount += 1;
        const p = perPerson.get(r.personId) ?? {
          personId: r.personId, personNameBn: r.personNameBn,
          personNameEn: r.personNameEn, present: 0, absent: 0,
          late: 0, onLeave: 0, total: 0 };
        if (r.status === "on_leave") p.onLeave += 1;
        else p[r.status] += 1;
        p.total += 1;
        perPerson.set(r.personId, p);
        const dates = absentDates.get(r.personId) ?? new Map();
        const cur = dates.get(s.date) ?? { absent: false, here: false };
        if (r.status === "absent") cur.absent = true;
        if (r.status === "present" || r.status === "late")
          cur.here = true;
        dates.set(s.date, cur);
        absentDates.set(r.personId, dates);
      }
    }
    const people = [...perPerson.values()]
      .sort((a, b) => a.personId.localeCompare(b.personId))
      .map((p) => {
        // Longest run of consecutive absent dates inside the range.
        let longest = 0, run = 0;
        for (let ms = dateToMs(dateFrom); ms <= dateToMs(dateTo);
             ms += dayMs) {
          const cur = absentDates.get(p.personId)?.get(msToDate(ms));
          if (cur?.absent && !cur.here) { run += 1; }
          else { run = 0; }
          longest = Math.max(longest, run);
        }
        return { ...p,
          attendanceRate: p.total === 0 ? null
            : Math.round(((p.present + p.late) / p.total) * 1000) / 1000,
          longestAbsentStreak: longest,
          longAbsence: longest >= LONG_ABSENCE_DAYS };
      });
    const totals = { present: 0, absent: 0, late: 0, onLeave: 0,
      total: recordCount };
    for (const p of people) {
      totals.present += p.present; totals.absent += p.absent;
      totals.late += p.late; totals.onLeave += p.onLeave;
    }
    return { kind, dateFrom, dateTo, sessionCount, recordCount,
      totals, people,
      longAbsence: people.filter((p) => p.longAbsence)
        .map((p) => ({ personId: p.personId,
          longestAbsentStreak: p.longestAbsentStreak })) };
  }

  // ---- audit / notifications (owner/admin/ops only) ---------------------
  #privilegedRead(tenantId, actor) {
    this.#actor(tenantId, actor);
    if (!actor.isOps && !MANAGERS.has(actor.role)) fail("FORBIDDEN");
  }
  auditForSession({ tenantId, actor, sessionId } = {}) {
    this.#privilegedRead(tenantId, actor);
    const session = this.#session(tenantId, reqId(sessionId));
    const items = this.audit.filter((a) => a.tenantId === tenantId &&
      a.sessionId === session.id);
    return { items: structuredClone(items), total: items.length };
  }
  listNotifications({ tenantId, actor, sessionId } = {}) {
    this.#privilegedRead(tenantId, actor);
    const session = this.#session(tenantId, reqId(sessionId));
    const items = this.notifications.filter((n) =>
      n.tenantId === tenantId && n.sessionId === session.id);
    return { items: structuredClone(items), total: items.length };
  }

  // Internal counted proof (tests/coordinator), no actor surface.
  counts() {
    const byStatus = { pending: 0, approved: 0, rejected: 0 };
    for (const c of this.corrections.values()) byStatus[c.status] += 1;
    return {
      sessions: this.sessions.size,
      records: this.records.size,
      corrections: byStatus,
      pendingNotifications: this.notifications
        .filter((n) => n.delivery === "pending").length,
      auditEntries: this.audit.length,
    };
  }
}
