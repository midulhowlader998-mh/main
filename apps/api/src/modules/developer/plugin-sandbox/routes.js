// Route factory (step 558) -- NOT wired into the shared server here; the
// coordinator mounts it. Tenant, actor and role come from the host
// session only; body copies are rejected by the service. Chunk
// endpoints: POST /developer/plugins, POST /sites/:id/plugins/:pluginId/enable,
// GET /sites/:id/plugins (pluginId is the plugin slug).
import { errorMessages } from "./errors.js";
import { pluginSandboxScreen, pluginSandboxErrorScreen } from "./screen.js";

export const PLUGIN_SANDBOX_ROUTES = Object.freeze([
  "POST /developer/plugins",
  "GET /developer/plugins",
  "POST /developer/plugins/:slug/review",
  "POST /developer/plugins/:slug/disable",
  "POST /sites/:id/plugins/:pluginId/enable",
  "GET /sites/:id/plugins",
  "GET /sites/:id/plugins/screen",
  "POST /plugin-sandbox/installations/:id/grants",
  "POST /plugin-sandbox/installations/:id/disable",
  "POST /plugin-sandbox/installations/:id/reset-circuit",
  "POST /plugin-sandbox/installations/:id/invoke",
  "GET /plugin-sandbox/installations/:id/invocations",
  "POST /admin/plugin-sandbox/writes",
  "GET /admin/plugin-sandbox/audit",
  "GET /admin/plugin-sandbox/stats",
]);
export function createPluginSandboxRoutes(service) {
  const actorOf = (c) => ({
    tenantId: c.tenantId ?? null, actorId: c.actorId ?? null, role: c.role ?? null,
  });
  return async function handle({ method, path, actor = {}, body = {}, query = {} } = {}) {
    const locale = query.locale === "en" ? "en" : "bn";
    const clean = String(path ?? "").split("?")[0];
    const a = actorOf(actor);
    try {
      if (method === "POST" && clean === "/developer/plugins")
        return { status: 201, body: service.submitPlugin(a, body) };
      if (method === "GET" && clean === "/developer/plugins")
        return { status: 200, body: service.listPlugins(a) };
      const review = clean.match(/^\/developer\/plugins\/([^/]+)\/(review|disable)$/);
      if (method === "POST" && review) {
        const slug = decodeURIComponent(review[1]);
        return { status: 200, body: review[2] === "review"
          ? service.reviewPlugin(a, slug, body)
          : service.setPluginDisabled(a, slug, body) };
      }
      const enable = clean.match(/^\/sites\/([^/]+)\/plugins\/([^/]+)\/enable$/);
      if (method === "POST" && enable)
        return { status: 201, body: service.enableOnSite(a, decodeURIComponent(enable[1]), decodeURIComponent(enable[2]), body) };
      const sitePlugins = clean.match(/^\/sites\/([^/]+)\/plugins(\/screen)?$/);
      if (method === "GET" && sitePlugins) {
        const result = service.listSitePlugins(a, decodeURIComponent(sitePlugins[1]));
        return sitePlugins[2]
          ? { status: 200, body: { screen: pluginSandboxScreen(result, locale), total: result.total } }
          : { status: 200, body: result };
      }
      const inst = clean.match(/^\/plugin-sandbox\/installations\/([^/]+)\/(grants|disable|reset-circuit|invoke|invocations)$/);
      if (inst) {
        const id = decodeURIComponent(inst[1]), action = inst[2];
        if (method === "GET" && action === "invocations")
          return { status: 200, body: service.invocationLedger(a, id) };
        if (method === "POST" && action === "grants") return { status: 200, body: service.setGrants(a, id, body) };
        if (method === "POST" && action === "disable") return { status: 200, body: service.disableInstallation(a, id, body) };
        if (method === "POST" && action === "reset-circuit") return { status: 200, body: service.resetCircuit(a, id) };
        if (method === "POST" && action === "invoke") return { status: 200, body: await service.invoke(a, id, body) };
      }
      if (method === "POST" && clean === "/admin/plugin-sandbox/writes")
        return { status: 200, body: service.setModuleWrites(a, body) };
      if (method === "GET" && clean === "/admin/plugin-sandbox/audit")
        return { status: 200, body: service.auditTrail(a) };
      if (method === "GET" && clean === "/admin/plugin-sandbox/stats")
        return { status: 200, body: service.stats(a) };
      const known = /^\/(developer\/plugins|sites\/|plugin-sandbox\/|admin\/plugin-sandbox)/.test(clean);
      const code = known ? "VALIDATION" : "NOT_FOUND";
      return { status: known ? 405 : 404,
        body: { error: { code, messages: errorMessages(code) },
          screen: pluginSandboxErrorScreen(code, locale) } };
    } catch (e) {
      const code = e.code ?? "INTERNAL";
      return { status: e.status ?? 500,
        body: { error: { code, messages: errorMessages(code) },
          screen: pluginSandboxErrorScreen(code, locale) } };
    }
  };
}
