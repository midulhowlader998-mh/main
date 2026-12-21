// Student-dashboard API surface (step 348). Pure handler factory;
// shared wiring/OpenAPI are the Coordinator's — not claimed live
// until wired. Actor, tenant and role come from the host session
// argument, never body/query: any tenantId/role/count in the
// payload is dropped by the field whitelist before the service
// sees it. learnerId is passed through only so the service can
// refuse it (learner) or scope-check it (verified guardian).
import { errorBody, StudentDashboardError } from "./errors.js";
import {
  screenForCourses, screenForDashboard, screenForDashboardError,
  screenForNext,
} from "./screen.js";

export const STUDENT_DASHBOARD_ROUTES = Object.freeze([
  "GET /api/dashboard/student",
  "GET /api/dashboard/student/next",
  "GET /api/dashboard/student/courses",
]);

const pick = (query, fields) => Object.fromEntries(
  fields.filter((f) => query?.[f] !== undefined)
    .map((f) => [f, query[f]]));

export function createStudentDashboardRoutes(service) {
  return async function handle({ method, path, actor, query = {} } = {}) {
    const locale = query.locale === "en" ? "en" : "bn";
    const clean = String(path ?? "").split("?")[0];
    const known = STUDENT_DASHBOARD_ROUTES.some(
      (r) => r.endsWith(` ${clean}`));
    try {
      if (method === "GET" && clean === "/api/dashboard/student") {
        const data = await service.getDashboard(
          actor, pick(query, ["learnerId"]));
        if (query.format === "screen")
          return { status: 200, body: { html: screenForDashboard(data, locale) } };
        return { status: 200, body: { data } };
      }
      if (method === "GET" && clean === "/api/dashboard/student/next") {
        const data = await service.getNext(
          actor, pick(query, ["learnerId"]));
        if (query.format === "screen")
          return { status: 200, body: { html: screenForNext(data.next, locale) } };
        return { status: 200, body: { data } };
      }
      if (method === "GET" && clean === "/api/dashboard/student/courses") {
        const data = await service.getCourses(
          actor, pick(query, ["learnerId"]));
        if (query.format === "screen")
          return { status: 200, body: { html: screenForCourses(data, locale) } };
        return { status: 200, body: { data } };
      }
      if (known) return { status: 405, body: errorBody("METHOD_NOT_ALLOWED") };
      return { status: 404, body: errorBody("NOT_FOUND") };
    } catch (e) {
      if (e instanceof StudentDashboardError) {
        if (query.format === "screen" && e.status >= 500)
          return { status: e.status,
                   body: { html: screenForDashboardError(locale),
                           ...errorBody(e.code, e.extra) } };
        return { status: e.status, body: errorBody(e.code, e.extra) };
      }
      throw e;
    }
  };
}
