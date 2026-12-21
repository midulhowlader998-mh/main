// Question-bank service (steps 271-275): subject/chapter questions with
// type and difficulty, secret answer keys and explanations, review
// before publishable, source/licence provenance, duplicate detection,
// exam selection, and append-only version/audit history. School,
// college, madrasa, university, polytechnic and coaching share one
// shape; institution applicability is data, never a hard-coded form.
// In-memory reference store; migrations/ mirrors it in PostgreSQL
// (not yet run live). Actor comes from the host session argument only;
// tenant, role, author or status in caller payloads are never trusted.
//
// Hard rules:
// - The answer key (isCorrect, model answer, explanation) is never in
//   a student/guardian/staff/ops view, screen, audit detail or error,
//   and search never matches answer text (no oracle leak).
// - draft -> reviewed -> publishable, each step by someone other than
//   the author; review confirms child-appropriate language, publish
//   requires source + cleared licence + explanation + image present.
// - A question used in an exam is never edited or deleted (exam
//   history must not break); correction is a revised copy that
//   supersedes it, or retirement with a reason. No hard delete exists.
// - Copyrighted material without proven permission cannot publish:
//   licence "unknown"/"restricted" blocks, "licensed" needs a
//   permission reference.
import { randomUUID, createHash } from "node:crypto";
import { fail } from "./errors.js";

export const QUESTION_STATUSES = Object.freeze(
  ["draft", "reviewed", "publishable", "retired"]);
export const QUESTION_TYPES = Object.freeze(
  ["mcq", "true_false", "short_answer", "creative"]);
export const DIFFICULTIES = Object.freeze(["easy", "medium", "hard"]);
export const LICENCE_TYPES = Object.freeze(
  ["own", "public_domain", "licensed", "unknown", "restricted"]);
export const INSTITUTION_TYPES = Object.freeze([
  "school", "college", "madrasa", "university", "polytechnic", "coaching", "custom",
]);
const MANAGERS = new Set(["owner", "admin"]);
const ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const RATE_LIMIT = 120;
const RATE_WINDOW_MS = 60_000;

// Normalisation for duplicate detection: case/space/trailing
// punctuation only — math symbols and Bangla text stay significant.
const norm = (s) => String(s ?? "").trim().replace(/\s+/g, " ")
  .toLowerCase().replace(/[।.?!:;]+$/u, "");
const fingerprint = (obj) =>
  createHash("sha256").update(JSON.stringify(obj)).digest("hex");

function reqString(v, max) {
  if (typeof v !== "string") fail("VALIDATION");
  const t = v.trim().replace(/\s+/g, " ");
  if (!t || t.length > max) fail("VALIDATION");
  return t;
}
// Long stems keep their line breaks; only length/emptiness is checked.
function reqText(v, max) {
  if (typeof v !== "string") fail("VALIDATION");
  const t = v.trim();
  if (!t || t.length > max) fail("VALIDATION");
  return t;
}
function optString(v, max) {
  if (v === undefined || v === null) return null;
  return reqString(v, max);
}
function optText(v, max) {
  if (v === undefined || v === null) return null;
  return reqText(v, max);
}
function reqId(v) {
  if (typeof v !== "string" || !ID_RE.test(v)) fail("VALIDATION");
  return v;
}
function optId(v) {
  if (v === undefined || v === null) return null;
  return reqId(v);
}
function reqMarks(v) {
  if (typeof v !== "number" || !Number.isFinite(v) || v <= 0 || v > 100)
    fail("VALIDATION");
  if (Math.abs(Math.round(v * 100) - v * 100) > 1e-9) fail("VALIDATION");
  return Math.round(v * 100) / 100;
}
// At least one of the bn/en pair must be present; the other may be
// filled later. Screens fall back to whichever exists.
function langPair(bn, en, max, { required = true } = {}) {
  const b = optText(bn, max);
  const e = optText(en, max);
  if (required && !b && !e) fail("VALIDATION");
  return { bn: b, en: e };
}

