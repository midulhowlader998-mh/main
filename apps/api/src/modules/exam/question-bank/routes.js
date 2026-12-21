// Question-bank API surface (step 273). Pure handler; shared
// wiring/OpenAPI are the Coordinator's — not claimed live until wired.
// Actor and tenant come from the host session argument, never
// body/query: any role/tenantId/authorId/status in the payload is
// dropped by the field whitelists before the service sees it.
import { errorBody, QuestionBankError } from "./errors.js";
import { screenForQuestion, screenForQuestions } from "./screen.js";

export const QUESTION_BANK_ROUTES = Object.freeze([
  "POST /api/question-bank/questions",
  "GET /api/question-bank/questions",
  "GET /api/question-bank/questions/{id}",
  "PATCH /api/question-bank/questions/{id}",
  "POST /api/question-bank/questions/{id}/transition",
  "POST /api/question-bank/questions/{id}/revise",
  "GET /api/question-bank/questions/{id}/history",
  "GET /api/question-bank/questions/{id}/audit",
  "GET /api/question-bank/questions/{id}/screen",
  "GET /api/question-bank/review-queue",
  "GET /api/question-bank/counts",
  "POST /api/question-bank/exam-selections",
  "GET /api/question-bank/exam-selections",
  "DELETE /api/question-bank/exam-selections/{linkId}",
]);

const ID = "([A-Za-z0-9][A-Za-z0-9._-]{0,127})";
const QUESTION_PATH = new RegExp(`^/api/question-bank/questions/${ID}$`);
const ACTION_PATH = new RegExp(
  `^/api/question-bank/questions/${ID}/(transition|revise|history|audit|screen)$`);
const LINK_PATH = new RegExp(`^/api/question-bank/exam-selections/${ID}$`);

const pick = (body, fields) => Object.fromEntries(
  fields.filter((f) => body?.[f] !== undefined).map((f) => [f, body[f]]));

const CONTENT_FIELDS = [
  "subjectId", "chapterId", "subjectNameBn", "subjectNameEn",
  "chapterNameBn", "chapterNameEn", "courseId", "institutionTypes",
  "type", "difficulty", "stemBn", "stemEn", "modelAnswerBn",
  "modelAnswerEn", "explanationBn", "explanationEn", "imageRef",
  "requiresImage", "defaultMarks",
];
const pickOptions = (options) => Array.isArray(options)
  ? options.map((o) => pick(o, ["id", "textBn", "textEn", "isCorrect"]))
  : options;
const pickSource = (source) => source && typeof source === "object"
  ? pick(source, ["title", "author", "licenceType", "licenceNote", "permissionRef"])
  : source;
const pickContent = (body) => ({
  ...pick(body, CONTENT_FIELDS),
  ...(body?.options !== undefined ? { options: pickOptions(body.options) } : {}),
  ...(body?.source !== undefined ? { source: pickSource(body.source) } : {}),
});

export function createQuestionBankRoutes(service) {
  return async function handle({ method, path, actor, query = {}, body = {} } = {}) {
    const locale = query.locale === "en" ? "en" : "bn";
    const clean = String(path ?? "").split("?")[0];
    const questionMatch = clean.match(QUESTION_PATH);
    const actionMatch = clean.match(ACTION_PATH);
    const linkMatch = clean.match(LINK_PATH);
    const known = [
      "/api/question-bank/questions", "/api/question-bank/review-queue",
      "/api/question-bank/counts", "/api/question-bank/exam-selections",
    ].includes(clean) || Boolean(questionMatch || actionMatch || linkMatch);
    try {
      if (method === "POST" && clean === "/api/question-bank/questions") {
        const data = service.createQuestion(actor,
          { ...pickContent(body), idempotencyKey: body?.idempotencyKey });
        return { status: data.duplicate ? 200 : 201, body: { data } };
      }
      if (method === "GET" && clean === "/api/question-bank/questions") {
        const data = service.listQuestions(actor, pick(query,
          ["subjectId", "chapterId", "type", "difficulty", "status",
           "courseId", "q", "limit", "offset"]));
        if (query.format === "screen")
          return { status: 200, body: { html: screenForQuestions(data, locale) } };
        return { status: 200, body: { data } };
      }
      if (method === "GET" && clean === "/api/question-bank/review-queue") {
        const data = service.reviewQueue(actor);
        if (query.format === "screen")
          return { status: 200, body: { html: screenForQuestions(data, locale) } };
        return { status: 200, body: { data } };
      }
      if (method === "GET" && clean === "/api/question-bank/counts")
        return { status: 200, body: { data: service.counts(actor) } };
      if (questionMatch && method === "GET")
        return { status: 200, body: { data: service.getQuestion(actor, questionMatch[1]) } };
      if (questionMatch && method === "PATCH")
        return { status: 200, body: { data: service.updateQuestion(actor, questionMatch[1],
          { ...pickContent(body), expectedVersion: body?.expectedVersion }) } };
      if (actionMatch && method === "POST" && actionMatch[2] === "transition")
        return { status: 200, body: { data: service.transition(actor, actionMatch[1],
          pick(body, ["to", "reason", "childLanguageChecked", "expectedVersion"])) } };
      if (actionMatch && method === "POST" && actionMatch[2] === "revise")
        return { status: 201, body: { data: service.reviseQuestion(actor, actionMatch[1],
          pick(body, ["reason"])) } };
      if (actionMatch && method === "GET" && actionMatch[2] === "history")
        return { status: 200, body: { data: service.history(actor, actionMatch[1]) } };
      if (actionMatch && method === "GET" && actionMatch[2] === "audit")
        return { status: 200, body: { data: service.auditTrail(actor, actionMatch[1]) } };
      if (actionMatch && method === "GET" && actionMatch[2] === "screen")
        return { status: 200, body: { html: screenForQuestion(
          service.getQuestion(actor, actionMatch[1]), locale) } };
      if (method === "POST" && clean === "/api/question-bank/exam-selections") {
        const entries = Array.isArray(body?.entries)
          ? body.entries.map((e) => pick(e, ["questionId", "position", "marks"]))
          : body?.entries;
        const data = service.selectForExam(actor,
          { examId: body?.examId, entries, idempotencyKey: body?.idempotencyKey });
        return { status: data.duplicate ? 200 : 201, body: { data } };
      }
      if (method === "GET" && clean === "/api/question-bank/exam-selections")
        return { status: 200, body: { data: service.listSelections(actor, query.examId) } };
      if (linkMatch && method === "DELETE")
        return { status: 200, body: { data: service.removeSelection(actor, linkMatch[1]) } };
      if (known) return { status: 405, body: errorBody("METHOD_NOT_ALLOWED") };
      return { status: 404, body: errorBody("NOT_FOUND") };
    } catch (e) {
      if (e instanceof QuestionBankError)
        return { status: e.status, body: errorBody(e.code, e.extra) };
      throw e;
    }
  };
}
