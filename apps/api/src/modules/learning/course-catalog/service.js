// Course catalog service (steps 286-290): digital course creation,
// module-based lesson structure, free/paid state, enrollment and
// progress basis, and publication review for institutions and
// independent teachers alike (institution type is data, never a
// hard-coded shape). Distinct from the learning core beside it, which
// has no course_modules, cover, child-suitability marker, separate
// reviewer, published-edition versioning, enrollment close, or
// ownership transfer — those gaps are this submodule. In-memory
// reference store; migrations/ mirrors it in PostgreSQL (not yet run
// live). Actor, tenant, role and child/age claims come from the host
// session argument only; caller payloads are never trusted for them.
// Paid enrollment activates only when the injected entitlement port
// confirms access — this module never marks anything paid by itself.
import { randomUUID, createHash } from "node:crypto";
import { fail } from "./errors.js";

export const COURSE_STATUSES = Object.freeze(["draft", "in_review", "published", "archived"]);
export const INSTITUTION_TYPES = Object.freeze([
  "school", "college", "madrasa", "university", "polytechnic", "coaching", "custom",
]);
export const CHILD_SUITABILITY = Object.freeze(["all_ages", "guardian_required", "adults_only"]);
export const COURSE_LEVELS = Object.freeze(["beginner", "intermediate", "advanced", "all"]);
const CREATORS = new Set(["teacher", "institution_admin", "owner"]);
const ADMINS = new Set(["institution_admin", "owner"]);
const REVIEWERS = new Set(["course_reviewer", "institution_admin", "owner"]);
const ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const SLUG_RE = /^[a-z0-9][a-z0-9-]{0,119}$/;
const RATE_LIMIT = 120;
const RATE_WINDOW_MS = 60_000;

const fingerprint = (obj) => createHash("sha256").update(JSON.stringify(obj)).digest("hex");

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
function reqId(v) {
  if (typeof v !== "string" || !ID_RE.test(v)) fail("VALIDATION");
  return v;
}
function reqEnum(v, allowed) {
  if (typeof v !== "string" || !allowed.includes(v)) fail("VALIDATION");
  return v;
}
function optEnum(v, allowed, fallback) {
  if (v === undefined || v === null) return fallback;
  return reqEnum(v, allowed);
}
function reqPriceMinor(v) {
  if (typeof v !== "number" || !Number.isSafeInteger(v) || v < 0) fail("VALIDATION");
  return v;
}
function reqCurrency(v) {
  if (typeof v !== "string" || !/^[A-Z]{3}$/.test(v)) fail("VALIDATION");
  return v;
}
function reqPosition(v) {
  if (typeof v !== "number" || !Number.isSafeInteger(v) || v < 1 || v > 10000) fail("VALIDATION");
  return v;
}
function optBool(v, fallback) {
  if (v === undefined || v === null) return fallback;
  if (typeof v !== "boolean") fail("VALIDATION");
  return v;
}

export class CourseCatalogService {
  constructor({ auditSink = null, entitlements = null, now = () => Date.now() } = {}) {
    this.auditSink = auditSink;
    this.entitlements = entitlements;
    this.now = now;
    this.state = {
      courses: [], modules: [], lessons: [], enrollments: [],
      reviews: [], versions: [], audit: [], idempotency: [],
    };
    this.rate = new Map();
  }

