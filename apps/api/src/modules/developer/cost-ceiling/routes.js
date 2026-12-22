// ধাপ ৬৩৮ পথ-কারখানা: যৌথ সার্ভারে যুক্ত করা সমন্বয়কারীর কাজ।
// ভাড়াটে/অভিনেতা/ভূমিকা হোস্ট অধিবেশন থেকে; দেহ থেকে কখনো নয়।
import { errorMessages } from "./errors.js";
import { costCeilingScreen, costCeilingErrorScreen } from "./screen.js";
export const COST_CEILING_ROUTES = Object.freeze([
  "GET /api/developer/cost-ceiling/caps",
  "GET /api/developer/cost-ceiling/alerts",
  "GET /api/developer/cost-ceiling/ledger",
  "GET /api/developer/cost-ceiling/reservations",
  "GET /api/developer/cost-ceiling/summary",
  "POST /api/developer/cost-ceiling/reservations",
  "POST /api/developer/cost-ceiling/reservations/:reservationRef/settle",
  "POST /api/developer/cost-ceiling/reservations/:reservationRef/release",
  "POST /api/admin/developer/cost-ceiling/caps",
  "POST /api/admin/developer/cost-ceiling/caps/:proposalRef/approve",
  "POST /api/admin/developer/cost-ceiling/caps/:proposalRef/reject",
  "GET /api/admin/developer/cost-ceiling/audit",
  "GET /api/admin/developer/cost-ceiling/stats",
]);
export function createCostCeilingRoutes(service) {
  return async function handle({ method, path, actor = {}, body = {}, query = {} } = {}) {
    const locale = query.locale === "en" ? "en" : "bn";
    const clean = String(path ?? "").split("?")[0];
    const a = { tenantId: actor.tenantId ?? null, actorId: actor.actorId ?? null,
      role: actor.role ?? "visitor" };
    try {
      if (method === "GET" && clean === "/api/developer/cost-ceiling/caps") {
        const result = service.listCaps(a, query);
        return { status: 200, body: { ...result,
          screen: costCeilingScreen(result, locale) } };
      }
      if (method === "GET" && clean === "/api/developer/cost-ceiling/alerts")
        return { status: 200, body: service.alerts(a, query) };
      if (method === "GET" && clean === "/api/developer/cost-ceiling/ledger")
        return { status: 200, body: service.listLedger(a, query) };
      if (method === "GET" && clean === "/api/developer/cost-ceiling/reservations")
        return { status: 200, body: service.listReservations(a, query) };
      if (method === "GET" && clean === "/api/developer/cost-ceiling/summary") {
        const result = service.summary(a, query);
        const caps = result.summaries.flatMap((s) => s.caps);
        return { status: 200, body: { ...result,
          screen: costCeilingScreen(
            { caps, providerBound: result.providerBound }, locale) } };
      }
      if (method === "POST" && clean === "/api/developer/cost-ceiling/reservations")
        return { status: 201, body: service.reserve(a, body) };
      if (method === "POST" && clean === "/api/admin/developer/cost-ceiling/caps")
        return { status: 201, body: service.proposeCap(a, body) };
      if (method === "GET" && clean === "/api/admin/developer/cost-ceiling/audit")
        return { status: 200, body: service.auditTrail(a) };
      if (method === "GET" && clean === "/api/admin/developer/cost-ceiling/stats")
        return { status: 200, body: service.stats(a) };
      let m = clean.match(
        /^\/api\/developer\/cost-ceiling\/reservations\/([^/]+)\/settle$/);
      if (method === "POST" && m)
        return { status: 200,
          body: await service.settle(a, decodeURIComponent(m[1]), body) };
      m = clean.match(
        /^\/api\/developer\/cost-ceiling\/reservations\/([^/]+)\/release$/);
      if (method === "POST" && m)
        return { status: 200,
          body: service.release(a, decodeURIComponent(m[1]), body) };
      m = clean.match(
        /^\/api\/admin\/developer\/cost-ceiling\/caps\/([^/]+)\/approve$/);
      if (method === "POST" && m)
        return { status: 200, body: service.approveCap(a, decodeURIComponent(m[1])) };
      m = clean.match(
        /^\/api\/admin\/developer\/cost-ceiling\/caps\/([^/]+)\/reject$/);
      if (method === "POST" && m)
        return { status: 200, body: service.rejectCap(a, decodeURIComponent(m[1])) };
      const known = clean.startsWith("/api/developer/cost-ceiling")
        || clean.startsWith("/api/admin/developer/cost-ceiling");
      const code = known ? "VALIDATION" : "NOT_FOUND";
      return { status: known ? 405 : 404,
        body: { error: { code, messages: errorMessages(code) },
          screen: costCeilingErrorScreen(code, locale) } };
    } catch (e) {
      const code = e.code ?? "INTERNAL";
      return { status: e.status ?? 500,
        body: { error: { code, messages: errorMessages(code),
          ...(e.details ? { details: e.details } : {}) },
          screen: costCeilingErrorScreen(code, locale) } };
    }
  };
}
