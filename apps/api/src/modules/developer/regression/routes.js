// ধাপ ৭৩৮ পথ-কারখানা: যৌথ সার্ভারে যুক্ত করা সমন্বয়কারীর কাজ।
// ভাড়াটে/অভিনেতা/ভূমিকা হোস্ট অধিবেশন থেকে; দেহ থেকে কখনো নয়।
import { errorMessages } from "./errors.js";
import { regressionScreen, regressionErrorScreen } from "./screen.js";
export const REGRESSION_ROUTES = Object.freeze([
  "POST /api/developer/regression/suites",
  "GET /api/developer/regression/suites",
  "GET /api/developer/regression/suites/:id",
  "POST /api/developer/regression/suites/:id/cases",
  "POST /api/developer/regression/suites/:id/cases/:caseId/remove",
  "GET /api/developer/regression/suites/:id/defect-coverage",
  "POST /api/developer/regression/suites/:id/run",
  "POST /api/developer/regression/suites/:id/baseline",
  "GET /api/developer/regression/runs",
  "GET /api/developer/regression/runs/:id",
  "POST /api/developer/regression/runs/:id/triage",
  "GET /api/developer/regression/subjects/:subjectId/:version/release-gate",
  "GET /api/developer/regression/screen",
  "GET /api/admin/developer/regression/audit",
  "GET /api/admin/developer/regression/stats",
]);
export function createRegressionRoutes(service) {
  return async function handle({ method, path, actor = {},
    headers = {}, body = {}, query = {} } = {}) {
    const locale = query.locale === "en" ? "en" : "bn";
    const clean = String(path ?? "").split("?")[0];
    const a = { tenantId: actor.tenantId ?? null,
      actorId: actor.actorId ?? null, role: actor.role ?? "developer" };
    const idemHeader = headers["idempotency-key"] ?? headers["Idempotency-Key"];
    const callBody = idemHeader && body && typeof body === "object"
      && !Array.isArray(body)
      ? { ...body, idempotencyKey: idemHeader } : body;
    try {
      if (method === "POST" && clean === "/api/developer/regression/suites")
        return { status: 201, body: service.createSuite(a, callBody) };
      if (method === "GET" && clean === "/api/developer/regression/suites")
        return { status: 200, body: service.listSuites(a,
          { tier: query.tier ?? null, subjectId: query.subjectId ?? null }) };
      if (method === "GET" && clean === "/api/developer/regression/runs")
        return { status: 200, body: service.listRuns(a,
          { suiteId: query.suiteId ?? null,
            verdict: query.verdict ?? null }) };
      if (method === "GET" && clean === "/api/developer/regression/screen") {
        const suites = service.listSuites(a).suites;
        const runs = service.listRuns(a).runs;
        const gate = query.subjectId && query.version
          ? service.releaseGate(a, query.subjectId, query.version) : null;
        return { status: 200, body: { screen: regressionScreen(
          { suites, runs, gate, runnerBound: service.runnerBound,
            role: a.role }, locale) } };
      }
      if (method === "GET" && clean === "/api/admin/developer/regression/audit")
        return { status: 200, body: service.auditTrail(a) };
      if (method === "GET" && clean === "/api/admin/developer/regression/stats")
        return { status: 200, body: service.stats(a) };
      let m = clean.match(
        /^\/api\/developer\/regression\/subjects\/([^/]+)\/([^/]+)\/release-gate$/);
      if (method === "GET" && m)
        return { status: 200, body: service.releaseGate(a,
          decodeURIComponent(m[1]), decodeURIComponent(m[2])) };
      m = clean.match(
        /^\/api\/developer\/regression\/suites\/([^/]+)\/cases\/([^/]+)\/remove$/);
      if (method === "POST" && m)
        return { status: 200, body: service.removeCase(a,
          decodeURIComponent(m[1]), decodeURIComponent(m[2]), body) };
      m = clean.match(/^\/api\/developer\/regression\/suites\/([^/]+)\/cases$/);
      if (method === "POST" && m)
        return { status: 201, body: service.addCase(a,
          decodeURIComponent(m[1]), body) };
      m = clean.match(
        /^\/api\/developer\/regression\/suites\/([^/]+)\/defect-coverage$/);
      if (method === "GET" && m)
        return { status: 200, body: service.defectCoverage(a,
          decodeURIComponent(m[1])) };
      m = clean.match(/^\/api\/developer\/regression\/suites\/([^/]+)\/run$/);
      if (method === "POST" && m)
        return { status: 201, body: await service.runSuite(a,
          decodeURIComponent(m[1]), callBody) };
      m = clean.match(
        /^\/api\/developer\/regression\/suites\/([^/]+)\/baseline$/);
      if (method === "POST" && m)
        return { status: 200, body: service.setBaseline(a,
          decodeURIComponent(m[1]), body) };
      m = clean.match(/^\/api\/developer\/regression\/runs\/([^/]+)\/triage$/);
      if (method === "POST" && m)
        return { status: 200, body: service.triageFailure(a,
          decodeURIComponent(m[1]), body) };
      m = clean.match(/^\/api\/developer\/regression\/suites\/([^/]+)$/);
      if (method === "GET" && m)
        return { status: 200, body: service.suiteDetail(a,
          decodeURIComponent(m[1])) };
      m = clean.match(/^\/api\/developer\/regression\/runs\/([^/]+)$/);
      if (method === "GET" && m)
        return { status: 200, body: service.runDetail(a,
          decodeURIComponent(m[1])) };
      const known = clean.startsWith("/api/developer/regression")
        || clean.startsWith("/api/admin/developer/regression");
      const code = known ? "VALIDATION" : "NOT_FOUND";
      return { status: known ? 405 : 404,
        body: { error: { code, messages: errorMessages(code) },
          screen: regressionErrorScreen(code, locale) } };
    } catch (e) {
      const code = e.code ?? "INTERNAL";
      const details = e.details ? { details: e.details } : {};
      return { status: e.status ?? 500,
        body: { error: { code, messages: errorMessages(code), ...details },
          screen: regressionErrorScreen(code, locale) } };
    }
  };
}