  // ---- actor / guards -------------------------------------------------
  actor(actor) {
    if (!actor || typeof actor !== "object") fail("UNAUTHENTICATED");
    return {
      tenantId: reqId(actor.tenantId),
      userId: reqId(actor.userId),
      role: reqString(actor.role, 40),
      isOps: actor.isOps === true,
      // Child-safety claims: host session only, never the payload.
      isChild: actor.isChild === true,
      guardianConsent: actor.guardianConsent === true,
      ageYears: Number.isSafeInteger(actor.ageYears) && actor.ageYears >= 0 && actor.ageYears <= 120
        ? actor.ageYears : null,
    };
  }
  checkRate(a) {
    const key = `${a.tenantId}:${a.userId}`;
    const t = this.now();
    const hits = (this.rate.get(key) ?? []).filter((x) => t - x < RATE_WINDOW_MS);
    if (hits.length >= RATE_LIMIT) fail("RATE_LIMITED");
    hits.push(t);
    this.rate.set(key, hits);
  }
  // Every mutation runs against a snapshot: any failure (validation,
  // audit sink, …) restores the whole prior state — no partial writes.
  mutate(a, fn) {
    this.checkRate(a);
    const snapshot = structuredClone(this.state);
    try {
      return fn();
    } catch (e) {
      this.state = snapshot;
      throw e;
    }
  }
  async mutateAsync(a, fn) {
    this.checkRate(a);
    const snapshot = structuredClone(this.state);
    try {
      return await fn();
    } catch (e) {
      this.state = snapshot;
      throw e;
    }
  }
  audit(a, courseId, action, detail = {}) {
    const row = {
      id: randomUUID(), tenantId: a.tenantId, courseId, actorId: a.userId,
      role: a.role, action, detail, at: new Date(this.now()).toISOString(),
    };
    if (this.auditSink) {
      try { this.auditSink(structuredClone(row)); }
      catch { fail("AUDIT_UNAVAILABLE"); }
    }
    this.state.audit.push(row);
  }
  idempotent(a, operation, key, payload, fn) {
    if (key === undefined || key === null) return { value: fn(), duplicate: false };
    const k = reqString(key, 200);
    const fp = fingerprint(payload);
    const prior = this.state.idempotency.find(
      (r) => r.tenantId === a.tenantId && r.actorId === a.userId && r.operation === operation && r.key === k);
    if (prior) {
      if (prior.fingerprint !== fp) fail("IDEMPOTENCY_CONFLICT");
      return { value: structuredClone(prior.result), duplicate: true };
    }
    const value = fn();
    this.state.idempotency.push({
      tenantId: a.tenantId, actorId: a.userId, operation, key: k,
      fingerprint: fp, result: structuredClone(value),
    });
    return { value, duplicate: false };
  }
  checkVersion(course, expectedVersion) {
    if (expectedVersion === undefined || expectedVersion === null) return;
    if (!Number.isSafeInteger(expectedVersion) || expectedVersion !== course.version)
      fail("VERSION_CONFLICT");
  }
  touch(course) {
    course.version += 1;
    course.updatedAt = new Date(this.now()).toISOString();
  }

  // ---- lookups / visibility -------------------------------------------
  courseRow(a, courseId) {
    const id = reqId(courseId);
    const course = this.state.courses.find((c) => c.tenantId === a.tenantId && c.id === id);
    if (!course) fail("NOT_FOUND");
    return course;
  }
  modulesOf(course) {
    return this.state.modules
      .filter((m) => m.tenantId === course.tenantId && m.courseId === course.id)
      .sort((x, y) => x.position - y.position);
  }
  lessonsOf(course, moduleId = null) {
    return this.state.lessons
      .filter((l) => l.tenantId === course.tenantId && l.courseId === course.id &&
        (moduleId === null || l.moduleId === moduleId))
      .sort((x, y) => x.position - y.position);
  }
  enrollmentOf(a, course, learnerId = a.userId) {
    return this.state.enrollments.find(
      (e) => e.tenantId === a.tenantId && e.courseId === course.id && e.learnerId === learnerId) ?? null;
  }
  isManager(a, course) {
    return course.ownerId === a.userId || ADMINS.has(a.role);
  }
  canSee(a, course) {
    if (a.isOps || this.isManager(a, course) || REVIEWERS.has(a.role)) return true;
    if (course.status === "published") return true;
    if (course.status === "archived") {
      const e = this.enrollmentOf(a, course);
      return e !== null && e.status !== "dropped";
    }
    return false;
  }
  visibleCourse(a, courseId) {
    const course = this.courseRow(a, courseId);
    if (!this.canSee(a, course)) fail("NOT_FOUND");
    return course;
  }
  managerCourse(a, courseId) {
    const course = this.courseRow(a, courseId);
    if (!this.canSee(a, course) && course.ownerId !== a.userId) fail("NOT_FOUND");
    if (a.isOps || !this.isManager(a, course)) fail("FORBIDDEN");
    return course;
  }
  canSeeContent(a, course) {
    if (this.isManager(a, course)) return true;
    if (REVIEWERS.has(a.role) && course.status !== "draft") return true;
    const e = this.enrollmentOf(a, course);
    return e !== null && e.status === "active";
  }

