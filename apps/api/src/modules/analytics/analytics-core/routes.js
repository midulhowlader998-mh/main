// Analytics-core API surface (steps 522-523), spec paths:
//   POST /analytics/events          GET /analytics/overview
//   GET  /analytics/metrics/:key    POST /analytics/exports
// plus the paths the spec's own rules require:
//   GET  /analytics/exports/:id     GET/POST /analytics/metric-definitions
//   GET  /analytics/dead-letters    GET /analytics/daily-rollup
// Pure handlers: actor (identity, role, tenant, scope) comes from the
// host session argument only, never query/body/headers. Shared
// wiring/OpenAPI are the Coordinator's; not claimed live until wired.
import { errorMessages } from "./errors.js";
import { screenForOverview } from "./screen.js";

export const ANALYTICS_CORE_ROUTES = Object.freeze([
  "POST /analytics/events",
  "GET /analytics/overview",
  "GET /analytics/metrics/:key",
  "POST /analytics/exports",
  "GET /analytics/exports/:id",
  "GET /analytics/metric-definitions",
  "POST /analytics/metric-definitions",
  "GET /analytics/dead-letters",
  "GET /analytics/daily-rollup",
]);

export function createAnalyticsCoreRoutes(service) {
  return async function handle({ method, path, actor, body = {}, query = {} } = {}) {
    const locale = query.locale === "en" ? "en" : "bn";
    const rangeQuery = () => {
      const q = {};
      for (const k of ["fromDay", "toDay", "dimension", "format"])
        if (query[k] !== undefined) q[k] = query[k];
      if (query.definitionVersion !== undefined)
        q.definitionVersion = Number(query.definitionVersion);
      return q;
    };
    try {
      const clean = String(path ?? "").split("?")[0];
      const idOf = (re) => re.exec(clean)?.[1] ?? null;
      let m;
      if (method === "POST" && clean === "/analytics/events")
        return { status: 200, body: await service.ingest(actor, body) };
      if (method === "GET" && clean === "/analytics/overview") {
        const overview = await service.overview(actor, rangeQuery());
        return { status: 200, body: { ...overview, screen: screenForOverview(overview, locale) } };
      }
      if (method === "GET" && (m = idOf(/^\/analytics\/metrics\/([\w-]+)$/)))
        return { status: 200, body: await service.metric(actor, m, rangeQuery()) };
      if (method === "POST" && clean === "/analytics/exports")
        return { status: 200, body: await service.createExport(actor, body) };
      if (method === "GET" && (m = idOf(/^\/analytics\/exports\/([\w-]+)$/)))
        return { status: 200, body: await service.getExport(actor, m) };
      if (method === "GET" && clean === "/analytics/metric-definitions")
        return { status: 200, body: await service.listDefinitions(actor) };
      if (method === "POST" && clean === "/analytics/metric-definitions")
        return { status: 200, body: await service.defineMetric(actor, body) };
      if (method === "GET" && clean === "/analytics/dead-letters")
        return { status: 200, body: await service.deadLettersFor(actor) };
      if (method === "GET" && clean === "/analytics/daily-rollup")
        return { status: 200, body: await service.dailyRollup(actor, rangeQuery()) };
      const known = ANALYTICS_CORE_ROUTES.some((r) => {
        const pattern = r.split(" ")[1].replace(/:[^/]+/g, "[^/]+").replace(/\//g, "\\/");
        return new RegExp(`^${pattern}$`).test(clean);
      });
      const code = known ? "METHOD_NOT_ALLOWED" : "NOT_FOUND";
      return { status: code === "NOT_FOUND" ? 404 : 405,
        body: { error: { code, messages: errorMessages(code) } } };
    } catch (err) {
      const code = err.code ?? "INTERNAL";
      return { status: err.statusCode ?? 500,
        body: { error: { code, messages: errorMessages(code) } } };
    }
  };
}
