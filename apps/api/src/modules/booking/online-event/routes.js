// Route factory (step 548) -- NOT wired into the shared server here; the
// coordinator mounts it. Tenant, actor, role, age band, guardian consent
// and suspension come from the host session only; body copies are
// rejected by the service. Join tokens never appear in listings/errors.
import { errorMessages } from "./errors.js";
import { onlineEventScreen, onlineEventErrorScreen } from "./screen.js";

export const ONLINE_EVENT_ROUTES = Object.freeze([
  "GET /api/online-events",
  "GET /api/online-events/screen",
  "POST /api/online-events",
  "GET /api/online-events/by-slug/:slug",
  "POST /api/online-events/:id/publish",
  "POST /api/online-events/:id/register",
  "POST /api/online-events/:id/waitlist",
  "POST /api/online-events/:id/waitlist/leave",
  "POST /api/online-events/:id/update",
  "POST /api/online-events/:id/close",
  "POST /api/online-events/:id/cancel",
  "POST /api/online-events/:id/suspend-organizer",
  "GET /api/online-events/:id/registrations",
  "GET /api/online-events/:id/attendance",
  "GET /api/online-events/my-registrations",
  "POST /api/online-events/registrations/:id/confirm",
  "POST /api/online-events/registrations/:id/cancel",
  "POST /api/online-events/registrations/:id/refund",
  "GET /api/online-events/registrations/:id/join-link",
  "POST /api/online-events/registrations/:id/rotate-join-link",
  "POST /api/online-events/registrations/:id/revoke-join-link",
  "POST /api/online-events/registrations/:id/check-in",
  "POST /api/online-events/registrations/:id/acknowledge",
  "GET /api/admin/online-events/audit",
  "GET /api/admin/online-events/stats",
]);
export function createOnlineEventRoutes(service) {
  const actorOf = (c) => ({
    tenantId: c.tenantId ?? null, actorId: c.actorId ?? null,
    role: c.role ?? "learner", ageBand: c.ageBand ?? "unknown",
    guardianConsent: c.guardianConsent === true,
    accountSuspended: c.accountSuspended === true,
  });
  return async function handle({ method, path, actor = {}, body = {}, query = {} } = {}) {
    const locale = query.locale === "en" ? "en" : "bn";
    const clean = String(path ?? "").split("?")[0];
    const a = actorOf(actor);
    try {
      if (method === "GET" && clean === "/api/online-events")
        return { status: 200, body: service.listEvents(a, { kind: query.kind }) };
      if (method === "GET" && clean === "/api/online-events/screen") {
        const result = service.listEvents(a, { kind: query.kind });
        return { status: 200, body: { screen: onlineEventScreen(result, locale), total: result.total } };
      }
      if (method === "POST" && clean === "/api/online-events")
        return { status: 201, body: service.createEvent(a, body) };
      if (method === "GET" && clean === "/api/online-events/my-registrations")
        return { status: 200, body: service.myRegistrations(a) };
      if (method === "GET" && clean === "/api/admin/online-events/audit")
        return { status: 200, body: service.auditTrail(a) };
      if (method === "GET" && clean === "/api/admin/online-events/stats")
        return { status: 200, body: service.stats(a) };
      const slug = clean.match(/^\/api\/online-events\/by-slug\/([^/]+)$/);
      if (method === "GET" && slug)
        return { status: 200, body: service.getEventBySlug(a, decodeURIComponent(slug[1])) };
      const reg = clean.match(/^\/api\/online-events\/registrations\/([^/]+)\/(confirm|cancel|refund|join-link|rotate-join-link|revoke-join-link|check-in|acknowledge)$/);
      if (reg) {
        const id = decodeURIComponent(reg[1]), action = reg[2];
        if (method === "GET" && action === "join-link")
          return { status: 200, body: service.getJoinLink(a, id) };
        if (method === "POST" && action === "confirm")
          return { status: 200, body: await service.confirm(a, id, body) };
        if (method === "POST" && action === "cancel")
          return { status: 200, body: service.cancelRegistration(a, id, body) };
        if (method === "POST" && action === "refund")
          return { status: 200, body: await service.processRefund(a, id, body) };
        if (method === "POST" && action === "rotate-join-link")
          return { status: 200, body: service.rotateJoinLink(a, id) };
        if (method === "POST" && action === "revoke-join-link")
          return { status: 200, body: service.revokeJoinLink(a, id) };
        if (method === "POST" && action === "check-in")
          return { status: 201, body: service.checkIn(a, id, body) };
        if (method === "POST" && action === "acknowledge")
          return { status: 200, body: service.acknowledgeChange(a, id) };
      }
      const ev = clean.match(/^\/api\/online-events\/([^/]+)\/(publish|register|waitlist|waitlist\/leave|update|close|cancel|suspend-organizer|registrations|attendance)$/);
      if (ev) {
        const id = decodeURIComponent(ev[1]), action = ev[2];
        if (method === "GET" && action === "registrations")
          return { status: 200, body: service.listRegistrations(a, id) };
        if (method === "GET" && action === "attendance")
          return { status: 200, body: service.attendanceSummary(a, id) };
        if (method === "POST" && action === "publish")
          return { status: 200, body: service.publishEvent(a, id) };
        if (method === "POST" && action === "register")
          return { status: 201, body: service.register(a, id, body) };
        if (method === "POST" && action === "waitlist")
          return { status: 201, body: service.joinWaitlist(a, id, body) };
        if (method === "POST" && action === "waitlist/leave")
          return { status: 200, body: service.leaveWaitlist(a, id) };
        if (method === "POST" && action === "update")
          return { status: 200, body: service.updateEvent(a, id, body) };
        if (method === "POST" && action === "close")
          return { status: 200, body: service.closeEvent(a, id) };
        if (method === "POST" && action === "cancel")
          return { status: 200, body: service.cancelEvent(a, id) };
        if (method === "POST" && action === "suspend-organizer")
          return { status: 200, body: service.suspendOrganizer(a, id) };
      }
      const known = clean.startsWith("/api/online-events") || clean.startsWith("/api/admin/online-events");
      const code = known ? "VALIDATION" : "NOT_FOUND";
      return { status: known ? 405 : 404,
        body: { error: { code, messages: errorMessages(code) },
          screen: onlineEventErrorScreen(code, locale) } };
    } catch (e) {
      const code = e.code ?? "INTERNAL";
      return { status: e.status ?? 500,
        body: { error: { code, messages: errorMessages(code) },
          screen: onlineEventErrorScreen(code, locale) } };
    }
  };
}
