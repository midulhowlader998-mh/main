// Search-core API surface (step 138), spec paths:
//   GET  /api/search?q=&type=
//   POST /api/admin/search/reindex
// Pure handler: actor comes from the host session argument, never the
// query/body. Shared wiring/OpenAPI are the Coordinator's; not claimed
// live until wired. Indexing enqueue is host-only, never routed.
import { errorMessages } from "./errors.js";
import { screenForSearch, screenForError } from "./screen.js";

export const SEARCH_CORE_ROUTES = Object.freeze([
  "GET /api/search",
  "POST /api/admin/search/reindex",
]);

const intParam = (v, fallback) => {
  if (v === undefined || v === null || v === "") return fallback;
  const n = Number(v);
  return Number.isInteger(n) ? n : NaN;
};

export function createSearchCoreRoutes(service) {
  return async function handle({ method, path, actor, body = {}, query = {} } = {}) {
    const locale = query.locale === "en" ? "en" : "bn";
    try {
      const clean = String(path ?? "").split("?")[0];
      if (method === "GET" && clean === "/api/search") {
        // query.tenantId / query.userId are ignored on purpose: tenant
        // and permission are bound from the session actor server-side.
        const result = service.search(actor, {
          q: query.q ?? "",
          type: query.type ?? null,
          page: intParam(query.page, 1),
          pageSize: intParam(query.pageSize, 20),
        });
        return { status: 200, body: { ...result, screen: screenForSearch(result, locale) } };
      }
      if (method === "POST" && clean === "/api/admin/search/reindex") {
        const result = await service.reindex(actor,
          { tenantId: body.tenantId ?? null });
        return { status: 200, body: result };
      }
      const known = clean === "/api/search" || clean === "/api/admin/search/reindex";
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
