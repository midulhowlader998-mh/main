// Progress-report API surface (step 378). Pure handler factory;
// shared wiring/OpenAPI are the Coordinator's — not claimed live
// until wired. Actor, tenant and role come from the host session
// argument, never query/body: any tenantId/role/count/percent/grade
// in the payload is dropped by the whitelist before the service sees
// it, so a snapshot number cannot be tampered with from the client.
// There is no update route: a snapshot is immutable.
import { errorBody, ProgressReportError } from "./errors.js";
import {
  screenForProgressReport, screenForProgressReportError,
} from "./screen.js";

export const PROGRESS_REPORT_ROUTES = Object.freeze([
  "POST /api/reports/progress",
  "GET /api/reports/progress/{id}",
  "GET /api/reports/progress/{id}/export",
]);

const ID = "([A-Za-z0-9][A-Za-z0-9._-]{0,127})";
const REPORT_PATH = new RegExp(`^/api/reports/progress/${ID}$`);
const EXPORT_PATH = new RegExp(`^/api/reports/progress/${ID}/export$`);

const pick = (obj, fields) => Object.fromEntries(
  fields.filter((f) => obj?.[f] !== undefined).map((f) => [f, obj[f]]));

export function createProgressReportRoutes(service) {
  return async function handle(
    { method, path, actor, query = {}, body = {} } = {}) {
    const locale = query.locale === "en" || body?.locale === "en"
      ? "en" : "bn";
    const clean = String(path ?? "").split("?")[0];
    const reportMatch = clean.match(REPORT_PATH);
    const exportMatch = clean.match(EXPORT_PATH);
    const known = clean === "/api/reports/progress" ||
      Boolean(reportMatch) || Boolean(exportMatch);
    try {
      if (method === "POST" && clean === "/api/reports/progress") {
        const data = await service.createReport(actor, pick(body, [
          "subjectType", "learnerId", "classId", "locale",
          "periodStart", "periodEnd", "recipients", "idempotencyKey",
        ]));
        if (query.format === "screen")
          return { status: 201,
            body: { html: screenForProgressReport(data, locale) } };
        return { status: 201, body: { data } };
      }
      if (method === "GET" && exportMatch) {
        const data = await service.exportReport(
          actor, exportMatch[1], pick(query, ["format", "idempotencyKey"]));
        return { status: 200, body: { data } };
      }
      if (method === "GET" && reportMatch) {
        const data = await service.getReport(actor, reportMatch[1]);
        if (query.format === "screen")
          return { status: 200,
            body: { html: screenForProgressReport(data, locale) } };
        return { status: 200, body: { data } };
      }
      if (known) return { status: 405, body: errorBody("METHOD_NOT_ALLOWED") };
      return { status: 404, body: errorBody("NOT_FOUND") };
    } catch (e) {
      if (e instanceof ProgressReportError) {
        if (query.format === "screen" && e.status >= 500)
          return { status: e.status,
            body: { html: screenForProgressReportError(locale),
                    ...errorBody(e.code, e.extra) } };
        return { status: e.status, body: errorBody(e.code, e.extra) };
      }
      throw e;
    }
  };
}
