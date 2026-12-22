// ধাপ ৫৮৮ পথ-কারখানা: যৌথ সার্ভারে যুক্ত করা সমন্বয়কারীর কাজ।
// ভাড়াটে/অভিনেতা/ভূমিকা হোস্ট অধিবেশন থেকে; দেহ থেকে কখনো নয়।
import { errorMessages } from "./errors.js";
import { versioningScreen, versioningErrorScreen } from "./screen.js";
export const VERSIONING_ROUTES = Object.freeze([
  "POST /api/developer/versioning/artifacts",
  "GET /api/developer/versioning/artifacts",
  "GET /api/developer/versioning/artifacts/:id",
  "POST /api/developer/versioning/artifacts/:id/versions",
  "GET /api/developer/versioning/artifacts/:id/versions",
  "GET /api/developer/versioning/artifacts/:id/versions/:version",
  "PATCH /api/developer/versioning/artifacts/:id/versions/:version",
  "POST /api/developer/versioning/artifacts/:id/versions/:version/approve",
  "POST /api/developer/versioning/artifacts/:id/versions/:version/publish",
  "POST /api/developer/versioning/artifacts/:id/versions/:version/yank",
  "GET /api/developer/versioning/artifacts/:id/update-check",
  "POST /api/developer/versioning/installations",
  "GET /api/developer/versioning/installations/:siteId",
  "POST /api/developer/versioning/installations/:siteId/:id/rollback",
  "GET /api/developer/versioning/screen",
  "GET /api/admin/developer/versioning/audit",
  "GET /api/admin/developer/versioning/stats",
]);
export function createVersioningRoutes(service) {
  return async function handle(
    { method, path, actor = {}, body = {}, query = {} } = {}) {
    const locale = query.locale === "en" ? "en" : "bn";
    const clean = String(path ?? "").split("?")[0];
    const a = { tenantId: actor.tenantId ?? null,
      actorId: actor.actorId ?? null, role: actor.role ?? "developer" };
    try {
      const base = "/api/developer/versioning";
      if (method === "POST" && clean === `${base}/artifacts`)
        return { status: 201, body: service.createArtifact(a, body) };
      if (method === "GET" && clean === `${base}/artifacts`)
        return { status: 200, body: service.listArtifacts(a) };
      if (method === "POST" && clean === `${base}/installations`)
        return { status: 201, body: service.recordInstallation(a, body) };
      if (method === "GET" && clean === `${base}/screen`) {
        const artifactId = query.artifactId ?? null;
        let artifact = null, versions = [], update = null;
        if (artifactId) {
          artifact = service.getArtifact(a, artifactId);
          versions = service.listVersions(a, artifactId).versions;
          if (query.current) {
            try {
              update = await service.checkUpdate(a, artifactId, query.current);
            } catch { update = null; } // জানা যায়নি — সৎভাবে অজানা
          }
        }
        return { status: 200, body: { screen: versioningScreen(
          { artifact, versions, update, role: a.role }, locale) } };
      }
      if (method === "GET" && clean === "/api/admin/developer/versioning/audit")
        return { status: 200, body: service.auditTrail(a) };
      if (method === "GET" && clean === "/api/admin/developer/versioning/stats")
        return { status: 200, body: service.stats(a) };
      let m = clean.match(
        /^\/api\/developer\/versioning\/installations\/([^/]+)\/([^/]+)\/rollback$/);
      if (method === "POST" && m)
        return { status: 200, body: service.rollbackInstallation(
          a, decodeURIComponent(m[1]), decodeURIComponent(m[2])) };
      m = clean.match(/^\/api\/developer\/versioning\/installations\/([^/]+)$/);
      if (method === "GET" && m)
        return { status: 200, body: service.listInstallations(
          a, decodeURIComponent(m[1])) };
      m = clean.match(
        /^\/api\/developer\/versioning\/artifacts\/([^/]+)\/versions\/([^/]+)\/(approve|publish|yank)$/);
      if (method === "POST" && m) {
        const id = decodeURIComponent(m[1]);
        const version = decodeURIComponent(m[2]);
        if (m[3] === "approve")
          return { status: 200,
            body: service.approveVersion(a, id, version, body) };
        if (m[3] === "publish")
          return { status: 200,
            body: await service.publishVersion(a, id, version) };
        return { status: 200,
          body: service.yankVersion(a, id, version, body?.reason) };
      }
      m = clean.match(
        /^\/api\/developer\/versioning\/artifacts\/([^/]+)\/versions\/([^/]+)$/);
      if (method === "GET" && m)
        return { status: 200, body: service.getVersion(
          a, decodeURIComponent(m[1]), decodeURIComponent(m[2])) };
      if (method === "PATCH" && m)
        return { status: 200, body: service.updateDraft(
          a, decodeURIComponent(m[1]), decodeURIComponent(m[2]), body) };
      m = clean.match(
        /^\/api\/developer\/versioning\/artifacts\/([^/]+)\/versions$/);
      if (method === "POST" && m)
        return { status: 201, body: service.draftVersion(
          a, decodeURIComponent(m[1]), body) };
      if (method === "GET" && m)
        return { status: 200, body: service.listVersions(
          a, decodeURIComponent(m[1])) };
      m = clean.match(
        /^\/api\/developer\/versioning\/artifacts\/([^/]+)\/update-check$/);
      if (method === "GET" && m)
        return { status: 200, body: await service.checkUpdate(
          a, decodeURIComponent(m[1]), query.current) };
      m = clean.match(/^\/api\/developer\/versioning\/artifacts\/([^/]+)$/);
      if (method === "GET" && m)
        return { status: 200, body: service.getArtifact(
          a, decodeURIComponent(m[1])) };
      const known = clean.startsWith(base)
        || clean.startsWith("/api/admin/developer/versioning");
      const code = known ? "VALIDATION" : "NOT_FOUND";
      return { status: known ? 405 : 404,
        body: { error: { code, messages: errorMessages(code) },
          screen: versioningErrorScreen(code, locale) } };
    } catch (e) {
      const code = e.code ?? "INTERNAL";
      const details = e.details ? { details: e.details } : {};
      return { status: e.status ?? 500,
        body: { error: { code, messages: errorMessages(code), ...details },
          screen: versioningErrorScreen(code, locale) } };
    }
  };
}
