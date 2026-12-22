// ধাপ ৮৬৮ পথ-কারখানা: যৌথ সার্ভারে যুক্ত করা সমন্বয়কারীর কাজ
// (unwired)। ভাড়াটে/অভিনেতা/ভূমিকা হোস্ট অধিবেশনের সদস্যপদ থেকে;
// দেহ থেকে কখনো নয়। খণ্ডের API (POST /pages, PUT /pages/:id/blocks,
// POST /pages/:id/publish, GET /pages/:slug) এই নাম-স্থানের নিচে
// বসে, যাতে অন্য বিষয়ের পথের সঙ্গে সংঘর্ষ না হয়; :id এখানে
// পৃষ্ঠার ঠিকানা-নাম (slug) নিজেই।
import { errorMessages } from "./errors.js";
import { pageBuilderScreen, pageBuilderErrorScreen } from "./screen.js";
const dec = (v) => { try { return decodeURIComponent(v); } catch { return v; } };
export const PAGE_BUILDER_ROUTES = Object.freeze([
  "POST /api/platform/page-builder/pages",
  "GET /api/platform/page-builder/pages",
  "GET /api/platform/page-builder/pages/:slug",
  "PUT /api/platform/page-builder/pages/:slug/blocks",
  "GET /api/platform/page-builder/pages/:slug/preview",
  "POST /api/platform/page-builder/pages/:slug/submit",
  "POST /api/platform/page-builder/pages/:slug/request-changes",
  "POST /api/platform/page-builder/pages/:slug/publish",
  "POST /api/platform/page-builder/pages/:slug/rollback",
  "POST /api/platform/page-builder/pages/:slug/tighten",
  "POST /api/platform/page-builder/pages/:slug/withdraw",
  "GET /api/platform/page-builder/published/:slug",
  "GET /api/platform/page-builder/screen",
  "GET /api/platform/page-builder/audit",
  "GET /api/platform/page-builder/stats",
]);
export function createPageBuilderRoutes(service) {
  return async function handle(
    { method, path, actor = {}, body = {}, query = {} } = {}) {
    const locale = query.locale === "en" ? "en" : "bn";
    const clean = String(path ?? "").split("?")[0];
    const a = { tenantId: actor.tenantId ?? null,
      actorId: actor.actorId ?? null, role: actor.role ?? "viewer" };
    try {
      const base = "/api/platform/page-builder";
      if (method === "POST" && clean === `${base}/pages`)
        return { status: 201, body: service.createPage(a, body) };
      if (method === "GET" && clean === `${base}/pages`)
        return { status: 200, body: service.listPages(a) };
      if (method === "GET" && clean === `${base}/screen`)
        return { status: 200, body: { screen: pageBuilderScreen(
          service.screenData(a, query.slug ?? null), locale) } };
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
        `^${base}/pages/([^/]+)/blocks$`));
      if (method === "PUT" && m)
        return { status: 200,
          body: service.saveBlocks(a, dec(m[1]), body) };
      m = clean.match(new RegExp(
        `^${base}/pages/([^/]+)/preview$`));
      if (method === "GET" && m)
        return { status: 200, body: service.preview(a, dec(m[1]),
          { viewport: query.viewport ?? "mobile" }) };
      m = clean.match(new RegExp(
        `^${base}/pages/([^/]+)/`
        + "(submit|request-changes|publish|rollback|tighten|withdraw)$"));
      if (method === "POST" && m) {
        const fn = { submit: "submitPage",
          "request-changes": "requestChanges",
          publish: "publishPage", rollback: "rollback",
          tighten: "tightenPage", withdraw: "withdrawPage" }[m[2]];
        return { status: 200,
          body: await service[fn](a, dec(m[1]), body) };
      }
      m = clean.match(new RegExp(`^${base}/pages/([^/]+)$`));
      if (method === "GET" && m)
        return { status: 200, body: service.getPage(a, dec(m[1])) };
      const known = clean.startsWith(base);
      const code = known ? "VALIDATION" : "NOT_FOUND";
      return { status: known ? 405 : 404,
        body: { error: { code, messages: errorMessages(code) },
          screen: pageBuilderErrorScreen(code, locale) } };
    } catch (e) {
      const code = e.code ?? "INTERNAL";
      const details = e.details ? { details: e.details } : {};
      return { status: e.status ?? 500,
        body: { error: { code, messages: errorMessages(code), ...details },
          screen: pageBuilderErrorScreen(code, locale) } };
    }
  };
}
