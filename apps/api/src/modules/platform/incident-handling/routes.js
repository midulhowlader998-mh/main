// ধাপ ৭৫৮ পথ-কারখানা: যৌথ সার্ভারে যুক্ত করা সমন্বয়কারীর কাজ।
// ভাড়াটে/অভিনেতা/ভূমিকা হোস্ট অধিবেশন থেকে; দেহ থেকে কখনো নয়।
// সময়রেখা মোছা/বদলানোর কোনো পথ নেই — append-only।
import { errorMessages } from "./errors.js";
import { incidentHandlingScreen, incidentHandlingErrorScreen }
  from "./screen.js";
export const INCIDENT_HANDLING_ROUTES = Object.freeze([
  "POST /api/platform/incidents",
  "GET /api/platform/incidents",
  "GET /api/platform/incidents/status",
  "GET /api/platform/incidents/screen",
  "GET /api/platform/incidents/:id",
  "GET /api/platform/incidents/:id/timeline",
  "POST /api/platform/incidents/:id/timeline",
  "GET /api/platform/incidents/:id/timeline/verify",
  "POST /api/platform/incidents/:id/commander",
  "POST /api/platform/incidents/:id/transition",
  "POST /api/platform/incidents/:id/severity",
  "POST /api/platform/incidents/:id/child-safety-escalation",
  "POST /api/platform/incidents/:id/child-safety-clearance",
  "POST /api/platform/incidents/:id/status-updates",
  "GET /api/platform/incidents/:id/status-updates",
  "POST /api/platform/incidents/:id/postmortem",
  "POST /api/platform/incidents/:id/postmortem/approve",
  "POST /api/platform/incidents/:id/actions",
  "POST /api/platform/incidents/:id/actions/:actionId/complete",
  "POST /api/platform/incidents/:id/actions/:actionId/waive",
  "GET /api/admin/platform/incidents/audit",
  "GET /api/admin/platform/incidents/stats",
]);
export function createIncidentHandlingRoutes(service) {
  return async function handle({ method, path, actor = {},
    headers = {}, body = {}, query = {} } = {}) {
    const locale = query.locale === "en" ? "en" : "bn";
    const clean = String(path ?? "").split("?")[0];
    const a = { tenantId: actor.tenantId ?? null,
      actorId: actor.actorId ?? null, role: actor.role ?? "support" };
    const idemHeader = headers["idempotency-key"]
      ?? headers["Idempotency-Key"];
    const callBody = idemHeader && body && typeof body === "object"
      && !Array.isArray(body)
      ? { ...body, idempotencyKey: idemHeader } : body;
    try {
      if (method === "POST" && clean === "/api/platform/incidents")
        return { status: 201,
          body: await service.createIncident(a, callBody) };
      if (method === "GET" && clean === "/api/platform/incidents")
        return { status: 200, body: service.listIncidents(a,
          { status: query.status ?? null,
            severity: query.severity ?? null,
            category: query.category ?? null }) };
      if (method === "GET" && clean === "/api/platform/incidents/status")
        return { status: 200, body: service.publicStatus(a) };
      if (method === "GET" && clean === "/api/platform/incidents/screen") {
        const incidents = service.listIncidents(a).incidents;
        return { status: 200, body: { screen: incidentHandlingScreen(
          { incidents,
            notificationBound: service.notificationBound,
            role: a.role }, locale) } };
      }
      if (method === "GET"
        && clean === "/api/admin/platform/incidents/audit")
        return { status: 200, body: service.auditTrail(a) };
      if (method === "GET"
        && clean === "/api/admin/platform/incidents/stats")
        return { status: 200, body: service.stats(a) };
      let m = clean.match(
        /^\/api\/platform\/incidents\/([^/]+)\/actions\/([^/]+)\/(complete|waive)$/);
      if (method === "POST" && m) {
        const fn = m[3] === "complete"
          ? "completeAction" : "waiveAction";
        return { status: 200, body: service[fn](a,
          decodeURIComponent(m[1]), decodeURIComponent(m[2]), body) };
      }
      m = clean.match(/^\/api\/platform\/incidents\/([^/]+)\/(.+)$/);
      if (m) {
        const id = decodeURIComponent(m[1]);
        const sub = m[2];
        if (method === "GET" && sub === "timeline")
          return { status: 200, body: service.timeline(a, id) };
        if (method === "GET" && sub === "timeline/verify")
          return { status: 200, body: service.verifyTimeline(a, id) };
        if (method === "GET" && sub === "status-updates")
          return { status: 200, body: service.listStatusUpdates(a, id) };
        if (method === "POST" && sub === "timeline")
          return { status: 201,
            body: service.addTimelineEntry(a, id, body) };
        if (method === "POST" && sub === "commander")
          return { status: 200,
            body: service.assignCommander(a, id, body) };
        if (method === "POST" && sub === "transition")
          return { status: 200,
            body: await service.transition(a, id, body) };
        if (method === "POST" && sub === "severity")
          return { status: 200,
            body: await service.changeSeverity(a, id, body) };
        if (method === "POST" && sub === "child-safety-escalation")
          return { status: 200,
            body: await service.escalateChildSafety(a, id, body) };
        if (method === "POST" && sub === "child-safety-clearance")
          return { status: 200,
            body: await service.clearChildSafety(a, id, body) };
        if (method === "POST" && sub === "status-updates")
          return { status: 201,
            body: await service.publishStatusUpdate(a, id, body) };
        if (method === "POST" && sub === "postmortem")
          return { status: 200,
            body: service.submitPostmortem(a, id, body) };
        if (method === "POST" && sub === "postmortem/approve")
          return { status: 200,
            body: service.approvePostmortem(a, id, body) };
        if (method === "POST" && sub === "actions")
          return { status: 201, body: service.addAction(a, id, body) };
      }
      m = clean.match(/^\/api\/platform\/incidents\/([^/]+)$/);
      if (method === "GET" && m)
        return { status: 200, body: service.incidentDetail(a,
          decodeURIComponent(m[1])) };
      const known = clean.startsWith("/api/platform/incidents")
        || clean.startsWith("/api/admin/platform/incidents");
      const code = known ? "VALIDATION" : "NOT_FOUND";
      return { status: known ? 405 : 404,
        body: { error: { code, messages: errorMessages(code) },
          screen: incidentHandlingErrorScreen(code, locale) } };
    } catch (e) {
      const code = e.code ?? "INTERNAL";
      const details = e.details ? { details: e.details } : {};
      return { status: e.status ?? 500,
        body: { error: { code, messages: errorMessages(code),
          ...details },
          screen: incidentHandlingErrorScreen(code, locale) } };
    }
  };
}
