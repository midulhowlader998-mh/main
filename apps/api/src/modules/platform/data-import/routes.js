// ধাপ ৮৪৩ পথ-কারখানা: যৌথ সার্ভারে যুক্ত করা সমন্বয়কারীর কাজ।
// ভাড়াটে/অভিনেতা/ভূমিকা/staffGrant হোস্ট অধিবেশন থেকে; দেহ বা
// ফাইলের সারি থেকে কখনো নয়। খণ্ডের API (POST /import/jobs,
// POST /import/jobs/:id/mapping, POST /import/jobs/:id/commit,
// GET /import/jobs/:id/errors) এই নাম-স্থানের নিচে বসে, যাতে
// অন্য বিষয়ের পথের সঙ্গে সংঘর্ষ না হয়।
import { errorMessages } from "./errors.js";
import { dataImportScreen, dataImportErrorScreen } from "./screen.js";
const dec = (v) => { try { return decodeURIComponent(v); } catch { return v; } };
export const DATA_IMPORT_ROUTES = Object.freeze([
  "POST /api/platform/data-import/jobs",
  "GET /api/platform/data-import/jobs",
  "GET /api/platform/data-import/jobs/:importId",
  "POST /api/platform/data-import/jobs/:importId/mapping",
  "POST /api/platform/data-import/jobs/:importId/stage",
  "POST /api/platform/data-import/jobs/:importId/dry-run",
  "POST /api/platform/data-import/jobs/:importId/commit",
  "GET /api/platform/data-import/jobs/:importId/errors",
  "POST /api/platform/data-import/jobs/:importId/rollback",
  "POST /api/platform/data-import/jobs/:importId/revoke",
  "DELETE /api/platform/data-import/jobs/:importId",
  "GET /api/platform/data-import/screen",
  "GET /api/admin/platform/data-import/audit",
  "GET /api/admin/platform/data-import/stats",
]);
export function createDataImportRoutes(service) {
  return async function handle(
    { method, path, actor = {}, body = {}, query = {} } = {}) {
    const locale = query.locale === "en" ? "en" : "bn";
    const clean = String(path ?? "").split("?")[0];
    const a = { tenantId: actor.tenantId ?? null,
      actorId: actor.actorId ?? null, role: actor.role ?? "member",
      staffGrant: actor.staffGrant === true };
    try {
      const base = "/api/platform/data-import";
      if (method === "POST" && clean === `${base}/jobs`)
        return { status: 202, body: service.createImport(a, body) };
      if (method === "GET" && clean === `${base}/jobs`)
        return { status: 200, body: service.listImports(a) };
      if (method === "GET" && clean === `${base}/screen`)
        return { status: 200, body: { screen: dataImportScreen(
          service.screenData(a, query.importId ?? null), locale) } };
      if (method === "GET"
        && clean === "/api/admin/platform/data-import/audit")
        return { status: 200, body: service.auditTrail(a) };
      if (method === "GET"
        && clean === "/api/admin/platform/data-import/stats")
        return { status: 200, body: service.stats(a) };
      let m = clean.match(new RegExp(
        `^${base}/jobs/([^/]+)/errors$`));
      if (method === "GET" && m)
        return { status: 200,
          body: service.listErrors(a, dec(m[1])) };
      m = clean.match(new RegExp(
        `^${base}/jobs/([^/]+)/(mapping|dry-run)$`));
      if (method === "POST" && m) {
        const fn = m[2] === "mapping" ? "setMapping" : "dryRun";
        return { status: 200,
          body: service[fn](a, dec(m[1]), body) };
      }
      m = clean.match(new RegExp(
        `^${base}/jobs/([^/]+)/(stage|commit|rollback|revoke)$`));
      if (method === "POST" && m) {
        const fn = { stage: "stageImport", commit: "commitImport",
          rollback: "rollbackImport",
          revoke: "revokeImport" }[m[2]];
        return { status: 200,
          body: await service[fn](a, dec(m[1]), body) };
      }
      m = clean.match(new RegExp(`^${base}/jobs/([^/]+)$`));
      if (method === "GET" && m)
        return { status: 200, body: service.getImport(a, dec(m[1])) };
      if (method === "DELETE" && m)
        return { status: 200,
          body: await service.revokeImport(a, dec(m[1]), body) };
      const known = clean.startsWith(base)
        || clean.startsWith("/api/admin/platform/data-import");
      const code = known ? "VALIDATION" : "NOT_FOUND";
      return { status: known ? 405 : 404,
        body: { error: { code, messages: errorMessages(code) },
          screen: dataImportErrorScreen(code, locale) } };
    } catch (e) {
      const code = e.code ?? "INTERNAL";
      const details = e.details ? { details: e.details } : {};
      return { status: e.status ?? 500,
        body: { error: { code, messages: errorMessages(code), ...details },
          screen: dataImportErrorScreen(code, locale) } };
    }
  };
}