  courseView(a, course) {
    const seeContent = this.canSeeContent(a, course);
    const modules = this.modulesOf(course).map((m) => ({
      id: m.id, titleBn: m.titleBn, titleEn: m.titleEn, position: m.position,
      lessons: this.lessonsOf(course, m.id).map((l) => {
        const open = seeContent || l.freePreview;
        return {
          id: l.id, titleBn: l.titleBn, titleEn: l.titleEn, position: l.position,
          kind: l.kind, freePreview: l.freePreview,
          contentRef: open ? l.contentRef : null,
          locked: !open,
        };
      }),
    }));
    const enrollments = this.state.enrollments.filter(
      (e) => e.tenantId === course.tenantId && e.courseId === course.id && e.status === "active");
    const mine = this.enrollmentOf(a, course);
    return {
      id: course.id, slug: course.slug,
      titleBn: course.titleBn, titleEn: course.titleEn,
      descriptionBn: course.descriptionBn, descriptionEn: course.descriptionEn,
      subject: course.subject, level: course.level,
      institutionType: course.institutionType, ownerId: course.ownerId,
      coverRef: course.coverRef,
      priceMinor: course.priceMinor, currency: course.currency,
      free: course.priceMinor === 0,
      childSuitability: course.childSuitability, minAge: course.minAge,
      status: course.status, enrollmentOpen: course.enrollmentOpen,
      editionNo: course.editionNo, supersedesId: course.supersedesId,
      version: course.version,
      moduleCount: modules.length,
      lessonCount: modules.reduce((n, m) => n + m.lessons.length, 0),
      // Derived from recorded enrollments only — never caller-supplied.
      learnerCount: enrollments.length,
      modules,
      myEnrollment: mine ? this.enrollmentView(course, mine) : null,
      createdAt: course.createdAt, updatedAt: course.updatedAt,
    };
  }
  enrollmentView(course, e) {
    const total = e.totalLessonsSnapshot;
    const completed = e.completedLessonIds.length;
    return {
      id: e.id, courseId: e.courseId, learnerId: e.learnerId, status: e.status,
      priceMinorSnapshot: e.priceMinorSnapshot, currencySnapshot: e.currencySnapshot,
      editionNoSnapshot: e.editionNoSnapshot,
      completedLessons: completed, totalLessons: total,
      progressPercent: total === 0 ? 0 : Math.min(100, Math.round((completed / total) * 100)),
      enrolledAt: e.enrolledAt,
    };
  }

  // ---- course lifecycle -------------------------------------------------
  createCourse(actor, input = {}) {
    const a = this.actor(actor);
    return this.mutate(a, () => {
      if (a.isOps || !CREATORS.has(a.role)) fail("FORBIDDEN");
      const payload = {
        slug: input.slug, titleBn: input.titleBn, titleEn: input.titleEn,
        subject: input.subject ?? null, priceMinor: input.priceMinor ?? 0,
      };
      const { value, duplicate } = this.idempotent(a, "course.create", input.idempotencyKey, payload, () => {
        if (typeof input.slug !== "string" || !SLUG_RE.test(input.slug)) fail("VALIDATION");
        const clash = this.state.courses.some(
          (c) => c.tenantId === a.tenantId && c.slug === input.slug && c.status !== "archived");
        if (clash) fail("DUPLICATE_SLUG");
        const at = new Date(this.now()).toISOString();
        const course = {
          id: randomUUID(), tenantId: a.tenantId, slug: input.slug,
          titleBn: reqString(input.titleBn, 200),
          titleEn: reqString(input.titleEn, 200),
          descriptionBn: optString(input.descriptionBn, 5000),
          descriptionEn: optString(input.descriptionEn, 5000),
          subject: optString(input.subject, 120),
          level: optEnum(input.level, COURSE_LEVELS, "all"),
          institutionType: optEnum(input.institutionType, INSTITUTION_TYPES, null),
          coverRef: optString(input.coverRef, 500),
          priceMinor: input.priceMinor === undefined ? 0 : reqPriceMinor(input.priceMinor),
          currency: input.currency === undefined ? "BDT" : reqCurrency(input.currency),
          childSuitability: optEnum(input.childSuitability, CHILD_SUITABILITY, null),
          minAge: input.minAge === undefined || input.minAge === null ? 0
            : (Number.isSafeInteger(input.minAge) && input.minAge >= 0 && input.minAge <= 25
              ? input.minAge : fail("VALIDATION")),
          status: "draft", enrollmentOpen: true,
          ownerId: a.userId, editionNo: 1, supersedesId: null,
          version: 1, createdBy: a.userId, createdAt: at, updatedAt: at,
        };
        this.state.courses.push(course);
        this.audit(a, course.id, "course.created", { slug: course.slug });
        return this.courseView(a, course);
      });
      return { ...value, duplicate };
    });
  }

