// ধাপ ৫৭৮ প্রান্তবিন্দু কারখানা — ভাগ করা সার্ভারে এখানে যুক্ত নয়;
// সমন্বয়কারী বসাবেন। ভাড়াটে/অভিনেতা/ভূমিকা শুধু হোস্ট অধিবেশন থেকে;
// মূল অংশে (body) কপি এলে সেবা প্রত্যাখ্যান করে।
import { errorMessages } from "./errors.js";
import { reviewQueueScreen, reviewFeedbackScreen, reviewErrorScreen } from "./screen.js";

export const REVIEW_QUEUE_ROUTES = Object.freeze([
  "POST /api/developer/review-queue",
  "GET /api/developer/review-queue/mine",
  "GET /api/developer/submissions/:id/feedback",
  "GET /api/developer/submissions/:id/feedback/screen",
  "POST /api/developer/submissions/:id/resubmit",
  "POST /api/developer/submissions/:id/withdraw",
  "GET /api/admin/review-queue",
  "GET /api/admin/review-queue/screen",
  "GET /api/admin/review-queue/:id",
  "POST /api/admin/review-queue/:id/claim",
  "POST /api/admin/review-queue/:id/assign",
  "POST /api/admin/review-queue/:id/release",
  "POST /api/admin/review-queue/:id/coi",
  "POST /api/admin/review-queue/:id/priority",
  "POST /api/admin/review-queue/:id/comment",
  "POST /api/admin/review-queue/:id/escalate",
  "POST /api/admin/review-queue/:id/decision",
  "GET /api/admin/review-queue/stats",
  "GET /api/admin/review-queue/audit",
]);

export function createReviewQueueRoutes(service) {
  const actorOf = (c) => ({
    tenantId: c.tenantId ?? null, actorId: c.actorId ?? null,
    role: c.role ?? "developer",
  });
  return async function handle({ method, path, actor = {}, body = {}, query = {} } = {}) {
    const locale = query.locale === "en" ? "en" : "bn";
    const clean = String(path ?? "").split("?")[0];
    const a = actorOf(actor);
    try {
      if (method === "POST" && clean === "/api/developer/review-queue")
        return { status: 201, body: service.enqueue(a, body) };
      if (method === "GET" && clean === "/api/developer/review-queue/mine")
        return { status: 200, body: service.myItems(a) };
      if (method === "GET" && clean === "/api/admin/review-queue")
        return { status: 200, body: await service.listQueue(a, query) };
      if (method === "GET" && clean === "/api/admin/review-queue/screen") {
        const result = await service.listQueue(a, query);
        return { status: 200, body: { screen: reviewQueueScreen(result, locale), total: result.total } };
      }
      if (method === "GET" && clean === "/api/admin/review-queue/stats")
        return { status: 200, body: await service.stats(a) };
      if (method === "GET" && clean === "/api/admin/review-queue/audit")
        return { status: 200, body: service.auditTrail(a) };

      const feedback = clean.match(
        /^\/api\/developer\/submissions\/([^/]+)\/(feedback(?:\/screen)?|resubmit|withdraw)$/);
      if (feedback) {
        const id = decodeURIComponent(feedback[1]);
        const action = feedback[2];
        if (method === "GET" && action === "feedback")
          return { status: 200, body: service.feedback(a, id) };
        if (method === "GET" && action === "feedback/screen")
          return { status: 200, body: { screen: reviewFeedbackScreen(service.feedback(a, id), locale) } };
        if (method === "POST" && action === "resubmit")
          return { status: 200, body: service.resubmit(a, id, body) };
        if (method === "POST" && action === "withdraw")
          return { status: 200, body: service.withdraw(a, id, body) };
      }

      const itemAction = clean.match(
        /^\/api\/admin\/review-queue\/([^/]+)(?:\/(claim|assign|release|coi|priority|comment|escalate|decision))?$/);
      if (itemAction) {
        const id = decodeURIComponent(itemAction[1]);
        const action = itemAction[2] ?? null;
        if (method === "GET" && action === null)
          return { status: 200, body: await service.getQueueItem(a, id) };
        if (method === "POST" && action === "claim")
          return { status: 200, body: await service.claim(a, id, body) };
        if (method === "POST" && action === "assign")
          return { status: 200, body: await service.assign(a, id, body) };
        if (method === "POST" && action === "release")
          return { status: 200, body: await service.release(a, id, body) };
        if (method === "POST" && action === "coi")
          return { status: 200, body: await service.declareCoi(a, id, body) };
        if (method === "POST" && action === "priority")
          return { status: 200, body: await service.setPriority(a, id, body) };
        if (method === "POST" && action === "comment")
          return { status: 200, body: await service.comment(a, id, body) };
        if (method === "POST" && action === "escalate")
          return { status: 200, body: await service.escalate(a, id, body) };
        if (method === "POST" && action === "decision")
          return { status: 200, body: await service.decide(a, id, body) };
      }

      const known = clean.startsWith("/api/admin/review-queue")
        || clean.startsWith("/api/developer/review-queue")
        || clean.startsWith("/api/developer/submissions");
      const code = known ? "VALIDATION" : "NOT_FOUND";
      return { status: known ? 405 : 404,
        body: { error: { code, messages: errorMessages(code) },
          screen: reviewErrorScreen(code, locale) } };
    } catch (e) {
      const code = e.code ?? "INTERNAL";
      return { status: e.status ?? 500,
        body: { error: { code, messages: errorMessages(code) },
          screen: reviewErrorScreen(code, locale) } };
    }
  };
}
