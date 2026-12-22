// ধাপ ৯৪৩ পথ-কারখানা: যৌথ সার্ভারে যুক্ত করা সমন্বয়কারীর কাজ
// (unwired)। ভাড়াটে/অভিনেতা/ভূমিকা হোস্ট অধিবেশন থেকে; দেহ
// থেকে কখনো নয়। খণ্ডের API (POST /api/helpdesk/tickets ইত্যাদি)
// এই নাম-স্থানের নিচে বসে, যাতে অন্য সাপোর্ট পথের সঙ্গে
// সংঘর্ষ না হয়।
import { errorMessages } from "./errors.js";
import { helpdeskScreen, helpdeskErrorScreen } from "./screen.js";
const dec = (v) => { try { return decodeURIComponent(v); } catch { return v; } };
export const HELPDESK_ROUTES = Object.freeze([
  "POST /api/platform/helpdesk/queues",
  "GET /api/platform/helpdesk/queues",
  "GET /api/platform/helpdesk/queues/:id",
  "PATCH /api/platform/helpdesk/queues/:id",
  "POST /api/platform/helpdesk/queues/:id/deactivate",
  "POST /api/platform/helpdesk/queues/:id/reactivate",
  "POST /api/platform/helpdesk/tickets",
  "GET /api/platform/helpdesk/tickets",
  "GET /api/platform/helpdesk/tickets/:id",
  "POST /api/platform/helpdesk/tickets/:id/replies",
  "POST /api/platform/helpdesk/tickets/:id/notes",
  "PATCH /api/platform/helpdesk/tickets/:id",
  "POST /api/platform/helpdesk/tickets/:id/withdraw",
  "POST /api/platform/helpdesk/tickets/:id/reopen",
  "POST /api/platform/helpdesk/tickets/:id/rating",
  "POST /api/platform/helpdesk/tickets/:id/attachments",
  "GET /api/platform/helpdesk/tickets/:id/attachments/:attachmentId",
  "POST /api/platform/helpdesk/tickets/:id/duplicate",
  "GET /api/platform/helpdesk/screen",
  "GET /api/admin/platform/helpdesk/audit",
  "GET /api/admin/platform/helpdesk/stats",
]);
export function createHelpdeskRoutes(service) {
  return async function handle(
    { method, path, actor = {}, body = {}, query = {} } = {}) {
    const locale = query.locale === "en" ? "en" : "bn";
    const clean = String(path ?? "").split("?")[0];
    const a = { tenantId: actor.tenantId ?? null,
      actorId: actor.actorId ?? null, role: actor.role ?? "member" };
    try {
      const base = "/api/platform/helpdesk";
      if (method === "POST" && clean === `${base}/queues`)
        return { status: 201, body: service.createQueue(a, body) };
      if (method === "GET" && clean === `${base}/queues`)
        return { status: 200, body: service.listQueues(a) };
      if (method === "POST" && clean === `${base}/tickets`)
        return { status: 201, body: service.createTicket(a, body) };
      if (method === "GET" && clean === `${base}/tickets`)
        return { status: 200, body: service.listTickets(a, query) };
      if (method === "GET" && clean === `${base}/screen`)
        return { status: 200, body: { screen: helpdeskScreen(
          service.screenData(a), locale) } };
      if (method === "GET"
        && clean === "/api/admin/platform/helpdesk/audit")
        return { status: 200, body: service.auditTrail(a) };
      if (method === "GET"
        && clean === "/api/admin/platform/helpdesk/stats")
        return { status: 200, body: service.stats(a) };
      let m = clean.match(new RegExp(
        `^${base}/queues/([^/]+)/(deactivate|reactivate)$`));
      if (method === "POST" && m)
        return { status: 200, body: m[2] === "deactivate"
          ? service.deactivateQueue(a, dec(m[1]), body)
          : service.reactivateQueue(a, dec(m[1]), body) };
      m = clean.match(new RegExp(`^${base}/queues/([^/]+)$`));
      if (method === "GET" && m)
        return { status: 200, body: service.getQueue(a, dec(m[1])) };
      if (method === "PATCH" && m)
        return { status: 200,
          body: service.updateQueue(a, dec(m[1]), body) };
      m = clean.match(new RegExp(
        `^${base}/tickets/([^/]+)/attachments/([^/]+)$`));
      if (method === "GET" && m)
        return { status: 200, body: service.attachmentDownload(
          a, dec(m[1]), dec(m[2])) };
      m = clean.match(new RegExp(
        `^${base}/tickets/([^/]+)/`
        + "(replies|notes|withdraw|reopen|rating|attachments"
        + "|duplicate)$"));
      if (method === "POST" && m) {
        const fn = { replies: "reply", notes: "addInternalNote",
          withdraw: "withdraw", reopen: "reopen", rating: "rate",
          attachments: "addAttachment",
          duplicate: "linkDuplicate" }[m[2]];
        return { status: m[2] === "attachments" ? 201 : 200,
          body: service[fn](a, dec(m[1]), body) };
      }
      m = clean.match(new RegExp(`^${base}/tickets/([^/]+)$`));
      if (method === "GET" && m)
        return { status: 200, body: service.getTicket(a, dec(m[1])) };
      if (method === "PATCH" && m)
        return { status: 200,
          body: service.patchTicket(a, dec(m[1]), body) };
      const known = clean.startsWith(base)
        || clean.startsWith("/api/admin/platform/helpdesk");
      const code = known ? "VALIDATION" : "NOT_FOUND";
      return { status: known ? 405 : 404,
        body: { error: { code, messages: errorMessages(code) },
          screen: helpdeskErrorScreen(code, locale) } };
    } catch (e) {
      const code = e.code ?? "INTERNAL";
      const details = e.details ? { details: e.details } : {};
      return { status: e.status ?? 500,
        body: { error: { code, messages: errorMessages(code),
            ...details },
          screen: helpdeskErrorScreen(code, locale) } };
    }
  };
}
