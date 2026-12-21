// Empty-state API surface (step 363), spec paths:
//   GET /api/ui/empty-states/{context}   (any signed-in role)
//   GET /api/admin/empty-states/templates (platform_admin only)
// No write route: templates enter only through host-side registration
// with validation, so a fake message cannot be planted via the API.
// Actor comes from the host session argument, never query/body --
// query role/tenantId/itemCount are ignored on purpose: permission
// and counts are server-side facts, and trusting them from the
// client would let a caller fake an empty (or non-empty) screen.
// The host passes the already-checked facts via `facts`.
// Shared wiring/OpenAPI are the Coordinator's; not claimed live
// until wired.
import { screenForEmptyState } from "./screen.js";

export const EMPTY_STATE_ROUTES = Object.freeze([
  "GET /api/ui/empty-states/{context}",
  "GET /api/admin/empty-states/templates",
]);

const ERRORS = {
  UNAUTHENTICATED: { status: 401, bn: "প্রবেশ করুন", en: "Sign in required" },
  FORBIDDEN: { status: 403, bn: "অনুমতি নেই", en: "Forbidden" },
  VALIDATION_FAILED: { status: 400, bn: "ভুল অনুরোধ", en: "Invalid request" },
  NOT_FOUND: { status: 404, bn: "পাওয়া যায়নি", en: "Not found" },
  METHOD_NOT_ALLOWED: { status: 405, bn: "এই পদ্ধতি চলবে না", en: "Method not allowed" },
};

export function createEmptyStateRoutes(service) {
  return async function handle({ method, path, actor, query = {}, facts = {} } = {}) {
    const locale = query.locale === "en" ? "en" : "bn";
    const clean = String(path ?? "").split("?")[0];
    const errorBody = (code) => {
      const e = ERRORS[code] ?? ERRORS.VALIDATION_FAILED;
      return { status: e.status,
        body: { error: { code, message: { bn: e.bn, en: e.en } } } };
    };
    try {
      const match = clean.match(/^\/api\/ui\/empty-states\/([a-z0-9_]{1,48})$/);
      if (method === "GET" && match) {
        const data = service.resolve({
          actor, context: match[1],
          itemCount: facts.itemCount ?? 0,
          filterActive: facts.filterActive === true,
          permission: facts.permission ?? "granted",
          loadStatus: facts.loadStatus ?? "ok",
          requestId: facts.requestId,
        });
        return { status: 200,
          body: { data, screen: screenForEmptyState(data, locale) } };
      }
      if (method === "GET" && clean === "/api/admin/empty-states/templates")
        return { status: 200, body: { data: service.catalogForAdmin(actor) } };
      const known = Boolean(match) ||
        clean === "/api/admin/empty-states/templates";
      return errorBody(known ? "METHOD_NOT_ALLOWED" : "NOT_FOUND");
    } catch (e) {
      return errorBody(ERRORS[e?.code] ? e.code : "VALIDATION_FAILED");
    }
  };
}
