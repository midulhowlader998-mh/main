// Institution exam service (steps 261-265): exam creation, subject and
// full-marks distribution, question-paper link (opaque ref, managers
// only), candidate list, evaluator-only mark entry with append-only
// history, and the draft -> running -> marking -> completed flow for
// school/college/madrasa/university/polytechnic/coaching alike (the
// institution type is data, never a hard-coded shape). Distinct from
// the online MCQ/CQ attempt module beside it. In-memory reference
// store; migrations/ mirrors it in PostgreSQL (not yet run live).
// Actor comes from the host session argument only; tenant, role or
// status in caller payloads are never trusted. Student/guardian scope
// comes from host-session studentId/childStudentIds claims.
import { randomUUID, createHash } from "node:crypto";
import { fail } from "./errors.js";

export const EXAM_STATUSES = Object.freeze(["draft", "running", "marking", "completed"]);
export const INSTITUTION_TYPES = Object.freeze([
  "school", "college", "madrasa", "university", "polytechnic", "coaching", "custom",
]);
const TRANSITIONS = { draft: ["running"], running: ["marking"], marking: ["completed"], completed: [] };
const MANAGERS = new Set(["owner", "admin"]);
const READ_ALL = new Set(["owner", "admin", "staff"]);
const ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const RATE_LIMIT = 120;
const RATE_WINDOW_MS = 60_000;

const norm = (s) => s.trim().replace(/\s+/g, " ").toLowerCase();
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
function optId(v) {
  if (v === undefined || v === null) return null;
  return reqId(v);
}
function reqDate(v) {
  if (typeof v !== "string" || !DATE_RE.test(v)) fail("VALIDATION");
  const d = new Date(`${v}T00:00:00Z`);
  if (Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== v) fail("VALIDATION");
  return v;
}
function optDate(v) {
  if (v === undefined || v === null) return null;
  return reqDate(v);
}
// Marks may be fractional (e.g. 12.5) but only to two decimals, so a
// stored mark never carries float noise into a result computation.
function reqMarks(v, { allowZero }) {
  if (typeof v !== "number" || !Number.isFinite(v)) fail("VALIDATION");
  if (v < 0 || v > 1000 || (!allowZero && v === 0)) fail("VALIDATION");
  if (Math.round(v * 100) !== v * 100 && Math.abs(Math.round(v * 100) - v * 100) > 1e-9)
    fail("VALIDATION");
  return Math.round(v * 100) / 100;
}

export class InstitutionExamService {
  constructor({ auditSink = null, now = () => Date.now() } = {}) {
    this.auditSink = auditSink;
    this.now = now;
    this.state = { exams: [], subjects: [], candidates: [], marks: [], markHistory: [], audit: [], idempotency: [] };
    this.rate = new Map();
  }

