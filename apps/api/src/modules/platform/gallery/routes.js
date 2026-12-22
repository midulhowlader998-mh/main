// ধাপ ৯০৮ পথ-কারখানা: যৌথ সার্ভারে যুক্ত করা সমন্বয়কারীর কাজ
// (unwired)। ভাড়াটে/অভিনেতা/ভূমিকা হোস্ট অধিবেশনের সদস্যপদ থেকে;
// দেহ থেকে কখনো নয়। খণ্ডের API (POST /api/gallery/albums,
// POST /api/gallery/albums/{albumId}/items,
// PATCH /api/gallery/items/{itemId}, GET /api/public/gallery/{slug},
// DELETE /api/gallery/items/{itemId}) এই নাম-স্থানের নিচে বসে;
// DELETE এখানে প্রত্যাহার, হার্ড-মোছা নয়।
import { errorMessages } from "./errors.js";
import { galleryScreen, galleryErrorScreen } from "./screen.js";
const dec = (v) => { try { return decodeURIComponent(v); } catch { return v; } };
export const GALLERY_ROUTES = Object.freeze([
  "POST /api/platform/gallery/albums",
  "GET /api/platform/gallery/albums",
  "GET /api/platform/gallery/albums/:slug",
  "PATCH /api/platform/gallery/albums/:slug",
  "POST /api/platform/gallery/albums/:slug/publish",
  "POST /api/platform/gallery/albums/:slug/approve",
  "POST /api/platform/gallery/albums/:slug/request-changes",
  "POST /api/platform/gallery/albums/:slug/withdraw",
  "POST /api/platform/gallery/albums/:slug/tighten",
  "POST /api/platform/gallery/albums/:slug/reorder",
  "POST /api/platform/gallery/albums/:slug/items",
  "GET /api/platform/gallery/albums/:slug/items/:itemId",
  "PATCH /api/platform/gallery/albums/:slug/items/:itemId",
  "DELETE /api/platform/gallery/albums/:slug/items/:itemId",
  "POST /api/platform/gallery/albums/:slug/items/:itemId/retry",
  "POST /api/platform/gallery/albums/:slug/items/:itemId/withdraw",
  "POST /api/platform/gallery/albums/:slug/grants",
  "GET /api/platform/gallery/albums/:slug/grants",
  "POST /api/platform/gallery/albums/:slug/grants/:granteeId/revoke",
  "GET /api/platform/gallery/public/:slug",
  "GET /api/platform/gallery/screen",
  "GET /api/platform/gallery/audit",
  "GET /api/platform/gallery/stats",
]);
export function createGalleryRoutes(service) {
  return async function handle(
    { method, path, actor = {}, body = {}, query = {} } = {}) {
    const locale = query.locale === "en" ? "en" : "bn";
    const clean = String(path ?? "").split("?")[0];
    const a = { tenantId: actor.tenantId ?? null,
      actorId: actor.actorId ?? null, role: actor.role ?? "member" };
    try {
      const base = "/api/platform/gallery";
      if (method === "POST" && clean === `${base}/albums`)
        return { status: 201, body: service.createAlbum(a, body) };
      if (method === "GET" && clean === `${base}/albums`)
        return { status: 200, body: service.listAlbums(a) };
      if (method === "GET" && clean === `${base}/screen`)
        return { status: 200, body: { screen: galleryScreen(
          await service.screenData(a, query.slug ?? null), locale) } };
      if (method === "GET" && clean === `${base}/audit`)
        return { status: 200, body: service.auditTrail(a) };
      if (method === "GET" && clean === `${base}/stats`)
        return { status: 200, body: service.stats(a) };
      let m = clean.match(new RegExp(`^${base}/public/([^/]+)$`));
      if (method === "GET" && m)
        return { status: 200,
          body: service.publicAlbum(a, dec(m[1])) };
      m = clean.match(new RegExp(
        `^${base}/albums/([^/]+)/grants/([^/]+)/revoke$`));
      if (method === "POST" && m)
        return { status: 200, body: service.revokeAccess(
          a, dec(m[1]), dec(m[2]), body) };
      m = clean.match(new RegExp(`^${base}/albums/([^/]+)/grants$`));
      if (method === "POST" && m)
        return { status: 201,
          body: service.grantAccess(a, dec(m[1]), body) };
      if (method === "GET" && m)
        return { status: 200,
          body: service.listGrants(a, dec(m[1])) };
      m = clean.match(new RegExp(
        `^${base}/albums/([^/]+)/items/([^/]+)/(retry|withdraw)$`));
      if (method === "POST" && m) {
        const fn = m[3] === "retry" ? "retryItem" : "withdrawItem";
        return { status: 200, body: await service[fn](
          a, dec(m[1]), dec(m[2]), body) };
      }
      m = clean.match(new RegExp(
        `^${base}/albums/([^/]+)/items/([^/]+)$`));
      if (method === "GET" && m)
        return { status: 200, body: service.getItem(
          a, dec(m[1]), dec(m[2])) };
      if (method === "PATCH" && m)
        return { status: 200, body: service.updateItem(
          a, dec(m[1]), dec(m[2]), body) };
      if (method === "DELETE" && m)
        return { status: 200, body: service.withdrawItem(
          a, dec(m[1]), dec(m[2]), body) };
      m = clean.match(new RegExp(`^${base}/albums/([^/]+)/items$`));
      if (method === "POST" && m)
        return { status: 201, body: await service.addItem(
          a, dec(m[1]), body) };
      m = clean.match(new RegExp(
        `^${base}/albums/([^/]+)/`
        + "(publish|approve|request-changes|withdraw|tighten|reorder)$"));
      if (method === "POST" && m) {
        const fn = { publish: "publishAlbum",
          approve: "approveAlbum",
          "request-changes": "requestChanges",
          withdraw: "withdrawAlbum", tighten: "tightenAlbum",
          reorder: "reorderItems" }[m[2]];
        return { status: 200, body: service[fn](a, dec(m[1]), body) };
      }
      m = clean.match(new RegExp(`^${base}/albums/([^/]+)$`));
      if (method === "GET" && m)
        return { status: 200,
          body: service.getAlbum(a, dec(m[1])) };
      if (method === "PATCH" && m)
        return { status: 200,
          body: service.updateAlbum(a, dec(m[1]), body) };
      const known = clean.startsWith(base);
      const code = known ? "VALIDATION" : "NOT_FOUND";
      return { status: known ? 405 : 404,
        body: { error: { code, messages: errorMessages(code) },
          screen: galleryErrorScreen(code, locale) } };
    } catch (e) {
      const code = e.code ?? "INTERNAL";
      const details = e.details ? { details: e.details } : {};
      return { status: e.status ?? 500,
        body: { error: { code, messages: errorMessages(code), ...details },
          screen: galleryErrorScreen(code, locale) } };
    }
  };
}
