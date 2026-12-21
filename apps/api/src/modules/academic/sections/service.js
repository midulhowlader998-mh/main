// Section service (steps 216-220): sections/branches inside a class
// for every institution type, student allocation foundation, class
// (primary) teacher assignment, capacity and transfer rules with full
// history. In-memory reference store; migrations/ mirrors it in
// PostgreSQL (not yet run live). Actor comes from the host session
// argument only; tenant, role or status in caller payloads are never
// trusted. classLookup(tenantId, classId) is an optional host port:
// when wired, section creation verifies the class exists, belongs to
// the same institution and is active; transfers always stay inside
// one class regardless of the port.
import { randomUUID, createHash } from "node:crypto";
import { fail } from "./errors.js";

export const TEACHER_ROLES = Object.freeze(["primary", "assistant"]);
export const ALLOCATION_POLICIES = Object.freeze(["balanced"]);
const MANAGERS = new Set(["owner", "admin"]);
const READ_ALL = new Set(["owner", "admin", "staff"]);
const CODE_RE = /^[a-z0-9][a-z0-9-]{0,31}$/;
const ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const RATE_LIMIT = 120; // mutations per actor per minute
const RATE_WINDOW_MS = 60_000;

const norm = (s) => s.trim().replace(/\s+/g, " ").toLowerCase();
const fingerprint = (obj) =>
  createHash("sha256").update(JSON.stringify(obj)).digest("hex");