  updateCourse(actor, courseId, input = {}) {
    const a = this.actor(actor);
    return this.mutate(a, () => {
      const course = this.managerCourse(a, courseId);
      this.checkVersion(course, input.expectedVersion);
      if (course.status !== "draft") fail("COURSE_LOCKED");
      if (input.titleBn !== undefined) course.titleBn = reqString(input.titleBn, 200);
      if (input.titleEn !== undefined) course.titleEn = reqString(input.titleEn, 200);
      if (input.descriptionBn !== undefined) course.descriptionBn = optString(input.descriptionBn, 5000);
      if (input.descriptionEn !== undefined) course.descriptionEn = optString(input.descriptionEn, 5000);
      if (input.subject !== undefined) course.subject = optString(input.subject, 120);
      if (input.level !== undefined) course.level = reqEnum(input.level, COURSE_LEVELS);
      if (input.institutionType !== undefined)
        course.institutionType = optEnum(input.institutionType, INSTITUTION_TYPES, null);
      if (input.coverRef !== undefined) course.coverRef = optString(input.coverRef, 500);
      if (input.childSuitability !== undefined)
        course.childSuitability = optEnum(input.childSuitability, CHILD_SUITABILITY, null);
      if (input.minAge !== undefined) {
        if (!Number.isSafeInteger(input.minAge) || input.minAge < 0 || input.minAge > 25)
          fail("VALIDATION");
        course.minAge = input.minAge;
      }
      this.touch(course);
      this.audit(a, course.id, "course.updated", { version: course.version });
      return this.courseView(a, course);
    });
  }

  // Price may change on a published course; enrolled snapshots and
  // access never move with it. Structural edits stay locked (edition).
  setPrice(actor, courseId, input = {}) {
    const a = this.actor(actor);
    return this.mutate(a, () => {
      const course = this.managerCourse(a, courseId);
      this.checkVersion(course, input.expectedVersion);
      if (course.status === "archived" || course.status === "in_review") fail("COURSE_LOCKED");
      const previous = { priceMinor: course.priceMinor, currency: course.currency };
      course.priceMinor = reqPriceMinor(input.priceMinor);
      if (input.currency !== undefined) course.currency = reqCurrency(input.currency);
      this.touch(course);
      this.audit(a, course.id, "course.price_changed", {
        previousPriceMinor: previous.priceMinor, priceMinor: course.priceMinor,
        currency: course.currency,
      });
      return this.courseView(a, course);
    });
  }

  addModule(actor, courseId, input = {}) {
    const a = this.actor(actor);
    return this.mutate(a, () => {
      const course = this.managerCourse(a, courseId);
      if (course.status !== "draft") fail("COURSE_LOCKED");
      const existing = this.modulesOf(course);
      const position = input.position === undefined ? existing.length + 1 : reqPosition(input.position);
      if (existing.some((m) => m.position === position)) fail("DUPLICATE_POSITION");
      const mod = {
        id: randomUUID(), tenantId: a.tenantId, courseId: course.id,
        titleBn: reqString(input.titleBn, 200), titleEn: reqString(input.titleEn, 200),
        position,
      };
      this.state.modules.push(mod);
      this.touch(course);
      this.audit(a, course.id, "course.module_added", { moduleId: mod.id, position });
      return { ...mod, lessons: [] };
    });
  }

  removeModule(actor, courseId, moduleId) {
    const a = this.actor(actor);
    return this.mutate(a, () => {
      const course = this.managerCourse(a, courseId);
      if (course.status !== "draft") fail("COURSE_LOCKED");
      const mod = this.modulesOf(course).find((m) => m.id === reqId(moduleId));
      if (!mod) fail("NOT_FOUND");
      this.state.lessons = this.state.lessons.filter((l) => l.moduleId !== mod.id);
      this.state.modules = this.state.modules.filter((m) => m.id !== mod.id);
      this.touch(course);
      this.audit(a, course.id, "course.module_removed", { moduleId: mod.id });
      return this.courseView(a, course);
    });
  }

