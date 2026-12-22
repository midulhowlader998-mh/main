// ধাপ ৮৩৮ পথ-কারখানা: যৌথ সার্ভারে যুক্ত করা সমন্বয়কারীর কাজ।
// ভাড়াটে/অভিনেতা/ভূমিকা/staffGrant হোস্ট অধিবেশন থেকে; দেহ থেকে
// কখনো নয়। খণ্ডের API (POST /export/jobs, GET /export/jobs/:id,
// GET /export/jobs/:id/download, DELETE /export/jobs/:id) এই
// নাম-স্থানের নিচে বসে, যাতে অন্য বিষয়ের পথের সঙ্গে সংঘর্ষ না হয়।
import { errorMessages } from "./errors.js";
import { dataExportScreen, dataExportErrorScreen } from "./screen.js";
const dec = (v) => { try { return decodeURIComponent(v); } catch { return v; } };
export const DATA_EXPORT_ROUTES = Object.freeze([
  "POST /api/platform/data-export/jobs",
  "GET /api/platform/data-export/jobs",
  "GET /api/platform/data-export/jobs/:exportId",
  "POST /api/platform/data-export/jobs/:exportId/process",
  "GET /api/platform/data-export/jobs/:exportId/download",
  "POST /api/platform/data-export/jobs/:exportId/revoke",
  "DELETE /api/platform/data-export/jobs/:exportId",
  "GET /api/platform/data-export/screen",
  "GET /api/admin/platform/data-export/audit",
  "GET /api/admin/platform/data-export/stats",
]);
export function createDataExportRoutes(service) {
  return async function handle(
    { method, path, actor = {}, body = {}, query = {} } = {}) {
    const locale = query.locale === "en" ? "en" : "bn";
    const clean = String(path ?? "").split("?")[0];
    const a = { tenantId: actor.tenantId ?? null,
      actorId: actor.actorId ?? null, role: actor.role ?? "member",
      staffGrant: actor.staffGrant === true };
    try {
      const base = "/api/platform/data-export";
      if (method === "POST" && clean === `${base}/jobs`)
        return { status: 202, body: service.requestExport(a, body) };
      if (method === "GET" && clean === `${base}/jobs`)
        return { status: 200, body: service.listExports(a) };
      if (method === "GET" && clean === `${base}/screen`)
        return { status: 200, body: { screen: dataExportScreen(
          service.screenData(a, query.exportId ?? null), locale) } };
      if (method === "GET"
        && clean === "/api/admin/platform/data-export/audit")
        return { status: 200, body: service.auditTrail(a) };
      if (method === "GET"
        && clean === "/api/admin/platform/data-export/stats")
        return { status: 200, body: service.stats(a) };
      let m = clean.match(new RegExp(
        `^${base}/jobs/([^/]+)/(process|revoke)$`));
      if (method === "POST" && m) {
        const fn = m[2] === "process"
          ? "processExport" : "revokeExport";
        return { status: 200,
          body: await service[fn](a, dec(m[1]), body) };
      }
      m = clean.match(new RegExp(`^${base}/jobs/([^/]+)/download$`));
      if (method === "GET" && m)
        return { status: 200,
          body: await service.downloadExport(a, dec(m[1])) };
      m = clean.match(new RegExp(`^${base}/jobs/([^/]+)$`));
      if (method === "GET" && m)
        return { status: 200, body: service.getExport(a, dec(m[1])) };
      if (method === "DELETE" && m)
        return { status: 200,
          body: await service.revokeExport(a, dec(m[1]), body) };
      const known = clean.startsWith(base)
        || clean.startsWith("/api/admin/platform/data-export");
      const code = known ? "VALIDATION" : "NOT_FOUND";
      return { status: known ? 405 : 404,
        body: { error: { code, messages: errorMessages(code) },
          screen: dataExportErrorScreen(code, locale) } };
    } catch (e) {
      const code = e.code ?? "INTERNAL";
      const details = e.details ? { details: e.details } : {};
      return { status: e.status ?? 500,
        body: { error: { code, messages: errorMessages(code), ...details },
          screen: dataExportErrorScreen(code, locale) } };
    }
  };
}
