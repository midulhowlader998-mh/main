// Mistake-notebook API surface (step 323): the spec's three paths
// only. Pure handler; shared wiring/OpenAPI are the Coordinator's —
// not claimed live until wired. Actor, tenant and role come from the
// host session argument, never body/query: learnerId/tenantId/role/
// status/outcome/count fields in the payload are dropped by the
// whitelists before the service sees them. There is no DELETE or
// edit path — progress cannot be dressed up.
import { errorBody, MistakeNotebookError } from "./errors.js";
import { screenForNotebook, screenForSummary } from "./screen.js";

export const MISTAKE_NOTEBOOK_ROUTES = Object.freeze([
  "GET /api/learning/mistakes/me",
  "POST /api/learning/mistakes/{id}/review",
  "GET /api/learning/mistakes/summary",
]);

const ID = "([A-Za-z0-9][A-Za-z0-9._-]{0,127})";
const REVIEW_PATH = new RegExp(`^/api/learning/mistakes/${ID}/review$`);

const pick = (body, fields) => Object.fromEntries(
  fields.filter((f) => body?.[f] !== undefined).map((f) => [f, body[f]]));

export function createMistakeNotebookRoutes(service) {
  return async function handle({ method, path, actor, query = {}, body = {} } = {}) {
    const locale = query.locale === "en" ? "en" : "bn";
    const clean = String(path ?? "").split("?")[0];
    const reviewMatch = clean.match(REVIEW_PATH);
    const known = clean === "/api/learning/mistakes/me" ||
      clean === "/api/learning/mistakes/summary" || Boolean(reviewMatch);
    try {
      if (method === "GET" && clean === "/api/learning/mistakes/me") {
        const data = await service.getMyNotebook(actor);
        if (query.format === "screen")
          return { status: 200, body: { html: screenForNotebook(data, locale) } };
        return { status: 200, body: { data } };
      }
      if (method === "GET" && clean === "/api/learning/mistakes/summary") {
        const data = await service.getSummary(actor, pick(query, ["learnerId", "courseId"]));
        if (query.format === "screen")
          return { status: 200, body: { html: screenForSummary(data, locale) } };
        return { status: 200, body: { data } };
      }
      if (reviewMatch && method === "POST") {
        const data = await service.review(actor, reviewMatch[1],
          pick(body, ["submittedAnswer", "idempotencyKey"]));
        return { status: 200, body: { data } };
      }
      if (known) return { status: 405, body: errorBody("METHOD_NOT_ALLOWED") };
      return { status: 404, body: errorBody("NOT_FOUND") };
    } catch (e) {
      if (e instanceof MistakeNotebookError)
        return { status: e.status, body: errorBody(e.code, e.extra) };
      throw e;
    }
  };
}
