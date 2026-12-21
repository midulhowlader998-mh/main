// Course-assessment API surface (step 308). Pure handler; shared
// wiring/OpenAPI are the Coordinator's — not claimed live until wired.
// Actor, tenant, role and guardian links come from the host session
// argument, never body/query: score/passed/percent/role/tenantId/
// learnerId in the payload are dropped by the field whitelists before
// the service sees them, and scores are computed server-side.
import { errorBody, AssessmentError } from "./errors.js";
import {
  screenForAssessment, screenForAssessments, screenForResult, screenForMarkingQueue,
} from "./screen.js";

export const ASSESSMENT_ROUTES = Object.freeze([
  "POST /api/learning/assessments",
  "GET /api/learning/assessments",
  "GET /api/learning/assessments/{id}",
  "PATCH /api/learning/assessments/{id}",
  "POST /api/learning/assessments/{id}/questions",
  "DELETE /api/learning/assessments/{id}/questions/{questionId}",
  "POST /api/learning/assessments/{id}/publish",
  "POST /api/learning/assessments/{id}/close",
  "POST /api/learning/assessments/{id}/publish-results",
  "POST /api/learning/assessments/{id}/questions/{questionId}/void",
  "POST /api/learning/assessments/{id}/attempts",
  "POST /api/learning/attempts/{id}/answers",
  "POST /api/learning/attempts/{id}/submit",
  "GET /api/learning/attempts/{id}",
  "POST /api/learning/attempts/{id}/mark",
  "GET /api/learning/results/me",
  "GET /api/learning/assessments/{id}/results",
  "GET /api/learning/assessments/{id}/marking-queue",
  "GET /api/learning/assessments/{id}/screen",
]);

const ID = "([A-Za-z0-9][A-Za-z0-9._-]{0,127})";
const ASM_PATH = new RegExp(`^/api/learning/assessments/${ID}$`);
const ACTION_PATH = new RegExp(
  `^/api/learning/assessments/${ID}/(questions|publish|close|publish-results|attempts|results|marking-queue|screen)$`);
const QUESTION_PATH = new RegExp(`^/api/learning/assessments/${ID}/questions/${ID}$`);
const VOID_PATH = new RegExp(`^/api/learning/assessments/${ID}/questions/${ID}/void$`);
const ATTEMPT_PATH = new RegExp(`^/api/learning/attempts/${ID}$`);
const ATTEMPT_ACTION = new RegExp(`^/api/learning/attempts/${ID}/(answers|submit|mark)$`);

const pick = (body, fields) => Object.fromEntries(
  fields.filter((f) => body?.[f] !== undefined).map((f) => [f, body[f]]));

const RULE_FIELDS = ["passPercent", "maxAttempts", "retakePolicy", "timeLimitSec",
  "graceSec", "opensAt", "closesAt", "resultRelease", "showAnswers", "requiresEnrollment"];
const CREATE_FIELDS = ["courseId", "kind", "titleBn", "titleEn", "idempotencyKey", ...RULE_FIELDS];
const UPDATE_FIELDS = ["titleBn", "titleEn", "kind", "expectedVersion", ...RULE_FIELDS];
const QUESTION_FIELDS = ["type", "promptBn", "promptEn", "marks", "negativeMarks",
  "options", "correctOptionIds", "correct", "rubric", "modelAnswer",
  "explanationBn", "explanationEn", "questionBankRef", "position"];

