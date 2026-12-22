// ধাপ ৬৫৩ পথ-কারখানা: যৌথ সার্ভারে যুক্ত করা সমন্বয়কারীর কাজ।
// ভাড়াটে/অভিনেতা/ভূমিকা/বয়স-ব্যান্ড হোস্ট অধিবেশন থেকে; দেহ থেকে
// কখনো নয়। ঠিকানায় শুধু স্লাগ, কাঁচা পরিচয়-সংখ্যা নয়।
import { errorMessages } from "./errors.js";
import { automationMarketScreen, automationDetailScreen,
  automationConsentScreen, automationMarketErrorScreen } from "./screen.js";
export const AUTOMATION_MARKET_ROUTES = Object.freeze([
  "GET /api/developer/automation-market",
  "GET /api/developer/automation-market/categories",
  "GET /api/developer/automation-market/developers/:developerSlug",
  "GET /api/developer/automation-market/private",
  "GET /api/developer/automation-market/private/:slug",
  "GET /api/developer/automation-market/my-reports",
  "GET /api/developer/automation-market/my-installs",
  "GET /api/developer/automation-market/my-runs",
  "GET /api/developer/automation-market/:slug",
  "GET /api/developer/automation-market/:slug/reviews",
  "POST /api/developer/automation-market/:slug/reviews",
  "POST /api/developer/automation-market/:slug/report",
  "GET /api/developer/automation-market/:slug/install",
  "POST /api/developer/automation-market/:slug/install",
  "POST /api/developer/automation-market/:slug/pause",
  "POST /api/developer/automation-market/:slug/resume",
  "POST /api/developer/automation-market/:slug/uninstall",
  "POST /api/developer/automation-market/:slug/run",
  "POST /api/admin/developer/automation-market/sync",
  "POST /api/admin/developer/automation-market/:slug/withdraw",
  "POST /api/admin/developer/automation-market/:slug/reviews/:reviewRef/hide",
  "GET /api/admin/developer/automation-market/reports",
  "POST /api/admin/developer/automation-market/reports/:reportRef/resolve",
  "GET /api/admin/developer/automation-market/audit",
  "GET /api/admin/developer/automation-market/stats",
]);
export function createAutomationMarketRoutes(service) {
  return async function handle({ method, path, actor = {}, body = {}, query = {} } = {}) {
    const locale = query.locale === "en" ? "en" : "bn";
    const clean = String(path ?? "").split("?")[0];
    const a = { tenantId: actor.tenantId ?? null, actorId: actor.actorId ?? null,
      role: actor.role ?? "visitor", developerSlug: actor.developerSlug ?? null,
      ageBand: actor.ageBand ?? "unknown" };
    try {
      if (method === "GET" && clean === "/api/developer/automation-market") {
        const result = await service.listListings(a, query);
        const searched = Boolean(query.q || query.category || query.tag
          || query.price || query.ageRating || query.permission
          || query.trigger || query.action);
        return { status: 200, body: { ...result,
          screen: automationMarketScreen({ listings: result.listings,
            facets: result.facets, total: result.total, searched }, locale) } };
      }
      if (method === "GET" && clean === "/api/developer/automation-market/categories")
        return { status: 200, body: service.categories(a) };
      if (method === "GET" && clean === "/api/developer/automation-market/private")
        return { status: 200, body: service.listPrivate(a) };
      if (method === "GET" && clean === "/api/developer/automation-market/my-reports")
        return { status: 200, body: service.myReports(a) };
      if (method === "GET" && clean === "/api/developer/automation-market/my-installs")
        return { status: 200, body: service.myInstalls(a) };
      if (method === "GET" && clean === "/api/developer/automation-market/my-runs")
        return { status: 200, body: service.myRuns(a) };
      if (method === "POST" && clean === "/api/admin/developer/automation-market/sync")
        return { status: 200, body: service.syncListing(a, body) };
      if (method === "GET" && clean === "/api/admin/developer/automation-market/reports")
        return { status: 200, body: service.listReports(a) };
      if (method === "GET" && clean === "/api/admin/developer/automation-market/audit")
        return { status: 200, body: service.auditTrail(a) };
      if (method === "GET" && clean === "/api/admin/developer/automation-market/stats")
        return { status: 200, body: service.stats(a) };
      let m = clean.match(/^\/api\/developer\/automation-market\/developers\/([^/]+)$/);
      if (method === "GET" && m)
        return { status: 200,
          body: await service.developerProfile(a, decodeURIComponent(m[1])) };
      m = clean.match(/^\/api\/developer\/automation-market\/private\/([^/]+)$/);
      if (method === "GET" && m)
        return { status: 200, body: service.getPrivate(a, decodeURIComponent(m[1])) };
      m = clean.match(/^\/api\/admin\/developer\/automation-market\/reports\/([^/]+)\/resolve$/);
      if (method === "POST" && m)
        return { status: 200,
          body: service.resolveReport(a, decodeURIComponent(m[1]), body) };
      m = clean.match(/^\/api\/admin\/developer\/automation-market\/([^/]+)\/withdraw$/);
      if (method === "POST" && m)
        return { status: 200,
          body: service.withdrawListing(a, decodeURIComponent(m[1]), body?.reason) };
      m = clean.match(/^\/api\/admin\/developer\/automation-market\/([^/]+)\/reviews\/([^/]+)\/hide$/);
      if (method === "POST" && m)
        return { status: 200, body: service.hideReview(a, decodeURIComponent(m[1]),
          decodeURIComponent(m[2]), body?.hidden !== false) };
      m = clean.match(/^\/api\/developer\/automation-market\/([^/]+)\/reviews$/);
      if (method === "GET" && m)
        return { status: 200, body: service.listReviews(a, decodeURIComponent(m[1])) };
      if (method === "POST" && m)
        return { status: 201,
          body: await service.submitReview(a, decodeURIComponent(m[1]), body) };
      m = clean.match(/^\/api\/developer\/automation-market\/([^/]+)\/report$/);
      if (method === "POST" && m)
        return { status: 201,
          body: service.reportListing(a, decodeURIComponent(m[1]), body) };
      m = clean.match(/^\/api\/developer\/automation-market\/([^/]+)\/install$/);
      if (method === "GET" && m) {
        const summary = await service.consentSummary(a, decodeURIComponent(m[1]));
        return { status: 200, body: { summary,
          screen: automationConsentScreen(summary, locale) } };
      }
      if (method === "POST" && m)
        return { status: 201,
          body: await service.install(a, decodeURIComponent(m[1]), body) };
      m = clean.match(/^\/api\/developer\/automation-market\/([^/]+)\/(pause|resume|uninstall|run)$/);
      if (method === "POST" && m) {
        const slug = decodeURIComponent(m[1]);
        if (m[2] === "pause")
          return { status: 200, body: service.setInstallState(a, slug, "paused") };
        if (m[2] === "resume")
          return { status: 200, body: service.setInstallState(a, slug, "active") };
        if (m[2] === "uninstall")
          return { status: 200, body: service.uninstall(a, slug) };
        return { status: 201, body: await service.run(a, slug, body) };
      }
      m = clean.match(/^\/api\/developer\/automation-market\/([^/]+)$/);
      if (method === "GET" && m) {
        const listing = await service.getListing(a, decodeURIComponent(m[1]));
        return { status: 200, body: { listing,
          screen: automationDetailScreen(listing, locale) } };
      }
      const known = clean.startsWith("/api/developer/automation-market")
        || clean.startsWith("/api/admin/developer/automation-market");
      const code = known ? "VALIDATION" : "NOT_FOUND";
      return { status: known ? 405 : 404,
        body: { error: { code, messages: errorMessages(code) },
          screen: automationMarketErrorScreen(code, locale) } };
    } catch (e) {
      const code = e.code ?? "INTERNAL";
      return { status: e.status ?? 500,
        body: { error: { code, messages: errorMessages(code) },
          screen: automationMarketErrorScreen(code, locale) } };
    }
  };
}