function reqString(v, max) {
  if (typeof v !== "string") fail("VALIDATION");
  const t = v.trim().replace(/\s+/g, " ");
  if (!t || t.length > max) fail("VALIDATION");
  return t;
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
function optCapacity(v) {
  if (v === undefined || v === null) return null;
  if (!Number.isInteger(v) || v < 1 || v > 500) fail("VALIDATION");
  return v;
}

export class SectionService {
  // auditSink(entry) optional host port; if it throws, the mutation is
  // rolled back and AUDIT_UNAVAILABLE is raised — no silent change.
  constructor({ now = () => new Date(), auditSink = null,
    classLookup = null } = {}) {
    this.now = now;
    this.auditSink = auditSink;
    this.classLookup = classLookup;
    this.sections = new Map();
    this.memberships = new Map();
    this.teachers = new Map();
    this.audit = [];
    this.idempotency = new Map(); // `${tenant}:${key}` -> {fp, resultId, kind}
    this.rate = new Map(); // actorId -> [timestamps]
  }

  // ---- actor / permission helpers -------------------------------------
  #actor(tenantId, actor) {
    if (!actor || typeof actor.accountId !== "string" || !actor.accountId)
      fail("UNAUTHENTICATED");
    // Cross-tenant is indistinguishable from absence.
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
  #inClass(tenantId, classId) {
    return [...this.sections.values()].filter((s) =>
      s.tenantId === tenantId && s.classId === classId);
  }
  #activeMembers(sectionId) {
    return [...this.memberships.values()].filter((m) =>
      m.sectionId === sectionId && m.status === "active");
  }
  #activeTeachers(sectionId) {
    return [...this.teachers.values()].filter((t) =>
      t.sectionId === sectionId && t.status === "active");
  }
  #anyMembers(sectionId) {
    return [...this.memberships.values()].some((m) =>
      m.sectionId === sectionId);
  }
  #visible(actor, sec) {
    if (actor.isOps || READ_ALL.has(actor.role)) return true;
    if (actor.role === "teacher")
      return this.#activeTeachers(sec.id)
        .some((t) => t.accountId === actor.accountId);
    if (actor.role === "student")
      return this.#activeMembers(sec.id)
        .some((m) => m.accountId === actor.accountId);
    if (actor.role === "guardian") {
      // Child link comes from the host session only, never the payload.
      const childIds = Array.isArray(actor.childIds) ? actor.childIds : [];
      return this.#activeMembers(sec.id)
        .some((m) => childIds.includes(m.accountId));
    }
    return false;
  }
  #getVisible(tenantId, actor, sectionId) {
    this.#actor(tenantId, actor);
    const sec = this.sections.get(sectionId);
    if (!sec || sec.tenantId !== tenantId || !this.#visible(actor, sec))
      fail("NOT_FOUND");
    return sec;
  }
  #getManaged(tenantId, sectionId) {
    const sec = this.sections.get(sectionId);
    if (!sec || sec.tenantId !== tenantId) fail("NOT_FOUND");
    return sec;
  }
  // Guardian notice intent for minors: recorded, never claimed sent.
  #notice(isMinor) {
    return isMinor ? "pending_host_delivery" : null;
  }

  // Mutation wrapper: snapshot, apply, audit; audit failure rolls back.
  #mutate(actor, tenantId, action, sectionId, detail, apply) {
    const snap = {
      sections: structuredClone(this.sections),
      memberships: structuredClone(this.memberships),
      teachers: structuredClone(this.teachers),
      idempotency: structuredClone(this.idempotency),
      auditLen: this.audit.length,
    };
    const result = apply();
    const entry = {
      id: randomUUID(), tenantId, actorId: actor.accountId, action,
      sectionId: sectionId ?? null, detail, at: this.now().toISOString(),
    };
    try {
      if (this.auditSink) this.auditSink(structuredClone(entry));
    } catch {
      this.sections = snap.sections;
      this.memberships = snap.memberships;
      this.teachers = snap.teachers;
      this.idempotency = snap.idempotency;
      this.audit.length = snap.auditLen;
      fail("AUDIT_UNAVAILABLE");
    }
    this.audit.push(entry);
    return result;
  }

  #view(sec) {
    const teachers = this.#activeTeachers(sec.id);
    return { ...structuredClone(sec),
      activeMembers: this.#activeMembers(sec.id).length,
      primaryTeacherId: teachers.find((t) => t.role === "primary")
        ?.accountId ?? null,
      assistantTeacherIds: teachers.filter((t) => t.role === "assistant")
        .map((t) => t.accountId) };
  }

  // ---- section core flow (step 217) ------------------------------------
  createSection(input = {}) {
    const { tenantId, actor } = input;
    this.#manager(tenantId, actor);
    this.#rateLimit(actor);
    const institutionId = reqId(input.institutionId);
    const classId = reqId(input.classId);
    if (typeof input.code !== "string" || !CODE_RE.test(input.code))
      fail("VALIDATION");
    const code = input.code;
    const nameBn = reqString(input.nameBn, 120);
    const nameEn = reqString(input.nameEn, 120);
    const capacity = optCapacity(input.capacity);
    if (this.classLookup) {
      const cls = this.classLookup(tenantId, classId);
      if (!cls || cls.tenantId !== tenantId ||
          cls.institutionId !== institutionId) fail("NOT_FOUND");
      if (cls.status !== "active") fail("CLASS_INACTIVE");
    }
    const clean = { institutionId, classId, code, nameBn, nameEn, capacity };
    const key = optId(input.idempotencyKey);
    if (key) {
      const seen = this.idempotency.get(`${tenantId}:${key}`);
      if (seen) {
        if (seen.kind !== "section.create" ||
            seen.fp !== fingerprint(clean)) fail("IDEMPOTENCY_CONFLICT");
        return { ...this.#view(this.sections.get(seen.resultId)),
          duplicate: true };
      }
    }
    const scope = this.#inClass(tenantId, classId);
    if (scope.some((s) => s.code === code)) fail("DUPLICATE_CODE");
    if (scope.some((s) => norm(s.nameBn) === norm(nameBn) ||
        norm(s.nameEn) === norm(nameEn))) fail("DUPLICATE_NAME");
    const ordinal = scope.filter((s) => s.status === "active")
      .reduce((mx, s) => Math.max(mx, s.ordinal), 0) + 1;
    const ts = this.now().toISOString();
    const sec = { id: randomUUID(), tenantId, ...clean, ordinal,
      status: "active", version: 1, createdBy: actor.accountId,
      createdAt: ts, updatedAt: ts, deactivatedAt: null,
      deactivationReason: null };
    return this.#mutate(actor, tenantId, "section.create", sec.id,
      { code }, () => {
        this.sections.set(sec.id, sec);
        if (key) this.idempotency.set(`${tenantId}:${key}`,
          { fp: fingerprint(clean), resultId: sec.id,
            kind: "section.create" });
        return this.#view(sec);
      });
  }

  getSection({ tenantId, actor, sectionId } = {}) {
    return this.#view(this.#getVisible(tenantId, actor, sectionId));
  }

  listSections({ tenantId, actor, classId, status, query, limit,
    offset } = {}) {
    this.#actor(tenantId, actor);
    classId = reqId(classId);
    if (status !== undefined && !["active", "inactive"].includes(status))
      fail("VALIDATION");
    if (query !== undefined &&
        (typeof query !== "string" || query.length > 100)) fail("VALIDATION");
    limit = limit === undefined ? 50 : limit;
    offset = offset === undefined ? 0 : offset;
    if (!Number.isInteger(limit) || limit < 1 || limit > 100 ||
        !Number.isInteger(offset) || offset < 0) fail("VALIDATION");
    const q = query ? norm(query) : null;
    const rows = this.#inClass(tenantId, classId)
      .filter((s) => (status === undefined || s.status === status) &&
        (!q || norm(s.nameBn).includes(q) || norm(s.nameEn).includes(q) ||
          s.code.includes(q)) &&
        this.#visible(actor, s))
      .sort((a, b) => a.ordinal - b.ordinal ||
        a.nameBn.localeCompare(b.nameBn, "bn"));
    return { total: rows.length,
      items: rows.slice(offset, offset + limit).map((s) => this.#view(s)) };
  }

  updateSection(input = {}) {
    const { tenantId, actor, sectionId } = input;
    this.#manager(tenantId, actor);
    this.#rateLimit(actor);
    const sec = this.#getManaged(tenantId, sectionId);
    if (input.expectedVersion !== undefined &&
        input.expectedVersion !== sec.version) fail("VERSION_CONFLICT");
    // A section never moves to another class/institution.
    if ((input.classId !== undefined && input.classId !== sec.classId) ||
        (input.institutionId !== undefined &&
          input.institutionId !== sec.institutionId))
      fail("STRUCTURE_LOCKED");
    const next = { ...sec };
    if (input.code !== undefined && input.code !== sec.code) {
      if (this.#anyMembers(sec.id)) fail("STRUCTURE_LOCKED");
      if (typeof input.code !== "string" || !CODE_RE.test(input.code))
        fail("VALIDATION");
      next.code = input.code;
    }
    if (input.nameBn !== undefined) next.nameBn = reqString(input.nameBn, 120);
    if (input.nameEn !== undefined) next.nameEn = reqString(input.nameEn, 120);
    if (input.capacity !== undefined) {
      next.capacity = optCapacity(input.capacity);
      if (next.capacity !== null &&
          next.capacity < this.#activeMembers(sec.id).length)
        fail("CAPACITY_BELOW_MEMBERS");
    }
    const scope = this.#inClass(tenantId, sec.classId)
      .filter((s) => s.id !== sec.id);
    if (scope.some((s) => s.code === next.code)) fail("DUPLICATE_CODE");
    if (scope.some((s) => norm(s.nameBn) === norm(next.nameBn) ||
        norm(s.nameEn) === norm(next.nameEn))) fail("DUPLICATE_NAME");
    next.version = sec.version + 1;
    next.updatedAt = this.now().toISOString();
    return this.#mutate(actor, tenantId, "section.update", sec.id,
      { code: next.code }, () => {
        this.sections.set(sec.id, next);
        return this.#view(next);
      });
  }

  reorderSections({ tenantId, actor, classId, orderedIds } = {}) {
    this.#manager(tenantId, actor);
    this.#rateLimit(actor);
    classId = reqId(classId);
    if (!Array.isArray(orderedIds) || orderedIds.length > 1000 ||
        orderedIds.some((id) => typeof id !== "string"))
      fail("VALIDATION");
    const active = this.#inClass(tenantId, classId)
      .filter((s) => s.status === "active");
    const activeIds = new Set(active.map((s) => s.id));
    if (orderedIds.length !== active.length ||
        new Set(orderedIds).size !== orderedIds.length ||
        orderedIds.some((id) => !activeIds.has(id)))
      fail("ORDER_CONFLICT");
    return this.#mutate(actor, tenantId, "section.reorder", null,
      { classId, count: orderedIds.length }, () => {
        orderedIds.forEach((id, i) => {
          const s = this.sections.get(id);
          this.sections.set(id, { ...s, ordinal: i + 1,
            version: s.version + 1, updatedAt: this.now().toISOString() });
        });
        return orderedIds.map((id) => this.#view(this.sections.get(id)));
      });
  }

  deactivateSection({ tenantId, actor, sectionId, reason,
    acknowledgeMembers } = {}) {
    this.#manager(tenantId, actor);
    this.#rateLimit(actor);
    const sec = this.#getManaged(tenantId, sectionId);
    if (sec.status === "inactive") return { ...this.#view(sec),
      duplicate: true };
    const members = this.#activeMembers(sec.id).length;
    if (members > 0 && acknowledgeMembers !== true)
      fail("SECTION_HAS_MEMBERS");
    const next = { ...sec, status: "inactive", version: sec.version + 1,
      deactivatedAt: this.now().toISOString(),
      deactivationReason: reason === undefined ? null
        : reqString(reason, 300),
      updatedAt: this.now().toISOString() };
    return this.#mutate(actor, tenantId, "section.deactivate", sec.id,
      { activeMembers: members }, () => {
        this.sections.set(sec.id, next);
        return this.#view(next);
      });
  }

  reactivateSection({ tenantId, actor, sectionId } = {}) {
    this.#manager(tenantId, actor);
    this.#rateLimit(actor);
    const sec = this.#getManaged(tenantId, sectionId);
    if (sec.status === "active") return { ...this.#view(sec),
      duplicate: true };
    const scope = this.#inClass(tenantId, sec.classId)
      .filter((s) => s.status === "active");
    const ordinal = scope.some((s) => s.ordinal === sec.ordinal)
      ? scope.reduce((mx, s) => Math.max(mx, s.ordinal), 0) + 1
      : sec.ordinal;
    const next = { ...sec, status: "active", ordinal,
      version: sec.version + 1, deactivatedAt: null,
      deactivationReason: null, updatedAt: this.now().toISOString() };
    return this.#mutate(actor, tenantId, "section.reactivate", sec.id, {},
      () => { this.sections.set(sec.id, next); return this.#view(next); });
  }

  // ---- membership / allocation / transfer ------------------------------
  #checkSeat(sec, extra = 0) {
    if (sec.capacity !== null &&
        this.#activeMembers(sec.id).length + extra >= sec.capacity)
      fail("SECTION_FULL");
  }
  #allocatedInClass(tenantId, classId, accountId) {
    return [...this.memberships.values()].find((m) =>
      m.tenantId === tenantId && m.classId === classId &&
      m.accountId === accountId && m.status === "active");
  }
  #newMembership(actor, sec, accountId, isMinor, extra = {}) {
    return { id: randomUUID(), tenantId: sec.tenantId, sectionId: sec.id,
      classId: sec.classId, accountId, isMinor, status: "active",
      joinedAt: this.now().toISOString(), endedAt: null, endReason: null,
      transferId: null, previousSectionId: null,
      guardianNotice: this.#notice(isMinor), addedBy: actor.accountId,
      ...extra };
  }

  addMember({ tenantId, actor, sectionId, accountId, isMinor } = {}) {
    this.#manager(tenantId, actor);
    this.#rateLimit(actor);
    const sec = this.#getManaged(tenantId, sectionId);
    accountId = reqId(accountId);
    if (isMinor !== undefined && typeof isMinor !== "boolean")
      fail("VALIDATION");
    const minor = isMinor ?? true; // safe default: child protections on
    const existing = this.#allocatedInClass(tenantId, sec.classId, accountId);
    if (existing) {
      if (existing.sectionId === sec.id)
        return { ...structuredClone(existing), duplicate: true };
      fail("ALREADY_ALLOCATED");
    }
    if (sec.status !== "active") fail("SECTION_INACTIVE");
    this.#checkSeat(sec);
    const member = this.#newMembership(actor, sec, accountId, minor);
    return this.#mutate(actor, tenantId, "section.member.add", sec.id,
      { guardianNotice: member.guardianNotice }, () => {
        this.memberships.set(member.id, member);
        return structuredClone(member);
      });
  }

  // Balanced allocation of a batch across the class's active sections.
  // All-or-nothing: any already-allocated student or insufficient total
  // seats writes nothing.
  allocateStudents({ tenantId, actor, classId, studentIds, policy,
    minors } = {}) {
    this.#manager(tenantId, actor);
    this.#rateLimit(actor);
    classId = reqId(classId);
    if (policy !== undefined && !ALLOCATION_POLICIES.includes(policy))
      fail("VALIDATION");
    if (!Array.isArray(studentIds) || studentIds.length === 0 ||
        studentIds.length > 500)
      fail("VALIDATION");
    const ids = studentIds.map((id) => reqId(id));
    if (new Set(ids).size !== ids.length) fail("VALIDATION");
    if (minors !== undefined &&
        (typeof minors !== "object" || minors === null ||
          Array.isArray(minors))) fail("VALIDATION");
    for (const id of ids)
      if (minors?.[id] !== undefined && typeof minors[id] !== "boolean")
        fail("VALIDATION");
    for (const id of ids)
      if (this.#allocatedInClass(tenantId, classId, id))
        fail("ALREADY_ALLOCATED");
    const sections = this.#inClass(tenantId, classId)
      .filter((s) => s.status === "active")
      .sort((a, b) => a.ordinal - b.ordinal);
    if (sections.length === 0) fail("SECTION_INACTIVE");
    const seats = sections.reduce((sum, s) => sum +
      (s.capacity === null ? Infinity
        : s.capacity - this.#activeMembers(s.id).length), 0);
    if (seats < ids.length) fail("SECTION_FULL");
    return this.#mutate(actor, tenantId, "section.allocate", null,
      { classId, count: ids.length, policy: policy ?? "balanced" }, () => {
        const load = new Map(sections.map((s) =>
          [s.id, this.#activeMembers(s.id).length]));
        const placed = [];
        for (const accountId of ids) {
          const target = sections
            .filter((s) => s.capacity === null ||
              load.get(s.id) < s.capacity)
            .sort((a, b) => load.get(a.id) - load.get(b.id) ||
              a.ordinal - b.ordinal)[0];
          const minor = minors?.[accountId] ?? true;
          const member = this.#newMembership(actor, target, accountId,
            minor);
          this.memberships.set(member.id, member);
          load.set(target.id, load.get(target.id) + 1);
          placed.push(structuredClone(member));
        }
        return placed;
      });
  }

  // Transfer inside one class only; reason required (never silent).
  moveMember(input = {}) {
    const { tenantId, actor, sectionId, membershipId } = input;
    this.#manager(tenantId, actor);
    this.#rateLimit(actor);
    const from = this.#getManaged(tenantId, sectionId);
    const targetId = reqId(input.targetSectionId);
    const reason = reqString(input.reason, 300);
    const clean = { sectionId, membershipId, targetSectionId: targetId,
      reason };
    const key = optId(input.idempotencyKey);
    if (key) {
      const seen = this.idempotency.get(`${tenantId}:${key}`);
      if (seen) {
        if (seen.kind !== "section.member.move" ||
            seen.fp !== fingerprint(clean)) fail("IDEMPOTENCY_CONFLICT");
        return { ...structuredClone(this.memberships.get(seen.resultId)),
          duplicate: true };
      }
    }
    const m = this.memberships.get(membershipId);
    if (!m || m.tenantId !== tenantId || m.sectionId !== from.id)
      fail("NOT_FOUND");
    if (m.status !== "active") fail("VALIDATION");
    // Other class/institution/tenant target is indistinguishable.
    const to = this.sections.get(targetId);
    if (!to || to.tenantId !== tenantId || to.classId !== from.classId ||
        to.institutionId !== from.institutionId) fail("NOT_FOUND");
    if (to.id === from.id) fail("VALIDATION");
    if (to.status !== "active") fail("SECTION_INACTIVE");
    this.#checkSeat(to);
    const transferId = randomUUID();
    const ended = { ...m, status: "ended",
      endedAt: this.now().toISOString(), endReason: reason, transferId };
    const joined = this.#newMembership(actor, to, m.accountId, m.isMinor,
      { transferId, previousSectionId: from.id });
    return this.#mutate(actor, tenantId, "section.member.move", to.id,
      { fromSectionId: from.id, guardianNotice: joined.guardianNotice },
      () => {
        this.memberships.set(ended.id, ended);
        this.memberships.set(joined.id, joined);
        if (key) this.idempotency.set(`${tenantId}:${key}`,
          { fp: fingerprint(clean), resultId: joined.id,
            kind: "section.member.move" });
        return structuredClone(joined);
      });
  }

  endMember({ tenantId, actor, sectionId, membershipId, reason } = {}) {
    this.#manager(tenantId, actor);
    this.#rateLimit(actor);
    const sec = this.#getManaged(tenantId, sectionId);
    const m = this.memberships.get(membershipId);
    if (!m || m.tenantId !== tenantId || m.sectionId !== sec.id)
      fail("NOT_FOUND");
    if (m.status === "ended") return { ...structuredClone(m),
      duplicate: true };
    const next = { ...m, status: "ended",
      endedAt: this.now().toISOString(),
      endReason: reqString(reason, 300),
      guardianNotice: this.#notice(m.isMinor) };
    return this.#mutate(actor, tenantId, "section.member.end", sec.id,
      { guardianNotice: next.guardianNotice }, () => {
        this.memberships.set(m.id, next);
        return structuredClone(next);
      });
  }

  listMembers({ tenantId, actor, sectionId, includeEnded } = {}) {
    const sec = this.#getVisible(tenantId, actor, sectionId);
    const isSectionTeacher = actor.role === "teacher" &&
      this.#activeTeachers(sec.id)
        .some((t) => t.accountId === actor.accountId);
    // Child-data limit: member list is managers + this section's
    // teachers only — not students, guardians, staff or ops.
    if (actor.isOps || (!MANAGERS.has(actor.role) && !isSectionTeacher))
      fail("FORBIDDEN");
    return [...this.memberships.values()]
      .filter((m) => m.sectionId === sec.id &&
        (includeEnded === true || m.status === "active"))
      .sort((a, b) => a.joinedAt.localeCompare(b.joinedAt))
      .map((m) => structuredClone(m));
  }

  // ---- class teacher (primary) / assistants ---------------------------
  assignTeacher({ tenantId, actor, sectionId, accountId, role } = {}) {
    this.#manager(tenantId, actor);
    this.#rateLimit(actor);
    const sec = this.#getManaged(tenantId, sectionId);
    accountId = reqId(accountId);
    role = role ?? "primary";
    if (!TEACHER_ROLES.includes(role)) fail("VALIDATION");
    const active = this.#activeTeachers(sec.id);
    const existing = active.find((t) => t.accountId === accountId &&
      t.role === role);
    if (existing) return { ...structuredClone(existing), duplicate: true };
    if (sec.status !== "active") fail("SECTION_INACTIVE");
    const ts = this.now().toISOString();
    const row = { id: randomUUID(), tenantId, sectionId: sec.id, accountId,
      role, status: "active", assignedAt: ts, endedAt: null,
      assignedBy: actor.accountId };
    // Replacing the primary ends the old row; history is kept.
    const oldPrimary = role === "primary"
      ? active.find((t) => t.role === "primary") : null;
    return this.#mutate(actor, tenantId, "section.teacher.assign", sec.id,
      { role, replaced: Boolean(oldPrimary) }, () => {
        if (oldPrimary) this.teachers.set(oldPrimary.id,
          { ...oldPrimary, status: "ended", endedAt: ts });
        this.teachers.set(row.id, row);
        return structuredClone(row);
      });
  }

  endTeacher({ tenantId, actor, sectionId, teacherId } = {}) {
    this.#manager(tenantId, actor);
    this.#rateLimit(actor);
    const sec = this.#getManaged(tenantId, sectionId);
    const t = this.teachers.get(teacherId);
    if (!t || t.tenantId !== tenantId || t.sectionId !== sec.id)
      fail("NOT_FOUND");
    if (t.status === "ended") return { ...structuredClone(t),
      duplicate: true };
    const next = { ...t, status: "ended",
      endedAt: this.now().toISOString() };
    return this.#mutate(actor, tenantId, "section.teacher.end", sec.id,
      { role: t.role }, () => {
        this.teachers.set(t.id, next);
        return structuredClone(next);
      });
  }

  listTeachers({ tenantId, actor, sectionId, includeEnded } = {}) {
    const sec = this.#getVisible(tenantId, actor, sectionId);
    return [...this.teachers.values()]
      .filter((t) => t.sectionId === sec.id &&
        (includeEnded === true || t.status === "active"))
      .sort((a, b) => a.assignedAt.localeCompare(b.assignedAt))
      .map((t) => structuredClone(t));
  }

  auditForSection({ tenantId, actor, sectionId } = {}) {
    this.#actor(tenantId, actor);
    if (!actor.isOps && !MANAGERS.has(actor.role)) fail("FORBIDDEN");
    this.#getManaged(tenantId, sectionId);
    return this.audit.filter((a) => a.tenantId === tenantId &&
      a.sectionId === sectionId).map((a) => structuredClone(a));
  }

  counts({ tenantId, actor, classId } = {}) {
    this.#actor(tenantId, actor);
    if (!actor.isOps && !READ_ALL.has(actor.role)) fail("FORBIDDEN");
    classId = reqId(classId);
    const scope = this.#inClass(tenantId, classId);
    const ids = new Set(scope.map((s) => s.id));
    const members = [...this.memberships.values()]
      .filter((m) => ids.has(m.sectionId));
    return {
      sections: scope.length,
      active: scope.filter((s) => s.status === "active").length,
      inactive: scope.filter((s) => s.status === "inactive").length,
      activeMembers: members.filter((m) => m.status === "active").length,
      endedMembers: members.filter((m) => m.status === "ended").length,
      transfers: new Set(members.map((m) => m.transferId)
        .filter(Boolean)).size,
    };
  }
}