  addLesson(actor, courseId, moduleId, input = {}) {
    const a = this.actor(actor);
    return this.mutate(a, () => {
      const course = this.managerCourse(a, courseId);
      if (course.status !== "draft") fail("COURSE_LOCKED");
      const mod = this.modulesOf(course).find((m) => m.id === reqId(moduleId));
      if (!mod) fail("NOT_FOUND");
      const existing = this.lessonsOf(course, mod.id);
      const position = input.position === undefined ? existing.length + 1 : reqPosition(input.position);
      if (existing.some((l) => l.position === position)) fail("DUPLICATE_POSITION");
      const lesson = {
        id: randomUUID(), tenantId: a.tenantId, courseId: course.id, moduleId: mod.id,
        titleBn: reqString(input.titleBn, 200), titleEn: reqString(input.titleEn, 200),
        kind: optEnum(input.kind, ["video", "text", "audio", "exercise", "live_recording"], "text"),
        position, freePreview: optBool(input.freePreview, false),
        contentRef: optString(input.contentRef, 500),
      };
      this.state.lessons.push(lesson);
      this.touch(course);
      this.audit(a, course.id, "course.lesson_added", { moduleId: mod.id, lessonId: lesson.id });
      return { ...lesson };
    });
  }

  removeLesson(actor, courseId, moduleId, lessonId) {
    const a = this.actor(actor);
    return this.mutate(a, () => {
      const course = this.managerCourse(a, courseId);
      if (course.status !== "draft") fail("COURSE_LOCKED");
      const lesson = this.lessonsOf(course, reqId(moduleId)).find((l) => l.id === reqId(lessonId));
      if (!lesson) fail("NOT_FOUND");
      this.state.lessons = this.state.lessons.filter((l) => l.id !== lesson.id);
      this.touch(course);
      this.audit(a, course.id, "course.lesson_removed", { lessonId: lesson.id });
      return this.courseView(a, course);
    });
  }

  publishGateGaps(course) {
    const gaps = [];
    if (!course.coverRef) gaps.push("coverRef");
    if (!course.descriptionBn) gaps.push("descriptionBn");
    if (!course.descriptionEn) gaps.push("descriptionEn");
    if (!course.subject) gaps.push("subject");
    if (!course.childSuitability) gaps.push("childSuitability");
    const modules = this.modulesOf(course);
    if (modules.length === 0) gaps.push("modules");
    for (const m of modules) {
      const lessons = this.lessonsOf(course, m.id);
      if (lessons.length === 0) gaps.push(`emptyModule:${m.id}`);
      for (const l of lessons) if (!l.contentRef) gaps.push(`lessonContent:${l.id}`);
    }
    return gaps;
  }

  submitForReview(actor, courseId, input = {}) {
    const a = this.actor(actor);
    return this.mutate(a, () => {
      const course = this.managerCourse(a, courseId);
      this.checkVersion(course, input.expectedVersion);
      if (course.status !== "draft") fail("INVALID_TRANSITION");
      const gaps = this.publishGateGaps(course);
      if (gaps.length) fail("PUBLISH_GATE_FAILED", { gaps });
      course.status = "in_review";
      this.touch(course);
      this.audit(a, course.id, "course.submitted", { editionNo: course.editionNo });
      return this.courseView(a, course);
    });
  }

  withdrawReview(actor, courseId) {
    const a = this.actor(actor);
    return this.mutate(a, () => {
      const course = this.managerCourse(a, courseId);
      if (course.status !== "in_review") fail("INVALID_TRANSITION");
      course.status = "draft";
      this.touch(course);
      this.audit(a, course.id, "course.review_withdrawn", {});
      return this.courseView(a, course);
    });
  }

