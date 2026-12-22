// ধাপ ৮২৩ পথ-কারখানা: যৌথ সার্ভারে যুক্ত করা সমন্বয়কারীর কাজ।
// ভাড়াটে/অভিনেতা/ভূমিকা/staffGrant হোস্ট অধিবেশন থেকে; দেহ থেকে
// কখনো নয়। খণ্ডের API (POST /security/audits,
// POST /security/audits/:id/findings, PATCH /security/findings/:id,
// GET /security/audits/:id/report) এই নাম-স্থানের নিচে বসে, যাতে
// অন্য বিষয়ের পথের সঙ্গে সংঘর্ষ না হয়।
import { errorMessages } from "./errors.js";
import { securityAuditScreen, securityAuditErrorScreen } from "./screen.js";
const dec = (v) => { try { return decodeURIComponent(v); } catch { return v; } };
export const SECURITY_AUDIT_ROUTES = Object.freeze([
  "POST /api/platform/security-audit/runs",
  "GET /api/platform/security-audit/runs",
  "GET /api/platform/security-audit/runs/:runKey",
  "POST /api/platform/security-audit/runs/:runKey/scan",
  "POST /api/platform/security-audit/runs/:runKey/checks",
  "POST /api/platform/security-audit/runs/:runKey/findings",
  "GET /api/platform/security-audit/runs/:runKey/findings",
  "POST /api/platform/security-audit/runs/:runKey/findings/:findingId/remediation",
  "POST /api/platform/security-audit/runs/:runKey/findings/:findingId/verify",
  "POST /api/platform/security-audit/runs/:runKey/findings/:findingId/exception",
  "POST /api/platform/security-audit/runs/:runKey/findings/:findingId/exception/approve",
  "POST /api/platform/security-audit/runs/:runKey/findings/:findingId/exception/revoke",
  "POST /api/platform/security-audit/runs/:runKey/findings/:findingId/reopen",
  "POST /api/platform/security-audit/runs/:runKey/findings/:findingId/evidence-lost",
  "POST /api/platform/security-audit/runs/:runKey/close",
  "POST /api/platform/security-audit/runs/:runKey/block",
  "POST /api/platform/security-audit/runs/:runKey/revoke-close",
  "POST /api/platform/security-audit/runs/:runKey/withdraw",
  "GET /api/platform/security-audit/runs/:runKey/report",
  "GET /api/platform/security-audit/runs/:runKey/gate-check",
  "GET /api/platform/security-audit/screen",
  "GET /api/admin/platform/security-audit/audit",
  "GET /api/admin/platform/security-audit/stats",
]);
export function createSecurityAuditRoutes(service) {
  return async function handle(
    { method, path, actor = {}, body = {}, query = {} } = {}) {
    const locale = query.locale === "en" ? "en" : "bn";
    const clean = String(path ?? "").split("?")[0];
    const a = { tenantId: actor.tenantId ?? null,
      actorId: actor.actorId ?? null, role: actor.role ?? "member",
      staffGrant: actor.staffGrant === true };
    try {
      const base = "/api/platform/security-audit";
      if (method === "POST" && clean === `${base}/runs`)
        return { status: 201, body: service.createRun(a, body) };
      if (method === "GET" && clean === `${base}/runs`)
        return { status: 200, body: service.listRuns(a) };
      if (method === "GET" && clean === `${base}/screen`)
        return { status: 200, body: { screen: securityAuditScreen(
          service.screenData(a, query.runKey ?? null), locale) } };
      if (method === "GET"
        && clean === "/api/admin/platform/security-audit/audit")
        return { status: 200, body: service.auditTrail(a) };
      if (method === "GET"
        && clean === "/api/admin/platform/security-audit/stats")
        return { status: 200, body: service.stats(a) };
      let m = clean.match(new RegExp(
        `^${base}/runs/([^/]+)/findings/([^/]+)/exception/(approve|revoke)$`));
      if (method === "POST" && m) {
        const fn = m[3] === "approve"
          ? "approveException" : "revokeException";
        return { status: 200, body: service[fn](
          a, dec(m[1]), dec(m[2]), body) };
      }
      m = clean.match(new RegExp(
        `^${base}/runs/([^/]+)/findings/([^/]+)/`
        + "(remediation|verify|exception|reopen|evidence-lost)$"));
      if (method === "POST" && m) {
        const fn = { remediation: "claimRemediation",
          verify: "verifyFinding", exception: "requestException",
          reopen: "reopenFinding",
          "evidence-lost": "markEvidenceLost" }[m[3]];
        return { status: 200, body: service[fn](
          a, dec(m[1]), dec(m[2]), body) };
      }
      m = clean.match(new RegExp(
        `^${base}/runs/([^/]+)/`
        + "(scan|checks|findings|close|block|revoke-close|withdraw)$"));
      if (method === "POST" && m) {
        const fn = { scan: "runScan", checks: "recordCheck",
          findings: "addFinding", close: "closeRun",
          block: "blockRun", "revoke-close": "revokeClose",
          withdraw: "withdrawRun" }[m[2]];
        const result = await service[fn](a, dec(m[1]), body);
        return { status: m[2] === "findings" ? 201 : 200,
          body: result };
      }
      m = clean.match(new RegExp(
        `^${base}/runs/([^/]+)/(findings|report|gate-check)$`));
      if (method === "GET" && m) {
        const fn = { findings: "listFindings", report: "report",
          "gate-check": "gateCheck" }[m[2]];
        return { status: 200, body: service[fn](a, dec(m[1])) };
      }
      m = clean.match(new RegExp(`^${base}/runs/([^/]+)$`));
      if (method === "GET" && m)
        return { status: 200, body: service.getRun(a, dec(m[1])) };
      const known = clean.startsWith(base)
        || clean.startsWith("/api/admin/platform/security-audit");
      const code = known ? "VALIDATION" : "NOT_FOUND";
      return { status: known ? 405 : 404,
        body: { error: { code, messages: errorMessages(code) },
          screen: securityAuditErrorScreen(code, locale) } };
    } catch (e) {
      const code = e.code ?? "INTERNAL";
      const details = e.details ? { details: e.details } : {};
      return { status: e.status ?? 500,
        body: { error: { code, messages: errorMessages(code), ...details },
          screen: securityAuditErrorScreen(code, locale) } };
    }
  };
}
