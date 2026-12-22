// ধাপ ৮৯৩ পথ-কারখানা: যৌথ সার্ভারে যুক্ত করা সমন্বয়কারীর কাজ
// (unwired)। ভাড়াটে/অভিনেতা/ভূমিকা হোস্ট অধিবেশনের সদস্যপদ থেকে;
// দেহ থেকে কখনো নয়। খণ্ডের API (POST /magazine/issues,
// POST /magazine/issues/:id/articles,
// POST /magazine/issues/:id/publish, GET /magazine/issues/:id) এই
// নাম-স্থানের নিচে বসে, যাতে অন্য বিষয়ের পথের সঙ্গে সংঘর্ষ না হয়।
import { errorMessages } from "./errors.js";
import { magazineScreen, magazineErrorScreen } from "./screen.js";
const dec = (v) => { try { return decodeURIComponent(v); } catch { return v; } };
export const MAGAZINE_ROUTES = Object.freeze([
  "POST /api/platform/magazine/issues",
  "GET /api/platform/magazine/issues",
  "GET /api/platform/magazine/issues/:issueKey",
  "PATCH /api/platform/magazine/issues/:issueKey",
  "POST /api/platform/magazine/issues/:issueKey/sections",
  "POST /api/platform/magazine/issues/:issueKey/reorder-sections",
  "POST /api/platform/magazine/issues/:issueKey/articles",
  "GET /api/platform/magazine/issues/:issueKey/articles/:articleKey",
  "PATCH /api/platform/magazine/issues/:issueKey/articles/:articleKey",
  "POST /api/platform/magazine/issues/:issueKey/articles/:articleKey/remove",
  "POST /api/platform/magazine/issues/:issueKey/reorder-articles",
  "POST /api/platform/magazine/issues/:issueKey/contributors",
  "POST /api/platform/magazine/issues/:issueKey/contributors/:contributorKey/remove",
  "POST /api/platform/magazine/issues/:issueKey/submit",
  "POST /api/platform/magazine/issues/:issueKey/request-changes",
  "POST /api/platform/magazine/issues/:issueKey/approve",
  "POST /api/platform/magazine/issues/:issueKey/publish",
  "POST /api/platform/magazine/issues/:issueKey/corrections",
  "POST /api/platform/magazine/issues/:issueKey/archive",
  "POST /api/platform/magazine/issues/:issueKey/withdraw",
  "GET /api/platform/magazine/screen",
  "GET /api/platform/magazine/audit",
  "GET /api/platform/magazine/stats",
]);
export function createMagazineRoutes(service) {
  return async function handle(
    { method, path, actor = {}, body = {}, query = {} } = {}) {
    const locale = query.locale === "en" ? "en" : "bn";
    const clean = String(path ?? "").split("?")[0];
    const a = { tenantId: actor.tenantId ?? null,
      actorId: actor.actorId ?? null, role: actor.role ?? "member" };
    try {
      const base = "/api/platform/magazine";
      if (method === "POST" && clean === `${base}/issues`)
        return { status: 201, body: service.createIssue(a, body) };
      if (method === "GET" && clean === `${base}/issues`)
        return { status: 200, body: service.listIssues(a) };
      if (method === "GET" && clean === `${base}/screen`)
        return { status: 200, body: { screen: magazineScreen(
          await service.screenData(a, query.issueKey ?? null),
          locale) } };
      if (method === "GET" && clean === `${base}/audit`)
        return { status: 200, body: service.auditTrail(a) };
      if (method === "GET" && clean === `${base}/stats`)
        return { status: 200, body: service.stats(a) };
      let m = clean.match(new RegExp(
        `^${base}/issues/([^/]+)/articles/([^/]+)/remove$`));
      if (method === "POST" && m)
        return { status: 200, body: service.removeArticle(
          a, dec(m[1]), dec(m[2]), body) };
      m = clean.match(new RegExp(
        `^${base}/issues/([^/]+)/contributors/([^/]+)/remove$`));
      if (method === "POST" && m)
        return { status: 200, body: service.removeContributor(
          a, dec(m[1]), dec(m[2]), body) };
      m = clean.match(new RegExp(
        `^${base}/issues/([^/]+)/articles/([^/]+)$`));
      if (method === "GET" && m)
        return { status: 200, body: await service.getArticle(
          a, dec(m[1]), dec(m[2])) };
      if (method === "PATCH" && m)
        return { status: 200, body: service.updateArticle(
          a, dec(m[1]), dec(m[2]), body) };
      m = clean.match(new RegExp(
        `^${base}/issues/([^/]+)/(sections|reorder-sections|articles|`
        + "reorder-articles|contributors|submit|request-changes|"
        + "approve|publish|corrections|archive|withdraw)$"));
      if (method === "POST" && m) {
        const fn = { sections: "createSection",
          "reorder-sections": "reorderSections",
          articles: "createArticle",
          "reorder-articles": "reorderArticles",
          contributors: "addContributor",
          submit: "submitIssue",
          "request-changes": "requestChanges",
          approve: "approveIssue", publish: "publishIssue",
          corrections: "addCorrection", archive: "archiveIssue",
          withdraw: "withdrawIssue" }[m[2]];
        return { status: 200,
          body: await service[fn](a, dec(m[1]), body) };
      }
      m = clean.match(new RegExp(`^${base}/issues/([^/]+)$`));
      if (method === "GET" && m)
        return { status: 200,
          body: await service.getIssue(a, dec(m[1])) };
      if (method === "PATCH" && m)
        return { status: 200,
          body: service.updateIssue(a, dec(m[1]), body) };
      const known = clean.startsWith(base);
      const code = known ? "VALIDATION" : "NOT_FOUND";
      return { status: known ? 405 : 404,
        body: { error: { code, messages: errorMessages(code) },
          screen: magazineErrorScreen(code, locale) } };
    } catch (e) {
      const code = e.code ?? "INTERNAL";
      const details = e.details ? { details: e.details } : {};
      return { status: e.status ?? 500,
        body: { error: { code, messages: errorMessages(code), ...details },
          screen: magazineErrorScreen(code, locale) } };
    }
  };
}
