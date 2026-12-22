// ধাপ ৮৮৮ পথ-কারখানা: যৌথ সার্ভারে যুক্ত করা সমন্বয়কারীর কাজ
// (unwired)। ভাড়াটে/অভিনেতা/ভূমিকা হোস্ট অধিবেশনের সদস্যপদ থেকে;
// দেহ থেকে কখনো নয়। খণ্ডের API (POST /news/articles,
// POST /news/articles/:id/publish, POST /news/articles/:id/corrections,
// GET /news/:section) এই নাম-স্থানের নিচে বসে, যাতে অন্য বিষয়ের
// পথের সঙ্গে সংঘর্ষ না হয়।
import { errorMessages } from "./errors.js";
import { newsScreen, newsErrorScreen } from "./screen.js";
const dec = (v) => { try { return decodeURIComponent(v); } catch { return v; } };
export const NEWS_ROUTES = Object.freeze([
  "POST /api/platform/news/sections",
  "GET /api/platform/news/sections",
  "GET /api/platform/news/sections/:sectionKey",
  "POST /api/platform/news/sections/:sectionKey/retire",
  "POST /api/platform/news/sections/:sectionKey/withdraw",
  "POST /api/platform/news/articles",
  "GET /api/platform/news/articles",
  "GET /api/platform/news/articles/:articleId",
  "PATCH /api/platform/news/articles/:articleId",
  "POST /api/platform/news/articles/:articleId/submit",
  "POST /api/platform/news/articles/:articleId/request-changes",
  "POST /api/platform/news/articles/:articleId/verify-source",
  "POST /api/platform/news/articles/:articleId/approve",
  "POST /api/platform/news/articles/:articleId/publish",
  "POST /api/platform/news/articles/:articleId/corrections",
  "POST /api/platform/news/articles/:articleId/withdraw",
  "GET /api/platform/news/screen",
  "GET /api/platform/news/audit",
  "GET /api/platform/news/stats",
]);
export function createNewsRoutes(service) {
  return async function handle(
    { method, path, actor = {}, body = {}, query = {} } = {}) {
    const locale = query.locale === "en" ? "en" : "bn";
    const clean = String(path ?? "").split("?")[0];
    const a = { tenantId: actor.tenantId ?? null,
      actorId: actor.actorId ?? null, role: actor.role ?? "member" };
    try {
      const base = "/api/platform/news";
      if (method === "POST" && clean === `${base}/sections`)
        return { status: 201, body: service.createSection(a, body) };
      if (method === "GET" && clean === `${base}/sections`)
        return { status: 200, body: service.listSections(a) };
      if (method === "POST" && clean === `${base}/articles`)
        return { status: 201, body: service.createArticle(a, body) };
      if (method === "GET" && clean === `${base}/articles`)
        return { status: 200,
          body: service.listArticles(a, query.sectionKey ?? null) };
      if (method === "GET" && clean === `${base}/screen`)
        return { status: 200, body: { screen: newsScreen(
          service.screenData(a, query.sectionKey ?? null,
            query.articleId ?? null), locale) } };
      if (method === "GET" && clean === `${base}/audit`)
        return { status: 200, body: service.auditTrail(a) };
      if (method === "GET" && clean === `${base}/stats`)
        return { status: 200, body: service.stats(a) };
      let m = clean.match(new RegExp(
        `^${base}/articles/([^/]+)/`
        + "(submit|request-changes|verify-source|approve|publish|"
        + "corrections|withdraw)$"));
      if (method === "POST" && m) {
        const fn = { submit: "submitArticle",
          "request-changes": "requestChanges",
          "verify-source": "verifySource",
          approve: "approveArticle", publish: "publishArticle",
          corrections: "addCorrection",
          withdraw: "withdrawArticle" }[m[2]];
        return { status: 200,
          body: await service[fn](a, dec(m[1]), body) };
      }
      m = clean.match(new RegExp(`^${base}/articles/([^/]+)$`));
      if (method === "GET" && m)
        return { status: 200, body: service.getArticle(a, dec(m[1])) };
      if (method === "PATCH" && m)
        return { status: 200,
          body: service.updateArticle(a, dec(m[1]), body) };
      m = clean.match(new RegExp(
        `^${base}/sections/([^/]+)/(retire|withdraw)$`));
      if (method === "POST" && m) {
        const fn = m[2] === "retire" ? "retireSection" : "withdrawSection";
        return { status: 200, body: service[fn](a, dec(m[1]), body) };
      }
      m = clean.match(new RegExp(`^${base}/sections/([^/]+)$`));
      if (method === "GET" && m)
        return { status: 200, body: service.getSection(a, dec(m[1])) };
      const known = clean.startsWith(base);
      const code = known ? "VALIDATION" : "NOT_FOUND";
      return { status: known ? 405 : 404,
        body: { error: { code, messages: errorMessages(code) },
          screen: newsErrorScreen(code, locale) } };
    } catch (e) {
      const code = e.code ?? "INTERNAL";
      const details = e.details ? { details: e.details } : {};
      return { status: e.status ?? 500,
        body: { error: { code, messages: errorMessages(code), ...details },
          screen: newsErrorScreen(code, locale) } };
    }
  };
}
