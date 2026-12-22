// ধাপ ৯৭৮ পথ-কারখানা: যৌথ সার্ভারে যুক্ত করা সমন্বয়কারীর কাজ
// (unwired)। ভাড়াটে/অভিনেতা/ভূমিকা/staffGrant হোস্ট অধিবেশন থেকে;
// দেহ থেকে কখনো নয়। খণ্ডের API (GET /api/policy/site-kinds,
// POST /api/policy/check-site-kind, GET /api/policy/violations,
// POST /api/policy/decisions) এই নাম-স্থানের নিচে বসে, যাতে অন্য
// বিষয়ের পথের সঙ্গে সংঘর্ষ না হয়।
import { errorMessages } from "./errors.js";
import { scopeGateScreen, scopeGateErrorScreen } from "./screen.js";
const dec = (v) => { try { return decodeURIComponent(v); } catch { return v; } };
export const SCOPE_GATE_ROUTES = Object.freeze([
  "GET /api/platform/scope-gate/site-kinds",
  "POST /api/platform/scope-gate/checks",
  "GET /api/platform/scope-gate/checks",
  "GET /api/platform/scope-gate/checks/:checkId",
  "POST /api/platform/scope-gate/violations",
  "GET /api/platform/scope-gate/violations",
  "GET /api/platform/scope-gate/violations/:violationId",
  "POST /api/platform/scope-gate/violations/:violationId/review",
  "POST /api/platform/scope-gate/decisions",
  "GET /api/platform/scope-gate/decisions",
  "GET /api/platform/scope-gate/decisions/:decisionId",
  "POST /api/platform/scope-gate/decisions/:decisionId/approve",
  "POST /api/platform/scope-gate/decisions/:decisionId/reject",
  "POST /api/platform/scope-gate/decisions/:decisionId/revoke",
  "POST /api/platform/scope-gate/decisions/:decisionId/withdraw",
  "POST /api/platform/scope-gate/tighten",
  "GET /api/platform/scope-gate/screen",
  "GET /api/admin/platform/scope-gate/audit",
  "GET /api/admin/platform/scope-gate/stats",
]);
export function createScopeGateRoutes(service) {
  return async function handle(
    { method, path, actor = {}, body = {}, query = {} } = {}) {
    const locale = query.locale === "en" ? "en" : "bn";
    const clean = String(path ?? "").split("?")[0];
    const a = { tenantId: actor.tenantId ?? null,
      actorId: actor.actorId ?? null, role: actor.role ?? "member",
      staffGrant: actor.staffGrant === true };
    try {
      const base = "/api/platform/scope-gate";
      if (method === "GET" && clean === `${base}/site-kinds`)
        return { status: 200, body: service.catalog(a) };
      if (method === "POST" && clean === `${base}/checks`)
        return { status: 201, body: await service.checkSiteKind(a, body) };
      if (method === "GET" && clean === `${base}/checks`)
        return { status: 200, body: service.listChecks(a) };
      if (method === "POST" && clean === `${base}/violations`)
        return { status: 201, body: service.reportViolation(a, body) };
      if (method === "GET" && clean === `${base}/violations`)
        return { status: 200, body: service.listViolations(a) };
      if (method === "POST" && clean === `${base}/decisions`)
        return { status: 201, body: service.proposeDecision(a, body) };
      if (method === "GET" && clean === `${base}/decisions`)
        return { status: 200, body: service.listDecisions(a) };
      if (method === "POST" && clean === `${base}/tighten`)
        return { status: 200, body: service.tightenScope(a, body) };
      if (method === "GET" && clean === `${base}/screen`)
        return { status: 200, body: { screen: scopeGateScreen(
          service.screenData(a), locale) } };
      if (method === "GET"
        && clean === "/api/admin/platform/scope-gate/audit")
        return { status: 200, body: service.auditTrail(a) };
      if (method === "GET"
        && clean === "/api/admin/platform/scope-gate/stats")
        return { status: 200, body: service.stats(a) };
      let m = clean.match(new RegExp(
        `^${base}/violations/([^/]+)/review$`));
      if (method === "POST" && m)
        return { status: 200, body: service.reviewViolation(
          a, dec(m[1]), body) };
      m = clean.match(new RegExp(
        `^${base}/decisions/([^/]+)/`
        + "(approve|reject|revoke|withdraw)$"));
      if (method === "POST" && m) {
        const fn = { approve: "approveDecision",
          reject: "rejectDecision", revoke: "revokeDecision",
          withdraw: "withdrawDecision" }[m[2]];
        return { status: 200, body: service[fn](a, dec(m[1]), body) };
      }
      m = clean.match(new RegExp(
        `^${base}/(checks|violations|decisions)/([^/]+)$`));
      if (method === "GET" && m) {
        const fn = { checks: "getCheck", violations: "getViolation",
          decisions: "getDecision" }[m[1]];
        return { status: 200, body: service[fn](a, dec(m[2])) };
      }
      const known = clean.startsWith(base)
        || clean.startsWith("/api/admin/platform/scope-gate");
      const code = known ? "VALIDATION" : "NOT_FOUND";
      return { status: known ? 405 : 404,
        body: { error: { code, messages: errorMessages(code) },
          screen: scopeGateErrorScreen(code, locale) } };
    } catch (e) {
      const code = e.code ?? "INTERNAL";
      const details = e.details ? { details: e.details } : {};
      return { status: e.status ?? 500,
        body: { error: { code, messages: errorMessages(code), ...details },
          screen: scopeGateErrorScreen(code, locale) } };
    }
  };
}
