// ধাপ ৯৩৩ পথ-কারখানা: যৌথ সার্ভারে যুক্ত করা সমন্বয়কারীর কাজ
// (unwired)। ভাড়াটে/অভিনেতা/ভূমিকা হোস্ট অধিবেশনের সদস্যপদ থেকে;
// দেহ থেকে কখনো নয়। খণ্ডের API (POST /api/reviews,
// GET /api/reviews/items/{itemId}, POST /api/reviews/{reviewId}/vote,
// POST /api/comparisons, POST /api/reviews/{reviewId}/report)
// এই নাম-স্থানের নিচে বসে।
import { errorMessages } from "./errors.js";
import { reviewCompareScreen, reviewCompareErrorScreen }
  from "./screen.js";
const dec = (v) => { try { return decodeURIComponent(v); } catch { return v; } };
export const REVIEW_COMPARE_ROUTES = Object.freeze([
  "POST /api/platform/review-compare/items",
  "GET /api/platform/review-compare/items",
  "GET /api/platform/review-compare/items/:itemId",
  "PATCH /api/platform/review-compare/items/:itemId",
  "POST /api/platform/review-compare/items/:itemId/withdraw",
  "GET /api/platform/review-compare/items/:itemId/reviews",
  "POST /api/platform/review-compare/reviews",
  "GET /api/platform/review-compare/reviews/:reviewId",
  "PATCH /api/platform/review-compare/reviews/:reviewId",
  "POST /api/platform/review-compare/reviews/:reviewId/withdraw",
  "POST /api/platform/review-compare/reviews/:reviewId/approve",
  "POST /api/platform/review-compare/reviews/:reviewId/reject",
  "POST /api/platform/review-compare/reviews/:reviewId/remove",
  "POST /api/platform/review-compare/reviews/:reviewId/vote",
  "POST /api/platform/review-compare/reviews/:reviewId/report",
  "POST /api/platform/review-compare/reviews/:reviewId/dismiss-reports",
  "POST /api/platform/review-compare/reviews/:reviewId/reply",
  "POST /api/platform/review-compare/reviews/:reviewId/reply/approve",
  "POST /api/platform/review-compare/reviews/:reviewId/reply/reject",
  "POST /api/platform/review-compare/comparisons",
  "GET /api/platform/review-compare/comparisons",
  "GET /api/platform/review-compare/comparisons/:comparisonId",
  "POST /api/platform/review-compare/comparisons/:comparisonId/withdraw",
  "GET /api/platform/review-compare/screen",
  "GET /api/platform/review-compare/audit",
  "GET /api/platform/review-compare/stats",
]);
export function createReviewCompareRoutes(service) {
  return async function handle(
    { method, path, actor = {}, body = {}, query = {} } = {}) {
    const locale = query.locale === "en" ? "en" : "bn";
    const clean = String(path ?? "").split("?")[0];
    const a = { tenantId: actor.tenantId ?? null,
      actorId: actor.actorId ?? null, role: actor.role ?? "member" };
    try {
      const base = "/api/platform/review-compare";
      if (method === "POST" && clean === `${base}/items`)
        return { status: 201, body: await service.createItem(a, body) };
      if (method === "GET" && clean === `${base}/items`)
        return { status: 200, body: await service.listItems(a) };
      if (method === "POST" && clean === `${base}/reviews`)
        return { status: 201,
          body: await service.createReview(a, body) };
      if (method === "POST" && clean === `${base}/comparisons`)
        return { status: 201,
          body: await service.createComparison(a, body) };
      if (method === "GET" && clean === `${base}/comparisons`)
        return { status: 200,
          body: await service.listComparisons(a) };
      if (method === "GET" && clean === `${base}/screen`)
        return { status: 200, body: { screen: reviewCompareScreen(
          await service.screenData(a, query.itemId ?? null,
            query.comparisonId ?? null), locale) } };
      if (method === "GET" && clean === `${base}/audit`)
        return { status: 200, body: service.auditTrail(a) };
      if (method === "GET" && clean === `${base}/stats`)
        return { status: 200, body: service.stats(a) };
      let m = clean.match(new RegExp(
        `^${base}/reviews/([^/]+)/reply/(approve|reject)$`));
      if (method === "POST" && m) {
        const fn = m[2] === "approve" ? "approveReply" : "rejectReply";
        return { status: 200,
          body: await service[fn](a, dec(m[1]), body) };
      }
      m = clean.match(new RegExp(`^${base}/reviews/([^/]+)/`
        + "(withdraw|approve|reject|remove|vote|report|"
        + "dismiss-reports|reply)$"));
      if (method === "POST" && m) {
        const fn = { withdraw: "withdrawReview",
          approve: "approveReview", reject: "rejectReview",
          remove: "removeReview", vote: "voteReview",
          report: "reportReview",
          "dismiss-reports": "dismissReports",
          reply: "replyToReview" }[m[2]];
        const status = m[2] === "report" ? 201 : 200;
        return { status, body: await service[fn](a, dec(m[1]), body) };
      }
      m = clean.match(new RegExp(`^${base}/reviews/([^/]+)$`));
      if (method === "GET" && m)
        return { status: 200,
          body: await service.getReview(a, dec(m[1])) };
      if (method === "PATCH" && m)
        return { status: 200,
          body: await service.updateReview(a, dec(m[1]), body) };
      m = clean.match(new RegExp(
        `^${base}/comparisons/([^/]+)/withdraw$`));
      if (method === "POST" && m)
        return { status: 200, body: await service.withdrawComparison(
          a, dec(m[1]), body) };
      m = clean.match(new RegExp(`^${base}/comparisons/([^/]+)$`));
      if (method === "GET" && m)
        return { status: 200,
          body: await service.getComparison(a, dec(m[1])) };
      m = clean.match(new RegExp(
        `^${base}/items/([^/]+)/reviews$`));
      if (method === "GET" && m)
        return { status: 200,
          body: await service.listReviews(a, dec(m[1])) };
      m = clean.match(new RegExp(
        `^${base}/items/([^/]+)/withdraw$`));
      if (method === "POST" && m)
        return { status: 200,
          body: await service.withdrawItem(a, dec(m[1]), body) };
      m = clean.match(new RegExp(`^${base}/items/([^/]+)$`));
      if (method === "GET" && m)
        return { status: 200,
          body: await service.getItem(a, dec(m[1])) };
      if (method === "PATCH" && m)
        return { status: 200,
          body: await service.updateItem(a, dec(m[1]), body) };
      const known = clean.startsWith(base);
      const code = known ? "VALIDATION" : "NOT_FOUND";
      return { status: known ? 405 : 404,
        body: { error: { code, messages: errorMessages(code) },
          screen: reviewCompareErrorScreen(code, locale) } };
    } catch (e) {
      const code = e.code ?? "INTERNAL";
      const details = e.details ? { details: e.details } : {};
      return { status: e.status ?? 500,
        body: { error: { code, messages: errorMessages(code),
          ...details },
          screen: reviewCompareErrorScreen(code, locale) } };
    }
  };
}
