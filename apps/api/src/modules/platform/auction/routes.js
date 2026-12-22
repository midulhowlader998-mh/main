// ধাপ ৯৫৩ পথ-কারখানা: যৌথ সার্ভারে যুক্ত করা সমন্বয়কারীর কাজ
// (unwired)। ভাড়াটে/অভিনেতা/ভূমিকা হোস্ট অধিবেশনের সদস্যপদ থেকে;
// দেহ থেকে কখনো নয়। খণ্ডের API (POST /api/auctions,
// GET /api/auctions, POST /api/auctions/{auctionId}/bids,
// POST /api/auctions/{auctionId}/close,
// POST /api/auctions/{auctionId}/dispute) এই নাম-স্থানের নিচে বসে।
import { errorMessages } from "./errors.js";
import { auctionScreen, auctionErrorScreen } from "./screen.js";
const dec = (v) => { try { return decodeURIComponent(v); } catch { return v; } };
export const AUCTION_ROUTES = Object.freeze([
  "POST /api/platform/auction/auctions",
  "GET /api/platform/auction/auctions",
  "GET /api/platform/auction/auctions/:slug",
  "PATCH /api/platform/auction/auctions/:slug",
  "POST /api/platform/auction/auctions/:slug/submit",
  "POST /api/platform/auction/auctions/:slug/bids",
  "GET /api/platform/auction/auctions/:slug/bids",
  "GET /api/platform/auction/my-bids",
  "POST /api/platform/auction/auctions/:slug/close",
  "POST /api/platform/auction/auctions/:slug/withdraw",
  "POST /api/platform/auction/auctions/:slug/suspend",
  "POST /api/platform/auction/auctions/:slug/cancel",
  "POST /api/platform/auction/auctions/:slug/pay",
  "POST /api/platform/auction/auctions/:slug/winner-default",
  "POST /api/platform/auction/auctions/:slug/handover",
  "POST /api/platform/auction/auctions/:slug/deposit-release",
  "POST /api/platform/auction/auctions/:slug/dispute",
  "GET /api/platform/auction/auctions/:slug/disputes",
  "POST /api/platform/auction/auctions/:slug/disputes/:disputeId/review",
  "GET /api/platform/auction/screen",
  "GET /api/platform/auction/audit",
  "GET /api/platform/auction/stats",
]);
export function createAuctionRoutes(service) {
  return async function handle(
    { method, path, actor = {}, body = {}, query = {} } = {}) {
    const locale = query.locale === "en" ? "en" : "bn";
    const clean = String(path ?? "").split("?")[0];
    const a = { tenantId: actor.tenantId ?? null,
      actorId: actor.actorId ?? null, role: actor.role ?? "member" };
    try {
      const base = "/api/platform/auction";
      if (method === "POST" && clean === `${base}/auctions`)
        return { status: 201, body: service.createAuction(a, body) };
      if (method === "GET" && clean === `${base}/auctions`)
        return { status: 200, body: service.listAuctions(a, {
          categorySlug: query.categorySlug ?? null,
          itemKind: query.itemKind ?? null,
          mine: query.mine === "true" }) };
      if (method === "GET" && clean === `${base}/my-bids`)
        return { status: 200, body: service.myBids(a) };
      if (method === "GET" && clean === `${base}/screen`)
        return { status: 200, body: { screen: auctionScreen(
          await service.screenData(a, query.slug ?? null), locale) } };
      if (method === "GET" && clean === `${base}/audit`)
        return { status: 200, body: service.auditTrail(a) };
      if (method === "GET" && clean === `${base}/stats`)
        return { status: 200, body: service.stats(a) };
      let m = clean.match(new RegExp(
        `^${base}/auctions/([^/]+)/disputes/([^/]+)/review$`));
      if (method === "POST" && m)
        return { status: 200, body: await service.reviewDispute(
          a, dec(m[1]), dec(m[2]), body) };
      m = clean.match(new RegExp(`^${base}/auctions/([^/]+)/disputes$`));
      if (method === "GET" && m)
        return { status: 200,
          body: service.listDisputes(a, dec(m[1])) };
      m = clean.match(new RegExp(`^${base}/auctions/([^/]+)/dispute$`));
      if (method === "POST" && m)
        return { status: 201,
          body: service.disputeAuction(a, dec(m[1]), body) };
      m = clean.match(new RegExp(`^${base}/auctions/([^/]+)/bids$`));
      if (method === "POST" && m)
        return { status: 201,
          body: await service.placeBid(a, dec(m[1]), body) };
      if (method === "GET" && m)
        return { status: 200,
          body: service.listBids(a, dec(m[1])) };
      m = clean.match(new RegExp(
        `^${base}/auctions/([^/]+)/`
        + "(submit|close|withdraw|suspend|cancel|pay|winner-default"
        + "|handover|deposit-release)$"));
      if (method === "POST" && m) {
        const fn = { submit: "submitAuction", close: "closeAuction",
          withdraw: "withdrawAuction", suspend: "suspendAuction",
          cancel: "cancelAuction", pay: "payWinner",
          "winner-default": "markWinnerDefault",
          handover: "confirmHandover",
          "deposit-release": "retryDepositRelease" }[m[2]];
        return { status: 200,
          body: await service[fn](a, dec(m[1]), body) };
      }
      m = clean.match(new RegExp(`^${base}/auctions/([^/]+)$`));
      if (method === "GET" && m)
        return { status: 200, body: service.getAuction(a, dec(m[1])) };
      if (method === "PATCH" && m)
        return { status: 200,
          body: service.updateAuction(a, dec(m[1]), body) };
      const known = clean.startsWith(base);
      const code = known ? "VALIDATION" : "NOT_FOUND";
      return { status: known ? 405 : 404,
        body: { error: { code, messages: errorMessages(code) },
          screen: auctionErrorScreen(code, locale) } };
    } catch (e) {
      const code = e.code ?? "INTERNAL";
      const details = e.details ? { details: e.details } : {};
      return { status: e.status ?? 500,
        body: { error: { code, messages: errorMessages(code), ...details },
          screen: auctionErrorScreen(code, locale) } };
    }
  };
}
