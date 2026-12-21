// Learning progress service (steps 301-305): ProgressCalculator +
// ProgressQuery. Progress is derived ONLY from recorded progress
// events against the current course structure — never caller-supplied
// percentages, never invented completion. One calculator feeds the
// dashboard card, course chapter list, lesson mark and summaries, so
// every screen shows the same number.
//
// Ports (injected by the Coordinator when wiring; unbound = honest
// blocked, never a guessed success):
//   structure.getCourse(tenantId, courseId)
//     -> { id, titleBn, titleEn, editionNo?, chapters: [{ id, titleBn,
//        titleEn, lessons: [{ id, titleBn, titleEn, kind?,
//        status: "active"|"removed", passScore? }] }] } | null
//   enrollments.getEnrollment(tenantId, courseId, learnerId)
//     -> { status: "active"|"pending_payment"|"dropped" } | null
//   enrollments.listForLearner(tenantId, learnerId) -> [{ courseId, status }]
//   enrollments.listForCourse(tenantId, courseId) -> [{ learnerId, status }]
//   guardianLinks.isVerifiedGuardian(tenantId, guardianId, learnerId) -> bool
//   teacherScope.canViewLearner(tenantId, teacherId, learnerId, courseId) -> bool
//   teacherScope.listLearners(tenantId, teacherId, courseId) -> [learnerId]
//   completionVerifier.verify({ tenantId, learnerId, courseId, lessonId,
//     evidenceRef }) -> bool   (optional; see verifiedPercent below)
//   auditSink(row)             (optional hook; failure rolls back)
//
// Actor, tenant and role come from the host session argument only;
// payload tenant/role/learner claims are never trusted. Child-data
// minimisation: views carry ids, titles, counts, percents and states
// only — no names, contacts, age, device or evidence references.
import { randomUUID, createHash } from "node:crypto";
import { fail } from "./errors.js";

export const EVENT_TYPES = Object.freeze([
  "lesson_started", "lesson_progress", "lesson_completed",
  "lesson_reopened", "exercise_completed",
]);
const LEARNER_ROLES = new Set(["learner", "student"]);
const GUARDIAN_ROLES = new Set(["guardian", "parent"]);
const ADMIN_ROLES = new Set(["institution_admin", "owner"]);
const ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const RATE_LIMIT = 240;
const RATE_WINDOW_MS = 60_000;
const FUTURE_SKEW_MS = 5 * 60_000;

const fingerprint = (obj) => createHash("sha256").update(JSON.stringify(obj)).digest("hex");
const clampPercent = (done, total) =>
  total === 0 ? 0 : Math.max(0, Math.min(100, Math.round((done / total) * 100)));

function reqId(v) {
  if (typeof v !== "string" || !ID_RE.test(v)) fail("VALIDATION");
  return v;
}
function optId(v) {
  if (v === undefined || v === null) return null;
  return reqId(v);
}
function reqString(v, max) {
  if (typeof v !== "string") fail("VALIDATION");
  const t = v.trim();
  if (!t || t.length > max) fail("VALIDATION");
  return t;
}

export class ProgressService {
  constructor({
    structure = null, enrollments = null, guardianLinks = null,
    teacherScope = null, completionVerifier = null, auditSink = null,
    now = () => Date.now(),
  } = {}) {
    this.structure = structure;
    this.enrollments = enrollments;
    this.guardianLinks = guardianLinks;
    this.teacherScope = teacherScope;
    this.completionVerifier = completionVerifier;
    this.auditSink = auditSink;
    this.now = now;
    this.state = { events: [], snapshots: [], jobs: [], audit: [], idempotency: [] };
    this.rate = new Map();
  }

