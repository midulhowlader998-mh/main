// ধাপ ৯০৩ পথ-কারখানা: যৌথ সার্ভারে যুক্ত করা সমন্বয়কারীর কাজ
// (unwired)। ভাড়াটে/অভিনেতা/ভূমিকা হোস্ট অধিবেশনের সদস্যপদ থেকে;
// দেহ থেকে কখনো নয়। খণ্ডের API (POST /api/company-sites,
// PATCH /api/company-sites/{siteId},
// POST /api/company-sites/{siteId}/services,
// POST /api/company-sites/{siteId}/publish,
// GET /api/public/company/{slug}) এই নাম-স্থানের নিচে বসে, যাতে
// অন্য বিষয়ের পথের সঙ্গে সংঘর্ষ না হয়; :slug এখানে সাইটের
// ঠিকানা-নাম নিজেই। প্রকাশ্য পথে শুধু প্রকাশিত রূপ ও যোগাযোগ
// ফরম খোলে; ব্যবস্থাপনার পথে সদস্যপদ বাধ্যতামূলক।
import { errorMessages } from "./errors.js";
import { companySiteScreen, companySiteErrorScreen }
  from "./screen.js";
const dec = (v) => { try { return decodeURIComponent(v); } catch { return v; } };
export const COMPANY_SITE_ROUTES = Object.freeze([
  "POST /api/platform/company-site/sites",
  "GET /api/platform/company-site/sites",
  "GET /api/platform/company-site/sites/:slug",
  "PATCH /api/platform/company-site/sites/:slug",
  "POST /api/platform/company-site/sites/:slug/services",
  "POST /api/platform/company-site/sites/:slug/team",
  "POST /api/platform/company-site/sites/:slug/channels",
  "POST /api/platform/company-site/sites/:slug/claims",
  "GET /api/platform/company-site/sites/:slug/preview",
  "POST /api/platform/company-site/sites/:slug/submit",
  "POST /api/platform/company-site/sites/:slug/request-changes",
  "POST /api/platform/company-site/sites/:slug/publish",
  "POST /api/platform/company-site/sites/:slug/rollback",
  "POST /api/platform/company-site/sites/:slug/withdraw",
  "GET /api/platform/company-site/sites/:slug/messages",
  "POST /api/platform/company-site/sites/:slug/messages/:messageId/read",
  "GET /api/platform/company-site/public/company/:slug",
  "POST /api/platform/company-site/public/company/:slug/contact",
  "GET /api/platform/company-site/screen",
  "GET /api/platform/company-site/audit",
  "GET /api/platform/company-site/stats",
]);
export function createCompanySiteRoutes(service) {
  return async function handle(
    { method, path, actor = {}, body = {}, query = {},
      sourceRef = null } = {}) {
    const locale = query.locale === "en" ? "en" : "bn";
    const clean = String(path ?? "").split("?")[0];
    const a = { tenantId: actor.tenantId ?? null,
      actorId: actor.actorId ?? null, role: actor.role ?? "viewer" };
    try {
      const base = "/api/platform/company-site";
      if (method === "POST" && clean === `${base}/sites`)
        return { status: 201, body: service.createSite(a, body) };
      if (method === "GET" && clean === `${base}/sites`)
        return { status: 200, body: service.listSites(a) };
      if (method === "GET" && clean === `${base}/screen`)
        return { status: 200, body: { screen: companySiteScreen(
          service.screenData(a, query.slug ?? null), locale) } };
      if (method === "GET" && clean === `${base}/audit`)
        return { status: 200, body: service.auditTrail(a) };
      if (method === "GET" && clean === `${base}/stats`)
        return { status: 200, body: service.stats(a) };
      let m = clean.match(new RegExp(
        `^${base}/public/company/([^/]+)/contact$`));
      if (method === "POST" && m)
        return { status: 201, body: await service.submitContact(
          dec(m[1]), body, sourceRef) };
      m = clean.match(new RegExp(
        `^${base}/public/company/([^/]+)$`));
      if (method === "GET" && m)
        return { status: 200,
          body: service.getPublicSite(dec(m[1])) };
      m = clean.match(new RegExp(
        `^${base}/sites/([^/]+)/messages/([^/]+)/read$`));
      if (method === "POST" && m)
        return { status: 200, body: service.markMessageRead(
          a, dec(m[1]), dec(m[2])) };
      m = clean.match(new RegExp(
        `^${base}/sites/([^/]+)/messages$`));
      if (method === "GET" && m)
        return { status: 200,
          body: service.listMessages(a, dec(m[1])) };
      m = clean.match(new RegExp(
        `^${base}/sites/([^/]+)/(services|team|channels|claims)$`));
      if (method === "POST" && m) {
        const fn = { services: "saveService", team: "saveTeamMember",
          channels: "saveChannel", claims: "saveClaim" }[m[2]];
        return { status: 200,
          body: service[fn](a, dec(m[1]), body) };
      }
      m = clean.match(new RegExp(
        `^${base}/sites/([^/]+)/preview$`));
      if (method === "GET" && m)
        return { status: 200, body: service.preview(a, dec(m[1]),
          { viewport: query.viewport ?? "mobile" }) };
      m = clean.match(new RegExp(
        `^${base}/sites/([^/]+)/`
        + "(submit|request-changes|publish|rollback|withdraw)$"));
      if (method === "POST" && m) {
        const fn = { submit: "submitSite",
          "request-changes": "requestChanges",
          publish: "publishSite", rollback: "rollback",
          withdraw: "withdrawSite" }[m[2]];
        return { status: 200,
          body: await service[fn](a, dec(m[1]), body) };
      }
      m = clean.match(new RegExp(`^${base}/sites/([^/]+)$`));
      if (method === "GET" && m)
        return { status: 200, body: service.getSite(a, dec(m[1])) };
      if (method === "PATCH" && m)
        return { status: 200,
          body: service.updateSite(a, dec(m[1]), body) };
      const known = clean.startsWith(base);
      const code = known ? "VALIDATION" : "NOT_FOUND";
      return { status: known ? 405 : 404,
        body: { error: { code, messages: errorMessages(code) },
          screen: companySiteErrorScreen(code, locale) } };
    } catch (e) {
      const code = e.code ?? "INTERNAL";
      const details = e.details ? { details: e.details } : {};
      return { status: e.status ?? 500,
        body: { error: { code, messages: errorMessages(code), ...details },
          screen: companySiteErrorScreen(code, locale) } };
    }
  };
}
