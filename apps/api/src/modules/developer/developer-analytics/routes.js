// ধাপ ৬৬৮ পথ-কারখানা: যৌথ সার্ভারে যুক্ত করা সমন্বয়কারীর কাজ।
// ভাড়াটে/অভিনেতা/ভূমিকা হোস্ট অধিবেশন থেকে; দেহ বা জিজ্ঞাসা
// থেকে কখনো নয়। ঠিকানায় শুধু অ্যাপের স্লাগ, কাঁচা পরিচয় নয়।
import { errorMessages } from "./errors.js";
import { analyticsScreen, analyticsErrorScreen } from "./screen.js";
export const DEVELOPER_ANALYTICS_ROUTES = Object.freeze([
  "GET /api/developer/analytics/overview",
  "GET /api/developer/analytics/apps",
  "GET /api/developer/analytics/apps/:appSlug",
  "GET /api/developer/analytics/breakdown",
  "GET /api/developer/analytics/export",
  "POST /api/developer/analytics/sync/:source",
  "POST /api/system/developer/analytics/events",
  "GET /api/admin/developer/analytics/audit",
  "GET /api/admin/developer/analytics/stats",
]);
const safeDecode = (v) => { try { return decodeURIComponent(v); }
  catch { return ""; } };
export function createDeveloperAnalyticsRoutes(service) {
  return async function handle({ method, path, actor = {}, body = {},
    query = {} } = {}) {
    const locale = query.locale === "en" ? "en" : "bn";
    const clean = String(path ?? "").split("?")[0];
    const a = { tenantId: actor.tenantId ?? null,
      actorId: actor.actorId ?? null, role: actor.role ?? null };
    const { locale: _locale, ...q } = query;
    try {
      if (method === "GET" && clean === "/api/developer/analytics/overview") {
        const result = service.overview(a, q);
        return { status: 200, body: { ...result,
          screen: analyticsScreen(result, locale) } };
      }
      if (method === "GET" && clean === "/api/developer/analytics/apps")
        return { status: 200, body: service.listApps(a) };
      if (method === "GET" && clean === "/api/developer/analytics/breakdown")
        return { status: 200, body: service.breakdown(a, q) };
      if (method === "GET" && clean === "/api/developer/analytics/export")
        return { status: 200, body: service.exportSummary(a, q) };
      if (method === "POST"
        && clean === "/api/system/developer/analytics/events")
        return { status: 201, body: service.recordEvent(a, body) };
      if (method === "GET" && clean === "/api/admin/developer/analytics/audit")
        return { status: 200, body: service.auditTrail(a) };
      if (method === "GET" && clean === "/api/admin/developer/analytics/stats")
        return { status: 200, body: service.stats(a) };
      let m = clean.match(/^\/api\/developer\/analytics\/sync\/([^/]+)$/);
      if (method === "POST" && m) {
        // সমন্বয়ের দেহে মোট/পরিচয় পাঠানো যায় না; দেহ খালি থাকবে।
        if (body && Object.keys(body).length)
          return { status: 400, body: { error: { code: "FORBIDDEN_FIELD",
            messages: errorMessages("FORBIDDEN_FIELD") },
            screen: analyticsErrorScreen("FORBIDDEN_FIELD", locale) } };
        return { status: 200,
          body: await service.syncSource(a, safeDecode(m[1]), q) };
      }
      m = clean.match(/^\/api\/developer\/analytics\/apps\/([^/]+)$/);
      if (method === "GET" && m) {
        const result = service.appOverview(a,
          safeDecode(m[1]), q);
        return { status: 200, body: { ...result,
          screen: analyticsScreen(result, locale) } };
      }
      const known = clean.startsWith("/api/developer/analytics")
        || clean.startsWith("/api/admin/developer/analytics")
        || clean.startsWith("/api/system/developer/analytics");
      const code = known ? "VALIDATION" : "NOT_FOUND";
      return { status: known ? 405 : 404,
        body: { error: { code, messages: errorMessages(code) },
          screen: analyticsErrorScreen(code, locale) } };
    } catch (e) {
      const code = e.code ?? "INTERNAL";
      return { status: e.status ?? 500,
        body: { error: { code, messages: errorMessages(code) },
          screen: analyticsErrorScreen(code, locale) } };
    }
  };
}
