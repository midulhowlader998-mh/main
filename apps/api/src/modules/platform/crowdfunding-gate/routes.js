// ধাপ ৯৮৩ পথ-কারখানা: যৌথ সার্ভারে যুক্ত করা সমন্বয়কারীর কাজ
// (unwired)। ভাড়াটে/অভিনেতা/ভূমিকা হোস্ট অধিবেশনের সদস্যপদ থেকে;
// দেহ থেকে কখনো নয়। খণ্ডের API (POST /api/policy/crowdfunding/
// reviews, GET /api/policy/crowdfunding/gate, PATCH
// /api/policy/crowdfunding/conditions/{conditionKey}, POST
// /api/policy/crowdfunding/decision) এই নাম-স্থানের নিচে বসে।
// অর্থ নেওয়ার কোনো পথ নেই — donate/pay/collect জাতীয় পথ 404।
import { errorMessages } from "./errors.js";
import { crowdfundingGateScreen, crowdfundingGateErrorScreen }
  from "./screen.js";
const dec = (v) => { try { return decodeURIComponent(v); } catch { return v; } };
export const CROWDFUNDING_GATE_ROUTES = Object.freeze([
  "POST /api/platform/crowdfunding-gate/reviews",
  "GET /api/platform/crowdfunding-gate/reviews",
  "GET /api/platform/crowdfunding-gate/reviews/:reviewId",
  "PATCH /api/platform/crowdfunding-gate/reviews/:reviewId",
  "POST /api/platform/crowdfunding-gate/reviews/:reviewId/verify",
  "POST /api/platform/crowdfunding-gate/reviews/:reviewId/payment-readiness",
  "POST /api/platform/crowdfunding-gate/reviews/:reviewId/suspend",
  "POST /api/platform/crowdfunding-gate/reviews/:reviewId/reinstate",
  "POST /api/platform/crowdfunding-gate/reviews/:reviewId/withdraw",
  "GET /api/platform/crowdfunding-gate/gate",
  "PATCH /api/platform/crowdfunding-gate/conditions/:conditionKey",
  "POST /api/platform/crowdfunding-gate/decision",
  "POST /api/platform/crowdfunding-gate/interest",
  "GET /api/platform/crowdfunding-gate/interest/:interestId",
  "POST /api/platform/crowdfunding-gate/interest/:interestId/withdraw",
  "GET /api/platform/crowdfunding-gate/screen",
  "GET /api/platform/crowdfunding-gate/audit",
  "GET /api/platform/crowdfunding-gate/stats",
]);
export function createCrowdfundingGateRoutes(service) {
  return async function handle(
    { method, path, actor = {}, body = {}, query = {} } = {}) {
    const locale = query.locale === "en" ? "en" : "bn";
    const clean = String(path ?? "").split("?")[0];
    const a = { tenantId: actor.tenantId ?? null,
      actorId: actor.actorId ?? null, role: actor.role ?? "member" };
    try {
      const base = "/api/platform/crowdfunding-gate";
      if (method === "POST" && clean === `${base}/reviews`)
        return { status: 201, body: service.createReview(a, body) };
      if (method === "GET" && clean === `${base}/reviews`)
        return { status: 200, body: service.listReviews(a) };
      if (method === "GET" && clean === `${base}/gate`)
        return { status: 200, body: service.getGate(a, {
          reviewId: query.reviewId ?? null,
          jurisdictionLabel: query.jurisdictionLabel ?? null }) };
      if (method === "POST" && clean === `${base}/decision`)
        return { status: 201, body: service.decide(a, body) };
      if (method === "POST" && clean === `${base}/interest`)
        return { status: 201, body: service.registerInterest(a, body) };
      if (method === "GET" && clean === `${base}/screen`)
        return { status: 200, body: { screen: crowdfundingGateScreen(
          service.screenData(a, query.reviewId ?? null,
            query.jurisdictionLabel ?? null), locale) } };
      if (method === "GET" && clean === `${base}/audit`)
        return { status: 200, body: service.auditTrail(a) };
      if (method === "GET" && clean === `${base}/stats`)
        return { status: 200, body: service.stats(a) };
      let m = clean.match(new RegExp(
        `^${base}/conditions/([^/]+)$`));
      if (method === "PATCH" && m)
        return { status: 200,
          body: service.patchCondition(a, dec(m[1]), body) };
      m = clean.match(new RegExp(
        `^${base}/interest/([^/]+)/withdraw$`));
      if (method === "POST" && m)
        return { status: 200,
          body: service.withdrawInterest(a, dec(m[1]), body) };
      m = clean.match(new RegExp(`^${base}/interest/([^/]+)$`));
      if (method === "GET" && m)
        return { status: 200, body: service.getInterest(a, dec(m[1])) };
      m = clean.match(new RegExp(
        `^${base}/reviews/([^/]+)/`
        + "(verify|payment-readiness|suspend|reinstate|withdraw)$"));
      if (method === "POST" && m) {
        const fn = { verify: "submitLegalVerification",
          "payment-readiness": "checkPaymentReadiness",
          suspend: "suspendReview", reinstate: "reinstateReview",
          withdraw: "withdrawReview" }[m[2]];
        return { status: 200,
          body: await service[fn](a, dec(m[1]), body) };
      }
      m = clean.match(new RegExp(`^${base}/reviews/([^/]+)$`));
      if (method === "GET" && m)
        return { status: 200, body: service.getReview(a, dec(m[1])) };
      if (method === "PATCH" && m)
        return { status: 200,
          body: service.updateReview(a, dec(m[1]), body) };
      const known = clean.startsWith(base);
      const code = known ? "VALIDATION" : "NOT_FOUND";
      return { status: known ? 405 : 404,
        body: { error: { code, messages: errorMessages(code) },
          screen: crowdfundingGateErrorScreen(code, locale) } };
    } catch (e) {
      const code = e.code ?? "INTERNAL";
      const details = e.details ? { details: e.details } : {};
      return { status: e.status ?? 500,
        body: { error: { code, messages: errorMessages(code), ...details },
          screen: crowdfundingGateErrorScreen(code, locale) } };
    }
  };
}
