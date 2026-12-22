// ধাপ ৯২৮ পথ-কারখানা: যৌথ সার্ভারে যুক্ত করা সমন্বয়কারীর কাজ
// (unwired)। ভাড়াটে/অভিনেতা/ভূমিকা হোস্ট অধিবেশনের সদস্যপদ থেকে;
// দেহ থেকে কখনো নয়। খণ্ডের API (POST /api/classified/ads,
// GET /api/classified/ads, POST /api/classified/ads/{adId}/messages,
// PATCH /api/classified/ads/{adId},
// POST /api/classified/ads/{adId}/report) এই নাম-স্থানের নিচে বসে।
import { errorMessages } from "./errors.js";
import { classifiedScreen, classifiedErrorScreen } from "./screen.js";
const dec = (v) => { try { return decodeURIComponent(v); } catch { return v; } };
export const CLASSIFIED_ROUTES = Object.freeze([
  "POST /api/platform/classified/ads",
  "GET /api/platform/classified/ads",
  "GET /api/platform/classified/ads/:slug",
  "PATCH /api/platform/classified/ads/:slug",
  "POST /api/platform/classified/ads/:slug/submit",
  "POST /api/platform/classified/ads/:slug/renew",
  "POST /api/platform/classified/ads/:slug/expire",
  "POST /api/platform/classified/ads/:slug/withdraw",
  "POST /api/platform/classified/ads/:slug/suspend",
  "POST /api/platform/classified/ads/:slug/close",
  "POST /api/platform/classified/ads/:slug/feature",
  "POST /api/platform/classified/ads/:slug/messages",
  "GET /api/platform/classified/ads/:slug/messages",
  "POST /api/platform/classified/ads/:slug/messages/block",
  "POST /api/platform/classified/ads/:slug/report",
  "GET /api/platform/classified/ads/:slug/reports",
  "POST /api/platform/classified/ads/:slug/reports/:reportId/review",
  "GET /api/platform/classified/screen",
  "GET /api/platform/classified/audit",
  "GET /api/platform/classified/stats",
]);
export function createClassifiedRoutes(service) {
  return async function handle(
    { method, path, actor = {}, body = {}, query = {} } = {}) {
    const locale = query.locale === "en" ? "en" : "bn";
    const clean = String(path ?? "").split("?")[0];
    const a = { tenantId: actor.tenantId ?? null,
      actorId: actor.actorId ?? null, role: actor.role ?? "member" };
    try {
      const base = "/api/platform/classified";
      if (method === "POST" && clean === `${base}/ads`)
        return { status: 201, body: service.createAd(a, body) };
      if (method === "GET" && clean === `${base}/ads`)
        return { status: 200, body: service.listAds(a, {
          categorySlug: query.categorySlug ?? null,
          listingKind: query.listingKind ?? null,
          mine: query.mine === "true" }) };
      if (method === "GET" && clean === `${base}/screen`)
        return { status: 200, body: { screen: classifiedScreen(
          await service.screenData(a, query.slug ?? null), locale) } };
      if (method === "GET" && clean === `${base}/audit`)
        return { status: 200, body: service.auditTrail(a) };
      if (method === "GET" && clean === `${base}/stats`)
        return { status: 200, body: service.stats(a) };
      let m = clean.match(new RegExp(
        `^${base}/ads/([^/]+)/reports/([^/]+)/review$`));
      if (method === "POST" && m)
        return { status: 200, body: service.reviewReport(
          a, dec(m[1]), dec(m[2]), body) };
      m = clean.match(new RegExp(`^${base}/ads/([^/]+)/reports$`));
      if (method === "GET" && m)
        return { status: 200,
          body: service.listReports(a, dec(m[1])) };
      m = clean.match(new RegExp(`^${base}/ads/([^/]+)/report$`));
      if (method === "POST" && m)
        return { status: 201,
          body: service.reportAd(a, dec(m[1]), body) };
      m = clean.match(new RegExp(
        `^${base}/ads/([^/]+)/messages/block$`));
      if (method === "POST" && m)
        return { status: 200,
          body: service.blockThread(a, dec(m[1]), body) };
      m = clean.match(new RegExp(`^${base}/ads/([^/]+)/messages$`));
      if (method === "POST" && m)
        return { status: 201,
          body: service.sendMessage(a, dec(m[1]), body) };
      if (method === "GET" && m)
        return { status: 200, body: service.listMessages(
          a, dec(m[1]), query.buyerId ?? null) };
      m = clean.match(new RegExp(
        `^${base}/ads/([^/]+)/`
        + "(submit|renew|expire|withdraw|suspend|close|feature)$"));
      if (method === "POST" && m) {
        const fn = { submit: "submitAd", renew: "renewAd",
          expire: "expireAd", withdraw: "withdrawAd",
          suspend: "suspendAd", close: "closeAd",
          feature: "featureAd" }[m[2]];
        return { status: 200,
          body: await service[fn](a, dec(m[1]), body) };
      }
      m = clean.match(new RegExp(`^${base}/ads/([^/]+)$`));
      if (method === "GET" && m)
        return { status: 200, body: service.getAd(a, dec(m[1])) };
      if (method === "PATCH" && m)
        return { status: 200,
          body: service.updateAd(a, dec(m[1]), body) };
      const known = clean.startsWith(base);
      const code = known ? "VALIDATION" : "NOT_FOUND";
      return { status: known ? 405 : 404,
        body: { error: { code, messages: errorMessages(code) },
          screen: classifiedErrorScreen(code, locale) } };
    } catch (e) {
      const code = e.code ?? "INTERNAL";
      const details = e.details ? { details: e.details } : {};
      return { status: e.status ?? 500,
        body: { error: { code, messages: errorMessages(code), ...details },
          screen: classifiedErrorScreen(code, locale) } };
    }
  };
}
