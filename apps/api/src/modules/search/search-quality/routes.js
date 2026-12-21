// Route factory (step 508) — NOT wired into the shared server here; the
// coordinator mounts it. Distinct prefix avoids colliding with the
// existing search-core routes. Tenant, actor and role come from the host
// session only; body/query copies are overridden or ignored, and raw
// queries are never echoed back in errors or logs.
import { errorMessages } from "./errors.js";
import { searchQualityScreen, searchQualityErrorScreen } from "./screen.js";

export const SEARCH_QUALITY_ROUTES = Object.freeze([
  "GET /api/search-quality/search",
  "GET /api/search-quality/search/screen",
  "GET /api/search-quality/suggest",
  "POST /api/admin/search-quality/reindex",
  "GET /api/admin/search-quality/zero-results",
  "GET /api/admin/search-quality/synonyms",
  "POST /api/admin/search-quality/synonyms",
  "DELETE /api/admin/search-quality/synonyms/:id",
  "POST /api/admin/search-quality/evaluate",
  "GET /api/admin/search-quality/stats",
]);
export function createSearchQualityRoutes(service) {
  const viewer = (c) => ({ tenantId: c.tenantId ?? null, actorId: c.actorId ?? null, role: c.role ?? "guest" });
  const intParam = (v, fallback) => {
    if (v === undefined || v === null || v === "") return fallback;
    const n = Number(v); return Number.isInteger(n) ? n : NaN;
  };
  return async function handle({ method, path, actor = {}, body = {}, query = {} } = {}) {
    const locale = query.locale === "en" ? "en" : "bn";
    const clean = String(path ?? "").split("?")[0];
    try {
      if (method === "GET" && clean === "/api/search-quality/search") {
        const result = service.search(viewer(actor), {
          query: query.q ?? "",
          filters: query.type ? { type: query.type } : {},
          limit: intParam(query.limit, 20), offset: intParam(query.offset, 0),
        });
        return { status: 200, body: result };
      }
      if (method === "GET" && clean === "/api/search-quality/search/screen") {
        const result = service.search(viewer(actor), {
          query: query.q ?? "", filters: query.type ? { type: query.type } : {},
          limit: intParam(query.limit, 20), offset: intParam(query.offset, 0),
        });
        return { status: 200, body: { screen: searchQualityScreen(result, locale), total: result.total } };
      }
      if (method === "GET" && clean === "/api/search-quality/suggest")
        return { status: 200, body: service.suggest(viewer(actor),
          { prefix: query.q ?? "", limit: intParam(query.limit, 10) }) };
      if (method === "POST" && clean === "/api/admin/search-quality/reindex")
        return { status: 200, body: await service.reindex(viewer(actor),
          { tenantId: actor.role === "platform_admin" ? (body.tenantId ?? null) : (actor.tenantId ?? null),
            idempotencyKey: body.idempotencyKey }) };
      if (method === "GET" && clean === "/api/admin/search-quality/zero-results")
        return { status: 200, body: service.listZeroResults(viewer(actor)) };
      if (method === "GET" && clean === "/api/admin/search-quality/synonyms")
        return { status: 200, body: service.listSynonyms(viewer(actor)) };
      if (method === "POST" && clean === "/api/admin/search-quality/synonyms")
        return { status: 201, body: service.addSynonym(viewer(actor),
          { kind: body.kind, terms: body.terms,
            tenantId: actor.role === "platform_admin" ? (body.tenantId ?? null) : undefined }) };
      const synDel = clean.match(/^\/api\/admin\/search-quality\/synonyms\/([^/]+)$/);
      if (method === "DELETE" && synDel)
        return { status: 200, body: service.removeSynonym(viewer(actor), { id: decodeURIComponent(synDel[1]) }) };
      if (method === "POST" && clean === "/api/admin/search-quality/evaluate")
        return { status: 200, body: service.evaluate(viewer(actor), { cases: body.cases }) };
      if (method === "GET" && clean === "/api/admin/search-quality/stats")
        return { status: 200, body: service.stats(viewer(actor)) };
      const known = SEARCH_QUALITY_ROUTES.some((r) => clean.startsWith(r.split(" ")[1].split("/:")[0]));
      const code = known ? "VALIDATION" : "NOT_FOUND";
      return { status: known ? 405 : 404,
        body: { error: { code, messages: errorMessages(code) },
          screen: searchQualityErrorScreen(code, locale) } };
    } catch (e) {
      const code = e.code ?? "INTERNAL";
      return { status: e.status ?? 500,
        body: { error: { code, messages: errorMessages(code) },
          screen: searchQualityErrorScreen(code, locale) } };
    }
  };
}
