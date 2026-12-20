import { fail } from "./errors.js";
import { KillSwitch } from "./kill-switch.js";
import { ExamStore } from "./store.js";
import { validateExam, validateAnswers, reqId, reqNumber, assertObject, noUnknown } from "./validation.js";
import { computeResult, rankResults, examStats, DEFAULT_GRADE_BANDS } from "./results.js";

const clone = (v) => structuredClone(v);

// Roles allowed the author view (answer keys + rubrics). The host must derive
// actorId/actorRole from the authenticated session/RBAC — never from the
// request body/query, where a student could simply claim "teacher".
export const AUTHOR_VIEW_ROLES = Object.freeze(
  ["author", "teacher", "marker", "admin", "ops"]);

/**
 * Exam service: exam creation/publishing, attempts, MCQ auto-marking,
 * manual CQ marking, results, merit list and stats.
 *
 * The parent app owns authentication/authorization (who is a teacher,
 * marker or student, and which tenant they belong to) and HTTP routes.
 * This module enforces tenant isolation, exam windows, marking integrity,
 * and that the author (answer-key) view needs a staff actor, not just a flag;
 * and honest result states; it never invents a mark.
 */
export class ExamService {
  constructor({ store = new ExamStore(), killSwitch = new KillSwitch(),
    now = () => new Date().toISOString(), gradeBands = DEFAULT_GRADE_BANDS } = {}) {
    this.store = store;
    this.killSwitch = killSwitch;
    this.now = now;
    this.gradeBands = gradeBands;
  }

  // ---- kill-switch (never gated: operator must always be able to recover)
  setKillSwitch(flag, value, opts) { return this.killSwitch.set(flag, value, opts); }
  killSwitchSnapshot() { return this.killSwitch.snapshot(); }

