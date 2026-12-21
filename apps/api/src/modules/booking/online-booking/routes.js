// Route factory (step 538) -- NOT wired into the shared server here; the
// coordinator mounts it. Tenant, actor, role, age band and guardian
// consent come from the host session only; body copies are rejected by
// the service. Join references never appear in listings or errors.
import { errorMessages } from "./errors.js";
import { onlineBookingScreen, onlineBookingErrorScreen } from "./screen.js";

export const ONLINE_BOOKING_ROUTES = Object.freeze([
  "GET /api/online-booking/availability",
  "GET /api/online-booking/availability/screen",
  "POST /api/online-booking/slots",
  "POST /api/online-booking/slots/:id/hold",
  "POST /api/online-booking/slots/:id/waitlist",
  "POST /api/online-booking/slots/:id/close",
  "POST /api/online-booking/slots/:id/cancel-by-provider",
  "POST /api/online-booking/slots/:id/capacity",
  "POST /api/online-booking/slots/:id/rotate-join-ref",
  "GET /api/online-booking/my-bookings",
  "POST /api/online-booking/bookings/:id/confirm",
  "POST /api/online-booking/bookings/:id/cancel",
  "POST /api/online-booking/bookings/:id/reschedule",
  "POST /api/online-booking/bookings/:id/refund",
  "GET /api/online-booking/bookings/:id/join-ref",
  "GET /api/admin/online-booking/audit",
  "GET /api/admin/online-booking/stats",
]);
export function createOnlineBookingRoutes(service) {
  const actorOf = (c) => ({
    tenantId: c.tenantId ?? null, actorId: c.actorId ?? null,
    role: c.role ?? "learner", ageBand: c.ageBand ?? "unknown",
    guardianConsent: c.guardianConsent === true,
  });
  return async function handle({ method, path, actor = {}, body = {}, query = {} } = {}) {
    const locale = query.locale === "en" ? "en" : "bn";
    const clean = String(path ?? "").split("?")[0];
    const a = actorOf(actor);
    try {
      if (method === "GET" && clean === "/api/online-booking/availability")
        return { status: 200, body: service.listAvailability(a, { kind: query.kind }) };
      if (method === "GET" && clean === "/api/online-booking/availability/screen") {
        const result = service.listAvailability(a, { kind: query.kind });
        return { status: 200, body: { screen: onlineBookingScreen(result, locale), total: result.total } };
      }
      if (method === "POST" && clean === "/api/online-booking/slots")
        return { status: 201, body: service.createSlot(a, body) };
      if (method === "GET" && clean === "/api/online-booking/my-bookings")
        return { status: 200, body: service.myBookings(a) };
      if (method === "GET" && clean === "/api/admin/online-booking/audit")
        return { status: 200, body: service.auditTrail(a) };
      if (method === "GET" && clean === "/api/admin/online-booking/stats")
        return { status: 200, body: service.stats(a) };
      const slotAction = clean.match(/^\/api\/online-booking\/slots\/([^/]+)\/(hold|waitlist|close|cancel-by-provider|capacity|rotate-join-ref)$/);
      if (method === "POST" && slotAction) {
        const id = decodeURIComponent(slotAction[1]), action = slotAction[2];
        if (action === "hold") return { status: 201, body: service.hold(a, id, body) };
        if (action === "waitlist") return { status: 201, body: service.joinWaitlist(a, id, body) };
        if (action === "close") return { status: 200, body: service.closeSlot(a, id) };
        if (action === "cancel-by-provider") return { status: 200, body: service.cancelSlotByProvider(a, id) };
        if (action === "capacity") return { status: 200, body: service.setCapacity(a, id, body) };
        return { status: 200, body: service.rotateJoinRef(a, id, body) };
      }
      const bookingAction = clean.match(/^\/api\/online-booking\/bookings\/([^/]+)\/(confirm|cancel|reschedule|refund|join-ref)$/);
      if (bookingAction) {
        const id = decodeURIComponent(bookingAction[1]), action = bookingAction[2];
        if (method === "GET" && action === "join-ref")
          return { status: 200, body: service.getJoinRef(a, id) };
        if (method === "POST" && action === "confirm")
          return { status: 200, body: await service.confirm(a, id, body) };
        if (method === "POST" && action === "cancel")
          return { status: 200, body: service.cancel(a, id, body) };
        if (method === "POST" && action === "reschedule")
          return { status: 200, body: service.reschedule(a, id, body) };
        if (method === "POST" && action === "refund")
          return { status: 200, body: await service.processRefund(a, id, body) };
      }
      const known = clean.startsWith("/api/online-booking") || clean.startsWith("/api/admin/online-booking");
      const code = known ? "VALIDATION" : "NOT_FOUND";
      return { status: known ? 405 : 404,
        body: { error: { code, messages: errorMessages(code) },
          screen: onlineBookingErrorScreen(code, locale) } };
    } catch (e) {
      const code = e.code ?? "INTERNAL";
      return { status: e.status ?? 500,
        body: { error: { code, messages: errorMessages(code) },
          screen: onlineBookingErrorScreen(code, locale) } };
    }
  };
}
