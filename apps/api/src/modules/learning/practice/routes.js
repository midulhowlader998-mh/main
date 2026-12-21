// Practice API surface (step 318). Pure handler factory; shared
// wiring/OpenAPI are the Coordinator's — not claimed live until
// wired. Only the three spec paths exist. Actor/tenant/role/child
// claims come from the host session argument, never body/query:
// role/tenantId/score/outcome/correct fields in a payload are
// dropped by the whitelists before the service sees them.
import { errorBody, PracticeError } from "./errors.js";
import {
  screenForPracticeFeedback, screenForPracticeHistory,
  screenForPracticeQuestion, screenForPracticeStart,
} from "./screen.js";

export const PRACTICE_ROUTES = Object.freeze([
  "POST /api/learning/practice/sessions",
  "POST /api/learning/practice/sessions/{id}/answers",
  "GET /api/learning/practice/history",
]);

const ID = "([A-Za-z0-9][A-Za-z0-9._-]{0,127})";
const ANSWERS_PATH = new RegExp(
  `^/api/learning/practice/sessions/${ID}/answers$`);

const pick = (body, fields) => Object.fromEntries(
  fields.filter((f) => body?.[f] !== undefined)
    .map((f) => [f, body[f]]));

export function createPracticeRoutes(service) {
  return async function handle({ method, path, actor, query = {}, body = {} } = {}) {
    const locale = query.locale === "en" ? "en" : "bn";
    const clean = String(path ?? "").split("?")[0];
    const answersMatch = clean.match(ANSWERS_PATH);
    const known = clean === "/api/learning/practice/sessions" ||
      clean === "/api/learning/practice/history" ||
      Boolean(answersMatch);
    try {
      if (method === "POST" &&
          clean === "/api/learning/practice/sessions") {
        const data = await service.startSession(actor, pick(body,
          ["setRef", "courseId", "lessonId", "count", "idempotencyKey"]));
        if (query.format === "screen")
          return { status: data.resumed || data.duplicate ? 200 : 201,
            body: { data, html: screenForPracticeStart(data, locale) +
              screenForPracticeQuestion(data, locale) } };
        return { status: data.resumed || data.duplicate ? 200 : 201,
          body: { data } };
      }
      if (method === "POST" && answersMatch) {
        const data = await service.submitAnswer(actor, answersMatch[1],
          pick(body, ["itemId", "answer", "skip", "idempotencyKey"]));
        if (query.format === "screen")
          return { status: 200, body: { data,
            html: screenForPracticeFeedback(data, locale) +
              screenForPracticeQuestion(data.session, locale) } };
        return { status: 200, body: { data } };
      }
      if (method === "GET" &&
          clean === "/api/learning/practice/history") {
        const input = pick(query, ["learnerId"]);
        if (query.limit !== undefined) {
          const n = Number(query.limit);
          input.limit = Number.isSafeInteger(n) ? n : query.limit;
        }
        const data = await service.history(actor, input);
        if (query.format === "screen")
          return { status: 200,
            body: { data, html: screenForPracticeHistory(data, locale) } };
        return { status: 200, body: { data } };
      }
      if (known) return { status: 405, body: errorBody("METHOD_NOT_ALLOWED") };
      return { status: 404, body: errorBody("NOT_FOUND") };
    } catch (e) {
      if (e instanceof PracticeError)
        return { status: e.status, body: errorBody(e.code, e.extra) };
      throw e;
    }
  };
}
