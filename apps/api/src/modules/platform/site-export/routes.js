// ধাপ ৯৯৮ পথ-কারখানা (unwired): যৌথ সার্ভারে যুক্ত করা
// সমন্বয়কারীর কাজ। ভাড়াটে/অভিনেতা/ভূমিকা/staffGrant হোস্ট
// অধিবেশন থেকে; দেহ থেকে কখনো নয়। খণ্ডের API (POST
// /api/sites/{siteId}/exports ইত্যাদি) এই নাম-স্থানের নিচে বসে,
// যাতে অন্য বিষয়ের পথের সঙ্গে সংঘর্ষ না হয়।
import { errorMessages } from "./errors.js";
import { siteExportScreen, siteExportErrorScreen } from "./screen.js";
const dec = (v) => { try { return decodeURIComponent(v); } catch { return v; } };
export const SITE_EXPORT_ROUTES = Object.freeze([
  "POST /api/platform/site-export/sites/:siteId/exports",
  "GET /api/platform/site-export/sites/:siteId/exports",
  "GET /api/platform/site-export/sites/:siteId/exports/:exportId",
  "POST /api/platform/site-export/sites/:siteId/exports/:exportId/process",
  "GET /api/platform/site-export/sites/:siteId/exports/:exportId/download",
  "POST /api/platform/site-export/sites/:siteId/exports/:exportId/download/redeem",
  "POST /api/platform/site-export/sites/:siteId/exports/:exportId/verify-checksum",
  "POST /api/platform/site-export/sites/:siteId/exports/:exportId/revoke",
  "DELETE /api/platform/site-export/sites/:siteId/exports/:exportId",
  "GET /api/platform/site-export/screen",
  "GET /api/admin/platform/site-export/audit",
  "GET /api/admin/platform/site-export/stats",
]);
export function createSiteExportRoutes(service) {
  return async function handle(
    { method, path, actor = {}, body = {}, query = {} } = {}) {
    const locale = query.locale === "en" ? "en" : "bn";
    const clean = String(path ?? "").split("?")[0];
    const a = { tenantId: actor.tenantId ?? null,
      actorId: actor.actorId ?? null, role: actor.role ?? "guest",
      staffGrant: actor.staffGrant === true };
    try {
      const base = "/api/platform/site-export";
      if (method === "GET" && clean === `${base}/screen`)
        return { status: 200, body: { screen: siteExportScreen(
          await service.screenData(a, query.siteId ?? null), locale) } };
      if (method === "GET"
        && clean === "/api/admin/platform/site-export/audit")
        return { status: 200, body: service.auditTrail(a) };
      if (method === "GET"
        && clean === "/api/admin/platform/site-export/stats")
        return { status: 200, body: service.stats(a) };
      let m = clean.match(new RegExp(
        `^${base}/sites/([^/]+)/exports/([^/]+)/download/redeem$`));
      if (method === "POST" && m)
        return { status: 200, body: await service.redeemDownload(
          a, dec(m[1]), dec(m[2]), body) };
      m = clean.match(new RegExp(
        `^${base}/sites/([^/]+)/exports/([^/]+)/`
        + "(process|verify-checksum|revoke)$"));
      if (method === "POST" && m) {
        const fn = { process: "processExport",
          "verify-checksum": "verifyChecksum",
          revoke: "revokeExport" }[m[3]];
        return { status: 200, body: await service[fn](
          a, dec(m[1]), dec(m[2]), body) };
      }
      m = clean.match(new RegExp(
        `^${base}/sites/([^/]+)/exports/([^/]+)/download$`));
      if (method === "GET" && m)
        return { status: 200, body: await service.downloadExport(
          a, dec(m[1]), dec(m[2])) };
      m = clean.match(new RegExp(
        `^${base}/sites/([^/]+)/exports/([^/]+)$`));
      if (method === "GET" && m)
        return { status: 200, body: await service.getExport(
          a, dec(m[1]), dec(m[2])) };
      if (method === "DELETE" && m)
        return { status: 200, body: await service.revokeExport(
          a, dec(m[1]), dec(m[2]), body) };
      m = clean.match(new RegExp(`^${base}/sites/([^/]+)/exports$`));
      if (method === "POST" && m)
        return { status: 202, body: await service.requestExport(
          a, dec(m[1]), body) };
      if (method === "GET" && m)
        return { status: 200, body: await service.listExports(
          a, dec(m[1])) };
      const known = clean.startsWith(base)
        || clean.startsWith("/api/admin/platform/site-export");
      const code = known ? "VALIDATION" : "NOT_FOUND";
      return { status: known ? 405 : 404,
        body: { error: { code, messages: errorMessages(code) },
          screen: siteExportErrorScreen(code, locale) } };
    } catch (e) {
      const code = e.code ?? "INTERNAL";
      const details = e.details ? { details: e.details } : {};
      return { status: e.status ?? 500,
        body: { error: { code, messages: errorMessages(code), ...details },
          screen: siteExportErrorScreen(code, locale) } };
    }
  };
}
