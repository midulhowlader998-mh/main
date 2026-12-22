// ধাপ ৬৭৮ পথ-কারখানা: যৌথ সার্ভারে যুক্ত করা সমন্বয়কারীর কাজ।
// ভাড়াটে/অভিনেতা/ভূমিকা হোস্ট অধিবেশন থেকে; দেহ থেকে কখনো নয়।
import { errorMessages } from "./errors.js";
import { pluginTemplatesScreen, pluginTemplatesErrorScreen }
  from "./screen.js";
const dec = (v) => { try { return decodeURIComponent(v); }
  catch { return null; } };
export const PLUGIN_TEMPLATES_ROUTES = Object.freeze([
  "POST /api/developer/plugin-templates/templates",
  "GET /api/developer/plugin-templates/templates",
  "GET /api/developer/plugin-templates/templates/:slug",
  "POST /api/developer/plugin-templates/templates/:slug/versions",
  "POST /api/developer/plugin-templates/templates/:slug/versions/:version/submit",
  "POST /api/developer/plugin-templates/templates/:slug/versions/:version/clear-copy-hold",
  "POST /api/developer/plugin-templates/templates/:slug/versions/:version/review",
  "POST /api/developer/plugin-templates/templates/:slug/versions/:version/publish",
  "POST /api/developer/plugin-templates/templates/:slug/versions/:version/yank",
  "POST /api/developer/plugin-templates/templates/:slug/instantiate",
  "POST /api/developer/plugin-templates/installations",
  "GET /api/developer/plugin-templates/installations",
  "POST /api/developer/plugin-templates/installations/:id/grants",
  "POST /api/developer/plugin-templates/installations/:id/disable",
  "POST /api/developer/plugin-templates/installations/:id/reset-circuit",
  "POST /api/developer/plugin-templates/installations/:id/invoke",
  "GET /api/developer/plugin-templates/installations/:id/invocations",
  "GET /api/developer/plugin-templates/screen",
  "POST /api/admin/developer/plugin-templates/writes",
  "GET /api/admin/developer/plugin-templates/audit",
  "GET /api/admin/developer/plugin-templates/stats",
]);
export function createPluginTemplatesRoutes(service) {
  return async function handle(
    { method, path, actor = {}, body = {}, query = {} } = {}) {
    const locale = query.locale === "en" ? "en" : "bn";
    const clean = String(path ?? "").split("?")[0];
    const a = { tenantId: actor.tenantId ?? null,
      actorId: actor.actorId ?? null, role: actor.role ?? null };
    const base = "/api/developer/plugin-templates";
    try {
      if (method === "POST" && clean === `${base}/templates`)
        return { status: 201, body: service.createTemplate(a, body) };
      if (method === "GET" && clean === `${base}/templates`)
        return { status: 200, body: service.listTemplates(a) };
      if (method === "POST" && clean === `${base}/installations`)
        return { status: 201, body: service.install(a, body) };
      if (method === "GET" && clean === `${base}/installations`)
        return { status: 200,
          body: service.listInstallations(a, query.siteId ?? null) };
      if (method === "GET" && clean === `${base}/screen`) {
        const templates = service.listTemplates(a).templates;
        let installations = [];
        try {
          installations = service.listInstallations(a).installations;
        } catch { installations = []; }
        return { status: 200, body: { screen: pluginTemplatesScreen(
          { templates, installations,
            writesFrozen: service.isFrozen() }, locale) } };
      }
      if (method === "POST"
        && clean === "/api/admin/developer/plugin-templates/writes")
        return { status: 200,
          body: service.setModuleWrites(a, body) };
      if (method === "GET"
        && clean === "/api/admin/developer/plugin-templates/audit")
        return { status: 200, body: service.auditTrail(a) };
      if (method === "GET"
        && clean === "/api/admin/developer/plugin-templates/stats")
        return { status: 200, body: service.stats(a) };
      let m = clean.match(new RegExp(
        `^${base}/templates/([^/]+)/versions/([^/]+)/`
        + "(submit|clear-copy-hold|review|publish|yank)$"));
      if (method === "POST" && m) {
        const slug = dec(m[1]), version = dec(m[2]);
        if (slug === null || version === null)
          return notFound(locale);
        if (m[3] === "submit")
          return { status: 200, body: service.submit(a, slug, version) };
        if (m[3] === "clear-copy-hold") return { status: 200,
          body: service.clearCopyHold(a, slug, version, body) };
        if (m[3] === "review") return { status: 200,
          body: service.review(a, slug, version, body) };
        if (m[3] === "publish")
          return { status: 200, body: service.publish(a, slug, version) };
        return { status: 200,
          body: service.yank(a, slug, version, body) };
      }
      m = clean.match(new RegExp(
        `^${base}/templates/([^/]+)/(versions|instantiate)$`));
      if (method === "POST" && m) {
        const slug = dec(m[1]);
        if (slug === null) return notFound(locale);
        return { status: 201, body: m[2] === "versions"
          ? service.createVersion(a, slug, body)
          : service.instantiate(a, slug, body) };
      }
      m = clean.match(new RegExp(
        `^${base}/installations/([^/]+)/`
        + "(grants|disable|reset-circuit|invoke|invocations)$"));
      if (m) {
        const id = dec(m[1]);
        if (id === null) return notFound(locale);
        if (method === "GET" && m[2] === "invocations")
          return { status: 200,
            body: service.invocationLedger(a, id) };
        if (method === "POST" && m[2] === "grants")
          return { status: 200, body: service.setGrants(a, id, body) };
        if (method === "POST" && m[2] === "disable")
          return { status: 200,
            body: service.disableInstallation(a, id, body) };
        if (method === "POST" && m[2] === "reset-circuit")
          return { status: 200, body: service.resetCircuit(a, id) };
        if (method === "POST" && m[2] === "invoke")
          return { status: 200,
            body: await service.invoke(a, id, body) };
      }
      m = clean.match(new RegExp(`^${base}/templates/([^/]+)$`));
      if (method === "GET" && m) {
        const slug = dec(m[1]);
        if (slug === null) return notFound(locale);
        return { status: 200, body: service.getTemplate(a, slug) };
      }
      const known = clean.startsWith(base)
        || clean.startsWith("/api/admin/developer/plugin-templates");
      const code = known ? "VALIDATION" : "NOT_FOUND";
      return { status: known ? 405 : 404,
        body: { error: { code, messages: errorMessages(code) },
          screen: pluginTemplatesErrorScreen(code, locale) } };
    } catch (e) {
      const code = e.code ?? "INTERNAL";
      return { status: e.status ?? 500,
        body: { error: { code, messages: errorMessages(code) },
          screen: pluginTemplatesErrorScreen(code, locale) } };
    }
  };
  function notFound(locale) {
    return { status: 404,
      body: { error: { code: "NOT_FOUND",
        messages: errorMessages("NOT_FOUND") },
        screen: pluginTemplatesErrorScreen("NOT_FOUND", locale) } };
  }
}
