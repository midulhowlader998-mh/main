// ধাপ ৭৪৩ পথ-কারখানা: যৌথ সার্ভারে যুক্ত করা সমন্বয়কারীর কাজ।
// ভাড়াটে/অভিনেতা/ভূমিকা হোস্ট অধিবেশন থেকে; দেহ থেকে কখনো নয়।
import { errorMessages } from "./errors.js";
import { roleVerificationScreen, roleVerificationErrorScreen }
  from "./screen.js";
export const ROLE_VERIFICATION_ROUTES = Object.freeze([
  "POST /api/developer/role-verification/grants",
  "GET /api/developer/role-verification/grants",
  "GET /api/developer/role-verification/grants/:id",
  "POST /api/developer/role-verification/grants/:id/approve",
  "POST /api/developer/role-verification/grants/:id/reject",
  "POST /api/developer/role-verification/grants/:id/revoke",
  "POST /api/developer/role-verification/verify",
  "GET /api/developer/role-verification/matrix",
  "GET /api/developer/role-verification/screen",
  "GET /api/admin/developer/role-verification/audit",
  "GET /api/admin/developer/role-verification/stats",
]);
export function createRoleVerificationRoutes(service) {
  return async function handle({ method, path, actor = {},
    headers = {}, body = {}, query = {} } = {}) {
    const locale = query.locale === "en" ? "en" : "bn";
    const clean = String(path ?? "").split("?")[0];
    const a = { tenantId: actor.tenantId ?? null,
      actorId: actor.actorId ?? null, role: actor.role ?? "member" };
    const idemHeader = headers["idempotency-key"] ?? headers["Idempotency-Key"];
    const callBody = idemHeader && body && typeof body === "object"
      && !Array.isArray(body)
      ? { ...body, idempotencyKey: idemHeader } : body;
    try {
      if (method === "POST" && clean === "/api/developer/role-verification/grants")
        return { status: 201, body: service.requestGrant(a, callBody) };
      if (method === "GET" && clean === "/api/developer/role-verification/grants")
        return { status: 200, body: service.listGrants(a,
          { status: query.status ?? null,
            grantRole: query.grantRole ?? null }) };
      if (method === "POST" && clean === "/api/developer/role-verification/verify")
        return { status: 200, body: service.verifyFor(a, body) };
      if (method === "GET" && clean === "/api/developer/role-verification/matrix")
        return { status: 200, body: service.roleMatrix(a) };
      if (method === "GET" && clean === "/api/developer/role-verification/screen") {
        const grants = service.listGrants(a).grants;
        return { status: 200, body: { screen: roleVerificationScreen(
          { grants, authorityBound: service.authorityBound,
            role: a.role }, locale) } };
      }
      if (method === "GET" && clean === "/api/admin/developer/role-verification/audit")
        return { status: 200, body: service.auditTrail(a) };
      if (method === "GET" && clean === "/api/admin/developer/role-verification/stats")
        return { status: 200, body: service.stats(a) };
      let m = clean.match(
        /^\/api\/developer\/role-verification\/grants\/([^/]+)\/approve$/);
      if (method === "POST" && m)
        return { status: 200, body: await service.approveGrant(a,
          decodeURIComponent(m[1]), body) };
      m = clean.match(
        /^\/api\/developer\/role-verification\/grants\/([^/]+)\/reject$/);
      if (method === "POST" && m)
        return { status: 200, body: await service.rejectGrant(a,
          decodeURIComponent(m[1]), body) };
      m = clean.match(
        /^\/api\/developer\/role-verification\/grants\/([^/]+)\/revoke$/);
      if (method === "POST" && m)
        return { status: 200, body: await service.revokeGrant(a,
          decodeURIComponent(m[1]), body) };
      m = clean.match(
        /^\/api\/developer\/role-verification\/grants\/([^/]+)$/);
      if (method === "GET" && m)
        return { status: 200, body: service.grantDetail(a,
          decodeURIComponent(m[1])) };
      const known = clean.startsWith("/api/developer/role-verification")
        || clean.startsWith("/api/admin/developer/role-verification");
      const code = known ? "VALIDATION" : "NOT_FOUND";
      return { status: known ? 405 : 404,
        body: { error: { code, messages: errorMessages(code) },
          screen: roleVerificationErrorScreen(code, locale) } };
    } catch (e) {
      const code = e.code ?? "INTERNAL";
      const details = e.details ? { details: e.details } : {};
      return { status: e.status ?? 500,
        body: { error: { code, messages: errorMessages(code), ...details },
          screen: roleVerificationErrorScreen(code, locale) } };
    }
  };
}
