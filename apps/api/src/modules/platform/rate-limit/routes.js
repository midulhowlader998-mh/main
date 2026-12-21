// Rate-limit API surface (step 143), spec paths:
//   middleware in front of every API (createRateLimitMiddleware)
//   GET   /api/admin/rate-limits
//   PATCH /api/admin/rate-limits/{id}
// Pure handlers: actor/ip come from the host session/socket arguments,
// never the query/body/headers. Shared wiring/OpenAPI are the
// Coordinator's; not claimed live until wired (and the coordinator
// must reconcile this with the existing server-layer limiter so a
// request is not double-counted under two rule sets).
import { errorMessages } from "./errors.js";
import { screenForAdminRules, screenForLimited } from "./screen.js";

export const RATE_LIMIT_ROUTES = Object.freeze([
  "GET /api/admin/rate-limits",
  "PATCH /api/admin/rate-limits/{id}",
]);

export function createRateLimitRoutes(service) {
  return async function handle({ method, path, actor, body = {},
    query = {} } = {}) {
    const locale = query.locale === "en" ? "en" : "bn";
    try {
      const clean = String(path ?? "").split("?")[0];
      if (method === "GET" && clean === "/api/admin/rate-limits") {
        const result = service.listRules(actor);
        return { status: 200,
          body: { ...result, screen: screenForAdminRules(result, locale) } };
      }
      const m = /^\/api\/admin\/rate-limits\/([a-z][a-z0-9-]*)$/.exec(clean);
      if (method === "PATCH" && m) {
        // body.role / body.tenantId are ignored: admin identity is the
        // session actor only.
        const rule = await service.patchRule(actor, m[1], body);
        const result = service.listRules(actor);
        return { status: 200,
          body: { rule, screen: screenForAdminRules(result, locale) } };
      }
      const known = clean === "/api/admin/rate-limits" || Boolean(m);
      const code = known ? "METHOD_NOT_ALLOWED" : "NOT_FOUND";
      return { status: known ? 405 : 404,
        body: { error: { code, messages: errorMessages(code) } } };
    } catch (e) {
      const code = e.code ?? "INTERNAL";
      return { status: e.statusCode ?? 500,
        body: { error: { code, messages: errorMessages(code),
          ...(e.details ? { details: e.details } : {}) } } };
    }
  };
}

/**
 * Middleware decision for the host to place in front of every API
 * route. Returns { allowed, status, headers, body? } -- on denial the
 * body is the honest bn/en message with retryAfterSeconds and a
 * Retry-After header; the downstream handler must not run.
 */
export function createRateLimitMiddleware(service) {
  return async function middleware({ method, path, actor = null, ip = null,
    headers = {}, subjectKey = null, costBytes = null, locale = "bn" } = {}) {
    try {
      const r = await service.check(
        { method, path, actor, ip, headers, subjectKey, costBytes });
      return { allowed: true, status: 200, category: r.category,
        headers: r.headers ?? {} };
    } catch (e) {
      const code = e.code ?? "INTERNAL";
      const retry = e.details?.retryAfterSeconds;
      return { allowed: false, status: e.statusCode ?? 500,
        headers: retry ? { "retry-after": String(retry) } : {},
        body: { error: { code, messages: errorMessages(code),
            ...(retry ? { retryAfterSeconds: retry } : {}) },
          screen: code === "RATE_LIMITED"
            ? screenForLimited({ retryAfterSeconds: retry ?? 0 }, locale)
            : null } };
    }
  };
}