export function createAssessmentRoutes(service) {
  return async function handle({ method, path, actor, query = {}, body = {} } = {}) {
    const locale = query.locale === "en" ? "en" : "bn";
    const clean = String(path ?? "").split("?")[0];
    const asmMatch = clean.match(ASM_PATH);
    const actionMatch = clean.match(ACTION_PATH);
    const questionMatch = clean.match(QUESTION_PATH);
    const voidMatch = clean.match(VOID_PATH);
    const attemptMatch = clean.match(ATTEMPT_PATH);
    const attemptAction = clean.match(ATTEMPT_ACTION);
    const known = clean === "/api/learning/assessments" ||
      clean === "/api/learning/results/me" ||
      Boolean(asmMatch || actionMatch || questionMatch || voidMatch || attemptMatch || attemptAction);
    try {
      if (method === "POST" && clean === "/api/learning/assessments") {
        const data = service.createAssessment(actor, pick(body, CREATE_FIELDS));
        return { status: data.duplicate ? 200 : 201, body: { data } };
      }
      if (method === "GET" && clean === "/api/learning/assessments") {
        const data = service.listAssessments(actor, pick(query, ["courseId", "status"]));
        if (query.format === "screen")
          return { status: 200, body: { html: screenForAssessments(data, locale) } };
        return { status: 200, body: { data } };
      }
      if (method === "GET" && clean === "/api/learning/results/me") {
        const data = service.myResults(actor);
        if (query.format === "screen") {
          const first = data[0]?.attempts?.[0] ?? null;
          return { status: 200, body: { html: screenForResult(first, locale) } };
        }
        return { status: 200, body: { data } };
      }
      if (asmMatch && method === "GET")
        return { status: 200, body: { data: service.getAssessment(actor, asmMatch[1]) } };
      if (asmMatch && method === "PATCH")
        return { status: 200, body: { data: service.updateAssessment(actor, asmMatch[1], pick(body, UPDATE_FIELDS)) } };
      if (questionMatch && method === "DELETE")
        return { status: 200, body: { data: service.removeQuestion(actor, questionMatch[1], questionMatch[2]) } };
      if (voidMatch && method === "POST")
        return { status: 200, body: { data: service.voidQuestion(actor, voidMatch[1], voidMatch[2], pick(body, ["reason"])) } };
      if (attemptMatch && method === "GET") {
        const data = service.getAttempt(actor, attemptMatch[1]);
        if (query.format === "screen")
          return { status: 200, body: { html: screenForResult(data, locale) } };
        return { status: 200, body: { data } };
      }
      if (attemptAction && method === "POST") {
        const [, id, action] = attemptAction;
        if (action === "answers")
          return { status: 200, body: { data: service.saveAnswers(actor, id, pick(body, ["answers"])) } };
        if (action === "submit")
          return { status: 200, body: { data: service.submitAttempt(actor, id, pick(body, ["answers", "idempotencyKey"])) } };
        if (action === "mark")
          return { status: 200, body: { data: service.markWritten(actor, id, pick(body, ["marks", "reason", "expectedVersion"])) } };
      }
      if (actionMatch) {
        const [, id, action] = actionMatch;
        if (method === "POST" && action === "questions")
          return { status: 201, body: { data: service.addQuestion(actor, id, pick(body, QUESTION_FIELDS)) } };
        if (method === "POST" && action === "publish")
          return { status: 200, body: { data: service.publishAssessment(actor, id, pick(body, ["expectedVersion"])) } };
        if (method === "POST" && action === "close")
          return { status: 200, body: { data: service.closeAssessment(actor, id, pick(body, ["expectedVersion"])) } };
        if (method === "POST" && action === "publish-results")
          return { status: 200, body: { data: service.publishResults(actor, id) } };
        if (method === "POST" && action === "attempts") {
          const data = await service.startAttempt(actor, id, pick(body, ["idempotencyKey"]));
          return { status: data.duplicate ? 200 : 201, body: { data } };
        }
        if (method === "GET" && action === "results")
          return { status: 200, body: { data: service.assessmentResults(actor, id) } };
        if (method === "GET" && action === "marking-queue") {
          const data = service.markingQueue(actor, id);
          if (query.format === "screen")
            return { status: 200, body: { html: screenForMarkingQueue(data, locale) } };
          return { status: 200, body: { data } };
        }
        if (method === "GET" && action === "screen")
          return { status: 200, body: { html: screenForAssessment(service.getAssessment(actor, id), locale) } };
      }
      if (known) return { status: 405, body: errorBody("METHOD_NOT_ALLOWED") };
      return { status: 404, body: errorBody("NOT_FOUND") };
    } catch (e) {
      if (e instanceof AssessmentError)
        return { status: e.status, body: errorBody(e.code, e.extra) };
      throw e;
    }
  };
}
