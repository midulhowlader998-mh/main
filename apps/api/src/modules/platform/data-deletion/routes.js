// ধাপ ৮৩৩ পথ-কারখানা: যৌথ সার্ভারে যুক্ত করা সমন্বয়কারীর কাজ
// (unwired)। ভাড়াটে/অভিনেতা/ভূমিকা/staffGrant হোস্ট অধিবেশন
// থেকে; দেহ থেকে কখনো নয়। খণ্ডের API (POST /privacy/erasure,
// GET /privacy/erasure/:id, POST /privacy/erasure/:id/confirm,
// GET /ops/erasure) এই নাম-স্থানের নিচে বসে।
import { errorMessages } from "./errors.js";
import { dataDeletionScreen, dataDeletionErrorScreen }
  from "./screen.js";
const dec = (v) => { try { return decodeURIComponent(v); } catch { return v; } };
export const DATA_DELETION_ROUTES = Object.freeze([
  "POST /api/platform/data-deletion/requests",
  "GET /api/platform/data-deletion/requests",
  "GET /api/platform/data-deletion/requests/:requestId",
  "POST /api/platform/data-deletion/requests/:requestId/confirm",
  "POST /api/platform/data-deletion/requests/:requestId/approve",
  "POST /api/platform/data-deletion/requests/:requestId/execute",
  "POST /api/platform/data-deletion/requests/:requestId/withdraw",
  "POST /api/platform/data-deletion/requests/:requestId/block",
  "POST /api/platform/data-deletion/requests/:requestId/release-block",
  "POST /api/platform/data-deletion/requests/:requestId/exceptions",
  "GET /api/platform/data-deletion/requests/:requestId/exceptions",
  "GET /api/platform/data-deletion/requests/:requestId/certificate",
  "GET /api/platform/data-deletion/requests/:requestId/guard",
  "GET /api/platform/data-deletion/screen",
  "GET /api/admin/platform/data-deletion/ops",
  "GET /api/admin/platform/data-deletion/audit",
  "GET /api/admin/platform/data-deletion/stats",
]);
export function createDataDeletionRoutes(service) {
  return async function handle(
    { method, path, actor = {}, body = {}, query = {} } = {}) {
    const locale = query.locale === "en" ? "en" : "bn";
    const clean = String(path ?? "").split("?")[0];
    const a = { tenantId: actor.tenantId ?? null,
      actorId: actor.actorId ?? null, role: actor.role ?? "member",
      staffGrant: actor.staffGrant === true };
    try {
      const base = "/api/platform/data-deletion";
      if (method === "POST" && clean === `${base}/requests`)
        return { status: 201, body: service.createRequest(a, body) };
      if (method === "GET" && clean === `${base}/requests`)
        return { status: 200, body: service.listOwnRequests(a) };
      if (method === "GET" && clean === `${base}/screen`)
        return { status: 200, body: { screen: dataDeletionScreen(
          service.screenData(a, query.requestId ?? null), locale) } };
      if (method === "GET"
        && clean === "/api/admin/platform/data-deletion/ops")
        return { status: 200, body: service.opsList(a) };
      if (method === "GET"
        && clean === "/api/admin/platform/data-deletion/audit")
        return { status: 200, body: service.auditTrail(a) };
      if (method === "GET"
        && clean === "/api/admin/platform/data-deletion/stats")
        return { status: 200, body: service.stats(a) };
      let m = clean.match(new RegExp(
        `^${base}/requests/([^/]+)/(confirm|approve|execute|`
        + "withdraw|block|release-block|exceptions)$"));
      if (method === "POST" && m) {
        const fn = { confirm: "confirmRequest",
          approve: "approveRequest", execute: "executeRequest",
          withdraw: "withdrawRequest", block: "blockRequest",
          "release-block": "releaseBlock",
          exceptions: "recordException" }[m[2]];
        const result = await service[fn](a, dec(m[1]), body);
        return { status: m[2] === "exceptions" ? 201 : 200,
          body: result };
      }
      m = clean.match(new RegExp(
        `^${base}/requests/([^/]+)/(exceptions|certificate|guard)$`));
      if (method === "GET" && m) {
        const fn = { exceptions: "listExceptions",
          certificate: "getCertificate",
          guard: "sessionGuard" }[m[2]];
        return { status: 200, body: service[fn](a, dec(m[1])) };
      }
      m = clean.match(new RegExp(`^${base}/requests/([^/]+)$`));
      if (method === "GET" && m)
        return { status: 200,
          body: service.getRequest(a, dec(m[1])) };
      const known = clean.startsWith(base)
        || clean.startsWith("/api/admin/platform/data-deletion");
      const code = known ? "VALIDATION" : "NOT_FOUND";
      return { status: known ? 405 : 404,
        body: { error: { code, messages: errorMessages(code) },
          screen: dataDeletionErrorScreen(code, locale) } };
    } catch (e) {
      const code = e.code ?? "INTERNAL";
      const details = e.details ? { details: e.details } : {};
      return { status: e.status ?? 500,
        body: { error: { code, messages: errorMessages(code), ...details },
          screen: dataDeletionErrorScreen(code, locale) } };
    }
  };
}
