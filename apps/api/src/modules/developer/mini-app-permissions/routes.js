// Route factory (step 608) -- NOT wired into the shared server here; the
// coordinator mounts it. Tenant, actor and role come from the host
// session only; body copies are rejected by the service. Chunk
// endpoints: GET /mini-apps/:id/permissions, POST /mini-apps/:id/consent,
// DELETE /mini-apps/:id/grants/:scope (for consent/revoke, :id is the
// installation id; for permissions it may be a slug or installation id).
import { errorMessages } from "./errors.js";
import { miniAppConsentScreen, miniAppPermissionErrorScreen } from "./screen.js";

export const MINI_APP_PERMISSION_ROUTES = Object.freeze([
  "POST /developer/mini-apps",
  "POST /developer/mini-apps/:slug/review",
  "POST /developer/mini-apps/:slug/disable",
  "GET /mini-apps/:id/permissions",
  "GET /mini-apps/:id/permissions/screen",
  "POST /mini-apps/:slug/install",
  "POST /mini-apps/:id/consent",
  "DELETE /mini-apps/:id/grants/:scope",
  "POST /mini-apps/installations/:id/call",
  "POST /mini-apps/installations/:id/disable",
  "GET /mini-apps/installations/:id/consent-ledger",
  "GET /mini-apps/installations/:id/calls",
  "GET /mini-apps/installations",
  "POST /admin/mini-app-permissions/writes",
  "GET /admin/mini-app-permissions/audit",
  "GET /admin/mini-app-permissions/stats",
]);
export function createMiniAppPermissionRoutes(service) {
  const actorOf = (c) => ({
    tenantId: c.tenantId ?? null, actorId: c.actorId ?? null, role: c.role ?? null,
  });
  return async function handle({ method, path, actor = {}, body = {}, query = {} } = {}) {
    const locale = query.locale === "en" ? "en" : "bn";
    const clean = String(path ?? "").split("?")[0];
    const a = actorOf(actor);
    try {
      if (method === "POST" && clean === "/developer/mini-apps")
        return { status: 201, body: service.declareMiniApp(a, body) };
      const review = clean.match(/^\/developer\/mini-apps\/([^/]+)\/(review|disable)$/);
      if (method === "POST" && review) {
        const slug = decodeURIComponent(review[1]);
        return { status: 200, body: review[2] === "review"
          ? service.reviewMiniApp(a, slug, body)
          : service.setAppDisabled(a, slug, body) };
      }
      if (method === "GET" && clean === "/mini-apps/installations")
        return { status: 200, body: service.listInstallations(a) };
      const perms = clean.match(/^\/mini-apps\/([^/]+)\/permissions(\/screen)?$/);
      if (method === "GET" && perms) {
        const result = service.getPermissions(a, decodeURIComponent(perms[1]));
        return perms[2]
          ? { status: 200, body: { screen: miniAppConsentScreen(result, locale), total: result.total } }
          : { status: 200, body: result };
      }
      const install = clean.match(/^\/mini-apps\/([^/]+)\/install$/);
      if (method === "POST" && install)
        return { status: 201, body: service.install(a, decodeURIComponent(install[1]), body) };
      const consent = clean.match(/^\/mini-apps\/([^/]+)\/consent$/);
      if (method === "POST" && consent)
        return { status: 200, body: service.consent(a, decodeURIComponent(consent[1]), body) };
      const revoke = clean.match(/^\/mini-apps\/([^/]+)\/grants\/([^/]+)$/);
      if (method === "DELETE" && revoke)
        return { status: 200, body: service.revokeGrant(a, decodeURIComponent(revoke[1]), decodeURIComponent(revoke[2])) };
      const inst = clean.match(/^\/mini-apps\/installations\/([^/]+)\/(call|disable|consent-ledger|calls)$/);
      if (inst) {
        const id = decodeURIComponent(inst[1]), action = inst[2];
        if (method === "POST" && action === "call")
          return { status: 200, body: await service.call(a, id, body) };
        if (method === "POST" && action === "disable")
          return { status: 200, body: service.disableInstallation(a, id, body) };
        if (method === "GET" && action === "consent-ledger")
          return { status: 200, body: service.consentLedger(a, id) };
        if (method === "GET" && action === "calls")
          return { status: 200, body: service.callLedger(a, id) };
      }
      if (method === "POST" && clean === "/admin/mini-app-permissions/writes")
        return { status: 200, body: service.setModuleWrites(a, body) };
      if (method === "GET" && clean === "/admin/mini-app-permissions/audit")
        return { status: 200, body: service.auditTrail(a) };
      if (method === "GET" && clean === "/admin/mini-app-permissions/stats")
        return { status: 200, body: service.stats(a) };
      const known = /^\/(developer\/mini-apps|mini-apps\/|admin\/mini-app-permissions)/.test(clean);
      const code = known ? "VALIDATION" : "NOT_FOUND";
      return { status: known ? 405 : 404,
        body: { error: { code, messages: errorMessages(code) },
          screen: miniAppPermissionErrorScreen(code, locale) } };
    } catch (e) {
      const code = e.code ?? "INTERNAL";
      return { status: e.status ?? 500,
        body: { error: { code, messages: errorMessages(code) },
          screen: miniAppPermissionErrorScreen(code, locale) } };
    }
  };
}
