// ধাপ ৭৬৩ পথ-কারখানা: যৌথ সার্ভারে যুক্ত করা সমন্বয়কারীর কাজ।
// ভাড়াটে/অভিনেতা/ভূমিকা হোস্ট অধিবেশন থেকে; দেহ থেকে কখনো নয়।
import { errorMessages } from "./errors.js";
import { alertingScreen, alertingErrorScreen } from "./screen.js";
export const ALERTING_ROUTES = Object.freeze([
  "GET /api/platform/alerting/alerts",
  "GET /api/platform/alerting/alerts/:alertRef",
  "GET /api/platform/alerting/rules",
  "GET /api/platform/alerting/health",
  "GET /api/platform/alerting/summary",
  "PUT /api/admin/platform/alerting/rules/:ruleKey",
  "POST /api/platform/alerting/rules/:ruleKey/evaluate",
  "POST /api/platform/alerting/evaluate-all",
  "POST /api/platform/alerting/alerts/:alertRef/ack",
  "POST /api/platform/alerting/alerts/:alertRef/escalate",
  "POST /api/platform/alerting/alerts/:alertRef/resolve",
  "GET /api/admin/platform/alerting/audit",
  "GET /api/admin/platform/alerting/stats",
]);
export function createAlertingRoutes(service) {
  return async function handle({ method, path, actor = {}, body = {},
    query = {} } = {}) {
    const locale = query.locale === "en" ? "en" : "bn";
    const clean = String(path ?? "").split("?")[0];
    const a = { tenantId: actor.tenantId ?? null,
      actorId: actor.actorId ?? null, role: actor.role ?? "visitor" };
    const screenOf = (result) => {
      const rules = service.listRules(a);
      const health = service.health(a);
      return alertingScreen({ alerts: result.alerts ?? [],
        rules: rules.rules, health: health.health,
        signalBound: result.signalBound ?? rules.signalBound,
        notificationBound: result.notificationBound
          ?? rules.notificationBound }, locale);
    };
    try {
      if (method === "GET" && clean === "/api/platform/alerting/alerts") {
        const result = service.listAlerts(a, query);
        return { status: 200, body: { ...result, screen: screenOf(result) } };
      }
      if (method === "GET" && clean === "/api/platform/alerting/rules")
        return { status: 200, body: service.listRules(a) };
      if (method === "GET" && clean === "/api/platform/alerting/health")
        return { status: 200, body: service.health(a) };
      if (method === "GET" && clean === "/api/platform/alerting/summary") {
        const result = service.summary(a);
        const alerts = service.listAlerts(a);
        return { status: 200, body: { ...result,
          screen: screenOf({ ...alerts,
            signalBound: result.signalBound,
            notificationBound: result.notificationBound }) } };
      }
      if (method === "POST" && clean === "/api/platform/alerting/evaluate-all")
        return { status: 200, body: await service.evaluateAll(a, body) };
      if (method === "GET" && clean === "/api/admin/platform/alerting/audit")
        return { status: 200, body: service.auditTrail(a) };
      if (method === "GET" && clean === "/api/admin/platform/alerting/stats")
        return { status: 200, body: service.stats(a) };
      let m = clean.match(
        /^\/api\/admin\/platform\/alerting\/rules\/([^/]+)$/);
      if (method === "PUT" && m) {
        const result = service.upsertRule(a, decodeURIComponent(m[1]), body);
        return { status: result.created ? 201 : 200, body: result };
      }
      m = clean.match(
        /^\/api\/platform\/alerting\/rules\/([^/]+)\/evaluate$/);
      if (method === "POST" && m)
        return { status: 200, body: await service.evaluate(
          a, decodeURIComponent(m[1]), body) };
      m = clean.match(
        /^\/api\/platform\/alerting\/alerts\/([^/]+)\/ack$/);
      if (method === "POST" && m)
        return { status: 200, body: service.acknowledge(
          a, decodeURIComponent(m[1]), body) };
      m = clean.match(
        /^\/api\/platform\/alerting\/alerts\/([^/]+)\/escalate$/);
      if (method === "POST" && m)
        return { status: 200, body: await service.escalate(
          a, decodeURIComponent(m[1]), body) };
      m = clean.match(
        /^\/api\/platform\/alerting\/alerts\/([^/]+)\/resolve$/);
      if (method === "POST" && m)
        return { status: 200, body: service.resolve(
          a, decodeURIComponent(m[1]), body) };
      m = clean.match(/^\/api\/platform\/alerting\/alerts\/([^/]+)$/);
      if (method === "GET" && m)
        return { status: 200, body: service.alertDetail(
          a, decodeURIComponent(m[1])) };
      const known = clean.startsWith("/api/platform/alerting")
        || clean.startsWith("/api/admin/platform/alerting");
      const code = known ? "VALIDATION" : "NOT_FOUND";
      return { status: known ? 405 : 404,
        body: { error: { code, messages: errorMessages(code) },
          screen: alertingErrorScreen(code, locale) } };
    } catch (e) {
      const code = e.code ?? "INTERNAL";
      return { status: e.status ?? 500,
        body: { error: { code, messages: errorMessages(code),
          ...(e.details ? { details: e.details } : {}) },
          screen: alertingErrorScreen(code, locale) } };
    }
  };
}
