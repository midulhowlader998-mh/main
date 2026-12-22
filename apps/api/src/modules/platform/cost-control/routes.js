// ধাপ ৭৬৮ পথ-কারখানা: যৌথ সার্ভারে যুক্ত করা সমন্বয়কারীর কাজ।
// ভাড়াটে/অভিনেতা/ভূমিকা হোস্ট অধিবেশন থেকে; দেহ থেকে কখনো নয়।
import { errorMessages } from "./errors.js";
import { costControlScreen, costControlErrorScreen } from "./screen.js";
export const COST_CONTROL_ROUTES = Object.freeze([
  "GET /api/platform/cost-control/budgets",
  "GET /api/platform/cost-control/alerts",
  "GET /api/platform/cost-control/alerts/:alertRef",
  "GET /api/platform/cost-control/summary",
  "POST /api/admin/platform/cost-control/budgets",
  "POST /api/admin/platform/cost-control/budgets/:proposalRef/approve",
  "POST /api/admin/platform/cost-control/budgets/:proposalRef/reject",
  "POST /api/platform/cost-control/budgets/:budgetRef/evaluate",
  "POST /api/platform/cost-control/evaluate-all",
  "POST /api/platform/cost-control/alerts/:alertRef/ack",
  "POST /api/platform/cost-control/alerts/:alertRef/resolve",
  "GET /api/admin/platform/cost-control/audit",
  "GET /api/admin/platform/cost-control/stats",
]);
export function createCostControlRoutes(service) {
  return async function handle({ method, path, actor = {}, body = {},
    query = {} } = {}) {
    const locale = query.locale === "en" ? "en" : "bn";
    const clean = String(path ?? "").split("?")[0];
    const a = { tenantId: actor.tenantId ?? null,
      actorId: actor.actorId ?? null, role: actor.role ?? "visitor" };
    const screenOf = (result) => {
      const budgets = service.listBudgets(a);
      const alerts = service.listAlerts(a);
      return costControlScreen({ budgets: budgets.budgets,
        alerts: alerts.alerts,
        usageBound: result.usageBound ?? budgets.usageBound,
        notificationBound: result.notificationBound
          ?? budgets.notificationBound }, locale);
    };
    try {
      if (method === "GET" && clean === "/api/platform/cost-control/budgets") {
        const result = service.listBudgets(a, query);
        return { status: 200, body: { ...result, screen: screenOf(result) } };
      }
      if (method === "GET" && clean === "/api/platform/cost-control/alerts") {
        const result = service.listAlerts(a, query);
        return { status: 200, body: { ...result, screen: screenOf(result) } };
      }
      if (method === "GET" && clean === "/api/platform/cost-control/summary") {
        const result = service.summary(a);
        return { status: 200, body: { ...result, screen: screenOf(result) } };
      }
      if (method === "POST"
        && clean === "/api/admin/platform/cost-control/budgets")
        return { status: 201, body: service.proposeBudget(a, body) };
      if (method === "POST" && clean === "/api/platform/cost-control/evaluate-all")
        return { status: 200, body: await service.evaluateAll(a, body) };
      if (method === "GET" && clean === "/api/admin/platform/cost-control/audit")
        return { status: 200, body: service.auditTrail(a) };
      if (method === "GET" && clean === "/api/admin/platform/cost-control/stats")
        return { status: 200, body: service.stats(a) };
      let m = clean.match(
        /^\/api\/admin\/platform\/cost-control\/budgets\/([^/]+)\/approve$/);
      if (method === "POST" && m)
        return { status: 200,
          body: service.approveBudget(a, decodeURIComponent(m[1])) };
      m = clean.match(
        /^\/api\/admin\/platform\/cost-control\/budgets\/([^/]+)\/reject$/);
      if (method === "POST" && m)
        return { status: 200,
          body: service.rejectBudget(a, decodeURIComponent(m[1])) };
      m = clean.match(
        /^\/api\/platform\/cost-control\/budgets\/([^/]+)\/evaluate$/);
      if (method === "POST" && m)
        return { status: 200, body: await service.evaluate(
          a, decodeURIComponent(m[1]), body) };
      m = clean.match(
        /^\/api\/platform\/cost-control\/alerts\/([^/]+)\/ack$/);
      if (method === "POST" && m)
        return { status: 200, body: service.acknowledge(
          a, decodeURIComponent(m[1]), body) };
      m = clean.match(
        /^\/api\/platform\/cost-control\/alerts\/([^/]+)\/resolve$/);
      if (method === "POST" && m)
        return { status: 200, body: service.resolve(
          a, decodeURIComponent(m[1]), body) };
      m = clean.match(/^\/api\/platform\/cost-control\/alerts\/([^/]+)$/);
      if (method === "GET" && m)
        return { status: 200, body: service.alertDetail(
          a, decodeURIComponent(m[1])) };
      const known = clean.startsWith("/api/platform/cost-control")
        || clean.startsWith("/api/admin/platform/cost-control");
      const code = known ? "VALIDATION" : "NOT_FOUND";
      return { status: known ? 405 : 404,
        body: { error: { code, messages: errorMessages(code) },
          screen: costControlErrorScreen(code, locale) } };
    } catch (e) {
      const code = e.code ?? "INTERNAL";
      return { status: e.status ?? 500,
        body: { error: { code, messages: errorMessages(code),
          ...(e.details ? { details: e.details } : {}) },
          screen: costControlErrorScreen(code, locale) } };
    }
  };
}
