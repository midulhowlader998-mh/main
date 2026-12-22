// ধাপ ৭২৮ পথ-কারখানা: যৌথ সার্ভারে যুক্ত করা সমন্বয়কারীর কাজ।
// ভাড়াটে/অভিনেতা/ভূমিকা হোস্ট অধিবেশন থেকে; দেহ থেকে কখনো নয়।
import { errorMessages } from "./errors.js";
import { qaStrategyScreen, qaStrategyErrorScreen } from "./screen.js";
export const QA_STRATEGY_ROUTES = Object.freeze([
  "GET /api/developer/qa-strategy/policy",
  "POST /api/developer/qa-strategy/plans",
  "GET /api/developer/qa-strategy/plans",
  "GET /api/developer/qa-strategy/plans/:slug",
  "PATCH /api/developer/qa-strategy/plans/:slug",
  "POST /api/developer/qa-strategy/plans/:slug/cases",
  "GET /api/developer/qa-strategy/plans/:slug/cases",
  "DELETE /api/developer/qa-strategy/plans/:slug/cases/:caseKey",
  "GET /api/developer/qa-strategy/plans/:slug/coverage",
  "GET /api/developer/qa-strategy/plans/:slug/gates",
  "POST /api/developer/qa-strategy/plans/:slug/submit",
  "POST /api/developer/qa-strategy/plans/:slug/review",
  "POST /api/developer/qa-strategy/plans/:slug/sign-off",
  "POST /api/developer/qa-strategy/plans/:slug/archive",
  "POST /api/developer/qa-strategy/plans/:slug/cases/:caseKey/result",
  "POST /api/developer/qa-strategy/plans/:slug/defects",
  "GET /api/developer/qa-strategy/plans/:slug/defects",
  "POST /api/developer/qa-strategy/plans/:slug/defects/:id/fix",
  "POST /api/developer/qa-strategy/plans/:slug/defects/:id/verify",
  "POST /api/developer/qa-strategy/plans/:slug/defects/:id/reopen",
  "POST /api/developer/qa-strategy/plans/:slug/defects/:id/waive",
  "GET /api/developer/qa-strategy/screen",
  "GET /api/admin/developer/qa-strategy/audit",
  "GET /api/admin/developer/qa-strategy/stats",
]);
export function createQaStrategyRoutes(service) {
  return async function handle({ method, path, actor = {},
    headers = {}, body = {}, query = {} } = {}) {
    const locale = query.locale === "en" ? "en" : "bn";
    const clean = String(path ?? "").split("?")[0];
    const a = { tenantId: actor.tenantId ?? null,
      actorId: actor.actorId ?? null, role: actor.role ?? "qa" };
    const idemHeader = headers["idempotency-key"] ?? headers["Idempotency-Key"];
    const callBody = idemHeader && body && typeof body === "object"
      && !Array.isArray(body)
      ? { ...body, idempotencyKey: idemHeader } : body;
    const B = "/api/developer/qa-strategy";
    try {
      if (method === "GET" && clean === `${B}/policy`)
        return { status: 200, body: service.policy(a) };
      if (method === "POST" && clean === `${B}/plans`)
        return { status: 201, body: service.createPlan(a, callBody) };
      if (method === "GET" && clean === `${B}/plans`)
        return { status: 200, body: service.listPlans(a,
          { state: query.state ?? null,
            moduleSlug: query.moduleSlug ?? null }) };
      if (method === "GET" && clean === `${B}/screen`) {
        const plans = service.listPlans(a).plans;
        return { status: 200, body: { screen: qaStrategyScreen(
          { plans, executionBound: service.executionBound,
            role: a.role }, locale) } };
      }
      if (method === "GET" && clean === "/api/admin/developer/qa-strategy/audit")
        return { status: 200, body: service.auditTrail(a) };
      if (method === "GET" && clean === "/api/admin/developer/qa-strategy/stats")
        return { status: 200, body: service.stats(a) };
      let m = clean.match(new RegExp(
        `^${B}/plans/([^/]+)/cases/([^/]+)/result$`));
      if (method === "POST" && m)
        return { status: 200, body: await service.recordResult(
          a, decodeURIComponent(m[1]), decodeURIComponent(m[2]), body) };
      m = clean.match(new RegExp(
        `^${B}/plans/([^/]+)/defects/([^/]+)/(fix|verify|reopen|waive)$`));
      if (method === "POST" && m) {
        const slug = decodeURIComponent(m[1]);
        const id = decodeURIComponent(m[2]);
        const fn = { fix: "fixDefect", verify: "verifyDefect",
          reopen: "reopenDefect", waive: "waiveDefect" }[m[3]];
        return { status: 200, body: service[fn](a, slug, id, body) };
      }
      m = clean.match(new RegExp(`^${B}/plans/([^/]+)/cases/([^/]+)$`));
      if (method === "DELETE" && m)
        return { status: 200, body: service.removeCase(
          a, decodeURIComponent(m[1]), decodeURIComponent(m[2])) };
      m = clean.match(new RegExp(
        `^${B}/plans/([^/]+)/(cases|coverage|gates|submit|review|sign-off|archive|defects)$`));
      if (m) {
        const slug = decodeURIComponent(m[1]);
        const part = m[2];
        if (part === "cases" && method === "POST")
          return { status: 201, body: service.addCase(a, slug, callBody) };
        if (part === "cases" && method === "GET")
          return { status: 200, body: service.listCases(a, slug) };
        if (part === "coverage" && method === "GET")
          return { status: 200, body: service.coverage(a, slug) };
        if (part === "gates" && method === "GET")
          return { status: 200, body: service.gates(a, slug) };
        if (part === "submit" && method === "POST")
          return { status: 200, body: service.submitPlan(a, slug) };
        if (part === "review" && method === "POST")
          return { status: 200, body: service.reviewPlan(a, slug, body) };
        if (part === "sign-off" && method === "POST")
          return { status: 200, body: service.signOffPlan(a, slug, body) };
        if (part === "archive" && method === "POST")
          return { status: 200, body: service.archivePlan(a, slug, body) };
        if (part === "defects" && method === "POST")
          return { status: 201, body: service.createDefect(a, slug, callBody) };
        if (part === "defects" && method === "GET")
          return { status: 200, body: service.listDefects(a, slug,
            { severity: query.severity ?? null,
              state: query.state ?? null }) };
      }
      m = clean.match(new RegExp(`^${B}/plans/([^/]+)$`));
      if (method === "GET" && m)
        return { status: 200, body: service.planDetail(
          a, decodeURIComponent(m[1])) };
      if (method === "PATCH" && m)
        return { status: 200, body: service.updatePlan(
          a, decodeURIComponent(m[1]), body) };
      const known = clean.startsWith(B)
        || clean.startsWith("/api/admin/developer/qa-strategy");
      const code = known ? "VALIDATION" : "NOT_FOUND";
      return { status: known ? 405 : 404,
        body: { error: { code, messages: errorMessages(code) },
          screen: qaStrategyErrorScreen(code, locale) } };
    } catch (e) {
      const code = e.code ?? "INTERNAL";
      const details = e.details ? { details: e.details } : {};
      return { status: e.status ?? 500,
        body: { error: { code, messages: errorMessages(code), ...details },
          screen: qaStrategyErrorScreen(code, locale) } };
    }
  };
}