  reviewCourse(actor, courseId, input = {}) {
    const a = this.actor(actor);
    return this.mutate(a, () => {
      const course = this.courseRow(a, courseId);
      if (a.isOps || !REVIEWERS.has(a.role)) fail("FORBIDDEN");
      if (course.ownerId === a.userId) fail("SELF_REVIEW_FORBIDDEN");
      this.checkVersion(course, input.expectedVersion);
      if (course.status !== "in_review") fail("INVALID_TRANSITION");
      const decision = reqEnum(input.decision, ["approve", "reject"]);
      const reason = optString(input.reason, 1000);
      if (decision === "reject" && !reason) fail("REASON_REQUIRED");
      if (decision === "approve") {
        const gaps = this.publishGateGaps(course);
        if (gaps.length) fail("PUBLISH_GATE_FAILED", { gaps });
      }
      const at = new Date(this.now()).toISOString();
      this.state.reviews.push({
        id: randomUUID(), tenantId: a.tenantId, courseId: course.id,
        reviewerId: a.userId, decision, reason, at,
      });
      if (decision === "approve") {
        course.status = "published";
        const modules = this.modulesOf(course);
        this.state.versions.push({
          id: randomUUID(), tenantId: a.tenantId, courseId: course.id,
          editionNo: course.editionNo, titleBn: course.titleBn, titleEn: course.titleEn,
          priceMinor: course.priceMinor, currency: course.currency,
          childSuitability: course.childSuitability,
          moduleCount: modules.length,
          lessonCount: this.lessonsOf(course).length,
          publishedBy: a.userId, publishedAt: at,
        });
      } else {
        course.status = "draft";
      }
      this.touch(course);
      this.audit(a, course.id, decision === "approve" ? "course.published" : "course.rejected",
        { decision, hasReason: Boolean(reason) });
      return this.courseView(a, course);
    });
  }

  setEnrollmentOpen(actor, courseId, input = {}) {
    const a = this.actor(actor);
    return this.mutate(a, () => {
      const course = this.managerCourse(a, courseId);
      if (course.status !== "published") fail("COURSE_LOCKED");
      if (typeof input.open !== "boolean") fail("VALIDATION");
      course.enrollmentOpen = input.open;
      this.touch(course);
      this.audit(a, course.id, input.open ? "course.enrollment_opened" : "course.enrollment_closed", {});
      return this.courseView(a, course);
    });
  }

  archiveCourse(actor, courseId, input = {}) {
    const a = this.actor(actor);
    return this.mutate(a, () => {
      const course = this.managerCourse(a, courseId);
      this.checkVersion(course, input.expectedVersion);
      if (course.status === "archived" || course.status === "in_review") fail("INVALID_TRANSITION");
      course.status = "archived";
      course.enrollmentOpen = false;
      this.touch(course);
      this.audit(a, course.id, "course.archived", {});
      return this.courseView(a, course);
    });
  }

  // A published course is never edited in place: a new edition is a
  // fresh draft (structure copied) that goes through review again,
  // while the old edition and its learners stay untouched.
  createEdition(actor, courseId, input = {}) {
    const a = this.actor(actor);
    return this.mutate(a, () => {
      const source = this.managerCourse(a, courseId);
      if (source.status !== "published" && source.status !== "archived") fail("INVALID_TRANSITION");
      if (typeof input.slug !== "string" || !SLUG_RE.test(input.slug)) fail("VALIDATION");
      const clash = this.state.courses.some(
        (c) => c.tenantId === a.tenantId && c.slug === input.slug && c.status !== "archived");
      if (clash) fail("DUPLICATE_SLUG");
      const at = new Date(this.now()).toISOString();
      const course = {
        ...structuredClone(source),
        id: randomUUID(), slug: input.slug, status: "draft", enrollmentOpen: true,
        editionNo: source.editionNo + 1, supersedesId: source.id,
        version: 1, createdBy: a.userId, createdAt: at, updatedAt: at,
      };
      this.state.courses.push(course);
      for (const m of this.modulesOf(source)) {
        const mod = { ...structuredClone(m), id: randomUUID(), courseId: course.id };
        this.state.modules.push(mod);
        for (const l of this.lessonsOf(source, m.id))
          this.state.lessons.push({ ...structuredClone(l), id: randomUUID(), courseId: course.id, moduleId: mod.id });
      }
      this.audit(a, course.id, "course.edition_created",
        { supersedesId: source.id, editionNo: course.editionNo });
      return this.courseView(a, course);
    });
  }

