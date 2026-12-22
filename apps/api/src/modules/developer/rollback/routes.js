// ধাপ ৫৯৩ পথ-কারখানা: যৌথ সার্ভারে যুক্ত করা সমন্বয়কারীর কাজ।
// ভাড়াটে/অভিনেতা/ভূমিকা হোস্ট অধিবেশন থেকে; দেহ থেকে কখনো নয়।
import { errorMessages } from "./errors.js";
import { rollbackScreen, rollbackErrorScreen } from "./screen.js";
const dec = (v) => { try { return decodeURIComponent(v); } catch { return v; } };
export const ROLLBACK_ROUTES = Object.freeze([
  "POST /api/developer/rollback/releases",
  "GET /api/developer/rollback/releases/:artifactId",
  "POST /api/developer/rollback/releases/:artifactId/:version/yank",
  "POST /api/developer/rollback/deployments",
  "GET /api/developer/rollback/deployments",
  "GET /api/developer/rollback/deployments/:siteId/:artifactId",
  "GET /api/developer/rollback/deployments/:siteId/:artifactId/preview",
  "GET /api/developer/rollback/deployments/:siteId/:artifactId/history",
  "POST /api/developer/rollback/deployments/:siteId/:artifactId/rollback",
  "GET /api/developer/rollback/executions/:executionId",
  "GET /api/developer/rollback/screen",
  "GET /api/admin/developer/rollback/audit",
  "GET /api/admin/developer/rollback/stats",
]);
export function createRollbackRoutes(service) {
  return async function handle(
    { method, path, actor = {}, body = {}, query = {} } = {}) {
    const locale = query.locale === "en" ? "en" : "bn";
    const clean = String(path ?? "").split("?")[0];
    const a = { tenantId: actor.tenantId ?? null,
      actorId: actor.actorId ?? null, role: actor.role ?? "site_owner" };
    try {
      const base = "/api/developer/rollback";
      if (method === "POST" && clean === `${base}/releases`)
        return { status: 201, body: service.registerRelease(a, body) };
      if (method === "POST" && clean === `${base}/deployments`)
        return { status: 201, body: service.recordDeployment(a, body) };
      if (method === "GET" && clean === `${base}/deployments`)
        return { status: 200, body: service.listDeployments(a) };
      if (method === "GET" && clean === `${base}/screen`) {
        let deployment = null, preview = null, history = [];
        if (query.siteId && query.artifactId) {
          deployment = service.getDeployment(a, query.siteId, query.artifactId);
          preview = service.previewRollback(a, query.siteId, query.artifactId);
          history = service.history(a, query.siteId, query.artifactId).executions;
        }
        return { status: 200, body: { screen: rollbackScreen(
          { deployment, preview, history, role: a.role }, locale) } };
      }
      if (method === "GET" && clean === "/api/admin/developer/rollback/audit")
        return { status: 200, body: service.auditTrail(a) };
      if (method === "GET" && clean === "/api/admin/developer/rollback/stats")
        return { status: 200, body: service.stats(a) };
      let m = clean.match(
        /^\/api\/developer\/rollback\/deployments\/([^/]+)\/([^/]+)\/rollback$/);
      if (method === "POST" && m)
        return { status: 200, body: await service.rollback(
          a, dec(m[1]), dec(m[2]), body) };
      m = clean.match(
        /^\/api\/developer\/rollback\/deployments\/([^/]+)\/([^/]+)\/(preview|history)$/);
      if (method === "GET" && m) {
        const siteId = dec(m[1]);
        const artifactId = dec(m[2]);
        return { status: 200, body: m[3] === "preview"
          ? service.previewRollback(a, siteId, artifactId)
          : service.history(a, siteId, artifactId) };
      }
      m = clean.match(
        /^\/api\/developer\/rollback\/deployments\/([^/]+)\/([^/]+)$/);
      if (method === "GET" && m)
        return { status: 200, body: service.getDeployment(
          a, dec(m[1]), dec(m[2])) };
      m = clean.match(
        /^\/api\/developer\/rollback\/releases\/([^/]+)\/([^/]+)\/yank$/);
      if (method === "POST" && m)
        return { status: 200, body: service.yankRelease(
          a, dec(m[1]), dec(m[2]), body) };
      m = clean.match(/^\/api\/developer\/rollback\/releases\/([^/]+)$/);
      if (method === "GET" && m)
        return { status: 200, body: service.listReleases(
          a, dec(m[1])) };
      m = clean.match(/^\/api\/developer\/rollback\/executions\/([^/]+)$/);
      if (method === "GET" && m)
        return { status: 200, body: service.getExecution(
          a, dec(m[1])) };
      const known = clean.startsWith(base)
        || clean.startsWith("/api/admin/developer/rollback");
      const code = known ? "VALIDATION" : "NOT_FOUND";
      return { status: known ? 405 : 404,
        body: { error: { code, messages: errorMessages(code) },
          screen: rollbackErrorScreen(code, locale) } };
    } catch (e) {
      const code = e.code ?? "INTERNAL";
      const details = e.details ? { details: e.details } : {};
      return { status: e.status ?? 500,
        body: { error: { code, messages: errorMessages(code), ...details },
          screen: rollbackErrorScreen(code, locale) } };
    }
  };
}
