// ধাপ ৭৪৮ পথ-কারখানা: যৌথ সার্ভারে যুক্ত করা সমন্বয়কারীর কাজ।
// ভাড়াটে/অভিনেতা/ভূমিকা হোস্ট অধিবেশন থেকে; দেহ থেকে কখনো নয়।
import { errorMessages } from "./errors.js";
import { defectListScreen, defectListErrorScreen } from "./screen.js";
export const DEFECT_LIST_ROUTES = Object.freeze([
  "GET /api/developer/defect-list/policy",
  "POST /api/developer/defect-list/defects",
  "GET /api/developer/defect-list/defects",
  "GET /api/developer/defect-list/defects/:id",
  "GET /api/developer/defect-list/summary",
  "GET /api/developer/defect-list/publish-gate",
  "POST /api/developer/defect-list/defects/:id/triage",
  "POST /api/developer/defect-list/defects/:id/reassign",
  "POST /api/developer/defect-list/defects/:id/start-fix",
  "POST /api/developer/defect-list/defects/:id/submit-fix",
  "POST /api/developer/defect-list/defects/:id/verify-close",
  "POST /api/developer/defect-list/defects/:id/reopen",
  "POST /api/developer/defect-list/defects/:id/duplicate",
  "POST /api/developer/defect-list/defects/:id/waive",
  "POST /api/developer/defect-list/defects/:id/propose-severity",
  "POST /api/developer/defect-list/defects/:id/decide-severity",
  "POST /api/developer/defect-list/defects/:id/comments",
  "POST /api/developer/defect-list/defects/:id/attachments",
  "GET /api/developer/defect-list/screen",
  "GET /api/admin/developer/defect-list/audit",
  "GET /api/admin/developer/defect-list/stats",
]);
const ACTIONS = Object.freeze({
  triage: "triage", reassign: "reassign", "start-fix": "startFix",
  "submit-fix": "submitFix", reopen: "reopen",
  duplicate: "markDuplicate", waive: "waive",
  "propose-severity": "proposeSeverity",
  "decide-severity": "decideSeverity",
});
export function createDefectListRoutes(service) {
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
    const B = "/api/developer/defect-list";
    const scope = { moduleSlug: query.moduleSlug ?? null,
      releaseSlug: query.releaseSlug ?? null };
    try {
      if (method === "GET" && clean === `${B}/policy`)
        return { status: 200, body: service.policy(a) };
      if (method === "POST" && clean === `${B}/defects`)
        return { status: 201, body: service.createDefect(a, callBody) };
      if (method === "GET" && clean === `${B}/defects`)
        return { status: 200, body: service.listDefects(a, {
          severity: query.severity ?? null, state: query.state ?? null,
          category: query.category ?? null, ...scope,
          assigneeId: query.assigneeId ?? null, q: query.q ?? null }) };
      if (method === "GET" && clean === `${B}/summary`)
        return { status: 200, body: service.summary(a, scope) };
      if (method === "GET" && clean === `${B}/publish-gate`)
        return { status: 200, body: service.publishGate(a, scope) };
      if (method === "GET" && clean === `${B}/screen`) {
        const listed = service.listDefects(a, scope);
        const sum = service.summary(a, scope);
        const gate = (scope.moduleSlug || scope.releaseSlug)
          ? service.publishGate(a, scope) : null;
        return { status: 200, body: { screen: defectListScreen(
          { defects: listed.defects, counts: sum.counts, gate,
            hiddenSensitive: sum.hiddenSensitive,
            verificationBound: service.verificationBound,
            role: a.role }, locale) } };
      }
      if (method === "GET" && clean === "/api/admin/developer/defect-list/audit")
        return { status: 200, body: service.auditTrail(a) };
      if (method === "GET" && clean === "/api/admin/developer/defect-list/stats")
        return { status: 200, body: service.stats(a) };
      let m = clean.match(new RegExp(
        `^${B}/defects/([^/]+)/verify-close$`));
      if (method === "POST" && m)
        return { status: 200, body: await service.verifyClose(
          a, decodeURIComponent(m[1]), body) };
      m = clean.match(new RegExp(
        `^${B}/defects/([^/]+)/(comments|attachments)$`));
      if (method === "POST" && m) {
        const fn = m[2] === "comments" ? "addComment" : "addAttachment";
        return { status: 201, body: service[fn](
          a, decodeURIComponent(m[1]), callBody) };
      }
      m = clean.match(new RegExp(
        `^${B}/defects/([^/]+)/(${Object.keys(ACTIONS).join("|")})$`));
      if (method === "POST" && m)
        return { status: 200, body: service[ACTIONS[m[2]]](
          a, decodeURIComponent(m[1]), body) };
      m = clean.match(new RegExp(`^${B}/defects/([^/]+)$`));
      if (method === "GET" && m)
        return { status: 200, body: service.defectDetail(
          a, decodeURIComponent(m[1])) };
      const known = clean.startsWith(B)
        || clean.startsWith("/api/admin/developer/defect-list");
      const code = known ? "VALIDATION" : "NOT_FOUND";
      return { status: known ? 405 : 404,
        body: { error: { code, messages: errorMessages(code) },
          screen: defectListErrorScreen(code, locale) } };
    } catch (e) {
      const code = e.code ?? "INTERNAL";
      const details = e.details ? { details: e.details } : {};
      return { status: e.status ?? 500,
        body: { error: { code, messages: errorMessages(code), ...details },
          screen: defectListErrorScreen(code, locale) } };
    }
  };
}
