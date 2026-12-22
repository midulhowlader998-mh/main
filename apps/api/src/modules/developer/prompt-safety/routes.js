// ধাপ ৬৪৩ পথ-কারখানা: যৌথ সার্ভারে যুক্ত করা সমন্বয়কারীর কাজ।
// ভাড়াটে/অভিনেতা/ভূমিকা ও বিষয়-ব্যবহারকারীর বয়স-বন্ধনী হোস্ট
// অধিবেশন থেকে; দেহ থেকে কখনো নয়।
import { errorMessages } from "./errors.js";
import { promptSafetyScreen, promptSafetyErrorScreen } from "./screen.js";
export const PROMPT_SAFETY_ROUTES = Object.freeze([
  "POST /api/developer/ai/safety/check",
  "GET /api/developer/ai/safety/events",
  "GET /api/developer/ai/safety/events/:id",
  "POST /api/developer/ai/safety/events/:id/appeal",
  "GET /api/developer/ai/safety/appeals",
  "GET /api/developer/ai/safety/policy",
  "PUT /api/developer/ai/safety/policy",
  "GET /api/developer/ai/safety/screen",
  "POST /api/admin/developer/ai/safety/appeals/:id/decide",
  "GET /api/admin/developer/ai/safety/audit",
  "GET /api/admin/developer/ai/safety/stats",
]);
export function createPromptSafetyRoutes(service) {
  return async function handle({ method, path, actor = {}, subject = null,
    headers = {}, body = {}, query = {} } = {}) {
    const locale = query.locale === "en" ? "en" : "bn";
    const clean = String(path ?? "").split("?")[0];
    const a = { tenantId: actor.tenantId ?? null, actorId: actor.actorId ?? null,
      role: actor.role ?? "developer" };
    const idemHeader = headers["idempotency-key"] ?? headers["Idempotency-Key"];
    const callBody = idemHeader && body && typeof body === "object" && !Array.isArray(body)
      ? { ...body, idempotencyKey: idemHeader } : body;
    try {
      if (method === "POST" && clean === "/api/developer/ai/safety/check")
        return { status: 200, body: await service.check(a, subject, callBody) };
      if (method === "GET" && clean === "/api/developer/ai/safety/events")
        return { status: 200, body: service.listEvents(a,
          { decision: query.decision ?? null }) };
      if (method === "GET" && clean === "/api/developer/ai/safety/appeals")
        return { status: 200, body: service.listAppeals(a) };
      if (method === "GET" && clean === "/api/developer/ai/safety/policy")
        return { status: 200, body: service.getPolicy(a) };
      if (method === "PUT" && clean === "/api/developer/ai/safety/policy")
        return { status: 200, body: service.updatePolicy(a, body) };
      if (method === "GET" && clean === "/api/developer/ai/safety/screen") {
        const events = service.listEvents(a).events;
        const appeals = service.listAppeals(a).appeals;
        return { status: 200, body: { screen: promptSafetyScreen(
          { events, appeals, classifierBound: service.classifierBound,
            role: a.role }, locale) } };
      }
      if (method === "GET" && clean === "/api/admin/developer/ai/safety/audit")
        return { status: 200, body: service.auditTrail(a) };
      if (method === "GET" && clean === "/api/admin/developer/ai/safety/stats")
        return { status: 200, body: service.stats(a) };
      let m = clean.match(/^\/api\/developer\/ai\/safety\/events\/([^/]+)\/appeal$/);
      if (method === "POST" && m)
        return { status: 201, body: service.createAppeal(
          a, decodeURIComponent(m[1]), callBody) };
      m = clean.match(/^\/api\/developer\/ai\/safety\/events\/([^/]+)$/);
      if (method === "GET" && m)
        return { status: 200, body: service.eventDetail(a, decodeURIComponent(m[1])) };
      m = clean.match(/^\/api\/admin\/developer\/ai\/safety\/appeals\/([^/]+)\/decide$/);
      if (method === "POST" && m)
        return { status: 200, body: service.decideAppeal(
          a, decodeURIComponent(m[1]), body) };
      const known = clean.startsWith("/api/developer/ai/safety")
        || clean.startsWith("/api/admin/developer/ai/safety");
      const code = known ? "VALIDATION" : "NOT_FOUND";
      return { status: known ? 405 : 404,
        body: { error: { code, messages: errorMessages(code) },
          screen: promptSafetyErrorScreen(code, locale) } };
    } catch (e) {
      const code = e.code ?? "INTERNAL";
      const details = e.details ? { details: e.details } : {};
      return { status: e.status ?? 500,
        body: { error: { code, messages: errorMessages(code), ...details },
          screen: promptSafetyErrorScreen(code, locale) } };
    }
  };
}
