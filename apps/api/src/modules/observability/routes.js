// Observability API surface (step 148), spec paths:
//   GET  /api/admin/observability/health
//   GET  /api/admin/observability/errors
//   POST /api/admin/observability/alerts   (create an alert rule)
// Pure handler: actor comes from the host session argument, never the
// query/body. Health/error/metric writes are host-only and have no
// route, so a client cannot post a fake health answer. Shared
// wiring/OpenAPI are the Coordinator's; not claimed live until wired.
import { errorMessages } from "./errors.js";
import { screenForHealth, screenForErrors, screenForAlerts, screenForError }
  from "./screen.js";

export const OBSERVABILITY_ROUTES = Object.freeze([
  "GET /api/admin/observability/health",
  "GET /api/admin/observability/errors",
  "POST /api/admin/observability/alerts",
]);
const PATHS = Object.freeze([
  "/api/admin/observability/health",
  "/api/admin/observability/errors",
  "/api/admin/observability/alerts",
]);
const intParam = (v, fallback) => {
  if (v === undefined || v === null || v === "") return fallback;
  const n = Number(v);
  return Number.isInteger(n) ? n : NaN;
};

export function createObservabilityRoutes(service) {
  return async function handle({ method, path, actor, body = {}, query = {} } = {}) {
    const locale = query.locale === "en" ? "en" : "bn";
    try {
      const clean = String(path ?? "").split("?")[0];
      if (method === "GET" && clean === PATHS[0]) {
        const result = service.getHealth(actor);
        return { status: 200, body: { ...result, screen: screenForHealth(result, locale) } };
      }
      if (method === "GET" && clean === PATHS[1]) {
        // query.tenantId is ignored: scope is bound from the session.
        const result = service.listErrors(actor, {
          module: query.module ?? null,
          page: intParam(query.page, 1),
          pageSize: intParam(query.pageSize, 20),
        });
        return { status: 200, body: { ...result, screen: screenForErrors(result, locale) } };
      }
      if (method === "POST" && clean === PATHS[2]) {
        const result = service.createAlertRule(actor, body);
        return { status: 201, body: { ...result,
          screen: screenForAlerts(result, locale) } };
      }
      const known = PATHS.includes(clean);
      const code = known ? "METHOD_NOT_ALLOWED" : "NOT_FOUND";
      return { status: known ? 405 : 404,
        body: { error: { code, messages: errorMessages(code) },
          screen: screenForError(code, locale) } };
    } catch (e) {
      const code = e.code ?? "INTERNAL";
      return { status: e.statusCode ?? 500,
        body: { error: { code, messages: errorMessages(code),
                ...(e.details ? { details: e.details } : {}) },
                screen: screenForError(code, locale) } };
    }
  };
}
