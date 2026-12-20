import { fail } from "./errors.js";

/** Strict validation: unknown fields are rejected, never silently dropped. */
export const ID_RE = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/;
const EPS = 1e-9;
export const round2 = (n) => Math.round((n + Number.EPSILON) * 100) / 100;

export function assertObject(v, what) {
  if (!v || typeof v !== "object" || Array.isArray(v)) fail("VALIDATION", `${what} must be an object`);
  return v;
}
export function noUnknown(obj, allowed, what) {
  for (const k of Object.keys(obj))
    if (!allowed.includes(k)) fail("VALIDATION", `${what}: unknown field "${k}"`);
}
export function reqId(v, field) {
  if (typeof v !== "string" || !ID_RE.test(v)) fail("VALIDATION", `${field} must match ${ID_RE}`);
  return v;
}
export function reqString(v, field, max = 2000) {
  if (typeof v !== "string" || v.trim().length === 0 || v.length > max)
    fail("VALIDATION", `${field} must be a non-empty string (≤${max} chars)`);
  return v;
}
export function optString(v, field, max = 2000) {
  if (v === undefined || v === null) return null;
  if (typeof v !== "string" || v.length > max) fail("VALIDATION", `${field} must be a string (≤${max} chars)`);
  return v;
}
export function reqNumber(v, field, { min = null, max = null, exclusiveMin = false } = {}) {
  if (typeof v !== "number" || !Number.isFinite(v)) fail("VALIDATION", `${field} must be a finite number`);
  if (min !== null && (exclusiveMin ? v <= min : v < min))
    fail("VALIDATION", `${field} must be ${exclusiveMin ? ">" : "≥"} ${min}`);
  if (max !== null && v > max) fail("VALIDATION", `${field} must be ≤ ${max}`);
  return v;
}
export function optTime(v, field) {
  if (v === undefined || v === null) return null;
  const ms = typeof v === "string" ? Date.parse(v) : NaN;
  if (!Number.isFinite(ms)) fail("VALIDATION", `${field} must be an ISO date-time string`);
  return new Date(ms).toISOString();
}

function validateMcq(q) {
  noUnknown(q, ["id", "type", "prompt", "marks", "options", "correctOptionIds", "explanation"], "mcq question");
  if (!Array.isArray(q.options) || q.options.length < 2 || q.options.length > 10)
    fail("VALIDATION", `mcq ${q.id}: options must be an array of 2–10`);
  const optIds = new Set();
  const options = q.options.map((o) => {
    assertObject(o, "option"); noUnknown(o, ["id", "text"], "option");
    reqId(o.id, "option.id"); reqString(o.text, "option.text", 1000);
    if (optIds.has(o.id)) fail("VALIDATION", `mcq ${q.id}: duplicate option id "${o.id}"`);
    optIds.add(o.id);
    return { id: o.id, text: o.text };
  });
  if (!Array.isArray(q.correctOptionIds) || q.correctOptionIds.length === 0)
    fail("VALIDATION", `mcq ${q.id}: correctOptionIds must be a non-empty array`);
  const correct = [...new Set(q.correctOptionIds)];
  if (correct.length !== q.correctOptionIds.length)
    fail("VALIDATION", `mcq ${q.id}: duplicate correctOptionIds`);
  for (const c of correct)
    if (!optIds.has(c)) fail("VALIDATION", `mcq ${q.id}: correct option "${c}" is not an option`);
  return { id: q.id, type: "mcq", prompt: q.prompt, marks: q.marks, options,
    correctOptionIds: correct, explanation: optString(q.explanation, "explanation", 4000) };
}

function validateCq(q) {
  noUnknown(q, ["id", "type", "prompt", "marks", "stimulus", "parts"], "cq question");
  if (!Array.isArray(q.parts) || q.parts.length === 0 || q.parts.length > 10)
    fail("VALIDATION", `cq ${q.id}: parts must be an array of 1–10`);
  const partIds = new Set();
  const parts = q.parts.map((p) => {
    assertObject(p, "cq part"); noUnknown(p, ["id", "label", "maxMarks", "rubric"], "cq part");
    reqId(p.id, "part.id");
    reqNumber(p.maxMarks, "part.maxMarks", { min: 0, exclusiveMin: true });
    if (partIds.has(p.id)) fail("VALIDATION", `cq ${q.id}: duplicate part id "${p.id}"`);
    partIds.add(p.id);
    return { id: p.id, label: optString(p.label, "part.label", 50) ?? p.id,
      maxMarks: p.maxMarks, rubric: optString(p.rubric, "part.rubric", 4000) };
  });
  const sum = parts.reduce((a, p) => a + p.maxMarks, 0);
  if (Math.abs(sum - q.marks) > EPS)
    fail("VALIDATION", `cq ${q.id}: part maxMarks sum (${sum}) must equal question marks (${q.marks})`);
  return { id: q.id, type: "cq", prompt: q.prompt, marks: q.marks,
    stimulus: optString(q.stimulus, "stimulus", 10000), parts };
}

