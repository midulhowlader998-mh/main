// ধাপ ৭৮৮ পথ-কারখানা: যৌথ সার্ভারে যুক্ত করা সমন্বয়কারীর কাজ।
// ভাড়াটে/অভিনেতা/ভূমিকা হোস্ট অধিবেশন থেকে; দেহ থেকে কখনো নয়।
// খণ্ডের API (GET /api/legal/:slug, POST /api/legal/consent,
// GET /api/me/consents) এই নাম-স্থানের নিচে বসে, যাতে অন্য বিষয়ের
// পথের সঙ্গে সংঘর্ষ না হয়।
import { errorMessages } from "./errors.js";
import { legalPagesScreen, legalPagesErrorScreen } from "./screen.js";
const dec = (v) => { try { return decodeURIComponent(v); } catch { return v; } };
export const LEGAL_PAGES_ROUTES = Object.freeze([
  "POST /api/platform/legal-pages/versions",
  "GET /api/platform/legal-pages/pages",
  "GET /api/platform/legal-pages/pages/:slug",
  "GET /api/platform/legal-pages/pages/:slug/versions",
  "GET /api/platform/legal-pages/pages/:slug/versions/:version",
  "POST /api/platform/legal-pages/pages/:slug/versions/:version/patch",
  "POST /api/platform/legal-pages/pages/:slug/versions/:version/submit",
  "POST /api/platform/legal-pages/pages/:slug/versions/:version/review",
  "POST /api/platform/legal-pages/pages/:slug/versions/:version/reopen",
  "POST /api/platform/legal-pages/pages/:slug/versions/:version/publish",
  "POST /api/platform/legal-pages/pages/:slug/versions/:version/withdraw",
  "POST /api/platform/legal-pages/pages/:slug/accept",
  "POST /api/platform/legal-pages/pages/:slug/decline",
  "GET /api/platform/legal-pages/me/acceptances",
  "GET /api/platform/legal-pages/screen",
  "GET /api/admin/platform/legal-pages/audit",
  "GET /api/admin/platform/legal-pages/stats",
]);
export function createLegalPagesRoutes(service) {
  return async function handle(
    { method, path, actor = {}, body = {}, query = {} } = {}) {
    const locale = query.locale === "en" ? "en" : "bn";
    const clean = String(path ?? "").split("?")[0];
    const a = { tenantId: actor.tenantId ?? null,
      actorId: actor.actorId ?? null, role: actor.role ?? "member" };
    try {
      const base = "/api/platform/legal-pages";
      if (method === "POST" && clean === `${base}/versions`)
        return { status: 201, body: service.createVersion(a, body) };
      if (method === "GET" && clean === `${base}/pages`)
        return { status: 200, body: service.listPages(a) };
      if (method === "GET" && clean === `${base}/me/acceptances`)
        return { status: 200, body: service.myAcceptances(a) };
      if (method === "GET" && clean === `${base}/screen`)
        return { status: 200, body: { screen: legalPagesScreen(
          service.screenData(a, query.slug ?? "terms"), locale) } };
      if (method === "GET"
        && clean === "/api/admin/platform/legal-pages/audit")
        return { status: 200, body: service.auditTrail(a) };
      if (method === "GET"
        && clean === "/api/admin/platform/legal-pages/stats")
        return { status: 200, body: service.stats(a) };
      let m = clean.match(new RegExp(
        `^${base}/pages/([^/]+)/versions/([^/]+)/`
        + "(patch|submit|review|reopen|publish|withdraw)$"));
      if (method === "POST" && m) {
        const fn = { patch: "patchVersion", submit: "submitVersion",
          review: "reviewVersion", reopen: "reopenVersion",
          publish: "publishVersion", withdraw: "withdrawVersion" }[m[3]];
        return { status: 200,
          body: service[fn](a, dec(m[1]), dec(m[2]), body) };
      }
      m = clean.match(new RegExp(
        `^${base}/pages/([^/]+)/(accept|decline)$`));
      if (method === "POST" && m)
        return { status: 200, body: m[2] === "accept"
          ? service.acceptPage(a, dec(m[1]), body)
          : service.declinePage(a, dec(m[1]), body) };
      m = clean.match(new RegExp(
        `^${base}/pages/([^/]+)/versions/([^/]+)$`));
      if (method === "GET" && m)
        return { status: 200,
          body: service.getVersion(a, dec(m[1]), dec(m[2])) };
      m = clean.match(new RegExp(`^${base}/pages/([^/]+)/versions$`));
      if (method === "GET" && m)
        return { status: 200, body: service.listVersions(a, dec(m[1])) };
      m = clean.match(new RegExp(`^${base}/pages/([^/]+)$`));
      if (method === "GET" && m)
        return { status: 200, body: service.getPage(a, dec(m[1])) };
      const known = clean.startsWith(base)
        || clean.startsWith("/api/admin/platform/legal-pages");
      const code = known ? "VALIDATION" : "NOT_FOUND";
      return { status: known ? 405 : 404,
        body: { error: { code, messages: errorMessages(code) },
          screen: legalPagesErrorScreen(code, locale) } };
    } catch (e) {
      const code = e.code ?? "INTERNAL";
      const details = e.details ? { details: e.details } : {};
      return { status: e.status ?? 500,
        body: { error: { code, messages: errorMessages(code), ...details },
          screen: legalPagesErrorScreen(code, locale) } };
    }
  };
}
