// Subject service (steps 221-225): each institution's own subject
// catalog, class links with compulsory/optional nature and a
// full-marks structure foundation, teacher assignments and student
// optional choices. No institution type's subject system is forced on
// another: the catalog is whatever the institution creates. In-memory
// reference store; migrations/ mirrors it in PostgreSQL (not yet run
// live). Actor comes from the host session argument only; tenant, role
// or status in caller payloads are never trusted.
//
// Optional host ports (Coordinator wiring): classDirectory(classId)
// -> {tenantId, institutionId, status} | null proves the class link
// target; enrollmentDirectory(accountId, classId) -> boolean proves a
// student's class enrollment; guardianDirectory(guardianId, studentId)
// -> boolean proves a guardian-child link. Without a port the check
// it owns is not claimed (see README honest limits).
import { randomUUID, createHash } from "node:crypto";
import { fail } from "./errors.js";

export const INSTITUTION_TYPES = Object.freeze([
  "kindergarten", "primary_school", "school", "college",
  "school_and_college", "madrasa", "university", "polytechnic",
  "coaching", "custom",
]);
export const SUBJECT_CATEGORIES = Object.freeze([
  "language", "mathematics", "science", "humanities", "commerce",
  "religious", "technical", "arts", "physical", "vocational", "custom",
]);
export const NATURES = Object.freeze(["compulsory", "optional"]);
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
function reqCode(v) {
  // Latin letters/digits/hyphen only; Bangla characters are rejected
  // here so codes stay typeable in URLs, routines and result sheets.
  if (typeof v !== "string" || !CODE_RE.test(v)) fail("VALIDATION");
  return v;
}

// Full-marks structure foundation: fullMarks, optional passMarks and
// named components (written/mcq/practical/…) whose marks must sum to
// fullMarks. Mark entry itself is a later topic; this only fixes the
// structure marks will be entered against.
function marksStructure(v) {
  if (v === undefined || v === null)
    return { fullMarks: 100, passMarks: null, components: [] };
  if (typeof v !== "object" || Array.isArray(v)) fail("VALIDATION");
  const { fullMarks, passMarks, components } = v;
  if (!Number.isInteger(fullMarks) || fullMarks < 1 || fullMarks > 1000)
    fail("MARKS_STRUCTURE_INVALID");
  if (passMarks !== undefined && passMarks !== null &&
      (!Number.isInteger(passMarks) || passMarks < 0 ||
        passMarks > fullMarks))
    fail("MARKS_STRUCTURE_INVALID");
  const comps = components ?? [];
  if (!Array.isArray(comps) || comps.length > 20)
    fail("MARKS_STRUCTURE_INVALID");
  const seen = new Set();
  const clean = comps.map((c) => {
    if (!c || typeof c !== "object") fail("MARKS_STRUCTURE_INVALID");
    const key = reqCode(c.key);
    if (seen.has(key)) fail("MARKS_STRUCTURE_INVALID");
    seen.add(key);
    if (!Number.isInteger(c.marks) || c.marks < 1)
      fail("MARKS_STRUCTURE_INVALID");
    return { key, nameBn: reqString(c.nameBn, 80),
      nameEn: reqString(c.nameEn, 80), marks: c.marks };
  });
  if (clean.length &&
      clean.reduce((sum, c) => sum + c.marks, 0) !== fullMarks)
    fail("MARKS_STRUCTURE_INVALID");
  return { fullMarks, passMarks: passMarks ?? null, components: clean };
}

function optCreditHours(v) {
  if (v === undefined || v === null) return null;
  if (typeof v !== "number" || !Number.isFinite(v) || v <= 0 || v > 30 ||
      Math.round(v * 2) !== v * 2) fail("VALIDATION");
  return v;
}

export class SubjectService {
  // auditSink(entry) optional host port; if it throws, the mutation is
  // rolled back and AUDIT_UNAVAILABLE is raised — no silent change.
  constructor({ now = () => new Date(), auditSink = null,
    classDirectory = null, enrollmentDirectory = null,
    guardianDirectory = null } = {}) {
    this.now = now;
    this.auditSink = auditSink;
    this.classDirectory = classDirectory;
    this.enrollmentDirectory = enrollmentDirectory;
    this.guardianDirectory = guardianDirectory;
    this.subjects = new Map();
    this.classSubjects = new Map();
    this.teacherAssignments = new Map();
    this.choices = new Map();
    this.audit = [];
    this.idempotency = new Map(); // `${tenant}:${key}` -> {fp, id, kind}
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

  // Mutation wrapper: snapshot, apply, audit; audit failure rolls back.
  #mutate(actor, tenantId, action, subjectId, detail, apply) {
    const snap = {
      subjects: structuredClone(this.subjects),
      classSubjects: structuredClone(this.classSubjects),
      teacherAssignments: structuredClone(this.teacherAssignments),
      choices: structuredClone(this.choices),
      idempotency: structuredClone(this.idempotency),
      auditLen: this.audit.length,
    };
    const result = apply();
    const entry = {
      id: randomUUID(), tenantId, actorId: actor.accountId, action,
      subjectId: subjectId ?? null, detail, at: this.now().toISOString(),
    };
    try {
      if (this.auditSink) this.auditSink(structuredClone(entry));
    } catch {
      this.subjects = snap.subjects;
      this.classSubjects = snap.classSubjects;
      this.teacherAssignments = snap.teacherAssignments;
      this.choices = snap.choices;
      this.idempotency = snap.idempotency;
      this.audit.length = snap.auditLen;
      fail("AUDIT_UNAVAILABLE");
    }
    this.audit.push(entry);
    return result;
  }

