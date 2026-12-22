// ধাপ ৬১৬–৬২০ পথ-কারখানা: যৌথ সার্ভারে যুক্ত করা সমন্বয়কারীর কাজ।
// ভাড়াটে/অভিনেতা/ভূমিকা/staffGrant/IP হোস্ট অধিবেশন থেকে; দেহ থেকে
// কখনো নয়। কাঁচা চাবি শুধু Authorization শিরোনামে আসে।
import { errorMessages } from "./errors.js";
import { apiKeyScreen, apiKeyErrorScreen } from "./screen.js";
export const API_KEY_ROUTES = Object.freeze([
  "POST /api/developer/api-keys",
  "GET /api/developer/api-keys",
  "GET /api/developer/api-keys/:id",
  "DELETE /api/developer/api-keys/:id",
  "POST /api/developer/api-keys/:id/revoke",
  "POST /api/developer/api-keys/:id/rotate",
  "PATCH /api/developer/api-keys/:id/ip-allowlist",
  "POST /api/developer/api-keys/authenticate",
  "GET /api/developer/api-keys/usage",
  "GET /api/developer/api-keys/screen",
  "GET /api/admin/developer/api-keys/audit",
  "GET /api/admin/developer/api-keys/stats",
]);
export function createApiKeyRoutes(service) {
  return async function handle({ method, path, actor = {}, headers = {},
    body = {}, query = {}, ip = null } = {}) {
    const locale = query.locale === "en" ? "en" : "bn";
    const clean = String(path ?? "").split("?")[0];
    const a = { tenantId: actor.tenantId ?? null, actorId: actor.actorId ?? null,
      role: actor.role ?? "member", staffGrant: actor.staffGrant === true };
    const bearer = /^Bearer\s+(.+)$/i.exec(headers.authorization ?? headers.Authorization ?? "");
    const rawKey = bearer ? bearer[1].trim() : null;
    try {
      if (method === "POST" && clean === "/api/developer/api-keys")
        return { status: 201, body: await service.createKey(a, body) };
      if (method === "GET" && clean === "/api/developer/api-keys")
        return { status: 200, body: service.listKeys(a,
          { environment: query.environment ?? null, state: query.state ?? null }) };
      if (method === "POST" && clean === "/api/developer/api-keys/authenticate") {
        // ভাড়াটে হোস্ট-প্রসঙ্গ থেকে; scope/environment দেহ থেকে,
        // IP হোস্ট থেকে — দেহে ip পাঠালে সেবা FORBIDDEN_FIELD দেবে।
        const auth = service.authenticate(rawKey, { tenantId: a.tenantId,
          scope: body?.scope, environment: body?.environment,
          endpoint: body?.endpoint ?? null, ip });
        return { status: 200, body: { authenticated: true, ...auth } };
      }
      if (method === "GET" && clean === "/api/developer/api-keys/usage")
        return { status: 200, body: service.usageFor(a, { keyId: query.keyId ?? null }) };
      if (method === "GET" && clean === "/api/developer/api-keys/screen") {
        const listed = (a.role === "developer" || a.staffGrant)
          ? service.listKeys(a) : { keys: [], liveActivationBound: false };
        return { status: 200, body: { screen: apiKeyScreen(
          { keys: listed.keys, role: a.role,
            liveActivationBound: listed.liveActivationBound }, locale) } };
      }
      if (method === "GET" && clean === "/api/admin/developer/api-keys/audit")
        return { status: 200, body: service.auditTrail(a) };
      if (method === "GET" && clean === "/api/admin/developer/api-keys/stats")
        return { status: 200, body: service.stats(a) };
      let m = clean.match(/^\/api\/developer\/api-keys\/([^/]+)$/);
      if (m && method === "GET")
        return { status: 200, body: service.getKey(a, decodeURIComponent(m[1])) };
      if (m && method === "DELETE")
        return { status: 200, body: service.revokeKey(a, decodeURIComponent(m[1])) };
      m = clean.match(/^\/api\/developer\/api-keys\/([^/]+)\/(revoke|rotate|ip-allowlist)$/);
      if (m && method === "POST" && m[2] === "revoke")
        return { status: 200, body: service.revokeKey(a, decodeURIComponent(m[1])) };
      if (m && method === "POST" && m[2] === "rotate")
        return { status: 201, body: await service.rotateKey(a, decodeURIComponent(m[1]), body) };
      if (m && method === "PATCH" && m[2] === "ip-allowlist")
        return { status: 200, body: service.updateIpAllowlist(a, decodeURIComponent(m[1]), body) };
      const known = clean.startsWith("/api/developer/api-keys")
        || clean.startsWith("/api/admin/developer/api-keys");
      const code = known ? "VALIDATION" : "NOT_FOUND";
      return { status: known ? 405 : 404,
        body: { error: { code, messages: errorMessages(code) },
          screen: apiKeyErrorScreen(code, locale) } };
    } catch (e) {
      const code = e.code ?? "INTERNAL";
      const details = e.details ? { details: e.details } : {};
      return { status: e.status ?? 500,
        body: { error: { code, messages: errorMessages(code), ...details },
          screen: apiKeyErrorScreen(code, locale) } };
    }
  };
}
