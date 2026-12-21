// Course-based assessment service (steps 306-310): quiz/exam/written
// assessment under a course — questions, attempts, server-side scoring,
// pass rule, retake policy and result release. Distinct from the
// learning core's plain MCQ quiz (no timed attempt, autosave, written
// marking, result hold, void/recalc or retake policy), from the
// institution exam module (not course-bound) and from the question
// bank (no attempts/scores). In-memory reference store; migrations/
// mirrors it in PostgreSQL (not yet run live). Actor, tenant, role and
// guardian links come from the host session argument only; payload
// score/passed/role/tenantId are never read. The answer key never
// leaves in learner/guardian/ops views. Scores are computed on the
// server from stored answers + marks + void state on every read.
import { randomUUID, createHash } from "node:crypto";
import { fail } from "./errors.js";

export const ASSESSMENT_STATUSES = Object.freeze(["draft", "published", "closed", "archived"]);
export const ASSESSMENT_KINDS = Object.freeze(["quiz", "exam", "written"]);
export const QUESTION_TYPES = Object.freeze(["mcq", "true_false", "written"]);
export const RETAKE_POLICIES = Object.freeze(["best", "latest"]);
export const RESULT_RELEASES = Object.freeze(["immediate", "manual"]);
export const SHOW_ANSWERS = Object.freeze(["never", "after_submit", "after_release"]);
const CREATORS = new Set(["teacher", "institution_admin", "owner"]);
const ADMINS = new Set(["institution_admin", "owner"]);
const ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const RATE_LIMIT = 240;
const RATE_WINDOW_MS = 60_000;

const fingerprint = (obj) => createHash("sha256").update(JSON.stringify(obj)).digest("hex");
const toH = (marks) => Math.round(marks * 100); // hundredths, no float drift
const fromH = (h) => h / 100;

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
function optBool(v, fallback) {
  if (v === undefined || v === null) return fallback;
  if (typeof v !== "boolean") fail("VALIDATION");
  return v;
}
function reqInt(v, min, max) {
  if (!Number.isSafeInteger(v) || v < min || v > max) fail("VALIDATION");
  return v;
}
function optInt(v, min, max, fallback) {
  if (v === undefined || v === null) return fallback;
  return reqInt(v, min, max);
}
// Marks: positive number, at most 2 decimals, stored as hundredths.
function reqMarks(v, { allowZero = false } = {}) {
  if (typeof v !== "number" || !Number.isFinite(v)) fail("VALIDATION");
  const h = toH(v);
  if (Math.abs(v * 100 - h) > 1e-9 || h > 100_000 || (allowZero ? h < 0 : h <= 0))
    fail("VALIDATION");
  return h;
}
function optTime(v) {
  if (v === undefined || v === null) return null;
  if (typeof v !== "string" || Number.isNaN(Date.parse(v))) fail("VALIDATION");
  return new Date(v).toISOString();
}

export class AssessmentService {
  constructor({ auditSink = null, courseAccess = null, now = () => Date.now() } = {}) {
    this.auditSink = auditSink;
    this.courseAccess = courseAccess; // host port: async/sync (tenantId, courseId, learnerId) -> bool
    this.now = now; // server clock; client time is never trusted
    this.state = {
      assessments: [], questions: [], attempts: [], answers: [],
      marks: [], markingHistory: [], audit: [], idempotency: [],
    };
    this.rate = new Map();
  }

