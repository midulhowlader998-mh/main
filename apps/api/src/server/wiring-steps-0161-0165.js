/**
 * Steps 161-165 — error-messages shared wiring (coordinator merge).
 * Spec path translates to /api/v1: GET /api/v1/admin/errors/catalog
 * (platform.system.configure; actor platform_admin derived from that
 * grant, never the query). Read-only: there is deliberately no write
 * route, so a fake message cannot be planted through the API; code
 * registration stays host-only (services.errorCatalog161.register).
 *
 * The uniform envelope is bound in server/errors.js: every API error
 * whose code is in the catalog now also carries the catalog title,
 * guidance and retryable flag (bn+en, params interpolated from safe
 * numeric detail only) plus fields/retryAfterSeconds where they
 * apply — a superset of the previous { code, message, details? }
 * shape, so existing clients keep working. Module-specific codes
 * outside the catalog keep their own code/message/status exactly;
 * collapsing them to UNKNOWN_ERROR would break the API contract, so
 * catalog coverage grows by host registration, not by rewriting
 * answers. Catalog DB sync (error_catalog tables) and live
 * PostgreSQL proof are still blocked; the code catalog is the
 * source of truth.
 */
import { HttpError } from "./errors.js";
import {
  createErrorService, createErrorRoutes,
} from "../modules/platform/errors/index.js";

export const ERROR_CATALOG_ROUTE_PERMISSIONS = Object.freeze({
  "GET /api/v1/admin/errors/catalog": "platform.system.configure",
});

export function createErrorCatalogWiring(deps = {}) {
  let service = deps.service ?? null;
  if (!service) {
    const { service: _s, isPlatformAdmin, ...opts } = deps;
    service = createErrorService(opts);
  }
  const handle = createErrorRoutes(service);
  const routes = [
    { method: "GET", path: "/api/v1/admin/errors/catalog",
      permission:
        ERROR_CATALOG_ROUTE_PERMISSIONS["GET /api/v1/admin/errors/catalog"],
      handler: async (ctx) => {
        if (!ctx?.accountId)
          throw new HttpError(401, "UNAUTHENTICATED",
            "authentication required", "প্রথমে লগইন করতে হবে");
        const admin = typeof deps.isPlatformAdmin === "function"
          ? deps.isPlatformAdmin(ctx) === true : false;
        const res = await handle({ method: "GET",
          path: "/api/admin/errors/catalog",
          actor: { accountId: ctx.accountId, tenantId: null,
            role: admin ? "platform_admin" : "member" },
          query: { locale: ctx.query?.locale === "en" ? "en" : "bn" } });
        if (res.status >= 400) {
          const e = res.body?.error ?? {};
          throw new HttpError(res.status, e.code ?? "INTERNAL",
            e.message?.en ?? "internal server error",
            e.message?.bn ?? "সার্ভারে অভ্যন্তরীণ ত্রুটি ঘটেছে");
        }
        // The module answers { data: catalog } for its spec envelope;
        // the wired app wraps once in { data, requestId }, so unwrap
        // here instead of nesting data.data.
        return { status: res.status, body: res.body.data };
      } },
  ];
  return { routes, service };
}
