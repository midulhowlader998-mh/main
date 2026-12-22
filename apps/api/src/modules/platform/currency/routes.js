// ধাপ ৭৭৮ পথ-কারখানা: যৌথ সার্ভারে যুক্ত করা সমন্বয়কারীর কাজ।
// ভাড়াটে/অভিনেতা/ভূমিকা হোস্ট অধিবেশন থেকে; দেহ থেকে কখনো নয়।
import { errorMessages } from "./errors.js";
import { currencyScreen, currencyErrorScreen } from "./screen.js";
export const CURRENCY_ROUTES = Object.freeze([
  "GET /api/platform/currency/summary",
  "GET /api/platform/currency/registry",
  "GET /api/platform/currency/settings",
  "PUT /api/platform/currency/settings",
  "POST /api/platform/currency/format",
  "POST /api/platform/currency/parse",
  "POST /api/platform/currency/calculate",
  "GET /api/platform/currency/rate",
  "POST /api/platform/currency/convert",
  "GET /api/admin/platform/currency/quotes",
  "GET /api/admin/platform/currency/audit",
  "GET /api/admin/platform/currency/stats",
]);
export function createCurrencyRoutes(service) {
  return async function handle({ method, path, actor = {}, body = {}, query = {} } = {}) {
    const locale = query.locale === "en" ? "en" : "bn";
    const clean = String(path ?? "").split("?")[0];
    const a = { tenantId: actor.tenantId ?? null, actorId: actor.actorId ?? null,
      role: actor.role ?? "visitor" };
    try {
      if (method === "GET" && clean === "/api/platform/currency/summary") {
        const summary = service.summary(a);
        return { status: 200, body: { ...summary,
          screen: currencyScreen({ summary }, locale) } };
      }
      if (method === "GET" && clean === "/api/platform/currency/registry")
        return { status: 200, body: service.registry(a) };
      if (method === "GET" && clean === "/api/platform/currency/settings")
        return { status: 200, body: service.getSettings(a) };
      if (method === "PUT" && clean === "/api/platform/currency/settings")
        return { status: 200, body: service.updateSettings(a, body) };
      if (method === "POST" && clean === "/api/platform/currency/format")
        return { status: 200, body: service.format(a, body) };
      if (method === "POST" && clean === "/api/platform/currency/parse")
        return { status: 200, body: service.parse(a, body) };
      if (method === "POST" && clean === "/api/platform/currency/calculate")
        return { status: 200, body: service.calculate(a, body) };
      if (method === "GET" && clean === "/api/platform/currency/rate")
        return { status: 200, body: await service.rate(a, query) };
      if (method === "POST" && clean === "/api/platform/currency/convert") {
        const quote = await service.convert(a, body);
        const summary = service.summary(a);
        return { status: 201, body: { ...quote,
          screen: currencyScreen({ summary, quote }, locale) } };
      }
      if (method === "GET" && clean === "/api/admin/platform/currency/quotes")
        return { status: 200, body: service.listQuotes(a) };
      if (method === "GET" && clean === "/api/admin/platform/currency/audit")
        return { status: 200, body: service.auditTrail(a) };
      if (method === "GET" && clean === "/api/admin/platform/currency/stats")
        return { status: 200, body: service.stats(a) };
      const known = clean.startsWith("/api/platform/currency")
        || clean.startsWith("/api/admin/platform/currency");
      const code = known ? "VALIDATION" : "NOT_FOUND";
      return { status: known ? 405 : 404,
        body: { error: { code, messages: errorMessages(code) },
          screen: currencyErrorScreen(code, locale) } };
    } catch (e) {
      const code = e.code ?? "INTERNAL";
      return { status: e.status ?? 500,
        body: { error: { code, messages: errorMessages(code) },
          screen: currencyErrorScreen(code, locale) } };
    }
  };
}
