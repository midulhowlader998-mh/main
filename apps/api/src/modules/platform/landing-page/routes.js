// ধাপ ৮৯৮ পথ-কারখানা: যৌথ সার্ভারে যুক্ত করা সমন্বয়কারীর কাজ
// (unwired)। ভাড়াটে/অভিনেতা/ভূমিকা হোস্ট অধিবেশনের সদস্যপদ থেকে;
// দেহ থেকে কখনো নয়। খণ্ডের API (POST /landing/pages,
// POST /landing/pages/:id/publish, POST /landing/events,
// GET /landing/pages/:id/report) এই নাম-স্থানের নিচে বসে, যাতে
// অন্য বিষয়ের পথের সঙ্গে সংঘর্ষ না হয়; :id এখানে পৃষ্ঠার
// ঠিকানা-নাম (slug) নিজেই।
import { errorMessages } from "./errors.js";
import { landingPageScreen, landingPageErrorScreen } from "./screen.js";
const dec = (v) => { try { return decodeURIComponent(v); } catch { return v; } };
export const LANDING_PAGE_ROUTES = Object.freeze([
  "POST /api/platform/landing-page/pages",
  "GET /api/platform/landing-page/pages",
  "GET /api/platform/landing-page/pages/:slug",
  "PUT /api/platform/landing-page/pages/:slug",
  "GET /api/platform/landing-page/pages/:slug/preview",
  "POST /api/platform/landing-page/pages/:slug/submit",
  "POST /api/platform/landing-page/pages/:slug/request-changes",
  "POST /api/platform/landing-page/pages/:slug/publish",
  "POST /api/platform/landing-page/pages/:slug/tighten",
  "POST /api/platform/landing-page/pages/:slug/withdraw",
  "GET /api/platform/landing-page/published/:slug",
  "POST /api/platform/landing-page/pages/:slug/events",
  "POST /api/platform/landing-page/pages/:slug/leads",
  "GET /api/platform/landing-page/pages/:slug/leads",
  "GET /api/platform/landing-page/pages/:slug/report",
  "GET /api/platform/landing-page/screen",
  "GET /api/platform/landing-page/audit",
  "GET /api/platform/landing-page/stats",
]);
export function createLandingPageRoutes(service) {
  return async function handle(
    { method, path, actor = {}, body = {}, query = {} } = {}) {
    const locale = query.locale === "en" ? "en" : "bn";
    const clean = String(path ?? "").split("?")[0];
    const a = { tenantId: actor.tenantId ?? null,
      actorId: actor.actorId ?? null, role: actor.role ?? "viewer" };
    try {
      const base = "/api/platform/landing-page";
      if (method === "POST" && clean === `${base}/pages`)
        return { status: 201, body: service.createPage(a, body) };
      if (method === "GET" && clean === `${base}/pages`)
        return { status: 200, body: service.listPages(a) };
      if (method === "GET" && clean === `${base}/screen`)
        return { status: 200, body: { screen: landingPageScreen(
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
        `^${base}/pages/([^/]+)/preview$`));
      if (method === "GET" && m)
        return { status: 200, body: service.preview(a, dec(m[1]),
          { viewport: query.viewport ?? "mobile" }) };
      m = clean.match(new RegExp(
        `^${base}/pages/([^/]+)/events$`));
      if (method === "POST" && m)
        return { status: 201,
          body: await service.recordEvent(a, dec(m[1]), body) };
      m = clean.match(new RegExp(
        `^${base}/pages/([^/]+)/leads$`));
      if (method === "POST" && m)
        return { status: 201,
          body: await service.submitLead(a, dec(m[1]), body) };
      if (method === "GET" && m)
        return { status: 200, body: service.listLeads(a, dec(m[1])) };
      m = clean.match(new RegExp(
        `^${base}/pages/([^/]+)/report$`));
      if (method === "GET" && m)
        return { status: 200, body: service.report(a, dec(m[1])) };
      m = clean.match(new RegExp(
        `^${base}/pages/([^/]+)/`
        + "(submit|request-changes|publish|tighten|withdraw)$"));
      if (method === "POST" && m) {
        const fn = { submit: "submitPage",
          "request-changes": "requestChanges",
          publish: "publishPage", tighten: "tightenPage",
          withdraw: "withdrawPage" }[m[2]];
        return { status: 200,
          body: await service[fn](a, dec(m[1]), body) };
      }
      m = clean.match(new RegExp(`^${base}/pages/([^/]+)$`));
      if (method === "GET" && m)
        return { status: 200, body: service.getPage(a, dec(m[1])) };
      if (method === "PUT" && m)
        return { status: 200,
          body: service.updatePage(a, dec(m[1]), body) };
      const known = clean.startsWith(base);
      const code = known ? "VALIDATION" : "NOT_FOUND";
      return { status: known ? 405 : 404,
        body: { error: { code, messages: errorMessages(code) },
          screen: landingPageErrorScreen(code, locale) } };
    } catch (e) {
      const code = e.code ?? "INTERNAL";
      const details = e.details ? { details: e.details } : {};
      return { status: e.status ?? 500,
        body: { error: { code, messages: errorMessages(code), ...details },
          screen: landingPageErrorScreen(code, locale) } };
    }
  };
}