  #subjectOr404(tenantId, subjectId) {
    const s = this.subjects.get(subjectId);
    if (!s || s.tenantId !== tenantId) fail("NOT_FOUND");
    return s;
  }
  #linkOr404(tenantId, classSubjectId) {
    const l = this.classSubjects.get(classSubjectId);
    if (!l || l.tenantId !== tenantId) fail("NOT_FOUND");
    return l;
  }
  #activeLinksOfSubject(subjectId) {
    return [...this.classSubjects.values()].filter((l) =>
      l.subjectId === subjectId && l.status === "active");
  }
  #activeTeachers(classSubjectId) {
    return [...this.teacherAssignments.values()].filter((a) =>
      a.classSubjectId === classSubjectId && a.status === "active");
  }
  #activeChoices(classSubjectId) {
    return [...this.choices.values()].filter((c) =>
      c.classSubjectId === classSubjectId && c.status === "active");
  }
  #teaches(actor, classSubjectId) {
    return this.#activeTeachers(classSubjectId)
      .some((a) => a.teacherId === actor.accountId);
  }

  // Views: managers/staff/ops see the full row; everyone else gets a
  // catalog view with no tenant, creator or version internals.
  #subjectView(s, actor) {
    const links = this.#activeLinksOfSubject(s.id);
    const base = { id: s.id, code: s.code, nameBn: s.nameBn,
      nameEn: s.nameEn, category: s.category, status: s.status,
      ordinal: s.ordinal, activeClassLinks: links.length };
    if (actor.isOps || READ_ALL.has(actor.role))
      return { ...structuredClone(s), activeClassLinks: links.length };
    return base;
  }
  #linkView(l, actor) {
    const s = this.subjects.get(l.subjectId);
    const base = { id: l.id, subjectId: l.subjectId, classId: l.classId,
      code: s?.code, nameBn: s?.nameBn, nameEn: s?.nameEn,
      subjectStatus: s?.status, nature: l.nature,
      choiceGroup: l.choiceGroup, creditHours: l.creditHours,
      marksStructure: structuredClone(l.marksStructure),
      ordinal: l.ordinal, status: l.status,
      activeTeachers: this.#activeTeachers(l.id).length };
    if (actor.isOps || READ_ALL.has(actor.role))
      return { ...base, tenantId: l.tenantId,
        institutionId: l.institutionId, version: l.version,
        createdBy: l.createdBy, createdAt: l.createdAt,
        updatedAt: l.updatedAt,
        activeChoices: this.#activeChoices(l.id).length };
    return base;
  }
  #canSeeSubject(actor, s) {
    if (actor.isOps || READ_ALL.has(actor.role)) return true;
    if (s.status === "active") return true; // catalog within institution
    // Inactive subjects stay visible only to a teacher who taught them.
    return actor.role === "teacher" &&
      [...this.classSubjects.values()].some((l) =>
        l.subjectId === s.id && this.#teaches(actor, l.id));
  }

  // ---- subject catalog (step 222) --------------------------------------
  createSubject(input = {}) {
    const { tenantId, actor } = input;
    this.#manager(tenantId, actor);
    this.#rateLimit(actor);
    const institutionId = reqId(input.institutionId);
    if (!INSTITUTION_TYPES.includes(input.institutionType ?? ""))
      fail("VALIDATION");
    const category = input.category ?? "custom";
    if (!SUBJECT_CATEGORIES.includes(category)) fail("VALIDATION");
    const clean = { institutionId,
      institutionType: input.institutionType, category,
      code: reqCode(input.code),
      nameBn: reqString(input.nameBn, 120),
      nameEn: reqString(input.nameEn, 120) };
    const key = optId(input.idempotencyKey);
    if (key) {
      const seen = this.idempotency.get(`${tenantId}:${key}`);
      if (seen) {
        if (seen.kind !== "subject" || seen.fp !== fingerprint(clean))
          fail("IDEMPOTENCY_CONFLICT");
        return { ...this.#subjectView(this.subjects.get(seen.id), actor),
          duplicate: true };
      }
    }
    // Uniqueness scope: (tenant, institution) — including inactive
    // subjects, so history never collides. Same code in another
    // institution/tenant is a different institution's own catalog.
    const scope = [...this.subjects.values()].filter((s) =>
      s.tenantId === tenantId && s.institutionId === institutionId);
    if (scope.some((s) => s.code === clean.code)) fail("DUPLICATE_CODE");
    if (scope.some((s) => norm(s.nameBn) === norm(clean.nameBn) ||
        norm(s.nameEn) === norm(clean.nameEn))) fail("DUPLICATE_NAME");
    const ordinal = scope.filter((s) => s.status === "active")
      .reduce((mx, s) => Math.max(mx, s.ordinal), 0) + 1;
    const ts = this.now().toISOString();
    const subject = { id: randomUUID(), tenantId, ...clean, ordinal,
      status: "active", version: 1, createdBy: actor.accountId,
      createdAt: ts, updatedAt: ts, deactivatedAt: null,
      deactivationReason: null };
    return this.#mutate(actor, tenantId, "subject.create", subject.id,
      { code: clean.code, category }, () => {
        this.subjects.set(subject.id, subject);
        if (key) this.idempotency.set(`${tenantId}:${key}`,
          { fp: fingerprint(clean), id: subject.id, kind: "subject" });
        return this.#subjectView(subject, actor);
      });
  }

  getSubject({ tenantId, actor, subjectId } = {}) {
    this.#actor(tenantId, actor);
    const s = this.#subjectOr404(tenantId, subjectId);
    if (!this.#canSeeSubject(actor, s)) fail("NOT_FOUND");
    return this.#subjectView(s, actor);
  }

  listSubjects({ tenantId, actor, institutionId, status, category,
    query, limit, offset } = {}) {
    this.#actor(tenantId, actor);
    institutionId = reqId(institutionId);
    if (status !== undefined && !["active", "inactive"].includes(status))
      fail("VALIDATION");
    if (category !== undefined && !SUBJECT_CATEGORIES.includes(category))
      fail("VALIDATION");
    if (query !== undefined &&
        (typeof query !== "string" || query.length > 100))
      fail("VALIDATION");
    limit = limit === undefined ? 50 : limit;
    offset = offset === undefined ? 0 : offset;
    if (!Number.isInteger(limit) || limit < 1 || limit > 100 ||
        !Number.isInteger(offset) || offset < 0) fail("VALIDATION");
    const q = query ? norm(query) : null;
    const rows = [...this.subjects.values()]
      .filter((s) => s.tenantId === tenantId &&
        s.institutionId === institutionId &&
        (status === undefined || s.status === status) &&
        (category === undefined || s.category === category) &&
        (!q || norm(s.nameBn).includes(q) || norm(s.nameEn).includes(q) ||
          s.code.includes(q)) &&
        this.#canSeeSubject(actor, s))
      .sort((a, b) => a.ordinal - b.ordinal ||
        a.nameBn.localeCompare(b.nameBn, "bn"));
    return { total: rows.length,
      items: rows.slice(offset, offset + limit)
        .map((s) => this.#subjectView(s, actor)) };
  }

  updateSubject(input = {}) {
    const { tenantId, actor, subjectId } = input;
    this.#manager(tenantId, actor);
    this.#rateLimit(actor);
    const s = this.#subjectOr404(tenantId, subjectId);
    if (input.expectedVersion !== undefined &&
        input.expectedVersion !== s.version) fail("VERSION_CONFLICT");
    const next = { ...s };
    if (input.code !== undefined && input.code !== s.code) {
      // Code is locked once the subject has any class-link history:
      // routines/results already refer to it.
      const used = [...this.classSubjects.values()]
        .some((l) => l.subjectId === s.id);
      if (used) fail("STRUCTURE_LOCKED");
      next.code = reqCode(input.code);
    }
    if (input.nameBn !== undefined) next.nameBn = reqString(input.nameBn, 120);
    if (input.nameEn !== undefined) next.nameEn = reqString(input.nameEn, 120);
    if (input.category !== undefined) {
      if (!SUBJECT_CATEGORIES.includes(input.category)) fail("VALIDATION");
      next.category = input.category;
    }
    const scope = [...this.subjects.values()].filter((x) =>
      x.tenantId === tenantId && x.institutionId === s.institutionId &&
      x.id !== s.id);
    if (scope.some((x) => x.code === next.code)) fail("DUPLICATE_CODE");
    if (scope.some((x) => norm(x.nameBn) === norm(next.nameBn) ||
        norm(x.nameEn) === norm(next.nameEn))) fail("DUPLICATE_NAME");
    next.version = s.version + 1;
    next.updatedAt = this.now().toISOString();
    return this.#mutate(actor, tenantId, "subject.update", s.id,
      { code: next.code }, () => {
        this.subjects.set(s.id, next);
        return this.#subjectView(next, actor);
      });
  }

  reorderSubjects({ tenantId, actor, institutionId, orderedIds } = {}) {
    this.#manager(tenantId, actor);
    this.#rateLimit(actor);
    institutionId = reqId(institutionId);
    const active = [...this.subjects.values()].filter((s) =>
      s.tenantId === tenantId && s.institutionId === institutionId &&
      s.status === "active");
    this.#checkPermutation(orderedIds, active);
    return this.#mutate(actor, tenantId, "subject.reorder", null,
      { count: orderedIds.length }, () => {
        orderedIds.forEach((id, i) => {
          const s = this.subjects.get(id);
          this.subjects.set(id, { ...s, ordinal: i + 1,
            version: s.version + 1, updatedAt: this.now().toISOString() });
        });
        return orderedIds.map((id) =>
          this.#subjectView(this.subjects.get(id), actor));
      });
  }

  #checkPermutation(orderedIds, activeRows) {
    if (!Array.isArray(orderedIds) || orderedIds.length > 1000 ||
        orderedIds.some((id) => typeof id !== "string"))
      fail("VALIDATION");
    const ids = new Set(activeRows.map((r) => r.id));
    if (orderedIds.length !== activeRows.length ||
        new Set(orderedIds).size !== orderedIds.length ||
        orderedIds.some((id) => !ids.has(id)))
      fail("ORDER_CONFLICT");
  }

  // No hard delete anywhere: a used subject is deactivated, history
  // (links, teachers, choices, old results) stays readable.
  deactivateSubject({ tenantId, actor, subjectId, reason,
    acknowledgeUse } = {}) {
    this.#manager(tenantId, actor);
    this.#rateLimit(actor);
    const s = this.#subjectOr404(tenantId, subjectId);
    if (s.status === "inactive")
      return { ...this.#subjectView(s, actor), duplicate: true };
    const links = this.#activeLinksOfSubject(s.id);
    const inUse = links.length > 0 ||
      links.some((l) => this.#activeTeachers(l.id).length ||
        this.#activeChoices(l.id).length);
    if (inUse && acknowledgeUse !== true) fail("SUBJECT_IN_USE");
    const next = { ...s, status: "inactive", version: s.version + 1,
      deactivatedAt: this.now().toISOString(),
      deactivationReason: reason === undefined ? null
        : reqString(reason, 300),
      updatedAt: this.now().toISOString() };
    // No silent cascade: links stay, but every new-activity path and
    // the marks guard check subject status and refuse.
    return this.#mutate(actor, tenantId, "subject.deactivate", s.id,
      { activeClassLinks: links.length }, () => {
        this.subjects.set(s.id, next);
        return this.#subjectView(next, actor);
      });
  }

  reactivateSubject({ tenantId, actor, subjectId } = {}) {
    this.#manager(tenantId, actor);
    this.#rateLimit(actor);
    const s = this.#subjectOr404(tenantId, subjectId);
    if (s.status === "active")
      return { ...this.#subjectView(s, actor), duplicate: true };
    const active = [...this.subjects.values()].filter((x) =>
      x.tenantId === tenantId && x.institutionId === s.institutionId &&
      x.status === "active");
    const ordinal = active.some((x) => x.ordinal === s.ordinal)
      ? active.reduce((mx, x) => Math.max(mx, x.ordinal), 0) + 1
      : s.ordinal;
    const next = { ...s, status: "active", ordinal,
      version: s.version + 1, deactivatedAt: null,
      deactivationReason: null, updatedAt: this.now().toISOString() };
    return this.#mutate(actor, tenantId, "subject.reactivate", s.id, {},
      () => { this.subjects.set(s.id, next);
        return this.#subjectView(next, actor); });
  }

  // ---- class links: nature + marks structure (step 222) ----------------
  linkClassSubject(input = {}) {
    const { tenantId, actor } = input;
    this.#manager(tenantId, actor);
    this.#rateLimit(actor);
    const subject = this.#subjectOr404(tenantId, reqId(input.subjectId));
    const classId = reqId(input.classId);
    const nature = input.nature ?? "compulsory";
    if (!NATURES.includes(nature)) fail("VALIDATION");
    const choiceGroup = optId(input.choiceGroup);
    if (choiceGroup && nature !== "optional") fail("VALIDATION");
    const clean = { subjectId: subject.id, classId, nature, choiceGroup,
      creditHours: optCreditHours(input.creditHours),
      marksStructure: marksStructure(input.marksStructure) };
    const key = optId(input.idempotencyKey);
    if (key) {
      const seen = this.idempotency.get(`${tenantId}:${key}`);
      if (seen) {
        if (seen.kind !== "link" || seen.fp !== fingerprint(clean))
          fail("IDEMPOTENCY_CONFLICT");
        return { ...this.#linkView(this.classSubjects.get(seen.id), actor),
          duplicate: true };
      }
    }
    if (subject.status !== "active") fail("SUBJECT_INACTIVE");
    if (this.classDirectory) {
      const cls = this.classDirectory(classId);
      if (!cls || cls.tenantId !== tenantId ||
          cls.institutionId !== subject.institutionId) fail("NOT_FOUND");
      if (cls.status !== "active") fail("CLASS_INACTIVE");
    }
    // Same subject in many classes is normal; the same subject twice
    // in one class is one link — re-linking returns the same row.
    const existing = [...this.classSubjects.values()].find((l) =>
      l.tenantId === tenantId && l.classId === classId &&
      l.subjectId === subject.id && l.status === "active");
    if (existing)
      return { ...this.#linkView(existing, actor), duplicate: true };
    const ordinal = [...this.classSubjects.values()]
      .filter((l) => l.tenantId === tenantId && l.classId === classId &&
        l.status === "active")
      .reduce((mx, l) => Math.max(mx, l.ordinal), 0) + 1;
    const ts = this.now().toISOString();
    const link = { id: randomUUID(), tenantId,
      institutionId: subject.institutionId, ...clean, ordinal,
      status: "active", version: 1, createdBy: actor.accountId,
      createdAt: ts, updatedAt: ts, endedAt: null, endReason: null };
    return this.#mutate(actor, tenantId, "class_subject.link", subject.id,
      { classId, nature }, () => {
        this.classSubjects.set(link.id, link);
        if (key) this.idempotency.set(`${tenantId}:${key}`,
          { fp: fingerprint(clean), id: link.id, kind: "link" });
        return this.#linkView(link, actor);
      });
  }

  getClassSubject({ tenantId, actor, classSubjectId } = {}) {
    this.#actor(tenantId, actor);
    const l = this.#linkOr404(tenantId, classSubjectId);
    const s = this.subjects.get(l.subjectId);
    if (l.status !== "active" && !actor.isOps &&
        !READ_ALL.has(actor.role) && !this.#teaches(actor, l.id))
      fail("NOT_FOUND");
    if (s && !this.#canSeeSubject(actor, s) && !this.#teaches(actor, l.id))
      fail("NOT_FOUND");
    return this.#linkView(l, actor);
  }

  listClassSubjects({ tenantId, actor, classId, nature, status } = {}) {
    this.#actor(tenantId, actor);
    classId = reqId(classId);
    if (nature !== undefined && !NATURES.includes(nature))
      fail("VALIDATION");
    if (status !== undefined && !["active", "ended"].includes(status))
      fail("VALIDATION");
    const privileged = actor.isOps || READ_ALL.has(actor.role);
    const rows = [...this.classSubjects.values()]
      .filter((l) => l.tenantId === tenantId && l.classId === classId &&
        (nature === undefined || l.nature === nature) &&
        (status === undefined
          ? (privileged || l.status === "active")
          : l.status === status && (privileged || status === "active" ||
              this.#teaches(actor, l.id))) &&
        (privileged || this.subjects.get(l.subjectId)?.status === "active" ||
          this.#teaches(actor, l.id)))
      .sort((a, b) => a.ordinal - b.ordinal ||
        (this.subjects.get(a.subjectId)?.nameBn ?? "")
          .localeCompare(this.subjects.get(b.subjectId)?.nameBn ?? "", "bn"));
    return { total: rows.length,
      items: rows.map((l) => this.#linkView(l, actor)) };
  }

  updateClassSubject(input = {}) {
    const { tenantId, actor, classSubjectId } = input;
    this.#manager(tenantId, actor);
    this.#rateLimit(actor);
    const l = this.#linkOr404(tenantId, classSubjectId);
    if (input.expectedVersion !== undefined &&
        input.expectedVersion !== l.version) fail("VERSION_CONFLICT");
    // A link never moves to another class/subject: unlink + relink is
    // the path, so choices/results keep pointing at what they meant.
    if ((input.classId !== undefined && input.classId !== l.classId) ||
        (input.subjectId !== undefined && input.subjectId !== l.subjectId))
      fail("STRUCTURE_LOCKED");
    if (l.status !== "active") fail("SUBJECT_INACTIVE");
    const next = { ...l };
    const structural = input.nature !== undefined ||
      input.choiceGroup !== undefined ||
      input.marksStructure !== undefined;
    // Once students have chosen, nature/group/marks structure are the
    // basis of their results and lock; credit hours stay editable.
    if (structural && this.#activeChoices(l.id).length > 0)
      fail("STRUCTURE_LOCKED");
    if (input.nature !== undefined) {
      if (!NATURES.includes(input.nature)) fail("VALIDATION");
      next.nature = input.nature;
    }
    if (input.choiceGroup !== undefined)
      next.choiceGroup = optId(input.choiceGroup);
    if (next.choiceGroup && next.nature !== "optional") fail("VALIDATION");
    if (input.marksStructure !== undefined)
      next.marksStructure = marksStructure(input.marksStructure);
    if (input.creditHours !== undefined)
      next.creditHours = optCreditHours(input.creditHours);
    next.version = l.version + 1;
    next.updatedAt = this.now().toISOString();
    return this.#mutate(actor, tenantId, "class_subject.update",
      l.subjectId, { classId: l.classId, nature: next.nature,
        fullMarks: next.marksStructure.fullMarks }, () => {
        this.classSubjects.set(l.id, next);
        return this.#linkView(next, actor);
      });
  }

  reorderClassSubjects({ tenantId, actor, classId, orderedIds } = {}) {
    this.#manager(tenantId, actor);
    this.#rateLimit(actor);
    classId = reqId(classId);
    const active = [...this.classSubjects.values()].filter((l) =>
      l.tenantId === tenantId && l.classId === classId &&
      l.status === "active");
    this.#checkPermutation(orderedIds, active);
    return this.#mutate(actor, tenantId, "class_subject.reorder", null,
      { classId, count: orderedIds.length }, () => {
        orderedIds.forEach((id, i) => {
          const l = this.classSubjects.get(id);
          this.classSubjects.set(id, { ...l, ordinal: i + 1,
            version: l.version + 1, updatedAt: this.now().toISOString() });
        });
        return orderedIds.map((id) =>
          this.#linkView(this.classSubjects.get(id), actor));
      });
  }

  unlinkClassSubject({ tenantId, actor, classSubjectId, reason,
    acknowledgeUse } = {}) {
    this.#manager(tenantId, actor);
    this.#rateLimit(actor);
    const l = this.#linkOr404(tenantId, classSubjectId);
    if (l.status === "ended")
      return { ...this.#linkView(l, actor), duplicate: true };
    const teachers = this.#activeTeachers(l.id).length;
    const choices = this.#activeChoices(l.id).length;
    if ((teachers || choices) && acknowledgeUse !== true)
      fail("SUBJECT_IN_USE");
    const next = { ...l, status: "ended", version: l.version + 1,
      endedAt: this.now().toISOString(),
      endReason: reason === undefined ? null : reqString(reason, 300),
      updatedAt: this.now().toISOString() };
    return this.#mutate(actor, tenantId, "class_subject.unlink",
      l.subjectId, { classId: l.classId, teachers, choices }, () => {
        this.classSubjects.set(l.id, next);
        return this.#linkView(next, actor);
      });
  }

  reactivateClassSubject({ tenantId, actor, classSubjectId } = {}) {
    this.#manager(tenantId, actor);
    this.#rateLimit(actor);
    const l = this.#linkOr404(tenantId, classSubjectId);
    if (l.status === "active")
      return { ...this.#linkView(l, actor), duplicate: true };
    const subject = this.subjects.get(l.subjectId);
    if (!subject || subject.status !== "active") fail("SUBJECT_INACTIVE");
    const clash = [...this.classSubjects.values()].some((x) =>
      x.tenantId === tenantId && x.classId === l.classId &&
      x.subjectId === l.subjectId && x.status === "active");
    if (clash) fail("STRUCTURE_LOCKED");
    const active = [...this.classSubjects.values()].filter((x) =>
      x.tenantId === tenantId && x.classId === l.classId &&
      x.status === "active");
    const ordinal = active.some((x) => x.ordinal === l.ordinal)
      ? active.reduce((mx, x) => Math.max(mx, x.ordinal), 0) + 1
      : l.ordinal;
    const next = { ...l, status: "active", ordinal,
      version: l.version + 1, endedAt: null, endReason: null,
      updatedAt: this.now().toISOString() };
    return this.#mutate(actor, tenantId, "class_subject.reactivate",
      l.subjectId, { classId: l.classId }, () => {
        this.classSubjects.set(l.id, next);
        return this.#linkView(next, actor);
      });
  }

  // Guard for the later marks topic: marks may only be entered
  // against an active link of an active subject.
  assertMarksAllowed({ tenantId, actor, classSubjectId } = {}) {
    this.#actor(tenantId, actor);
    const l = this.#linkOr404(tenantId, classSubjectId);
    const s = this.subjects.get(l.subjectId);
    if (l.status !== "active" || !s || s.status !== "active")
      fail("SUBJECT_INACTIVE");
    return { classSubjectId: l.id, subjectId: l.subjectId,
      marksStructure: structuredClone(l.marksStructure) };
  }

  // ---- teacher assignments ---------------------------------------------
  assignTeacher({ tenantId, actor, classSubjectId, teacherId } = {}) {
    this.#manager(tenantId, actor);
    this.#rateLimit(actor);
    const l = this.#linkOr404(tenantId, classSubjectId);
    teacherId = reqId(teacherId);
    const existing = this.#activeTeachers(l.id)
      .find((a) => a.teacherId === teacherId);
    if (existing) return { ...structuredClone(existing), duplicate: true };
    const s = this.subjects.get(l.subjectId);
    if (l.status !== "active" || !s || s.status !== "active")
      fail("SUBJECT_INACTIVE");
    const assignment = { id: randomUUID(), tenantId,
      classSubjectId: l.id, subjectId: l.subjectId, classId: l.classId,
      teacherId, status: "active",
      assignedAt: this.now().toISOString(), endedAt: null,
      endReason: null, assignedBy: actor.accountId };
    return this.#mutate(actor, tenantId, "subject_teacher.assign",
      l.subjectId, { classId: l.classId }, () => {
        this.teacherAssignments.set(assignment.id, assignment);
        return structuredClone(assignment);
      });
  }

  endTeacherAssignment({ tenantId, actor, classSubjectId, assignmentId,
    reason } = {}) {
    this.#manager(tenantId, actor);
    this.#rateLimit(actor);
    const l = this.#linkOr404(tenantId, classSubjectId);
    const a = this.teacherAssignments.get(assignmentId);
    if (!a || a.tenantId !== tenantId || a.classSubjectId !== l.id)
      fail("NOT_FOUND");
    if (a.status === "ended")
      return { ...structuredClone(a), duplicate: true };
    const next = { ...a, status: "ended",
      endedAt: this.now().toISOString(),
      endReason: reason === undefined ? null : reqString(reason, 300) };
    return this.#mutate(actor, tenantId, "subject_teacher.end",
      l.subjectId, { classId: l.classId }, () => {
        this.teacherAssignments.set(a.id, next);
        return structuredClone(next);
      });
  }

  listSubjectTeachers({ tenantId, actor, classSubjectId,
    includeEnded } = {}) {
    this.#actor(tenantId, actor);
    const l = this.#linkOr404(tenantId, classSubjectId);
    // Who teaches what is staff-internal: managers/staff/ops and the
    // assigned teachers themselves; students never get the list.
    if (!actor.isOps && !READ_ALL.has(actor.role) &&
        !this.#teaches(actor, l.id)) fail("FORBIDDEN");
    return [...this.teacherAssignments.values()]
      .filter((a) => a.classSubjectId === l.id &&
        (includeEnded === true || a.status === "active"))
      .sort((a, b) => a.assignedAt.localeCompare(b.assignedAt))
      .map((a) => structuredClone(a));
  }

  // Teacher's own taught subjects (screen, step 223).
  teacherSubjects({ tenantId, actor, teacherId } = {}) {
    this.#actor(tenantId, actor);
    const target = teacherId ?? actor.accountId;
    if (target !== actor.accountId && !actor.isOps &&
        !READ_ALL.has(actor.role)) fail("FORBIDDEN");
    const rows = [...this.teacherAssignments.values()]
      .filter((a) => a.tenantId === tenantId && a.teacherId === target &&
        a.status === "active")
      .map((a) => this.classSubjects.get(a.classSubjectId))
      .filter((l) => l && l.status === "active")
      .sort((a, b) => a.classId.localeCompare(b.classId) ||
        a.ordinal - b.ordinal);
    return { total: rows.length,
      items: rows.map((l) => this.#linkView(l, actor)) };
  }

  // ---- student optional choices -----------------------------------------
  #choiceActor(tenantId, actor, studentId) {
    // Who may act for a student: the student, a manager, or a guardian
    // whose link the host port proves. No port -> guardian cannot act
    // (honest refusal, never an assumed family link).
    if (actor.isOps) fail("FORBIDDEN");
    if (MANAGERS.has(actor.role)) return;
    if (actor.role === "student" && actor.accountId === studentId) return;
    if (actor.role === "guardian" && this.guardianDirectory &&
        this.guardianDirectory(actor.accountId, studentId)) return;
    fail("FORBIDDEN");
  }

  chooseOptional({ tenantId, actor, classSubjectId, studentId } = {}) {
    this.#actor(tenantId, actor);
    this.#rateLimit(actor);
    const l = this.#linkOr404(tenantId, classSubjectId);
    studentId = reqId(studentId ?? actor.accountId);
    this.#choiceActor(tenantId, actor, studentId);
    if (l.nature !== "optional") fail("NOT_OPTIONAL");
    const existing = this.#activeChoices(l.id)
      .find((c) => c.studentId === studentId);
    if (existing) return { ...structuredClone(existing), duplicate: true };
    const s = this.subjects.get(l.subjectId);
    if (l.status !== "active" || !s || s.status !== "active")
      fail("SUBJECT_INACTIVE");
    if (this.enrollmentDirectory &&
        !this.enrollmentDirectory(studentId, l.classId))
      fail("NOT_ENROLLED");
    // One choice per choice group per class (e.g. one fourth subject).
    if (l.choiceGroup) {
      const clash = [...this.choices.values()].some((c) =>
        c.tenantId === tenantId && c.classId === l.classId &&
        c.studentId === studentId && c.status === "active" &&
        c.choiceGroup === l.choiceGroup);
      if (clash) fail("OPTIONAL_GROUP_CONFLICT");
    }
    const choice = { id: randomUUID(), tenantId,
      classSubjectId: l.id, subjectId: l.subjectId, classId: l.classId,
      choiceGroup: l.choiceGroup, studentId, status: "active",
      chosenAt: this.now().toISOString(), endedAt: null, endReason: null,
      chosenBy: actor.accountId };
    return this.#mutate(actor, tenantId, "student_subject.choose",
      l.subjectId, { classId: l.classId }, () => {
        this.choices.set(choice.id, choice);
        return structuredClone(choice);
      });
  }

  dropChoice({ tenantId, actor, classSubjectId, choiceId, reason } = {}) {
    this.#actor(tenantId, actor);
    this.#rateLimit(actor);
    const l = this.#linkOr404(tenantId, classSubjectId);
    const c = this.choices.get(choiceId);
    if (!c || c.tenantId !== tenantId || c.classSubjectId !== l.id)
      fail("NOT_FOUND");
    this.#choiceActor(tenantId, actor, c.studentId);
    if (c.status === "ended")
      return { ...structuredClone(c), duplicate: true };
    const next = { ...c, status: "ended",
      endedAt: this.now().toISOString(),
      endReason: reason === undefined ? null : reqString(reason, 300) };
    return this.#mutate(actor, tenantId, "student_subject.drop",
      l.subjectId, { classId: l.classId }, () => {
        this.choices.set(c.id, next);
        return structuredClone(next);
      });
  }

  listChoices({ tenantId, actor, classSubjectId, includeEnded } = {}) {
    this.#actor(tenantId, actor);
    const l = this.#linkOr404(tenantId, classSubjectId);
    // Child data: managers/staff/ops and the subject's own teachers
    // see the roster; a student/guardian sees only their own row.
    const roster = actor.isOps || READ_ALL.has(actor.role) ||
      this.#teaches(actor, l.id);
    return [...this.choices.values()]
      .filter((c) => c.classSubjectId === l.id &&
        (includeEnded === true || c.status === "active") &&
        (roster ||
          (actor.role === "student" && c.studentId === actor.accountId) ||
          (actor.role === "guardian" && this.guardianDirectory &&
            this.guardianDirectory(actor.accountId, c.studentId))))
      .sort((a, b) => a.chosenAt.localeCompare(b.chosenAt))
      .map((c) => structuredClone(c));
  }

  // Student subject view: compulsory subjects of the class plus the
  // student's chosen optionals; unchosen optionals are not theirs.
  studentSubjects({ tenantId, actor, classId, studentId } = {}) {
    this.#actor(tenantId, actor);
    classId = reqId(classId);
    const target = studentId ?? actor.accountId;
    if (target !== actor.accountId && !actor.isOps &&
        !READ_ALL.has(actor.role) &&
        !(actor.role === "guardian" && this.guardianDirectory &&
          this.guardianDirectory(actor.accountId, target)))
      fail("FORBIDDEN");
    if (this.enrollmentDirectory &&
        actor.role === "student" &&
        !this.enrollmentDirectory(target, classId))
      fail("NOT_ENROLLED");
    const chosen = new Set([...this.choices.values()]
      .filter((c) => c.tenantId === tenantId && c.classId === classId &&
        c.studentId === target && c.status === "active")
      .map((c) => c.classSubjectId));
    const rows = [...this.classSubjects.values()]
      .filter((l) => l.tenantId === tenantId && l.classId === classId &&
        l.status === "active" &&
        this.subjects.get(l.subjectId)?.status === "active" &&
        (l.nature === "compulsory" || chosen.has(l.id)))
      .sort((a, b) => a.ordinal - b.ordinal);
    return { total: rows.length,
      items: rows.map((l) => ({ ...this.#linkView(l, actor),
        chosen: l.nature === "optional" })) };
  }

  auditForSubject({ tenantId, actor, subjectId } = {}) {
    this.#actor(tenantId, actor);
    if (!actor.isOps && !MANAGERS.has(actor.role)) fail("FORBIDDEN");
    this.#subjectOr404(tenantId, subjectId);
    return this.audit.filter((a) => a.tenantId === tenantId &&
      a.subjectId === subjectId).map((a) => structuredClone(a));
  }

  counts({ tenantId, actor, institutionId } = {}) {
    this.#actor(tenantId, actor);
    if (!actor.isOps && !READ_ALL.has(actor.role)) fail("FORBIDDEN");
    institutionId = reqId(institutionId);
    const subjects = [...this.subjects.values()].filter((s) =>
      s.tenantId === tenantId && s.institutionId === institutionId);
    const ids = new Set(subjects.map((s) => s.id));
    const links = [...this.classSubjects.values()]
      .filter((l) => ids.has(l.subjectId));
    const linkIds = new Set(links.map((l) => l.id));
    return {
      subjects: subjects.length,
      activeSubjects: subjects.filter((s) => s.status === "active").length,
      inactiveSubjects:
        subjects.filter((s) => s.status === "inactive").length,
      classLinks: links.length,
      activeClassLinks: links.filter((l) => l.status === "active").length,
      activeTeacherAssignments: [...this.teacherAssignments.values()]
        .filter((a) => linkIds.has(a.classSubjectId) &&
          a.status === "active").length,
      activeChoices: [...this.choices.values()]
        .filter((c) => linkIds.has(c.classSubjectId) &&
          c.status === "active").length,
    };
  }
}
