// Routine service (steps 236-240): class/section lesson order with
// subject and teacher allocation, room or online room, conflict
// detection, draft -> publish with version history, revision and
// revert, and date-specific substitute teachers. In-memory reference
// store; migrations/ mirrors it in PostgreSQL (not yet run live).
// Actor comes from the host session argument only; tenant, role or
// status in caller payloads are never trusted. Membership scope for
// student/guardian reads comes from host-session classIds/sectionIds
// claims (coordinator binds them from class/section membership).
import { randomUUID, createHash } from "node:crypto";
import { fail } from "./errors.js";

export const SLOT_KINDS = Object.freeze(["lesson", "break"]);
export const SLOT_MODES = Object.freeze(["physical", "online"]);
const MANAGERS = new Set(["owner", "admin"]);
const READ_ALL = new Set(["owner", "admin", "staff"]);
const ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const RATE_LIMIT = 120; // mutations per actor per minute
const RATE_WINDOW_MS = 60_000;

const norm = (s) => s.trim().replace(/\s+/g, " ").toLowerCase();
const fingerprint = (obj) =>
  createHash("sha256").update(JSON.stringify(obj)).digest("hex");
const minutes = (t) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5));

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
function reqYear(v) {
  if (!Number.isInteger(v) || v < 2000 || v > 2100) fail("VALIDATION");
  return v;
}
function reqDate(v) {
  if (typeof v !== "string" || !DATE_RE.test(v)) fail("VALIDATION");
  const d = new Date(`${v}T00:00:00Z`);
  if (Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== v)
    fail("VALIDATION");
  return v;
}
function optOnlineUrl(v) {
  if (v === undefined || v === null) return null;
  if (typeof v !== "string" || v.length > 500) fail("VALIDATION");
  let u;
  try { u = new URL(v); } catch { fail("VALIDATION"); }
  if (u.protocol !== "https:" || u.username || u.password)
    fail("VALIDATION");
  return u.toString();
}

// Pure conflict computation over a slot list. Overlap is by clock time
// on the same day, not merely the same period number.
export function computeConflicts(slots) {
  const items = [];
  const sorted = [...slots].sort((a, b) =>
    a.dayOfWeek - b.dayOfWeek || minutes(a.startTime) - minutes(b.startTime) ||
    a.id.localeCompare(b.id));
  for (let i = 0; i < sorted.length; i++) {
    for (let j = i + 1; j < sorted.length; j++) {
      const a = sorted[i], b = sorted[j];
      if (a.dayOfWeek !== b.dayOfWeek) continue;
      if (!(minutes(a.startTime) < minutes(b.endTime) &&
            minutes(b.startTime) < minutes(a.endTime))) continue;
      if (a.teacherId && a.teacherId === b.teacherId)
        items.push({ type: "teacher", slotAId: a.id, slotBId: b.id,
          dayOfWeek: a.dayOfWeek });
      if (a.classId === b.classId &&
          (a.sectionId === b.sectionId || !a.sectionId || !b.sectionId))
        items.push({ type: "section", slotAId: a.id, slotBId: b.id,
          dayOfWeek: a.dayOfWeek });
      if ((a.mode === "physical" && b.mode === "physical" &&
           a.roomId && a.roomId === b.roomId) ||
          (a.mode === "online" && b.mode === "online" &&
           a.onlineRoomId && a.onlineRoomId === b.onlineRoomId))
        items.push({ type: "room", slotAId: a.id, slotBId: b.id,
          dayOfWeek: a.dayOfWeek });
    }
  }
  return items;
}