  transferOwnership(actor, courseId, input = {}) {
    const a = this.actor(actor);
    return this.mutate(a, () => {
      const course = this.managerCourse(a, courseId);
      const newOwnerId = reqId(input.newOwnerId);
      const reason = optString(input.reason, 1000);
      if (!reason) fail("REASON_REQUIRED");
      if (newOwnerId === course.ownerId) fail("VALIDATION");
      const previousOwnerId = course.ownerId;
      course.ownerId = newOwnerId;
      this.touch(course);
      this.audit(a, course.id, "course.ownership_transferred",
        { previousOwnerId, newOwnerId, hasReason: true });
      return this.courseView(a, course);
    });
  }

  // ---- enrollment / progress basis --------------------------------------
  async enroll(actor, courseId, input = {}) {
    const a = this.actor(actor);
    return this.mutateAsync(a, async () => {
      if (a.isOps || a.role !== "learner") fail("FORBIDDEN");
      const course = this.courseRow(a, courseId);
      if (course.status !== "published") fail("NOT_FOUND");
      if (course.ownerId === a.userId) fail("FORBIDDEN");
      if (!course.enrollmentOpen) fail("ENROLLMENT_CLOSED");
      // Child suitability, from host-session claims only.
      if (a.ageYears !== null && a.ageYears < course.minAge) fail("CHILD_NOT_SUITABLE");
      if (a.isChild && course.childSuitability === "adults_only") fail("CHILD_NOT_SUITABLE");
      if (a.isChild && course.childSuitability === "guardian_required" && !a.guardianConsent)
        fail("CHILD_NOT_SUITABLE");
      if (!a.isChild && a.ageYears !== null && a.ageYears < 18 &&
          course.childSuitability === "adults_only") fail("CHILD_NOT_SUITABLE");

      const payload = { courseId: course.id };
      const key = input.idempotencyKey;
      if (key !== undefined && key !== null) {
        const k = reqString(key, 200);
        const prior = this.state.idempotency.find(
          (r) => r.tenantId === a.tenantId && r.actorId === a.userId &&
            r.operation === "course.enroll" && r.key === k);
        if (prior) {
          if (prior.fingerprint !== fingerprint(payload)) fail("IDEMPOTENCY_CONFLICT");
          const existing = this.enrollmentOf(a, course);
          return { ...this.enrollmentView(course, existing), duplicate: true };
        }
      }

      let enrollment = this.enrollmentOf(a, course);
      const entitled = course.priceMinor === 0
        ? true
        : Boolean(this.entitlements &&
            await this.entitlements.hasAccess(a.tenantId, a.userId, course.id));
      if (enrollment && enrollment.status === "active")
        return { ...this.enrollmentView(course, enrollment), duplicate: true };
      if (enrollment) {
        // Reactivate (dropped) or activate (pending_payment) the same
        // row; the original price/edition snapshot never moves.
        enrollment.status = entitled ? "active" : "pending_payment";
        this.audit(a, course.id, entitled ? "enrollment.activated" : "enrollment.pending_payment",
          { enrollmentId: enrollment.id });
      } else {
        enrollment = {
          id: randomUUID(), tenantId: a.tenantId, courseId: course.id, learnerId: a.userId,
          status: entitled ? "active" : "pending_payment",
          priceMinorSnapshot: course.priceMinor, currencySnapshot: course.currency,
          editionNoSnapshot: course.editionNo,
          totalLessonsSnapshot: this.lessonsOf(course).length,
          completedLessonIds: [],
          enrolledAt: new Date(this.now()).toISOString(),
        };
        this.state.enrollments.push(enrollment);
        this.audit(a, course.id, entitled ? "enrollment.created" : "enrollment.pending_payment",
          { enrollmentId: enrollment.id, priceMinorSnapshot: enrollment.priceMinorSnapshot });
      }
      const view = this.enrollmentView(course, enrollment);
      if (key !== undefined && key !== null) {
        this.state.idempotency.push({
          tenantId: a.tenantId, actorId: a.userId, operation: "course.enroll",
          key: reqString(key, 200), fingerprint: fingerprint(payload),
          result: structuredClone(view),
        });
      }
      return { ...view, duplicate: false };
    });
  }

  dropEnrollment(actor, courseId) {
    const a = this.actor(actor);
    return this.mutate(a, () => {
      const course = this.courseRow(a, courseId);
      const enrollment = this.enrollmentOf(a, course);
      if (!enrollment || enrollment.status === "dropped") fail("NOT_ENROLLED");
      enrollment.status = "dropped";
      this.audit(a, course.id, "enrollment.dropped", { enrollmentId: enrollment.id });
      return this.enrollmentView(course, enrollment);
    });
  }

