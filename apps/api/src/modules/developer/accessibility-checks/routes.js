// ধাপ ৭১৮ পথ-কারখানা: যৌথ সার্ভারে যুক্ত করা সমন্বয়কারীর কাজ।
// ভাড়াটে/অভিনেতা/ভূমিকা হোস্ট অধিবেশন থেকে; দেহ থেকে কখনো নয়।
// খণ্ডের API (PUT /me/accessibility, GET /design/a11y-report) এই
// নাম-স্থানের নিচে বসে, যাতে অন্য বিষয়ের পথের সঙ্গে সংঘর্ষ না হয়।
import { errorMessages } from "./errors.js";
import { accessibilityScreen, accessibilityErrorScreen } from "./screen.js";
const dec = (v) => { try { return decodeURIComponent(v); } catch { return v; } };
export const ACCESSIBILITY_ROUTES = Object.freeze([
  "POST /api/developer/accessibility-checks/audits",
  "GET /api/developer/accessibility-checks/reports",
  "GET /api/developer/accessibility-checks/reports/:reportId",
  "GET /api/developer/accessibility-checks/publish-gate",
  "GET /api/developer/accessibility-checks/tasks",
  "GET /api/developer/accessibility-checks/tasks/:taskId",
  "POST /api/developer/accessibility-checks/tasks/:taskId/assign",
  "POST /api/developer/accessibility-checks/tasks/:taskId/start",
  "POST /api/developer/accessibility-checks/tasks/:taskId/resolve",
  "POST /api/developer/accessibility-checks/tasks/:taskId/reopen",
  "POST /api/developer/accessibility-checks/tasks/:taskId/waive",
  "GET /api/developer/accessibility-checks/preferences",
  "PUT /api/developer/accessibility-checks/preferences",
  "GET /api/developer/accessibility-checks/screen",
  "GET /api/admin/developer/accessibility-checks/audit",
  "GET /api/admin/developer/accessibility-checks/stats",
]);
export function createAccessibilityRoutes(service) {
  return async function handle(
    { method, path, actor = {}, body = {}, query = {} } = {}) {
    const locale = query.locale === "en" ? "en" : "bn";
    const clean = String(path ?? "").split("?")[0];
    const a = { tenantId: actor.tenantId ?? null,
      actorId: actor.actorId ?? null, role: actor.role ?? "member" };
    try {
      const base = "/api/developer/accessibility-checks";
      if (method === "POST" && clean === `${base}/audits`)
        return { status: 201, body: service.createAudit(a, body) };
      if (method === "GET" && clean === `${base}/reports`)
        return { status: 200, body: service.listReports(a,
          { subjectType: query.subjectType, subjectId: query.subjectId }) };
      if (method === "GET" && clean === `${base}/publish-gate`)
        return { status: 200, body: service.publishGate(a,
          { subjectType: query.subjectType, subjectId: query.subjectId,
            subjectVersion: query.subjectVersion }) };
      if (method === "GET" && clean === `${base}/tasks`)
        return { status: 200, body: service.listTasks(a,
          { status: query.status, severity: query.severity,
            reportId: query.reportId }) };
      if (method === "GET" && clean === `${base}/preferences`)
        return { status: 200, body: service.getPreferences(a) };
      if (method === "PUT" && clean === `${base}/preferences`)
        return { status: 200, body: service.setPreferences(a, body) };
      if (method === "GET" && clean === `${base}/screen`)
        return { status: 200, body: { screen:
          accessibilityScreen(service.screenData(a), locale) } };
      if (method === "GET"
        && clean === "/api/admin/developer/accessibility-checks/audit")
        return { status: 200, body: service.auditTrail(a) };
      if (method === "GET"
        && clean === "/api/admin/developer/accessibility-checks/stats")
        return { status: 200, body: service.stats(a) };
      let m = clean.match(new RegExp(
        `^${base}/tasks/([^/]+)/`
        + "(assign|start|resolve|reopen|waive)$"));
      if (method === "POST" && m) {
        const taskId = dec(m[1]);
        const fn = { assign: "assignTask", start: "startTask",
          resolve: "resolveTask", reopen: "reopenTask",
          waive: "waiveTask" }[m[2]];
        return { status: 200, body: service[fn](a, taskId, body) };
      }
      m = clean.match(new RegExp(`^${base}/tasks/([^/]+)$`));
      if (method === "GET" && m)
        return { status: 200, body: service.getTask(a, dec(m[1])) };
      m = clean.match(new RegExp(`^${base}/reports/([^/]+)$`));
      if (method === "GET" && m)
        return { status: 200, body: service.getReport(a, dec(m[1])) };
      const known = clean.startsWith(base)
        || clean.startsWith("/api/admin/developer/accessibility-checks");
      const code = known ? "VALIDATION" : "NOT_FOUND";
      return { status: known ? 405 : 404,
        body: { error: { code, messages: errorMessages(code) },
          screen: accessibilityErrorScreen(code, locale) } };
    } catch (e) {
      const code = e.code ?? "INTERNAL";
      const details = e.details ? { details: e.details } : {};
      return { status: e.status ?? 500,
        body: { error: { code, messages: errorMessages(code), ...details },
          screen: accessibilityErrorScreen(code, locale) } };
    }
  };
}
