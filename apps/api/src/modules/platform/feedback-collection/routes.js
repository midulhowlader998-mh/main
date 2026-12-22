// ধাপ ৮১৩ পথ-কারখানা: যৌথ সার্ভারে যুক্ত করা সমন্বয়কারীর কাজ।
// ভাড়াটে/অভিনেতা/সদস্যপদ/staff grant হোস্ট অধিবেশন থেকে; দেহ থেকে
// কখনো নয়। খণ্ডের API (POST /feedback, GET /feedback/mine,
// PATCH /feedback/:id/triage, POST /feedback/:id/response) এই
// নাম-স্থানের নিচে বসে, যাতে অন্য বিষয়ের পথের সঙ্গে সংঘর্ষ না হয়।
import { errorMessages } from "./errors.js";
import { feedbackCollectionScreen,
  feedbackCollectionErrorScreen } from "./screen.js";
const dec = (v) => { try { return decodeURIComponent(v); } catch { return v; } };
export const FEEDBACK_COLLECTION_ROUTES = Object.freeze([
  "POST /api/platform/feedback-collection/items",
  "GET /api/platform/feedback-collection/items/mine",
  "GET /api/platform/feedback-collection/items/:id",
  "GET /api/platform/feedback-collection/queue",
  "POST /api/platform/feedback-collection/items/:id/triage",
  "POST /api/platform/feedback-collection/items/:id/responses",
  "POST /api/platform/feedback-collection/items/:id/reopen",
  "POST /api/platform/feedback-collection/items/:id/close",
  "POST /api/platform/feedback-collection/items/:id/link-duplicate",
  "POST /api/platform/feedback-collection/items/:id/withdraw",
  "GET /api/platform/feedback-collection/stats",
  "GET /api/platform/feedback-collection/screen",
  "GET /api/admin/platform/feedback-collection/audit",
]);
export function createFeedbackCollectionRoutes(service) {
  return async function handle(
    { method, path, actor = {}, body = {}, query = {} } = {}) {
    const locale = query.locale === "en" ? "en" : "bn";
    const clean = String(path ?? "").split("?")[0];
    const a = { tenantId: actor.tenantId ?? null,
      actorId: actor.actorId ?? null, role: actor.role ?? "member",
      membership: actor.membership ?? null,
      staffGrant: actor.staffGrant ?? null };
    try {
      const base = "/api/platform/feedback-collection";
      if (method === "POST" && clean === `${base}/items`)
        return { status: 201, body: service.submit(a, body) };
      if (method === "GET" && clean === `${base}/items/mine`)
        return { status: 200, body: service.myItems(a) };
      if (method === "GET" && clean === `${base}/queue`)
        return { status: 200, body: service.queue(a) };
      if (method === "GET" && clean === `${base}/stats`)
        return { status: 200, body: service.stats(a) };
      if (method === "GET" && clean === `${base}/screen`)
        return { status: 200, body: { screen: feedbackCollectionScreen(
          service.screenData(a), locale) } };
      if (method === "GET"
        && clean === "/api/admin/platform/feedback-collection/audit")
        return { status: 200, body: service.auditTrail(a) };
      let m = clean.match(new RegExp(
        `^${base}/items/([^/]+)/`
        + "(triage|responses|reopen|close|link-duplicate|withdraw)$"));
      if (method === "POST" && m) {
        const fn = { triage: "triage", responses: "respond",
          reopen: "reopen", close: "close",
          "link-duplicate": "linkDuplicate",
          withdraw: "withdraw" }[m[2]];
        return { status: 200,
          body: await service[fn](a, dec(m[1]), body) };
      }
      m = clean.match(new RegExp(`^${base}/items/([^/]+)$`));
      if (method === "GET" && m)
        return { status: 200, body: service.getItem(a, dec(m[1])) };
      const known = clean.startsWith(base)
        || clean.startsWith("/api/admin/platform/feedback-collection");
      const code = known ? "VALIDATION" : "NOT_FOUND";
      return { status: known ? 405 : 404,
        body: { error: { code, messages: errorMessages(code) },
          screen: feedbackCollectionErrorScreen(code, locale) } };
    } catch (e) {
      const code = e.code ?? "INTERNAL";
      const details = e.details ? { details: e.details } : {};
      return { status: e.status ?? 500,
        body: { error: { code, messages: errorMessages(code), ...details },
          screen: feedbackCollectionErrorScreen(code, locale) } };
    }
  };
}