  markLessonComplete(actor, courseId, lessonId) {
    const a = this.actor(actor);
    return this.mutate(a, () => {
      const course = this.courseRow(a, courseId);
      const enrollment = this.enrollmentOf(a, course);
      if (!enrollment || enrollment.status !== "active") fail("NOT_ENROLLED");
      const lesson = this.lessonsOf(course).find((l) => l.id === reqId(lessonId));
      if (!lesson) fail("NOT_FOUND");
      const duplicate = enrollment.completedLessonIds.includes(lesson.id);
      if (!duplicate) {
        enrollment.completedLessonIds.push(lesson.id);
        this.audit(a, course.id, "enrollment.lesson_completed",
          { enrollmentId: enrollment.id, lessonId: lesson.id });
      }
      return { ...this.enrollmentView(course, enrollment), duplicate };
    });
  }

  // ---- reads --------------------------------------------------------------
  getCourse(actor, courseId) {
    const a = this.actor(actor);
    return this.courseView(a, this.visibleCourse(a, courseId));
  }
  listCourses(actor, query = {}) {
    const a = this.actor(actor);
    let rows = this.state.courses.filter((c) => c.tenantId === a.tenantId && this.canSee(a, c));
    if (query.status !== undefined) {
      const status = reqEnum(query.status, COURSE_STATUSES);
      rows = rows.filter((c) => c.status === status);
    }
    if (query.subject !== undefined)
      rows = rows.filter((c) => c.subject === query.subject);
    if (query.mine === true || query.mine === "true")
      rows = rows.filter((c) => c.ownerId === a.userId);
    rows.sort((x, y) => x.createdAt.localeCompare(y.createdAt) || x.id.localeCompare(y.id));
    return rows.map((c) => this.courseView(a, c));
  }
  myEnrollments(actor) {
    const a = this.actor(actor);
    return this.state.enrollments
      .filter((e) => e.tenantId === a.tenantId && e.learnerId === a.userId)
      .map((e) => {
        const course = this.state.courses.find((c) => c.id === e.courseId);
        return { ...this.enrollmentView(course, e), courseTitleBn: course.titleBn, courseTitleEn: course.titleEn, courseStatus: course.status };
      });
  }
  listReviews(actor, courseId) {
    const a = this.actor(actor);
    const course = this.courseRow(a, courseId);
    if (!this.isManager(a, course) && !REVIEWERS.has(a.role) && !a.isOps) fail("FORBIDDEN");
    return this.state.reviews
      .filter((r) => r.tenantId === a.tenantId && r.courseId === course.id)
      .map((r) => ({ ...r }));
  }
  listVersions(actor, courseId) {
    const a = this.actor(actor);
    const course = this.visibleCourse(a, courseId);
    return this.state.versions
      .filter((v) => v.tenantId === a.tenantId && v.courseId === course.id)
      .map((v) => ({ ...v }));
  }
  listAudit(actor, courseId) {
    const a = this.actor(actor);
    const course = this.courseRow(a, courseId);
    if (!this.isManager(a, course) && !a.isOps) fail("FORBIDDEN");
    return this.state.audit
      .filter((r) => r.tenantId === a.tenantId && r.courseId === course.id)
      .map((r) => structuredClone(r));
  }
  counts(actor) {
    const a = this.actor(actor);
    const courses = this.state.courses.filter((c) => c.tenantId === a.tenantId && this.canSee(a, c));
    const ids = new Set(courses.map((c) => c.id));
    return {
      courses: courses.length,
      published: courses.filter((c) => c.status === "published").length,
      inReview: courses.filter((c) => c.status === "in_review").length,
      modules: this.state.modules.filter((m) => ids.has(m.courseId)).length,
      lessons: this.state.lessons.filter((l) => ids.has(l.courseId)).length,
      enrollments: this.state.enrollments.filter((e) => ids.has(e.courseId)).length,
      activeEnrollments: this.state.enrollments.filter(
        (e) => ids.has(e.courseId) && e.status === "active").length,
      reviews: this.state.reviews.filter((r) => ids.has(r.courseId)).length,
      versions: this.state.versions.filter((v) => ids.has(v.courseId)).length,
    };
  }
}
