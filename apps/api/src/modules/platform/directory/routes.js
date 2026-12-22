// ধাপ ৯২৩ পথ-কারখানা: যৌথ সার্ভারে যুক্ত করা সমন্বয়কারীর কাজ
// (unwired)। ভাড়াটে/অভিনেতা/ভূমিকা/staffGrant হোস্ট অধিবেশন
// থেকে; দেহ থেকে কখনো নয়। খণ্ডের API (GET /api/directory/
// categories, POST /api/directory/listings, POST .../claim,
// GET /api/directory/search, POST .../corrections) এই নাম-স্থানের
// নিচে বসে, যাতে অন্য বিষয়ের পথের সঙ্গে সংঘর্ষ না হয়।
import { errorMessages } from "./errors.js";
import { directoryScreen, directoryErrorScreen } from "./screen.js";
const dec = (v) => { try { return decodeURIComponent(v); } catch { return v; } };
export const DIRECTORY_ROUTES = Object.freeze([
  "POST /api/platform/directory/categories",
  "GET /api/platform/directory/categories",
  "GET /api/platform/directory/categories/:slug",
  "POST /api/platform/directory/categories/:slug/withdraw",
  "POST /api/platform/directory/listings",
  "GET /api/platform/directory/listings/:slug",
  "PATCH /api/platform/directory/listings/:slug",
  "POST /api/platform/directory/listings/:slug/withdraw",
  "POST /api/platform/directory/listings/:slug/review",
  "POST /api/platform/directory/listings/:slug/verify",
  "POST /api/platform/directory/listings/:slug/revoke-verification",
  "POST /api/platform/directory/listings/:slug/claim",
  "GET /api/platform/directory/claims",
  "POST /api/platform/directory/claims/:id/review",
  "POST /api/platform/directory/listings/:slug/corrections",
  "GET /api/platform/directory/corrections",
  "POST /api/platform/directory/corrections/:id/review",
  "GET /api/platform/directory/search",
  "GET /api/platform/directory/screen",
  "GET /api/admin/platform/directory/audit",
  "GET /api/admin/platform/directory/stats",
]);
export function createDirectoryRoutes(service) {
  return async function handle(
    { method, path, actor = {}, body = {}, query = {} } = {}) {
    const locale = query.locale === "en" ? "en" : "bn";
    const clean = String(path ?? "").split("?")[0];
    const a = { tenantId: actor.tenantId ?? null,
      actorId: actor.actorId ?? null, role: actor.role ?? "viewer",
      staffGrant: actor.staffGrant === true };
    try {
      const base = "/api/platform/directory";
      if (method === "POST" && clean === `${base}/categories`)
        return { status: 201, body: service.createCategory(a, body) };
      if (method === "GET" && clean === `${base}/categories`)
        return { status: 200, body: service.listCategories(a) };
      if (method === "POST" && clean === `${base}/listings`)
        return { status: 201, body: service.createListing(a, body) };
      if (method === "GET" && clean === `${base}/claims`)
        return { status: 200, body: service.listClaims(a) };
      if (method === "GET" && clean === `${base}/corrections`)
        return { status: 200, body: service.listCorrections(a) };
      if (method === "GET" && clean === `${base}/search`) {
        const { locale: _locale, limit, ...rest } = query;
        return { status: 200, body: service.search(a,
          { ...rest,
            ...(limit === undefined ? {} : { limit: Number(limit) }) }) };
      }
      if (method === "GET" && clean === `${base}/screen`)
        return { status: 200, body: { screen: directoryScreen(
          service.screenData(a), locale) } };
      if (method === "GET"
        && clean === "/api/admin/platform/directory/audit")
        return { status: 200, body: service.auditTrail(a) };
      if (method === "GET"
        && clean === "/api/admin/platform/directory/stats")
        return { status: 200, body: service.stats(a) };
      let m = clean.match(new RegExp(
        `^${base}/categories/([^/]+)/withdraw$`));
      if (method === "POST" && m)
        return { status: 200,
          body: service.withdrawCategory(a, dec(m[1]), body) };
      m = clean.match(new RegExp(`^${base}/categories/([^/]+)$`));
      if (method === "GET" && m)
        return { status: 200,
          body: service.getCategory(a, dec(m[1])) };
      m = clean.match(new RegExp(
        `^${base}/listings/([^/]+)/(withdraw|review|verify`
        + "|revoke-verification|claim|corrections)$"));
      if (method === "POST" && m) {
        const fn = { withdraw: "withdrawListing",
          review: "reviewListing", verify: "verifyListing",
          "revoke-verification": "revokeVerification",
          claim: "claimListing",
          corrections: "submitCorrection" }[m[2]];
        const result = await service[fn](a, dec(m[1]), body);
        return { status: m[2] === "claim" || m[2] === "corrections"
          ? 201 : 200, body: result };
      }
      m = clean.match(new RegExp(
        `^${base}/(claims|corrections)/([^/]+)/review$`));
      if (method === "POST" && m) {
        const fn = m[1] === "claims"
          ? "reviewClaim" : "reviewCorrection";
        return { status: 200, body: service[fn](a, dec(m[2]), body) };
      }
      m = clean.match(new RegExp(`^${base}/listings/([^/]+)$`));
      if (method === "GET" && m)
        return { status: 200, body: service.getListing(a, dec(m[1])) };
      if (method === "PATCH" && m)
        return { status: 200,
          body: service.updateListing(a, dec(m[1]), body) };
      const known = clean.startsWith(base)
        || clean.startsWith("/api/admin/platform/directory");
      const code = known ? "VALIDATION" : "NOT_FOUND";
      return { status: known ? 405 : 404,
        body: { error: { code, messages: errorMessages(code) },
          screen: directoryErrorScreen(code, locale) } };
    } catch (e) {
      const code = e.code ?? "INTERNAL";
      const details = e.details ? { details: e.details } : {};
      return { status: e.status ?? 500,
        body: { error: { code, messages: errorMessages(code), ...details },
          screen: directoryErrorScreen(code, locale) } };
    }
  };
}
