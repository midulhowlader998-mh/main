// ধাপ ৬৮৮ পথ-কারখানা: যৌথ সার্ভারে যুক্ত করা সমন্বয়কারীর কাজ।
// ভাড়াটে/অভিনেতা/ভূমিকা হোস্ট অধিবেশন থেকে; দেহ থেকে কখনো নয়।
// খণ্ডের API (POST /licenses, POST /licenses/verify,
// GET /licenses/{id}/status) এই উপসর্গের নিচে বসে।
import { errorMessages } from "./errors.js";
import { licenseVerificationScreen,
  licenseVerificationErrorScreen } from "./screen.js";
const dec = (v) => {
  try { return decodeURIComponent(v); } catch { return v; }
};
export const LICENSE_VERIFICATION_ROUTES = Object.freeze([
  "POST /api/developer/license-verification/declarations",
  "GET /api/developer/license-verification/declarations",
  "GET /api/developer/license-verification/declarations/:declarationId",
  "GET /api/developer/license-verification/declarations/:declarationId/status",
  "POST /api/developer/license-verification/declarations/:declarationId/amend",
  "POST /api/developer/license-verification/declarations/:declarationId/verify",
  "POST /api/developer/license-verification/declarations/:declarationId/withdraw",
  "POST /api/developer/license-verification/declarations/:declarationId/revoke",
  "POST /api/developer/license-verification/publish-gate",
  "GET /api/developer/license-verification/screen",
  "GET /api/reviewer/license-verification/conflicts",
  "POST /api/reviewer/license-verification/conflicts/:declarationId/resolve",
  "GET /api/admin/developer/license-verification/audit",
  "GET /api/admin/developer/license-verification/stats",
]);
export function createLicenseVerificationRoutes(service) {
  return async function handle(
    { method, path, actor = {}, body = {}, query = {} } = {}) {
    const locale = query.locale === "en" ? "en" : "bn";
    const clean = String(path ?? "").split("?")[0];
    const a = { tenantId: actor.tenantId ?? null,
      actorId: actor.actorId ?? null,
      role: actor.role ?? "developer" };
    try {
      const base = "/api/developer/license-verification";
      if (method === "POST" && clean === `${base}/declarations`)
        return { status: 201,
          body: service.createDeclaration(a, body) };
      if (method === "GET" && clean === `${base}/declarations`)
        return { status: 200,
          body: service.listDeclarations(a) };
      if (method === "POST" && clean === `${base}/publish-gate`)
        return { status: 200, body: service.publishGate(a, body) };
      if (method === "GET" && clean === `${base}/screen`) {
        const declarations = a.role === "reviewer"
          ? [] : service.listDeclarations(a).declarations;
        return { status: 200, body: { screen:
          licenseVerificationScreen(
            { declarations, role: a.role,
              writesFrozen: service.isFrozen(),
              verificationPortBound:
                service.verificationPortBound() }, locale) } };
      }
      if (method === "GET"
        && clean === "/api/reviewer/license-verification/conflicts")
        return { status: 200, body: service.listConflicts(a) };
      if (method === "GET" && clean
        === "/api/admin/developer/license-verification/audit")
        return { status: 200, body: service.auditTrail(a) };
      if (method === "GET" && clean
        === "/api/admin/developer/license-verification/stats")
        return { status: 200, body: service.stats(a) };
      let m = clean.match(new RegExp(
        "^/api/reviewer/license-verification/conflicts/"
        + "([^/]+)/resolve$"));
      if (method === "POST" && m)
        return { status: 200,
          body: service.resolveConflict(a, dec(m[1]), body) };
      m = clean.match(new RegExp(
        `^${base}/declarations/([^/]+)/status$`));
      if (method === "GET" && m)
        return { status: 200, body: service.status(a, dec(m[1])) };
      m = clean.match(new RegExp(
        `^${base}/declarations/([^/]+)/`
        + "(amend|verify|withdraw|revoke)$"));
      if (method === "POST" && m) {
        const id = dec(m[1]);
        if (m[2] === "amend")
          return { status: 200,
            body: service.amendDeclaration(a, id, body) };
        if (m[2] === "verify")
          return { status: 200,
            body: await service.verifyDeclaration(a, id, body) };
        if (m[2] === "withdraw")
          return { status: 200,
            body: service.withdrawDeclaration(a, id, body) };
        return { status: 200,
          body: service.revokeDeclaration(a, id, body) };
      }
      m = clean.match(new RegExp(
        `^${base}/declarations/([^/]+)$`));
      if (method === "GET" && m)
        return { status: 200,
          body: service.getDeclaration(a, dec(m[1])) };
      const known = clean.startsWith(base)
        || clean.startsWith("/api/reviewer/license-verification")
        || clean.startsWith(
          "/api/admin/developer/license-verification");
      const code = known ? "VALIDATION" : "NOT_FOUND";
      return { status: known ? 405 : 404,
        body: { error: { code, messages: errorMessages(code) },
          screen: licenseVerificationErrorScreen(code, locale) } };
    } catch (e) {
      const code = e.code ?? "INTERNAL";
      const details = e.details ? { details: e.details } : {};
      return { status: e.status ?? 500,
        body: { error: { code, messages: errorMessages(code),
            ...details },
          screen: licenseVerificationErrorScreen(code, locale) } };
    }
  };
}
