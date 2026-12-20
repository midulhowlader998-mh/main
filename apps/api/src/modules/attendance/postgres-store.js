import { AttendanceError } from "./errors.js";
import { AttendanceService } from "./service.js";
import { KillSwitch } from "./kill-switch.js";
import { daysBetween } from "./validation.js";

/**
 * PostgreSQL persistence for Attendance over the packages/db adapter port.
 *
 * Host wiring (coordinator-owned):
 *   import { createPostgresAdapter } from ".../packages/db/src/index.js";
 *   const pg = new PostgresAttendanceStore(createPostgresAdapter({ env }));
 *   const service = await pg.hydrate({ serviceOptions });
 * Requires migrations 0001 + 0002 + 0003 + 0004 applied (0003
 * persists the kill-switch history; 0004 makes it deny-all).
 *
 * Honest scope: AttendanceService is synchronous over in-memory
 * Maps, so this adapter is the durable layer beside it, NOT a
 * drop-in store: hydrate() loads a snapshot at boot and the write
 * methods persist each record in the exact shapes the service
 * produces. Wiring every service mutation through to these writes
 * is host/coordinator work; nothing here claims the live service is
 * already database-backed, unmarked stays unmarked (no record is
 * invented here), and no live PostgreSQL has been exercised by the
 * tests (recording fake pool).
 *
 * Isolation: routines/members/leave/sessions are FORCE RLS by
 * scope_id (0002: scope is the tenant), slots/records through their
 * routine/session; writes run through db.withTenant(scopeId).
 * Kill-switch history and the whole-store hydrate run on the plain
 * connection, which must be the BYPASSRLS service role. Dates are
 * DATE columns and round-trip as YYYY-MM-DD strings.
 */

const ROUTINE_COLS =
  "id, scope_id, group_id, title, starts_on, ends_on, status, created_by, published_at, created_at";
const SLOT_COLS =
  "id, routine_id, weekday, start_minute, end_minute, title, teacher_id, room, created_at";
const MEMBER_COLS =
  "id, scope_id, group_id, person_id, joined_on, left_on, created_at";
const LEAVE_COLS =
  "id, scope_id, person_id, requested_by, on_behalf, type, starts_on, " +
  "ends_on, reason, status, retrospective, decided_by, decided_at, " +
  "decision_note, cancelled_by, cancelled_at, cancel_reason, created_at";
const SESSION_COLS =
  "id, scope_id, group_id, date, title, teacher_id, start_minute, " +
  "end_minute, routine_id, slot_id, roster, status, created_by, " +
  "closed_at, closed_by, created_at";
const RECORD_COLS =
  "id, session_id, person_id, status, source, marked_by, marked_at, " +
  "late_entry, leave_id, leave_conflict, note";

function iso(value) {
  if (value instanceof Date) return value.toISOString();
  return new Date(value).toISOString();
}
function isoOpt(value) {
  return value === null || value === undefined ? null : iso(value);
}
function dateOnly(value) {
  if (value === null || value === undefined) return null;
  if (value instanceof Date) return value.toISOString().slice(0, 10);
  return String(value).slice(0, 10);
}

