// Learning-streak API surface (step 328). Pure handler factory;
// shared wiring/OpenAPI are the Coordinator's — not claimed live
// until wired. Actor, tenant and role come from the host session
// argument, never body/query: any tenantId/role/streak/date/day in
// the payload is dropped by the field whitelists before the service
// sees it. learnerId is passed through only so the service can
// refuse or scope-check it (verified-guardian path).
import { errorBody, StreakError } from "./errors.js";
import {
  screenForStreak, screenForStreakError, screenForStreakHistory,
} from "./screen.js";

export const STREAK_ROUTES = Object.freeze([
  "GET /api/learning/streak/me",
  "POST /api/learning/activity/ping",
  "GET /api/learning/streak/history",
  "PUT /api/learning/streak/settings",
  "POST /api/learning/streak/pauses",
  "DELETE /api/learning/streak/pauses/{pauseId}",
  "GET /api/learning/streak/courses/{courseId}/summary",
]);
const ID = "([A-Za-z0-9][A-Za-z0-9._-]{0,127})";
const PAUSE_PATH = new RegExp(`^/api/learning/streak/pauses/${ID}$`);
const SUMMARY_PATH = new RegExp(`^/api/learning/streak/courses/${ID}/summary$`);

const pick = (body, fields) => Object.fromEntries(
  fields.filter((f) => body?.[f] !== undefined).map((f) => [f, body[f]]));

const PING_FIELDS = ["type", "sourceRef", "clientTime", "idempotencyKey", "learnerId"];

export function createStreakRoutes(service) {
  return async function handle({ method, path, actor, query = {}, body = {} } = {}) {
    const locale = query.locale === "en" ? "en" : "bn";
    const clean = String(path ?? "").split("?")[0];
    const pauseMatch = clean.match(PAUSE_PATH);
    const summaryMatch = clean.match(SUMMARY_PATH);
    const known = STREAK_ROUTES.some((r) => r.endsWith(` ${clean}`)) ||
      Boolean(pauseMatch || summaryMatch);
    try {
      if (method === "GET" && clean === "/api/learning/streak/me") {
        const data = await service.getMyStreak(actor, pick(query, ["learnerId"]));
        if (query.format === "screen")
          return { status: 200, body: { html: screenForStreak(data, locale) } };
        return { status: 200, body: { data } };
      }
      if (method === "POST" && clean === "/api/learning/activity/ping") {
        const data = await service.ping(actor, pick(body, PING_FIELDS));
        const status = data.counted && !data.duplicate ? 201 : 200;
        return { status, body: { data } };
      }
      if (method === "GET" && clean === "/api/learning/streak/history") {
        const data = await service.getHistory(
          actor, pick(query, ["learnerId", "days"]));
        if (query.format === "screen")
          return { status: 200, body: { html: screenForStreakHistory(data, locale) } };
        return { status: 200, body: { data } };
      }
      if (method === "PUT" && clean === "/api/learning/streak/settings") {
        const data = await service.updateSettings(
          actor, pick(body, ["weeklyGoalDays", "learnerId"]));
        return { status: 200, body: { data } };
      }
      if (method === "POST" && clean === "/api/learning/streak/pauses") {
        const data = await service.createPause(
          actor, pick(body, ["startDate", "endDate", "learnerId"]));
        return { status: 201, body: { data } };
      }
      if (pauseMatch && method === "DELETE") {
        const data = await service.cancelPause(actor, pauseMatch[1]);
        return { status: 200, body: { data } };
      }
      if (summaryMatch && method === "GET") {
        const data = await service.getClassSummary(actor, summaryMatch[1]);
        return { status: 200, body: { data } };
      }
      if (known) return { status: 405, body: errorBody("METHOD_NOT_ALLOWED") };
      return { status: 404, body: errorBody("NOT_FOUND") };
    } catch (e) {
      if (e instanceof StreakError) {
        if (query.format === "screen" && e.status >= 500)
          return { status: e.status, body: { html: screenForStreakError(locale), ...errorBody(e.code, e.extra) } };
        return { status: e.status, body: errorBody(e.code, e.extra) };
      }
      throw e;
    }
  };
}
