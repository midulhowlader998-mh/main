// ধাপ ৬৮৩ পথ-কারখানা: যৌথ সার্ভারে যুক্ত করা সমন্বয়কারীর কাজ।
// ভাড়াটে/অভিনেতা/ভূমিকা হোস্ট অধিবেশন থেকে; দেহ থেকে কখনো নয়।
import { errorMessages } from "./errors.js";
import { securityScanScreen, securityScanErrorScreen } from "./screen.js";
export const SECURITY_SCAN_ROUTES = Object.freeze([
  "POST /api/developer/security/scans",
  "GET /api/developer/security/scans",
  "GET /api/developer/security/scans/:id",
  "GET /api/developer/security/scans/:id/findings",
  "POST /api/developer/security/scans/:id/rescan",
  "POST /api/developer/security/scans/:id/appeal",
  "GET /api/developer/security/appeals",
  "GET /api/developer/security/rules",
  "GET /api/developer/security/submissions/:submissionId/publish-gate",
  "GET /api/developer/security/screen",
  "POST /api/admin/developer/security/appeals/:id/decide",
  "GET /api/admin/developer/security/audit",
  "GET /api/admin/developer/security/stats",
]);
export function createSecurityScanRoutes(service) {
  return async function handle({ method, path, actor = {},
    headers = {}, body = {}, query = {} } = {}) {
    const locale = query.locale === "en" ? "en" : "bn";
    const clean = String(path ?? "").split("?")[0];
    const a = { tenantId: actor.tenantId ?? null,
      actorId: actor.actorId ?? null, role: actor.role ?? "developer" };
    const idemHeader = headers["idempotency-key"] ?? headers["Idempotency-Key"];
    const callBody = idemHeader && body && typeof body === "object"
      && !Array.isArray(body)
      ? { ...body, idempotencyKey: idemHeader } : body;
    try {
      if (method === "POST" && clean === "/api/developer/security/scans")
        return { status: 201, body: await service.createScan(a, callBody) };
      if (method === "GET" && clean === "/api/developer/security/scans")
        return { status: 200, body: service.listScans(a,
          { verdict: query.verdict ?? null,
            submissionId: query.submissionId ?? null }) };
      if (method === "GET" && clean === "/api/developer/security/appeals")
        return { status: 200, body: service.listAppeals(a) };
      if (method === "GET" && clean === "/api/developer/security/rules")
        return { status: 200, body: service.ruleCatalogue(a) };
      if (method === "GET" && clean === "/api/developer/security/screen") {
        const scans = service.listScans(a).scans;
        const appeals = service.listAppeals(a).appeals;
        return { status: 200, body: { screen: securityScanScreen(
          { scans, appeals, scannerBound: service.scannerBound,
            role: a.role }, locale) } };
      }
      if (method === "GET" && clean === "/api/admin/developer/security/audit")
        return { status: 200, body: service.auditTrail(a) };
      if (method === "GET" && clean === "/api/admin/developer/security/stats")
        return { status: 200, body: service.stats(a) };
      let m = clean.match(
        /^\/api\/developer\/security\/submissions\/([^/]+)\/publish-gate$/);
      if (method === "GET" && m)
        return { status: 200, body: service.publishGate(
          a, decodeURIComponent(m[1])) };
      m = clean.match(/^\/api\/developer\/security\/scans\/([^/]+)\/findings$/);
      if (method === "GET" && m)
        return { status: 200, body: service.scanFindings(
          a, decodeURIComponent(m[1])) };
      m = clean.match(/^\/api\/developer\/security\/scans\/([^/]+)\/rescan$/);
      if (method === "POST" && m)
        return { status: 201, body: await service.rescan(
          a, decodeURIComponent(m[1]), callBody) };
      m = clean.match(/^\/api\/developer\/security\/scans\/([^/]+)\/appeal$/);
      if (method === "POST" && m)
        return { status: 201, body: service.createAppeal(
          a, decodeURIComponent(m[1]), callBody) };
      m = clean.match(/^\/api\/developer\/security\/scans\/([^/]+)$/);
      if (method === "GET" && m)
        return { status: 200, body: service.scanDetail(
          a, decodeURIComponent(m[1])) };
      m = clean.match(/^\/api\/admin\/developer\/security\/appeals\/([^/]+)\/decide$/);
      if (method === "POST" && m)
        return { status: 200, body: service.decideAppeal(
          a, decodeURIComponent(m[1]), body) };
      const known = clean.startsWith("/api/developer/security")
        || clean.startsWith("/api/admin/developer/security");
      const code = known ? "VALIDATION" : "NOT_FOUND";
      return { status: known ? 405 : 404,
        body: { error: { code, messages: errorMessages(code) },
          screen: securityScanErrorScreen(code, locale) } };
    } catch (e) {
      const code = e.code ?? "INTERNAL";
      const details = e.details ? { details: e.details } : {};
      return { status: e.status ?? 500,
        body: { error: { code, messages: errorMessages(code), ...details },
          screen: securityScanErrorScreen(code, locale) } };
    }
  };
}
