// Teacher-dashboard API surface (step 343). Pure handler factory;
// shared wiring/OpenAPI are the Coordinator's — not claimed live
// until wired. Actor, tenant and role come from the host session
// argument, never query/body: any tenantId/teacherId/role/count in
// the payload is dropped by the query whitelist before the service
// sees it. Read-only surface: there is no mark-changing route here.
import { errorBody, TeacherDashboardError } from "./errors.js";
import {
  screenForTeacherClass, screenForTeacherDashboard,
  screenForTeacherDashboardError, screenForTeacherPending,
} from "./screen.js";

export const TEACHER_DASHBOARD_ROUTES = Object.freeze([
  "GET /api/dashboard/teacher",
  "GET /api/dashboard/teacher/classes/{id}",
  "GET /api/dashboard/teacher/pending",
]);

const ID = "([A-Za-z0-9][A-Za-z0-9._-]{0,127})";
const CLASS_PATH = new RegExp(`^/api/dashboard/teacher/classes/${ID}$`);

const pick = (query, fields) => Object.fromEntries(
  fields.filter((f) => query?.[f] !== undefined).map((f) => [f, query[f]]));

export function createTeacherDashboardRoutes(service) {
  return async function handle({ method, path, actor, query = {} } = {}) {
    const locale = query.locale === "en" ? "en" : "bn";
    const clean = String(path ?? "").split("?")[0];
    const classMatch = clean.match(CLASS_PATH);
    const known = clean === "/api/dashboard/teacher" ||
      clean === "/api/dashboard/teacher/pending" || Boolean(classMatch);
    try {
      if (method === "GET" && clean === "/api/dashboard/teacher") {
        const data = await service.getDashboard(
          actor, pick(query, ["limit", "offset"]));
        if (query.format === "screen")
          return { status: 200, body: { html: screenForTeacherDashboard(data, locale) } };
        return { status: 200, body: { data } };
      }
      if (method === "GET" && clean === "/api/dashboard/teacher/pending") {
        const data = await service.getPending(
          actor, pick(query, ["classId", "limit", "offset"]));
        if (query.format === "screen")
          return { status: 200, body: { html: screenForTeacherPending(data, locale) } };
        return { status: 200, body: { data } };
      }
      if (classMatch && method === "GET") {
        const data = await service.getClass(actor, classMatch[1]);
        if (query.format === "screen")
          return { status: 200, body: { html: screenForTeacherClass(data, locale) } };
        return { status: 200, body: { data } };
      }
      if (known) return { status: 405, body: errorBody("METHOD_NOT_ALLOWED") };
      return { status: 404, body: errorBody("NOT_FOUND") };
    } catch (e) {
      if (e instanceof TeacherDashboardError) {
        if (query.format === "screen" && e.status >= 500)
          return { status: e.status,
            body: { html: screenForTeacherDashboardError(locale),
                    ...errorBody(e.code, e.extra) } };
        return { status: e.status, body: errorBody(e.code, e.extra) };
      }
      throw e;
    }
  };
}
