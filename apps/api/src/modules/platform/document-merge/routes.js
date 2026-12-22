// ধাপ ৮৪৮ পথ-কারখানা: যৌথ সার্ভারে যুক্ত করা সমন্বয়কারীর কাজ।
// ভাড়াটে/অভিনেতা/ভূমিকা/staffGrant হোস্ট অধিবেশন থেকে; দেহ থেকে
// কখনো নয়। সব পথ এই নাম-স্থানের নিচে, যাতে সংঘর্ষ না হয়।
import { errorMessages } from "./errors.js";
import { documentMergeScreen, documentMergeErrorScreen }
  from "./screen.js";
const dec = (v) => { try { return decodeURIComponent(v); } catch { return v; } };
export const DOCUMENT_MERGE_ROUTES = Object.freeze([
  "POST /api/platform/document-merge/templates",
  "GET /api/platform/document-merge/templates",
  "GET /api/platform/document-merge/templates/:templateId",
  "POST /api/platform/document-merge/templates/:templateId/archive",
  "POST /api/platform/document-merge/jobs",
  "GET /api/platform/document-merge/jobs",
  "GET /api/platform/document-merge/jobs/:jobId",
  "POST /api/platform/document-merge/jobs/:jobId/process",
  "GET /api/platform/document-merge/jobs/:jobId/download",
  "POST /api/platform/document-merge/jobs/:jobId/revoke",
  "DELETE /api/platform/document-merge/jobs/:jobId",
  "GET /api/platform/document-merge/screen",
  "GET /api/admin/platform/document-merge/audit",
  "GET /api/admin/platform/document-merge/stats",
]);
export function createDocumentMergeRoutes(service) {
  return async function handle(
    { method, path, actor = {}, body = {}, query = {} } = {}) {
    const locale = query.locale === "en" ? "en" : "bn";
    const clean = String(path ?? "").split("?")[0];
    const a = { tenantId: actor.tenantId ?? null,
      actorId: actor.actorId ?? null, role: actor.role ?? "member",
      staffGrant: actor.staffGrant === true };
    try {
      const base = "/api/platform/document-merge";
      if (method === "POST" && clean === `${base}/templates`)
        return { status: 201, body: service.createTemplate(a, body) };
      if (method === "GET" && clean === `${base}/templates`)
        return { status: 200, body: service.listTemplates(a) };
      if (method === "POST" && clean === `${base}/jobs`)
        return { status: 202, body: service.requestMerge(a, body) };
      if (method === "GET" && clean === `${base}/jobs`)
        return { status: 200, body: service.listMerges(a) };
      if (method === "GET" && clean === `${base}/screen`)
        return { status: 200, body: { screen: documentMergeScreen(
          service.screenData(a, query.jobId ?? null), locale) } };
      if (method === "GET"
        && clean === "/api/admin/platform/document-merge/audit")
        return { status: 200, body: service.auditTrail(a) };
      if (method === "GET"
        && clean === "/api/admin/platform/document-merge/stats")
        return { status: 200, body: service.stats(a) };
      let m = clean.match(new RegExp(
        `^${base}/templates/([^/]+)/archive$`));
      if (method === "POST" && m)
        return { status: 200,
          body: service.archiveTemplate(a, dec(m[1]), body) };
      m = clean.match(new RegExp(`^${base}/templates/([^/]+)$`));
      if (method === "GET" && m)
        return { status: 200, body: service.getTemplate(a, dec(m[1])) };
      m = clean.match(new RegExp(
        `^${base}/jobs/([^/]+)/(process|revoke)$`));
      if (method === "POST" && m) {
        const fn = m[2] === "process"
          ? "processMerge" : "revokeMerge";
        return { status: 200,
          body: await service[fn](a, dec(m[1]), body) };
      }
      m = clean.match(new RegExp(`^${base}/jobs/([^/]+)/download$`));
      if (method === "GET" && m)
        return { status: 200,
          body: await service.downloadMerge(a, dec(m[1])) };
      m = clean.match(new RegExp(`^${base}/jobs/([^/]+)$`));
      if (method === "GET" && m)
        return { status: 200, body: service.getMerge(a, dec(m[1])) };
      if (method === "DELETE" && m)
        return { status: 200,
          body: await service.revokeMerge(a, dec(m[1]), body) };
      const known = clean.startsWith(base)
        || clean.startsWith("/api/admin/platform/document-merge");
      const code = known ? "VALIDATION" : "NOT_FOUND";
      return { status: known ? 405 : 404,
        body: { error: { code, messages: errorMessages(code) },
          screen: documentMergeErrorScreen(code, locale) } };
    } catch (e) {
      const code = e.code ?? "INTERNAL";
      const details = e.details ? { details: e.details } : {};
      return { status: e.status ?? 500,
        body: { error: { code, messages: errorMessages(code), ...details },
          screen: documentMergeErrorScreen(code, locale) } };
    }
  };
}