  // ---- actor / guards -------------------------------------------------
  actor(actor) {
    if (!actor || typeof actor !== "object") fail("UNAUTHENTICATED");
    const tenantId = reqId(actor.tenantId);
    const userId = reqId(actor.userId);
    const role = reqString(actor.role, 40);
    const childStudentIds = Array.isArray(actor.childStudentIds)
      ? actor.childStudentIds.filter((x) => typeof x === "string" && ID_RE.test(x))
      : [];
    return {
      tenantId, userId, role,
      isOps: actor.isOps === true,
      studentId: optId(actor.studentId),
      childStudentIds,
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
  audit(a, examId, action, detail = {}) {
    const row = {
      id: randomUUID(), tenantId: a.tenantId, examId, actorId: a.userId,
      role: a.role, action, detail, at: new Date(this.now()).toISOString(),
    };
    if (this.auditSink) {
      try { this.auditSink(structuredClone(row)); }
      catch { fail("AUDIT_UNAVAILABLE"); }
    }
    this.state.audit.push(row);
    return row;
  }
  exam(a, examId) {
    const id = reqId(examId);
    const exam = this.state.exams.find((e) => e.tenantId === a.tenantId && e.id === id);
    if (!exam) fail("NOT_FOUND");
    return exam;
  }
  subjectsOf(examId) { return this.state.subjects.filter((s) => s.examId === examId); }
  candidatesOf(examId) { return this.state.candidates.filter((c) => c.examId === examId); }
  marksOf(examId) { return this.state.marks.filter((m) => m.examId === examId); }
  requireManager(a) {
    if (a.isOps || !MANAGERS.has(a.role)) fail("FORBIDDEN");
  }
  touch(exam) {
    exam.version += 1;
    exam.updatedAt = new Date(this.now()).toISOString();
  }
  checkVersion(exam, expected) {
    if (expected !== undefined && expected !== null && expected !== exam.version)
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

  // ---- views ----------------------------------------------------------
  subjectView(s, { questionPaper }) {
    const v = {
      id: s.id, subjectId: s.subjectId, nameBn: s.nameBn, nameEn: s.nameEn,
      fullMarks: s.fullMarks, passMarks: s.passMarks, examDate: s.examDate,
      evaluatorTeacherId: s.evaluatorTeacherId,
    };
    if (questionPaper) v.questionPaperRef = s.questionPaperRef;
    return v;
  }
  markView(m) {
    return {
      id: m.id, candidateId: m.candidateId, subjectId: m.subjectId,
      studentId: m.studentId, absent: m.absent, score: m.score,
      evaluatorTeacherId: m.evaluatorTeacherId, updatedAt: m.updatedAt,
    };
  }
  // Role-scoped read. Returns null when the actor has no business
  // seeing this exam at all (caller turns that into NOT_FOUND, so a
  // child candidate list never leaks by probing ids).
  view(a, exam) {
    const subjects = this.subjectsOf(exam.id);
    const candidates = this.candidatesOf(exam.id);
    const marks = this.marksOf(exam.id);
    const base = {
      id: exam.id, institutionId: exam.institutionId,
      institutionType: exam.institutionType, classId: exam.classId,
      academicYear: exam.academicYear, nameBn: exam.nameBn, nameEn: exam.nameEn,
      examType: exam.examType, status: exam.status, version: exam.version,
      startsOn: exam.startsOn, endsOn: exam.endsOn,
      subjectCount: subjects.length, candidateCount: candidates.length,
      totalFullMarks: Math.round(subjects.reduce((t, s) => t + s.fullMarks, 0) * 100) / 100,
    };
    if (READ_ALL.has(a.role) || a.isOps) {
      const qp = MANAGERS.has(a.role) && !a.isOps;
      return {
        ...base,
        subjects: subjects.map((s) => this.subjectView(s, { questionPaper: qp })),
        candidates: candidates.map((c) => ({ id: c.id, studentId: c.studentId, roll: c.roll })),
        marks: marks.map((m) => this.markView(m)),
        markCount: marks.length,
      };
    }
    if (a.role === "teacher") {
      const own = subjects.filter((s) => s.evaluatorTeacherId === a.userId);
      if (!own.length) return null;
      const ownIds = new Set(own.map((s) => s.id));
      return {
        ...base,
        subjects: own.map((s) => this.subjectView(s, { questionPaper: false })),
        candidates: candidates.map((c) => ({ id: c.id, studentId: c.studentId, roll: c.roll })),
        marks: marks.filter((m) => ownIds.has(m.subjectId)).map((m) => this.markView(m)),
        markCount: marks.filter((m) => ownIds.has(m.subjectId)).length,
      };
    }
    if (a.role === "student" || a.role === "guardian") {
      const mine = a.role === "student"
        ? (a.studentId ? [a.studentId] : [])
        : a.childStudentIds;
      const ownCandidates = candidates.filter((c) => mine.includes(c.studentId));
      if (!ownCandidates.length) return null;
      const ownIds = new Set(ownCandidates.map((c) => c.id));
      // Marks are visible to the candidate/guardian only once the exam
      // is completed; before that the honest state is "not yet".
      const visibleMarks = exam.status === "completed"
        ? marks.filter((m) => ownIds.has(m.candidateId)).map((m) => this.markView(m))
        : [];
      return {
        ...base,
        subjects: subjects.map((s) => this.subjectView(s, { questionPaper: false })),
        candidates: ownCandidates.map((c) => ({ id: c.id, studentId: c.studentId, roll: c.roll })),
        marks: visibleMarks,
        markCount: visibleMarks.length,
        marksVisible: exam.status === "completed",
      };
    }
    return null;
  }

  // ---- exam lifecycle -------------------------------------------------
  createExam(actor, input = {}) {
    const a = this.actor(actor);
    this.requireManager(a);
    return this.mutate(a, () => {
      const data = {
        institutionId: reqId(input.institutionId),
        institutionType: reqString(input.institutionType, 40),
        classId: reqId(input.classId),
        academicYear: input.academicYear,
        nameBn: reqString(input.nameBn, 120),
        nameEn: reqString(input.nameEn, 120),
        examType: reqString(input.examType, 60),
        startsOn: optDate(input.startsOn),
        endsOn: optDate(input.endsOn),
      };
      if (!INSTITUTION_TYPES.includes(data.institutionType)) fail("VALIDATION");
      if (!Number.isInteger(data.academicYear) || data.academicYear < 2000 || data.academicYear > 2100)
        fail("VALIDATION");
      if (data.startsOn && data.endsOn && data.endsOn < data.startsOn) fail("VALIDATION");
      const token = this.idempotent(a, input.idempotencyKey, data);
      if (token?.duplicate) return token;
      const clash = this.state.exams.some((e) =>
        e.tenantId === a.tenantId && e.institutionId === data.institutionId &&
        e.classId === data.classId && e.academicYear === data.academicYear &&
        (norm(e.nameBn) === norm(data.nameBn) || norm(e.nameEn) === norm(data.nameEn)));
      if (clash) fail("DUPLICATE_NAME");
      const exam = {
        id: randomUUID(), tenantId: a.tenantId, ...data,
        status: "draft", version: 1, createdBy: a.userId,
        createdAt: new Date(this.now()).toISOString(),
        updatedAt: new Date(this.now()).toISOString(),
      };
      this.state.exams.push(exam);
      this.audit(a, exam.id, "exam.create", { classId: data.classId });
      const result = this.view(a, exam);
      this.rememberIdempotent(a, token, result);
      return result;
    });
  }

  updateExam(actor, examId, input = {}) {
    const a = this.actor(actor);
    this.requireManager(a);
    return this.mutate(a, () => {
      const exam = this.exam(a, examId);
      if (exam.status !== "draft") fail("EXAM_LOCKED");
      this.checkVersion(exam, input.expectedVersion);
      if (input.nameBn !== undefined) exam.nameBn = reqString(input.nameBn, 120);
      if (input.nameEn !== undefined) exam.nameEn = reqString(input.nameEn, 120);
      if (input.examType !== undefined) exam.examType = reqString(input.examType, 60);
      if (input.startsOn !== undefined) exam.startsOn = optDate(input.startsOn);
      if (input.endsOn !== undefined) exam.endsOn = optDate(input.endsOn);
      if (exam.startsOn && exam.endsOn && exam.endsOn < exam.startsOn) fail("VALIDATION");
      const clash = this.state.exams.some((e) =>
        e.id !== exam.id && e.tenantId === a.tenantId &&
        e.institutionId === exam.institutionId && e.classId === exam.classId &&
        e.academicYear === exam.academicYear &&
        (norm(e.nameBn) === norm(exam.nameBn) || norm(e.nameEn) === norm(exam.nameEn)));
      if (clash) fail("DUPLICATE_NAME");
      this.touch(exam);
      this.audit(a, exam.id, "exam.update", {});
      return this.view(a, exam);
    });
  }

  transition(actor, examId, input = {}) {
    const a = this.actor(actor);
    this.requireManager(a);
    return this.mutate(a, () => {
      const exam = this.exam(a, examId);
      const to = reqString(input.to, 40);
      if (!TRANSITIONS[exam.status].includes(to)) fail("INVALID_TRANSITION");
      this.checkVersion(exam, input.expectedVersion);
      const subjects = this.subjectsOf(exam.id);
      const candidates = this.candidatesOf(exam.id);
      if (to === "running" && (!subjects.length || !candidates.length)) fail("EMPTY_EXAM");
      if (to === "marking") {
        const missing = subjects.filter((s) => !s.evaluatorTeacherId);
        if (missing.length) fail("EVALUATOR_MISSING", { subjectIds: missing.map((s) => s.id) });
      }
      if (to === "completed") {
        const marks = this.marksOf(exam.id);
        const have = new Set(marks.map((m) => `${m.candidateId}:${m.subjectId}`));
        let missing = 0;
        for (const c of candidates)
          for (const s of subjects)
            if (!have.has(`${c.id}:${s.id}`)) missing += 1;
        if (missing) fail("INCOMPLETE_MARKS", { missing });
      }
      exam.status = to;
      this.touch(exam);
      this.audit(a, exam.id, "exam.transition", { to });
      return this.view(a, exam);
    });
  }

  // ---- subjects -------------------------------------------------------
  addSubject(actor, examId, input = {}) {
    const a = this.actor(actor);
    this.requireManager(a);
    return this.mutate(a, () => {
      const exam = this.exam(a, examId);
      if (exam.status !== "draft") fail("EXAM_LOCKED");
      const data = {
        subjectId: reqId(input.subjectId),
        nameBn: reqString(input.nameBn, 120),
        nameEn: reqString(input.nameEn, 120),
        fullMarks: reqMarks(input.fullMarks, { allowZero: false }),
        passMarks: input.passMarks === undefined || input.passMarks === null
          ? null : reqMarks(input.passMarks, { allowZero: true }),
        examDate: optDate(input.examDate),
        evaluatorTeacherId: optId(input.evaluatorTeacherId),
        questionPaperRef: optString(input.questionPaperRef, 200),
      };
      if (data.passMarks !== null && data.passMarks > data.fullMarks) fail("VALIDATION");
      if (this.subjectsOf(exam.id).some((s) => s.subjectId === data.subjectId))
        fail("DUPLICATE_SUBJECT");
      const subject = { id: randomUUID(), tenantId: a.tenantId, examId: exam.id, ...data };
      this.state.subjects.push(subject);
      this.touch(exam);
      this.audit(a, exam.id, "subject.add", { subjectId: data.subjectId, fullMarks: data.fullMarks });
      return this.subjectView(subject, { questionPaper: true });
    });
  }

  updateSubject(actor, examId, subjectRowId, input = {}) {
    const a = this.actor(actor);
    this.requireManager(a);
    return this.mutate(a, () => {
      const exam = this.exam(a, examId);
      const subject = this.subjectsOf(exam.id).find((s) => s.id === reqId(subjectRowId));
      if (!subject) fail("NOT_FOUND");
      // Full marks / names freeze once the exam leaves draft, so marks
      // already entered can never end up above a shrunk full mark.
      // Evaluator reassignment and the question-paper link stay open
      // until completion (a teacher can fall ill mid-marking).
      const structural = ["nameBn", "nameEn", "fullMarks", "passMarks", "examDate"]
        .some((k) => input[k] !== undefined);
      if (structural && exam.status !== "draft") fail("EXAM_LOCKED");
      if (exam.status === "completed") fail("EXAM_LOCKED");
      if (input.nameBn !== undefined) subject.nameBn = reqString(input.nameBn, 120);
      if (input.nameEn !== undefined) subject.nameEn = reqString(input.nameEn, 120);
      if (input.fullMarks !== undefined)
        subject.fullMarks = reqMarks(input.fullMarks, { allowZero: false });
      if (input.passMarks !== undefined)
        subject.passMarks = input.passMarks === null
          ? null : reqMarks(input.passMarks, { allowZero: true });
      if (subject.passMarks !== null && subject.passMarks > subject.fullMarks)
        fail("VALIDATION");
      if (input.examDate !== undefined) subject.examDate = optDate(input.examDate);
      if (input.evaluatorTeacherId !== undefined)
        subject.evaluatorTeacherId = optId(input.evaluatorTeacherId);
      if (input.questionPaperRef !== undefined)
        subject.questionPaperRef = optString(input.questionPaperRef, 200);
      this.touch(exam);
      this.audit(a, exam.id, "subject.update", { subjectId: subject.subjectId });
      return this.subjectView(subject, { questionPaper: true });
    });
  }

  removeSubject(actor, examId, subjectRowId) {
    const a = this.actor(actor);
    this.requireManager(a);
    return this.mutate(a, () => {
      const exam = this.exam(a, examId);
      if (exam.status !== "draft") fail("EXAM_LOCKED");
      const subject = this.subjectsOf(exam.id).find((s) => s.id === reqId(subjectRowId));
      if (!subject) fail("NOT_FOUND");
      this.state.subjects = this.state.subjects.filter((s) => s.id !== subject.id);
      this.touch(exam);
      this.audit(a, exam.id, "subject.remove", { subjectId: subject.subjectId });
      return { removed: true, subjectId: subject.subjectId };
    });
  }

  // ---- candidates -----------------------------------------------------
  addCandidate(actor, examId, input = {}) {
    const a = this.actor(actor);
    this.requireManager(a);
    return this.mutate(a, () => {
      const exam = this.exam(a, examId);
      // A candidate may join midway (draft or running), never once
      // marking has begun — their script could not exist.
      if (exam.status !== "draft" && exam.status !== "running") fail("EXAM_LOCKED");
      const studentId = reqId(input.studentId);
      const roll = optString(input.roll, 40);
      const token = this.idempotent(a, input.idempotencyKey, { examId: exam.id, studentId, roll });
      if (token?.duplicate) return token;
      if (this.candidatesOf(exam.id).some((c) => c.studentId === studentId))
        fail("DUPLICATE_CANDIDATE");
      const candidate = {
        id: randomUUID(), tenantId: a.tenantId, examId: exam.id, studentId, roll,
      };
      this.state.candidates.push(candidate);
      this.touch(exam);
      this.audit(a, exam.id, "candidate.add", { studentId });
      const result = { id: candidate.id, studentId, roll };
      this.rememberIdempotent(a, token, result);
      return result;
    });
  }

  removeCandidate(actor, examId, candidateId) {
    const a = this.actor(actor);
    this.requireManager(a);
    return this.mutate(a, () => {
      const exam = this.exam(a, examId);
      if (exam.status !== "draft") fail("EXAM_LOCKED");
      const candidate = this.candidatesOf(exam.id).find((c) => c.id === reqId(candidateId));
      if (!candidate) fail("NOT_FOUND");
      this.state.candidates = this.state.candidates.filter((c) => c.id !== candidate.id);
      this.touch(exam);
      this.audit(a, exam.id, "candidate.remove", { studentId: candidate.studentId });
      return { removed: true, studentId: candidate.studentId };
    });
  }

  // ---- marks ----------------------------------------------------------
  // Only the assigned evaluator teacher enters marks — managers run the
  // exam structure but cannot invent a score; to change who marks,
  // reassign the evaluator (audited). A batch is atomic: one bad entry
  // rejects the whole submission with nothing written.
  submitMarks(actor, examId, input = {}) {
    const a = this.actor(actor);
    if (a.isOps || a.role !== "teacher") fail("FORBIDDEN");
    return this.mutate(a, () => {
      const exam = this.exam(a, examId);
      if (exam.status !== "marking") fail("EXAM_LOCKED");
      if (!Array.isArray(input.entries) || !input.entries.length || input.entries.length > 500)
        fail("VALIDATION");
      const token = this.idempotent(a, input.idempotencyKey,
        { examId: exam.id, entries: input.entries });
      if (token?.duplicate) return token;
      const subjects = new Map(this.subjectsOf(exam.id).map((s) => [s.id, s]));
      const candidates = new Map(this.candidatesOf(exam.id).map((c) => [c.id, c]));
      const seen = new Set();
      const prepared = input.entries.map((entry) => {
        if (!entry || typeof entry !== "object") fail("VALIDATION");
        const subject = subjects.get(reqId(entry.subjectId));
        const candidate = candidates.get(reqId(entry.candidateId));
        if (!subject || !candidate) fail("VALIDATION");
        if (subject.evaluatorTeacherId !== a.userId) fail("FORBIDDEN");
        const key = `${candidate.id}:${subject.id}`;
        if (seen.has(key)) fail("VALIDATION");
        seen.add(key);
        const absent = entry.absent === true;
        let score = null;
        if (absent) {
          if (entry.score !== undefined && entry.score !== null) fail("VALIDATION");
        } else {
          score = reqMarks(entry.score, { allowZero: true });
          if (score > subject.fullMarks) fail("MARK_ABOVE_FULL");
        }
        const reason = optString(entry.reason, 500);
        const existing = this.state.marks.find(
          (m) => m.examId === exam.id && m.candidateId === candidate.id && m.subjectId === subject.id);
        const unchanged = existing && existing.absent === absent && existing.score === score;
        if (existing && !unchanged && !reason) fail("REASON_REQUIRED");
        return { subject, candidate, absent, score, reason, existing, unchanged };
      });
      let written = 0;
      let duplicates = 0;
      for (const p of prepared) {
        if (p.unchanged) { duplicates += 1; continue; }
        const nowIso = new Date(this.now()).toISOString();
        if (p.existing) {
          this.state.markHistory.push({
            id: randomUUID(), tenantId: a.tenantId, examId: exam.id,
            markId: p.existing.id, candidateId: p.candidate.id,
            subjectId: p.subject.id, studentId: p.candidate.studentId,
            previousAbsent: p.existing.absent, previousScore: p.existing.score,
            absent: p.absent, score: p.score, reason: p.reason,
            evaluatorTeacherId: a.userId, at: nowIso,
          });
          p.existing.absent = p.absent;
          p.existing.score = p.score;
          p.existing.evaluatorTeacherId = a.userId;
          p.existing.updatedAt = nowIso;
        } else {
          const mark = {
            id: randomUUID(), tenantId: a.tenantId, examId: exam.id,
            candidateId: p.candidate.id, subjectId: p.subject.id,
            studentId: p.candidate.studentId, absent: p.absent, score: p.score,
            evaluatorTeacherId: a.userId, createdAt: nowIso, updatedAt: nowIso,
          };
          this.state.marks.push(mark);
          this.state.markHistory.push({
            id: randomUUID(), tenantId: a.tenantId, examId: exam.id,
            markId: mark.id, candidateId: p.candidate.id, subjectId: p.subject.id,
            studentId: p.candidate.studentId, previousAbsent: null, previousScore: null,
            absent: p.absent, score: p.score, reason: p.reason,
            evaluatorTeacherId: a.userId, at: nowIso,
          });
        }
        written += 1;
      }
      this.touch(exam);
      this.audit(a, exam.id, "marks.submit", { written, duplicates });
      const result = {
        examId: exam.id, written, duplicates,
        markCount: this.marksOf(exam.id).length,
        historyCount: this.state.markHistory.filter((h) => h.examId === exam.id).length,
      };
      this.rememberIdempotent(a, token, result);
      return result;
    });
  }

  markHistory(actor, examId) {
    const a = this.actor(actor);
    const exam = this.exam(a, examId);
    if (!(MANAGERS.has(a.role) && !a.isOps) && !a.isOps) fail("FORBIDDEN");
    return this.state.markHistory
      .filter((h) => h.examId === exam.id)
      .map((h) => ({ ...h, tenantId: undefined }));
  }

  // ---- reads ----------------------------------------------------------
  getExam(actor, examId) {
    const a = this.actor(actor);
    const exam = this.exam(a, examId);
    const v = this.view(a, exam);
    if (!v) fail("NOT_FOUND");
    return v;
  }
  listExams(actor, filter = {}) {
    const a = this.actor(actor);
    return this.state.exams
      .filter((e) => e.tenantId === a.tenantId)
      .filter((e) => !filter.institutionId || e.institutionId === filter.institutionId)
      .filter((e) => !filter.classId || e.classId === filter.classId)
      .filter((e) => !filter.status || e.status === filter.status)
      .map((e) => this.view(a, e))
      .filter(Boolean);
  }
  auditTrail(actor, examId) {
    const a = this.actor(actor);
    const exam = this.exam(a, examId);
    if (!(MANAGERS.has(a.role) && !a.isOps) && !a.isOps) fail("FORBIDDEN");
    return this.state.audit
      .filter((r) => r.examId === exam.id)
      .map((r) => ({ id: r.id, actorId: r.actorId, role: r.role, action: r.action, detail: r.detail, at: r.at }));
  }
  counts(actor) {
    const a = this.actor(actor);
    if (!READ_ALL.has(a.role) && !a.isOps) fail("FORBIDDEN");
    const mine = (rows) => rows.filter((r) => r.tenantId === a.tenantId).length;
    return {
      exams: mine(this.state.exams), subjects: mine(this.state.subjects),
      candidates: mine(this.state.candidates), marks: mine(this.state.marks),
      markHistory: mine(this.state.markHistory), audit: mine(this.state.audit),
    };
  }
}
