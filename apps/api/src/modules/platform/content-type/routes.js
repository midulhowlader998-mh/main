// ধাপ ৮৫৩ পথ-কারখানা: যৌথ সার্ভারে যুক্ত করা সমন্বয়কারীর কাজ
// (unwired)। ভাড়াটে/অভিনেতা/ভূমিকা হোস্ট অধিবেশনের সদস্যপদ থেকে;
// দেহ থেকে কখনো নয়। খণ্ডের API (POST /content-types ইত্যাদি) এই
// নাম-স্থানের নিচে বসে, যাতে অন্য বিষয়ের পথের সঙ্গে সংঘর্ষ না হয়।
import { errorMessages } from "./errors.js";
import { contentTypeScreen, contentTypeErrorScreen } from "./screen.js";
const dec = (v) => { try { return decodeURIComponent(v); } catch { return v; } };
export const CONTENT_TYPE_ROUTES = Object.freeze([
  "POST /api/platform/content-type/types",
  "GET /api/platform/content-type/types",
  "GET /api/platform/content-type/types/:typeKey",
  "PATCH /api/platform/content-type/types/:typeKey",
  "POST /api/platform/content-type/types/:typeKey/activate",
  "POST /api/platform/content-type/types/:typeKey/retire",
  "POST /api/platform/content-type/types/:typeKey/withdraw",
  "POST /api/platform/content-type/types/:typeKey/tighten",
  "POST /api/platform/content-type/types/:typeKey/entries",
  "GET /api/platform/content-type/types/:typeKey/entries",
  "GET /api/platform/content-type/types/:typeKey/entries/:entryId",
  "PATCH /api/platform/content-type/types/:typeKey/entries/:entryId",
  "POST /api/platform/content-type/types/:typeKey/entries/:entryId/submit",
  "POST /api/platform/content-type/types/:typeKey/entries/:entryId/request-changes",
  "POST /api/platform/content-type/types/:typeKey/entries/:entryId/publish",
  "POST /api/platform/content-type/types/:typeKey/entries/:entryId/withdraw",
  "GET /api/platform/content-type/screen",
  "GET /api/platform/content-type/audit",
  "GET /api/platform/content-type/stats",
]);
export function createContentTypeRoutes(service) {
  return async function handle(
    { method, path, actor = {}, body = {}, query = {} } = {}) {
    const locale = query.locale === "en" ? "en" : "bn";
    const clean = String(path ?? "").split("?")[0];
    const a = { tenantId: actor.tenantId ?? null,
      actorId: actor.actorId ?? null, role: actor.role ?? "member" };
    try {
      const base = "/api/platform/content-type";
      if (method === "POST" && clean === `${base}/types`)
        return { status: 201, body: service.createType(a, body) };
      if (method === "GET" && clean === `${base}/types`)
        return { status: 200, body: service.listTypes(a) };
      if (method === "GET" && clean === `${base}/screen`)
        return { status: 200, body: { screen: contentTypeScreen(
          service.screenData(a, query.typeKey ?? null), locale) } };
      if (method === "GET" && clean === `${base}/audit`)
        return { status: 200, body: service.auditTrail(a) };
      if (method === "GET" && clean === `${base}/stats`)
        return { status: 200, body: service.stats(a) };
      let m = clean.match(new RegExp(
        `^${base}/types/([^/]+)/entries/([^/]+)/`
        + "(submit|request-changes|publish|withdraw)$"));
      if (method === "POST" && m) {
        const fn = { submit: "submitEntry",
          "request-changes": "requestChanges",
          publish: "publishEntry", withdraw: "withdrawEntry" }[m[3]];
        return { status: 200,
          body: await service[fn](a, dec(m[1]), dec(m[2]), body) };
      }
      m = clean.match(new RegExp(
        `^${base}/types/([^/]+)/entries/([^/]+)$`));
      if (method === "GET" && m)
        return { status: 200,
          body: await service.getEntry(a, dec(m[1]), dec(m[2])) };
      if (method === "PATCH" && m)
        return { status: 200, body: await service.updateEntry(
          a, dec(m[1]), dec(m[2]), body) };
      m = clean.match(new RegExp(
        `^${base}/types/([^/]+)/entries$`));
      if (method === "POST" && m)
        return { status: 201,
          body: await service.createEntry(a, dec(m[1]), body) };
      if (method === "GET" && m)
        return { status: 200,
          body: await service.listEntries(a, dec(m[1])) };
      m = clean.match(new RegExp(
        `^${base}/types/([^/]+)/`
        + "(activate|retire|withdraw|tighten)$"));
      if (method === "POST" && m) {
        const fn = { activate: "activateType", retire: "retireType",
          withdraw: "withdrawType", tighten: "tightenType" }[m[2]];
        return { status: 200,
          body: service[fn](a, dec(m[1]), body) };
      }
      m = clean.match(new RegExp(`^${base}/types/([^/]+)$`));
      if (method === "GET" && m)
        return { status: 200, body: service.getType(a, dec(m[1])) };
      if (method === "PATCH" && m)
        return { status: 200,
          body: service.updateType(a, dec(m[1]), body) };
      const known = clean.startsWith(base);
      const code = known ? "VALIDATION" : "NOT_FOUND";
      return { status: known ? 405 : 404,
        body: { error: { code, messages: errorMessages(code) },
          screen: contentTypeErrorScreen(code, locale) } };
    } catch (e) {
      const code = e.code ?? "INTERNAL";
      const details = e.details ? { details: e.details } : {};
      return { status: e.status ?? 500,
        body: { error: { code, messages: errorMessages(code), ...details },
          screen: contentTypeErrorScreen(code, locale) } };
    }
  };
}