function toRoutine(r) {
  return {
    id: r.id, scopeId: r.scope_id, groupId: r.group_id, title: r.title,
    startsOn: dateOnly(r.starts_on), endsOn: dateOnly(r.ends_on),
    status: r.status, createdBy: r.created_by,
    createdAt: iso(r.created_at), publishedAt: isoOpt(r.published_at),
  };
}
function toSlot(r) {
  return {
    id: r.id, routineId: r.routine_id, weekday: r.weekday,
    startMinute: r.start_minute, endMinute: r.end_minute, title: r.title,
    teacherId: r.teacher_id ?? null, room: r.room ?? null,
    createdAt: iso(r.created_at),
  };
}
function toMember(r) {
  return {
    id: r.id, scopeId: r.scope_id, groupId: r.group_id,
    personId: r.person_id, joinedOn: dateOnly(r.joined_on),
    leftOn: dateOnly(r.left_on), createdAt: iso(r.created_at),
  };
}
function toLeave(r) {
  const startsOn = dateOnly(r.starts_on), endsOn = dateOnly(r.ends_on);
  return {
    id: r.id, scopeId: r.scope_id, personId: r.person_id,
    requestedBy: r.requested_by, onBehalf: r.on_behalf, type: r.type,
    startsOn, endsOn, days: daysBetween(startsOn, endsOn) + 1,
    reason: r.reason, status: r.status, retrospective: r.retrospective,
    decidedBy: r.decided_by ?? null, decidedAt: isoOpt(r.decided_at),
    decisionNote: r.decision_note ?? null,
    ...(r.cancelled_by
      ? { cancelledBy: r.cancelled_by, cancelledAt: isoOpt(r.cancelled_at),
          cancelReason: r.cancel_reason ?? null }
      : {}),
    createdAt: iso(r.created_at),
  };
}
function toSession(r) {
  return {
    id: r.id, status: r.status, createdAt: iso(r.created_at),
    roster: [...(r.roster ?? [])], scopeId: r.scope_id,
    groupId: r.group_id, date: dateOnly(r.date), title: r.title,
    teacherId: r.teacher_id ?? null,
    startMinute: r.start_minute ?? null, endMinute: r.end_minute ?? null,
    routineId: r.routine_id ?? null, slotId: r.slot_id ?? null,
    createdBy: r.created_by,
    ...(r.closed_at
      ? { closedAt: iso(r.closed_at), closedBy: r.closed_by } : {}),
  };
}
function toRecord(r) {
  return {
    id: r.id, sessionId: r.session_id, personId: r.person_id,
    status: r.status, source: r.source, markedBy: r.marked_by,
    markedAt: iso(r.marked_at), lateEntry: r.late_entry,
    leaveId: r.leave_id ?? null, note: r.note ?? null,
    leaveConflict: r.leave_conflict,
  };
}

function mapDbError(err) {
  if (err instanceof AttendanceError) return err;
  const cause = err?.cause ?? err;
  if (cause?.code === "23505") {
    const constraint = String(cause.constraint ?? "");
    if (constraint.includes("slot_date")) {
      return new AttendanceError("SESSION_EXISTS",
        "a session for this slot and date already exists");
    }
    return new AttendanceError("CONFLICT",
      `unique constraint violated (${constraint || "unknown"}); re-read and retry`);
  }
  return null;
}

const placeholders = (n) =>
  Array.from({ length: n }, (_, i) => `$${i + 1}`).join(",");

export class PostgresAttendanceStore {
  constructor(db) {
    if (!db || typeof db.query !== "function" ||
        typeof db.transaction !== "function") {
      throw new TypeError(
        "PostgresAttendanceStore needs a packages/db adapter ({ query, transaction, withTenant })");
    }
    this.db = db;
  }

