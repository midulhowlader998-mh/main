/**
 * exams core-route OpenAPI schema overrides (2 operations).
 * Split out of the former single openapi-overrides.js in Wave 28
 * (auto-push per-file limit); provenance/honesty rules are in the
 * aggregator header, ../openapi-overrides.js. Merged there with
 * duplicate-key detection — a key naming a route that no longer
 * exists still fails generation loudly (SPEC_DRIFT).
 */
import {
  dateTime,
  err,
  int,
  jsonBody,
  nullableDateTime,
  nullableStr,
  obj,
  ok,
  str,
} from "./helpers.js";


// ---- exam attempt / submit ------------------------------------------------

const examIdField = str({
  pattern: "^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$",
  description: "Id matching ^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$.",
});

const mcqAnswer = obj(["questionId", "selectedOptionIds"], {
  questionId: examIdField,
  selectedOptionIds: {
    type: "array", items: examIdField, uniqueItems: true,
    description: "Exact set match earns full marks; a wrong non-empty selection earns the negative mark; empty is blank (0).",
  },
});
const cqAnswer = obj(["questionId", "partResponses"], {
  questionId: examIdField,
  partResponses: {
    type: "object",
    additionalProperties: { type: "string", maxLength: 50000 },
    description: "Map of CQ part id to response text (<= 50000 chars each). Blank parts score 0; answered parts stay pending until a human marker scores them.",
  },
});

const examAttempt = obj(
  ["id", "tenantId", "examId", "studentId", "attemptNo", "status",
   "startedAt", "submittedAt", "answers", "cqMarks", "markingHistory",
   "idempotencyKey", "submitFingerprint", "version"],
  {
    id: str(), tenantId: str(), examId: str(),
    studentId: str({ description: "Forced from the session; a body studentId is never read." }),
    attemptNo: int({ minimum: 1 }),
    status: { type: "string", enum: ["in_progress", "submitted"] },
    startedAt: dateTime(),
    submittedAt: nullableDateTime(),
    answers: {
      type: "object",
      additionalProperties: { oneOf: [mcqAnswer, cqAnswer] },
      description: "Normalised answers keyed by questionId; {} before submission.",
    },
    cqMarks: {
      type: "object",
      additionalProperties: {
        type: "object",
        additionalProperties: obj(["score", "markerId", "comment", "at"], {
          score: { type: "number", minimum: 0 },
          markerId: str(),
          comment: nullableStr(),
          at: dateTime(),
        }),
      },
      description: "Human CQ marks keyed by questionId then partId; {} until marked.",
    },
    markingHistory: {
      type: "array",
      items: obj(
        ["questionId", "partId", "score", "previousScore", "markerId",
         "comment", "reason", "at"],
        {
          questionId: str(), partId: str(),
          score: { type: "number", minimum: 0 },
          previousScore: { type: ["number", "null"] },
          markerId: str(), comment: nullableStr(), reason: nullableStr(),
          at: dateTime(),
        },
      ),
    },
    idempotencyKey: nullableStr({ description: "The submit idempotency key as sent; null when none was sent." }),
    submitFingerprint: nullableStr(),
    version: int({ minimum: 1 }),
  },
);

const examResult = obj(
  ["tenantId", "examId", "attemptId", "studentId", "attemptNo", "totalMarks",
   "passMark", "resultsPublished", "status", "breakdown", "mcqScore",
   "cqScore", "total", "percentage", "grade", "passed", "pendingCqParts"],
  {
    tenantId: str(), examId: str(), attemptId: str(), studentId: str(),
    attemptNo: int({ minimum: 1 }),
    totalMarks: { type: "number", exclusiveMinimum: 0 },
    passMark: { type: "number", minimum: 0 },
    resultsPublished: { type: "boolean" },
    status: {
      type: "string",
      enum: ["in_progress", "pending_marking", "complete"],
      description:
        "While any answered CQ part is unmarked the result is " +
        "\"pending_marking\" with total/percentage/grade/passed null — " +
        "never a partial sum dressed up as final.",
    },
    breakdown: {
      type: ["array", "null"],
      items: {
        oneOf: [
          obj(["questionId", "type", "status", "score", "maxMarks", "selectedOptionIds"], {
            questionId: str(), type: { const: "mcq" },
            status: { type: "string", enum: ["blank", "correct", "wrong"] },
            score: { type: "number" },
            maxMarks: { type: "number", exclusiveMinimum: 0 },
            selectedOptionIds: { type: "array", items: str() },
          }),
          obj(["questionId", "type", "status", "score", "maxMarks", "parts"], {
            questionId: str(), type: { const: "cq" },
            status: { type: "string", enum: ["pending", "marked"] },
            score: { type: ["number", "null"] },
            maxMarks: { type: "number", exclusiveMinimum: 0 },
            parts: {
              type: "array",
              items: obj(["partId", "label", "maxMarks", "status", "score", "markerId"], {
                partId: str(), label: str(),
                maxMarks: { type: "number", exclusiveMinimum: 0 },
                status: { type: "string", enum: ["blank", "pending", "marked"] },
                score: { type: ["number", "null"] },
                markerId: nullableStr(),
              }),
            },
          }),
        ],
      },
    },
    mcqScore: { type: ["number", "null"] },
    cqScore: { type: ["number", "null"], description: "Null while any CQ part is pending." },
    total: { type: ["number", "null"], minimum: 0 },
    rawTotalBeforeFloor: {
      type: "number",
      description: "Present only when negative marking pushed the raw total below 0 (total is floored at 0).",
    },
    percentage: { type: ["number", "null"] },
    grade: nullableStr({ description: "From the configured grade bands; null until complete." }),
    passed: { type: ["boolean", "null"] },
    pendingCqParts: { type: ["integer", "null"], minimum: 0 },
  },
);