export class QuestionBankService {
  constructor({ auditSink = null, now = () => Date.now() } = {}) {
    this.auditSink = auditSink;
    this.now = now;
    this.state = {
      questions: [], options: [], sources: [], examLinks: [],
      versions: [], audit: [], idempotency: [],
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
  audit(a, questionId, action, detail = {}) {
    const row = {
      id: randomUUID(), tenantId: a.tenantId, questionId,
      actorId: a.userId, role: a.role, action, detail,
      at: new Date(this.now()).toISOString(),
    };
    if (this.auditSink) {
      try { this.auditSink(structuredClone(row)); }
      catch { fail("AUDIT_UNAVAILABLE"); }
    }
    this.state.audit.push(row);
    return row;
  }
  recordVersion(a, q, action, reason = null) {
    this.state.versions.push({
      id: randomUUID(), tenantId: a.tenantId, questionId: q.id,
      version: q.version, status: q.status, action, reason,
      actorId: a.userId, at: new Date(this.now()).toISOString(),
    });
  }
  question(a, questionId) {
    const id = reqId(questionId);
    const q = this.state.questions.find(
      (x) => x.tenantId === a.tenantId && x.id === id);
    if (!q) fail("NOT_FOUND");
    return q;
  }
  optionsOf(questionId) {
    return this.state.options.filter((o) => o.questionId === questionId)
      .sort((x, y) => x.position - y.position);
  }
  sourceOf(questionId) {
    return this.state.sources.find((s) => s.questionId === questionId) ?? null;
  }
  linksOf(questionId) {
    return this.state.examLinks.filter((l) => l.questionId === questionId);
  }
  isManager(a) { return MANAGERS.has(a.role) && !a.isOps; }
  requireAuthorRole(a) {
    if (a.isOps || !(MANAGERS.has(a.role) || a.role === "teacher"))
      fail("FORBIDDEN");
  }
  touch(q) {
    q.version += 1;
    q.updatedAt = new Date(this.now()).toISOString();
  }
  checkVersion(q, expected) {
    if (expected !== undefined && expected !== null && expected !== q.version)
      fail("VERSION_CONFLICT");
  }
  idempotent(a, key, payload) {
    if (key === undefined || key === null) return null;
    const k = reqString(key, 128);
    const fp = fingerprint(payload);
    const prior = this.state.idempotency.find(
      (r) => r.tenantId === a.tenantId && r.actorId === a.userId && r.key === k);
    if (prior) {
      if (prior.fingerprint !== fp) fail("IDEMPOTENCY_CONFLICT");
      return { ...structuredClone(prior.result), duplicate: true };
    }
    return { key: k, fingerprint: fp };
  }
  rememberIdempotent(a, token, result) {
    if (!token || token.duplicate) return;
    this.state.idempotency.push({
      tenantId: a.tenantId, actorId: a.userId, key: token.key,
      fingerprint: token.fingerprint, result: structuredClone(result),
    });
  }

  // ---- visibility -----------------------------------------------------
  // Who may see the question at all. Another teacher's draft is
  // private to its author and managers; students/guardians/staff see
  // publishable questions only, so probing ids reveals nothing.
  visible(a, q) {
    if (this.isManager(a) || a.isOps) return true;
    if (q.authorId === a.userId && (a.role === "teacher" || MANAGERS.has(a.role)))
      return true;
    if (a.role === "teacher") return q.status !== "draft";
    return q.status === "publishable";
  }
  // Who may see the answer key. Never student/guardian/staff/ops.
  canSeeAnswer(a, q) {
    if (a.isOps) return false;
    if (this.isManager(a)) return true;
    if (a.role !== "teacher") return false;
    // A reviewer must see the key to review a draft; the visibility
    // gate above still keeps another teacher's draft out of get/list,
    // so the key is reachable only through the review queue.
    return true;
  }
  view(a, q) {
    const answer = this.canSeeAnswer(a, q);
    const source = this.sourceOf(q.id);
    const v = {
      id: q.id, subjectId: q.subjectId, chapterId: q.chapterId,
      subjectNameBn: q.subjectNameBn, subjectNameEn: q.subjectNameEn,
      chapterNameBn: q.chapterNameBn, chapterNameEn: q.chapterNameEn,
      courseId: q.courseId, institutionTypes: [...q.institutionTypes],
      type: q.type, difficulty: q.difficulty, status: q.status,
      stemBn: q.stemBn, stemEn: q.stemEn,
      imageRef: q.imageRef, requiresImage: q.requiresImage,
      imageMissing: q.requiresImage && !q.imageRef,
      defaultMarks: q.defaultMarks, version: q.version,
      supersedesId: q.supersedesId,
      options: this.optionsOf(q.id).map((o) => {
        const ov = {
          id: o.id, position: o.position, textBn: o.textBn, textEn: o.textEn,
        };
        if (answer) ov.isCorrect = o.isCorrect;
        return ov;
      }),
      source: source ? {
        title: source.title, author: source.author,
        licenceType: source.licenceType,
        ...(answer ? {
          licenceNote: source.licenceNote,
          permissionRef: source.permissionRef,
        } : {}),
      } : null,
      examSelectionCount: this.linksOf(q.id).length,
      createdAt: q.createdAt, updatedAt: q.updatedAt,
    };
    if (answer) {
      v.modelAnswerBn = q.modelAnswerBn;
      v.modelAnswerEn = q.modelAnswerEn;
      v.explanationBn = q.explanationBn;
      v.explanationEn = q.explanationEn;
      v.authorId = q.authorId;
      v.reviewedBy = q.reviewedBy;
      v.publishedBy = q.publishedBy;
    }
    return v;
  }
  getVisible(a, questionId) {
    const q = this.question(a, questionId);
    if (!this.visible(a, q)) fail("NOT_FOUND");
    return q;
  }

  // ---- validation of content ------------------------------------------
  validateOptions(type, rawOptions, existing = []) {
    if (type === "short_answer" || type === "creative") {
      if (rawOptions !== undefined && rawOptions !== null &&
          (!Array.isArray(rawOptions) || rawOptions.length))
        fail("VALIDATION");
      return [];
    }
    if (!Array.isArray(rawOptions)) fail("VALIDATION");
    if (type === "mcq" && (rawOptions.length < 2 || rawOptions.length > 8))
      fail("VALIDATION");
    if (type === "true_false" && rawOptions.length !== 2) fail("VALIDATION");
    const existingIds = new Set(existing.map((o) => o.id));
    const seenBn = new Set();
    const seenEn = new Set();
    let correct = 0;
    const options = rawOptions.map((raw, i) => {
      if (!raw || typeof raw !== "object") fail("VALIDATION");
      const text = langPair(raw.textBn, raw.textEn, 1000);
      for (const [seen, val] of [[seenBn, text.bn], [seenEn, text.en]]) {
        if (!val) continue;
        const n = norm(val);
        if (seen.has(n)) fail("DUPLICATE_OPTION");
        seen.add(n);
      }
      const isCorrect = raw.isCorrect === true;
      if (isCorrect) correct += 1;
      return {
        id: raw.id && existingIds.has(raw.id) ? raw.id : randomUUID(),
        position: i + 1, textBn: text.bn, textEn: text.en, isCorrect,
      };
    });
    if (correct === 0) fail("NO_CORRECT_ANSWER");
    if (correct > 1) fail("MULTIPLE_CORRECT_ANSWERS");
    return options;
  }
  validateSource(raw) {
    if (raw === undefined || raw === null) return null;
    if (typeof raw !== "object") fail("VALIDATION");
    const licenceType = reqString(raw.licenceType, 40);
    if (!LICENCE_TYPES.includes(licenceType)) fail("VALIDATION");
    return {
      title: reqString(raw.title, 300),
      author: optString(raw.author, 200),
      licenceType,
      licenceNote: optString(raw.licenceNote, 500),
      permissionRef: optString(raw.permissionRef, 200),
    };
  }
  validateContent(input, existing = null) {
    const type = reqString(input.type ?? existing?.type, 40);
    if (!QUESTION_TYPES.includes(type)) fail("VALIDATION");
    const difficulty = reqString(input.difficulty ?? existing?.difficulty, 40);
    if (!DIFFICULTIES.includes(difficulty)) fail("VALIDATION");
    const stem = langPair(
      input.stemBn !== undefined ? input.stemBn : existing?.stemBn,
      input.stemEn !== undefined ? input.stemEn : existing?.stemEn, 5000);
    const model = langPair(
      input.modelAnswerBn !== undefined ? input.modelAnswerBn : existing?.modelAnswerBn,
      input.modelAnswerEn !== undefined ? input.modelAnswerEn : existing?.modelAnswerEn,
      5000, { required: type === "short_answer" || type === "creative" });
    if ((type === "mcq" || type === "true_false") && (model.bn || model.en))
      fail("VALIDATION");
    const explanation = langPair(
      input.explanationBn !== undefined ? input.explanationBn : existing?.explanationBn,
      input.explanationEn !== undefined ? input.explanationEn : existing?.explanationEn,
      5000, { required: false });
    let institutionTypes = input.institutionTypes ?? existing?.institutionTypes
      ?? [...INSTITUTION_TYPES];
    if (!Array.isArray(institutionTypes) || !institutionTypes.length ||
        institutionTypes.some((t) => !INSTITUTION_TYPES.includes(t)))
      fail("VALIDATION");
    institutionTypes = [...new Set(institutionTypes)];
    return {
      subjectId: reqId(input.subjectId ?? existing?.subjectId),
      chapterId: reqId(input.chapterId ?? existing?.chapterId),
      subjectNameBn: input.subjectNameBn !== undefined
        ? optString(input.subjectNameBn, 120) : existing?.subjectNameBn ?? null,
      subjectNameEn: input.subjectNameEn !== undefined
        ? optString(input.subjectNameEn, 120) : existing?.subjectNameEn ?? null,
      chapterNameBn: input.chapterNameBn !== undefined
        ? optString(input.chapterNameBn, 120) : existing?.chapterNameBn ?? null,
      chapterNameEn: input.chapterNameEn !== undefined
        ? optString(input.chapterNameEn, 120) : existing?.chapterNameEn ?? null,
      courseId: input.courseId !== undefined
        ? optId(input.courseId) : existing?.courseId ?? null,
      institutionTypes, type, difficulty,
      stemBn: stem.bn, stemEn: stem.en,
      modelAnswerBn: model.bn, modelAnswerEn: model.en,
      explanationBn: explanation.bn, explanationEn: explanation.en,
      imageRef: input.imageRef !== undefined
        ? optString(input.imageRef, 300) : existing?.imageRef ?? null,
      requiresImage: input.requiresImage !== undefined
        ? input.requiresImage === true : existing?.requiresImage ?? false,
      defaultMarks: input.defaultMarks !== undefined
        ? reqMarks(input.defaultMarks) : existing?.defaultMarks ?? 1,
    };
  }
  // Same normalised stem in the same subject (either language) is a
  // duplicate, whatever chapter it was filed under. A revised copy may
  // duplicate the question it supersedes (and its ancestors) only.
  checkDuplicate(a, data, selfId = null, supersedesId = null) {
    const exempt = new Set();
    let cursor = supersedesId;
    while (cursor) {
      exempt.add(cursor);
      cursor = this.state.questions.find((q) => q.id === cursor)?.supersedesId;
    }
    const stems = [norm(data.stemBn), norm(data.stemEn)].filter(Boolean);
    const clash = this.state.questions.some((q) =>
      q.tenantId === a.tenantId && q.id !== selfId && !exempt.has(q.id) &&
      q.subjectId === data.subjectId && q.status !== "retired" &&
      [norm(q.stemBn), norm(q.stemEn)].filter(Boolean)
        .some((s) => stems.includes(s)));
    if (clash) fail("DUPLICATE_QUESTION");
  }
  insertQuestion(a, data, options, source, supersedesId = null) {
    const q = {
      id: randomUUID(), tenantId: a.tenantId, ...data,
      status: "draft", version: 1, authorId: a.userId,
      reviewedBy: null, publishedBy: null, supersedesId,
      createdAt: new Date(this.now()).toISOString(),
      updatedAt: new Date(this.now()).toISOString(),
    };
    this.state.questions.push(q);
    for (const o of options)
      this.state.options.push({ ...o, tenantId: a.tenantId, questionId: q.id });
    if (source)
      this.state.sources.push({
        id: randomUUID(), tenantId: a.tenantId, questionId: q.id, ...source,
      });
    return q;
  }

  // ---- create / edit ----------------------------------------------------
  createQuestion(actor, input = {}) {
    const a = this.actor(actor);
    this.requireAuthorRole(a);
    return this.mutate(a, () => {
      const data = this.validateContent(input);
      const options = this.validateOptions(data.type, input.options);
      const source = this.validateSource(input.source);
      const token = this.idempotent(a, input.idempotencyKey, {
        data, source,
        options: options.map(({ position, textBn, textEn, isCorrect }) =>
          ({ position, textBn, textEn, isCorrect })),
      });
      if (token?.duplicate) return token;
      this.checkDuplicate(a, data);
      const q = this.insertQuestion(a, data, options, source);
      this.recordVersion(a, q, "question.create");
      this.audit(a, q.id, "question.create",
        { subjectId: data.subjectId, chapterId: data.chapterId, type: data.type });
      const result = this.view(a, q);
      this.rememberIdempotent(a, token, result);
      return result;
    });
  }

  updateQuestion(actor, questionId, input = {}) {
    const a = this.actor(actor);
    this.requireAuthorRole(a);
    return this.mutate(a, () => {
      const q = this.getVisible(a, questionId);
      if (q.authorId !== a.userId && !this.isManager(a)) fail("FORBIDDEN");
      if (this.linksOf(q.id).length) fail("QUESTION_IN_USE");
      if (q.status !== "draft") fail("QUESTION_LOCKED");
      this.checkVersion(q, input.expectedVersion);
      const data = this.validateContent(input, q);
      const existing = this.optionsOf(q.id);
      const options = input.options !== undefined || data.type !== q.type
        ? this.validateOptions(data.type, input.options, existing)
        : existing.map((o) => ({ ...o }));
      const source = input.source !== undefined
        ? this.validateSource(input.source) : this.sourceOf(q.id);
      this.checkDuplicate(a, data, q.id, q.supersedesId);
      Object.assign(q, data);
      this.state.options = this.state.options.filter((o) => o.questionId !== q.id);
      for (const o of options)
        this.state.options.push({
          id: o.id, tenantId: a.tenantId, questionId: q.id,
          position: o.position, textBn: o.textBn, textEn: o.textEn,
          isCorrect: o.isCorrect,
        });
      this.state.sources = this.state.sources.filter((s) => s.questionId !== q.id);
      if (source)
        this.state.sources.push({
          id: randomUUID(), tenantId: a.tenantId, questionId: q.id,
          title: source.title, author: source.author,
          licenceType: source.licenceType, licenceNote: source.licenceNote,
          permissionRef: source.permissionRef,
        });
      this.touch(q);
      this.recordVersion(a, q, "question.update");
      this.audit(a, q.id, "question.update", { version: q.version });
      return this.view(a, q);
    });
  }

  // Correction path for a used/published question: a new draft that
  // supersedes it. The original (and its exam links) is untouched.
  reviseQuestion(actor, questionId, input = {}) {
    const a = this.actor(actor);
    this.requireAuthorRole(a);
    return this.mutate(a, () => {
      const q = this.getVisible(a, questionId);
      if (q.authorId !== a.userId && !this.isManager(a)) fail("FORBIDDEN");
      if (q.status === "draft") fail("QUESTION_LOCKED");
      const reason = optString(input.reason, 500);
      if (!reason) fail("REASON_REQUIRED");
      const data = this.validateContent({}, q);
      const options = this.optionsOf(q.id).map((o) => ({
        id: randomUUID(), position: o.position, textBn: o.textBn,
        textEn: o.textEn, isCorrect: o.isCorrect,
      }));
      const src = this.sourceOf(q.id);
      const source = src ? {
        title: src.title, author: src.author, licenceType: src.licenceType,
        licenceNote: src.licenceNote, permissionRef: src.permissionRef,
      } : null;
      const copy = this.insertQuestion(a, data, options, source, q.id);
      this.recordVersion(a, copy, "question.revise", reason);
      this.audit(a, copy.id, "question.revise", { supersedesId: q.id });
      return this.view(a, copy);
    });
  }

  // ---- review / publish / retire ----------------------------------------
  transition(actor, questionId, input = {}) {
    const a = this.actor(actor);
    this.requireAuthorRole(a);
    return this.mutate(a, () => {
      // Raw fetch, not getVisible: a reviewer must act on another
      // teacher's draft (the review queue already lists it to
      // teachers). The per-transition checks below still enforce
      // author/manager/self-review rules.
      const q = this.question(a, questionId);
      const to = reqString(input.to, 40);
      this.checkVersion(q, input.expectedVersion);
      const reason = optString(input.reason, 500);
      const from = q.status;
      const allowed = {
        draft: ["reviewed", "retired"],
        reviewed: ["publishable", "draft", "retired"],
        publishable: ["draft", "retired"],
        retired: [],
      };
      if (!allowed[from].includes(to)) fail("INVALID_TRANSITION");
      if (to === "reviewed") {
        if (q.authorId === a.userId) fail("SELF_REVIEW");
        if (input.childLanguageChecked !== true)
          fail("CHILD_LANGUAGE_REVIEW_REQUIRED");
        if (!q.explanationBn && !q.explanationEn) fail("EXPLANATION_REQUIRED");
        q.reviewedBy = a.userId;
      }
      if (to === "publishable") {
        if (!this.isManager(a)) fail("FORBIDDEN");
        if (q.authorId === a.userId) fail("SELF_REVIEW");
        const source = this.sourceOf(q.id);
        if (!source) fail("SOURCE_REQUIRED");
        if (source.licenceType === "unknown" || source.licenceType === "restricted")
          fail("LICENCE_NOT_CLEARED");
        if (source.licenceType === "licensed" && !source.permissionRef)
          fail("LICENCE_NOT_CLEARED");
        if (q.requiresImage && !q.imageRef) fail("IMAGE_MISSING");
        q.publishedBy = a.userId;
      }
      if (to === "draft") {
        // Sent back / unpublished for correction: reason always, and a
        // question already used in an exam can never reopen in place.
        if (!reason) fail("REASON_REQUIRED");
        if (this.linksOf(q.id).length) fail("QUESTION_IN_USE");
        if (from === "publishable" && !this.isManager(a)) fail("FORBIDDEN");
        q.reviewedBy = null;
        q.publishedBy = null;
      }
      if (to === "retired") {
        if (!reason) fail("REASON_REQUIRED");
        if (q.authorId !== a.userId && !this.isManager(a)) fail("FORBIDDEN");
      }
      q.status = to;
      this.touch(q);
      this.recordVersion(a, q, `question.transition.${to}`, reason);
      this.audit(a, q.id, "question.transition", { from, to });
      return this.view(a, q);
    });
  }

  reviewQueue(actor) {
    const a = this.actor(actor);
    this.requireAuthorRole(a);
    return this.state.questions
      .filter((q) => q.tenantId === a.tenantId && q.status === "draft" &&
        q.authorId !== a.userId)
      .map((q) => this.view(a, q));
  }

  // ---- exam selection -----------------------------------------------------
  // Only publishable questions, batch-atomic, positions unique per
  // exam. The selection list itself is exam-paper material: teacher /
  // manager only, never student/guardian/staff/ops.
  selectForExam(actor, input = {}) {
    const a = this.actor(actor);
    this.requireAuthorRole(a);
    return this.mutate(a, () => {
      const examId = reqId(input.examId);
      if (!Array.isArray(input.entries) || !input.entries.length ||
          input.entries.length > 500)
        fail("VALIDATION");
      const token = this.idempotent(a, input.idempotencyKey,
        { examId, entries: input.entries });
      if (token?.duplicate) return token;
      const existing = this.state.examLinks.filter(
        (l) => l.tenantId === a.tenantId && l.examId === examId);
      const takenQuestions = new Set(existing.map((l) => l.questionId));
      const takenPositions = new Set(existing.map((l) => l.position));
      const seenQ = new Set();
      const seenP = new Set();
      const prepared = input.entries.map((entry) => {
        if (!entry || typeof entry !== "object") fail("VALIDATION");
        const q = this.question(a, entry.questionId);
        if (q.status !== "publishable") fail("NOT_PUBLISHABLE");
        if (!Number.isInteger(entry.position) || entry.position < 1 ||
            entry.position > 10000)
          fail("VALIDATION");
        const marks = entry.marks !== undefined
          ? reqMarks(entry.marks) : q.defaultMarks;
        if (takenQuestions.has(q.id) || seenQ.has(q.id))
          fail("DUPLICATE_SELECTION");
        if (takenPositions.has(entry.position) || seenP.has(entry.position))
          fail("VALIDATION");
        seenQ.add(q.id);
        seenP.add(entry.position);
        return { q, position: entry.position, marks };
      });
      const links = prepared.map((p) => {
        const link = {
          id: randomUUID(), tenantId: a.tenantId, examId,
          questionId: p.q.id, position: p.position, marks: p.marks,
          selectedBy: a.userId, at: new Date(this.now()).toISOString(),
        };
        this.state.examLinks.push(link);
        this.audit(a, p.q.id, "question.select", { examId, position: p.position });
        return link;
      });
      const result = {
        examId,
        selected: links.length,
        totalMarks: Math.round(links.reduce((t, l) => t + l.marks, 0) * 100) / 100,
        entries: links.map((l) => ({
          id: l.id, questionId: l.questionId,
          position: l.position, marks: l.marks,
        })),
      };
      this.rememberIdempotent(a, token, result);
      return result;
    });
  }
  listSelections(actor, examId) {
    const a = this.actor(actor);
    this.requireAuthorRole(a);
    const id = reqId(examId);
    return this.state.examLinks
      .filter((l) => l.tenantId === a.tenantId && l.examId === id)
      .sort((x, y) => x.position - y.position)
      .map((l) => {
        const q = this.state.questions.find((x) => x.id === l.questionId);
        return {
          id: l.id, examId: l.examId, questionId: l.questionId,
          position: l.position, marks: l.marks,
          questionStatus: q?.status ?? null,
          stemBn: q?.stemBn ?? null, stemEn: q?.stemEn ?? null,
        };
      });
  }
  removeSelection(actor, linkId) {
    const a = this.actor(actor);
    this.requireAuthorRole(a);
    return this.mutate(a, () => {
      const id = reqId(linkId);
      const link = this.state.examLinks.find(
        (l) => l.tenantId === a.tenantId && l.id === id);
      if (!link) fail("NOT_FOUND");
      this.state.examLinks = this.state.examLinks.filter((l) => l.id !== id);
      this.audit(a, link.questionId, "question.deselect", { examId: link.examId });
      return { removed: true, questionId: link.questionId, examId: link.examId };
    });
  }

  // ---- reads --------------------------------------------------------------
  getQuestion(actor, questionId) {
    const a = this.actor(actor);
    return this.view(a, this.getVisible(a, questionId));
  }
  listQuestions(actor, filter = {}) {
    const a = this.actor(actor);
    const limit = filter.limit === undefined ? 50 : Number(filter.limit);
    const offset = filter.offset === undefined ? 0 : Number(filter.offset);
    if (!Number.isInteger(limit) || limit < 1 || limit > 200 ||
        !Number.isInteger(offset) || offset < 0)
      fail("VALIDATION");
    const needle = filter.q ? norm(reqString(filter.q, 200)) : null;
    const rows = this.state.questions
      .filter((q) => q.tenantId === a.tenantId && this.visible(a, q))
      .filter((q) => !filter.subjectId || q.subjectId === filter.subjectId)
      .filter((q) => !filter.chapterId || q.chapterId === filter.chapterId)
      .filter((q) => !filter.type || q.type === filter.type)
      .filter((q) => !filter.difficulty || q.difficulty === filter.difficulty)
      .filter((q) => !filter.status || q.status === filter.status)
      .filter((q) => !filter.courseId || q.courseId === filter.courseId)
      // Search matches stem and subject/chapter names only — never
      // explanation or model-answer text (answer oracle leak).
      .filter((q) => !needle || [
        q.stemBn, q.stemEn, q.subjectNameBn, q.subjectNameEn,
        q.chapterNameBn, q.chapterNameEn,
      ].some((s) => s && norm(s).includes(needle)));
    return {
      total: rows.length,
      items: rows.slice(offset, offset + limit).map((q) => this.view(a, q)),
    };
  }
  history(actor, questionId) {
    const a = this.actor(actor);
    const q = this.getVisible(a, questionId);
    if (!this.canSeeAnswer(a, q)) fail("FORBIDDEN");
    return this.state.versions
      .filter((v) => v.questionId === q.id)
      .map((v) => ({
        version: v.version, status: v.status, action: v.action,
        reason: v.reason, actorId: v.actorId, at: v.at,
      }));
  }
  auditTrail(actor, questionId) {
    const a = this.actor(actor);
    const q = this.question(a, questionId);
    if (!this.isManager(a) && !a.isOps) fail("FORBIDDEN");
    return this.state.audit
      .filter((r) => r.questionId === q.id)
      .map((r) => ({
        id: r.id, actorId: r.actorId, role: r.role,
        action: r.action, detail: r.detail, at: r.at,
      }));
  }
  counts(actor) {
    const a = this.actor(actor);
    if (!this.isManager(a) && !a.isOps && a.role !== "teacher")
      fail("FORBIDDEN");
    const rows = this.state.questions.filter(
      (q) => q.tenantId === a.tenantId &&
        (this.isManager(a) || a.isOps || this.visible(a, q)));
    const byStatus = Object.fromEntries(
      QUESTION_STATUSES.map((s) => [s, rows.filter((q) => q.status === s).length]));
    const withSource = rows.filter((q) => this.sourceOf(q.id)).length;
    const ids = new Set(rows.map((q) => q.id));
    return {
      questions: rows.length,
      byStatus,
      reviewedOrBeyond: byStatus.reviewed + byStatus.publishable,
      withSource,
      sourceRatio: rows.length
        ? Math.round((withSource / rows.length) * 10000) / 10000 : 0,
      examSelections: this.state.examLinks.filter(
        (l) => l.tenantId === a.tenantId && ids.has(l.questionId)).length,
      versions: this.state.versions.filter(
        (v) => v.tenantId === a.tenantId && ids.has(v.questionId)).length,
      audit: this.state.audit.filter(
        (r) => r.tenantId === a.tenantId && ids.has(r.questionId)).length,
    };
  }
}
