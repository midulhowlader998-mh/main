// ধাপ ৭০৩ পথ-কারখানা: যৌথ সার্ভারে যুক্ত করা সমন্বয়কারীর কাজ।
// ভাড়াটে/অভিনেতা/ভূমিকা হোস্ট অধিবেশন থেকে; দেহ থেকে কখনো নয়।
// খণ্ডের API (GET /design/tokens, PUT /tenant/theme,
// GET /design/components) এই নাম-স্থানের নিচে বসে, যাতে রং-নিয়ন্ত্রণ
// বিষয়ের পথের সঙ্গে সংঘর্ষ না হয়।
import { errorMessages } from "./errors.js";
import { designSystemScreen, designSystemErrorScreen } from "./screen.js";
const dec = (v) => { try { return decodeURIComponent(v); } catch { return v; } };
export const DESIGN_SYSTEM_ROUTES = Object.freeze([
  "POST /api/developer/design-system/versions",
  "GET /api/developer/design-system/versions",
  "GET /api/developer/design-system/versions/:version",
  "POST /api/developer/design-system/versions/:version/patch",
  "POST /api/developer/design-system/versions/:version/submit",
  "POST /api/developer/design-system/versions/:version/review",
  "POST /api/developer/design-system/versions/:version/reopen",
  "POST /api/developer/design-system/versions/:version/publish",
  "POST /api/developer/design-system/versions/:version/yank",
  "GET /api/developer/design-system/tokens",
  "GET /api/developer/design-system/components",
  "GET /api/developer/design-system/resolved",
  "GET /api/developer/design-system/tenant-overrides",
  "POST /api/developer/design-system/tenant-overrides",
  "POST /api/developer/design-system/tenant-overrides/reset",
  "GET /api/developer/design-system/screen",
  "GET /api/admin/developer/design-system/audit",
  "GET /api/admin/developer/design-system/stats",
]);
export function createDesignSystemRoutes(service) {
  return async function handle(
    { method, path, actor = {}, body = {}, query = {} } = {}) {
    const locale = query.locale === "en" ? "en" : "bn";
    const clean = String(path ?? "").split("?")[0];
    const a = { tenantId: actor.tenantId ?? null,
      actorId: actor.actorId ?? null, role: actor.role ?? "member" };
    const mode = query.mode ?? "light";
    try {
      const base = "/api/developer/design-system";
      if (method === "POST" && clean === `${base}/versions`)
        return { status: 201, body: service.createVersion(a, body) };
      if (method === "GET" && clean === `${base}/versions`)
        return { status: 200, body: service.listVersions(a) };
      if (method === "GET" && clean === `${base}/tokens`)
        return { status: 200, body: service.tokens(a, mode) };
      if (method === "GET" && clean === `${base}/components`)
        return { status: 200, body: service.components(a) };
      if (method === "GET" && clean === `${base}/resolved`)
        return { status: 200, body: service.resolved(a, mode) };
      if (method === "GET" && clean === `${base}/tenant-overrides`)
        return { status: 200, body: service.getTenantOverrides(a) };
      if (method === "POST" && clean === `${base}/tenant-overrides`)
        return { status: 200, body: service.setTenantOverrides(a, body) };
      if (method === "POST" && clean === `${base}/tenant-overrides/reset`)
        return { status: 200, body: service.resetTenantOverrides(a, body) };
      if (method === "GET" && clean === `${base}/screen`)
        return { status: 200, body: { screen:
          designSystemScreen(service.screenData(a, mode), locale) } };
      if (method === "GET"
        && clean === "/api/admin/developer/design-system/audit")
        return { status: 200, body: service.auditTrail(a) };
      if (method === "GET"
        && clean === "/api/admin/developer/design-system/stats")
        return { status: 200, body: service.stats(a) };
      let m = clean.match(new RegExp(
        `^${base}/versions/([^/]+)/`
        + "(patch|submit|review|reopen|publish|yank)$"));
      if (method === "POST" && m) {
        const version = dec(m[1]);
        const fn = { patch: "patchVersion", submit: "submitVersion",
          review: "reviewVersion", reopen: "reopenVersion",
          publish: "publishVersion", yank: "yankVersion" }[m[2]];
        return { status: 200, body: service[fn](a, version, body) };
      }
      m = clean.match(new RegExp(`^${base}/versions/([^/]+)$`));
      if (method === "GET" && m)
        return { status: 200, body: service.getVersion(a, dec(m[1])) };
      const known = clean.startsWith(base)
        || clean.startsWith("/api/admin/developer/design-system");
      const code = known ? "VALIDATION" : "NOT_FOUND";
      return { status: known ? 405 : 404,
        body: { error: { code, messages: errorMessages(code) },
          screen: designSystemErrorScreen(code, locale) } };
    } catch (e) {
      const code = e.code ?? "INTERNAL";
      const details = e.details ? { details: e.details } : {};
      return { status: e.status ?? 500,
        body: { error: { code, messages: errorMessages(code), ...details },
          screen: designSystemErrorScreen(code, locale) } };
    }
  };
}