  actor(actor) {
    if (!actor || typeof actor !== "object") fail("UNAUTHENTICATED");
    return {
      tenantId: reqId(actor.tenantId),
      userId: reqId(actor.userId),
      role: reqString(actor.role, 40),
      isOps: actor.isOps === true,
      linkedLearnerIds: Array.isArray(actor.linkedLearnerIds)
        ? actor.linkedLearnerIds.filter((x) => typeof x === "string" && ID_RE.test(x))
        : [],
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
  mutate(a, fn) {
    this.checkRate(a);
    const snapshot = structuredClone(this.state);
    try { return fn(); } catch (e) { this.state = snapshot; throw e; }
  }
  async mutateAsync(a, fn) {
    this.checkRate(a);
    const snapshot = structuredClone(this.state);
    try { return await fn(); } catch (e) { this.state = snapshot; throw e; }
  }
  audit(a, assessmentId, action, detail = {}) {
    const row = {
      id: randomUUID(), tenantId: a.tenantId, assessmentId, actorId: a.userId,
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
  checkVersion(row, expected) {
    if (expected === undefined || expected === null) return;
    if (!Number.isSafeInteger(expected) || expected !== row.version) fail("VERSION_CONFLICT");
  }
  touch(row) {
    row.version += 1;
    row.updatedAt = new Date(this.now()).toISOString();
  }

  // ---- lookups / visibility -------------------------------------------
  assessmentRow(a, id) {
    const rid = reqId(id);
    const row = this.state.assessments.find((x) => x.tenantId === a.tenantId && x.id === rid);
    if (!row) fail("NOT_FOUND");
    return row;
  }
  isManager(a, asm) {
    return !a.isOps && (asm.ownerId === a.userId || ADMINS.has(a.role));
  }
  canSee(a, asm) {
    if (this.isManager(a, asm)) return true;
    return asm.status === "published" || asm.status === "closed";
  }
  visible(a, id) {
    const asm = this.assessmentRow(a, id);
    if (!this.canSee(a, asm)) fail("NOT_FOUND");
    return asm;
  }
  manager(a, id) {
    const asm = this.assessmentRow(a, id);
    if (!this.canSee(a, asm) && asm.ownerId !== a.userId) fail("NOT_FOUND");
    if (!this.isManager(a, asm)) fail("FORBIDDEN");
    return asm;
  }
  questionsOf(asm) {
    return this.state.questions
      .filter((q) => q.tenantId === asm.tenantId && q.assessmentId === asm.id)
      .sort((x, y) => x.position - y.position);
  }
  attemptsOf(asm, learnerId = null) {
    return this.state.attempts.filter((t) =>
      t.tenantId === asm.tenantId && t.assessmentId === asm.id &&
      (learnerId === null || t.learnerId === learnerId));
  }
  attemptRow(a, attemptId) {
    const rid = reqId(attemptId);
    const t = this.state.attempts.find((x) => x.tenantId === a.tenantId && x.id === rid);
    if (!t) fail("NOT_FOUND");
    return t;
  }

  // ---- views (answer key only for managers) ---------------------------
  questionView(a, asm, q, { revealAnswers = false } = {}) {
    const base = {
      id: q.id, type: q.type, position: q.position,
      promptBn: q.promptBn, promptEn: q.promptEn,
      marks: fromH(q.marksH), voided: q.voided,
      options: q.options.map((o) => ({ id: o.id, textBn: o.textBn, textEn: o.textEn })),
    };
    if (this.isManager(a, asm)) {
      return {
        ...base, negativeMarks: fromH(q.negativeH),
        correctOptionIds: [...q.correctOptionIds],
        modelAnswer: q.modelAnswer, explanationBn: q.explanationBn,
        explanationEn: q.explanationEn,
        rubric: q.rubric.map((r) => ({ labelBn: r.labelBn, labelEn: r.labelEn, maxMarks: fromH(r.maxH) })),
        questionBankRef: q.questionBankRef,
        voidReason: q.voidReason,
      };
    }
    if (revealAnswers && q.type !== "written") {
      // Only after the release rules allow it; never before submit.
      return { ...base, correctOptionIds: [...q.correctOptionIds],
        explanationBn: q.explanationBn, explanationEn: q.explanationEn };
    }
    return base;
  }
  assessmentView(a, asm) {
    const qs = this.questionsOf(asm);
    const view = {
      id: asm.id, courseId: asm.courseId, kind: asm.kind, status: asm.status,
      titleBn: asm.titleBn, titleEn: asm.titleEn,
      passPercent: asm.passPercent, maxAttempts: asm.maxAttempts,
      retakePolicy: asm.retakePolicy, timeLimitSec: asm.timeLimitSec,
      graceSec: asm.graceSec, opensAt: asm.opensAt, closesAt: asm.closesAt,
      resultRelease: asm.resultRelease, resultsReleased: asm.resultsReleased,
      showAnswers: asm.showAnswers, requiresEnrollment: asm.requiresEnrollment,
      questionCount: qs.filter((q) => !q.voided).length,
      totalMarks: fromH(qs.filter((q) => !q.voided).reduce((s, q) => s + q.marksH, 0)),
      version: asm.version,
      questions: qs.map((q) => this.questionView(a, asm, q)),
    };
    if (this.isManager(a, asm)) {
      view.ownerId = asm.ownerId;
      view.attemptCount = this.attemptsOf(asm).length;
    }
    return view;
  }

  // ---- scoring (server-side, recomputed on every read) ----------------
  scoreAttempt(asm, attempt) {
    const qs = this.questionsOf(asm).filter((q) => !q.voided);
    const answers = new Map(this.state.answers
      .filter((x) => x.tenantId === asm.tenantId && x.attemptId === attempt.id)
      .map((x) => [x.questionId, x]));
    const marks = new Map(this.state.marks
      .filter((x) => x.tenantId === asm.tenantId && x.attemptId === attempt.id)
      .map((x) => [x.questionId, x]));
    let earnedH = 0, maxH = 0, pending = 0;
    const breakdown = qs.map((q) => {
      maxH += q.marksH;
      const ans = answers.get(q.id);
      let earned = null, state;
      if (q.type === "written") {
        const text = ans?.text ?? null;
        if (!text) { earned = 0; state = "blank"; }
        else if (marks.has(q.id)) { earned = marks.get(q.id).earnedH; state = "marked"; }
        else { state = "pending_marking"; pending += 1; }
      } else {
        const sel = ans?.selectedOptionIds ?? [];
        if (sel.length === 0) { earned = 0; state = "blank"; }
        else if (sel.length === q.correctOptionIds.length &&
          sel.every((s) => q.correctOptionIds.includes(s))) {
          earned = q.marksH; state = "correct";
        } else { earned = q.negativeH === 0 ? 0 : -q.negativeH; state = "wrong"; }
      }
      if (earned !== null) earnedH += earned;
      return {
        questionId: q.id, type: q.type, state,
        earned: earned === null ? null : fromH(earned), max: fromH(q.marksH),
      };
    });
    const submitted = attempt.status !== "in_progress";
    const complete = submitted && pending === 0;
    const flooredH = Math.max(0, earnedH);
    const percent = complete && maxH > 0
      ? Math.round((flooredH / maxH) * 10000) / 100 : null;
    return {
      breakdown, pendingMarking: pending,
      total: complete ? fromH(flooredH) : null,
      rawTotalBeforeFloor: complete ? fromH(earnedH) : null,
      maxTotal: fromH(maxH), percent,
      passed: complete ? percent >= asm.passPercent : null,
      complete,
    };
  }
  resultView(a, asm, attempt) {
    const score = this.scoreAttempt(asm, attempt);
    const released = asm.resultRelease === "immediate" || asm.resultsReleased;
    const reveal = this.isManager(a, asm) ||
      (attempt.status !== "in_progress" &&
        ((asm.showAnswers === "after_submit") ||
         (asm.showAnswers === "after_release" && released)));
    return {
      attemptId: attempt.id, assessmentId: asm.id, courseId: asm.courseId,
      learnerId: this.isManager(a, asm) || attempt.learnerId === a.userId
        ? attempt.learnerId : undefined,
      attemptNo: attempt.attemptNo, status: attempt.status,
      startedAt: attempt.startedAt, deadlineAt: attempt.deadlineAt,
      submittedAt: attempt.submittedAt, expired: attempt.status === "expired",
      resultsReleased: released,
      ...score,
      questions: this.questionsOf(asm).map((q) =>
        this.questionView(a, asm, q, { revealAnswers: reveal })),
      answers: this.state.answers
        .filter((x) => x.tenantId === asm.tenantId && x.attemptId === attempt.id)
        .map((x) => ({ questionId: x.questionId,
          selectedOptionIds: [...x.selectedOptionIds], text: x.text })),
      version: attempt.version,
    };
  }
  // Learner/guardian may see a finished result only when released.
  assertResultVisible(a, asm, attempt) {
    if (this.isManager(a, asm)) return;
    if (attempt.status === "in_progress") return; // own paper, no score yet
    if (asm.resultRelease === "manual" && !asm.resultsReleased)
      fail("RESULT_NOT_RELEASED");
  }

  // ---- assessment CRUD --------------------------------------------------
  validateRules(input, base = {}) {
    const passPercent = input.passPercent === undefined ? base.passPercent ?? 50
      : reqInt(input.passPercent, 0, 100);
    const opensAt = input.opensAt === undefined ? base.opensAt ?? null : optTime(input.opensAt);
    const closesAt = input.closesAt === undefined ? base.closesAt ?? null : optTime(input.closesAt);
    if (opensAt && closesAt && closesAt <= opensAt) fail("VALIDATION");
    return {
      passPercent, opensAt, closesAt,
      maxAttempts: optInt(input.maxAttempts, 1, 100, base.maxAttempts ?? 1),
      retakePolicy: optEnum(input.retakePolicy, RETAKE_POLICIES, base.retakePolicy ?? "best"),
      timeLimitSec: input.timeLimitSec === undefined ? base.timeLimitSec ?? null
        : optInt(input.timeLimitSec, 30, 86400, null),
      graceSec: optInt(input.graceSec, 0, 3600, base.graceSec ?? 0),
      resultRelease: optEnum(input.resultRelease, RESULT_RELEASES, base.resultRelease ?? "immediate"),
      showAnswers: optEnum(input.showAnswers, SHOW_ANSWERS, base.showAnswers ?? "never"),
      requiresEnrollment: optBool(input.requiresEnrollment, base.requiresEnrollment ?? true),
    };
  }
  createAssessment(actor, input = {}) {
    const a = this.actor(actor);
    return this.mutate(a, () => {
      if (a.isOps || !CREATORS.has(a.role)) fail("FORBIDDEN");
      const payload = {
        courseId: reqId(input.courseId),
        kind: optEnum(input.kind, ASSESSMENT_KINDS, "quiz"),
        titleBn: reqString(input.titleBn, 200),
        titleEn: reqString(input.titleEn, 200),
        ...this.validateRules(input),
      };
      const { value, duplicate } = this.idempotent(a, "createAssessment",
        input.idempotencyKey, payload, () => {
          const asm = {
            id: randomUUID(), tenantId: a.tenantId, ownerId: a.userId,
            status: "draft", resultsReleased: false, version: 1,
            createdAt: new Date(this.now()).toISOString(),
            updatedAt: new Date(this.now()).toISOString(), ...payload,
          };
          this.state.assessments.push(asm);
          this.audit(a, asm.id, "assessment.created", { courseId: asm.courseId, kind: asm.kind });
          return this.assessmentView(a, asm);
        });
      return { ...value, duplicate };
    });
  }
  updateAssessment(actor, id, input = {}) {
    const a = this.actor(actor);
    return this.mutate(a, () => {
      const asm = this.manager(a, id);
      if (asm.status !== "draft") fail("ASSESSMENT_LOCKED");
      this.checkVersion(asm, input.expectedVersion);
      if (input.titleBn !== undefined) asm.titleBn = reqString(input.titleBn, 200);
      if (input.titleEn !== undefined) asm.titleEn = reqString(input.titleEn, 200);
      if (input.kind !== undefined) asm.kind = reqEnum(input.kind, ASSESSMENT_KINDS);
      Object.assign(asm, this.validateRules(input, asm));
      this.touch(asm);
      this.audit(a, asm.id, "assessment.updated", {});
      return this.assessmentView(a, asm);
    });
  }
  addQuestion(actor, id, input = {}) {
    const a = this.actor(actor);
    return this.mutate(a, () => {
      const asm = this.manager(a, id);
      if (asm.status !== "draft") fail("ASSESSMENT_LOCKED");
      const type = reqEnum(input.type, QUESTION_TYPES);
      const marksH = reqMarks(input.marks);
      const negativeH = input.negativeMarks === undefined ? 0
        : reqMarks(input.negativeMarks, { allowZero: true });
      if (negativeH > marksH) fail("VALIDATION");
      let options = [], correctOptionIds = [], rubric = [], modelAnswer = null;
      if (type === "written") {
        modelAnswer = optString(input.modelAnswer, 10000);
        if (!Array.isArray(input.rubric) || input.rubric.length === 0) fail("VALIDATION");
        rubric = input.rubric.map((r) => ({
          labelBn: reqString(r?.labelBn, 200), labelEn: reqString(r?.labelEn, 200),
          maxH: reqMarks(r?.maxMarks),
        }));
        if (rubric.reduce((s, r) => s + r.maxH, 0) !== marksH) fail("VALIDATION");
        if (negativeH !== 0) fail("VALIDATION");
      } else {
        const raw = type === "true_false"
          ? [{ id: "true", textBn: "সত্য", textEn: "True" },
             { id: "false", textBn: "মিথ্যা", textEn: "False" }]
          : input.options;
        if (!Array.isArray(raw) || raw.length < 2 || raw.length > 10) fail("VALIDATION");
        const seen = new Set();
        options = raw.map((o) => {
          const oid = reqId(o?.id);
          if (seen.has(oid)) fail("VALIDATION");
          seen.add(oid);
          return { id: oid, textBn: reqString(o?.textBn, 500), textEn: reqString(o?.textEn, 500) };
        });
        const correct = type === "true_false"
          ? [input.correct === true ? "true" : input.correct === false ? "false" : fail("VALIDATION")]
          : input.correctOptionIds;
        if (!Array.isArray(correct) || correct.length === 0) fail("VALIDATION");
        correctOptionIds = [...new Set(correct.map((c) => reqId(c)))];
        if (correctOptionIds.some((c) => !seen.has(c))) fail("VALIDATION");
      }
      const position = optInt(input.position, 1, 10000,
        this.questionsOf(asm).length + 1);
      if (this.questionsOf(asm).some((q) => q.position === position)) fail("VALIDATION");
      const q = {
        id: randomUUID(), tenantId: a.tenantId, assessmentId: asm.id,
        type, position, marksH, negativeH, options, correctOptionIds,
        rubric, modelAnswer,
        promptBn: reqString(input.promptBn, 2000),
        promptEn: reqString(input.promptEn, 2000),
        explanationBn: optString(input.explanationBn, 2000),
        explanationEn: optString(input.explanationEn, 2000),
        questionBankRef: input.questionBankRef === undefined ? null : reqId(input.questionBankRef),
        voided: false, voidReason: null,
      };
      this.state.questions.push(q);
      this.touch(asm);
      // Audit detail carries no answer key.
      this.audit(a, asm.id, "question.added", { questionId: q.id, type });
      return this.questionView(a, asm, q);
    });
  }
  removeQuestion(actor, id, questionId) {
    const a = this.actor(actor);
    return this.mutate(a, () => {
      const asm = this.manager(a, id);
      if (asm.status !== "draft") fail("ASSESSMENT_LOCKED");
      const qid = reqId(questionId);
      const idx = this.state.questions.findIndex(
        (q) => q.tenantId === a.tenantId && q.assessmentId === asm.id && q.id === qid);
      if (idx < 0) fail("NOT_FOUND");
      this.state.questions.splice(idx, 1);
      this.touch(asm);
      this.audit(a, asm.id, "question.removed", { questionId: qid });
      return { removed: true, questionId: qid };
    });
  }
  publishAssessment(actor, id, input = {}) {
    const a = this.actor(actor);
    return this.mutate(a, () => {
      const asm = this.manager(a, id);
      this.checkVersion(asm, input.expectedVersion);
      if (asm.status !== "draft" && asm.status !== "closed") fail("INVALID_TRANSITION");
      const qs = this.questionsOf(asm).filter((q) => !q.voided);
      const missing = [];
      if (qs.length === 0) missing.push("questions");
      if (asm.kind === "written" && !qs.some((q) => q.type === "written")) missing.push("written_question");
      if (missing.length) fail("PUBLISH_GATE_FAILED", { missing });
      asm.status = "published";
      this.touch(asm);
      this.audit(a, asm.id, "assessment.published", { questionCount: qs.length });
      return this.assessmentView(a, asm);
    });
  }
  closeAssessment(actor, id, input = {}) {
    const a = this.actor(actor);
    return this.mutate(a, () => {
      const asm = this.manager(a, id);
      this.checkVersion(asm, input.expectedVersion);
      if (asm.status !== "published") fail("INVALID_TRANSITION");
      asm.status = "closed";
      this.touch(asm);
      this.audit(a, asm.id, "assessment.closed", {});
      return this.assessmentView(a, asm);
    });
  }
  publishResults(actor, id) {
    const a = this.actor(actor);
    return this.mutate(a, () => {
      const asm = this.manager(a, id);
      if (asm.status === "draft") fail("INVALID_TRANSITION");
      asm.resultsReleased = true;
      this.touch(asm);
      this.audit(a, asm.id, "results.published", {});
      return this.assessmentView(a, asm);
    });
  }
  voidQuestion(actor, id, questionId, input = {}) {
    const a = this.actor(actor);
    return this.mutate(a, () => {
      const asm = this.manager(a, id);
      if (asm.status === "draft") fail("INVALID_TRANSITION"); // draft: just remove it
      const reason = typeof input.reason === "string" && input.reason.trim()
        ? reqString(input.reason, 500) : fail("REASON_REQUIRED");
      const qid = reqId(questionId);
      const q = this.questionsOf(asm).find((x) => x.id === qid);
      if (!q) fail("NOT_FOUND");
      if (q.voided) fail("INVALID_TRANSITION");
      if (this.questionsOf(asm).filter((x) => !x.voided).length <= 1)
        fail("PUBLISH_GATE_FAILED", { missing: ["remaining_questions"] });
      q.voided = true;
      q.voidReason = reason;
      this.touch(asm);
      this.audit(a, asm.id, "question.voided", { questionId: qid, reason });
      return this.assessmentView(a, asm); // scores recompute on read
    });
  }
  getAssessment(actor, id) {
    const a = this.actor(actor);
    return this.assessmentView(a, this.visible(a, id));
  }
  listAssessments(actor, filter = {}) {
    const a = this.actor(actor);
    return this.state.assessments
      .filter((asm) => asm.tenantId === a.tenantId && this.canSee(a, asm))
      .filter((asm) => filter.courseId === undefined || asm.courseId === filter.courseId)
      .filter((asm) => filter.status === undefined || asm.status === filter.status)
      .map((asm) => this.assessmentView(a, asm));
  }

  // ---- attempts ---------------------------------------------------------
  async startAttempt(actor, id, input = {}) {
    const a = this.actor(actor);
    const preAsm = this.visible(a, id);
    const stale = this.attemptsOf(preAsm, a.userId).find((t) => t.status === "in_progress");
    if (stale) this.settleExpired(a, preAsm, stale);
    return this.mutateAsync(a, async () => {
      const asm = this.visible(a, id);
      if (a.isOps || a.role !== "learner") fail("FORBIDDEN");
      if (asm.status !== "published") fail("NOT_PUBLISHED");
      const nowMs = this.now();
      if (asm.opensAt && nowMs < Date.parse(asm.opensAt)) fail("NOT_OPEN");
      if (asm.closesAt && nowMs > Date.parse(asm.closesAt)) fail("NOT_OPEN");
      const mine = this.attemptsOf(asm, a.userId);
      const open = mine.find((t) => t.status === "in_progress");
      if (open) {
        return { ...this.resultView(a, asm, open), duplicate: true, resumed: true };
      }
      const used = this.attemptsOf(asm, a.userId).filter((t) => t.status !== "in_progress").length;
      if (used >= asm.maxAttempts) fail("ATTEMPT_LIMIT");
      if (asm.requiresEnrollment) {
        if (!this.courseAccess) fail("ACCESS_UNAVAILABLE");
        let ok;
        try { ok = await this.courseAccess(a.tenantId, asm.courseId, a.userId); }
        catch { fail("ACCESS_UNAVAILABLE"); }
        if (ok !== true) fail("NOT_ENROLLED");
      }
      const { value, duplicate } = this.idempotent(a, "startAttempt",
        input.idempotencyKey, { assessmentId: asm.id }, () => {
          const attempt = {
            id: randomUUID(), tenantId: a.tenantId, assessmentId: asm.id,
            learnerId: a.userId, attemptNo: used + 1, status: "in_progress",
            startedAt: new Date(nowMs).toISOString(),
            deadlineAt: asm.timeLimitSec
              ? new Date(nowMs + asm.timeLimitSec * 1000).toISOString() : null,
            submittedAt: null, version: 1,
          };
          this.state.attempts.push(attempt);
          this.audit(a, asm.id, "attempt.started", { attemptId: attempt.id, attemptNo: attempt.attemptNo });
          return this.resultView(a, asm, attempt);
        });
      return { ...value, duplicate };
    });
  }
  isExpired(asm, attempt) {
    return attempt.deadlineAt !== null &&
      this.now() > Date.parse(attempt.deadlineAt) + asm.graceSec * 1000;
  }
  expire(asm, attempt) {
    attempt.status = "expired";
    attempt.submittedAt = attempt.deadlineAt;
    attempt.version += 1;
  }
  // Expiry settles in its own mutation: a later failure in the caller's
  // mutation (ATTEMPT_CLOSED / ATTEMPT_LIMIT) must not roll it back.
  settleExpired(a, asm, attempt) {
    if (attempt.status !== "in_progress" || !this.isExpired(asm, attempt)) return false;
    this.mutate(a, () => {
      const row = this.attemptRow(a, attempt.id);
      if (row.status === "in_progress") {
        this.expire(asm, row);
        this.audit(a, asm.id, "attempt.expired", { attemptId: row.id });
      }
    });
    return true;
  }
  validateAnswers(asm, raw) {
    if (!Array.isArray(raw)) fail("VALIDATION");
    const qs = new Map(this.questionsOf(asm).filter((q) => !q.voided).map((q) => [q.id, q]));
    const seen = new Set();
    return raw.map((entry) => {
      const qid = reqId(entry?.questionId);
      const q = qs.get(qid);
      if (!q || seen.has(qid)) fail("VALIDATION");
      seen.add(qid);
      if (q.type === "written") {
        if (entry.selectedOptionIds !== undefined) fail("VALIDATION");
        const text = entry.text === undefined || entry.text === null
          ? null : reqString(entry.text, 20000);
        return { questionId: qid, selectedOptionIds: [], text };
      }
      if (entry.text !== undefined && entry.text !== null) fail("VALIDATION");
      const sel = entry.selectedOptionIds ?? [];
      if (!Array.isArray(sel)) fail("VALIDATION");
      const picked = [...new Set(sel.map((s) => reqId(s)))];
      if (picked.some((s) => !q.options.some((o) => o.id === s))) fail("VALIDATION");
      return { questionId: qid, selectedOptionIds: picked, text: null };
    });
  }
  saveAnswers(actor, attemptId, input = {}) {
    const a = this.actor(actor);
    const pre = this.attemptRow(a, attemptId);
    if (pre.learnerId !== a.userId) fail("NOT_FOUND");
    const preAsm = this.assessmentRow(a, pre.assessmentId);
    if (this.settleExpired(a, preAsm, pre)) fail("ATTEMPT_CLOSED");
    return this.mutate(a, () => {
      const attempt = this.attemptRow(a, attemptId);
      const asm = this.assessmentRow(a, attempt.assessmentId);
      if (attempt.status !== "in_progress") fail("ALREADY_SUBMITTED");
      const answers = this.validateAnswers(asm, input.answers ?? []);
      for (const ans of answers) {
        const existing = this.state.answers.find(
          (x) => x.tenantId === a.tenantId && x.attemptId === attempt.id && x.questionId === ans.questionId);
        if (existing) Object.assign(existing, ans);
        else this.state.answers.push({ tenantId: a.tenantId, attemptId: attempt.id, ...ans });
      }
      attempt.version += 1;
      return { attemptId: attempt.id, saved: answers.length,
        deadlineAt: attempt.deadlineAt, version: attempt.version };
    });
  }
  submitAttempt(actor, attemptId, input = {}) {
    const a = this.actor(actor);
    return this.mutate(a, () => {
      const attempt = this.attemptRow(a, attemptId);
      if (attempt.learnerId !== a.userId) fail("NOT_FOUND");
      const asm = this.assessmentRow(a, attempt.assessmentId);
      const payload = { attemptId: attempt.id, answers: input.answers ?? null };
      const { value, duplicate } = this.idempotent(a, "submitAttempt",
        input.idempotencyKey, payload, () => {
          if (attempt.status !== "in_progress") fail("ALREADY_SUBMITTED");
          if (input.answers !== undefined) {
            const answers = this.validateAnswers(asm, input.answers);
            // Final answers replace autosaved ones atomically.
            this.state.answers = this.state.answers.filter(
              (x) => !(x.tenantId === a.tenantId && x.attemptId === attempt.id));
            for (const ans of answers)
              this.state.answers.push({ tenantId: a.tenantId, attemptId: attempt.id, ...ans });
          }
          if (this.isExpired(asm, attempt)) {
            this.expire(asm, attempt); // late: autosaved/final answers, honest state
            this.audit(a, asm.id, "attempt.expired", { attemptId: attempt.id });
          } else {
            attempt.status = "submitted";
            attempt.submittedAt = new Date(this.now()).toISOString();
            attempt.version += 1;
            this.audit(a, asm.id, "attempt.submitted", { attemptId: attempt.id });
          }
          return this.resultView(a, asm, attempt);
        });
      // Held results stay hidden even in the submit response.
      if (asm.resultRelease === "manual" && !asm.resultsReleased) {
        return { attemptId: attempt.id, assessmentId: asm.id, status: attempt.status,
          submittedAt: attempt.submittedAt, resultsReleased: false, duplicate };
      }
      return { ...value, duplicate };
    });
  }
  getAttempt(actor, attemptId) {
    const a = this.actor(actor);
    const attempt = this.attemptRow(a, attemptId);
    const asm = this.assessmentRow(a, attempt.assessmentId);
    const own = attempt.learnerId === a.userId;
    const guardian = a.role === "guardian" && a.linkedLearnerIds.includes(attempt.learnerId);
    if (!own && !guardian && !this.isManager(a, asm)) fail("NOT_FOUND");
    if (guardian && attempt.status === "in_progress") fail("NOT_FOUND");
    this.assertResultVisible(a, asm, attempt);
    return this.resultView(a, asm, attempt);
  }
  markWritten(actor, attemptId, input = {}) {
    const a = this.actor(actor);
    return this.mutate(a, () => {
      const attempt = this.attemptRow(a, attemptId);
      const asm = this.assessmentRow(a, attempt.assessmentId);
      if (!this.isManager(a, asm)) fail("FORBIDDEN");
      if (attempt.learnerId === a.userId) fail("SELF_MARKING_FORBIDDEN");
      if (attempt.status === "in_progress") fail("INVALID_TRANSITION");
      this.checkVersion(attempt, input.expectedVersion);
      if (!Array.isArray(input.marks) || input.marks.length === 0) fail("VALIDATION");
      const qs = new Map(this.questionsOf(asm).map((q) => [q.id, q]));
      const seen = new Set();
      for (const entry of input.marks) {
        const qid = reqId(entry?.questionId);
        const q = qs.get(qid);
        if (!q || q.type !== "written" || q.voided || seen.has(qid)) fail("VALIDATION");
        seen.add(qid);
        const answer = this.state.answers.find(
          (x) => x.tenantId === a.tenantId && x.attemptId === attempt.id && x.questionId === qid);
        const earnedH = reqMarks(entry.earned, { allowZero: true });
        if (earnedH > q.marksH) fail("VALIDATION");
        if (!answer?.text && earnedH !== 0) fail("VALIDATION"); // blank earns 0 only
        const existing = this.state.marks.find(
          (x) => x.tenantId === a.tenantId && x.attemptId === attempt.id && x.questionId === qid);
        if (existing && existing.earnedH !== earnedH &&
            !(typeof input.reason === "string" && input.reason.trim()))
          fail("REASON_REQUIRED");
        const history = {
          id: randomUUID(), tenantId: a.tenantId, assessmentId: asm.id,
          attemptId: attempt.id, questionId: qid, markerId: a.userId,
          previousH: existing?.earnedH ?? null, earnedH,
          comment: optString(entry.comment, 1000),
          reason: optString(input.reason, 500),
          at: new Date(this.now()).toISOString(),
        };
        this.state.markingHistory.push(history);
        if (existing) { existing.earnedH = earnedH; existing.markerId = a.userId; }
        else this.state.marks.push({ tenantId: a.tenantId, attemptId: attempt.id,
          questionId: qid, earnedH, markerId: a.userId });
      }
      attempt.version += 1;
      this.audit(a, asm.id, "attempt.marked", { attemptId: attempt.id, count: seen.size });
      return this.resultView(a, asm, attempt);
    });
  }

  // ---- results ------------------------------------------------------------
  myResults(actor) {
    const a = this.actor(actor);
    const learnerIds = a.role === "guardian" ? a.linkedLearnerIds : [a.userId];
    const out = [];
    for (const asm of this.state.assessments.filter((x) => x.tenantId === a.tenantId)) {
      const mine = this.attemptsOf(asm).filter(
        (t) => learnerIds.includes(t.learnerId) && t.status !== "in_progress");
      if (!mine.length) continue;
      const released = asm.resultRelease === "immediate" || asm.resultsReleased;
      const scored = mine.map((t) => ({ t, s: this.scoreAttempt(asm, t) }));
      const complete = scored.filter((x) => x.s.complete);
      let counted = null;
      if (released && complete.length) {
        counted = asm.retakePolicy === "best"
          ? complete.reduce((b, x) => (x.s.percent > b.s.percent ? x : b))
          : complete[complete.length - 1];
      }
      out.push({
        assessmentId: asm.id, courseId: asm.courseId,
        titleBn: asm.titleBn, titleEn: asm.titleEn, kind: asm.kind,
        retakePolicy: asm.retakePolicy, resultsReleased: released,
        attemptsUsed: mine.length, maxAttempts: asm.maxAttempts,
        countedAttemptId: counted?.t.id ?? null,
        percent: counted?.s.percent ?? null,
        passed: counted?.s.passed ?? null,
        attempts: released ? mine.map((t) => this.resultView(a, asm, t)) : [],
      });
    }
    return out;
  }
  assessmentResults(actor, id) {
    const a = this.actor(actor);
    const asm = this.assessmentRow(a, id);
    if (a.isOps) {
      const attempts = this.attemptsOf(asm);
      return { assessmentId: asm.id, attemptCount: attempts.length,
        submittedCount: attempts.filter((t) => t.status !== "in_progress").length };
    }
    if (!this.isManager(a, asm)) fail("FORBIDDEN");
    return this.attemptsOf(asm)
      .filter((t) => t.status !== "in_progress")
      .map((t) => this.resultView(a, asm, t));
  }
  markingQueue(actor, id) {
    const a = this.actor(actor);
    const asm = this.manager(a, id);
    return this.attemptsOf(asm)
      .filter((t) => t.status !== "in_progress" && this.scoreAttempt(asm, t).pendingMarking > 0)
      .map((t) => this.resultView(a, asm, t));
  }
  counts(actor) {
    const a = this.actor(actor);
    const inTenant = (rows) => rows.filter((r) => r.tenantId === a.tenantId).length;
    return {
      assessments: inTenant(this.state.assessments),
      questions: inTenant(this.state.questions),
      attempts: inTenant(this.state.attempts),
      answers: inTenant(this.state.answers),
      marks: inTenant(this.state.marks),
      markingHistory: inTenant(this.state.markingHistory),
      audit: inTenant(this.state.audit),
    };
  }
}
