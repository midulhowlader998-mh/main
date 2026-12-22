// ধাপ ৭৮৩ পথ-কারখানা: যৌথ সার্ভারে যুক্ত করা সমন্বয়কারীর কাজ।
// ভাড়াটে/অভিনেতা/ভূমিকা হোস্ট অধিবেশন থেকে; দেহ থেকে কখনো নয়।
import { errorMessages } from "./errors.js";
import { countryPaymentsScreen, countryPaymentsErrorScreen }
  from "./screen.js";
export const COUNTRY_PAYMENTS_ROUTES = Object.freeze([
  "GET /api/platform/country-payments/methods",
  "GET /api/platform/country-payments/methods/:country/:methodKey",
  "PUT /api/admin/platform/country-payments/methods/:country/:methodKey",
  "POST /api/platform/country-payments/availability",
  "POST /api/platform/country-payments/initiate",
  "GET /api/platform/country-payments/attempts",
  "GET /api/platform/country-payments/attempts/:attemptRef",
  "GET /api/platform/country-payments/summary",
  "GET /api/admin/platform/country-payments/audit",
  "GET /api/admin/platform/country-payments/stats",
]);
export function createCountryPaymentsRoutes(service) {
  return async function handle({ method, path, actor = {}, body = {},
    query = {} } = {}) {
    const locale = query.locale === "en" ? "en" : "bn";
    const clean = String(path ?? "").split("?")[0];
    const a = { tenantId: actor.tenantId ?? null,
      actorId: actor.actorId ?? null, role: actor.role ?? "visitor" };
    const screenOf = (result) => {
      const list = service.listMethods(a, query.country
        ? { country: query.country } : {});
      const attempts = service.listAttempts(a);
      return countryPaymentsScreen({ methods: list.methods,
        attempts: result.attempts ?? attempts.attempts,
        providerBound: list.providerBound,
        licenceBound: list.licenceBound }, locale);
    };
    try {
      if (method === "GET"
        && clean === "/api/platform/country-payments/methods") {
        const result = service.listMethods(a, query);
        return { status: 200,
          body: { ...result, screen: screenOf(result) } };
      }
      if (method === "POST"
        && clean === "/api/platform/country-payments/availability")
        return { status: 200,
          body: await service.evaluateAvailability(a, body) };
      if (method === "POST"
        && clean === "/api/platform/country-payments/initiate") {
        const result = await service.initiate(a, body);
        return { status: result.attempt.state === "unavailable"
          ? 503 : 200, body: result };
      }
      if (method === "GET"
        && clean === "/api/platform/country-payments/attempts") {
        const result = service.listAttempts(a, query);
        return { status: 200,
          body: { ...result, screen: screenOf(result) } };
      }
      if (method === "GET"
        && clean === "/api/platform/country-payments/summary") {
        const result = service.summary(a);
        return { status: 200,
          body: { ...result, screen: screenOf({}) } };
      }
      if (method === "GET"
        && clean === "/api/admin/platform/country-payments/audit")
        return { status: 200, body: service.auditTrail(a) };
      if (method === "GET"
        && clean === "/api/admin/platform/country-payments/stats")
        return { status: 200, body: service.stats(a) };
      let m = clean.match(new RegExp(
        "^/api/admin/platform/country-payments/methods/([^/]+)/([^/]+)$"));
      if (method === "PUT" && m) {
        const result = await service.upsertConfig(a,
          decodeURIComponent(m[1]), decodeURIComponent(m[2]), body);
        return { status: result.created ? 201 : 200, body: result };
      }
      m = clean.match(new RegExp(
        "^/api/platform/country-payments/methods/([^/]+)/([^/]+)$"));
      if (method === "GET" && m)
        return { status: 200, body: service.configDetail(a,
          decodeURIComponent(m[1]), decodeURIComponent(m[2])) };
      m = clean.match(
        /^\/api\/platform\/country-payments\/attempts\/([^/]+)$/);
      if (method === "GET" && m)
        return { status: 200, body: service.attemptDetail(a,
          decodeURIComponent(m[1])) };
      const known = clean.startsWith("/api/platform/country-payments")
        || clean.startsWith("/api/admin/platform/country-payments");
      const code = known ? "VALIDATION" : "NOT_FOUND";
      return { status: known ? 405 : 404,
        body: { error: { code, messages: errorMessages(code) },
          screen: countryPaymentsErrorScreen(code, locale) } };
    } catch (e) {
      const code = e.code ?? "INTERNAL";
      return { status: e.status ?? 500,
        body: { error: { code, messages: errorMessages(code),
          ...(e.details ? { details: e.details } : {}) },
          screen: countryPaymentsErrorScreen(code, locale) } };
    }
  };
}