export class RoutineService {
  // auditSink(entry) optional host port; if it throws, the mutation is
  // rolled back and AUDIT_UNAVAILABLE is raised — no silent change.
  // assignmentChecker({tenantId, institutionId, classId, sectionId,
  // subjectId, teacherId}) optional host port proving the teacher is
  // assigned to that subject for that class; without it that check is
  // honestly not performed (coordinator binds it when wiring).
  constructor({ now = () => new Date(), auditSink = null,
    assignmentChecker = null } = {}) {
    this.now = now;
    this.auditSink = auditSink;
    this.assignmentChecker = assignmentChecker;
    this.routines = new Map();
    this.slots = new Map();
    this.versions = []; // published snapshots, append-only
    this.conflicts = new Map(); // routineId -> {checkedAt, items}
    this.substitutions = new Map();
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
  #routine(tenantId, routineId) {
    const r = this.routines.get(routineId);
    if (!r || r.tenantId !== tenantId) fail("NOT_FOUND");
    return r;
  }
  #draftSlots(routineId) {
    return [...this.slots.values()]
      .filter((s) => s.routineId === routineId)
      .sort((a, b) => a.dayOfWeek - b.dayOfWeek ||
        a.periodOrdinal - b.periodOrdinal ||
        minutes(a.startTime) - minutes(b.startTime));
  }
  #publishedSlots(routine) {
    if (!routine.publishedVersion) return null;
    const v = this.versions.find((x) => x.routineId === routine.id &&
      x.version === routine.publishedVersion);
    return v ? structuredClone(v.slots) : null;
  }
  #subs(routineId) {
    return [...this.substitutions.values()]
      .filter((s) => s.routineId === routineId)
      .sort((a, b) => a.date.localeCompare(b.date));
  }

  // Role-scoped view. Restricted roles only ever see the published
  // snapshot, filtered to their own slots/sections — a draft revision
  // never leaks and another section's routine is invisible.
  #view(actor, routine) {
    const full = actor.isOps || READ_ALL.has(actor.role);
    const base = { ...structuredClone(routine) };
    if (full) {
      const slots = this.#draftSlots(routine.id);
      return { ...base, slots: structuredClone(slots),
        slotCount: slots.length,
        conflicts: structuredClone(
          this.conflicts.get(routine.id)?.items ?? []),
        substitutions: structuredClone(this.#subs(routine.id)) };
    }
    const published = this.#publishedSlots(routine);
    if (!published) return null;
    const subs = this.#subs(routine.id).filter((s) => s.status === "active");
    let slots = null;
    if (actor.role === "teacher") {
      const subSlotIds = new Set(subs
        .filter((s) => s.substituteTeacherId === actor.accountId ||
          s.originalTeacherId === actor.accountId)
        .map((s) => s.slotId));
      slots = published.filter((s) => s.teacherId === actor.accountId ||
        subSlotIds.has(s.id));
    } else if (actor.role === "student" || actor.role === "guardian") {
      const classIds = new Set(Array.isArray(actor.classIds)
        ? actor.classIds : []);
      const sectionIds = new Set(Array.isArray(actor.sectionIds)
        ? actor.sectionIds : []);
      slots = published.filter((s) =>
        (s.sectionId && sectionIds.has(s.sectionId)) ||
        (!s.sectionId && classIds.has(s.classId)));
    } else {
      return null;
    }
    if (!slots.length) return null;
    const slotIds = new Set(slots.map((s) => s.id));
    return { ...base, status: "published", slots,
      slotCount: slots.length, conflicts: [],
      substitutions: structuredClone(subs.filter((s) =>
        slotIds.has(s.slotId) &&
        (actor.role !== "teacher" ||
          s.substituteTeacherId === actor.accountId ||
          s.originalTeacherId === actor.accountId))) };
  }
  #getVisible(tenantId, actor, routineId) {
    this.#actor(tenantId, actor);
    const routine = this.#routine(tenantId, routineId);
    const view = this.#view(actor, routine);
    if (!view) fail("NOT_FOUND");
    return { routine, view };
  }

  // Mutation wrapper: snapshot, apply, audit; audit failure rolls back.
  #mutate(actor, tenantId, action, routineId, detail, apply) {
    const snap = {
      routines: structuredClone(this.routines),
      slots: structuredClone(this.slots),
      versions: structuredClone(this.versions),
      conflicts: structuredClone(this.conflicts),
      substitutions: structuredClone(this.substitutions),
      notifications: structuredClone(this.notifications),
      idempotency: structuredClone(this.idempotency),
      auditLen: this.audit.length,
    };
    const result = apply();
    const entry = {
      id: randomUUID(), tenantId, actorId: actor.accountId, action,
      routineId: routineId ?? null, detail, at: this.now().toISOString(),
    };
    try {
      if (this.auditSink) this.auditSink(structuredClone(entry));
    } catch {
      this.routines = snap.routines; this.slots = snap.slots;
      this.versions = snap.versions; this.conflicts = snap.conflicts;
      this.substitutions = snap.substitutions;
      this.notifications = snap.notifications;
      this.idempotency = snap.idempotency;
      this.audit.length = snap.auditLen;
      fail("AUDIT_UNAVAILABLE");
    }
    this.audit.push(entry);
    return result;
  }

  #checkAssignment(routine, slot) {
    if (!this.assignmentChecker || slot.kind !== "lesson" ||
        !slot.subjectId || !slot.teacherId) return;
    const ok = this.assignmentChecker({
      tenantId: routine.tenantId, institutionId: routine.institutionId,
      classId: slot.classId, sectionId: slot.sectionId,
      subjectId: slot.subjectId, teacherId: slot.teacherId });
    if (!ok) fail("ASSIGNMENT_MISMATCH");
  }

  #cleanSlot(input, routine) {
    const kind = input.kind ?? "lesson";
    if (!SLOT_KINDS.includes(kind)) fail("VALIDATION");
    const dayOfWeek = input.dayOfWeek;
    if (!Number.isInteger(dayOfWeek) || dayOfWeek < 0 || dayOfWeek > 6)
      fail("VALIDATION");
    const periodOrdinal = input.periodOrdinal;
    if (!Number.isInteger(periodOrdinal) || periodOrdinal < 1 ||
        periodOrdinal > 20) fail("VALIDATION");
    if (typeof input.startTime !== "string" || !TIME_RE.test(input.startTime) ||
        typeof input.endTime !== "string" || !TIME_RE.test(input.endTime))
      fail("VALIDATION");
    const dur = minutes(input.endTime) - minutes(input.startTime);
    if (dur <= 0 || dur > 480) fail("VALIDATION");
    const mode = input.mode ?? null;
    if (mode !== null && !SLOT_MODES.includes(mode)) fail("VALIDATION");
    const slot = {
      kind,
      classId: reqId(input.classId),
      sectionId: optId(input.sectionId),
      subjectId: kind === "break" ? null : optId(input.subjectId),
      subjectNameBn: kind === "break" ? null
        : optString(input.subjectNameBn, 120),
      subjectNameEn: kind === "break" ? null
        : optString(input.subjectNameEn, 120),
      teacherId: kind === "break" ? null : optId(input.teacherId),
      mode,
      roomId: mode === "physical" ? optId(input.roomId) : null,
      roomLabel: mode === "physical" ? optString(input.roomLabel, 80) : null,
      onlineRoomId: mode === "online" ? optId(input.onlineRoomId) : null,
      onlineUrl: mode === "online" ? optOnlineUrl(input.onlineUrl) : null,
      dayOfWeek, periodOrdinal,
      startTime: input.startTime, endTime: input.endTime,
    };
    this.#checkAssignment(routine, slot);
    return slot;
  }

  #editableDraft(tenantId, actor, routineId, expectedVersion) {
    this.#manager(tenantId, actor);
    this.#rateLimit(actor);
    const routine = this.#routine(tenantId, routineId);
    if (expectedVersion !== undefined &&
        expectedVersion !== routine.version) fail("VERSION_CONFLICT");
    if (routine.status !== "draft") fail("ROUTINE_PUBLISHED");
    return routine;
  }
  #touch(routine) {
    const next = { ...routine, version: routine.version + 1,
      updatedAt: this.now().toISOString() };
    this.routines.set(routine.id, next);
    return next;
  }

  // ---- routine core flow (step 237) ------------------------------------
  createRoutine(input = {}) {
    const { tenantId, actor } = input;
    this.#manager(tenantId, actor);
    this.#rateLimit(actor);
    const clean = {
      institutionId: reqId(input.institutionId),
      academicYear: reqYear(input.academicYear),
      nameBn: reqString(input.nameBn, 120),
      nameEn: reqString(input.nameEn, 120),
    };
    const key = optId(input.idempotencyKey);
    if (key) {
      const seen = this.idempotency.get(`${tenantId}:routine:${key}`);
      if (seen) {
        if (seen.fp !== fingerprint(clean)) fail("IDEMPOTENCY_CONFLICT");
        return { ...this.#view(actor, this.routines.get(seen.routineId)),
          duplicate: true };
      }
    }
    const dup = [...this.routines.values()].some((r) =>
      r.tenantId === tenantId && r.institutionId === clean.institutionId &&
      r.academicYear === clean.academicYear &&
      (norm(r.nameBn) === norm(clean.nameBn) ||
       norm(r.nameEn) === norm(clean.nameEn)));
    if (dup) fail("DUPLICATE_NAME");
    const ts = this.now().toISOString();
    const routine = { id: randomUUID(), tenantId, ...clean,
      status: "draft", version: 1, publishedVersion: 0,
      createdBy: actor.accountId, createdAt: ts, updatedAt: ts,
      publishedAt: null };
    return this.#mutate(actor, tenantId, "routine.create", routine.id,
      { academicYear: clean.academicYear }, () => {
        this.routines.set(routine.id, routine);
        if (key) this.idempotency.set(`${tenantId}:routine:${key}`,
          { fp: fingerprint(clean), routineId: routine.id });
        return this.#view(actor, routine);
      });
  }

  getRoutine({ tenantId, actor, routineId } = {}) {
    return this.#getVisible(tenantId, actor, routineId).view;
  }

  listRoutines({ tenantId, actor, institutionId, academicYear, status,
    limit, offset } = {}) {
    this.#actor(tenantId, actor);
    institutionId = reqId(institutionId);
    if (academicYear !== undefined) academicYear = reqYear(academicYear);
    if (status !== undefined && !["draft", "published"].includes(status))
      fail("VALIDATION");
    limit = limit === undefined ? 50 : limit;
    offset = offset === undefined ? 0 : offset;
    if (!Number.isInteger(limit) || limit < 1 || limit > 100 ||
        !Number.isInteger(offset) || offset < 0) fail("VALIDATION");
    const views = [...this.routines.values()]
      .filter((r) => r.tenantId === tenantId &&
        r.institutionId === institutionId &&
        (academicYear === undefined || r.academicYear === academicYear))
      .sort((a, b) => a.academicYear - b.academicYear ||
        a.createdAt.localeCompare(b.createdAt))
      .map((r) => this.#view(actor, r))
      .filter(Boolean)
      .filter((v) => status === undefined || v.status === status);
    return { total: views.length,
      items: views.slice(offset, offset + limit) };
  }

  updateRoutine(input = {}) {
    const { tenantId, actor, routineId } = input;
    const routine = this.#editableDraft(tenantId, actor, routineId,
      input.expectedVersion);
    const next = { ...routine };
    if (input.nameBn !== undefined) next.nameBn = reqString(input.nameBn, 120);
    if (input.nameEn !== undefined) next.nameEn = reqString(input.nameEn, 120);
    const dup = [...this.routines.values()].some((r) =>
      r.id !== routine.id && r.tenantId === tenantId &&
      r.institutionId === routine.institutionId &&
      r.academicYear === routine.academicYear &&
      (norm(r.nameBn) === norm(next.nameBn) ||
       norm(r.nameEn) === norm(next.nameEn)));
    if (dup) fail("DUPLICATE_NAME");
    return this.#mutate(actor, tenantId, "routine.update", routine.id, {},
      () => this.#view(actor, this.#touch(next)));
  }

  addSlot(input = {}) {
    const { tenantId, actor, routineId } = input;
    const routine = this.#editableDraft(tenantId, actor, routineId,
      input.expectedVersion);
    const clean = this.#cleanSlot(input, routine);
    const key = optId(input.idempotencyKey);
    if (key) {
      const seen = this.idempotency.get(
        `${tenantId}:slot:${routineId}:${key}`);
      if (seen) {
        if (seen.fp !== fingerprint(clean)) fail("IDEMPOTENCY_CONFLICT");
        const existing = this.slots.get(seen.slotId);
        if (!existing) fail("IDEMPOTENCY_CONFLICT");
        return { ...structuredClone(existing), duplicate: true };
      }
    }
    const ts = this.now().toISOString();
    const slot = { id: randomUUID(), tenantId, routineId, ...clean,
      createdAt: ts, updatedAt: ts };
    return this.#mutate(actor, tenantId, "routine.slot.add", routineId,
      { dayOfWeek: clean.dayOfWeek, periodOrdinal: clean.periodOrdinal },
      () => {
        this.slots.set(slot.id, slot);
        if (key) this.idempotency.set(
          `${tenantId}:slot:${routineId}:${key}`,
          { fp: fingerprint(clean), slotId: slot.id });
        this.#touch(routine);
        return structuredClone(slot);
      });
  }

  updateSlot(input = {}) {
    const { tenantId, actor, routineId, slotId } = input;
    const routine = this.#editableDraft(tenantId, actor, routineId,
      input.expectedVersion);
    const existing = this.slots.get(slotId);
    if (!existing || existing.tenantId !== tenantId ||
        existing.routineId !== routineId) fail("NOT_FOUND");
    const merged = { ...existing };
    for (const f of ["kind", "classId", "sectionId", "subjectId",
      "subjectNameBn", "subjectNameEn", "teacherId", "mode", "roomId",
      "roomLabel", "onlineRoomId", "onlineUrl", "dayOfWeek",
      "periodOrdinal", "startTime", "endTime"])
      if (input[f] !== undefined) merged[f] = input[f];
    const clean = this.#cleanSlot(merged, routine);
    const next = { ...existing, ...clean,
      updatedAt: this.now().toISOString() };
    return this.#mutate(actor, tenantId, "routine.slot.update", routineId,
      { slotId }, () => {
        this.slots.set(slotId, next);
        this.#touch(routine);
        return structuredClone(next);
      });
  }

  removeSlot({ tenantId, actor, routineId, slotId, expectedVersion } = {}) {
    const routine = this.#editableDraft(tenantId, actor, routineId,
      expectedVersion);
    const existing = this.slots.get(slotId);
    if (!existing || existing.tenantId !== tenantId ||
        existing.routineId !== routineId) fail("NOT_FOUND");
    return this.#mutate(actor, tenantId, "routine.slot.remove", routineId,
      { slotId }, () => {
        this.slots.delete(slotId);
        this.#touch(routine);
        return { removed: true, slotId };
      });
  }

  checkConflicts({ tenantId, actor, routineId } = {}) {
    this.#manager(tenantId, actor);
    const routine = this.#routine(tenantId, routineId);
    const items = computeConflicts(this.#draftSlots(routine.id));
    this.conflicts.set(routine.id,
      { checkedAt: this.now().toISOString(), items });
    return { routineId: routine.id, conflictCount: items.length,
      conflicts: structuredClone(items) };
  }

  publishRoutine({ tenantId, actor, routineId, expectedVersion } = {}) {
    this.#manager(tenantId, actor);
    this.#rateLimit(actor);
    const routine = this.#routine(tenantId, routineId);
    if (expectedVersion !== undefined &&
        expectedVersion !== routine.version) fail("VERSION_CONFLICT");
    if (routine.status === "published")
      return { ...this.#view(actor, routine), duplicate: true };
    const slots = this.#draftSlots(routine.id);
    const lessons = slots.filter((s) => s.kind === "lesson");
    if (!lessons.length) fail("EMPTY_ROUTINE");
    const incomplete = lessons.filter((s) => !s.subjectId || !s.teacherId ||
      !s.mode || (s.mode === "physical" && !s.roomId) ||
      (s.mode === "online" && !s.onlineRoomId && !s.onlineUrl));
    if (incomplete.length)
      fail("INCOMPLETE_SLOT", { slotIds: incomplete.map((s) => s.id) });
    for (const s of lessons) this.#checkAssignment(routine, s);
    const items = computeConflicts(slots);
    this.conflicts.set(routine.id,
      { checkedAt: this.now().toISOString(), items });
    if (items.length) fail("ROUTINE_CONFLICT", { conflicts: items });
    const publishedVersion = routine.publishedVersion + 1;
    const ts = this.now().toISOString();
    return this.#mutate(actor, tenantId, "routine.publish", routine.id,
      { publishedVersion, slotCount: slots.length }, () => {
        this.versions.push({ id: randomUUID(), tenantId,
          routineId: routine.id, version: publishedVersion,
          slots: structuredClone(slots), publishedBy: actor.accountId,
          publishedAt: ts });
        const next = this.#touch({ ...routine, status: "published",
          publishedVersion, publishedAt: ts });
        this.notifications.push({ id: randomUUID(), tenantId,
          routineId: routine.id, kind: "routine.published",
          publishedVersion, status: "pending", createdAt: ts,
          classIds: [...new Set(slots.map((s) => s.classId))],
          sectionIds: [...new Set(slots.map((s) => s.sectionId)
            .filter(Boolean))],
          teacherIds: [...new Set(lessons.map((s) => s.teacherId))] });
        return this.#view(actor, next);
      });
  }

  reviseRoutine({ tenantId, actor, routineId, expectedVersion } = {}) {
    this.#manager(tenantId, actor);
    this.#rateLimit(actor);
    const routine = this.#routine(tenantId, routineId);
    if (expectedVersion !== undefined &&
        expectedVersion !== routine.version) fail("VERSION_CONFLICT");
    if (routine.status === "draft")
      return { ...this.#view(actor, routine), duplicate: true };
    return this.#mutate(actor, tenantId, "routine.revise", routine.id,
      { publishedVersion: routine.publishedVersion }, () =>
      this.#view(actor, this.#touch({ ...routine, status: "draft" })));
  }

  revertRoutine({ tenantId, actor, routineId, version,
    expectedVersion } = {}) {
    this.#manager(tenantId, actor);
    this.#rateLimit(actor);
    const routine = this.#routine(tenantId, routineId);
    if (expectedVersion !== undefined &&
        expectedVersion !== routine.version) fail("VERSION_CONFLICT");
    if (!Number.isInteger(version) || version < 1) fail("VALIDATION");
    const snapshot = this.versions.find((v) => v.routineId === routine.id &&
      v.version === version);
    if (!snapshot) fail("NOT_FOUND");
    if (routine.status === "published" &&
        version === routine.publishedVersion)
      return { ...this.#view(actor, routine), duplicate: true };
    // Revert lands as a draft for review; the live published version
    // keeps serving students/teachers until the draft is published.
    return this.#mutate(actor, tenantId, "routine.revert", routine.id,
      { fromVersion: version }, () => {
        for (const s of this.#draftSlots(routine.id))
          this.slots.delete(s.id);
        for (const s of structuredClone(snapshot.slots))
          this.slots.set(s.id, s);
        return this.#view(actor,
          this.#touch({ ...routine, status: "draft" }));
      });
  }

  listVersions({ tenantId, actor, routineId } = {}) {
    this.#actor(tenantId, actor);
    if (!actor.isOps && !READ_ALL.has(actor.role)) fail("FORBIDDEN");
    const routine = this.#routine(tenantId, routineId);
    return this.versions.filter((v) => v.routineId === routine.id)
      .map((v) => ({ version: v.version, slotCount: v.slots.length,
        publishedBy: v.publishedBy, publishedAt: v.publishedAt }));
  }

  // ---- substitute teacher (step 239) -----------------------------------
  addSubstitution(input = {}) {
    const { tenantId, actor, routineId, slotId } = input;
    this.#manager(tenantId, actor);
    this.#rateLimit(actor);
    const routine = this.#routine(tenantId, routineId);
    const published = this.#publishedSlots(routine);
    if (!published) fail("ROUTINE_NOT_PUBLISHED");
    const slot = published.find((s) => s.id === slotId);
    if (!slot || slot.kind !== "lesson") fail("NOT_FOUND");
    const date = reqDate(input.date);
    const weekday = new Date(`${date}T00:00:00Z`).getUTCDay();
    if (weekday !== slot.dayOfWeek) fail("VALIDATION");
    const substituteTeacherId = reqId(input.substituteTeacherId);
    if (substituteTeacherId === slot.teacherId) fail("VALIDATION");
    const reason = optString(input.reason, 300);
    const active = this.#subs(routine.id).filter((s) => s.status === "active");
    const sameSlot = active.find((s) => s.slotId === slotId &&
      s.date === date);
    if (sameSlot) {
      if (sameSlot.substituteTeacherId === substituteTeacherId)
        return { ...structuredClone(sameSlot), duplicate: true };
      fail("ROUTINE_CONFLICT", { conflicts: [{ type: "substitute",
        slotAId: slotId, slotBId: sameSlot.slotId, dayOfWeek: weekday }] });
    }
    const overlaps = (a) => minutes(a.startTime) < minutes(slot.endTime) &&
      minutes(slot.startTime) < minutes(a.endTime);
    const clash = published.some((s) => s.id !== slotId &&
        s.dayOfWeek === weekday &&
        s.teacherId === substituteTeacherId && overlaps(s)) ||
      active.some((s) => s.date === date &&
        s.substituteTeacherId === substituteTeacherId &&
        published.some((p) => p.id === s.slotId && overlaps(p)));
    if (clash) fail("ROUTINE_CONFLICT", { conflicts: [{ type: "teacher",
      slotAId: slotId, slotBId: null, dayOfWeek: weekday }] });
    const ts = this.now().toISOString();
    const sub = { id: randomUUID(), tenantId, routineId, slotId, date,
      originalTeacherId: slot.teacherId, substituteTeacherId, reason,
      status: "active", createdBy: actor.accountId, createdAt: ts,
      cancelledAt: null };
    return this.#mutate(actor, tenantId, "routine.substitute", routine.id,
      { date }, () => {
        this.substitutions.set(sub.id, sub);
        this.notifications.push({ id: randomUUID(), tenantId,
          routineId: routine.id, kind: "routine.substitution",
          publishedVersion: routine.publishedVersion, status: "pending",
          createdAt: ts, classIds: [slot.classId],
          sectionIds: slot.sectionId ? [slot.sectionId] : [],
          teacherIds: [slot.teacherId, substituteTeacherId] });
        return structuredClone(sub);
      });
  }

  cancelSubstitution({ tenantId, actor, routineId, substitutionId } = {}) {
    this.#manager(tenantId, actor);
    this.#rateLimit(actor);
    const routine = this.#routine(tenantId, routineId);
    const sub = this.substitutions.get(substitutionId);
    if (!sub || sub.tenantId !== tenantId || sub.routineId !== routine.id)
      fail("NOT_FOUND");
    if (sub.status === "cancelled")
      return { ...structuredClone(sub), duplicate: true };
    const next = { ...sub, status: "cancelled",
      cancelledAt: this.now().toISOString() };
    return this.#mutate(actor, tenantId, "routine.substitute.cancel",
      routine.id, { date: sub.date }, () => {
        this.substitutions.set(sub.id, next);
        return structuredClone(next);
      });
  }

  auditForRoutine({ tenantId, actor, routineId } = {}) {
    this.#actor(tenantId, actor);
    if (!actor.isOps && !MANAGERS.has(actor.role)) fail("FORBIDDEN");
    const routine = this.#routine(tenantId, routineId);
    return this.audit.filter((a) => a.tenantId === tenantId &&
      a.routineId === routine.id).map((a) => structuredClone(a));
  }

  listNotifications({ tenantId, actor, routineId } = {}) {
    this.#actor(tenantId, actor);
    if (!actor.isOps && !MANAGERS.has(actor.role)) fail("FORBIDDEN");
    const routine = this.#routine(tenantId, routineId);
    return this.notifications.filter((n) => n.routineId === routine.id)
      .map((n) => structuredClone(n));
  }

  counts({ tenantId, actor, institutionId, academicYear } = {}) {
    this.#actor(tenantId, actor);
    if (!actor.isOps && !READ_ALL.has(actor.role)) fail("FORBIDDEN");
    institutionId = reqId(institutionId);
    academicYear = reqYear(academicYear);
    const routines = [...this.routines.values()].filter((r) =>
      r.tenantId === tenantId && r.institutionId === institutionId &&
      r.academicYear === academicYear);
    const ids = new Set(routines.map((r) => r.id));
    return {
      routines: routines.length,
      draft: routines.filter((r) => r.status === "draft").length,
      published: routines.filter((r) => r.status === "published").length,
      slots: [...this.slots.values()]
        .filter((s) => ids.has(s.routineId)).length,
      publishedVersions: this.versions
        .filter((v) => ids.has(v.routineId)).length,
      conflicts: routines.reduce((n, r) =>
        n + (this.conflicts.get(r.id)?.items.length ?? 0), 0),
      activeSubstitutions: [...this.substitutions.values()]
        .filter((s) => ids.has(s.routineId) && s.status === "active").length,
      pendingNotifications: this.notifications
        .filter((n) => ids.has(n.routineId) && n.status === "pending").length,
    };
  }
}
