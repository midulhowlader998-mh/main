// ধাপ ৬১৩ পথ-কারখানা: যৌথ সার্ভারে যুক্ত করা সমন্বয়কারীর কাজ।
// ভাড়াটে/অভিনেতা/ভূমিকা/বয়স-শ্রেণি হোস্ট অধিবেশন থেকে; দেহ থেকে
// কখনো নয়। ঠিকানায় শুধু স্লাগ, কাঁচা পরিচয়-সংখ্যা নয়।
import { errorMessages } from "./errors.js";
import { miniAppMarketScreen, miniAppDetailScreen, miniAppConsentScreen,
  miniAppMarketErrorScreen } from "./screen.js";
export const MINI_APP_MARKET_ROUTES = Object.freeze([
  "GET /api/developer/mini-app-market",
  "GET /api/developer/mini-app-market/categories",
  "GET /api/developer/mini-app-market/developers/:developerSlug",
  "GET /api/developer/mini-app-market/private",
  "GET /api/developer/mini-app-market/private/:slug",
  "GET /api/developer/mini-app-market/my-reports",
  "GET /api/developer/mini-app-market/my-installs",
  "GET /api/developer/mini-app-market/:slug",
  "GET /api/developer/mini-app-market/:slug/reviews",
  "POST /api/developer/mini-app-market/:slug/reviews",
  "POST /api/developer/mini-app-market/:slug/report",
  "GET /api/developer/mini-app-market/:slug/install",
  "POST /api/developer/mini-app-market/:slug/install",
  "POST /api/admin/developer/mini-app-market/sync",
  "POST /api/admin/developer/mini-app-market/:slug/withdraw",
  "POST /api/admin/developer/mini-app-market/:slug/reviews/:reviewRef/hide",
  "GET /api/admin/developer/mini-app-market/reports",
  "POST /api/admin/developer/mini-app-market/reports/:reportRef/resolve",
  "GET /api/admin/developer/mini-app-market/audit",
  "GET /api/admin/developer/mini-app-market/stats",
]);
export function createMiniAppMarketRoutes(service) {
  return async function handle({ method, path, actor = {}, body = {}, query = {} } = {}) {
    const locale = query.locale === "en" ? "en" : "bn";
    const clean = String(path ?? "").split("?")[0];
    const a = { tenantId: actor.tenantId ?? null, actorId: actor.actorId ?? null,
      role: actor.role ?? "visitor", developerSlug: actor.developerSlug ?? null,
      ageBand: actor.ageBand ?? "unknown" };
    try {
      if (method === "GET" && clean === "/api/developer/mini-app-market") {
        const result = await service.listListings(a, query);
        const searched = Boolean(query.q || query.category || query.tag
          || query.price || query.ageRating || query.permission);
        return { status: 200, body: { ...result,
          screen: miniAppMarketScreen({ listings: result.listings,
            facets: result.facets, total: result.total, searched }, locale) } };
      }
      if (method === "GET" && clean === "/api/developer/mini-app-market/categories")
        return { status: 200, body: service.categories(a) };
      if (method === "GET" && clean === "/api/developer/mini-app-market/private")
        return { status: 200, body: service.listPrivate(a) };
      if (method === "GET" && clean === "/api/developer/mini-app-market/my-reports")
        return { status: 200, body: service.myReports(a) };
      if (method === "GET" && clean === "/api/developer/mini-app-market/my-installs")
        return { status: 200, body: service.myInstalls(a) };
      if (method === "POST" && clean === "/api/admin/developer/mini-app-market/sync")
        return { status: 200, body: service.syncListing(a, body) };
      if (method === "GET" && clean === "/api/admin/developer/mini-app-market/reports")
        return { status: 200, body: service.listReports(a) };
      if (method === "GET" && clean === "/api/admin/developer/mini-app-market/audit")
        return { status: 200, body: service.auditTrail(a) };
      if (method === "GET" && clean === "/api/admin/developer/mini-app-market/stats")
        return { status: 200, body: service.stats(a) };
      let m = clean.match(/^\/api\/developer\/mini-app-market\/developers\/([^/]+)$/);
      if (method === "GET" && m)
        return { status: 200,
          body: await service.developerProfile(a, decodeURIComponent(m[1])) };
      m = clean.match(/^\/api\/developer\/mini-app-market\/private\/([^/]+)$/);
      if (method === "GET" && m)
        return { status: 200, body: service.getPrivate(a, decodeURIComponent(m[1])) };
      m = clean.match(/^\/api\/admin\/developer\/mini-app-market\/reports\/([^/]+)\/resolve$/);
      if (method === "POST" && m)
        return { status: 200,
          body: service.resolveReport(a, decodeURIComponent(m[1]), body) };
      m = clean.match(/^\/api\/admin\/developer\/mini-app-market\/([^/]+)\/withdraw$/);
      if (method === "POST" && m)
        return { status: 200,
          body: service.withdrawListing(a, decodeURIComponent(m[1]), body?.reason) };
      m = clean.match(/^\/api\/admin\/developer\/mini-app-market\/([^/]+)\/reviews\/([^/]+)\/hide$/);
      if (method === "POST" && m)
        return { status: 200, body: service.hideReview(a, decodeURIComponent(m[1]),
          decodeURIComponent(m[2]), body?.hidden !== false) };
      m = clean.match(/^\/api\/developer\/mini-app-market\/([^/]+)\/reviews$/);
      if (method === "GET" && m)
        return { status: 200, body: service.listReviews(a, decodeURIComponent(m[1])) };
      if (method === "POST" && m)
        return { status: 201,
          body: await service.submitReview(a, decodeURIComponent(m[1]), body) };
      m = clean.match(/^\/api\/developer\/mini-app-market\/([^/]+)\/report$/);
      if (method === "POST" && m)
        return { status: 201,
          body: service.reportListing(a, decodeURIComponent(m[1]), body) };
      m = clean.match(/^\/api\/developer\/mini-app-market\/([^/]+)\/install$/);
      if (method === "GET" && m) {
        const summary = await service.consentSummary(a, decodeURIComponent(m[1]));
        return { status: 200, body: { summary,
          screen: miniAppConsentScreen(summary, locale) } };
      }
      if (method === "POST" && m)
        return { status: 201,
          body: await service.install(a, decodeURIComponent(m[1]), body) };
      m = clean.match(/^\/api\/developer\/mini-app-market\/([^/]+)$/);
      if (method === "GET" && m) {
        const listing = await service.getListing(a, decodeURIComponent(m[1]));
        return { status: 200, body: { listing,
          screen: miniAppDetailScreen(listing, locale) } };
      }
      const known = clean.startsWith("/api/developer/mini-app-market")
        || clean.startsWith("/api/admin/developer/mini-app-market");
      const code = known ? "VALIDATION" : "NOT_FOUND";
      return { status: known ? 405 : 404,
        body: { error: { code, messages: errorMessages(code) },
          screen: miniAppMarketErrorScreen(code, locale) } };
    } catch (e) {
      const code = e.code ?? "INTERNAL";
      return { status: e.status ?? 500,
        body: { error: { code, messages: errorMessages(code) },
          screen: miniAppMarketErrorScreen(code, locale) } };
    }
  };
}
