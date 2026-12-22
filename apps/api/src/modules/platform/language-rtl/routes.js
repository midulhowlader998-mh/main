// ধাপ ৭৭৩ পথ-কারখানা: যৌথ সার্ভারে যুক্ত করা সমন্বয়কারীর কাজ।
// খণ্ডের API (GET /api/i18n/locales, PUT /api/me/language) এই
// নাম-স্থানের নিচে বসে, যাতে দ্বিভাষিক বিষয়ের পথের সঙ্গে
// সংঘর্ষ না হয়। ভাড়াটে/অভিনেতা/ভূমিকা হোস্ট অধিবেশন থেকে।
import { errorMessages } from "./errors.js";
import { languageRtlScreen, languageRtlErrorScreen } from "./screen.js";
const dec = (v) => { try { return decodeURIComponent(v); } catch { return v; } };
export const LANGUAGE_RTL_ROUTES = Object.freeze([
  "GET /api/platform/language-rtl/locales",
  "GET /api/platform/language-rtl/locales/:code",
  "POST /api/platform/language-rtl/locales/:code/status",
  "GET /api/platform/language-rtl/locales/:code/preview",
  "GET /api/platform/language-rtl/resolve",
  "POST /api/platform/language-rtl/translations",
  "POST /api/platform/language-rtl/translations/review",
  "POST /api/platform/language-rtl/translations/withdraw",
  "GET /api/platform/language-rtl/tenant-preference",
  "PUT /api/platform/language-rtl/tenant-preference",
  "POST /api/platform/language-rtl/tenant-preference/reset",
  "GET /api/platform/language-rtl/me/language",
  "PUT /api/platform/language-rtl/me/language",
  "POST /api/platform/language-rtl/me/language/reset",
  "GET /api/platform/language-rtl/screen",
  "GET /api/admin/platform/language-rtl/audit",
  "GET /api/admin/platform/language-rtl/stats",
]);
export function createLanguageRtlRoutes(service) {
  return async function handle(
    { method, path, actor = {}, body = {}, query = {} } = {}) {
    const locale = query.locale === "en" ? "en" : "bn";
    const clean = String(path ?? "").split("?")[0];
    const a = { tenantId: actor.tenantId ?? null,
      actorId: actor.actorId ?? null, role: actor.role ?? "member" };
    try {
      const base = "/api/platform/language-rtl";
      if (method === "GET" && clean === `${base}/locales`)
        return { status: 200, body: service.listLocales(a) };
      if (method === "GET" && clean === `${base}/resolve`)
        return { status: 200, body: service.resolveText(a, {
          locale: query.forLocale, key: query.key,
          preview: query.preview === "true" }) };
      if (method === "POST" && clean === `${base}/translations`)
        return { status: 201, body: service.submitTranslation(a, body) };
      if (method === "POST" && clean === `${base}/translations/review`)
        return { status: 200, body: service.reviewTranslation(a, body) };
      if (method === "POST" && clean === `${base}/translations/withdraw`)
        return { status: 200, body: service.withdrawTranslation(a, body) };
      if (method === "GET" && clean === `${base}/tenant-preference`)
        return { status: 200, body: service.getTenantPreference(a) };
      if (method === "PUT" && clean === `${base}/tenant-preference`)
        return { status: 200, body: service.setTenantPreference(a, body) };
      if (method === "POST"
        && clean === `${base}/tenant-preference/reset`)
        return { status: 200, body: service.resetTenantPreference(a, body) };
      if (method === "GET" && clean === `${base}/me/language`)
        return { status: 200, body: service.resolvePreference(a, {
          explicitLocale: query.explicitLocale ?? null }) };
      if (method === "PUT" && clean === `${base}/me/language`)
        return { status: 200, body: service.setUserPreference(a, body) };
      if (method === "POST" && clean === `${base}/me/language/reset`)
        return { status: 200, body: service.resetUserPreference(a, body) };
      if (method === "GET" && clean === `${base}/screen`)
        return { status: 200, body: { screen: languageRtlScreen(
          service.screenData(a, query.previewLocale ?? null), locale) } };
      if (method === "GET"
        && clean === "/api/admin/platform/language-rtl/audit")
        return { status: 200, body: service.auditTrail(a) };
      if (method === "GET"
        && clean === "/api/admin/platform/language-rtl/stats")
        return { status: 200, body: service.stats(a) };
      let m = clean.match(new RegExp(
        `^${base}/locales/([^/]+)/(status|preview)$`));
      if (m && method === "POST" && m[2] === "status")
        return { status: 200,
          body: service.setLocaleStatus(a, dec(m[1]), body) };
      if (m && method === "GET" && m[2] === "preview")
        return { status: 200,
          body: service.previewDirection(a, dec(m[1])) };
      m = clean.match(new RegExp(`^${base}/locales/([^/]+)$`));
      if (method === "GET" && m)
        return { status: 200, body: service.getLocale(a, dec(m[1])) };
      const known = clean.startsWith(base)
        || clean.startsWith("/api/admin/platform/language-rtl");
      const code = known ? "VALIDATION" : "NOT_FOUND";
      return { status: known ? 405 : 404,
        body: { error: { code, messages: errorMessages(code) },
          screen: languageRtlErrorScreen(code, locale) } };
    } catch (e) {
      const code = e.code ?? "INTERNAL";
      const details = e.details ? { details: e.details } : {};
      return { status: e.status ?? 500,
        body: { error: { code, messages: errorMessages(code), ...details },
          screen: languageRtlErrorScreen(code, locale) } };
    }
  };
}
