// ধাপ ৯৬৩ পথ-কারখানা: যৌথ সার্ভারে যুক্ত করা সমন্বয়কারীর কাজ
// (unwired)। ভাড়াটে/অভিনেতা/ভূমিকা হোস্ট অধিবেশনের সদস্যপদ থেকে;
// দেহ থেকে কখনো নয়। খণ্ডের API (POST /api/saas-pages,
// PATCH /api/saas-pages/{pageId}, PUT /api/saas-pages/{pageId}/plans,
// GET /api/public/saas/{slug}, POST /api/saas-pages/{pageId}/publish)
// এই নাম-স্থানের নিচে বসে, যাতে অন্য বিষয়ের পথের সঙ্গে সংঘর্ষ না
// হয়; :slug এখানে পৃষ্ঠার ঠিকানা-নাম নিজেই।
import { errorMessages } from "./errors.js";
import { saasProductPageScreen, saasProductPageErrorScreen }
  from "./screen.js";
const dec = (v) => { try { return decodeURIComponent(v); } catch { return v; } };
export const SAAS_PRODUCT_PAGE_ROUTES = Object.freeze([
  "POST /api/platform/saas-product-page/pages",
  "GET /api/platform/saas-product-page/pages",
  "GET /api/platform/saas-product-page/pages/:slug",
  "PUT /api/platform/saas-product-page/pages/:slug",
  "PATCH /api/platform/saas-product-page/pages/:slug",
  "PUT /api/platform/saas-product-page/pages/:slug/plans",
  "PUT /api/platform/saas-product-page/pages/:slug/faqs",
  "GET /api/platform/saas-product-page/pages/:slug/preview",
  "POST /api/platform/saas-product-page/pages/:slug/submit",
  "POST /api/platform/saas-product-page/pages/:slug/request-changes",
  "POST /api/platform/saas-product-page/pages/:slug/publish",
  "POST /api/platform/saas-product-page/pages/:slug/withdraw",
  "GET /api/platform/saas-product-page/published/:slug",
  "POST /api/platform/saas-product-page/pages/:slug/select-plan",
  "GET /api/platform/saas-product-page/pages/:slug/revisions",
  "GET /api/platform/saas-product-page/screen",
  "GET /api/platform/saas-product-page/audit",
  "GET /api/platform/saas-product-page/stats",
]);
export function createSaasProductPageRoutes(service) {
  return async function handle(
    { method, path, actor = {}, body = {}, query = {} } = {}) {
    const locale = query.locale === "en" ? "en" : "bn";
    const clean = String(path ?? "").split("?")[0];
    const a = { tenantId: actor.tenantId ?? null,
      actorId: actor.actorId ?? null, role: actor.role ?? "viewer" };
    try {
      const base = "/api/platform/saas-product-page";
      if (method === "POST" && clean === `${base}/pages`)
        return { status: 201, body: service.createPage(a, body) };
      if (method === "GET" && clean === `${base}/pages`)
        return { status: 200, body: service.listPages(a) };
      if (method === "GET" && clean === `${base}/screen`)
        return { status: 200, body: { screen: saasProductPageScreen(
          await service.screenData(a, query.slug ?? null), locale) } };
      if (method === "GET" && clean === `${base}/audit`)
        return { status: 200, body: service.auditTrail(a) };
      if (method === "GET" && clean === `${base}/stats`)
        return { status: 200, body: service.stats(a) };
      let m = clean.match(new RegExp(
        `^${base}/published/([^/]+)$`));
      if (method === "GET" && m)
        return { status: 200,
          body: await service.getPublished(a, dec(m[1])) };
      m = clean.match(new RegExp(
        `^${base}/pages/([^/]+)/preview$`));
      if (method === "GET" && m)
        return { status: 200, body: await service.preview(a, dec(m[1]),
          { viewport: query.viewport ?? "mobile" }) };
      m = clean.match(new RegExp(
        `^${base}/pages/([^/]+)/plans$`));
      if (method === "PUT" && m)
        return { status: 200,
          body: service.setPlans(a, dec(m[1]), body) };
      m = clean.match(new RegExp(
        `^${base}/pages/([^/]+)/faqs$`));
      if (method === "PUT" && m)
        return { status: 200,
          body: service.setFaqs(a, dec(m[1]), body) };
      m = clean.match(new RegExp(
        `^${base}/pages/([^/]+)/revisions$`));
      if (method === "GET" && m)
        return { status: 200,
          body: service.listRevisions(a, dec(m[1])) };
      m = clean.match(new RegExp(
        `^${base}/pages/([^/]+)/select-plan$`));
      if (method === "POST" && m)
        return { status: 200,
          body: await service.selectPlan(a, dec(m[1]), body) };
      m = clean.match(new RegExp(
        `^${base}/pages/([^/]+)/`
        + "(submit|request-changes|publish|withdraw)$"));
      if (method === "POST" && m) {
        const fn = { submit: "submitPage",
          "request-changes": "requestChanges",
          publish: "publishPage", withdraw: "withdrawPage" }[m[2]];
        return { status: 200,
          body: await service[fn](a, dec(m[1]), body) };
      }
      m = clean.match(new RegExp(`^${base}/pages/([^/]+)$`));
      if (method === "GET" && m)
        return { status: 200, body: service.getPage(a, dec(m[1])) };
      if ((method === "PUT" || method === "PATCH") && m)
        return { status: 200,
          body: service.updatePage(a, dec(m[1]), body) };
      const known = clean.startsWith(base);
      const code = known ? "VALIDATION" : "NOT_FOUND";
      return { status: known ? 405 : 404,
        body: { error: { code, messages: errorMessages(code) },
          screen: saasProductPageErrorScreen(code, locale) } };
    } catch (e) {
      const code = e.code ?? "INTERNAL";
      const details = e.details ? { details: e.details } : {};
      return { status: e.status ?? 500,
        body: { error: { code, messages: errorMessages(code), ...details },
          screen: saasProductPageErrorScreen(code, locale) } };
    }
  };
}
