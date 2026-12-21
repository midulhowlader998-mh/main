// Institution-dashboard API surface (step 353). Pure handler factory;
// shared wiring/OpenAPI are the Coordinator's — NOT wired, not live.
// Actor and tenant come from the host session argument, never
// body/query: role/tenantId/isOps/classIds in the payload are
// dropped before the service. institutionId is a query selector
// only; the service still requires it to be the actor's own.
import { errorBody } from "./errors.js";
import { screenForDashboard, screenForClasses, screenForReports }
  from "./screen.js";

export const INSTITUTION_DASHBOARD_ROUTES = Object.freeze([
  "GET /api/dashboard/institution",
  "GET /api/dashboard/institution/classes",
  "GET /api/dashboard/institution/reports",
  // Architect-approved addition (design doc): widget layout only,
  // carries no tenant data beyond the caller's own preferences.
  "PUT /api/dashboard/institution/widgets",
]);

const num = (v) => v === undefined ? undefined : Number(v);

export function createInstitutionDashboardRoutes(service) {
  return async function handle({ method, path, actor, tenantId,
    query = {}, body = {} } = {}) {
    const locale = query.locale === "en" ? "en" : "bn";
    const clean = String(path ?? "").split("?")[0];
    const known = [
      "/api/dashboard/institution",
      "/api/dashboard/institution/classes",
      "/api/dashboard/institution/reports",
      "/api/dashboard/institution/widgets",
    ].includes(clean);
    const institutionId = query.institutionId ?? body?.institutionId;
    try {
      if (method === "GET" && clean === "/api/dashboard/institution") {
        const data = await service.getDashboard(
          { tenantId, actor, institutionId });
        return { status: 200, body: { data,
          screen: screenForDashboard(data, locale) } };
      }
      if (method === "GET" &&
          clean === "/api/dashboard/institution/classes") {
        const data = await service.getClasses({ tenantId, actor,
          institutionId, limit: num(query.limit),
          offset: num(query.offset) });
        return { status: 200, body: { data,
          screen: screenForClasses(data, locale) } };
      }
      if (method === "GET" &&
          clean === "/api/dashboard/institution/reports") {
        const data = await service.getReports({ tenantId, actor,
          institutionId, limit: num(query.limit) });
        return { status: 200, body: { data,
          screen: screenForReports(data, locale) } };
      }
      if (method === "PUT" &&
          clean === "/api/dashboard/institution/widgets") {
        const data = await service.setWidgetLayout({ tenantId, actor,
          institutionId, widgets: body?.widgets });
        return { status: 200, body: { data } };
      }
      return { status: known ? 405 : 404,
        body: errorBody(known ? "METHOD_NOT_ALLOWED" : "NOT_FOUND") };
    } catch (e) {
      const code = e?.code ?? "NOT_FOUND";
      return { status: e?.status ?? 404, body: errorBody(code) };
    }
  };
}
