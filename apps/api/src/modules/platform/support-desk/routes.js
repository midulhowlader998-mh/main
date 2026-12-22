// ধাপ ৭৯৩ পথ-কারখানা: যৌথ সার্ভারে যুক্ত করা সমন্বয়কারীর কাজ।
// ভাড়াটে/অভিনেতা/ভূমিকা হোস্ট অধিবেশন থেকে; দেহ থেকে কখনো নয়।
// খণ্ডের API (POST /api/support/tickets ইত্যাদি) এই নাম-স্থানের নিচে
// বসে, যাতে বিদ্যমান ভাড়াটে-হেল্পডেস্কের পথের সঙ্গে সংঘর্ষ না হয়।
import { errorMessages } from "./errors.js";
import { supportDeskScreen, supportDeskErrorScreen } from "./screen.js";
const dec = (v) => { try { return decodeURIComponent(v); } catch { return v; } };
export const SUPPORT_DESK_ROUTES = Object.freeze([
  "POST /api/platform/support-desk/tickets",
  "GET /api/platform/support-desk/tickets",
  "GET /api/platform/support-desk/tickets/:id",
  "POST /api/platform/support-desk/tickets/:id/reply",
  "POST /api/platform/support-desk/tickets/:id/note",
  "POST /api/platform/support-desk/tickets/:id/assign",
  "POST /api/platform/support-desk/tickets/:id/status",
  "POST /api/platform/support-desk/tickets/:id/escalate",
  "POST /api/platform/support-desk/tickets/:id/duplicate",
  "POST /api/platform/support-desk/tickets/:id/withdraw",
  "POST /api/platform/support-desk/tickets/:id/reopen",
  "POST /api/platform/support-desk/tickets/:id/rate",
  "POST /api/platform/support-desk/tickets/:id/attachments",
  "GET /api/platform/support-desk/tickets/:id/attachments/:attachmentId",
  "GET /api/platform/support-desk/articles",
  "GET /api/platform/support-desk/articles/:slug",
  "POST /api/platform/support-desk/articles",
  "POST /api/platform/support-desk/articles/:slug/publish",
  "POST /api/platform/support-desk/articles/:slug/withdraw",
  "POST /api/platform/support-desk/articles/:slug/feedback",
  "GET /api/platform/support-desk/screen",
  "GET /api/admin/platform/support-desk/audit",
  "GET /api/admin/platform/support-desk/stats",
  "POST /api/admin/platform/support-desk/anonymize",
]);
export function createSupportDeskRoutes(service) {
  return async function handle(
    { method, path, actor = {}, body = {}, query = {} } = {}) {
    const locale = query.locale === "en" ? "en" : "bn";
    const clean = String(path ?? "").split("?")[0];
    const a = { tenantId: actor.tenantId ?? null,
      actorId: actor.actorId ?? null, role: actor.role ?? "member" };
    try {
      const base = "/api/platform/support-desk";
      if (method === "POST" && clean === `${base}/tickets`)
        return { status: 201, body: service.createTicket(a, body) };
      if (method === "GET" && clean === `${base}/tickets`)
        return { status: 200, body: service.listTickets(a, query) };
      if (method === "GET" && clean === `${base}/articles`)
        return { status: 200, body: service.listArticles(a) };
      if (method === "POST" && clean === `${base}/articles`)
        return { status: 201, body: service.createArticle(a, body) };
      if (method === "GET" && clean === `${base}/screen`)
        return { status: 200, body: { screen: supportDeskScreen(
          service.screenData(a), locale) } };
      if (method === "GET"
        && clean === "/api/admin/platform/support-desk/audit")
        return { status: 200, body: service.auditTrail(a) };
      if (method === "GET"
        && clean === "/api/admin/platform/support-desk/stats")
        return { status: 200, body: service.stats(a) };
      if (method === "POST"
        && clean === "/api/admin/platform/support-desk/anonymize")
        return { status: 200, body: service.anonymizeRequester(a, body) };
      let m = clean.match(new RegExp(
        `^${base}/tickets/([^/]+)/attachments/([^/]+)$`));
      if (method === "GET" && m)
        return { status: 200, body: service.attachmentDownload(
          a, dec(m[1]), dec(m[2])) };
      m = clean.match(new RegExp(
        `^${base}/tickets/([^/]+)/`
        + "(reply|note|assign|status|escalate|duplicate|withdraw"
        + "|reopen|rate|attachments)$"));
      if (method === "POST" && m) {
        const fn = { reply: "reply", note: "addInternalNote",
          assign: "assign", status: "changeStatus",
          escalate: "escalate", duplicate: "linkDuplicate",
          withdraw: "withdraw", reopen: "reopen", rate: "rate",
          attachments: "addAttachment" }[m[2]];
        return { status: m[2] === "attachments" ? 201 : 200,
          body: service[fn](a, dec(m[1]), body) };
      }
      m = clean.match(new RegExp(
        `^${base}/articles/([^/]+)/(publish|withdraw|feedback)$`));
      if (method === "POST" && m) {
        const fn = { publish: "publishArticle",
          withdraw: "withdrawArticle",
          feedback: "articleFeedback" }[m[2]];
        return { status: 200, body: service[fn](a, dec(m[1]), body) };
      }
      m = clean.match(new RegExp(`^${base}/tickets/([^/]+)$`));
      if (method === "GET" && m)
        return { status: 200, body: service.getTicket(a, dec(m[1])) };
      m = clean.match(new RegExp(`^${base}/articles/([^/]+)$`));
      if (method === "GET" && m)
        return { status: 200, body: service.getArticle(a, dec(m[1])) };
      const known = clean.startsWith(base)
        || clean.startsWith("/api/admin/platform/support-desk");
      const code = known ? "VALIDATION" : "NOT_FOUND";
      return { status: known ? 405 : 404,
        body: { error: { code, messages: errorMessages(code) },
          screen: supportDeskErrorScreen(code, locale) } };
    } catch (e) {
      const code = e.code ?? "INTERNAL";
      const details = e.details ? { details: e.details } : {};
      return { status: e.status ?? 500,
        body: { error: { code, messages: errorMessages(code), ...details },
          screen: supportDeskErrorScreen(code, locale) } };
    }
  };
}
