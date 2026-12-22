// ধাপ ৯৬৮ পথ-কারখানা: যৌথ সার্ভারে যুক্ত করা সমন্বয়কারীর কাজ
// (unwired)। ভাড়াটে/অভিনেতা/ভূমিকা হোস্ট অধিবেশনের সদস্যপদ থেকে;
// দেহ থেকে কখনো নয়। খণ্ডের API (PUT /api/seo/pages/{pageRef}/meta,
// GET /api/seo/audit, POST /api/seo/sitemap/rebuild,
// GET /sitemap.xml, GET /robots.txt) এই নাম-স্থানের নিচে বসে।
import { errorMessages } from "./errors.js";
import { seoScreen, seoErrorScreen } from "./screen.js";
const dec = (v) => { try { return decodeURIComponent(v); } catch { return v; } };
export const SEO_ROUTES = Object.freeze([
  "PUT /api/platform/seo/pages/:pageRef/meta",
  "GET /api/platform/seo/pages/:pageRef/meta",
  "GET /api/platform/seo/pages",
  "POST /api/platform/seo/pages/:pageRef/withdraw",
  "POST /api/platform/seo/pages/:pageRef/noindex",
  "PUT /api/platform/seo/pages/:pageRef/structured-data",
  "GET /api/platform/seo/pages/:pageRef/structured-data",
  "POST /api/platform/seo/sitemap/rebuild",
  "GET /api/platform/seo/sitemap",
  "GET /api/platform/seo/sitemap.xml",
  "GET /api/platform/seo/robots.txt",
  "GET /api/platform/seo/audit",
  "PUT /api/platform/seo/site-origin",
  "GET /api/platform/seo/screen",
  "GET /api/platform/seo/audit-trail",
  "GET /api/platform/seo/stats",
]);
export function createSeoRoutes(service) {
  return async function handle(
    { method, path, actor = {}, body = {}, query = {} } = {}) {
    const locale = query.locale === "en" ? "en" : "bn";
    const clean = String(path ?? "").split("?")[0];
    const a = { tenantId: actor.tenantId ?? null,
      actorId: actor.actorId ?? null, role: actor.role ?? "member" };
    try {
      const base = "/api/platform/seo";
      if (method === "GET" && clean === `${base}/pages`)
        return { status: 200, body: service.listPages(a) };
      if (method === "POST" && clean === `${base}/sitemap/rebuild`)
        return { status: 200,
          body: await service.rebuildSitemap(a, body) };
      if (method === "GET" && clean === `${base}/sitemap`)
        return { status: 200, body: service.getSitemap(a) };
      if (method === "GET" && clean === `${base}/sitemap.xml`)
        return { status: 200, body: service.sitemapXml(a) };
      if (method === "GET" && clean === `${base}/robots.txt`)
        return { status: 200, body: service.robotsTxt(a) };
      if (method === "GET" && clean === `${base}/audit`)
        return { status: 200, body: service.auditReport(a) };
      if (method === "PUT" && clean === `${base}/site-origin`)
        return { status: 200, body: service.setSiteOrigin(a, body) };
      if (method === "GET" && clean === `${base}/screen`)
        return { status: 200, body: { screen: seoScreen(
          service.screenData(a), locale) } };
      if (method === "GET" && clean === `${base}/audit-trail`)
        return { status: 200, body: service.auditTrail(a) };
      if (method === "GET" && clean === `${base}/stats`)
        return { status: 200, body: service.stats(a) };
      let m = clean.match(new RegExp(
        `^${base}/pages/([^/]+)/meta$`));
      if (method === "PUT" && m)
        return { status: 200,
          body: service.upsertMeta(a, dec(m[1]), body) };
      if (method === "GET" && m)
        return { status: 200, body: service.getMeta(a, dec(m[1])) };
      m = clean.match(new RegExp(
        `^${base}/pages/([^/]+)/structured-data$`));
      if (method === "PUT" && m)
        return { status: 200, body: service.putStructuredData(
          a, dec(m[1]), body) };
      if (method === "GET" && m)
        return { status: 200,
          body: service.getStructuredData(a, dec(m[1])) };
      m = clean.match(new RegExp(
        `^${base}/pages/([^/]+)/(withdraw|noindex)$`));
      if (method === "POST" && m) {
        const fn = m[2] === "withdraw"
          ? "withdrawPage" : "setNoindex";
        return { status: 200,
          body: service[fn](a, dec(m[1]), body) };
      }
      const known = clean.startsWith(base);
      const code = known ? "VALIDATION" : "NOT_FOUND";
      return { status: known ? 405 : 404,
        body: { error: { code, messages: errorMessages(code) },
          screen: seoErrorScreen(code, locale) } };
    } catch (e) {
      const code = e.code ?? "INTERNAL";
      const details = e.details ? { details: e.details } : {};
      return { status: e.status ?? 500,
        body: { error: { code, messages: errorMessages(code), ...details },
          screen: seoErrorScreen(code, locale) } };
    }
  };
}