  // ---- actor / guards ---------------------------------------------------
  actor(actor) {
    if (!actor || typeof actor !== "object") fail("UNAUTHENTICATED");
    return {
      tenantId: reqId(actor.tenantId),
      userId: reqId(actor.userId),
      role: reqString(actor.role, 40),
      isOps: actor.isOps === true,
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
  // port, audit sink) restores the whole prior state — no partial writes.
  async mutate(a, fn) {
    this.checkRate(a);
    const snapshot = structuredClone(this.state);
    try {
      return await fn();
    } catch (e) {
      this.state = snapshot;
      throw e;
    }
  }
  audit(a, courseId, learnerId, action, detail = {}) {
    const row = {
      id: randomUUID(), tenantId: a.tenantId, courseId, learnerId,
      actorId: a.userId, role: a.role, action, detail,
      at: new Date(this.now()).toISOString(),
    };
    if (this.auditSink) {
      try { this.auditSink(structuredClone(row)); }
      catch { fail("AUDIT_UNAVAILABLE"); }
    }
    this.state.audit.push(row);
  }

  // ---- ports --------------------------------------------------------------
  async courseStructure(a, courseId) {
    if (!this.structure?.getCourse) fail("STRUCTURE_UNAVAILABLE");
    let course;
    try { course = await this.structure.getCourse(a.tenantId, courseId); }
    catch { fail("STRUCTURE_UNAVAILABLE"); }
    if (!course || course.id !== courseId || !Array.isArray(course.chapters))
      fail("NOT_FOUND");
    return course;
  }
  async enrollment(a, courseId, learnerId) {
    if (!this.enrollments?.getEnrollment) fail("ENROLLMENT_UNAVAILABLE");
    try { return await this.enrollments.getEnrollment(a.tenantId, courseId, learnerId); }
    catch { fail("ENROLLMENT_UNAVAILABLE"); }
  }
  async requireActiveEnrollment(a, courseId, learnerId) {
    const e = await this.enrollment(a, courseId, learnerId);
    if (!e || e.status !== "active") fail("NOT_ENROLLED");
    return e;
  }

  // Who may read whose progress. Learner: own only. Guardian: only a
  // verified link (unbound port = honest blocked). Teacher: only own
  // class scope (unbound = blocked). Institution admin/owner: aggregate
  // only, never an individual learner (child-data minimisation). Ops:
  // no tenant learner data at all.
  async authorizeRead(a, learnerId, courseId = null) {
    if (a.isOps) fail("FORBIDDEN");
    if (LEARNER_ROLES.has(a.role)) {
      if (learnerId !== a.userId) fail("FORBIDDEN");
      return;
    }
    if (GUARDIAN_ROLES.has(a.role)) {
      if (!this.guardianLinks?.isVerifiedGuardian) fail("GUARDIAN_LINK_UNAVAILABLE");
      let ok;
      try { ok = await this.guardianLinks.isVerifiedGuardian(a.tenantId, a.userId, learnerId); }
      catch { fail("GUARDIAN_LINK_UNAVAILABLE"); }
      if (ok !== true) fail("FORBIDDEN");
      return;
    }
    if (a.role === "teacher") {
      if (!this.teacherScope?.canViewLearner) fail("TEACHER_SCOPE_UNAVAILABLE");
      let ok;
      try { ok = await this.teacherScope.canViewLearner(a.tenantId, a.userId, learnerId, courseId); }
      catch { fail("TEACHER_SCOPE_UNAVAILABLE"); }
      if (ok !== true) fail("FORBIDDEN");
      return;
    }
    fail("FORBIDDEN");
  }

  // ---- calculator (single source of truth) --------------------------------
  lessonStates(a, course, learnerId) {
    const events = this.state.events.filter(
      (e) => e.tenantId === a.tenantId && e.courseId === course.id && e.learnerId === learnerId);
    const byLesson = new Map();
    for (const e of events) {
      if (!byLesson.has(e.lessonId)) byLesson.set(e.lessonId, []);
      byLesson.get(e.lessonId).push(e);
    }
    const chapters = course.chapters.map((ch) => {
      const lessons = (ch.lessons ?? []).map((l) => {
        const evs = byLesson.get(l.id) ?? [];
        let state = "not_started";
        let partialPercent = 0;
        let verified = false;
        let lastActivityAt = null;
        for (const e of evs) {
          lastActivityAt = e.at;
          if (e.type === "lesson_started" && state === "not_started") state = "in_progress";
          if (e.type === "lesson_progress" && state !== "completed") {
            state = "in_progress";
            partialPercent = Math.max(partialPercent, e.percent ?? 0);
          }
          if (e.type === "lesson_completed" || e.type === "exercise_completed") {
            state = "completed";
            partialPercent = 100;
            if (e.verified) verified = true;
          }
          if (e.type === "lesson_reopened" && state === "completed") {
            state = "in_progress";
            partialPercent = 0;
            verified = false;
          }
        }
        return {
          lessonId: l.id, titleBn: l.titleBn ?? null, titleEn: l.titleEn ?? null,
          kind: l.kind ?? "text",
          removed: l.status === "removed",
          state, partialPercent, verified, lastActivityAt,
        };
      });
      const active = lessons.filter((l) => !l.removed);
      const done = active.filter((l) => l.state === "completed").length;
      return {
        chapterId: ch.id, titleBn: ch.titleBn ?? null, titleEn: ch.titleEn ?? null,
        totalLessons: active.length, completedLessons: done,
        percent: clampPercent(done, active.length), lessons,
      };
    });
    const active = chapters.flatMap((c) => c.lessons.filter((l) => !l.removed));
    const completed = active.filter((l) => l.state === "completed");
    const verifiedDone = completed.filter((l) => l.verified).length;
    const inProgress = active.filter((l) => l.state === "in_progress").length;
    const removedWithHistory = chapters
      .flatMap((c) => c.lessons)
      .filter((l) => l.removed && l.lastActivityAt !== null).length;
    const lastActivityAt = events.length ? events[events.length - 1].at : null;
    return {
      courseId: course.id,
      titleBn: course.titleBn ?? null, titleEn: course.titleEn ?? null,
      editionNo: course.editionNo ?? null,
      learnerId,
      totalLessons: active.length,
      completedLessons: completed.length,
      verifiedCompletedLessons: verifiedDone,
      inProgressLessons: inProgress,
      // Removed lessons leave the denominator; their history is kept
      // and counted here, never silently erased or counted as done.
      removedLessonsWithHistory: removedWithHistory,
      percent: clampPercent(completed.length, active.length),
      // Certificate-grade figure: only verifier-confirmed completions.
      // Self-reported completion raises `percent`, never this.
      verifiedPercent: clampPercent(verifiedDone, active.length),
      empty: active.length === 0,
      lastActivityAt,
      chapters,
    };
  }

  snapshot(a, view) {
    const row = {
      id: randomUUID(), tenantId: a.tenantId, courseId: view.courseId,
      learnerId: view.learnerId, totalLessons: view.totalLessons,
      completedLessons: view.completedLessons,
      verifiedCompletedLessons: view.verifiedCompletedLessons,
      percent: view.percent, verifiedPercent: view.verifiedPercent,
      editionNo: view.editionNo, at: new Date(this.now()).toISOString(),
    };
    this.state.snapshots.push(row);
    return row;
  }

  // ---- write path -----------------------------------------------------------
  // Record one progress event for the signed-in learner (or, for a
  // teacher marking within own class scope, for that learner).
  // Completion counts only from this recorded event; a caller-supplied
  // percent/completed flag in the payload is ignored by construction.
  async recordEvent(actor, input = {}) {
    const a = this.actor(actor);
    return this.mutate(a, async () => {
      if (a.isOps) fail("FORBIDDEN");
      const courseId = reqId(input.courseId);
      const lessonId = reqId(input.lessonId);
      const type = typeof input.type === "string" && EVENT_TYPES.includes(input.type)
        ? input.type : fail("VALIDATION");
      let learnerId = a.userId;
      let markedByTeacher = false;
      if (input.learnerId !== undefined && input.learnerId !== null &&
          input.learnerId !== a.userId) {
        // Only a teacher inside own class scope may mark for a learner;
        // a learner/guardian/admin naming someone else is refused.
        if (a.role !== "teacher") fail("FORBIDDEN");
        learnerId = reqId(input.learnerId);
        await this.authorizeRead(a, learnerId, courseId);
        markedByTeacher = true;
      } else if (!LEARNER_ROLES.has(a.role) && a.role !== "teacher") {
        fail("FORBIDDEN");
      } else if (a.role === "teacher" && !markedByTeacher) {
        fail("FORBIDDEN"); // teacher has no own learner progress here
      }

      let percent = null;
      if (type === "lesson_progress") {
        if (!Number.isSafeInteger(input.percent) || input.percent < 0 || input.percent > 99)
          fail("VALIDATION"); // partial is <100; completion is its own event
        percent = input.percent;
      }
      let score = null;
      if (type === "exercise_completed") {
        if (!Number.isSafeInteger(input.score) || input.score < 0 || input.score > 100)
          fail("VALIDATION");
        score = input.score;
      }
      let occurredAt = null;
      if (input.occurredAt !== undefined && input.occurredAt !== null) {
        const t = Date.parse(input.occurredAt);
        if (!Number.isFinite(t) || t > this.now() + FUTURE_SKEW_MS) fail("VALIDATION");
        occurredAt = new Date(t).toISOString();
      }
      const evidenceRef = input.evidenceRef === undefined || input.evidenceRef === null
        ? null : reqString(input.evidenceRef, 500);

      // Idempotency: same key + same payload returns the first result;
      // same key + different payload is a conflict. Natural dedupe
      // below additionally makes a repeated completion count once.
      const payload = { courseId, lessonId, type, learnerId, percent, score };
      let idemKey = null;
      if (input.idempotencyKey !== undefined && input.idempotencyKey !== null) {
        idemKey = reqString(input.idempotencyKey, 200);
        const prior = this.state.idempotency.find(
          (r) => r.tenantId === a.tenantId && r.actorId === a.userId &&
            r.operation === "progress.event" && r.key === idemKey);
        if (prior) {
          if (prior.fingerprint !== fingerprint(payload)) fail("IDEMPOTENCY_CONFLICT");
          return { ...structuredClone(prior.result), duplicate: true };
        }
      }

      const course = await this.courseStructure(a, courseId);
      await this.requireActiveEnrollment(a, courseId, learnerId);
      const lesson = course.chapters.flatMap((c) => c.lessons ?? [])
        .find((l) => l.id === lessonId);
      if (!lesson) fail("NOT_FOUND");
      if (lesson.status === "removed") fail("LESSON_REMOVED");
      if (type === "exercise_completed") {
        const pass = Number.isSafeInteger(lesson.passScore) ? lesson.passScore : null;
        if (pass !== null && score < pass) fail("EXERCISE_NOT_PASSED");
      }

      const prior = this.state.events.filter(
        (e) => e.tenantId === a.tenantId && e.courseId === courseId &&
          e.learnerId === learnerId && e.lessonId === lessonId);
      const view0 = this.lessonStates(a, course, learnerId);
      const current = view0.chapters.flatMap((c) => c.lessons)
        .find((l) => l.lessonId === lessonId);

      // Verification: with a bound verifier, a completion carrying
      // evidence must verify or it is refused and never counted; a
      // completion without evidence (or with no verifier bound) is
      // recorded as self-reported — it raises percent, not
      // verifiedPercent. Teacher-marked completion is verified by
      // the scope check above.
      let verified = false;
      if (type === "lesson_completed" || type === "exercise_completed") {
        if (markedByTeacher) {
          verified = true;
        } else if (evidenceRef && this.completionVerifier?.verify) {
          let ok;
          try {
            ok = await this.completionVerifier.verify({
              tenantId: a.tenantId, learnerId, courseId, lessonId, evidenceRef,
            });
          } catch { fail("EVENT_NOT_VERIFIED"); }
          if (ok !== true) fail("EVENT_NOT_VERIFIED");
          verified = true;
        }
        // No instant self-reported lesson completion. An exercise
        // result is itself the attempt record (still unverified
        // without the verifier), so it needs no separate start.
        if (type === "lesson_completed" && !markedByTeacher && !verified &&
            !prior.some((e) => e.type === "lesson_started" || e.type === "lesson_progress"))
          fail("EVENT_SEQUENCE");
      }

      const isDuplicate =
        (type === "lesson_completed" || type === "exercise_completed") &&
        current.state === "completed" && (!verified || current.verified);
      if (!isDuplicate) {
        this.state.events.push({
          id: randomUUID(), tenantId: a.tenantId, courseId, lessonId, learnerId,
          type, percent, score, verified,
          source: markedByTeacher ? "teacher_marked" : (verified ? "verified" : "self_reported"),
          // Evidence itself is never stored or echoed; only its hash.
          evidenceHash: evidenceRef ? fingerprint({ evidenceRef }) : null,
          occurredAt, at: new Date(this.now()).toISOString(),
        });
        this.audit(a, courseId, learnerId, `progress.${type}`,
          { lessonId, verified, source: markedByTeacher ? "teacher" : "learner" });
      }
      const view = this.lessonStates(a, course, learnerId);
      const snap = this.snapshot(a, view);
      const result = {
        courseId, lessonId, learnerId, type,
        duplicate: isDuplicate, verified,
        percent: view.percent, verifiedPercent: view.verifiedPercent,
        completedLessons: view.completedLessons, totalLessons: view.totalLessons,
        snapshotId: snap.id,
      };
      if (idemKey) {
        this.state.idempotency.push({
          tenantId: a.tenantId, actorId: a.userId, operation: "progress.event",
          key: idemKey, fingerprint: fingerprint(payload),
          result: structuredClone(result),
        });
      }
      return result;
    });
  }

  // ---- read paths (ProgressQuery) -------------------------------------------
  async getCourseProgress(actor, courseId, query = {}) {
    const a = this.actor(actor);
    const id = reqId(courseId);
    const learnerId = optId(query.learnerId) ?? a.userId;
    await this.authorizeRead(a, learnerId, id);
    const course = await this.courseStructure(a, id);
    await this.requireActiveEnrollment(a, id, learnerId);
    return this.lessonStates(a, course, learnerId);
  }

  async getMyProgress(actor) {
    const a = this.actor(actor);
    if (a.isOps || !LEARNER_ROLES.has(a.role)) fail("FORBIDDEN");
    if (!this.enrollments?.listForLearner) fail("ENROLLMENT_UNAVAILABLE");
    let rows;
    try { rows = await this.enrollments.listForLearner(a.tenantId, a.userId); }
    catch { fail("ENROLLMENT_UNAVAILABLE"); }
    const courses = [];
    for (const row of rows ?? []) {
      if (row.status !== "active") continue;
      const course = await this.courseStructure(a, row.courseId);
      courses.push(this.lessonStates(a, course, a.userId));
    }
    const total = courses.reduce((n, c) => n + c.totalLessons, 0);
    const done = courses.reduce((n, c) => n + c.completedLessons, 0);
    const verifiedDone = courses.reduce((n, c) => n + c.verifiedCompletedLessons, 0);
    return {
      learnerId: a.userId, courseCount: courses.length,
      totalLessons: total, completedLessons: done,
      verifiedCompletedLessons: verifiedDone,
      percent: clampPercent(done, total),
      verifiedPercent: clampPercent(verifiedDone, total),
      empty: courses.length === 0,
      courses,
    };
  }

  // Guardian/teacher view of one learner across their active courses.
  async getLearnerProgress(actor, learnerId) {
    const a = this.actor(actor);
    const id = reqId(learnerId);
    await this.authorizeRead(a, id, null);
    if (LEARNER_ROLES.has(a.role)) return this.getMyProgress(actor);
    if (!this.enrollments?.listForLearner) fail("ENROLLMENT_UNAVAILABLE");
    let rows;
    try { rows = await this.enrollments.listForLearner(a.tenantId, id); }
    catch { fail("ENROLLMENT_UNAVAILABLE"); }
    const courses = [];
    for (const row of rows ?? []) {
      if (row.status !== "active") continue;
      if (a.role === "teacher") {
        // Re-check scope per course: class scope may cover one course
        // and not another; out-of-scope courses are simply not shown.
        let ok = false;
        try {
          ok = await this.teacherScope.canViewLearner(a.tenantId, a.userId, id, row.courseId);
        } catch { fail("TEACHER_SCOPE_UNAVAILABLE"); }
        if (ok !== true) continue;
      }
      const course = await this.courseStructure(a, row.courseId);
      courses.push(this.lessonStates(a, course, id));
    }
    const total = courses.reduce((n, c) => n + c.totalLessons, 0);
    const done = courses.reduce((n, c) => n + c.completedLessons, 0);
    return {
      learnerId: id, courseCount: courses.length,
      totalLessons: total, completedLessons: done,
      percent: clampPercent(done, total),
      empty: courses.length === 0, courses,
    };
  }

  // Teacher: own class learners in this course, per-learner percent.
  // Institution admin/owner: own-tenant aggregate only — counts and
  // distribution, no learner ids (child-data minimisation).
  async getCourseSummary(actor, courseId) {
    const a = this.actor(actor);
    const id = reqId(courseId);
    if (a.isOps) fail("FORBIDDEN");
    const course = await this.courseStructure(a, id);
    if (a.role === "teacher") {
      if (!this.teacherScope?.listLearners) fail("TEACHER_SCOPE_UNAVAILABLE");
      let ids;
      try { ids = await this.teacherScope.listLearners(a.tenantId, a.userId, id); }
      catch { fail("TEACHER_SCOPE_UNAVAILABLE"); }
      const learners = [];
      for (const learnerId of ids ?? []) {
        const e = await this.enrollment(a, id, learnerId);
        if (!e || e.status !== "active") continue;
        const v = this.lessonStates(a, course, learnerId);
        learners.push({
          learnerId, percent: v.percent, verifiedPercent: v.verifiedPercent,
          completedLessons: v.completedLessons, totalLessons: v.totalLessons,
          lastActivityAt: v.lastActivityAt,
        });
      }
      return { courseId: id, scope: "teacher_class", learnerCount: learners.length, learners };
    }
    if (ADMIN_ROLES.has(a.role)) {
      if (!this.enrollments?.listForCourse) fail("ENROLLMENT_UNAVAILABLE");
      let rows;
      try { rows = await this.enrollments.listForCourse(a.tenantId, id); }
      catch { fail("ENROLLMENT_UNAVAILABLE"); }
      const active = (rows ?? []).filter((r) => r.status === "active");
      const percents = active.map(
        (r) => this.lessonStates(a, course, r.learnerId).percent);
      const buckets = { zero: 0, started: 0, halfOrMore: 0, complete: 0 };
      for (const p of percents) {
        if (p === 0) buckets.zero += 1;
        else if (p < 50) buckets.started += 1;
        else if (p < 100) buckets.halfOrMore += 1;
        else buckets.complete += 1;
      }
      return {
        courseId: id, scope: "institution_aggregate",
        learnerCount: active.length,
        averagePercent: percents.length
          ? Math.round(percents.reduce((n, p) => n + p, 0) / percents.length) : 0,
        buckets, empty: active.length === 0,
      };
    }
    fail("FORBIDDEN");
  }

  // Recalculation job: recompute from events and store a fresh
  // snapshot. A structure/enrollment failure marks the job failed —
  // the old snapshot is never presented as the new result.
  async recalculate(actor, courseId, query = {}) {
    const a = this.actor(actor);
    this.checkRate(a);
    const id = reqId(courseId);
    const learnerId = optId(query.learnerId) ?? a.userId;
    await this.authorizeRead(a, learnerId, id);
    // Not wrapped in mutate(): a failed job must stay recorded as
    // failed. Snapshot+audit are paired manually instead.
    const job = {
      id: randomUUID(), tenantId: a.tenantId, courseId: id, learnerId,
      status: "running", at: new Date(this.now()).toISOString(),
    };
    this.state.jobs.push(job);
    try {
      const course = await this.courseStructure(a, id);
      await this.requireActiveEnrollment(a, id, learnerId);
      const view = this.lessonStates(a, course, learnerId);
      const snap = this.snapshot(a, view);
      try {
        this.audit(a, id, learnerId, "progress.recalculated",
          { percent: view.percent, totalLessons: view.totalLessons });
      } catch (e) {
        this.state.snapshots = this.state.snapshots.filter((s) => s.id !== snap.id);
        throw e;
      }
      job.status = "done";
      job.snapshotId = snap.id;
      return { jobId: job.id, status: job.status, snapshotId: snap.id, progress: view };
    } catch (e) {
      job.status = "failed";
      job.errorCode = e.code ?? "VALIDATION";
      throw e;
    }
  }

  counts(actor) {
    const a = this.actor(actor);
    const mine = (r) => r.tenantId === a.tenantId;
    return {
      events: this.state.events.filter(mine).length,
      snapshots: this.state.snapshots.filter(mine).length,
      jobs: this.state.jobs.filter(mine).length,
      audit: this.state.audit.filter(mine).length,
    };
  }
}

// Named aliases matching the step spec's domain language.
export { ProgressService as ProgressCalculator };
export { ProgressService as ProgressQuery };
