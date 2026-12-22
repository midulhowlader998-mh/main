// ধাপ ৮৪৮ পথ-কারখানা: যৌথ সার্ভারে যুক্ত করা সমন্বয়কারীর কাজ।
// ভাড়াটে/অভিনেতা/ভূমিকা/staffGrant হোস্ট অধিবেশন থেকে; দেহ থেকে
// কখনো নয়। খণ্ডের API (GET /ops/docs/registry, POST /ops/docs/check,
// PATCH /ops/docs/mismatches/:id) এই নাম-স্থানের নিচে বসে, যাতে
// অন্য বিষয়ের পথের সঙ্গে সংঘর্ষ না হয়। মোছার (DELETE) পথ নেই —
// পুরোনো নথি মুছে ইতিহাস লুকানো যায় না।
import { errorMessages } from "./errors.js";
import { documentReconciliationScreen,
  documentReconciliationErrorScreen } from "./screen.js";
const dec = (v) => { try { return decodeURIComponent(v); } catch { return v; } };
export const DOCUMENT_RECONCILIATION_ROUTES = Object.freeze([
  "POST /api/platform/document-reconciliation/docs",
  "GET /api/platform/document-reconciliation/docs",
  "GET /api/platform/document-reconciliation/docs/:docKey",
  "POST /api/platform/document-reconciliation/docs/:docKey/claims",
  "GET /api/platform/document-reconciliation/docs/:docKey/claims",
  "POST /api/platform/document-reconciliation/docs/:docKey/claims/:claimId/verify",
  "POST /api/platform/document-reconciliation/docs/:docKey/verify-all",
  "GET /api/platform/document-reconciliation/docs/:docKey/mismatches",
  "POST /api/platform/document-reconciliation/docs/:docKey/mismatches/:mismatchId/correct",
  "POST /api/platform/document-reconciliation/docs/:docKey/mismatches/:mismatchId/reverify",
  "POST /api/platform/document-reconciliation/docs/:docKey/reconcile",
  "POST /api/platform/document-reconciliation/docs/:docKey/block",
  "POST /api/platform/document-reconciliation/docs/:docKey/revoke",
  "POST /api/platform/document-reconciliation/docs/:docKey/withdraw",
  "GET /api/platform/document-reconciliation/docs/:docKey/report",
  "GET /api/platform/document-reconciliation/screen",
  "GET /api/admin/platform/document-reconciliation/audit",
  "GET /api/admin/platform/document-reconciliation/stats",
]);
export function createDocumentReconciliationRoutes(service) {
  return async function handle(
    { method, path, actor = {}, body = {}, query = {} } = {}) {
    const locale = query.locale === "en" ? "en" : "bn";
    const clean = String(path ?? "").split("?")[0];
    const a = { tenantId: actor.tenantId ?? null,
      actorId: actor.actorId ?? null, role: actor.role ?? "member",
      staffGrant: actor.staffGrant === true };
    try {
      const base = "/api/platform/document-reconciliation";
      if (method === "POST" && clean === `${base}/docs`)
        return { status: 201, body: service.registerDoc(a, body) };
      if (method === "GET" && clean === `${base}/docs`)
        return { status: 200, body: service.listDocs(a) };
      if (method === "GET" && clean === `${base}/screen`)
        return { status: 200, body: {
          screen: documentReconciliationScreen(
            service.screenData(a, query.docKey ?? null), locale) } };
      if (method === "GET"
        && clean === "/api/admin/platform/document-reconciliation/audit")
        return { status: 200, body: service.auditTrail(a) };
      if (method === "GET"
        && clean === "/api/admin/platform/document-reconciliation/stats")
        return { status: 200, body: service.stats(a) };
      let m = clean.match(new RegExp(
        `^${base}/docs/([^/]+)/claims/([^/]+)/verify$`));
      if (method === "POST" && m)
        return { status: 200, body: await service.verifyClaim(
          a, dec(m[1]), dec(m[2]), body) };
      m = clean.match(new RegExp(
        `^${base}/docs/([^/]+)/mismatches/([^/]+)/(correct|reverify)$`));
      if (method === "POST" && m) {
        const fn = m[3] === "correct"
          ? "correctMismatch" : "reverifyMismatch";
        return { status: 200,
          body: await service[fn](a, dec(m[1]), dec(m[2]), body) };
      }
      m = clean.match(new RegExp(
        `^${base}/docs/([^/]+)/(claims|verify-all|reconcile|block|`
        + "revoke|withdraw)$"));
      if (method === "POST" && m) {
        const fn = { claims: "addClaim", "verify-all": "verifyAll",
          reconcile: "reconcileDoc", block: "blockDoc",
          revoke: "revokeReconciliation",
          withdraw: "withdrawDoc" }[m[2]];
        const result = await service[fn](a, dec(m[1]), body);
        return { status: m[2] === "claims" ? 201 : 200,
          body: result };
      }
      m = clean.match(new RegExp(
        `^${base}/docs/([^/]+)/(claims|mismatches|report)$`));
      if (method === "GET" && m) {
        const fn = { claims: "listClaims",
          mismatches: "listMismatches", report: "report" }[m[2]];
        return { status: 200, body: service[fn](a, dec(m[1])) };
      }
      m = clean.match(new RegExp(`^${base}/docs/([^/]+)$`));
      if (method === "GET" && m)
        return { status: 200, body: service.getDoc(a, dec(m[1])) };
      const known = clean.startsWith(base)
        || clean.startsWith("/api/admin/platform/document-reconciliation");
      const code = known ? "VALIDATION" : "NOT_FOUND";
      return { status: known ? 405 : 404,
        body: { error: { code, messages: errorMessages(code) },
          screen: documentReconciliationErrorScreen(code, locale) } };
    } catch (e) {
      const code = e.code ?? "INTERNAL";
      const details = e.details ? { details: e.details } : {};
      return { status: e.status ?? 500,
        body: { error: { code, messages: errorMessages(code),
          ...details },
          screen: documentReconciliationErrorScreen(code, locale) } };
    }
  };
}