export const EXAMS_OVERRIDES = Object.freeze({
  // ---- exam attempt (Wave 23) ---------------------------------------------
  "POST /api/v1/exams/:id/attempts": {
    summary: "Start (or resume) the student's attempt at a published exam",
    requestBody: jsonBody({ type: "object", properties: {} },
      "No body fields are read: the student is the session account and " +
      "the tenant is the session-bound tenant. An empty JSON object " +
      "(or empty body) is the whole request."),
    responses: {
      "201": ok(
        "Attempt in progress. If the student already has an open " +
        "attempt it is returned (resumed), never duplicated — still 201.",
        examAttempt),
      "400": err("400 VALIDATION — exam id does not match the id shape."),
      "404": err("404 NOT_FOUND — exam not found in this tenant."),
      "409": err("409 ATTEMPT_LIMIT — the student already used all maxAttempts."),
      "422": err("422 EXAM_NOT_OPEN (exam not published, or not started yet) or EXAM_CLOSED (exam window has ended)."),
      "503": err("503 MODULE_DISABLED — exam attempts kill-switch is off."),
    },
  },

  "POST /api/v1/exams/attempts/:attemptId/submit": {
    summary: "Submit the student's answers (MCQ auto-marked; CQ honestly pending)",
    parameters: [{
      name: "Idempotency-Key", in: "header", required: false,
      description:
        "Alternative to the body's idempotencyKey (header wins). " +
        "Optional, but without the same key a resubmission is " +
        "409 ALREADY_SUBMITTED instead of a duplicate replay.",
      schema: { type: "string" },
    }],
    requestBody: jsonBody({
      type: "object",
      properties: {
        answers: {
          type: ["array", "null"], maxItems: 500,
          description:
            "At most one entry per question; questions may be omitted " +
            "(blank). Absent or null submits a blank attempt. Unknown " +
            "fields inside an answer, unknown question/option/part " +
            "ids, duplicates, partResponses on an MCQ and " +
            "selectedOptionIds on a CQ are all validation errors. " +
            "selectedOptionIds absent/null means blank; partResponses " +
            "absent/null means no responses.",
          items: {
            type: "object",
            required: ["questionId"],
            additionalProperties: false,
            properties: {
              questionId: examIdField,
              selectedOptionIds: {
                type: ["array", "null"], items: examIdField, uniqueItems: true,
                description: "MCQ only.",
              },
              partResponses: {
                type: ["object", "null"],
                additionalProperties: { type: "string", maxLength: 50000 },
                description: "CQ only: part id to response text (<= 50000 chars each).",
              },
            },
          },
        },
        idempotencyKey: str({
          description:
            "Optional replay key (header or this field). Resubmitting " +
            "with the same key and the same answers returns " +
            "status \"duplicate\" — even after the exam closes; the " +
            "same key with different answers is IDEMPOTENCY_CONFLICT.",
        }),
      },
    }, "The attempt must be the student's own; body student/tenant " +
       "fields are never read."),
    responses: {
      "200": ok(
        "Submitted attempt with its computed result. While answered " +
        "CQ parts await a human marker the result is pending_marking " +
        "with null totals — no mark is invented.",
        obj(["status", "attempt", "result"], {
          status: { type: "string", enum: ["submitted", "duplicate"] },
          attempt: examAttempt,
          result: examResult,
        })),
      "400": err("400 VALIDATION — answers malformed (see the answers field), or attempt id shape."),
      "404": err("404 NOT_FOUND — attempt unknown or another student's (indistinguishable)."),
      "409": err("409 ALREADY_SUBMITTED (resubmission without the original idempotency key; answers cannot be changed) or IDEMPOTENCY_CONFLICT (same key, different answers)."),
      "422": err("422 EXAM_CLOSED or LATE_SUBMISSION (past endsAt + graceMinutes; the attempt is left in progress, not accepted)."),
      "503": err("503 MODULE_DISABLED — exam attempts kill-switch is off."),
    },
  },

});
