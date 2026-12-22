// ধাপ ৮১৮ পথ-কারখানা: যৌথ সার্ভারে যুক্ত করা সমন্বয়কারীর কাজ।
// ভাড়াটে/অভিনেতা/ভূমিকা/staffGrant হোস্ট অধিবেশন থেকে; দেহ থেকে
// কখনো নয়। সব পথ /api/platform/load-test/ নাম-স্থানের নিচে, যাতে
// অন্য বিষয়ের পথের সঙ্গে সংঘর্ষ না হয়।
import { errorMessages } from "./errors.js";
import { loadTestScreen, loadTestErrorScreen } from "./screen.js";
const dec = (v) => { try { return decodeURIComponent(v); } catch { return v; } };
export const LOAD_TEST_ROUTES = Object.freeze([
  "POST /api/platform/load-test/plans",
  "GET /api/platform/load-test/plans",
  "GET /api/platform/load-test/plans/:planKey",
  "POST /api/platform/load-test/plans/:planKey/runs",
  "GET /api/platform/load-test/plans/:planKey/runs",
  "POST /api/platform/load-test/plans/:planKey/check",
  "POST /api/platform/load-test/plans/:planKey/approve",
  "POST /api/platform/load-test/plans/:planKey/conditional-accept",
  "POST /api/platform/load-test/plans/:planKey/block",
  "POST /api/platform/load-test/plans/:planKey/revoke",
  "POST /api/platform/load-test/plans/:planKey/withdraw",
  "POST /api/platform/load-test/plans/:planKey/tighten",
  "GET /api/platform/load-test/plans/:planKey/unproven",
  "GET /api/platform/load-test/plans/:planKey/capacity-check",
  "GET /api/platform/load-test/screen",
  "GET /api/admin/platform/load-test/audit",
  "GET /api/admin/platform/load-test/stats",
]);
export function createLoadTestRoutes(service) {
  return async function handle(
    { method, path, actor = {}, body = {}, query = {} } = {}) {
    const locale = query.locale === "en" ? "en" : "bn";
    const clean = String(path ?? "").split("?")[0];
    const a = { tenantId: actor.tenantId ?? null,
      actorId: actor.actorId ?? null, role: actor.role ?? "member",
      staffGrant: actor.staffGrant === true };
    try {
      const base = "/api/platform/load-test";
      if (method === "POST" && clean === `${base}/plans`)
        return { status: 201, body: service.createPlan(a, body) };
      if (method === "GET" && clean === `${base}/plans`)
        return { status: 200, body: service.listPlans(a) };
      if (method === "GET" && clean === `${base}/screen`)
        return { status: 200, body: { screen: loadTestScreen(
          service.screenData(a, query.planKey ?? null), locale) } };
      if (method === "GET"
        && clean === "/api/admin/platform/load-test/audit")
        return { status: 200, body: service.auditTrail(a) };
      if (method === "GET"
        && clean === "/api/admin/platform/load-test/stats")
        return { status: 200, body: service.stats(a) };
      let m = clean.match(new RegExp(
        `^${base}/plans/([^/]+)/(runs|check|approve|`
        + "conditional-accept|block|revoke|withdraw|tighten)$"));
      if (method === "POST" && m) {
        const fn = { runs: "requestRun", check: "checkPlan",
          approve: "approveCapacity",
          "conditional-accept": "conditionalAccept",
          block: "blockPlan", revoke: "revokeApproval",
          withdraw: "withdrawPlan", tighten: "tightenPlan" }[m[2]];
        const result = await service[fn](a, dec(m[1]), body);
        return { status: m[2] === "runs" ? 201 : 200,
          body: result };
      }
      m = clean.match(new RegExp(
        `^${base}/plans/([^/]+)/(runs|unproven|capacity-check)$`));
      if (method === "GET" && m) {
        const fn = { runs: "listRuns", unproven: "unprovenReport",
          "capacity-check": "capacityCheck" }[m[2]];
        return { status: 200, body: service[fn](a, dec(m[1])) };
      }
      m = clean.match(new RegExp(`^${base}/plans/([^/]+)$`));
      if (method === "GET" && m)
        return { status: 200, body: service.getPlan(a, dec(m[1])) };
      const known = clean.startsWith(base)
        || clean.startsWith("/api/admin/platform/load-test");
      const code = known ? "VALIDATION" : "NOT_FOUND";
      return { status: known ? 405 : 404,
        body: { error: { code, messages: errorMessages(code) },
          screen: loadTestErrorScreen(code, locale) } };
    } catch (e) {
      const code = e.code ?? "INTERNAL";
      const details = e.details ? { details: e.details } : {};
      return { status: e.status ?? 500,
        body: { error: { code, messages: errorMessages(code), ...details },
          screen: loadTestErrorScreen(code, locale) } };
    }
  };
}
