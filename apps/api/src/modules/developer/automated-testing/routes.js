// ধাপ ৭৩৩ পথ-কারখানা: যৌথ সার্ভারে যুক্ত করা সমন্বয়কারীর কাজ।
// ভাড়াটে/অভিনেতা/ভূমিকা হোস্ট অধিবেশন থেকে; দেহ থেকে কখনো নয়।
// ধাপ-নথির GET /api/qa/automation/status ও POST .../run এই
// মডিউলে ডেভেলপার-উপসর্গসহ বসেছে, আগের মডিউলগুলোর ধাঁচে।
import { errorMessages } from "./errors.js";
import { automatedTestingScreen, automatedTestingErrorScreen }
  from "./screen.js";
export const AUTOMATED_TESTING_ROUTES = Object.freeze([
  "POST /api/developer/testing/suites",
  "GET /api/developer/testing/suites",
  "GET /api/developer/testing/suites/:id",
  "POST /api/developer/testing/suites/:id/update",
  "POST /api/developer/testing/suites/:id/archive",
  "POST /api/developer/testing/suites/:id/runs",
  "GET /api/developer/testing/suites/:id/runs",
  "GET /api/developer/testing/suites/:id/flaky",
  "GET /api/developer/testing/suites/:id/gate",
  "GET /api/developer/testing/suites/:id/coverage",
  "GET /api/developer/testing/runs",
  "GET /api/developer/testing/runs/:id",
  "POST /api/developer/testing/runs/:id/rerun",
  "GET /api/developer/testing/status",
  "GET /api/developer/testing/screen",
  "POST /api/admin/developer/testing/suites/:id/cases/:caseId/quarantine",
  "POST /api/admin/developer/testing/suites/:id/cases/:caseId/release-quarantine",
  "GET /api/admin/developer/testing/audit",
  "GET /api/admin/developer/testing/stats",
]);
export function createAutomatedTestingRoutes(service) {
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
      if (method === "POST" && clean === "/api/developer/testing/suites")
        return { status: 201, body: service.createSuite(a, callBody) };
      if (method === "GET" && clean === "/api/developer/testing/suites")
        return { status: 200, body: service.listSuites(a) };
      if (method === "GET" && clean === "/api/developer/testing/runs")
        return { status: 200, body: service.listRuns(a,
          { suiteId: query.suiteId ?? null, status: query.status ?? null }) };
      if (method === "GET" && clean === "/api/developer/testing/status")
        return { status: 200, body: service.status(a) };
      if (method === "GET" && clean === "/api/developer/testing/screen") {
        const suites = service.listSuites(a).suites;
        const runs = service.listRuns(a).runs;
        const flaky = suites.flatMap((s) =>
          service.flakyReport(a, s.suiteId).cases
            .map((c) => ({ ...c, suiteId: s.suiteId })));
        const gates = Object.fromEntries(suites.map((s) =>
          [s.suiteId, service.gate(a, s.suiteId)]));
        return { status: 200, body: { screen: automatedTestingScreen(
          { suites, runs, flaky, gates,
            runnerBound: service.runnerBound, role: a.role }, locale) } };
      }
      if (method === "GET" && clean === "/api/admin/developer/testing/audit")
        return { status: 200, body: service.auditTrail(a) };
      if (method === "GET" && clean === "/api/admin/developer/testing/stats")
        return { status: 200, body: service.stats(a) };
      let m = clean.match(
        /^\/api\/admin\/developer\/testing\/suites\/([^/]+)\/cases\/([^/]+)\/(quarantine|release-quarantine)$/);
      if (method === "POST" && m) {
        const suiteId = decodeURIComponent(m[1]);
        const caseId = decodeURIComponent(m[2]);
        return { status: m[3] === "quarantine" ? 201 : 200,
          body: m[3] === "quarantine"
            ? service.quarantine(a, suiteId, caseId, body)
            : service.releaseQuarantine(a, suiteId, caseId, body) };
      }
      m = clean.match(/^\/api\/developer\/testing\/suites\/([^/]+)\/(update|archive|runs|flaky|gate|coverage)$/);
      if (m) {
        const suiteId = decodeURIComponent(m[1]);
        if (method === "POST" && m[2] === "update")
          return { status: 200, body: service.updateSuite(a, suiteId, callBody) };
        if (method === "POST" && m[2] === "archive")
          return { status: 200, body: service.archiveSuite(a, suiteId) };
        if (method === "POST" && m[2] === "runs")
          return { status: 201, body: await service.createRun(a, suiteId, callBody) };
        if (method === "GET" && m[2] === "runs")
          return { status: 200, body: service.listRuns(a, { suiteId }) };
        if (method === "GET" && m[2] === "flaky")
          return { status: 200, body: service.flakyReport(a, suiteId) };
        if (method === "GET" && m[2] === "gate")
          return { status: 200, body: service.gate(a, suiteId) };
        if (method === "GET" && m[2] === "coverage")
          return { status: 200, body: service.coverage(a, suiteId) };
      }
      m = clean.match(/^\/api\/developer\/testing\/runs\/([^/]+)\/rerun$/);
      if (method === "POST" && m)
        return { status: 201, body: await service.rerun(
          a, decodeURIComponent(m[1]), callBody) };
      m = clean.match(/^\/api\/developer\/testing\/runs\/([^/]+)$/);
      if (method === "GET" && m)
        return { status: 200, body: service.runDetail(
          a, decodeURIComponent(m[1])) };
      m = clean.match(/^\/api\/developer\/testing\/suites\/([^/]+)$/);
      if (method === "GET" && m)
        return { status: 200, body: service.suiteDetail(
          a, decodeURIComponent(m[1])) };
      const known = clean.startsWith("/api/developer/testing")
        || clean.startsWith("/api/admin/developer/testing");
      const code = known ? "VALIDATION" : "NOT_FOUND";
      return { status: known ? 405 : 404,
        body: { error: { code, messages: errorMessages(code) },
          screen: automatedTestingErrorScreen(code, locale) } };
    } catch (e) {
      const code = e.code ?? "INTERNAL";
      const details = e.details ? { details: e.details } : {};
      return { status: e.status ?? 500,
        body: { error: { code, messages: errorMessages(code), ...details },
          screen: automatedTestingErrorScreen(code, locale) } };
    }
  };
}