  async #guard(fn) {
    try { return await fn(); }
    catch (err) { throw mapDbError(err) ?? err; }
  }

  async #scope(scopeId, fn) {
    if (typeof this.db.withTenant === "function") {
      return this.db.withTenant(scopeId, fn);
    }
    return this.db.transaction(fn);
  }

  async #upsert(tx, table, cols, params, conflict = "id") {
    const sets = cols.split(", ")
      .filter((col) => col !== conflict && col !== "created_at")
      .map((col) => `${col} = EXCLUDED.${col}`).join(", ");
    const { rows } = await tx.query(
      `INSERT INTO ${table} (${cols}) VALUES (${placeholders(params.length)}) ` +
        `ON CONFLICT (${conflict}) DO UPDATE SET ${sets} RETURNING ${cols}`,
      params);
    return rows[0];
  }

  async upsertRoutine(routine) {
    return this.#guard(() => this.#scope(routine.scopeId, async (tx) =>
      toRoutine(await this.#upsert(tx, "attendance_routines", ROUTINE_COLS,
        [routine.id, routine.scopeId, routine.groupId, routine.title,
          routine.startsOn, routine.endsOn, routine.status,
          routine.createdBy, routine.publishedAt ?? null,
          routine.createdAt]))));
  }

  /** Slot writes scope through the routine's scope (RLS EXISTS policy). */
  async upsertSlot(slot, scopeId) {
    return this.#guard(() => this.#scope(scopeId, async (tx) =>
      toSlot(await this.#upsert(tx, "attendance_slots", SLOT_COLS,
        [slot.id, slot.routineId, slot.weekday, slot.startMinute,
          slot.endMinute, slot.title, slot.teacherId ?? null,
          slot.room ?? null, slot.createdAt]))));
  }

  async deleteSlot(slotId, scopeId) {
    return this.#guard(() => this.#scope(scopeId, async (tx) => {
      const { rows } = await tx.query(
        "DELETE FROM attendance_slots WHERE id = $1 RETURNING id", [slotId]);
      return rows.length > 0;
    }));
  }

  async upsertMember(member) {
    return this.#guard(() => this.#scope(member.scopeId, async (tx) =>
      toMember(await this.#upsert(tx, "attendance_members", MEMBER_COLS,
        [member.id, member.scopeId, member.groupId, member.personId,
          member.joinedOn, member.leftOn ?? null, member.createdAt]))));
  }

  async upsertLeave(leave) {
    return this.#guard(() => this.#scope(leave.scopeId, async (tx) =>
      toLeave(await this.#upsert(tx, "attendance_leave", LEAVE_COLS,
        [leave.id, leave.scopeId, leave.personId, leave.requestedBy,
          Boolean(leave.onBehalf), leave.type, leave.startsOn, leave.endsOn,
          leave.reason, leave.status, Boolean(leave.retrospective),
          leave.decidedBy ?? null, leave.decidedAt ?? null,
          leave.decisionNote ?? null, leave.cancelledBy ?? null,
          leave.cancelledAt ?? null, leave.cancelReason ?? null,
          leave.createdAt]))));
  }

  async upsertSession(session) {
    return this.#guard(() => this.#scope(session.scopeId, async (tx) =>
      toSession(await this.#upsert(tx, "attendance_sessions", SESSION_COLS,
        [session.id, session.scopeId, session.groupId, session.date,
          session.title, session.teacherId ?? null,
          session.startMinute ?? null, session.endMinute ?? null,
          session.routineId ?? null, session.slotId ?? null,
          JSON.stringify(session.roster ?? []), session.status,
          session.createdBy, session.closedAt ?? null,
          session.closedBy ?? null, session.createdAt]))));
  }

  /**
   * Upsert one attendance record by (session, person): a correction
   * replaces the record exactly as the service's Map does; the
   * previous status lives in the audit log, not here.
   */
  async upsertRecord(record, scopeId) {
    return this.#guard(() => this.#scope(scopeId, async (tx) => {
      const sets = RECORD_COLS.split(", ")
        .filter((col) => !["id", "session_id", "person_id"].includes(col))
        .map((col) => `${col} = EXCLUDED.${col}`).join(", ");
      const { rows } = await tx.query(
        `INSERT INTO attendance_records (${RECORD_COLS}) ` +
          `VALUES (${placeholders(11)}) ON CONFLICT (session_id, person_id) ` +
          `DO UPDATE SET ${sets} RETURNING ${RECORD_COLS}`,
        [record.id, record.sessionId, record.personId, record.status,
          record.source, record.markedBy, record.markedAt,
          Boolean(record.lateEntry), record.leaveId ?? null,
          Boolean(record.leaveConflict), record.note ?? null]);
      return toRecord(rows[0]);
    }));
  }

  async insertAudit(entry, { scopeId = null } = {}) {
    const run = async (tx) => {
      await tx.query(
        "INSERT INTO attendance_audit_log (id, action, entity_id, detail, created_at, tenant_id) " +
          `VALUES (${placeholders(6)}) ON CONFLICT (id) DO NOTHING`,
        [entry.id, entry.action, entry.entityId,
          JSON.stringify(entry.detail ?? {}), entry.at, scopeId]);
    };
    return this.#guard(() => scopeId === null
      ? this.db.transaction(run)
      : this.#scope(scopeId, run));
  }

  async setKillSwitchFlag(record) {
    return this.#guard(async () => {
      await this.db.query(
        "INSERT INTO attendance_kill_switch_history (flag, value, actor_id, reason, created_at) " +
          `VALUES (${placeholders(5)})`,
        [record.flag, Boolean(record.value), record.by,
          record.reason ?? null, record.at]);
      return { ...record };
    });
  }

  // ---- snapshot / hydrate (service connection only; see header) ----

  async loadSnapshot() {
    return this.#guard(async () => {
      const routines = await this.db.query(
        `SELECT ${ROUTINE_COLS} FROM attendance_routines ORDER BY created_at, id`);
      const slots = await this.db.query(
        `SELECT ${SLOT_COLS} FROM attendance_slots ORDER BY routine_id, weekday, start_minute`);
      const members = await this.db.query(
        `SELECT ${MEMBER_COLS} FROM attendance_members ORDER BY created_at, id`);
      const leaves = await this.db.query(
        `SELECT ${LEAVE_COLS} FROM attendance_leave ORDER BY created_at, id`);
      const sessions = await this.db.query(
        `SELECT ${SESSION_COLS} FROM attendance_sessions ORDER BY date, created_at, id`);
      const records = await this.db.query(
        `SELECT ${RECORD_COLS} FROM attendance_records ORDER BY marked_at, id`);
      const audit = await this.db.query(
        "SELECT id, action, entity_id, detail, created_at " +
          "FROM attendance_audit_log ORDER BY created_at, id");
      const killSwitch = await this.db.query(
        "SELECT flag, value, actor_id, reason, created_at " +
          "FROM attendance_kill_switch_history ORDER BY id");
      return {
        routines: routines.rows.map(toRoutine),
        slots: slots.rows.map(toSlot),
        members: members.rows.map(toMember),
        leaves: leaves.rows.map(toLeave),
        sessions: sessions.rows.map(toSession),
        records: records.rows.map(toRecord),
        audit: audit.rows.map((r) => ({
          id: r.id, action: r.action, entityId: r.entity_id,
          detail: structuredClone(r.detail ?? {}), at: iso(r.created_at),
        })),
        killSwitchHistory: killSwitch.rows.map((r) => ({
          flag: r.flag, value: r.value, by: r.actor_id,
          reason: r.reason ?? null, at: iso(r.created_at),
        })),
      };
    });
  }

  async hydrate({ serviceOptions = {} } = {}) {
    const snapshot = await this.loadSnapshot();
    const killSwitch = serviceOptions.killSwitch instanceof KillSwitch
      ? serviceOptions.killSwitch
      : new KillSwitch({ now: serviceOptions.now, ...(serviceOptions.killSwitch ?? {}) });
    for (const record of snapshot.killSwitchHistory) {
      if (record.flag in killSwitch.flags) {
        killSwitch.flags[record.flag] = record.value;
      }
    }
    killSwitch.history = snapshot.killSwitchHistory;
    const service = new AttendanceService({ ...serviceOptions, killSwitch });
    for (const r of snapshot.routines) service.routines.set(r.id, r);
    for (const s of snapshot.slots) service.slots.set(s.id, s);
    for (const m of snapshot.members) service.members.set(m.id, m);
    for (const l of snapshot.leaves) service.leaves.set(l.id, l);
    for (const s of snapshot.sessions) service.sessions.set(s.id, s);
    for (const r of snapshot.records) {
      service.records.set(`${r.sessionId}:${r.personId}`, r);
    }
    service.audit = snapshot.audit;
    return service;
  }
}

export function createPostgresAttendanceStore(db) {
  return new PostgresAttendanceStore(db);
}
