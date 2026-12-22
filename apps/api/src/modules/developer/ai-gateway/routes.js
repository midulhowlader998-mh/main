// ধাপ ৬২৮ পথ-কারখানা: যৌথ সার্ভারে যুক্ত করা সমন্বয়কারীর কাজ।
// ভাড়াটে/অভিনেতা/ভূমিকা ও বিষয়-ব্যবহারকারীর বয়স-বন্ধনী হোস্ট
// অধিবেশন থেকে; দেহ থেকে কখনো নয়।
import { errorMessages } from "./errors.js";
import { aiGatewayScreen, aiGatewayErrorScreen } from "./screen.js";
export const AI_GATEWAY_ROUTES = Object.freeze([
  "POST /api/developer/ai/keys",
  "GET /api/developer/ai/keys",
  "POST /api/developer/ai/keys/:id/revoke",
  "POST /api/developer/ai/complete",
  "POST /api/developer/ai/embed",
  "GET /api/developer/ai/usage",
  "GET /api/developer/ai/requests/:id",
  "GET /api/developer/ai/screen",
  "GET /api/admin/developer/ai/audit",
  "GET /api/admin/developer/ai/stats",
]);
export function createAiGatewayRoutes(service) {
  return async function handle({ method, path, actor = {}, subject = null,
    headers = {}, body = {}, query = {} } = {}) {
    const locale = query.locale === "en" ? "en" : "bn";
    const clean = String(path ?? "").split("?")[0];
    const a = { tenantId: actor.tenantId ?? null, actorId: actor.actorId ?? null,
      role: actor.role ?? "developer" };
    const bearer = /^Bearer\s+(.+)$/i.exec(headers.authorization ?? headers.Authorization ?? "");
    const rawKey = bearer ? bearer[1].trim() : null;
    // Idempotency-Key শিরোনাম দেহের মানের ওপর প্রাধান্য পায়।
    const idemHeader = headers["idempotency-key"] ?? headers["Idempotency-Key"];
    const callBody = idemHeader && body && typeof body === "object" && !Array.isArray(body)
      ? { ...body, idempotencyKey: idemHeader } : body;
    try {
      if (method === "POST" && clean === "/api/developer/ai/keys")
        return { status: 201, body: service.createKey(a, body) };
      if (method === "GET" && clean === "/api/developer/ai/keys")
        return { status: 200, body: service.listKeys(a) };
      if (method === "POST" && clean === "/api/developer/ai/complete")
        return { status: 200, body: await service.complete(rawKey, a.tenantId, subject, callBody) };
      if (method === "POST" && clean === "/api/developer/ai/embed")
        return { status: 200, body: await service.embed(rawKey, a.tenantId, subject, callBody) };
      if (method === "GET" && clean === "/api/developer/ai/usage")
        return { status: 200, body: rawKey
          ? service.usageByKey(rawKey, a.tenantId) : service.usageFor(a) };
      if (method === "GET" && clean === "/api/developer/ai/screen") {
        const keys = a.role === "developer" || a.role === "super_admin"
          ? service.listKeys(a).keys : [];
        const usage = a.role === "developer" || a.role === "super_admin"
          ? service.usageFor(a) : null;
        return { status: 200, body: { screen: aiGatewayScreen(
          { keys, usage, providerBound: service.providerBound, role: a.role }, locale) } };
      }
      if (method === "GET" && clean === "/api/admin/developer/ai/audit")
        return { status: 200, body: service.auditTrail(a) };
      if (method === "GET" && clean === "/api/admin/developer/ai/stats")
        return { status: 200, body: service.stats(a) };
      let m = clean.match(/^\/api\/developer\/ai\/keys\/([^/]+)\/revoke$/);
      if (method === "POST" && m)
        return { status: 200, body: service.revokeKey(a, decodeURIComponent(m[1])) };
      m = clean.match(/^\/api\/developer\/ai\/requests\/([^/]+)$/);
      if (method === "GET" && m)
        return { status: 200, body: service.requestDetail(a, decodeURIComponent(m[1])) };
      const known = clean.startsWith("/api/developer/ai")
        || clean.startsWith("/api/admin/developer/ai");
      const code = known ? "VALIDATION" : "NOT_FOUND";
      return { status: known ? 405 : 404,
        body: { error: { code, messages: errorMessages(code) },
          screen: aiGatewayErrorScreen(code, locale) } };
    } catch (e) {
      const code = e.code ?? "INTERNAL";
      const details = e.details ? { details: e.details } : {};
      return { status: e.status ?? 500,
        body: { error: { code, messages: errorMessages(code), ...details },
          screen: aiGatewayErrorScreen(code, locale) } };
    }
  };
}
