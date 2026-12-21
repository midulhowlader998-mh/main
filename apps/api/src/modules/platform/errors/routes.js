// Error-catalog API surface (step 163), spec path:
//   GET /api/admin/errors/catalog   (platform_admin only, read-only)
// There is deliberately no write route: messages enter the catalog
// only through host-side registration with validation, so a fake
// message cannot be planted through the API. Actor comes from the
// host session argument, never query/body. Shared wiring/OpenAPI are
// the Coordinator's; not claimed live until wired.
import { screenForError } from "./screen.js";

export const ERROR_ROUTES = Object.freeze(["GET /api/admin/errors/catalog"]);

export function createErrorRoutes(service) {
  return async function handle({ method, path, actor, query = {} } = {}) {
    const locale = query.locale === "en" ? "en" : "bn";
    const clean = String(path ?? "").split("?")[0];
    try {
      if (method === "GET" && clean === "/api/admin/errors/catalog") {
        // query.role / query.tenantId ignored on purpose: permission
        // is bound from the session actor server-side.
        return { status: 200, body: { data: service.catalogForAdmin(actor) } };
      }
      const known = clean === "/api/admin/errors/catalog";
      const { status, body } = service.envelope({
        code: known ? "METHOD_NOT_ALLOWED" : "NOT_FOUND" });
      return { status, body: { ...body, screen: screenForError(body, locale) } };
    } catch (e) {
      const { status, body } = service.envelopeFromError(e);
      return { status, body: { ...body, screen: screenForError(body, locale) } };
    }
  };
}
