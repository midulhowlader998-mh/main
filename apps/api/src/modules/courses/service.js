import { createHash, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { fail, CoursesError } from "./errors.js";
import { KillSwitch } from "./kill-switch.js";
import {
  assertCurrency, assertEnum, assertId, assertPriceMinor, assertSlug, assertText,
  optIsoDate, optPercent, optPositiveInt, optText,
} from "./validation.js";

/**
 * Courses: course + lessons + enrolment + progress + certificate.
 *
 * Honest by construction:
 * - A paid course NEVER enrols anyone on a claim. Enrolment starts as
 *   `pending_payment` and activates only when the injected paymentVerifier
 *   (wired by the parent to the payments module / a real gateway) reports
 *   `succeeded` with the EXACT priceMinor+currency snapshot and matching
 *   learner/course. No verifier configured -> PAYMENT_VERIFIER_NOT_CONFIGURED.
 *   One paymentId can activate exactly one enrolment, ever.
 * - Non-preview lesson content is redacted for anyone without an
 *   active/completed enrolment; the paid gate is enforced here, not in UI.
 * - Progress requires evidence: video watch-time, quiz pass score, or an
 *   explicit acknowledgement recorded as self-reported. Nothing auto-completes.
 * - A certificate issues exactly once, only after every required published
 *   lesson is complete, and is verifiable/revocable by code hash. Refunding
 *   the payment suspends access and revokes the certificate.
 *
 * actorId / isAdmin are inputs from the parent's auth layer, not proof of
 * identity; the parent must authenticate and only then pass them.
 */
export const COURSE_STATUSES = Object.freeze(["draft", "published", "archived"]);
export const LESSON_TYPES = Object.freeze(["video", "text", "quiz", "file", "live"]);
export const ENROLMENT_STATUSES = Object.freeze(
  ["pending_payment", "active", "suspended", "completed", "expired", "cancelled"]);

const sha256 = (s) => createHash("sha256").update(s).digest("hex");

export class CoursesService {
  constructor({ now = () => new Date().toISOString(), idGen = (p) => `${p}_${randomUUID()}`,
                killSwitch = {}, paymentVerifier = null } = {}) {
    this.now = now;
    this.idGen = idGen;
    this.killSwitch = killSwitch instanceof KillSwitch ? killSwitch : new KillSwitch({ now, ...killSwitch });
    if (paymentVerifier !== null && typeof paymentVerifier !== "function")
      fail("VALIDATION_FAILED", "paymentVerifier must be a function or null");
    this.paymentVerifier = paymentVerifier;
    this.courses = new Map();       // id -> course
    this.slugIndex = new Map();     // slug -> courseId
    this.lessons = new Map();       // id -> lesson
    this.enrolments = new Map();    // id -> enrolment
    this.progress = new Map();      // `${enrolmentId}:${lessonId}` -> record
    this.certificates = new Map();  // id -> certificate
    this.certByEnrolment = new Map();
    this.paymentUse = new Map();    // paymentId -> enrolmentId (exactly one use)
    this.audit = [];
  }

  _audit(action, entityId, detail = {}) {
    this.audit.push({ id: this.idGen("aud"), action, entityId, detail, at: this.now() });
  }
  listAudit() { return structuredClone(this.audit); }

  /* ---------------- helpers ---------------- */
  _course(id) {
    const c = this.courses.get(id);
    if (!c) fail("COURSE_NOT_FOUND", `course not found: ${id}`);
    return c;
  }
  _lesson(id) {
    const l = this.lessons.get(id);
    if (!l) fail("LESSON_NOT_FOUND", `lesson not found: ${id}`);
    return l;
  }
  _enrolment(id) {
    const e = this.enrolments.get(id);
    if (!e) fail("ENROLMENT_NOT_FOUND", `enrolment not found: ${id}`);
    return e;
  }
  _assertOwner(course, actorId, isAdmin) {
    assertId(actorId, "actorId");
    if (!isAdmin && actorId !== course.instructorId)
      fail("FORBIDDEN", "only the course instructor (or an admin) may do this");
  }
  _lessonsOf(courseId, { publishedOnly = false } = {}) {
    return [...this.lessons.values()]
      .filter((l) => l.courseId === courseId && (!publishedOnly || l.status === "published"))
      .sort((a, b) => a.position - b.position);
  }
  _requiredLessons(courseId) {
    return this._lessonsOf(courseId, { publishedOnly: true }).filter((l) => l.required);
  }
  _enrolmentOf(courseId, learnerId) {
    return [...this.enrolments.values()].find(
      (e) => e.courseId === courseId && e.learnerId === learnerId && e.status !== "cancelled") ?? null;
  }
  /** Lazy expiry: an active enrolment past expiresAt is expired, not active. */
  _refreshExpiry(e) {
    if (e.status === "active" && e.expiresAt && Date.parse(this.now()) > Date.parse(e.expiresAt)) {
      e.status = "expired"; e.updatedAt = this.now();
      this._audit("enrolment.expired", e.id, { courseId: e.courseId, learnerId: e.learnerId });
    }
    return e;
  }
  _hasAccess(e) {
    if (!e) return false;
    this._refreshExpiry(e);
    return e.status === "active" || e.status === "completed";
  }

  /* ---------------- courses ---------------- */
  createCourse({ actorId, slug, title, description = null, priceMinor = 0, currency = null,
                 level = null, language = null, maxEnrolments = null,
                 enrolmentOpensAt = null, enrolmentClosesAt = null,
                 accessDurationDays = null, certificateEnabled = true,
                 sequential = false, prerequisiteCourseIds = [] } = {}) {
    this.killSwitch.assertEnabled("module");
    assertId(actorId, "actorId");
    assertSlug(slug);
    if (this.slugIndex.has(slug)) fail("SLUG_TAKEN", `slug already in use: ${slug}`);
    assertPriceMinor(priceMinor);
    const cur = assertCurrency(currency, priceMinor > 0);
    if (priceMinor === 0 && cur !== null) fail("INVALID_CURRENCY", "a free course must not carry a currency");
    const opens = optIsoDate(enrolmentOpensAt, "enrolmentOpensAt");
    const closes = optIsoDate(enrolmentClosesAt, "enrolmentClosesAt");
    if (opens && closes && Date.parse(closes) <= Date.parse(opens))
      fail("VALIDATION_FAILED", "enrolmentClosesAt must be after enrolmentOpensAt");
    if (!Array.isArray(prerequisiteCourseIds)) fail("VALIDATION_FAILED", "prerequisiteCourseIds must be an array");
    for (const pid of prerequisiteCourseIds) this._course(assertId(pid, "prerequisiteCourseId"));
    const course = {
      id: this.idGen("crs"), slug, title: assertText(title, "title", 200),
      description: optText(description, "description"), instructorId: actorId,
      status: "draft", priceMinor, currency: cur,
      level: optText(level, "level", 50), language: optText(language, "language", 20),
      maxEnrolments: optPositiveInt(maxEnrolments, "maxEnrolments"),
      enrolmentOpensAt: opens, enrolmentClosesAt: closes,
      accessDurationDays: optPositiveInt(accessDurationDays, "accessDurationDays", 36500),
      certificateEnabled: Boolean(certificateEnabled), sequential: Boolean(sequential),
      prerequisiteCourseIds: [...new Set(prerequisiteCourseIds)],
      createdAt: this.now(), updatedAt: this.now(), publishedAt: null,
    };
    this.courses.set(course.id, course);
    this.slugIndex.set(slug, course.id);
    this._audit("course.created", course.id, { slug, priceMinor, currency: cur, by: actorId });
    return this.getCourse(course.id);
  }

  getCourse(id) { return structuredClone(this._course(id)); }
  getCourseBySlug(slug) {
    const id = this.slugIndex.get(slug);
    if (!id) fail("COURSE_NOT_FOUND", `course not found: ${slug}`);
    return this.getCourse(id);
  }
  listCourses({ status = null, instructorId = null } = {}) {
    if (status !== null) assertEnum(status, COURSE_STATUSES, "status");
    return [...this.courses.values()]
      .filter((c) => (status === null || c.status === status) &&
                     (instructorId === null || c.instructorId === instructorId))
      .map((c) => structuredClone(c));
  }

  updateCourse(id, patch = {}, { actorId, isAdmin = false } = {}) {
    this.killSwitch.assertEnabled("module");
    const c = this._course(id);
    this._assertOwner(c, actorId, isAdmin);
    if (c.status === "archived") fail("COURSE_ARCHIVED", "an archived course cannot be edited");
    const allowed = ["title", "description", "priceMinor", "currency", "level", "language",
      "maxEnrolments", "enrolmentOpensAt", "enrolmentClosesAt", "accessDurationDays",
      "certificateEnabled", "sequential"];
    for (const k of Object.keys(patch)) if (!allowed.includes(k)) fail("VALIDATION_FAILED", `field not editable: ${k}`);
    const next = { ...c };
    if ("title" in patch) next.title = assertText(patch.title, "title", 200);
    if ("description" in patch) next.description = optText(patch.description, "description");
    if ("priceMinor" in patch) next.priceMinor = assertPriceMinor(patch.priceMinor);
    if ("currency" in patch) next.currency = patch.currency;
    next.currency = assertCurrency(next.currency, next.priceMinor > 0);
    if (next.priceMinor === 0 && next.currency !== null)
      fail("INVALID_CURRENCY", "a free course must not carry a currency (set currency: null)");
    if ("level" in patch) next.level = optText(patch.level, "level", 50);
    if ("language" in patch) next.language = optText(patch.language, "language", 20);
    if ("maxEnrolments" in patch) next.maxEnrolments = optPositiveInt(patch.maxEnrolments, "maxEnrolments");
    if ("enrolmentOpensAt" in patch) next.enrolmentOpensAt = optIsoDate(patch.enrolmentOpensAt, "enrolmentOpensAt");
    if ("enrolmentClosesAt" in patch) next.enrolmentClosesAt = optIsoDate(patch.enrolmentClosesAt, "enrolmentClosesAt");
    if (next.enrolmentOpensAt && next.enrolmentClosesAt &&
        Date.parse(next.enrolmentClosesAt) <= Date.parse(next.enrolmentOpensAt))
      fail("VALIDATION_FAILED", "enrolmentClosesAt must be after enrolmentOpensAt");
    if ("accessDurationDays" in patch) next.accessDurationDays = optPositiveInt(patch.accessDurationDays, "accessDurationDays", 36500);
    if ("certificateEnabled" in patch) next.certificateEnabled = Boolean(patch.certificateEnabled);
    if ("sequential" in patch) next.sequential = Boolean(patch.sequential);
    // Existing enrolments keep their price snapshot; a price change only
    // affects future enrolments and is audited with both values.
    const oldPrice = { priceMinor: c.priceMinor, currency: c.currency };
    Object.assign(c, next, { updatedAt: this.now() });
    this._audit("course.updated", c.id, { by: actorId, fields: Object.keys(patch),
      ...(oldPrice.priceMinor !== c.priceMinor || oldPrice.currency !== c.currency
        ? { oldPriceMinor: oldPrice.priceMinor, oldCurrency: oldPrice.currency,
            newPriceMinor: c.priceMinor, newCurrency: c.currency } : {}) });
    return this.getCourse(c.id);
  }

  publishCourse(id, { actorId, isAdmin = false } = {}) {
    this.killSwitch.assertEnabled("publishing");
    const c = this._course(id);
    this._assertOwner(c, actorId, isAdmin);
    if (c.status === "published") return { ...this.getCourse(id), duplicateDelivery: true };
    if (c.status === "archived") fail("COURSE_ARCHIVED", "an archived course cannot be re-published");
    const published = this._lessonsOf(id, { publishedOnly: true });
    if (published.length === 0)
      fail("COURSE_NOT_READY", "cannot publish a course with no published lessons");
    if (!published.some((l) => l.required))
      fail("COURSE_NOT_READY", "cannot publish: at least one required published lesson is needed (otherwise completion/certificate would be meaningless)");
    c.status = "published"; c.publishedAt = this.now(); c.updatedAt = this.now();
    this._audit("course.published", c.id, { by: actorId, publishedLessons: published.length });
    return this.getCourse(id);
  }

  archiveCourse(id, { actorId, isAdmin = false, reason = null } = {}) {
    this.killSwitch.assertEnabled("module");
    const c = this._course(id);
    this._assertOwner(c, actorId, isAdmin);
    if (c.status === "archived") return { ...this.getCourse(id), duplicateDelivery: true };
    // Archiving stops NEW enrolments; existing paid learners keep access,
    // progress and certificate rights — archiving must not strand them.
    c.status = "archived"; c.updatedAt = this.now();
    this._audit("course.archived", c.id, { by: actorId, reason });
    return this.getCourse(id);
  }

  /* ---------------- lessons ---------------- */
  addLesson(courseId, { actorId, isAdmin = false, title, position, type = "video",
                        required = true, preview = false, durationSeconds = null,
                        contentRef = null, passScorePercent = null } = {}) {
    this.killSwitch.assertEnabled("module");
    const c = this._course(courseId);
    this._assertOwner(c, actorId, isAdmin);
    if (c.status === "archived") fail("COURSE_ARCHIVED", "cannot add lessons to an archived course");
    assertEnum(type, LESSON_TYPES, "type");
    if (!Number.isSafeInteger(position) || position < 1)
      fail("VALIDATION_FAILED", "position must be a positive integer");
    if (this._lessonsOf(courseId).some((l) => l.position === position))
      fail("POSITION_TAKEN", `position ${position} already used in this course`);
    const lesson = {
      id: this.idGen("lsn"), courseId, title: assertText(title, "title", 200), position, type,
      required: Boolean(required), preview: Boolean(preview), status: "draft",
      durationSeconds: optPositiveInt(durationSeconds, "durationSeconds", 86400 * 7),
      contentRef: optText(contentRef, "contentRef", 2000),
      passScorePercent: optPercent(passScorePercent, "passScorePercent"),
      createdAt: this.now(), updatedAt: this.now(),
    };
    this.lessons.set(lesson.id, lesson);
    this._audit("lesson.added", lesson.id, { courseId, position, type, by: actorId });
    return structuredClone(lesson);
  }

  publishLesson(lessonId, { actorId, isAdmin = false } = {}) {
    this.killSwitch.assertEnabled("publishing");
    const l = this._lesson(lessonId);
    const c = this._course(l.courseId);
    this._assertOwner(c, actorId, isAdmin);
    if (l.status === "published") return { ...structuredClone(l), duplicateDelivery: true };
    if (!l.contentRef) fail("LESSON_NOT_READY", "cannot publish a lesson with no contentRef (nothing to learn from)");
    if (l.type === "quiz" && l.passScorePercent === null)
      fail("LESSON_NOT_READY", "a quiz lesson needs passScorePercent before publishing");
    if (l.required) {
      // A new required lesson after certificates exist would retroactively
      // change what those certificates mean. Refuse; add it as optional or
      // create a new course edition.
      const certs = [...this.certificates.values()].some((x) => x.courseId === c.id && x.status === "issued");
      if (certs) fail("CERTIFICATES_ISSUED",
        "cannot publish a new required lesson after certificates were issued for this course");
    }
    l.status = "published"; l.updatedAt = this.now();
    // Learners who had completed the old required set are honestly reopened.
    if (l.required) {
      for (const e of this.enrolments.values()) {
        if (e.courseId === c.id && e.status === "completed") {
          e.status = "active"; e.completedAt = null; e.updatedAt = this.now();
          this._audit("enrolment.reopened", e.id, { reason: "new required lesson published", lessonId: l.id });
        }
      }
    }
    this._audit("lesson.published", l.id, { courseId: c.id, by: actorId });
    return structuredClone(l);
  }

  unpublishLesson(lessonId, { actorId, isAdmin = false } = {}) {
    this.killSwitch.assertEnabled("module");
    const l = this._lesson(lessonId);
    const c = this._course(l.courseId);
    this._assertOwner(c, actorId, isAdmin);
    if (l.status === "draft") return { ...structuredClone(l), duplicateDelivery: true };
    const hasProgress = [...this.progress.values()].some((p) => p.lessonId === l.id);
    if (hasProgress) fail("LESSON_HAS_PROGRESS",
      "cannot unpublish a lesson learners have already completed; their progress/certificate basis must not vanish");
    l.status = "draft"; l.updatedAt = this.now();
    this._audit("lesson.unpublished", l.id, { courseId: c.id, by: actorId });
    return structuredClone(l);
  }

  /**
   * Lesson list with the paid gate applied: contentRef is present only for
   * preview lessons or a learner with active/completed enrolment (or the
   * instructor/admin). Everyone else sees metadata + locked:true.
   */
  listLessons(courseId, { learnerId = null, actorId = null, isAdmin = false, includeDrafts = false } = {}) {
    const c = this._course(courseId);
    const isOwner = isAdmin || (actorId !== null && actorId === c.instructorId);
    if (includeDrafts && !isOwner) fail("FORBIDDEN", "only the instructor/admin may list draft lessons");
    const enrolment = learnerId ? this._enrolmentOf(courseId, learnerId) : null;
    const access = isOwner || this._hasAccess(enrolment);
    return this._lessonsOf(courseId, { publishedOnly: !includeDrafts }).map((l) => {
      const unlocked = access || l.preview;
      return { ...structuredClone(l), contentRef: unlocked ? l.contentRef : null, locked: !unlocked };
    });
  }

  getLessonContent(lessonId, { learnerId = null, actorId = null, isAdmin = false } = {}) {
    const l = this._lesson(lessonId);
    const c = this._course(l.courseId);
    const isOwner = isAdmin || (actorId !== null && actorId === c.instructorId);
    if (l.status !== "published" && !isOwner) fail("LESSON_NOT_FOUND", `lesson not found: ${lessonId}`);
    if (!l.preview && !isOwner) {
      const e = learnerId ? this._enrolmentOf(c.id, learnerId) : null;
      if (!this._hasAccess(e)) {
        const status = e ? e.status : "not_enrolled";
        fail(c.priceMinor > 0 ? "PAYMENT_REQUIRED" : "ENROLMENT_REQUIRED",
          `lesson content requires an active enrolment (current: ${status})`,
          { enrolmentStatus: status, priceMinor: c.priceMinor, currency: c.currency });
      }
    }
    return { ...structuredClone(l), locked: false };
  }

  /* ---------------- enrolment + paid gate ---------------- */
  enrol(courseId, { learnerId } = {}) {
    this.killSwitch.assertEnabled("enrolment");
    const c = this._course(courseId);
    assertId(learnerId, "learnerId");
    if (learnerId === c.instructorId) fail("VALIDATION_FAILED", "the instructor cannot enrol in their own course");
    if (c.status !== "published")
      fail("COURSE_NOT_PUBLISHED", `course is ${c.status}; enrolment requires a published course`);
    const nowMs = Date.parse(this.now());
    if (c.enrolmentOpensAt && nowMs < Date.parse(c.enrolmentOpensAt))
      fail("ENROLMENT_NOT_OPEN", "enrolment has not opened yet", { opensAt: c.enrolmentOpensAt });
    if (c.enrolmentClosesAt && nowMs > Date.parse(c.enrolmentClosesAt))
      fail("ENROLMENT_CLOSED", "enrolment has closed", { closedAt: c.enrolmentClosesAt });
    const existing = this._enrolmentOf(courseId, learnerId);
    if (existing) {
      this._refreshExpiry(existing);
      if (["active", "completed", "pending_payment"].includes(existing.status))
        return { ...structuredClone(existing), duplicateDelivery: true };
      fail("ENROLMENT_BLOCKED", `existing enrolment is ${existing.status}; resolve it before re-enrolling`,
        { enrolmentId: existing.id, status: existing.status });
    }
    for (const pid of c.prerequisiteCourseIds) {
      const pre = this._enrolmentOf(pid, learnerId);
      if (!pre || pre.status !== "completed")
        fail("PREREQUISITE_NOT_MET", `prerequisite course not completed: ${pid}`, { prerequisiteCourseId: pid });
    }
    if (c.maxEnrolments !== null) {
      const taken = [...this.enrolments.values()].filter((e) => e.courseId === courseId &&
        ["pending_payment", "active", "completed", "suspended"].includes(e.status)).length;
      if (taken >= c.maxEnrolments) fail("COURSE_FULL", "course has reached maxEnrolments");
    }
    const free = c.priceMinor === 0;
    const e = {
      id: this.idGen("enr"), courseId, learnerId,
      status: free ? "active" : "pending_payment",
      priceMinorSnapshot: c.priceMinor, currencySnapshot: c.currency,
      paymentId: null, enrolledAt: free ? this.now() : null,
      expiresAt: null, completedAt: null, suspendedReason: null,
      createdAt: this.now(), updatedAt: this.now(),
    };
    if (free && c.accessDurationDays)
      e.expiresAt = new Date(Date.parse(this.now()) + c.accessDurationDays * 86400000).toISOString();
    this.enrolments.set(e.id, e);
    this._audit(free ? "enrolment.active" : "enrolment.pending_payment", e.id,
      { courseId, learnerId, priceMinor: c.priceMinor, currency: c.currency });
    return structuredClone(e);
  }

  /**
   * Activate a pending_payment enrolment. The verifier is the ONLY source of
   * truth about money: it must report succeeded + exact snapshot amount and
   * currency + matching learner/course. Anything else leaves the enrolment
   * pending and grants nothing.
   */
  async confirmPayment(enrolmentId, { paymentId, learnerId } = {}) {
    this.killSwitch.assertEnabled("enrolment");
    const e = this._enrolment(enrolmentId);
    assertId(paymentId, "paymentId");
    assertId(learnerId, "learnerId");
    if (learnerId !== e.learnerId) fail("FORBIDDEN", "payment confirmation must come from the enrolled learner");
    if (e.status === "active" || e.status === "completed") {
      if (e.paymentId === paymentId) return { ...structuredClone(e), duplicateDelivery: true };
      fail("ALREADY_PAID", "enrolment already activated with a different payment");
    }
    if (e.status !== "pending_payment")
      fail("ENROLMENT_NOT_PENDING", `enrolment is ${e.status}, not pending_payment`);
    const usedBy = this.paymentUse.get(paymentId);
    if (usedBy && usedBy !== e.id)
      fail("PAYMENT_ALREADY_USED", "this payment already activated another enrolment", { enrolmentId: usedBy });
    if (!this.paymentVerifier)
      fail("PAYMENT_VERIFIER_NOT_CONFIGURED",
        "no payment verifier is configured; refusing to grant paid access on a claim");
    let verdict;
    try {
      verdict = await this.paymentVerifier({
        paymentId, learnerId: e.learnerId, courseId: e.courseId,
        amountMinor: e.priceMinorSnapshot, currency: e.currencySnapshot,
      });
    } catch {
      fail("PAYMENT_VERIFICATION_FAILED", "payment verifier errored; enrolment stays pending_payment");
    }
    const ok = verdict && verdict.status === "succeeded" &&
      verdict.amountMinor === e.priceMinorSnapshot && verdict.currency === e.currencySnapshot &&
      (verdict.learnerId === undefined || verdict.learnerId === e.learnerId) &&
      (verdict.courseId === undefined || verdict.courseId === e.courseId);
    if (!ok) {
      this._audit("enrolment.payment_rejected", e.id, { paymentId,
        reportedStatus: verdict?.status ?? null,
        reportedAmountMinor: verdict?.amountMinor ?? null, reportedCurrency: verdict?.currency ?? null });
      fail("PAYMENT_NOT_VERIFIED",
        "payment is not a verified exact-amount success for this learner/course; no access granted",
        { reportedStatus: verdict?.status ?? null });
    }
    const c = this._course(e.courseId);
    e.status = "active"; e.paymentId = paymentId; e.enrolledAt = this.now(); e.updatedAt = this.now();
    if (c.accessDurationDays)
      e.expiresAt = new Date(Date.parse(this.now()) + c.accessDurationDays * 86400000).toISOString();
    this.paymentUse.set(paymentId, e.id);
    this._audit("enrolment.active", e.id, { courseId: e.courseId, learnerId: e.learnerId,
      paymentId, amountMinor: e.priceMinorSnapshot, currency: e.currencySnapshot });
    return structuredClone(e);
  }

  /** Refund/chargeback: suspend access and revoke any certificate. */
  handlePaymentRefunded({ paymentId, by, reason = "payment_refunded" } = {}) {
    this.killSwitch.assertEnabled("module");
    assertId(paymentId, "paymentId"); assertId(by, "by");
    const enrolmentId = this.paymentUse.get(paymentId);
    if (!enrolmentId) fail("PAYMENT_NOT_FOUND", `no enrolment was activated by payment: ${paymentId}`);
    const e = this._enrolment(enrolmentId);
    if (e.status === "suspended" && e.suspendedReason === reason)
      return { ...structuredClone(e), duplicateDelivery: true };
    e.status = "suspended"; e.suspendedReason = reason; e.updatedAt = this.now();
    const cert = this.certByEnrolment.get(e.id);
    if (cert && cert.status === "issued") {
      cert.status = "revoked"; cert.revokedAt = this.now(); cert.revokedReason = reason;
      this._audit("certificate.revoked", cert.id, { by, reason, paymentId });
    }
    this._audit("enrolment.suspended", e.id, { by, reason, paymentId });
    return structuredClone(e);
  }

  suspendEnrolment(enrolmentId, { actorId, isAdmin = false, reason } = {}) {
    this.killSwitch.assertEnabled("module");
    const e = this._enrolment(enrolmentId);
    const c = this._course(e.courseId);
    this._assertOwner(c, actorId, isAdmin);
    assertText(reason, "reason", 500);
    if (!["active", "completed"].includes(e.status))
      fail("ENROLMENT_NOT_ACTIVE", `cannot suspend an enrolment that is ${e.status}`);
    e.status = "suspended"; e.suspendedReason = reason; e.updatedAt = this.now();
    this._audit("enrolment.suspended", e.id, { by: actorId, reason });
    return structuredClone(e);
  }

  reinstateEnrolment(enrolmentId, { actorId, isAdmin = false } = {}) {
    this.killSwitch.assertEnabled("module");
    const e = this._enrolment(enrolmentId);
    const c = this._course(e.courseId);
    this._assertOwner(c, actorId, isAdmin);
    if (e.status !== "suspended") fail("ENROLMENT_NOT_SUSPENDED", `enrolment is ${e.status}`);
    if (e.suspendedReason === "payment_refunded")
      fail("PAYMENT_REFUNDED", "a refunded enrolment cannot be reinstated; the learner must pay again (new enrolment)");
    e.suspendedReason = null; e.updatedAt = this.now();
    e.status = this._isComplete(e) ? "completed" : "active";
    this._refreshExpiry(e);
    this._audit("enrolment.reinstated", e.id, { by: actorId, status: e.status });
    return structuredClone(e);
  }

  cancelEnrolment(enrolmentId, { learnerId = null, actorId = null, isAdmin = false } = {}) {
    this.killSwitch.assertEnabled("module");
    const e = this._enrolment(enrolmentId);
    const c = this._course(e.courseId);
    const self = learnerId !== null && learnerId === e.learnerId;
    if (!self && !isAdmin && actorId !== c.instructorId) fail("FORBIDDEN", "only the learner, instructor or admin may cancel");
    if (e.status === "cancelled") return { ...structuredClone(e), duplicateDelivery: true };
    if (e.paymentId) fail("ALREADY_PAID",
      "a paid enrolment cannot be silently cancelled here; refund via payments, then handlePaymentRefunded");
    e.status = "cancelled"; e.updatedAt = this.now();
    this._audit("enrolment.cancelled", e.id, { by: learnerId ?? actorId });
    return structuredClone(e);
  }

  getEnrolment(id) { return structuredClone(this._refreshExpiry(this._enrolment(id))); }
  listEnrolments({ courseId = null, learnerId = null } = {}) {
    return [...this.enrolments.values()]
      .filter((e) => (courseId === null || e.courseId === courseId) &&
                     (learnerId === null || e.learnerId === learnerId))
      .map((e) => structuredClone(this._refreshExpiry(e)));
  }

  /* ---------------- progress ---------------- */
  _isComplete(e) {
    const req = this._requiredLessons(e.courseId);
    return req.length > 0 && req.every((l) => this.progress.has(`${e.id}:${l.id}`));
  }

  getProgress(enrolmentId) {
    const e = this._refreshExpiry(this._enrolment(enrolmentId));
    const req = this._requiredLessons(e.courseId);
    const done = req.filter((l) => this.progress.has(`${e.id}:${l.id}`));
    return {
      enrolmentId: e.id, courseId: e.courseId, learnerId: e.learnerId, status: e.status,
      requiredLessons: req.length, completedRequiredLessons: done.length,
      // Exact counts are the truth; percent is derived, never stored as proof.
      percent: req.length === 0 ? 0 : Math.floor((done.length * 100) / req.length),
      completedLessonIds: [...this.progress.values()].filter((p) => p.enrolmentId === e.id).map((p) => p.lessonId),
      isComplete: this._isComplete(e),
    };
  }

  completeLesson(enrolmentId, lessonId, { learnerId, watchedSeconds = null,
                   scorePercent = null, acknowledged = false } = {}) {
    this.killSwitch.assertEnabled("progress");
    const e = this._refreshExpiry(this._enrolment(enrolmentId));
    assertId(learnerId, "learnerId");
    if (learnerId !== e.learnerId) fail("FORBIDDEN", "progress can only be recorded by the enrolled learner");
    const l = this._lesson(lessonId);
    if (l.courseId !== e.courseId) fail("VALIDATION_FAILED", "lesson does not belong to this enrolment's course");
    if (l.status !== "published") fail("LESSON_NOT_PUBLISHED", "only published lessons can be completed");
    if (!["active", "completed"].includes(e.status))
      fail("ENROLMENT_NOT_ACTIVE", `progress requires an active enrolment (current: ${e.status})`,
        { enrolmentStatus: e.status });
    const key = `${e.id}:${l.id}`;
    if (this.progress.has(key)) return { ...structuredClone(this.progress.get(key)), duplicateDelivery: true,
      progress: this.getProgress(e.id) };
    const c = this._course(e.courseId);
    if (c.sequential && l.required) {
      const earlier = this._requiredLessons(c.id).filter((x) => x.position < l.position);
      const missing = earlier.filter((x) => !this.progress.has(`${e.id}:${x.id}`));
      if (missing.length) fail("LESSON_LOCKED", "sequential course: complete earlier required lessons first",
        { missingLessonIds: missing.map((x) => x.id) });
    }
    // Evidence rules — completion is never granted on a bare click where a
    // measurable signal exists.
    let evidence;
    if (l.type === "video" && l.durationSeconds) {
      if (!Number.isSafeInteger(watchedSeconds) || watchedSeconds < 0)
        fail("EVIDENCE_REQUIRED", "watchedSeconds is required for a video lesson with a known duration");
      const needed = Math.ceil(l.durationSeconds * 0.9);
      if (watchedSeconds < needed)
        fail("INSUFFICIENT_WATCH_TIME", `watched ${watchedSeconds}s of ${l.durationSeconds}s; at least ${needed}s (90%) required`,
          { watchedSeconds, durationSeconds: l.durationSeconds, neededSeconds: needed });
      if (watchedSeconds > l.durationSeconds + 60)
        fail("VALIDATION_FAILED", "watchedSeconds exceeds the lesson duration by more than 60s");
      evidence = { kind: "watch_time", watchedSeconds, durationSeconds: l.durationSeconds };
    } else if (l.type === "quiz") {
      const score = optPercent(scorePercent, "scorePercent");
      if (score === null) fail("EVIDENCE_REQUIRED", "scorePercent is required for a quiz lesson");
      if (score < l.passScorePercent)
        fail("QUIZ_NOT_PASSED", `score ${score}% is below the pass mark ${l.passScorePercent}%`,
          { scorePercent: score, passScorePercent: l.passScorePercent });
      evidence = { kind: "quiz_score", scorePercent: score, passScorePercent: l.passScorePercent };
    } else {
      if (acknowledged !== true)
        fail("EVIDENCE_REQUIRED", "acknowledged:true is required; completion is recorded as self-reported");
      evidence = { kind: "self_reported", acknowledged: true };
    }
    const rec = { id: this.idGen("prg"), enrolmentId: e.id, lessonId: l.id,
      learnerId: e.learnerId, evidence, completedAt: this.now() };
    this.progress.set(key, rec);
    this._audit("progress.lesson_completed", rec.id, { enrolmentId: e.id, lessonId: l.id, evidenceKind: evidence.kind });
    if (e.status === "active" && this._isComplete(e)) {
      e.status = "completed"; e.completedAt = this.now(); e.updatedAt = this.now();
      this._audit("enrolment.completed", e.id, { courseId: e.courseId, learnerId: e.learnerId });
    }
    return { ...structuredClone(rec), progress: this.getProgress(e.id) };
  }

  /* ---------------- certificate ---------------- */
  issueCertificate(enrolmentId, { learnerId = null, actorId = null, isAdmin = false } = {}) {
    this.killSwitch.assertEnabled("certificates");
    const e = this._refreshExpiry(this._enrolment(enrolmentId));
    const c = this._course(e.courseId);
    const self = learnerId !== null && learnerId === e.learnerId;
    if (!self && !isAdmin && actorId !== c.instructorId)
      fail("FORBIDDEN", "only the learner, instructor or admin may request the certificate");
    if (!c.certificateEnabled) fail("CERTIFICATE_DISABLED", "this course does not offer a certificate");
    const existing = this.certByEnrolment.get(e.id);
    if (existing && existing.status === "issued")
      // The secret code is returned once, at issue. Duplicates return the
      // record without the code rather than minting a second certificate.
      return { ...this._certView(existing), code: null, duplicateDelivery: true };
    if (existing && existing.status === "revoked")
      fail("CERTIFICATE_REVOKED", "this enrolment's certificate was revoked and cannot be re-issued here",
        { reason: existing.revokedReason });
    if (e.status === "suspended")
      fail("ENROLMENT_NOT_ACTIVE", "a suspended enrolment cannot receive a certificate");
    if (!this._isComplete(e)) {
      const p = this.getProgress(e.id);
      fail("COURSE_NOT_COMPLETED",
        `certificate requires all required lessons complete (${p.completedRequiredLessons}/${p.requiredLessons})`,
        { completedRequiredLessons: p.completedRequiredLessons, requiredLessons: p.requiredLessons });
    }
    const code = `cert_${randomBytes(24).toString("hex")}`;
    const cert = {
      id: this.idGen("crt"), enrolmentId: e.id, courseId: e.courseId, learnerId: e.learnerId,
      codeHash: sha256(code), codePrefix: code.slice(0, 13), status: "issued",
      requiredLessonsAtIssue: this._requiredLessons(e.courseId).length,
      issuedAt: this.now(), revokedAt: null, revokedReason: null,
    };
    this.certificates.set(cert.id, cert);
    this.certByEnrolment.set(e.id, cert);
    this._audit("certificate.issued", cert.id, { enrolmentId: e.id, courseId: e.courseId, learnerId: e.learnerId });
    return { ...this._certView(cert), code };
  }

  _certView(cert) {
    const { codeHash, ...rest } = cert;
    return structuredClone(rest);
  }
  getCertificate(id) {
    const cert = this.certificates.get(id);
    if (!cert) fail("CERTIFICATE_NOT_FOUND", `certificate not found: ${id}`);
    return this._certView(cert);
  }
  /** Public verification: valid only for an issued, unrevoked certificate. */
  verifyCertificate(code) {
    if (typeof code !== "string" || !code) fail("VALIDATION_FAILED", "code is required");
    const hash = sha256(code);
    // SEC-31: constant-time hash comparison, never === on secrets.
    const wanted = Buffer.from(hash, "hex");
    const cert = [...this.certificates.values()].find((x) => {
      if (typeof x.codeHash !== "string") return false;
      const stored = Buffer.from(x.codeHash, "hex");
      return stored.length === wanted.length && timingSafeEqual(stored, wanted);
    });
    if (!cert) return { valid: false, status: "not_found" };
    return { valid: cert.status === "issued", status: cert.status,
      certificateId: cert.id, courseId: cert.courseId, learnerId: cert.learnerId,
      issuedAt: cert.issuedAt, revokedAt: cert.revokedAt, revokedReason: cert.revokedReason };
  }
  revokeCertificate(id, { actorId, isAdmin = false, reason } = {}) {
    this.killSwitch.assertEnabled("module");
    const cert = this.certificates.get(id);
    if (!cert) fail("CERTIFICATE_NOT_FOUND", `certificate not found: ${id}`);
    const c = this._course(cert.courseId);
    this._assertOwner(c, actorId, isAdmin);
    assertText(reason, "reason", 500);
    if (cert.status === "revoked") return { ...this._certView(cert), duplicateDelivery: true };
    cert.status = "revoked"; cert.revokedAt = this.now(); cert.revokedReason = reason;
    this._audit("certificate.revoked", cert.id, { by: actorId, reason });
    return this._certView(cert);
  }

  /* ---------------- reporting ---------------- */
  summary() {
    const by = (items, key) => items.reduce((m, x) => ((m[x[key]] = (m[x[key]] ?? 0) + 1), m), {});
    // Revenue counts ONLY enrolments activated by a verified payment and not
    // since refunded/suspended-for-refund, per currency, from snapshots.
    const revenueByCurrency = {};
    for (const e of this.enrolments.values()) {
      if (e.paymentId && e.suspendedReason !== "payment_refunded" && e.status !== "cancelled")
        revenueByCurrency[e.currencySnapshot] =
          (revenueByCurrency[e.currencySnapshot] ?? 0) + e.priceMinorSnapshot;
    }
    return {
      source: "recorded_enrolments_only",
      courses: by([...this.courses.values()], "status"),
      enrolments: by([...this.enrolments.values()].map((e) => this._refreshExpiry(e)), "status"),
      certificates: by([...this.certificates.values()], "status"),
      verifiedRevenueMinorByCurrency: revenueByCurrency,
    };
  }
}
export { CoursesError };
