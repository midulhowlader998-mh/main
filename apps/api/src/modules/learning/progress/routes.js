// Learning-progress API surface (step 303). Pure handler factory;
// shared wiring/OpenAPI are the Coordinator's — not claimed live
// until wired. Actor, tenant and role come from the host session
// argument, never body/query: any tenantId/role/percent/completed/
// verified in the payload is dropped by the field whitelists before
// the service sees it. learnerId is passed through only so the
// service can refuse or scope-check it (guardian/teacher paths).
import { errorBody, ProgressError } from "./errors.js";
import {
  screenForCourseProgress, screenForMyProgress, screenForProgressError,
} from "./screen.js";

export const PROGRESS_ROUTES = Object.freeze([
  "GET /api/learning/progress/me",
  "GET /api/learning/progress/courses/{courseId}",
  "POST /api/learning/progress/events",
  "GET /api/learning/progress/learners/{learnerId}",
  "GET /api/learning/progress/courses/{courseId}/summary",
  "POST /api/learning/progress/courses/{courseId}/recalculate",
]);

const ID = "([A-Za-z0-9][A-Za-z0-9._-]{0,127})";
const COURSE_PATH = new RegExp(`^/api/learning/progress/courses/${ID}$`);
const SUMMARY_PATH = new RegExp(`^/api/learning/progress/courses/${ID}/summary$`);
const RECALC_PATH = new RegExp(`^/api/learning/progress/courses/${ID}/recalculate$`);
const LEARNER_PATH = new RegExp(`^/api/learning/progress/learners/${ID}$`);

const pick = (body, fields) => Object.fromEntries(
  fields.filter((f) => body?.[f] !== undefined).map((f) => [f, body[f]]));

const EVENT_FIELDS = ["courseId", "lessonId", "learnerId", "type", "percent",
  "score", "evidenceRef", "occurredAt", "idempotencyKey"];

export function createProgressRoutes(service) {
  return async function handle({ method, path, actor, query = {}, body = {} } = {}) {
    const locale = query.locale === "en" ? "en" : "bn";
    const clean = String(path ?? "").split("?")[0];
    const courseMatch = clean.match(COURSE_PATH);
    const summaryMatch = clean.match(SUMMARY_PATH);
    const recalcMatch = clean.match(RECALC_PATH);
    const learnerMatch = clean.match(LEARNER_PATH);
    const known = clean === "/api/learning/progress/me" ||
      clean === "/api/learning/progress/events" ||
      Boolean(courseMatch || summaryMatch || recalcMatch || learnerMatch);
    try {
      if (method === "GET" && clean === "/api/learning/progress/me") {
        const data = await service.getMyProgress(actor);
        if (query.format === "screen")
          return { status: 200, body: { html: screenForMyProgress(data, locale) } };
        return { status: 200, body: { data } };
      }
      if (method === "POST" && clean === "/api/learning/progress/events") {
        const data = await service.recordEvent(actor, pick(body, EVENT_FIELDS));
        return { status: data.duplicate ? 200 : 201, body: { data } };
      }
      if (courseMatch && method === "GET") {
        const data = await service.getCourseProgress(
          actor, courseMatch[1], pick(query, ["learnerId"]));
        if (query.format === "screen")
          return { status: 200, body: { html: screenForCourseProgress(data, locale) } };
        return { status: 200, body: { data } };
      }
      if (learnerMatch && method === "GET") {
        const data = await service.getLearnerProgress(actor, learnerMatch[1]);
        if (query.format === "screen")
          return { status: 200, body: { html: screenForMyProgress(data, locale) } };
        return { status: 200, body: { data } };
      }
      if (summaryMatch && method === "GET")
        return { status: 200, body: { data: await service.getCourseSummary(actor, summaryMatch[1]) } };
      if (recalcMatch && method === "POST")
        return { status: 200, body: { data: await service.recalculate(
          actor, recalcMatch[1], pick(body, ["learnerId"])) } };
      if (known) return { status: 405, body: errorBody("METHOD_NOT_ALLOWED") };
      return { status: 404, body: errorBody("NOT_FOUND") };
    } catch (e) {
      if (e instanceof ProgressError) {
        if (query.format === "screen" && e.status >= 500)
          return { status: e.status, body: { html: screenForProgressError(locale), ...errorBody(e.code, e.extra) } };
        return { status: e.status, body: errorBody(e.code, e.extra) };
      }
      throw e;
    }
  };
}
