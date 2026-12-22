// ধাপ ৮০৭–৮০৮ পথ-কারখানা: যৌথ সার্ভারে যুক্ত করা সমন্বয়কারীর কাজ
// (unwired)। ভাড়াটে/অভিনেতা/ভূমিকা/প্রাপ্তবয়স্ক-প্রমাণ হোস্ট
// অধিবেশন (tenant membership) থেকে; দেহ থেকে কখনো নয়।
import { errorMessages } from "./errors.js";
import { pricingTestScreen, pricingTestBuyerScreen,
  pricingTestErrorScreen } from "./screen.js";
export const PRICING_TEST_ROUTES = Object.freeze([
  "GET /api/platform/pricing-test/summary",
  "POST /api/platform/pricing-test/experiments",
  "GET /api/platform/pricing-test/experiments",
  "GET /api/platform/pricing-test/experiments/:ref",
  "POST /api/platform/pricing-test/experiments/:ref/start",
  "POST /api/platform/pricing-test/experiments/:ref/withdraw",
  "POST /api/platform/pricing-test/experiments/:ref/decision",
  "GET /api/platform/pricing-test/experiments/:ref/results",
  "POST /api/platform/pricing-test/experiments/:ref/quote",
  "GET /api/platform/pricing-test/experiments/:ref/my-quote",
  "POST /api/platform/pricing-test/experiments/:ref/events",
  "POST /api/platform/pricing-test/experiments/:ref/checkout",
  "POST /api/platform/pricing-test/payments/:ref/verify-refund",
  "GET /api/admin/platform/pricing-test/audit",
  "GET /api/admin/platform/pricing-test/stats",
]);
export function createPricingTestRoutes(service) {
  return async function handle({ method, path, actor = {}, body = {},
    query = {} } = {}) {
    const locale = query.locale === "en" ? "en" : "bn";
    const clean = String(path ?? "").split("?")[0];
    const a = { tenantId: actor.tenantId ?? null,
      actorId: actor.actorId ?? null, role: actor.role ?? "visitor",
      adultAttested: actor.adultAttested === true };
    const seg = clean.split("/").filter(Boolean);
    // /api/platform/pricing-test/experiments/:ref[/action]
    const expRef = seg[0] === "api" && seg[1] === "platform"
      && seg[2] === "pricing-test" && seg[3] === "experiments"
      ? seg[4] : null;
    const action = expRef ? seg[5] : null;
    try {
      if (method === "GET" && clean === "/api/platform/pricing-test/summary") {
        const summary = await service.summary(a);
        return { status: 200, body: { ...summary,
          screen: pricingTestScreen({ summary }, locale) } };
      }
      if (method === "POST"
        && clean === "/api/platform/pricing-test/experiments")
        return { status: 201,
          body: await service.createExperiment(a, body) };
      if (method === "GET"
        && clean === "/api/platform/pricing-test/experiments")
        return { status: 200, body: await service.listExperiments(a) };
      if (expRef && !action && method === "GET")
        return { status: 200, body: await service.getExperiment(a, expRef) };
      if (expRef && action === "start" && method === "POST")
        return { status: 200,
          body: await service.startExperiment(a, expRef, body) };
      if (expRef && action === "withdraw" && method === "POST")
        return { status: 200,
          body: await service.withdrawExperiment(a, expRef, body) };
      if (expRef && action === "decision" && method === "POST") {
        const out = await service.decide(a, expRef, body);
        const summary = await service.summary(a).catch(() => null);
        return { status: 200, body: { ...out,
          screen: pricingTestScreen(
            { summary, results: out.results }, locale) } };
      }
      if (expRef && action === "results" && method === "GET") {
        const out = await service.results(a, expRef);
        const summary = await service.summary(a).catch(() => null);
        return { status: 200, body: { ...out,
          screen: pricingTestScreen(
            { summary, results: out.results }, locale) } };
      }
      if (expRef && action === "quote" && method === "POST") {
        const out = await service.quote(a, expRef, body);
        return { status: 200, body: { ...out,
          screen: pricingTestBuyerScreen({ quote: out.quote }, locale) } };
      }
      if (expRef && action === "my-quote" && method === "GET") {
        const out = await service.myQuote(a, expRef);
        return { status: 200, body: { ...out,
          screen: pricingTestBuyerScreen({ quote: out.quote }, locale) } };
      }
      if (expRef && action === "events" && method === "POST")
        return { status: 201,
          body: await service.recordEvent(a, expRef, body) };
      if (expRef && action === "checkout" && method === "POST") {
        const out = await service.checkout(a, expRef, body);
        const mine = await service.myQuote(a, expRef).catch(() => null);
        return { status: 201, body: { ...out,
          screen: pricingTestBuyerScreen(
            { quote: mine?.quote ?? null, payment: out.payment }, locale) } };
      }
      if (method === "POST" && seg[0] === "api" && seg[1] === "platform"
        && seg[2] === "pricing-test" && seg[3] === "payments"
        && seg[5] === "verify-refund")
        return { status: 200,
          body: await service.verifyRefund(a, seg[4], body) };
      if (method === "GET"
        && clean === "/api/admin/platform/pricing-test/audit")
        return { status: 200, body: await service.auditTrail(a) };
      if (method === "GET"
        && clean === "/api/admin/platform/pricing-test/stats")
        return { status: 200, body: await service.stats(a) };
      const known = clean.startsWith("/api/platform/pricing-test")
        || clean.startsWith("/api/admin/platform/pricing-test");
      const code = known ? "VALIDATION" : "NOT_FOUND";
      return { status: known ? 405 : 404,
        body: { error: { code, messages: errorMessages(code) },
          screen: pricingTestErrorScreen(code, locale) } };
    } catch (e) {
      const code = e.code ?? "INTERNAL";
      return { status: e.status ?? 500,
        body: { error: { code, messages: errorMessages(code) },
          screen: pricingTestErrorScreen(code, locale) } };
    }
  };
}
