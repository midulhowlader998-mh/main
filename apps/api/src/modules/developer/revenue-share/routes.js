// ধাপ ৫৯৮ পথ-কারখানা: যৌথ সার্ভারে যুক্ত করা সমন্বয়কারীর কাজ।
// ভাড়াটে/অভিনেতা/ভূমিকা হোস্ট অধিবেশন থেকে; দেহ থেকে কখনো নয়।
import { errorMessages } from "./errors.js";
import { revenueShareScreen, revenueShareErrorScreen } from "./screen.js";
export const REVENUE_SHARE_ROUTES = Object.freeze([
  "GET /api/developer/revenue-share/statement",
  "GET /api/developer/revenue-share/entries",
  "GET /api/developer/revenue-share/rules",
  "GET /api/developer/revenue-share/payouts",
  "POST /api/developer/revenue-share/payouts",
  "POST /api/developer/revenue-share/statements",
  "GET /api/developer/revenue-share/statements/:statementRef",
  "POST /api/admin/developer/revenue-share/rules",
  "POST /api/admin/developer/revenue-share/rules/:proposalRef/approve",
  "POST /api/admin/developer/revenue-share/rules/:proposalRef/reject",
  "POST /api/admin/developer/revenue-share/sales",
  "POST /api/admin/developer/revenue-share/refunds",
  "POST /api/admin/developer/revenue-share/clawbacks/:entryRef/settle",
  "POST /api/admin/developer/revenue-share/payouts/:payoutRef/process",
  "GET /api/admin/developer/revenue-share/entries",
  "GET /api/admin/developer/revenue-share/audit",
  "GET /api/admin/developer/revenue-share/stats",
]);
export function createRevenueShareRoutes(service) {
  return async function handle({ method, path, actor = {}, body = {}, query = {} } = {}) {
    const locale = query.locale === "en" ? "en" : "bn";
    const clean = String(path ?? "").split("?")[0];
    const a = { tenantId: actor.tenantId ?? null, actorId: actor.actorId ?? null,
      role: actor.role ?? "visitor" };
    try {
      if (method === "GET" && clean === "/api/developer/revenue-share/statement") {
        const result = service.statement(a, query);
        const statement = result.statement
          ?? result.statements?.[0] ?? null;
        return { status: 200, body: { ...result,
          screen: revenueShareScreen({ statement, rule: result.rule }, locale) } };
      }
      if (method === "GET" && clean === "/api/developer/revenue-share/entries")
        return { status: 200, body: service.listEntries(a, query) };
      if (method === "GET" && clean === "/api/developer/revenue-share/rules")
        return { status: 200, body: service.getRule(a) };
      if (method === "GET" && clean === "/api/developer/revenue-share/payouts")
        return { status: 200, body: service.listPayouts(a) };
      if (method === "POST" && clean === "/api/developer/revenue-share/payouts")
        return { status: 201, body: service.requestPayout(a, body) };
      if (method === "POST" && clean === "/api/developer/revenue-share/statements")
        return { status: 201, body: service.generateStatement(a, body) };
      if (method === "POST" && clean === "/api/admin/developer/revenue-share/rules")
        return { status: 201, body: service.proposeRule(a, body) };
      if (method === "POST" && clean === "/api/admin/developer/revenue-share/sales")
        return { status: 201, body: await service.recordSale(a, body) };
      if (method === "POST" && clean === "/api/admin/developer/revenue-share/refunds")
        return { status: 201, body: await service.recordRefund(a, body) };
      if (method === "GET" && clean === "/api/admin/developer/revenue-share/entries")
        return { status: 200, body: service.listEntries(a, query) };
      if (method === "GET" && clean === "/api/admin/developer/revenue-share/audit")
        return { status: 200, body: service.auditTrail(a) };
      if (method === "GET" && clean === "/api/admin/developer/revenue-share/stats")
        return { status: 200, body: service.stats(a) };
      let m = clean.match(
        /^\/api\/developer\/revenue-share\/statements\/([^/]+)$/);
      if (method === "GET" && m)
        return { status: 200, body: service.getStatement(a, decodeURIComponent(m[1])) };
      m = clean.match(
        /^\/api\/admin\/developer\/revenue-share\/rules\/([^/]+)\/approve$/);
      if (method === "POST" && m)
        return { status: 200, body: service.approveRule(a, decodeURIComponent(m[1])) };
      m = clean.match(
        /^\/api\/admin\/developer\/revenue-share\/rules\/([^/]+)\/reject$/);
      if (method === "POST" && m)
        return { status: 200, body: service.rejectRule(a, decodeURIComponent(m[1])) };
      m = clean.match(
        /^\/api\/admin\/developer\/revenue-share\/clawbacks\/([^/]+)\/settle$/);
      if (method === "POST" && m)
        return { status: 200, body: service.settleClawback(a, decodeURIComponent(m[1])) };
      m = clean.match(
        /^\/api\/admin\/developer\/revenue-share\/payouts\/([^/]+)\/process$/);
      if (method === "POST" && m)
        return { status: 200, body: await service.processPayout(a, decodeURIComponent(m[1])) };
      const known = clean.startsWith("/api/developer/revenue-share")
        || clean.startsWith("/api/admin/developer/revenue-share");
      const code = known ? "VALIDATION" : "NOT_FOUND";
      return { status: known ? 405 : 404,
        body: { error: { code, messages: errorMessages(code) },
          screen: revenueShareErrorScreen(code, locale) } };
    } catch (e) {
      const code = e.code ?? "INTERNAL";
      return { status: e.status ?? 500,
        body: { error: { code, messages: errorMessages(code) },
          screen: revenueShareErrorScreen(code, locale) } };
    }
  };
}
