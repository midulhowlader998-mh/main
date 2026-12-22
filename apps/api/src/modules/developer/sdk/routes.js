// ধাপ ৫৬৩ পথ-কারখানা: যৌথ সার্ভারে যুক্ত করা সমন্বয়কারীর কাজ।
// ভাড়াটে/অভিনেতা/ভূমিকা হোস্ট অধিবেশন থেকে; চাবি-পথে ভাড়াটে
// হোস্টের দেওয়া প্রসঙ্গ থেকে, দেহ থেকে কখনো নয়।
import { errorMessages } from "./errors.js";
import { sdkScreen, sdkErrorScreen } from "./screen.js";
export const SDK_ROUTES = Object.freeze([
  "POST /api/developer/sdk/keys",
  "GET /api/developer/sdk/keys",
  "POST /api/developer/sdk/keys/:id/revoke",
  "GET /api/developer/sdk/whoami",
  "GET /api/developer/sdk/site",
  "GET /api/developer/sdk/content/:id",
  "POST /api/developer/sdk/capabilities/:name",
  "POST /api/developer/sdk/releases",
  "GET /api/developer/sdk/releases",
  "POST /api/developer/sdk/releases/:version/approve",
  "POST /api/developer/sdk/releases/:version/publish",
  "POST /api/developer/sdk/releases/:version/yank",
  "GET /api/developer/sdk/screen",
  "GET /api/developer/sdk/usage",
  "GET /api/admin/developer/sdk/audit",
  "GET /api/admin/developer/sdk/stats",
]);
export function createSdkRoutes(service) {
  return async function handle({ method, path, actor = {}, headers = {}, body = {}, query = {} } = {}) {
    const locale = query.locale === "en" ? "en" : "bn";
    const clean = String(path ?? "").split("?")[0];
    const a = { tenantId: actor.tenantId ?? null, actorId: actor.actorId ?? null,
      role: actor.role ?? "developer" };
    const bearer = /^Bearer\s+(.+)$/i.exec(headers.authorization ?? headers.Authorization ?? "");
    const rawKey = bearer ? bearer[1].trim() : null;
    try {
      if (method === "POST" && clean === "/api/developer/sdk/keys")
        return { status: 201, body: service.createKey(a, body) };
      if (method === "GET" && clean === "/api/developer/sdk/keys")
        return { status: 200, body: service.listKeys(a) };
      if (method === "GET" && clean === "/api/developer/sdk/whoami")
        return { status: 200, body: service.whoami(rawKey, a.tenantId) };
      if (method === "GET" && clean === "/api/developer/sdk/site")
        return { status: 200, body: await service.siteInfo(rawKey, a.tenantId) };
      if (method === "GET" && clean === "/api/developer/sdk/releases")
        return { status: 200, body: service.listReleases(a) };
      if (method === "POST" && clean === "/api/developer/sdk/releases")
        return { status: 201, body: service.draftRelease(a, body) };
      if (method === "GET" && clean === "/api/developer/sdk/usage")
        return { status: 200, body: service.usageFor(a) };
      if (method === "GET" && clean === "/api/developer/sdk/screen") {
        const keys = a.role === "developer" || a.role === "super_admin"
          ? service.listKeys(a).keys : [];
        const releases = service.listReleases(a).releases;
        return { status: 200, body: { screen: sdkScreen({ keys, releases, role: a.role }, locale) } };
      }
      if (method === "GET" && clean === "/api/admin/developer/sdk/audit")
        return { status: 200, body: service.auditTrail(a) };
      if (method === "GET" && clean === "/api/admin/developer/sdk/stats")
        return { status: 200, body: service.stats(a) };
      let m = clean.match(/^\/api\/developer\/sdk\/keys\/([^/]+)\/revoke$/);
      if (method === "POST" && m)
        return { status: 200, body: service.revokeKey(a, decodeURIComponent(m[1])) };
      m = clean.match(/^\/api\/developer\/sdk\/content\/([^/]+)$/);
      if (method === "GET" && m)
        return { status: 200, body: await service.readContent(rawKey, a.tenantId, decodeURIComponent(m[1])) };
      m = clean.match(/^\/api\/developer\/sdk\/capabilities\/([^/]+)$/);
      if (method === "POST" && m)
        return { status: 200, body: await service.invokeCapability(
          rawKey, a.tenantId, decodeURIComponent(m[1]), body) };
      m = clean.match(/^\/api\/developer\/sdk\/releases\/([^/]+)\/(approve|publish|yank)$/);
      if (method === "POST" && m) {
        const version = decodeURIComponent(m[1]);
        if (m[2] === "approve") return { status: 200, body: service.approveRelease(a, version) };
        if (m[2] === "publish") return { status: 200, body: service.publishRelease(a, version) };
        return { status: 200, body: service.yankRelease(a, version, body?.reason) };
      }
      const known = clean.startsWith("/api/developer/sdk") || clean.startsWith("/api/admin/developer/sdk");
      const code = known ? "VALIDATION" : "NOT_FOUND";
      return { status: known ? 405 : 404,
        body: { error: { code, messages: errorMessages(code) }, screen: sdkErrorScreen(code, locale) } };
    } catch (e) {
      const code = e.code ?? "INTERNAL";
      const details = e.details ? { details: e.details } : {};
      return { status: e.status ?? 500,
        body: { error: { code, messages: errorMessages(code), ...details },
          screen: sdkErrorScreen(code, locale) } };
    }
  };
}