/** Validate + normalize a createExam payload. Total marks are derived, never trusted. */
export function validateExam(input) {
  assertObject(input, "exam");
  noUnknown(input, ["tenantId", "id", "title", "subject", "startsAt", "endsAt",
    "passMark", "negativeMarkPerWrong", "graceMinutes", "maxAttempts", "questions"], "exam");
  const tenantId = reqId(input.tenantId, "tenantId");
  const id = input.id === undefined ? null : reqId(input.id, "id");
  const title = reqString(input.title, "title", 300);
  const subject = optString(input.subject, "subject", 200);
  const startsAt = optTime(input.startsAt, "startsAt");
  const endsAt = optTime(input.endsAt, "endsAt");
  if (startsAt && endsAt && Date.parse(endsAt) <= Date.parse(startsAt))
    fail("VALIDATION", "endsAt must be after startsAt");
  const negativeMarkPerWrong = input.negativeMarkPerWrong === undefined ? 0
    : reqNumber(input.negativeMarkPerWrong, "negativeMarkPerWrong", { min: 0 });
  const graceMinutes = input.graceMinutes === undefined ? 0
    : reqNumber(input.graceMinutes, "graceMinutes", { min: 0, max: 1440 });
  const maxAttempts = input.maxAttempts === undefined ? 1 : input.maxAttempts;
  if (!Number.isInteger(maxAttempts) || maxAttempts < 1 || maxAttempts > 20)
    fail("VALIDATION", "maxAttempts must be an integer 1–20");
  if (!Array.isArray(input.questions) || input.questions.length === 0 || input.questions.length > 500)
    fail("VALIDATION", "questions must be an array of 1–500");
  const qIds = new Set();
  const questions = input.questions.map((q) => {
    assertObject(q, "question");
    reqId(q.id, "question.id"); reqString(q.prompt, "question.prompt", 10000);
    reqNumber(q.marks, "question.marks", { min: 0, exclusiveMin: true });
    if (qIds.has(q.id)) fail("VALIDATION", `duplicate question id "${q.id}"`);
    qIds.add(q.id);
    if (q.type === "mcq") return validateMcq(q);
    if (q.type === "cq") return validateCq(q);
    fail("VALIDATION", `question ${q.id}: type must be "mcq" or "cq"`);
  });
  const totalMarks = round2(questions.reduce((a, q) => a + q.marks, 0));
  const passMark = input.passMark === undefined ? round2(totalMarks * 0.33)
    : reqNumber(input.passMark, "passMark", { min: 0 });
  if (passMark > totalMarks) fail("VALIDATION", `passMark (${passMark}) exceeds totalMarks (${totalMarks})`);
  if (negativeMarkPerWrong > totalMarks) fail("VALIDATION", "negativeMarkPerWrong exceeds totalMarks");
  return { tenantId, id, title, subject, startsAt, endsAt, passMark,
    negativeMarkPerWrong, graceMinutes, maxAttempts, questions, totalMarks };
}

/** Validate submitted answers against the exam's questions. Returns normalized map. */
export function validateAnswers(exam, answers) {
  if (!Array.isArray(answers) || answers.length > exam.questions.length)
    fail("VALIDATION", "answers must be an array with at most one entry per question");
  const byId = new Map(exam.questions.map((q) => [q.id, q]));
  const out = {};
  for (const a of answers) {
    assertObject(a, "answer");
    noUnknown(a, ["questionId", "selectedOptionIds", "partResponses"], "answer");
    const q = byId.get(a.questionId);
    if (!q) fail("VALIDATION", `answer for unknown question "${a.questionId}"`);
    if (out[q.id]) fail("VALIDATION", `duplicate answer for question "${q.id}"`);
    if (q.type === "mcq") {
      if (a.partResponses !== undefined) fail("VALIDATION", `mcq ${q.id}: partResponses not allowed`);
      const sel = a.selectedOptionIds ?? [];
      if (!Array.isArray(sel)) fail("VALIDATION", `mcq ${q.id}: selectedOptionIds must be an array`);
      if (new Set(sel).size !== sel.length) fail("VALIDATION", `mcq ${q.id}: duplicate selected options`);
      const valid = new Set(q.options.map((o) => o.id));
      for (const s of sel) if (!valid.has(s)) fail("VALIDATION", `mcq ${q.id}: unknown option "${s}"`);
      out[q.id] = { questionId: q.id, selectedOptionIds: [...sel] };
    } else {
      if (a.selectedOptionIds !== undefined) fail("VALIDATION", `cq ${q.id}: selectedOptionIds not allowed`);
      const pr = a.partResponses ?? {};
      assertObject(pr, "partResponses");
      const valid = new Set(q.parts.map((p) => p.id));
      const partResponses = {};
      for (const [pid, text] of Object.entries(pr)) {
        if (!valid.has(pid)) fail("VALIDATION", `cq ${q.id}: unknown part "${pid}"`);
        if (typeof text !== "string" || text.length > 50000)
          fail("VALIDATION", `cq ${q.id} part ${pid}: response must be a string ≤50000 chars`);
        partResponses[pid] = text;
      }
      out[q.id] = { questionId: q.id, partResponses };
    }
  }
  return out;
}
