// ধাপ ৮২৮ পথ-কারখানা: যৌথ সার্ভারে যুক্ত করা সমন্বয়কারীর কাজ।
// ভাড়াটে/অভিনেতা/সদস্যপদ/staff grant হোস্ট অধিবেশন থেকে; দেহ থেকে
// কখনো নয়। খণ্ডের API (GET /privacy/notice, POST /privacy/consents,
// POST /privacy/requests, GET /privacy/requests/:id) এই নাম-স্থানের
// নিচে বসে, যাতে অন্য বিষয়ের পথের সঙ্গে সংঘর্ষ না হয়।
import { errorMessages } from "./errors.js";
import { privacyScreen, privacyErrorScreen } from "./screen.js";
const dec = (v) => { try { return decodeURIComponent(v); } catch { return v; } };
export const PRIVACY_ROUTES = Object.freeze([
  "POST /api/platform/privacy/purposes",
  "GET /api/platform/privacy/purposes",
  "GET /api/platform/privacy/purposes/:key",
  "POST /api/platform/privacy/purposes/:key/patch",
  "POST /api/platform/privacy/purposes/:key/activate",
  "POST /api/platform/privacy/purposes/:key/retire",
  "POST /api/platform/privacy/notices",
  "GET /api/platform/privacy/notice",
  "GET /api/platform/privacy/notices",
  "GET /api/platform/privacy/notices/:version",
  "POST /api/platform/privacy/notices/:version/patch",
  "POST /api/platform/privacy/notices/:version/publish",
  "POST /api/platform/privacy/notices/:version/withdraw",
  "POST /api/platform/privacy/consents/grant",
  "POST /api/platform/privacy/consents/withdraw",
  "GET /api/platform/privacy/me/consents",
  "POST /api/platform/privacy/collection-check",
  "POST /api/platform/privacy/requests",
  "GET /api/platform/privacy/me/requests",
  "GET /api/platform/privacy/requests/queue",
  "GET /api/platform/privacy/requests/:id",
  "POST /api/platform/privacy/requests/:id/assign",
  "POST /api/platform/privacy/requests/:id/verify-identity",
  "POST /api/platform/privacy/requests/:id/fulfil",
  "POST /api/platform/privacy/requests/:id/reject",
  "POST /api/platform/privacy/requests/:id/withdraw",
  "GET /api/platform/privacy/screen",
  "GET /api/admin/platform/privacy/audit",
  "GET /api/admin/platform/privacy/stats",
]);
export function createPrivacyRoutes(service) {
  return async function handle(
    { method, path, actor = {}, body = {}, query = {} } = {}) {
    const locale = query.locale === "en" ? "en" : "bn";
    const clean = String(path ?? "").split("?")[0];
    const a = { tenantId: actor.tenantId ?? null,
      actorId: actor.actorId ?? null, role: actor.role ?? "member",
      membership: actor.membership ?? null,
      staffGrant: actor.staffGrant ?? null };
    try {
      const base = "/api/platform/privacy";
      const simple = [
        ["POST", `${base}/purposes`, 201,
          () => service.createPurpose(a, body)],
        ["GET", `${base}/purposes`, 200, () => service.listPurposes(a)],
        ["POST", `${base}/notices`, 201,
          () => service.createNotice(a, body)],
        ["GET", `${base}/notice`, 200, () => service.getNotice(a)],
        ["GET", `${base}/notices`, 200, () => service.listNotices(a)],
        ["POST", `${base}/consents/grant`, 200,
          () => service.grantConsent(a, body)],
        ["POST", `${base}/consents/withdraw`, 200,
          () => service.withdrawConsent(a, body)],
        ["GET", `${base}/me/consents`, 200,
          () => service.myConsents(a)],
        ["POST", `${base}/collection-check`, 200,
          () => service.checkCollection(a, body)],
        ["POST", `${base}/requests`, 201,
          () => service.createRequest(a, body)],
        ["GET", `${base}/me/requests`, 200,
          () => service.myRequests(a)],
        ["GET", `${base}/requests/queue`, 200,
          () => service.queue(a)],
        ["GET", `${base}/screen`, 200, () => ({ screen: privacyScreen(
          service.screenData(a), locale) })],
        ["GET", "/api/admin/platform/privacy/audit", 200,
          () => service.auditTrail(a)],
        ["GET", "/api/admin/platform/privacy/stats", 200,
          () => service.stats(a)],
      ];
      for (const [mth, p, status, fn] of simple)
        if (method === mth && clean === p)
          return { status, body: await fn() };
      let m = clean.match(new RegExp(
        `^${base}/purposes/([^/]+)/(patch|activate|retire)$`));
      if (method === "POST" && m) {
        const fn = { patch: "patchPurpose",
          activate: "activatePurpose", retire: "retirePurpose" }[m[2]];
        return { status: 200, body: service[fn](a, dec(m[1]), body) };
      }
      m = clean.match(new RegExp(`^${base}/purposes/([^/]+)$`));
      if (method === "GET" && m)
        return { status: 200, body: service.getPurpose(a, dec(m[1])) };
      m = clean.match(new RegExp(
        `^${base}/notices/([^/]+)/(patch|publish|withdraw)$`));
      if (method === "POST" && m) {
        const fn = { patch: "patchNotice", publish: "publishNotice",
          withdraw: "withdrawNotice" }[m[2]];
        return { status: 200, body: service[fn](a, dec(m[1]), body) };
      }
      m = clean.match(new RegExp(`^${base}/notices/([^/]+)$`));
      if (method === "GET" && m)
        return { status: 200, body: service.getNotice(a, dec(m[1])) };
      m = clean.match(new RegExp(
        `^${base}/requests/([^/]+)/`
        + "(assign|verify-identity|fulfil|reject|withdraw)$"));
      if (method === "POST" && m) {
        const fn = { assign: "assignRequest",
          "verify-identity": "verifyIdentity",
          fulfil: "fulfilRequest", reject: "rejectRequest",
          withdraw: "withdrawRequest" }[m[2]];
        return { status: 200,
          body: await service[fn](a, dec(m[1]), body) };
      }
      m = clean.match(new RegExp(`^${base}/requests/([^/]+)$`));
      if (method === "GET" && m)
        return { status: 200, body: service.getRequest(a, dec(m[1])) };
      const known = clean.startsWith(base)
        || clean.startsWith("/api/admin/platform/privacy");
      const code = known ? "VALIDATION" : "NOT_FOUND";
      return { status: known ? 405 : 404,
        body: { error: { code, messages: errorMessages(code) },
          screen: privacyErrorScreen(code, locale) } };
    } catch (e) {
      const code = e.code ?? "INTERNAL";
      const details = e.details ? { details: e.details } : {};
      return { status: e.status ?? 500,
        body: { error: { code, messages: errorMessages(code),
            ...details },
          screen: privacyErrorScreen(code, locale) } };
    }
  };
}
