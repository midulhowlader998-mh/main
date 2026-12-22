// ধাপ ৬২৩ পথ-কারখানা: যৌথ সার্ভারে যুক্ত করা সমন্বয়কারীর কাজ।
// ভাড়াটে/অভিনেতা/ভূমিকা হোস্ট অধিবেশন থেকে, দেহ থেকে কখনো নয়।
import { errorMessages } from "./errors.js";
import { webhookScreen, webhookErrorScreen } from "./screen.js";
export const WEBHOOK_ROUTES = Object.freeze([
  "POST /api/developer/webhooks",
  "GET /api/developer/webhooks",
  "GET /api/developer/webhooks/:id",
  "POST /api/developer/webhooks/:id/disable",
  "POST /api/developer/webhooks/:id/enable",
  "POST /api/developer/webhooks/:id/rotate-secret",
  "POST /api/developer/webhooks/:id/test",
  "GET /api/developer/webhooks/:id/deliveries",
  "POST /api/developer/webhooks/events",
  "GET /api/developer/webhooks/screen",
  "GET /api/admin/developer/webhooks/audit",
  "GET /api/admin/developer/webhooks/stats",
]);
export function createWebhookRoutes(service) {
  return async function handle({ method, path, actor = {}, body = {}, query = {} } = {}) {
    const locale = query.locale === "en" ? "en" : "bn";
    const clean = String(path ?? "").split("?")[0];
    const a = { tenantId: actor.tenantId ?? null, actorId: actor.actorId ?? null,
      role: actor.role ?? "developer" };
    try {
      if (method === "POST" && clean === "/api/developer/webhooks")
        return { status: 201, body: await service.registerEndpoint(a, body) };
      if (method === "GET" && clean === "/api/developer/webhooks")
        return { status: 200, body: service.listEndpoints(a) };
      if (method === "POST" && clean === "/api/developer/webhooks/events")
        return { status: 201, body: service.emitEvent(a, body) };
      if (method === "GET" && clean === "/api/developer/webhooks/screen") {
        const endpoints = a.role === "developer" || a.role === "super_admin"
          ? service.listEndpoints(a).endpoints : [];
        const deliveries = endpoints.length
          ? service.listDeliveries(a, endpoints[0].endpointId).deliveries : [];
        return { status: 200,
          body: { screen: webhookScreen({ endpoints, deliveries, role: a.role }, locale) } };
      }
      if (method === "GET" && clean === "/api/admin/developer/webhooks/audit")
        return { status: 200, body: service.auditTrail(a) };
      if (method === "GET" && clean === "/api/admin/developer/webhooks/stats")
        return { status: 200, body: service.stats(a) };
      let m = clean.match(/^\/api\/developer\/webhooks\/([^/]+)\/deliveries$/);
      if (method === "GET" && m)
        return { status: 200,
          body: service.listDeliveries(a, decodeURIComponent(m[1])) };
      m = clean.match(/^\/api\/developer\/webhooks\/([^/]+)\/(disable|enable|rotate-secret|test)$/);
      if (method === "POST" && m) {
        const id = decodeURIComponent(m[1]);
        if (m[2] === "disable")
          return { status: 200, body: service.disableEndpoint(a, id) };
        if (m[2] === "enable")
          return { status: 200, body: service.enableEndpoint(a, id) };
        if (m[2] === "rotate-secret")
          return { status: 200, body: service.rotateSecret(a, id) };
        return { status: 200, body: await service.sendTestEvent(a, id) };
      }
      m = clean.match(/^\/api\/developer\/webhooks\/([^/]+)$/);
      if (method === "GET" && m)
        return { status: 200, body: service.getEndpoint(a, decodeURIComponent(m[1])) };
      const known = clean.startsWith("/api/developer/webhooks")
        || clean.startsWith("/api/admin/developer/webhooks");
      const code = known ? "VALIDATION" : "NOT_FOUND";
      return { status: known ? 405 : 404,
        body: { error: { code, messages: errorMessages(code) },
          screen: webhookErrorScreen(code, locale) } };
    } catch (e) {
      const code = e.code ?? "INTERNAL";
      const details = e.details ? { details: e.details } : {};
      return { status: e.status ?? 500,
        body: { error: { code, messages: errorMessages(code), ...details },
          screen: webhookErrorScreen(code, locale) } };
    }
  };
}
