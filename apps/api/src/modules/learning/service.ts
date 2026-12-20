/**
 * Learning service — courses, lessons, enrollment, progress, quizzes,
 * certificates, learning paths, reviews, spaced repetition, leaderboard.
 *
 * Rules that are enforced here on the server (never left to the UI):
 * - tenant isolation: another tenant's record reads as NOT_FOUND;
 * - role + ownership checks on every write;
 * - state machines from state-machines.ts, publish/completion gates;
 * - priced courses need a verified entitlement from the payments side —
 *   this module never declares anything "paid" by itself;
 * - quiz answers/explanations never leave the server before an attempt,
 *   and every question carries provenance (`source`);
 * - certificates only after real completion (all lessons + passing quiz);
 * - idempotency keys on enroll / attempt / certificate issue;
 * - every write appends an audit/outbox event (drainEvents for the relay).
 */

import { createHash, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";

import { LearningError, forbidden, notFound, validation } from "./errors.ts";
import {
  clone,
  createInMemoryRepository,
  getTenant,
  insert,
  listTenant,
  saveVersioned,
  type LearningRepository,
} from "./repository.ts";
import { gradeSrsCard as sm2, nextStreak, rankLearners, SRS_INITIAL, type RankedLearner } from "./srs.ts";
import {
  assertTransition,
  CERTIFICATE_TRANSITIONS,
  COURSE_TRANSITIONS,
  ENROLLMENT_TRANSITIONS,
  PATH_TRANSITIONS,
  QUIZ_TRANSITIONS,
} from "./state-machines.ts";
import type {
  Actor,
  Certificate,
  Course,
  CourseLevel,
  CourseReview,
  CourseStatus,
  Enrollment,
  LearningEvent,
  LearningOptions,
  LearningPath,
  Lesson,
  LessonKind,
  Page,
  PublicQuiz,
  Quiz,
  QuizAttempt,
  QuizQuestion,
  Role,
  SrsCard,
} from "./types.ts";
import {
  addDays,
  optionalText,
  paginate,
  parsePagination,
  percentOf,
  requireBoolean,
  requireCurrency,
  requireDate,
  requireEnum,
  requireIdempotencyKey,
  requireIdList,
  requireIntInRange,
  requirePercent,
  requirePriceMinor,
  requireSlug,
  requireText,
} from "./validation.ts";

export const XP_PER_LESSON = 10;
export const XP_PER_QUIZ_PASS = 50;

/** Permission → roles. The route table and any RBAC seed use this one map. */
export const LEARNING_PERMISSIONS: Record<string, readonly Role[]> = {
  "learning.course.create": ["teacher", "institution_admin"],
  "learning.course.update": ["teacher", "institution_admin"],
  "learning.course.transition": ["teacher", "institution_admin", "ops"],
  "learning.course.read": ["learner", "teacher", "institution_admin", "ops", "guardian"],
  "learning.lesson.write": ["teacher", "institution_admin"],
  "learning.enroll": ["learner", "teacher", "institution_admin"],
  "learning.progress.write": ["learner", "teacher", "institution_admin"],
  "learning.quiz.write": ["teacher", "institution_admin"],
  "learning.quiz.attempt": ["learner", "teacher", "institution_admin"],
  "learning.certificate.issue": ["learner", "teacher", "institution_admin"],
  "learning.certificate.revoke": ["institution_admin", "ops"],
  "learning.path.write": ["teacher", "institution_admin"],
  "learning.review.write": ["learner", "teacher", "institution_admin"],
  "learning.srs.write": ["learner", "teacher", "institution_admin"],
  "learning.leaderboard.read": ["learner", "teacher", "institution_admin", "ops"],
};

const ALL_ROLES: readonly Role[] = ["learner", "teacher", "institution_admin", "ops", "guardian"];
const LEVELS: readonly CourseLevel[] = ["beginner", "intermediate", "advanced", "all"];
const LESSON_KINDS: readonly LessonKind[] = ["video", "text", "audio", "exercise", "live_recording"];

export interface ProgressView {
  enrollmentId: string;
  courseId: string;
  status: Enrollment["status"];
  totalLessons: number;
  completedLessons: number;
  percent: number;
  xp: number;
  streakDays: number;
  bestQuizPercent: number | null;
  quizPassed: boolean;
  nextLessonId: string | null;
}

export type LessonView = Lesson & { locked: boolean; completed: boolean };

export class LearningService {
  private readonly repo: LearningRepository;
  private readonly enabled: boolean;
  private readonly entitlements: LearningOptions["entitlements"];
  private readonly now: () => Date;
  private readonly idGen: () => string;

  constructor(repo: LearningRepository = createInMemoryRepository(), options: LearningOptions = {}) {
    this.repo = repo;
    this.enabled = options.enabled ?? true;
    this.entitlements = options.entitlements;
    this.now = options.now ?? (() => new Date());
    this.idGen = options.idGen ?? (() => randomUUID());
  }

  health(): { module: string; enabled: boolean } {
    return { module: "learning", enabled: this.enabled };
  }

  // ------------------------------------------------------------- internals

  private assertEnabled(): void {
    if (!this.enabled) throw new LearningError("MODULE_DISABLED");
  }

  private assertActor(actor: Actor): void {
    if (!actor || typeof actor.accountId !== "string" || actor.accountId.trim() === "") {
      throw new LearningError("UNAUTHENTICATED");
    }
    if (typeof actor.tenantId !== "string" || actor.tenantId.trim() === "") {
      throw validation("tenantId is required.", "tenantId");
    }
    if (!Array.isArray(actor.roles) || actor.roles.some((r) => !ALL_ROLES.includes(r))) {
      throw validation("roles contains an unknown role.", "roles");
    }
  }

  private requirePermission(actor: Actor, permission: string): void {
    this.assertEnabled();
    this.assertActor(actor);
    const allowed = LEARNING_PERMISSIONS[permission] ?? [];
    if (!actor.roles.some((r) => allowed.includes(r))) throw forbidden();
  }

  private isStaff(actor: Actor): boolean {
    return actor.roles.includes("institution_admin") || actor.roles.includes("ops");
  }

  private nowIso(): string {
    return this.now().toISOString();
  }

  private todayUtc(): string {
    return this.nowIso().slice(0, 10);
  }

  /** Learner-local dates may be one day ahead of UTC; more is a bad clock. */
  private assertSaneDate(date: string, field: string): void {
    if (date > addDays(this.todayUtc(), 1)) {
      throw validation(`${field} cannot be in the future.`, field);
    }
  }

  private emit(actor: Actor, action: string, entity: string, entityId: string, summary: string): void {
    const event: LearningEvent = {
      seq: this.repo.nextEventSeq,
      tenantId: actor.tenantId,
      actorId: actor.accountId,
      action,
      entity,
      entityId,
      summary,
      at: this.nowIso(),
    };
    this.repo.nextEventSeq += 1;
    this.repo.events.push(event);
  }

  /** Audit/outbox relay: returns queued events and clears the queue. */
  drainEvents(): LearningEvent[] {
    const events = clone(this.repo.events);
    this.repo.events = [];
    return events;
  }

  peekEvents(): LearningEvent[] {
    return clone(this.repo.events);
  }

  private async withIdempotency<T>(
    actor: Actor,
    operation: string,
    key: string | undefined,
    fingerprint: unknown,
    run: () => Promise<T>,
  ): Promise<T> {
    if (key === undefined) return run();
    const checkedKey = requireIdempotencyKey(key);
    const storeKey = `${actor.tenantId}:${actor.accountId}:${operation}:${checkedKey}`;
    const fp = JSON.stringify(fingerprint);
    const existing = this.repo.idempotency.get(storeKey);
    if (existing) {
      if (existing.fingerprint !== fp) {
        throw new LearningError(
          "CONFLICT",
          "This idempotency key was already used for a different request.",
          "idempotencyKey",
        );
      }
      return JSON.parse(existing.resultJson) as T;
    }
    const result = await run();
    this.repo.idempotency.set(storeKey, { fingerprint: fp, resultJson: JSON.stringify(result) });
    return result;
  }

  private base(actor: Actor): { id: string; tenantId: string; versionNo: number; createdAt: string; updatedAt: string; createdBy: string } {
    const at = this.nowIso();
    return {
      id: this.idGen(),
      tenantId: actor.tenantId,
      versionNo: 1,
      createdAt: at,
      updatedAt: at,
      createdBy: actor.accountId,
    };
  }

  private courseOr404(actor: Actor, courseId: string): Course {
    const course = getTenant(this.repo.courses, actor.tenantId, courseId);
    if (!course) throw notFound("Course");
    return course;
  }

  private assertCanManageCourse(actor: Actor, course: Course): void {
    if (this.isStaff(actor)) return;
    if (actor.roles.includes("teacher") && course.ownerId === actor.accountId) return;
    throw forbidden("Only the course owner or an institution admin can change this course.");
  }

  private assertCourseVisible(actor: Actor, course: Course): void {
    if (course.status === "published") return;
    if (this.isStaff(actor) || course.ownerId === actor.accountId) return;
    throw notFound("Course"); // unpublished work is invisible, not "forbidden"
  }

  private activeLessons(tenantId: string, courseId: string): Lesson[] {
    return listTenant(this.repo.lessons, tenantId, (l) => l.courseId === courseId && l.status === "active")
      .sort((a, b) => a.position - b.position || a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id));
  }

  private enrollmentFor(tenantId: string, learnerId: string, courseId: string): Enrollment | null {
    const rows = listTenant(
      this.repo.enrollments,
      tenantId,
      (e) => e.learnerId === learnerId && e.courseId === courseId,
    );
    return rows[0] ?? null;
  }

  private enrollmentOr404(actor: Actor, enrollmentId: string): Enrollment {
    const enrollment = getTenant(this.repo.enrollments, actor.tenantId, enrollmentId);
    if (!enrollment) throw notFound("Enrollment");
    if (enrollment.learnerId !== actor.accountId && !this.isStaff(actor)) {
      throw notFound("Enrollment"); // another learner's record does not exist for you
    }
    return enrollment;
  }

  /** Auto-completion: every active lesson done AND (no published quiz OR passed). */
  private maybeComplete(actor: Actor, enrollment: Enrollment): Enrollment {
    if (enrollment.status !== "active") return enrollment;
    const lessons = this.activeLessons(actor.tenantId, enrollment.courseId);
    if (lessons.length === 0) return enrollment;
    const allDone = lessons.every((l) => enrollment.completedLessonIds.includes(l.id));
    if (!allDone) return enrollment;
    const hasPublishedQuiz = listTenant(
      this.repo.quizzes,
      actor.tenantId,
      (q) => q.courseId === enrollment.courseId && q.status === "published",
    ).length > 0;
    if (hasPublishedQuiz && !enrollment.quizPassed) return enrollment;
    assertTransition(ENROLLMENT_TRANSITIONS, enrollment.status, "completed", "Enrollment");
    enrollment.status = "completed";
    enrollment.completedAt = this.nowIso();
    const saved = saveVersioned(this.repo.enrollments, enrollment, enrollment.versionNo, this.nowIso());
    this.emit(actor, "enrollment.completed", "enrollment", saved.id, `Course ${saved.courseId} completed`);
    return saved;
  }

  private progressView(actor: Actor, enrollment: Enrollment): ProgressView {
    const lessons = this.activeLessons(actor.tenantId, enrollment.courseId);
    const completed = lessons.filter((l) => enrollment.completedLessonIds.includes(l.id)).length;
    const next = lessons.find((l) => !enrollment.completedLessonIds.includes(l.id));
    return {
      enrollmentId: enrollment.id,
      courseId: enrollment.courseId,
      status: enrollment.status,
      totalLessons: lessons.length,
      completedLessons: completed,
      percent: percentOf(completed, lessons.length),
      xp: enrollment.xp,
      streakDays: enrollment.streakDays,
      bestQuizPercent: enrollment.bestQuizPercent,
      quizPassed: enrollment.quizPassed,
      nextLessonId: next ? next.id : null,
    };
  }

  // ---------------------------------------------------------------- courses

  async createCourse(actor: Actor, input: Record<string, unknown>): Promise<Course> {
    this.requirePermission(actor, "learning.course.create");
    const slug = requireSlug(input.slug);
    const clash = listTenant(this.repo.courses, actor.tenantId, (c) => c.slug === slug && c.status !== "archived");
    if (clash.length > 0) throw new LearningError("CONFLICT", "A course with this slug already exists.", "slug");
    const prerequisites = requireIdList(input.prerequisiteCourseIds, "prerequisiteCourseIds", 20);
    for (const id of prerequisites) this.courseOr404(actor, id);
    const course: Course = {
      ...this.base(actor),
      status: "draft",
      slug,
      titleBn: requireText(input.titleBn, "titleBn", 200),
      titleEn: requireText(input.titleEn, "titleEn", 200),
      descriptionBn: optionalText(input.descriptionBn, "descriptionBn", 5000),
      descriptionEn: optionalText(input.descriptionEn, "descriptionEn", 5000),
      level: input.level === undefined ? "all" : requireEnum(input.level, "level", LEVELS),
      priceMinor: input.priceMinor === undefined ? 0 : requirePriceMinor(input.priceMinor),
      currency: input.currency === undefined ? "BDT" : requireCurrency(input.currency),
      sequential: input.sequential === undefined ? true : requireBoolean(input.sequential, "sequential"),
      passPercent: input.passPercent === undefined ? 60 : requirePercent(input.passPercent, "passPercent"),
      prerequisiteCourseIds: prerequisites,
      ownerId: actor.accountId,
    };
    const saved = insert(this.repo.courses, course);
    this.emit(actor, "course.created", "course", saved.id, `Course "${saved.slug}" created as draft`);
    return saved;
  }

  async updateCourse(actor: Actor, courseId: string, input: Record<string, unknown>): Promise<Course> {
    this.requirePermission(actor, "learning.course.update");
    const course = this.courseOr404(actor, courseId);
    this.assertCanManageCourse(actor, course);
    if (course.status === "archived") {
      throw new LearningError("INVALID_TRANSITION", "An archived course cannot be edited.", "status");
    }
    const expected = requireIntInRange(input.expectedVersionNo, "expectedVersionNo", 1, Number.MAX_SAFE_INTEGER);
    if (input.titleBn !== undefined) course.titleBn = requireText(input.titleBn, "titleBn", 200);
    if (input.titleEn !== undefined) course.titleEn = requireText(input.titleEn, "titleEn", 200);
    if (input.descriptionBn !== undefined) course.descriptionBn = optionalText(input.descriptionBn, "descriptionBn", 5000);
    if (input.descriptionEn !== undefined) course.descriptionEn = optionalText(input.descriptionEn, "descriptionEn", 5000);
    if (input.level !== undefined) course.level = requireEnum(input.level, "level", LEVELS);
    if (input.priceMinor !== undefined) course.priceMinor = requirePriceMinor(input.priceMinor);
    if (input.currency !== undefined) course.currency = requireCurrency(input.currency);
    if (input.sequential !== undefined) course.sequential = requireBoolean(input.sequential, "sequential");
    if (input.passPercent !== undefined) course.passPercent = requirePercent(input.passPercent, "passPercent");
    if (input.prerequisiteCourseIds !== undefined) {
      const prerequisites = requireIdList(input.prerequisiteCourseIds, "prerequisiteCourseIds", 20);
      if (prerequisites.includes(course.id)) {
        throw validation("A course cannot be its own prerequisite.", "prerequisiteCourseIds");
      }
      for (const id of prerequisites) this.courseOr404(actor, id);
      course.prerequisiteCourseIds = prerequisites;
    }
    const saved = saveVersioned(this.repo.courses, course, expected, this.nowIso());
    this.emit(actor, "course.updated", "course", saved.id, `Course "${saved.slug}" updated to version ${saved.versionNo}`);
    return saved;
  }

  async transitionCourse(actor: Actor, courseId: string, to: CourseStatus): Promise<Course> {
    this.requirePermission(actor, "learning.course.transition");
    const course = this.courseOr404(actor, courseId);
    this.assertCanManageCourse(actor, course);
    assertTransition(COURSE_TRANSITIONS, course.status, to, "Course");
    if (to === "published" && course.status !== "published") {
      // Publish gate: real content behind the "published" claim.
      if (this.activeLessons(actor.tenantId, course.id).length === 0) {
        throw validation("A course needs at least one active lesson before it can be published.", "lessons");
      }
      for (const id of course.prerequisiteCourseIds) {
        const pre = this.courseOr404(actor, id);
        if (pre.status !== "published") {
          throw validation("Every prerequisite course must be published first.", "prerequisiteCourseIds");
        }
      }
    }
    course.status = to;
    const saved = saveVersioned(this.repo.courses, course, course.versionNo, this.nowIso());
    this.emit(actor, `course.${to}`, "course", saved.id, `Course "${saved.slug}" is now ${to}`);
    return saved;
  }

  async getCourse(actor: Actor, idOrSlug: string): Promise<Course> {
    this.requirePermission(actor, "learning.course.read");
    const byId = getTenant(this.repo.courses, actor.tenantId, idOrSlug);
    const course =
      byId ??
      listTenant(this.repo.courses, actor.tenantId, (c) => c.slug === idOrSlug && c.status !== "archived")[0] ??
      null;
    if (!course) throw notFound("Course");
    this.assertCourseVisible(actor, course);
    return course;
  }

  async listCourses(
    actor: Actor,
    query: Record<string, unknown> = {},
  ): Promise<Page<Course>> {
    this.requirePermission(actor, "learning.course.read");
    const page = parsePagination(query);
    const status = query.status === undefined ? undefined : requireEnum(query.status, "status", ["draft", "in_review", "published", "archived"] as const);
    const level = query.level === undefined ? undefined : requireEnum(query.level, "level", LEVELS);
    const search = typeof query.q === "string" ? query.q.trim().toLowerCase() : "";
    let rows = listTenant(this.repo.courses, actor.tenantId, (c) => c.status !== "archived");
    // Learners/guardians only ever see published; teachers see their own drafts.
    rows = rows.filter(
      (c) => c.status === "published" || this.isStaff(actor) || c.ownerId === actor.accountId,
    );
    if (status) rows = rows.filter((c) => c.status === status);
    if (level) rows = rows.filter((c) => c.level === level || c.level === "all");
    if (search) {
      rows = rows.filter(
        (c) =>
          c.titleEn.toLowerCase().includes(search) ||
          c.titleBn.includes(search) ||
          c.slug.includes(search),
      );
    }
    rows.sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id));
    return paginate(rows, page);
  }

  // ---------------------------------------------------------------- lessons

  async addLesson(actor: Actor, courseId: string, input: Record<string, unknown>): Promise<Lesson> {
    this.requirePermission(actor, "learning.lesson.write");
    const course = this.courseOr404(actor, courseId);
    this.assertCanManageCourse(actor, course);
    if (course.status === "archived") {
      throw new LearningError("INVALID_TRANSITION", "Lessons cannot be added to an archived course.", "status");
    }
    const slug = requireSlug(input.slug);
    const existing = this.activeLessons(actor.tenantId, courseId);
    if (existing.some((l) => l.slug === slug)) {
      throw new LearningError("CONFLICT", "A lesson with this slug already exists in the course.", "slug");
    }
    const position =
      input.position === undefined
        ? existing.length + 1
        : requireIntInRange(input.position, "position", 1, 10000);
    if (existing.some((l) => l.position === position)) {
      throw new LearningError("CONFLICT", "Another lesson already has this position.", "position");
    }
    const lesson: Lesson = {
      ...this.base(actor),
      status: "active",
      courseId,
      slug,
      titleBn: requireText(input.titleBn, "titleBn", 200),
      titleEn: requireText(input.titleEn, "titleEn", 200),
      kind: input.kind === undefined ? "text" : requireEnum(input.kind, "kind", LESSON_KINDS),
      position,
      durationSec: input.durationSec === undefined ? 0 : requireIntInRange(input.durationSec, "durationSec", 0, 86400),
      freePreview: input.freePreview === undefined ? false : requireBoolean(input.freePreview, "freePreview"),
      contentRef:
        input.contentRef === undefined || input.contentRef === null
          ? null
          : requireText(input.contentRef, "contentRef", 500),
    };
    const saved = insert(this.repo.lessons, lesson);
    this.emit(actor, "lesson.created", "lesson", saved.id, `Lesson "${saved.slug}" added to course ${courseId}`);
    return saved;
  }

  async archiveLesson(actor: Actor, lessonId: string): Promise<Lesson> {
    this.requirePermission(actor, "learning.lesson.write");
    const lesson = getTenant(this.repo.lessons, actor.tenantId, lessonId);
    if (!lesson) throw notFound("Lesson");
    this.assertCanManageCourse(actor, this.courseOr404(actor, lesson.courseId));
    lesson.status = "archived"; // soft delete: history and progress stay intact
    const saved = saveVersioned(this.repo.lessons, lesson, lesson.versionNo, this.nowIso());
    this.emit(actor, "lesson.archived", "lesson", saved.id, `Lesson "${saved.slug}" archived`);
    return saved;
  }

  async listLessons(actor: Actor, courseId: string): Promise<LessonView[]> {
    this.requirePermission(actor, "learning.course.read");
    const course = this.courseOr404(actor, courseId);
    this.assertCourseVisible(actor, course);
    const enrollment = this.enrollmentFor(actor.tenantId, actor.accountId, courseId);
    const staff = this.isStaff(actor) || course.ownerId === actor.accountId;
    const hasAccess = staff || (enrollment !== null && enrollment.status !== "dropped");
    return this.activeLessons(actor.tenantId, courseId).map((lesson) => {
      const locked = !hasAccess && !lesson.freePreview;
      return {
        ...lesson,
        contentRef: locked ? null : lesson.contentRef,
        locked,
        completed: enrollment?.completedLessonIds.includes(lesson.id) ?? false,
      };
    });
  }

  // ------------------------------------------------------------- enrollment

  async enroll(
    actor: Actor,
    courseId: string,
    input: { idempotencyKey?: string } = {},
  ): Promise<Enrollment> {
    this.requirePermission(actor, "learning.enroll");
    return this.withIdempotency(actor, "enroll", input.idempotencyKey, { courseId }, async () => {
      const course = this.courseOr404(actor, courseId);
      if (course.status !== "published") throw notFound("Course");
      const existing = this.enrollmentFor(actor.tenantId, actor.accountId, courseId);
      if (existing && existing.status !== "dropped") return existing;
      for (const preId of course.prerequisiteCourseIds) {
        const pre = this.enrollmentFor(actor.tenantId, actor.accountId, preId);
        if (!pre || pre.status !== "completed") {
          throw new LearningError(
            "PREREQUISITE_NOT_MET",
            "Complete the prerequisite course before enrolling in this one.",
            "prerequisiteCourseIds",
          );
        }
      }
      if (course.priceMinor > 0) {
        const entitled = this.entitlements
          ? await this.entitlements.hasAccess(actor.tenantId, actor.accountId, courseId)
          : false;
        if (!entitled) throw new LearningError("PAYMENT_REQUIRED");
      }
      if (existing) {
        // Reactivate the dropped row so progress/history are one record.
        assertTransition(ENROLLMENT_TRANSITIONS, existing.status, "active", "Enrollment");
        existing.status = "active";
        const saved = saveVersioned(this.repo.enrollments, existing, existing.versionNo, this.nowIso());
        this.emit(actor, "enrollment.reactivated", "enrollment", saved.id, `Re-enrolled in course ${courseId}`);
        return saved;
      }
      const enrollment: Enrollment = {
        ...this.base(actor),
        status: "active",
        courseId,
        learnerId: actor.accountId,
        completedLessonIds: [],
        xp: 0,
        streakDays: 0,
        lastActivityDate: null,
        bestQuizPercent: null,
        quizPassed: false,
        completedAt: null,
      };
      const saved = insert(this.repo.enrollments, enrollment);
      this.emit(actor, "enrollment.created", "enrollment", saved.id, `Enrolled in course ${courseId}`);
      return saved;
    });
  }

  async dropEnrollment(actor: Actor, enrollmentId: string): Promise<Enrollment> {
    this.requirePermission(actor, "learning.enroll");
    const enrollment = this.enrollmentOr404(actor, enrollmentId);
    if (enrollment.learnerId !== actor.accountId) throw forbidden("Only the learner can drop their enrollment.");
    assertTransition(ENROLLMENT_TRANSITIONS, enrollment.status, "dropped", "Enrollment");
    enrollment.status = "dropped";
    const saved = saveVersioned(this.repo.enrollments, enrollment, enrollment.versionNo, this.nowIso());
    this.emit(actor, "enrollment.dropped", "enrollment", saved.id, `Dropped course ${saved.courseId}`);
    return saved;
  }

  async myEnrollments(actor: Actor, query: Record<string, unknown> = {}): Promise<Page<Enrollment>> {
    this.requirePermission(actor, "learning.course.read");
    const page = parsePagination(query);
    const rows = listTenant(this.repo.enrollments, actor.tenantId, (e) => e.learnerId === actor.accountId)
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id));
    return paginate(rows, page);
  }

  async getProgress(actor: Actor, enrollmentId: string): Promise<ProgressView> {
    this.requirePermission(actor, "learning.course.read");
    return this.progressView(actor, this.enrollmentOr404(actor, enrollmentId));
  }

  async completeLesson(
    actor: Actor,
    enrollmentId: string,
    lessonId: string,
    input: { activityDate?: string } = {},
  ): Promise<ProgressView> {
    this.requirePermission(actor, "learning.progress.write");
    let enrollment = this.enrollmentOr404(actor, enrollmentId);
    if (enrollment.learnerId !== actor.accountId) throw forbidden("Only the learner can record their own progress.");
    if (enrollment.status === "dropped") {
      throw new LearningError("INVALID_TRANSITION", "A dropped enrollment cannot record progress.", "status");
    }
    const lesson = getTenant(this.repo.lessons, actor.tenantId, lessonId);
    if (!lesson || lesson.courseId !== enrollment.courseId || lesson.status !== "active") {
      throw notFound("Lesson");
    }
    const activityDate = input.activityDate === undefined ? this.todayUtc() : requireDate(input.activityDate, "activityDate");
    this.assertSaneDate(activityDate, "activityDate");
    if (enrollment.completedLessonIds.includes(lessonId)) {
      return this.progressView(actor, enrollment); // idempotent: no double XP
    }
    const course = this.courseOr404(actor, enrollment.courseId);
    if (course.sequential) {
      const earlier = this.activeLessons(actor.tenantId, course.id).filter((l) => l.position < lesson.position);
      if (!earlier.every((l) => enrollment.completedLessonIds.includes(l.id))) {
        throw new LearningError(
          "PREREQUISITE_NOT_MET",
          "Finish the earlier lessons first; this course is sequential.",
          "lessonId",
        );
      }
    }
    enrollment.completedLessonIds = [...enrollment.completedLessonIds, lessonId];
    enrollment.xp += XP_PER_LESSON;
    enrollment.streakDays = nextStreak(enrollment.lastActivityDate, enrollment.streakDays, activityDate);
    if (enrollment.lastActivityDate === null || activityDate > enrollment.lastActivityDate) {
      enrollment.lastActivityDate = activityDate;
    }
    enrollment = saveVersioned(this.repo.enrollments, enrollment, enrollment.versionNo, this.nowIso());
    this.emit(actor, "lesson.completed", "enrollment", enrollment.id, `Lesson ${lessonId} completed (+${XP_PER_LESSON} XP)`);
    enrollment = this.maybeComplete(actor, enrollment);
    return this.progressView(actor, enrollment);
  }

  // ------------------------------------------------------------------ quizzes

  async createQuiz(actor: Actor, courseId: string, input: Record<string, unknown>): Promise<Quiz> {
    this.requirePermission(actor, "learning.quiz.write");
    const course = this.courseOr404(actor, courseId);
    this.assertCanManageCourse(actor, course);
    if (!Array.isArray(input.questions) || input.questions.length < 1 || input.questions.length > 200) {
      throw validation("questions must contain 1–200 questions.", "questions");
    }
    const questions: QuizQuestion[] = input.questions.map((raw, index) => {
      const q = (raw ?? {}) as Record<string, unknown>;
      if (!Array.isArray(q.options) || q.options.length < 2 || q.options.length > 6) {
        throw validation(`questions[${index}].options must contain 2–6 options.`, "questions");
      }
      const options = q.options.map((o) => requireText(o, "options", 500));
      if (new Set(options).size !== options.length) {
        throw validation(`questions[${index}].options contains duplicates.`, "questions");
      }
      return {
        id: this.idGen(),
        promptBn: requireText(q.promptBn, "promptBn", 2000),
        promptEn: requireText(q.promptEn, "promptEn", 2000),
        options,
        correctIndex: requireIntInRange(q.correctIndex, "correctIndex", 0, options.length - 1),
        explanationBn: requireText(q.explanationBn, "explanationBn", 5000),
        explanationEn: requireText(q.explanationEn, "explanationEn", 5000),
        source: requireText(q.source, "source", 500),
      };
    });
    const quiz: Quiz = {
      ...this.base(actor),
      status: "draft",
      courseId,
      titleBn: requireText(input.titleBn, "titleBn", 200),
      titleEn: requireText(input.titleEn, "titleEn", 200),
      passPercent: input.passPercent === undefined ? course.passPercent : requirePercent(input.passPercent, "passPercent"),
      maxAttempts: input.maxAttempts === undefined ? 3 : requireIntInRange(input.maxAttempts, "maxAttempts", 1, 100),
      questions,
    };
    const saved = insert(this.repo.quizzes, quiz);
    this.emit(actor, "quiz.created", "quiz", saved.id, `Quiz with ${questions.length} questions created for course ${courseId}`);
    return saved;
  }

  async transitionQuiz(actor: Actor, quizId: string, to: Quiz["status"]): Promise<Quiz> {
    this.requirePermission(actor, "learning.quiz.write");
    const quiz = getTenant(this.repo.quizzes, actor.tenantId, quizId);
    if (!quiz) throw notFound("Quiz");
    this.assertCanManageCourse(actor, this.courseOr404(actor, quiz.courseId));
    assertTransition(QUIZ_TRANSITIONS, quiz.status, to, "Quiz");
    quiz.status = to;
    const saved = saveVersioned(this.repo.quizzes, quiz, quiz.versionNo, this.nowIso());
    this.emit(actor, `quiz.${to}`, "quiz", saved.id, `Quiz is now ${to}`);
    return saved;
  }

  /** Learner-facing quiz: answers and explanations are stripped. */
  async getQuiz(actor: Actor, quizId: string): Promise<PublicQuiz> {
    this.requirePermission(actor, "learning.course.read");
    const quiz = getTenant(this.repo.quizzes, actor.tenantId, quizId);
    if (!quiz) throw notFound("Quiz");
    const course = this.courseOr404(actor, quiz.courseId);
    const staff = this.isStaff(actor) || course.ownerId === actor.accountId;
    if (quiz.status !== "published" && !staff) throw notFound("Quiz");
    const { questions, ...rest } = quiz;
    return {
      ...rest,
      questions: questions.map(({ correctIndex: _c, explanationBn: _b, explanationEn: _e, ...q }) => q),
    };
  }

  async submitAttempt(
    actor: Actor,
    quizId: string,
    input: { answers: unknown; idempotencyKey?: string },
  ): Promise<{
    attempt: QuizAttempt;
    explanations: Array<{ questionId: string; correctIndex: number; explanationBn: string; explanationEn: string }>;
    progress: ProgressView;
  }> {
    this.requirePermission(actor, "learning.quiz.attempt");
    return this.withIdempotency(actor, "quiz-attempt", input.idempotencyKey, { quizId, answers: input.answers }, async () => {
      const quiz = getTenant(this.repo.quizzes, actor.tenantId, quizId);
      if (!quiz || quiz.status !== "published") throw notFound("Quiz");
      let enrollment = this.enrollmentFor(actor.tenantId, actor.accountId, quiz.courseId);
      if (!enrollment || enrollment.status === "dropped") {
        throw forbidden("Enroll in the course before attempting its quiz.");
      }
      const prior = listTenant(
        this.repo.attempts,
        actor.tenantId,
        (a) => a.quizId === quizId && a.learnerId === actor.accountId,
      );
      if (prior.length >= quiz.maxAttempts) throw new LearningError("ATTEMPT_LIMIT");
      if (!Array.isArray(input.answers) || input.answers.length !== quiz.questions.length) {
        throw validation(`answers must contain exactly ${quiz.questions.length} entries.`, "answers");
      }
      const answers = input.answers.map((a, i) =>
        requireIntInRange(a, "answers", 0, quiz.questions[i].options.length - 1),
      );
      const correctCount = quiz.questions.filter((q, i) => answers[i] === q.correctIndex).length;
      const scorePercent = percentOf(correctCount, quiz.questions.length);
      const passed = scorePercent >= quiz.passPercent;
      const attempt: QuizAttempt = {
        ...this.base(actor),
        status: "scored",
        quizId,
        courseId: quiz.courseId,
        enrollmentId: enrollment.id,
        learnerId: actor.accountId,
        answers,
        correctCount,
        scorePercent,
        passed,
      };
      const savedAttempt = insert(this.repo.attempts, attempt);
      const firstPass = passed && !enrollment.quizPassed;
      enrollment.bestQuizPercent = Math.max(enrollment.bestQuizPercent ?? 0, scorePercent);
      if (passed) enrollment.quizPassed = true;
      if (firstPass) enrollment.xp += XP_PER_QUIZ_PASS; // XP once, not per retry
      enrollment = saveVersioned(this.repo.enrollments, enrollment, enrollment.versionNo, this.nowIso());
      this.emit(
        actor,
        "quiz.attempted",
        "quiz_attempt",
        savedAttempt.id,
        `Quiz ${quizId} scored ${scorePercent}% (${passed ? "passed" : "not passed"})`,
      );
      enrollment = this.maybeComplete(actor, enrollment);
      return {
        attempt: savedAttempt,
        explanations: quiz.questions.map((q) => ({
          questionId: q.id,
          correctIndex: q.correctIndex,
          explanationBn: q.explanationBn,
          explanationEn: q.explanationEn,
        })),
        progress: this.progressView(actor, enrollment),
      };
    });
  }

  // ------------------------------------------------------------- certificates

  async issueCertificate(
    actor: Actor,
    enrollmentId: string,
    input: { idempotencyKey?: string } = {},
  ): Promise<{ certificate: Omit<Certificate, "verifyCodeHash">; verifyCode: string | null; alreadyIssued: boolean }> {
    this.requirePermission(actor, "learning.certificate.issue");
    return this.withIdempotency(actor, "certificate-issue", input.idempotencyKey, { enrollmentId }, async () => {
      const enrollment = this.enrollmentOr404(actor, enrollmentId);
      if (enrollment.learnerId !== actor.accountId && !this.isStaff(actor)) throw forbidden();
      if (enrollment.status !== "completed") {
        throw new LearningError(
          "PREREQUISITE_NOT_MET",
          "A certificate is issued only after the course is fully completed.",
          "enrollmentId",
        );
      }
      const existing = listTenant(
        this.repo.certificates,
        actor.tenantId,
        (c) => c.enrollmentId === enrollmentId && c.status === "issued",
      )[0];
      if (existing) {
        const { verifyCodeHash: _h, ...pub } = existing;
        return { certificate: pub, verifyCode: null, alreadyIssued: true };
      }
      const verifyCode = randomBytes(12).toString("hex");
      let serial = "";
      do {
        serial = `CERT-${randomBytes(6).toString("hex").toUpperCase()}`;
      } while ([...this.repo.certificates.values()].some((c) => c.serial === serial));
      const certificate: Certificate = {
        ...this.base(actor),
        status: "issued",
        enrollmentId,
        courseId: enrollment.courseId,
        learnerId: enrollment.learnerId,
        serial,
        verifyCodeHash: createHash("sha256").update(verifyCode).digest("hex"),
        issuedAt: this.nowIso(),
        revokedAt: null,
        revokeReason: null,
      };
      const saved = insert(this.repo.certificates, certificate);
      this.emit(actor, "certificate.issued", "certificate", saved.id, `Certificate ${serial} issued`);
      const { verifyCodeHash: _h, ...pub } = saved;
      return { certificate: pub, verifyCode, alreadyIssued: false };
    });
  }

  /**
   * Public verification by serial + code. Returns the minimum needed to trust
   * the claim; a wrong code and an unknown serial look the same.
   */
  async verifyCertificate(
    serial: string,
    verifyCode: string,
  ): Promise<{ valid: boolean; status: string; courseId: string | null; learnerId: string | null; issuedAt: string | null }> {
    this.assertEnabled();
    const cert = [...this.repo.certificates.values()].find((c) => c.serial === serial);
    const invalid = { valid: false, status: "invalid", courseId: null, learnerId: null, issuedAt: null };
    if (!cert || typeof verifyCode !== "string") return invalid;
    const given = Buffer.from(createHash("sha256").update(verifyCode).digest("hex"));
    const stored = Buffer.from(cert.verifyCodeHash);
    if (given.length !== stored.length || !timingSafeEqual(given, stored)) return invalid;
    return {
      valid: cert.status === "issued",
      status: cert.status,
      courseId: cert.courseId,
      learnerId: cert.learnerId,
      issuedAt: cert.issuedAt,
    };
  }

  async revokeCertificate(actor: Actor, certificateId: string, reason: string): Promise<Certificate> {
    this.requirePermission(actor, "learning.certificate.revoke");
    const cert = getTenant(this.repo.certificates, actor.tenantId, certificateId);
    if (!cert) throw notFound("Certificate");
    assertTransition(CERTIFICATE_TRANSITIONS, cert.status, "revoked", "Certificate");
    cert.status = "revoked";
    cert.revokedAt = this.nowIso();
    cert.revokeReason = requireText(reason, "reason", 500);
    const saved = saveVersioned(this.repo.certificates, cert, cert.versionNo, this.nowIso());
    this.emit(actor, "certificate.revoked", "certificate", saved.id, `Certificate ${saved.serial} revoked`);
    return saved;
  }

  // ------------------------------------------------------------------- paths

  async createPath(actor: Actor, input: Record<string, unknown>): Promise<LearningPath> {
    this.requirePermission(actor, "learning.path.write");
    const slug = requireSlug(input.slug);
    if (listTenant(this.repo.paths, actor.tenantId, (p) => p.slug === slug && p.status !== "archived").length > 0) {
      throw new LearningError("CONFLICT", "A learning path with this slug already exists.", "slug");
    }
    const courseIds = requireIdList(input.courseIds, "courseIds", 100);
    if (courseIds.length === 0) throw validation("A learning path needs at least one course.", "courseIds");
    for (const id of courseIds) this.courseOr404(actor, id);
    const path: LearningPath = {
      ...this.base(actor),
      status: "draft",
      slug,
      titleBn: requireText(input.titleBn, "titleBn", 200),
      titleEn: requireText(input.titleEn, "titleEn", 200),
      courseIds,
    };
    const saved = insert(this.repo.paths, path);
    this.emit(actor, "path.created", "learning_path", saved.id, `Path "${saved.slug}" created`);
    return saved;
  }

  async transitionPath(actor: Actor, pathId: string, to: LearningPath["status"]): Promise<LearningPath> {
    this.requirePermission(actor, "learning.path.write");
    const path = getTenant(this.repo.paths, actor.tenantId, pathId);
    if (!path) throw notFound("Learning path");
    assertTransition(PATH_TRANSITIONS, path.status, to, "Learning path");
    if (to === "published") {
      for (const id of path.courseIds) {
        if (this.courseOr404(actor, id).status !== "published") {
          throw validation("Every course in the path must be published first.", "courseIds");
        }
      }
    }
    path.status = to;
    const saved = saveVersioned(this.repo.paths, path, path.versionNo, this.nowIso());
    this.emit(actor, `path.${to}`, "learning_path", saved.id, `Path "${saved.slug}" is now ${to}`);
    return saved;
  }

  async listPaths(actor: Actor, query: Record<string, unknown> = {}): Promise<Page<LearningPath>> {
    this.requirePermission(actor, "learning.course.read");
    const page = parsePagination(query);
    let rows = listTenant(this.repo.paths, actor.tenantId, (p) => p.status !== "archived");
    rows = rows.filter((p) => p.status === "published" || this.isStaff(actor) || p.createdBy === actor.accountId);
    rows.sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id));
    return paginate(rows, page);
  }

  async pathProgress(
    actor: Actor,
    pathId: string,
  ): Promise<{ pathId: string; percent: number; courses: Array<{ courseId: string; status: Enrollment["status"] | "not_enrolled"; percent: number }> }> {
    this.requirePermission(actor, "learning.course.read");
    const path = getTenant(this.repo.paths, actor.tenantId, pathId);
    if (!path || (path.status !== "published" && !this.isStaff(actor) && path.createdBy !== actor.accountId)) {
      throw notFound("Learning path");
    }
    const courses = path.courseIds.map((courseId) => {
      const enrollment = this.enrollmentFor(actor.tenantId, actor.accountId, courseId);
      if (!enrollment) return { courseId, status: "not_enrolled" as const, percent: 0 };
      return { courseId, status: enrollment.status, percent: this.progressView(actor, enrollment).percent };
    });
    const percent = percentOf(
      courses.reduce((sum, c) => sum + c.percent, 0),
      courses.length * 100,
    );
    return { pathId, percent, courses };
  }

  // ----------------------------------------------------------------- reviews

  async reviewCourse(actor: Actor, courseId: string, input: Record<string, unknown>): Promise<CourseReview> {
    this.requirePermission(actor, "learning.review.write");
    const course = this.courseOr404(actor, courseId);
    if (course.status !== "published") throw notFound("Course");
    const enrollment = this.enrollmentFor(actor.tenantId, actor.accountId, courseId);
    if (!enrollment || enrollment.status === "dropped" || enrollment.completedLessonIds.length === 0) {
      throw forbidden("Only learners who have started the course can review it.");
    }
    const rating = requireIntInRange(input.rating, "rating", 1, 5);
    const body = optionalText(input.body, "body", 2000);
    const existing = listTenant(
      this.repo.reviews,
      actor.tenantId,
      (r) => r.courseId === courseId && r.learnerId === actor.accountId,
    )[0];
    if (existing) {
      existing.rating = rating;
      existing.body = body;
      existing.status = "visible";
      const saved = saveVersioned(this.repo.reviews, existing, existing.versionNo, this.nowIso());
      this.emit(actor, "review.updated", "course_review", saved.id, `Review updated for course ${courseId}`);
      return saved;
    }
    const review: CourseReview = {
      ...this.base(actor),
      status: "visible",
      courseId,
      learnerId: actor.accountId,
      rating,
      body,
    };
    const saved = insert(this.repo.reviews, review);
    this.emit(actor, "review.created", "course_review", saved.id, `Review created for course ${courseId}`);
    return saved;
  }

  async listReviews(
    actor: Actor,
    courseId: string,
    query: Record<string, unknown> = {},
  ): Promise<Page<CourseReview> & { averageRating: number | null; ratingCount: number }> {
    this.requirePermission(actor, "learning.course.read");
    const course = this.courseOr404(actor, courseId);
    this.assertCourseVisible(actor, course);
    const page = parsePagination(query);
    const rows = listTenant(
      this.repo.reviews,
      actor.tenantId,
      (r) => r.courseId === courseId && r.status === "visible",
    ).sort((a, b) => b.createdAt.localeCompare(a.createdAt) || a.id.localeCompare(b.id));
    const average =
      rows.length === 0 ? null : Math.round((rows.reduce((s, r) => s + r.rating, 0) / rows.length) * 10) / 10;
    return { ...paginate(rows, page), averageRating: average, ratingCount: rows.length };
  }

  // --------------------------------------------------------------------- SRS

  async createSrsCard(actor: Actor, input: Record<string, unknown>): Promise<SrsCard> {
    this.requirePermission(actor, "learning.srs.write");
    const today = input.today === undefined ? this.todayUtc() : requireDate(input.today, "today");
    this.assertSaneDate(today, "today");
    const card: SrsCard = {
      ...this.base(actor),
      status: "active",
      learnerId: actor.accountId,
      front: requireText(input.front, "front", 1000),
      back: requireText(input.back, "back", 2000),
      ...SRS_INITIAL,
      dueDate: today,
    };
    const saved = insert(this.repo.srsCards, card);
    this.emit(actor, "srs_card.created", "srs_card", saved.id, "Spaced-repetition card created");
    return saved;
  }

  async gradeSrsCard(
    actor: Actor,
    cardId: string,
    input: { grade: unknown; today?: string },
  ): Promise<SrsCard> {
    this.requirePermission(actor, "learning.srs.write");
    const card = getTenant(this.repo.srsCards, actor.tenantId, cardId);
    if (!card || card.learnerId !== actor.accountId || card.status !== "active") throw notFound("Card");
    const grade = requireIntInRange(input.grade, "grade", 0, 5);
    const today = input.today === undefined ? this.todayUtc() : requireDate(input.today, "today");
    this.assertSaneDate(today, "today");
    const next = sm2(card, grade, today);
    card.repetitions = next.repetitions;
    card.easeFactor = next.easeFactor;
    card.intervalDays = next.intervalDays;
    card.dueDate = next.dueDate;
    const saved = saveVersioned(this.repo.srsCards, card, card.versionNo, this.nowIso());
    this.emit(actor, "srs_card.graded", "srs_card", saved.id, `Card graded ${grade}; next due ${saved.dueDate}`);
    return saved;
  }

  async dueSrsCards(actor: Actor, query: Record<string, unknown> = {}): Promise<Page<SrsCard>> {
    this.requirePermission(actor, "learning.srs.write");
    const page = parsePagination(query);
    const today = query.today === undefined ? this.todayUtc() : requireDate(query.today, "today");
    const rows = listTenant(
      this.repo.srsCards,
      actor.tenantId,
      (c) => c.learnerId === actor.accountId && c.status === "active" && c.dueDate <= today,
    ).sort((a, b) => a.dueDate.localeCompare(b.dueDate) || a.createdAt.localeCompare(b.createdAt));
    return paginate(rows, page);
  }

  // ------------------------------------------------------------- leaderboard

  async leaderboard(
    actor: Actor,
    courseId: string,
    query: Record<string, unknown> = {},
  ): Promise<{ top: RankedLearner[]; myRank: RankedLearner | null; totalLearners: number }> {
    this.requirePermission(actor, "learning.leaderboard.read");
    const course = this.courseOr404(actor, courseId);
    this.assertCourseVisible(actor, course);
    const mine = this.enrollmentFor(actor.tenantId, actor.accountId, courseId);
    if (!this.isStaff(actor) && course.ownerId !== actor.accountId && !mine) {
      throw forbidden("Enroll in the course to see its leaderboard.");
    }
    const limit = query.limit === undefined ? 20 : requireIntInRange(Number(query.limit), "limit", 1, 100);
    const rows = listTenant(
      this.repo.enrollments,
      actor.tenantId,
      (e) => e.courseId === courseId && e.status !== "dropped",
    ).sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id));
    const ranked = rankLearners(rows.map((e) => ({ learnerId: e.learnerId, xp: e.xp, streakDays: e.streakDays })));
    return {
      top: ranked.slice(0, limit),
      myRank: ranked.find((r) => r.learnerId === actor.accountId) ?? null,
      totalLearners: ranked.length,
    };
  }
}
