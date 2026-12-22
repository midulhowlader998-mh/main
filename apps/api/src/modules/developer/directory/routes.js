// ধাপ ৫৮৩ পথ-কারখানা: যৌথ সার্ভারে যুক্ত করা সমন্বয়কারীর কাজ।
// ভাড়াটে/অভিনেতা/ভূমিকা হোস্ট অধিবেশন থেকে; দেহ থেকে কখনো নয়।
// ঠিকানায় শুধু স্লাগ, কাঁচা পরিচয়-সংখ্যা নয়।
import { errorMessages } from "./errors.js";
import { directoryScreen, directoryDetailScreen, directoryErrorScreen } from "./screen.js";
export const DIRECTORY_ROUTES = Object.freeze([
  "GET /api/developer/directory",
  "GET /api/developer/directory/categories",
  "GET /api/developer/directory/developers/:developerSlug",
  "GET /api/developer/directory/private",
  "GET /api/developer/directory/private/:slug",
  "GET /api/developer/directory/my-reports",
  "GET /api/developer/directory/:slug",
  "GET /api/developer/directory/:slug/reviews",
  "POST /api/developer/directory/:slug/report",
  "POST /api/developer/directory/:slug/reviews",
  "POST /api/admin/developer/directory/sync",
  "POST /api/admin/developer/directory/:slug/withdraw",
  "POST /api/admin/developer/directory/:slug/reviews/:reviewRef/hide",
  "GET /api/admin/developer/directory/reports",
  "POST /api/admin/developer/directory/reports/:reportRef/resolve",
  "GET /api/admin/developer/directory/audit",
  "GET /api/admin/developer/directory/stats",
]);
export function createDirectoryRoutes(service) {
  return async function handle({ method, path, actor = {}, body = {}, query = {} } = {}) {
    const locale = query.locale === "en" ? "en" : "bn";
    const clean = String(path ?? "").split("?")[0];
    const a = { tenantId: actor.tenantId ?? null, actorId: actor.actorId ?? null,
      role: actor.role ?? "visitor", developerSlug: actor.developerSlug ?? null };
    try {
      if (method === "GET" && clean === "/api/developer/directory") {
        const result = await service.listListings(a, query);
        const searched = Boolean(query.q || query.kind || query.category
          || query.tag || query.price);
        return { status: 200, body: { ...result,
          screen: directoryScreen({ listings: result.listings,
            facets: result.facets, total: result.total, searched }, locale) } };
      }
      if (method === "GET" && clean === "/api/developer/directory/categories")
        return { status: 200, body: service.categories() };
      if (method === "GET" && clean === "/api/developer/directory/private")
        return { status: 200, body: service.listPrivate(a) };
      if (method === "GET" && clean === "/api/developer/directory/my-reports")
        return { status: 200, body: service.myReports(a) };
      if (method === "POST" && clean === "/api/admin/developer/directory/sync")
        return { status: 200, body: service.syncListing(a, body) };
      if (method === "GET" && clean === "/api/admin/developer/directory/reports")
        return { status: 200, body: service.listReports(a) };
      if (method === "GET" && clean === "/api/admin/developer/directory/audit")
        return { status: 200, body: service.auditTrail(a) };
      if (method === "GET" && clean === "/api/admin/developer/directory/stats")
        return { status: 200, body: service.stats(a) };
      let m = clean.match(/^\/api\/developer\/directory\/developers\/([^/]+)$/);
      if (method === "GET" && m)
        return { status: 200, body: await service.developerProfile(a, decodeURIComponent(m[1])) };
      m = clean.match(/^\/api\/developer\/directory\/private\/([^/]+)$/);
      if (method === "GET" && m)
        return { status: 200, body: service.getPrivate(a, decodeURIComponent(m[1])) };
      m = clean.match(/^\/api\/admin\/developer\/directory\/reports\/([^/]+)\/resolve$/);
      if (method === "POST" && m)
        return { status: 200, body: service.resolveReport(a, decodeURIComponent(m[1]), body) };
      m = clean.match(/^\/api\/admin\/developer\/directory\/([^/]+)\/withdraw$/);
      if (method === "POST" && m)
        return { status: 200, body: service.withdrawListing(a, decodeURIComponent(m[1]), body?.reason) };
      m = clean.match(/^\/api\/admin\/developer\/directory\/([^/]+)\/reviews\/([^/]+)\/hide$/);
      if (method === "POST" && m)
        return { status: 200, body: service.hideReview(a, decodeURIComponent(m[1]),
          decodeURIComponent(m[2]), body?.hidden !== false) };
      m = clean.match(/^\/api\/developer\/directory\/([^/]+)\/reviews$/);
      if (method === "GET" && m)
        return { status: 200, body: service.listReviews(decodeURIComponent(m[1])) };
      if (method === "POST" && m)
        return { status: 201, body: await service.submitReview(a, decodeURIComponent(m[1]), body) };
      m = clean.match(/^\/api\/developer\/directory\/([^/]+)\/report$/);
      if (method === "POST" && m)
        return { status: 201, body: service.reportListing(a, decodeURIComponent(m[1]), body) };
      m = clean.match(/^\/api\/developer\/directory\/([^/]+)$/);
      if (method === "GET" && m) {
        const listing = await service.getListing(a, decodeURIComponent(m[1]));
        return { status: 200, body: { listing,
          screen: directoryDetailScreen(listing, locale) } };
      }
      const known = clean.startsWith("/api/developer/directory")
        || clean.startsWith("/api/admin/developer/directory");
      const code = known ? "VALIDATION" : "NOT_FOUND";
      return { status: known ? 405 : 404,
        body: { error: { code, messages: errorMessages(code) },
          screen: directoryErrorScreen(code, locale) } };
    } catch (e) {
      const code = e.code ?? "INTERNAL";
      return { status: e.status ?? 500,
        body: { error: { code, messages: errorMessages(code) },
          screen: directoryErrorScreen(code, locale) } };
    }
  };
}
