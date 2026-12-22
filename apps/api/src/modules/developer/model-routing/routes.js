// ধাপ ৬৩৩ পথ-কারখানা: যৌথ সার্ভারে যুক্ত করা সমন্বয়কারীর কাজ।
// ভাড়াটে/অভিনেতা/ভূমিকা/বয়স-শ্রেণি হোস্ট অধিবেশন থেকে, দেহ থেকে নয়।
import { errorMessages } from "./errors.js";
import { modelRoutingScreen, modelRoutingErrorScreen } from "./screen.js";
export const MODEL_ROUTING_ROUTES = Object.freeze([
  "POST /api/developer/model-routing/models",
  "GET /api/developer/model-routing/models",
  "GET /api/developer/model-routing/models/:id",
  "PUT /api/developer/model-routing/models/:id",
  "POST /api/developer/model-routing/models/:id/disable",
  "POST /api/developer/model-routing/models/:id/enable",
  "POST /api/developer/model-routing/rules",
  "GET /api/developer/model-routing/rules",
  "PUT /api/developer/model-routing/rules/:id",
  "POST /api/developer/model-routing/rules/:id/disable",
  "POST /api/developer/model-routing/rules/:id/enable",
  "POST /api/developer/model-routing/overrides",
  "GET /api/developer/model-routing/overrides",
  "PUT /api/developer/model-routing/overrides/:id",
  "POST /api/developer/model-routing/overrides/:id/disable",
  "POST /api/developer/model-routing/overrides/:id/enable",
  "POST /api/developer/model-routing/simulate",
  "POST /api/developer/model-routing/route",
  "GET /api/developer/model-routing/decisions",
  "GET /api/developer/model-routing/screen",
  "GET /api/admin/developer/model-routing/audit",
  "GET /api/admin/developer/model-routing/stats",
]);
export function createModelRoutingRoutes(service) {
  return async function handle(
    { method, path, actor = {}, body = {}, query = {} } = {}) {
    const locale = query.locale === "en" ? "en" : "bn";
    const clean = String(path ?? "").split("?")[0];
    const a = { tenantId: actor.tenantId ?? null, actorId: actor.actorId ?? null,
      role: actor.role ?? "member", ageClass: actor.ageClass ?? "unknown" };
    const base = "/api/developer/model-routing";
    try {
      if (method === "POST" && clean === `${base}/models`)
        return { status: 201, body: service.registerModel(a, body) };
      if (method === "GET" && clean === `${base}/models`)
        return { status: 200, body: service.listModels(a) };
      if (method === "POST" && clean === `${base}/rules`)
        return { status: 201, body: service.createRule(a, body) };
      if (method === "GET" && clean === `${base}/rules`)
        return { status: 200, body: service.listRules(a) };
      if (method === "POST" && clean === `${base}/overrides`)
        return { status: 201, body: service.createOverride(a, body) };
      if (method === "GET" && clean === `${base}/overrides`)
        return { status: 200, body: service.listOverrides(a) };
      if (method === "POST" && clean === `${base}/simulate`)
        return { status: 200, body: await service.simulate(a, body) };
      if (method === "POST" && clean === `${base}/route`)
        return { status: 200, body: await service.route(a, body) };
      if (method === "GET" && clean === `${base}/decisions`)
        return { status: 200, body: service.listDecisions(a) };
      if (method === "GET" && clean === `${base}/screen`) {
        const models = service.listModels(a).models;
        const rules = service.listRules(a).rules;
        const overrides = (a.role === "tenant_admin" || a.role === "super_admin")
          ? service.listOverrides(a).overrides : [];
        const decisions = service.listDecisions(a).decisions;
        return { status: 200, body: { screen: modelRoutingScreen(
          { models, rules, overrides,
            decision: decisions[decisions.length - 1] ?? null, role: a.role },
          locale) } };
      }
      if (method === "GET" && clean === "/api/admin/developer/model-routing/audit")
        return { status: 200, body: service.auditTrail(a) };
      if (method === "GET" && clean === "/api/admin/developer/model-routing/stats")
        return { status: 200, body: service.stats(a) };
      let m = clean.match(new RegExp(`^${base}/models/([^/]+)$`));
      if (m && method === "GET")
        return { status: 200, body: service.getModel(a, decodeURIComponent(m[1])) };
      if (m && method === "PUT")
        return { status: 200,
          body: service.updateModel(a, decodeURIComponent(m[1]), body) };
      m = clean.match(new RegExp(`^${base}/(models|rules|overrides)/([^/]+)/(disable|enable)$`));
      if (m && method === "POST") {
        const id = decodeURIComponent(m[2]), enabled = m[3] === "enable";
        const fn = { models: "setModelEnabled", rules: "setRuleEnabled",
          overrides: "setOverrideEnabled" }[m[1]];
        return { status: 200, body: service[fn](a, id, enabled) };
      }
      m = clean.match(new RegExp(`^${base}/rules/([^/]+)$`));
      if (m && method === "PUT")
        return { status: 200,
          body: service.updateRule(a, decodeURIComponent(m[1]), body) };
      m = clean.match(new RegExp(`^${base}/overrides/([^/]+)$`));
      if (m && method === "PUT")
        return { status: 200,
          body: service.updateOverride(a, decodeURIComponent(m[1]), body) };
      const known = clean.startsWith(base)
        || clean.startsWith("/api/admin/developer/model-routing");
      const code = known ? "VALIDATION" : "NOT_FOUND";
      return { status: known ? 405 : 404,
        body: { error: { code, messages: errorMessages(code) },
          screen: modelRoutingErrorScreen(code, locale) } };
    } catch (e) {
      const code = e.code ?? "INTERNAL";
      const details = e.details ? { details: e.details } : {};
      return { status: e.status ?? 500,
        body: { error: { code, messages: errorMessages(code), ...details },
          screen: modelRoutingErrorScreen(code, locale) } };
    }
  };
}