  #exam(tenantId, examId) {
    reqId(tenantId, "tenantId"); reqId(examId, "examId");
    const exam = this.store.getExam(tenantId, examId);
    if (!exam) fail("NOT_FOUND", `exam "${examId}" not found in this tenant`);
    return exam;
  }
  #attempt(tenantId, attemptId) {
    reqId(tenantId, "tenantId"); reqId(attemptId, "attemptId");
    const attempt = this.store.getAttempt(tenantId, attemptId);
    if (!attempt) fail("NOT_FOUND", `attempt "${attemptId}" not found in this tenant`);
    return attempt;
  }

  // ---- exams
  createExam(input) {
    this.killSwitch.assertEnabled("creation");
    const v = validateExam(input);
    const exam = { ...v, id: v.id ?? this.store.nextId("exam"), status: "draft",
      resultsPublished: false, resultsPublishedAt: null, createdAt: this.now(),
      publishedAt: null, closedAt: null };
    this.store.insertExam(exam);
    return this.#view(exam, "author");
  }

  /** Student view strips MCQ answer keys/explanations and CQ rubrics. */
  #view(exam, view) {
    const e = clone(exam);
    if (view === "student") {
      e.questions = e.questions.map((q) => q.type === "mcq"
        ? { id: q.id, type: q.type, prompt: q.prompt, marks: q.marks, options: q.options }
        : { id: q.id, type: q.type, prompt: q.prompt, marks: q.marks, stimulus: q.stimulus,
            parts: q.parts.map((p) => ({ id: p.id, label: p.label, maxMarks: p.maxMarks })) });
    }
    return e;
  }
  // The view flag alone never opens the answer key: author view requires an
  // identified actor whose (host-asserted, session-derived) role is a staff
  // role. Anything else is refused, not silently downgraded.
  #assertViewAllowed(view, { actorId = null, actorRole = null } = {}) {
    if (!["student", "author"].includes(view)) fail("VALIDATION", 'view must be "student" or "author"');
    if (view !== "author") return;
    if (!actorId || typeof actorId !== "string")
      fail("ACTOR_REQUIRED", "author view requires an actor (actorId)");
    if (!AUTHOR_VIEW_ROLES.includes(actorRole))
      fail("FORBIDDEN", "author view requires a staff role (author/teacher/marker/admin/ops)");
  }
  getExam(tenantId, examId, { view = "student", actorId = null, actorRole = null } = {}) {
    this.killSwitch.assertEnabled("module");
    this.#assertViewAllowed(view, { actorId, actorRole });
    return this.#view(this.#exam(tenantId, examId), view);
  }
  listExams(tenantId, { view = "student", status = null, actorId = null, actorRole = null } = {}) {
    this.killSwitch.assertEnabled("module");
    this.#assertViewAllowed(view, { actorId, actorRole });
    reqId(tenantId, "tenantId");
    return this.store.listExams(tenantId)
      .filter((e) => status === null || e.status === status)
      .map((e) => this.#view(e, view));
  }
  publishExam(tenantId, examId, { by } = {}) {
    this.killSwitch.assertEnabled("creation");
    if (!by) fail("ACTOR_REQUIRED", "publishing an exam requires an actor (by)");
    const exam = this.#exam(tenantId, examId);
    if (exam.status !== "draft") fail("INVALID_STATE", `exam is "${exam.status}", only a draft can be published`);
    exam.status = "published"; exam.publishedAt = this.now();
    return this.#view(exam, "author");
  }
  closeExam(tenantId, examId, { by } = {}) {
    this.killSwitch.assertEnabled("module");
    if (!by) fail("ACTOR_REQUIRED", "closing an exam requires an actor (by)");
    const exam = this.#exam(tenantId, examId);
    if (exam.status === "closed") fail("INVALID_STATE", "exam is already closed");
    exam.status = "closed"; exam.closedAt = this.now();
    return this.#view(exam, "author");
  }

  // ---- attempts
  startAttempt(input) {
    this.killSwitch.assertEnabled("attempts");
    assertObject(input, "attempt");
    noUnknown(input, ["tenantId", "examId", "studentId"], "attempt");
    const exam = this.#exam(input.tenantId, input.examId);
    reqId(input.studentId, "studentId");
    if (exam.status !== "published")
      fail("EXAM_NOT_OPEN", `exam is "${exam.status}", attempts require a published exam`);
    const nowMs = Date.parse(this.now());
    if (exam.startsAt && nowMs < Date.parse(exam.startsAt)) fail("EXAM_NOT_OPEN", "exam has not started yet");
    if (exam.endsAt && nowMs > Date.parse(exam.endsAt)) fail("EXAM_CLOSED", "exam window has ended");
    const prior = this.store.attemptsForStudent(exam.tenantId, exam.id, input.studentId);
    const open = prior.find((a) => a.status === "in_progress");
    if (open) return clone(open); // resume, never a duplicate open attempt
    if (prior.length >= exam.maxAttempts)
      fail("ATTEMPT_LIMIT", `student already used ${prior.length}/${exam.maxAttempts} attempts`);
    const attempt = { id: this.store.nextId("attempt"), tenantId: exam.tenantId,
      examId: exam.id, studentId: input.studentId, attemptNo: prior.length + 1,
      status: "in_progress", startedAt: this.now(), submittedAt: null,
      answers: {}, cqMarks: {}, markingHistory: [], idempotencyKey: null,
      submitFingerprint: null, version: 1 };
    this.store.insertAttempt(attempt);
    return clone(attempt);
  }

  submitAttempt(input) {
    this.killSwitch.assertEnabled("attempts");
    assertObject(input, "submission");
    noUnknown(input, ["tenantId", "attemptId", "answers", "idempotencyKey"], "submission");
    const attempt = this.#attempt(input.tenantId, input.attemptId);
    const exam = this.#exam(attempt.tenantId, attempt.examId);
    const answers = validateAnswers(exam, input.answers ?? []);
    const fingerprint = JSON.stringify(answers);
    if (attempt.status === "submitted") {
      if (input.idempotencyKey && input.idempotencyKey === attempt.idempotencyKey) {
        if (fingerprint !== attempt.submitFingerprint)
          fail("IDEMPOTENCY_CONFLICT", "idempotencyKey already used with different answers");
        return { status: "duplicate", attempt: clone(attempt),
          result: computeResult(exam, attempt, { gradeBands: this.gradeBands }) };
      }
      fail("ALREADY_SUBMITTED", "attempt already submitted; answers cannot be changed");
    }
    if (exam.status === "closed") fail("EXAM_CLOSED", "exam is closed");
    if (exam.endsAt) {
      const deadline = Date.parse(exam.endsAt) + exam.graceMinutes * 60_000;
      if (Date.parse(this.now()) > deadline)
        fail("LATE_SUBMISSION", "submission is past endsAt + graceMinutes; not accepted, attempt left in_progress");
    }
    attempt.answers = answers;
    attempt.status = "submitted";
    attempt.submittedAt = this.now();
    attempt.idempotencyKey = input.idempotencyKey ?? null;
    attempt.submitFingerprint = fingerprint;
    attempt.version += 1;
    return { status: "submitted", attempt: clone(attempt),
      result: computeResult(exam, attempt, { gradeBands: this.gradeBands }) };
  }

  // ---- CQ marking (manual only — there is no auto/AI CQ mark in this module)
  markCq(input) {
    this.killSwitch.assertEnabled("cqMarking");
    assertObject(input, "cq marking");
    noUnknown(input, ["tenantId", "attemptId", "questionId", "markerId",
      "partScores", "comment", "reason", "expectedVersion"], "cq marking");
    const attempt = this.#attempt(input.tenantId, input.attemptId);
    const exam = this.#exam(attempt.tenantId, attempt.examId);
    reqId(input.markerId, "markerId");
    if (input.markerId === attempt.studentId)
      fail("VALIDATION", "a student cannot mark their own CQ");
    if (attempt.status !== "submitted") fail("INVALID_STATE", "attempt is not submitted yet");
    const q = exam.questions.find((x) => x.id === input.questionId);
    if (!q) fail("NOT_FOUND", `question "${input.questionId}" not found in this exam`);
    if (q.type !== "cq") fail("VALIDATION", `question "${q.id}" is MCQ and is auto-marked; manual marking refused`);
    if (input.expectedVersion !== undefined && input.expectedVersion !== attempt.version)
      fail("VERSION_CONFLICT", `attempt version is ${attempt.version}, expected ${input.expectedVersion}`);
    assertObject(input.partScores, "partScores");
    const entries = Object.entries(input.partScores);
    if (entries.length === 0) fail("VALIDATION", "partScores must score at least one part");
    const existing = attempt.cqMarks[q.id] ?? {};
    // Validate everything before writing anything (no half-applied marking).
    for (const [partId, score] of entries) {
      const part = q.parts.find((p) => p.id === partId);
      if (!part) fail("VALIDATION", `cq ${q.id}: unknown part "${partId}"`);
      reqNumber(score, `partScores.${partId}`, { min: 0, max: part.maxMarks });
      const response = attempt.answers[q.id]?.partResponses?.[partId] ?? "";
      if (response.trim().length === 0 && score !== 0)
        fail("VALIDATION", `cq ${q.id} part ${partId} is blank; only a 0 score is honest`);
      if (existing[partId] && existing[partId].score !== score && !input.reason)
        fail("REASON_REQUIRED", `re-marking part ${partId} with a different score requires a reason`);
    }
    const at = this.now();
    attempt.cqMarks[q.id] = { ...existing };
    for (const [partId, score] of entries) {
      const prev = existing[partId] ?? null;
      attempt.cqMarks[q.id][partId] = { score, markerId: input.markerId,
        comment: input.comment ?? null, at };
      attempt.markingHistory.push({ questionId: q.id, partId, score,
        previousScore: prev?.score ?? null, markerId: input.markerId,
        comment: input.comment ?? null, reason: input.reason ?? null, at });
    }
    attempt.version += 1;
    return { attempt: clone(attempt),
      result: computeResult(exam, attempt, { gradeBands: this.gradeBands }) };
  }

  // ---- results
  /** Staff result: always computable, honestly pending while CQ unmarked. */
  getResult(tenantId, attemptId) {
    this.killSwitch.assertEnabled("module");
    const attempt = this.#attempt(tenantId, attemptId);
    return computeResult(this.#exam(attempt.tenantId, attempt.examId), attempt,
      { gradeBands: this.gradeBands });
  }
  /** Student result: refused until published; pending marking stays pending. */
  getStudentResult(tenantId, attemptId, { studentId } = {}) {
    this.killSwitch.assertEnabled("module");
    const attempt = this.#attempt(tenantId, attemptId);
    if (studentId !== undefined && studentId !== attempt.studentId)
      fail("NOT_FOUND", "attempt not found for this student");
    const exam = this.#exam(attempt.tenantId, attempt.examId);
    if (!exam.resultsPublished)
      fail("RESULTS_NOT_PUBLISHED", "results have not been published for this exam yet");
    return computeResult(exam, attempt, { gradeBands: this.gradeBands });
  }
  publishResults(tenantId, examId, { by } = {}) {
    this.killSwitch.assertEnabled("resultPublishing");
    if (!by) fail("ACTOR_REQUIRED", "publishing results requires an actor (by)");
    const exam = this.#exam(tenantId, examId);
    const results = this.#allResults(exam);
    exam.resultsPublished = true;
    exam.resultsPublishedAt = this.now();
    // Honest counts: publishing with pending CQ is allowed but never hidden.
    return { examId: exam.id, resultsPublished: true, publishedAt: exam.resultsPublishedAt,
      attempts: results.length,
      complete: results.filter((r) => r.status === "complete").length,
      pendingMarking: results.filter((r) => r.status === "pending_marking").length,
      inProgress: results.filter((r) => r.status === "in_progress").length };
  }
  #allResults(exam) {
    return this.store.attemptsForExam(exam.tenantId, exam.id)
      .map((a) => computeResult(exam, a, { gradeBands: this.gradeBands }));
  }
  /** Merit list: ranked complete results + separately listed unranked. */
  listResults(tenantId, examId) {
    this.killSwitch.assertEnabled("module");
    const exam = this.#exam(tenantId, examId);
    const { ranked, unranked } = rankResults(this.#allResults(exam));
    return { tenantId: exam.tenantId, examId: exam.id, totalMarks: exam.totalMarks,
      resultsPublished: exam.resultsPublished, ranked, unranked,
      counts: { attempts: ranked.length + unranked.length, ranked: ranked.length,
        unranked: unranked.length } };
  }
  stats(tenantId, examId) {
    this.killSwitch.assertEnabled("module");
    const exam = this.#exam(tenantId, examId);
    return examStats(exam, this.#allResults(exam));
  }
  getAttempt(tenantId, attemptId) {
    this.killSwitch.assertEnabled("module");
    return clone(this.#attempt(tenantId, attemptId));
  }
}
