// Class service (steps 211-215): every institution type's class —
// school grade, college year, madrasa jamaat, university semester
// cohort, polytechnic semester, coaching batch — with naming, order,
// active/inactive lifecycle and membership foundation. In-memory
// reference store; migrations/ mirrors it in PostgreSQL (not yet run
// live). Actor comes from the host session argument only; tenant,
// role or status in caller payloads are never trusted.
import { randomUUID, createHash } from "node:crypto";
import { fail } from "./errors.js";

export const INSTITUTION_KINDS = Object.freeze({
  kindergarten: ["level"],
  primary_school: ["grade"],
  school: ["grade"],
  college: ["year"],
  school_and_college: ["grade", "year"],
  madrasa: ["jamaat"],
  university: ["semester_cohort"],
  polytechnic: ["semester"],
  coaching: ["batch"],
  custom: ["custom"],
});
export const MEMBER_ROLES = Object.freeze(["student", "teacher", "guardian"]);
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
function reqYear(v) {
  if (!Number.isInteger(v) || v < 2000 || v > 2100) fail("VALIDATION");
  return v;
}
function optCapacity(v) {
  if (v === undefined || v === null) return null;
  if (!Number.isInteger(v) || v < 1 || v > 500) fail("VALIDATION");
  return v;
}

export class ClassService {
  // auditSink(entry) optional host port; if it throws, the mutation is
  // rolled back and AUDIT_UNAVAILABLE is raised — no silent change.
  constructor({ now = () => new Date(), auditSink = null } = {}) {
    this.now = now;
    this.auditSink = auditSink;
    this.levels = new Map();
    this.classes = new Map();
    this.memberships = new Map();
    this.audit = [];
    this.idempotency = new Map(); // `${tenant}:${key}` -> {fp, classId}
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
  #scope(tenantId, institutionId, academicYear) {
    return [...this.classes.values()].filter((c) =>
      c.tenantId === tenantId && c.institutionId === institutionId &&
      c.academicYear === academicYear);
  }
  #visible(actor, cls) {
    if (actor.isOps || READ_ALL.has(actor.role)) return true;
    if (actor.role === "teacher" && cls.homeroomTeacherId === actor.accountId)
      return true;
    return [...this.memberships.values()].some((m) =>
      m.classId === cls.id && m.accountId === actor.accountId &&
      m.status === "active" &&
      ((actor.role === "teacher" && m.role === "teacher") ||
        (actor.role === "student" && m.role === "student") ||
        (actor.role === "guardian" && m.role === "guardian")));
  }
  #getVisible(tenantId, actor, classId) {
    this.#actor(tenantId, actor);
    const cls = this.classes.get(classId);
    if (!cls || cls.tenantId !== tenantId || !this.#visible(actor, cls))
      fail("NOT_FOUND");
    return cls;
  }
  #activeMembers(classId, role = null) {
    return [...this.memberships.values()].filter((m) =>
      m.classId === classId && m.status === "active" &&
      (!role || m.role === role));
  }
  #anyMembers(classId) {
    return [...this.memberships.values()].some((m) => m.classId === classId);
  }

  // Mutation wrapper: snapshot, apply, audit; audit failure rolls back.
  #mutate(actor, tenantId, action, classId, detail, apply) {
    const snap = {
      levels: structuredClone(this.levels),
      classes: structuredClone(this.classes),
      memberships: structuredClone(this.memberships),
      idempotency: structuredClone(this.idempotency),
      auditLen: this.audit.length,
    };
    const result = apply();
    const entry = {
      id: randomUUID(), tenantId, actorId: actor.accountId, action,
      classId: classId ?? null, detail, at: this.now().toISOString(),
    };
    try {
      if (this.auditSink) this.auditSink(structuredClone(entry));
    } catch {
      this.levels = snap.levels; this.classes = snap.classes;
      this.memberships = snap.memberships;
      this.idempotency = snap.idempotency;
      this.audit.length = snap.auditLen;
      fail("AUDIT_UNAVAILABLE");
    }
    this.audit.push(entry);
    return result;
  }

  #view(cls) {
    const students = this.#activeMembers(cls.id, "student").length;
    const members = this.#activeMembers(cls.id).length;
    return { ...structuredClone(cls), activeStudents: students,
      activeMembers: members };
  }

  // ---- levels (step 211 data model) -----------------------------------
  createLevel({ tenantId, actor, institutionId, code, nameBn, nameEn, ordinal } = {}) {
    this.#manager(tenantId, actor);
    this.#rateLimit(actor);
    institutionId = reqId(institutionId);
    if (typeof code !== "string" || !CODE_RE.test(code)) fail("VALIDATION");
    nameBn = reqString(nameBn, 120); nameEn = reqString(nameEn, 120);
    if (ordinal !== undefined &&
        (!Number.isInteger(ordinal) || ordinal < 1 || ordinal > 10000))
      fail("VALIDATION");
    const dup = [...this.levels.values()].some((l) =>
      l.tenantId === tenantId && l.institutionId === institutionId &&
      l.code === code);
    if (dup) fail("DUPLICATE_LEVEL");
    const level = { id: randomUUID(), tenantId, institutionId, code, nameBn,
      nameEn, ordinal: ordinal ?? null, createdAt: this.now().toISOString() };
    return this.#mutate(actor, tenantId, "level.create", null,
      { code }, () => { this.levels.set(level.id, level);
        return structuredClone(level); });
  }

  listLevels({ tenantId, actor, institutionId } = {}) {
    this.#actor(tenantId, actor);
    institutionId = reqId(institutionId);
    return [...this.levels.values()]
      .filter((l) => l.tenantId === tenantId &&
        l.institutionId === institutionId)
      .sort((a, b) => (a.ordinal ?? 1e9) - (b.ordinal ?? 1e9) ||
        a.nameBn.localeCompare(b.nameBn, "bn"))
      .map((l) => structuredClone(l));
  }

  // ---- class core flow (step 212) --------------------------------------
  createClass(input = {}) {
    const { tenantId, actor } = input;
    this.#manager(tenantId, actor);
    this.#rateLimit(actor);
    const institutionId = reqId(input.institutionId);
    const institutionType = input.institutionType;
    if (!Object.hasOwn(INSTITUTION_KINDS, institutionType ?? ""))
      fail("VALIDATION");
    const kind = input.kind ?? INSTITUTION_KINDS[institutionType][0];
    if (!INSTITUTION_KINDS[institutionType].includes(kind)) fail("VALIDATION");
    const academicYear = reqYear(input.academicYear);
    if (typeof input.code !== "string" || !CODE_RE.test(input.code))
      fail("VALIDATION");
    const code = input.code;
    const nameBn = reqString(input.nameBn, 120);
    const nameEn = reqString(input.nameEn, 120);
    const capacity = optCapacity(input.capacity);
    const homeroomTeacherId = optId(input.homeroomTeacherId);
    let levelId = optId(input.levelId);
    if (levelId) {
      const lvl = this.levels.get(levelId);
      if (!lvl || lvl.tenantId !== tenantId ||
          lvl.institutionId !== institutionId) fail("NOT_FOUND");
    }
    const clean = { institutionId, institutionType, kind, academicYear, code,
      nameBn, nameEn, capacity, homeroomTeacherId, levelId };
    const key = optId(input.idempotencyKey);
    if (key) {
      const seen = this.idempotency.get(`${tenantId}:${key}`);
      if (seen) {
        if (seen.fp !== fingerprint(clean)) fail("IDEMPOTENCY_CONFLICT");
        return { ...this.#view(this.classes.get(seen.classId)),
          duplicate: true };
      }
    }
    const scope = this.#scope(tenantId, institutionId, academicYear);
    if (scope.some((c) => c.code === code)) fail("DUPLICATE_CODE");
    if (scope.some((c) => norm(c.nameBn) === norm(nameBn) ||
        norm(c.nameEn) === norm(nameEn))) fail("DUPLICATE_NAME");
    const ordinal = scope.filter((c) => c.status === "active")
      .reduce((mx, c) => Math.max(mx, c.ordinal), 0) + 1;
    const ts = this.now().toISOString();
    const cls = { id: randomUUID(), tenantId, ...clean, ordinal,
      status: "active", version: 1, createdBy: actor.accountId,
      createdAt: ts, updatedAt: ts, deactivatedAt: null,
      deactivationReason: null };
    return this.#mutate(actor, tenantId, "class.create", cls.id,
      { code, kind }, () => {
        this.classes.set(cls.id, cls);
        if (key) this.idempotency.set(`${tenantId}:${key}`,
          { fp: fingerprint(clean), classId: cls.id });
        return this.#view(cls);
      });
  }

  getClass({ tenantId, actor, classId } = {}) {
    return this.#view(this.#getVisible(tenantId, actor, classId));
  }

  listClasses({ tenantId, actor, institutionId, academicYear, status,
    kind, query, limit, offset } = {}) {
    this.#actor(tenantId, actor);
    institutionId = reqId(institutionId);
    if (academicYear !== undefined) academicYear = reqYear(academicYear);
    if (status !== undefined && !["active", "inactive"].includes(status))
      fail("VALIDATION");
    if (query !== undefined &&
        (typeof query !== "string" || query.length > 100)) fail("VALIDATION");
    limit = limit === undefined ? 50 : limit;
    offset = offset === undefined ? 0 : offset;
    if (!Number.isInteger(limit) || limit < 1 || limit > 100 ||
        !Number.isInteger(offset) || offset < 0) fail("VALIDATION");
    const q = query ? norm(query) : null;
    const rows = [...this.classes.values()]
      .filter((c) => c.tenantId === tenantId &&
        c.institutionId === institutionId &&
        (academicYear === undefined || c.academicYear === academicYear) &&
        (status === undefined || c.status === status) &&
        (kind === undefined || c.kind === kind) &&
        (!q || norm(c.nameBn).includes(q) || norm(c.nameEn).includes(q) ||
          c.code.includes(q)) &&
        this.#visible(actor, c))
      .sort((a, b) => a.academicYear - b.academicYear ||
        a.ordinal - b.ordinal || a.nameBn.localeCompare(b.nameBn, "bn"));
    return { total: rows.length,
      items: rows.slice(offset, offset + limit).map((c) => this.#view(c)) };
  }

  updateClass(input = {}) {
    const { tenantId, actor, classId } = input;
    this.#manager(tenantId, actor);
    this.#rateLimit(actor);
    const cls = this.classes.get(classId);
    if (!cls || cls.tenantId !== tenantId) fail("NOT_FOUND");
    if (input.expectedVersion !== undefined &&
        input.expectedVersion !== cls.version) fail("VERSION_CONFLICT");
    const locked = this.#anyMembers(cls.id);
    // Structure fields: locked once any membership history exists.
    for (const [field, value] of [["code", input.code],
        ["kind", input.kind], ["institutionType", input.institutionType],
        ["academicYear", input.academicYear]]) {
      if (value !== undefined && value !== cls[field]) {
        if (locked) fail("STRUCTURE_LOCKED");
      }
    }
    const next = { ...cls };
    if (input.code !== undefined) {
      if (typeof input.code !== "string" || !CODE_RE.test(input.code))
        fail("VALIDATION");
      next.code = input.code;
    }
    if (input.kind !== undefined) next.kind = input.kind;
    if (input.institutionType !== undefined)
      next.institutionType = input.institutionType;
    if (input.academicYear !== undefined)
      next.academicYear = reqYear(input.academicYear);
    if (!Object.hasOwn(INSTITUTION_KINDS, next.institutionType) ||
        !INSTITUTION_KINDS[next.institutionType].includes(next.kind))
      fail("VALIDATION");
    if (input.nameBn !== undefined) next.nameBn = reqString(input.nameBn, 120);
    if (input.nameEn !== undefined) next.nameEn = reqString(input.nameEn, 120);
    if (input.capacity !== undefined) {
      next.capacity = optCapacity(input.capacity);
      if (next.capacity !== null &&
          next.capacity < this.#activeMembers(cls.id, "student").length)
        fail("CAPACITY_BELOW_MEMBERS");
    }
    if (input.homeroomTeacherId !== undefined) {
      if (cls.status !== "active" &&
          optId(input.homeroomTeacherId) !== cls.homeroomTeacherId)
        fail("CLASS_INACTIVE");
      next.homeroomTeacherId = optId(input.homeroomTeacherId);
    }
    if (input.levelId !== undefined) {
      next.levelId = optId(input.levelId);
      if (next.levelId) {
        const lvl = this.levels.get(next.levelId);
        if (!lvl || lvl.tenantId !== tenantId ||
            lvl.institutionId !== cls.institutionId) fail("NOT_FOUND");
      }
    }
    const scope = this.#scope(tenantId, cls.institutionId, next.academicYear)
      .filter((c) => c.id !== cls.id);
    if (scope.some((c) => c.code === next.code)) fail("DUPLICATE_CODE");
    if (scope.some((c) => norm(c.nameBn) === norm(next.nameBn) ||
        norm(c.nameEn) === norm(next.nameEn))) fail("DUPLICATE_NAME");
    next.version = cls.version + 1;
    next.updatedAt = this.now().toISOString();
    return this.#mutate(actor, tenantId, "class.update", cls.id,
      { code: next.code }, () => {
        this.classes.set(cls.id, next);
        return this.#view(next);
      });
  }

  reorderClasses({ tenantId, actor, institutionId, academicYear,
    orderedIds } = {}) {
    this.#manager(tenantId, actor);
    this.#rateLimit(actor);
    institutionId = reqId(institutionId);
    academicYear = reqYear(academicYear);
    if (!Array.isArray(orderedIds) || orderedIds.length > 1000 ||
        orderedIds.some((id) => typeof id !== "string"))
      fail("VALIDATION");
    const active = this.#scope(tenantId, institutionId, academicYear)
      .filter((c) => c.status === "active");
    const activeIds = new Set(active.map((c) => c.id));
    if (orderedIds.length !== active.length ||
        new Set(orderedIds).size !== orderedIds.length ||
        orderedIds.some((id) => !activeIds.has(id)))
      fail("ORDER_CONFLICT");
    return this.#mutate(actor, tenantId, "class.reorder", null,
      { count: orderedIds.length }, () => {
        orderedIds.forEach((id, i) => {
          const c = this.classes.get(id);
          this.classes.set(id, { ...c, ordinal: i + 1,
            version: c.version + 1, updatedAt: this.now().toISOString() });
        });
        return orderedIds.map((id) => this.#view(this.classes.get(id)));
      });
  }

  deactivateClass({ tenantId, actor, classId, reason,
    acknowledgeMembers } = {}) {
    this.#manager(tenantId, actor);
    this.#rateLimit(actor);
    const cls = this.classes.get(classId);
    if (!cls || cls.tenantId !== tenantId) fail("NOT_FOUND");
    if (cls.status === "inactive") return { ...this.#view(cls),
      duplicate: true };
    const members = this.#activeMembers(cls.id).length;
    if (members > 0 && acknowledgeMembers !== true)
      fail("CLASS_HAS_MEMBERS");
    const next = { ...cls, status: "inactive", version: cls.version + 1,
      deactivatedAt: this.now().toISOString(),
      deactivationReason: reason === undefined ? null
        : reqString(reason, 300),
      updatedAt: this.now().toISOString() };
    return this.#mutate(actor, tenantId, "class.deactivate", cls.id,
      { activeMembers: members }, () => {
        this.classes.set(cls.id, next);
        return this.#view(next);
      });
  }

  reactivateClass({ tenantId, actor, classId } = {}) {
    this.#manager(tenantId, actor);
    this.#rateLimit(actor);
    const cls = this.classes.get(classId);
    if (!cls || cls.tenantId !== tenantId) fail("NOT_FOUND");
    if (cls.status === "active") return { ...this.#view(cls),
      duplicate: true };
    const scope = this.#scope(tenantId, cls.institutionId, cls.academicYear)
      .filter((c) => c.status === "active");
    const ordinal = scope.some((c) => c.ordinal === cls.ordinal)
      ? scope.reduce((mx, c) => Math.max(mx, c.ordinal), 0) + 1
      : cls.ordinal;
    const next = { ...cls, status: "active", ordinal,
      version: cls.version + 1, deactivatedAt: null,
      deactivationReason: null, updatedAt: this.now().toISOString() };
    return this.#mutate(actor, tenantId, "class.reactivate", cls.id, {},
      () => { this.classes.set(cls.id, next); return this.#view(next); });
  }

  // ---- membership foundation -------------------------------------------
  addMember({ tenantId, actor, classId, accountId, role } = {}) {
    this.#manager(tenantId, actor);
    this.#rateLimit(actor);
    const cls = this.classes.get(classId);
    if (!cls || cls.tenantId !== tenantId) fail("NOT_FOUND");
    accountId = reqId(accountId);
    if (!MEMBER_ROLES.includes(role)) fail("VALIDATION");
    const existing = this.#activeMembers(cls.id).find((m) =>
      m.accountId === accountId && m.role === role);
    if (existing) return { ...structuredClone(existing), duplicate: true };
    if (cls.status !== "active") fail("CLASS_INACTIVE");
    if (role === "student" && cls.capacity !== null &&
        this.#activeMembers(cls.id, "student").length >= cls.capacity)
      fail("CLASS_FULL");
    const member = { id: randomUUID(), tenantId, classId: cls.id, accountId,
      role, status: "active", joinedAt: this.now().toISOString(),
      endedAt: null, endReason: null, addedBy: actor.accountId };
    return this.#mutate(actor, tenantId, "class.member.add", cls.id,
      { role }, () => { this.memberships.set(member.id, member);
        return structuredClone(member); });
  }

  endMember({ tenantId, actor, classId, membershipId, reason } = {}) {
    this.#manager(tenantId, actor);
    this.#rateLimit(actor);
    const cls = this.classes.get(classId);
    if (!cls || cls.tenantId !== tenantId) fail("NOT_FOUND");
    const m = this.memberships.get(membershipId);
    if (!m || m.tenantId !== tenantId || m.classId !== cls.id)
      fail("NOT_FOUND");
    if (m.status === "ended") return { ...structuredClone(m),
      duplicate: true };
    const next = { ...m, status: "ended",
      endedAt: this.now().toISOString(),
      endReason: reason === undefined ? null : reqString(reason, 300) };
    return this.#mutate(actor, tenantId, "class.member.end", cls.id,
      { role: m.role }, () => { this.memberships.set(m.id, next);
        return structuredClone(next); });
  }

  listMembers({ tenantId, actor, classId, includeEnded } = {}) {
    const cls = this.#getVisible(tenantId, actor, classId);
    const isClassTeacher = actor.role === "teacher" &&
      (cls.homeroomTeacherId === actor.accountId ||
        this.#activeMembers(cls.id, "teacher")
          .some((m) => m.accountId === actor.accountId));
    if (!actor.isOps && !READ_ALL.has(actor.role) && !isClassTeacher)
      fail("FORBIDDEN");
    return [...this.memberships.values()]
      .filter((m) => m.classId === cls.id &&
        (includeEnded === true || m.status === "active"))
      .sort((a, b) => a.joinedAt.localeCompare(b.joinedAt))
      .map((m) => structuredClone(m));
  }

  auditForClass({ tenantId, actor, classId } = {}) {
    this.#actor(tenantId, actor);
    if (!actor.isOps && !MANAGERS.has(actor.role)) fail("FORBIDDEN");
    const cls = this.classes.get(classId);
    if (!cls || cls.tenantId !== tenantId) fail("NOT_FOUND");
    return this.audit.filter((a) => a.tenantId === tenantId &&
      a.classId === classId).map((a) => structuredClone(a));
  }

  counts({ tenantId, actor, institutionId, academicYear } = {}) {
    this.#actor(tenantId, actor);
    if (!actor.isOps && !READ_ALL.has(actor.role)) fail("FORBIDDEN");
    institutionId = reqId(institutionId);
    academicYear = reqYear(academicYear);
    const scope = this.#scope(tenantId, institutionId, academicYear);
    const ids = new Set(scope.map((c) => c.id));
    const members = [...this.memberships.values()]
      .filter((m) => ids.has(m.classId));
    return {
      classes: scope.length,
      active: scope.filter((c) => c.status === "active").length,
      inactive: scope.filter((c) => c.status === "inactive").length,
      activeMembers: members.filter((m) => m.status === "active").length,
      endedMembers: members.filter((m) => m.status === "ended").length,
    };
  }
}
