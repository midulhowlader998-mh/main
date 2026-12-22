// ধাপ ৯৯৩ পথ-কারখানা: যৌথ সার্ভারে যুক্ত করা সমন্বয়কারীর কাজ
// (unwired)। ভাড়াটে/অভিনেতা/কর্মী-দাবি হোস্ট অধিবেশন থেকে; দেহ
// থেকে কখনো নয়। খণ্ডের API (POST /api/analytics/events,
// GET /api/analytics/sites/{siteId}/summary|pages|export) এই
// নাম-স্থানের নিচে বসে, যাতে অন্য বিষয়ের পথের সঙ্গে সংঘর্ষ না হয়।
import { errorMessages } from "./errors.js";
import { siteAnalyticsScreen, siteAnalyticsErrorScreen }
  from "./screen.js";
const dec = (v) => { try { return decodeURIComponent(v); } catch { return v; } };
export const SITE_ANALYTICS_ROUTES = Object.freeze([
  "POST /api/platform/site-analytics/sites",
  "GET /api/platform/site-analytics/sites",
  "GET /api/platform/site-analytics/sites/:siteId",
  "GET /api/platform/site-analytics/sites/:siteId/members",
  "POST /api/platform/site-analytics/sites/:siteId/members",
  "DELETE /api/platform/site-analytics/sites/:siteId/members/:userId",
  "POST /api/platform/site-analytics/sites/:siteId/consents",
  "POST /api/platform/site-analytics/sites/:siteId/consents/withdraw",
  "POST /api/platform/site-analytics/sites/:siteId/consents/delete-data",
  "POST /api/platform/site-analytics/events",
  "GET /api/platform/site-analytics/sites/:siteId/summary",
  "GET /api/platform/site-analytics/sites/:siteId/pages",
  "GET /api/platform/site-analytics/sites/:siteId/goals",
  "POST /api/platform/site-analytics/sites/:siteId/goals",
  "DELETE /api/platform/site-analytics/sites/:siteId/goals/:goalId",
  "GET /api/platform/site-analytics/sites/:siteId/export",
  "DELETE /api/platform/site-analytics/sites/:siteId/data",
  "GET /api/platform/site-analytics/sites/:siteId/audit",
  "GET /api/platform/site-analytics/sites/:siteId/stats",
  "GET /api/platform/site-analytics/screen",
]);
export function createSiteAnalyticsRoutes(service) {
  return async function handle(
    { method, path, actor = {}, body = {}, query = {} } = {}) {
    const locale = query.locale === "en" ? "en" : "bn";
    const clean = String(path ?? "").split("?")[0];
    const a = { tenantId: actor.tenantId ?? null,
      actorId: actor.actorId ?? null, role: actor.role ?? "member",
      staffGrant: actor.staffGrant === true };
    try {
      const base = "/api/platform/site-analytics";
      if (method === "POST" && clean === `${base}/sites`)
        return { status: 201,
          body: await service.registerSite(a, body) };
      if (method === "GET" && clean === `${base}/sites`)
        return { status: 200, body: service.listSites(a) };
      if (method === "POST" && clean === `${base}/events`)
        return { status: 201,
          body: await service.recordEvent(a, body) };
      if (method === "GET" && clean === `${base}/screen`)
        return { status: 200, body: { screen: siteAnalyticsScreen(
          service.screenData(a, query.siteId ?? null), locale) } };
      let m = clean.match(new RegExp(
        `^${base}/sites/([^/]+)/consents/(withdraw|delete-data)$`));
      if (method === "POST" && m) {
        const fn = m[2] === "withdraw"
          ? "withdrawConsent" : "deleteVisitorData";
        return { status: 200,
          body: service[fn](a, dec(m[1]), body) };
      }
      m = clean.match(new RegExp(
        `^${base}/sites/([^/]+)/consents$`));
      if (method === "POST" && m)
        return { status: 201,
          body: service.grantConsent(a, dec(m[1]), body) };
      m = clean.match(new RegExp(
        `^${base}/sites/([^/]+)/members/([^/]+)$`));
      if (method === "DELETE" && m)
        return { status: 200, body: service.removeMember(
          a, dec(m[1]), dec(m[2])) };
      m = clean.match(new RegExp(
        `^${base}/sites/([^/]+)/members$`));
      if (m && method === "GET")
        return { status: 200,
          body: service.listMembers(a, dec(m[1])) };
      if (m && method === "POST")
        return { status: 201,
          body: service.addMember(a, dec(m[1]), body) };
      m = clean.match(new RegExp(
        `^${base}/sites/([^/]+)/goals/([^/]+)$`));
      if (method === "DELETE" && m)
        return { status: 200, body: service.deleteGoal(
          a, dec(m[1]), dec(m[2])) };
      m = clean.match(new RegExp(
        `^${base}/sites/([^/]+)/goals$`));
      if (m && method === "GET")
        return { status: 200,
          body: service.listGoals(a, dec(m[1])) };
      if (m && method === "POST")
        return { status: 201,
          body: service.createGoal(a, dec(m[1]), body) };
      m = clean.match(new RegExp(
        `^${base}/sites/([^/]+)/data$`));
      if (method === "DELETE" && m)
        return { status: 200,
          body: service.eraseSiteData(a, dec(m[1])) };
      m = clean.match(new RegExp(
        `^${base}/sites/([^/]+)/(summary|pages|export|audit|stats)$`));
      if (m && method === "GET") {
        const fn = { summary: "summary", pages: "pages",
          export: "exportReport", audit: "auditLog",
          stats: "stats" }[m[2]];
        return { status: 200, body: service[fn](a, dec(m[1])) };
      }
      m = clean.match(new RegExp(`^${base}/sites/([^/]+)$`));
      if (m && method === "GET")
        return { status: 200, body: service.getSite(a, dec(m[1])) };
      const known = clean.startsWith(base);
      const code = known ? "VALIDATION" : "NOT_FOUND";
      return { status: known ? 405 : 404,
        body: { error: { code, messages: errorMessages(code) },
          screen: siteAnalyticsErrorScreen(code, locale) } };
    } catch (e) {
      const code = e.code ?? "INTERNAL";
      const details = e.details ? { details: e.details } : {};
      return { status: e.status ?? 500,
        body: { error: { code, messages: errorMessages(code),
            ...details },
          screen: siteAnalyticsErrorScreen(code, locale) } };
    }
  };
}
