// ধাপ ৯১৩ পথ-কারখানা: যৌথ সার্ভারে যুক্ত করা সমন্বয়কারীর কাজ
// (unwired)। সদস্যপদ/অভিনেতা/ভূমিকা হোস্ট অধিবেশন থেকে; দেহ থেকে
// কখনো নয়। খণ্ডের API (PUT /api/cv/profile, POST /api/cv/entries,
// PATCH /api/cv/entries/{entryId}, GET /api/public/cv/{slug},
// POST /api/cv/export) এই নাম-স্থানের নিচে বসে, যাতে অন্য বিষয়ের
// পথের সঙ্গে সংঘর্ষ না হয়।
import { errorMessages } from "./errors.js";
import { cvSiteScreen, cvSiteErrorScreen } from "./screen.js";
const dec = (v) => { try { return decodeURIComponent(v); } catch { return v; } };
export const CV_SITE_ROUTES = Object.freeze([
  "PUT /api/platform/cv-site/profile",
  "GET /api/platform/cv-site/profile",
  "GET /api/platform/cv-site/cvs",
  "POST /api/platform/cv-site/entries",
  "PATCH /api/platform/cv-site/entries/:entryId",
  "DELETE /api/platform/cv-site/entries/:entryId",
  "POST /api/platform/cv-site/skills",
  "PATCH /api/platform/cv-site/skills/:skillId",
  "DELETE /api/platform/cv-site/skills/:skillId",
  "GET /api/platform/cv-site/preview",
  "POST /api/platform/cv-site/publish",
  "POST /api/platform/cv-site/withdraw",
  "POST /api/platform/cv-site/reinstate/:slug",
  "POST /api/platform/cv-site/contact-visibility",
  "POST /api/platform/cv-site/clear-contact",
  "POST /api/platform/cv-site/export",
  "GET /api/platform/cv-site/exports/:exportId",
  "GET /api/platform/cv-site/public/:slug",
  "GET /api/platform/cv-site/screen",
  "GET /api/platform/cv-site/audit",
  "GET /api/platform/cv-site/stats",
]);
export function createCvSiteRoutes(service) {
  return async function handle(
    { method, path, actor = {}, body = {}, query = {} } = {}) {
    const locale = query.locale === "en" ? "en" : "bn";
    const clean = String(path ?? "").split("?")[0];
    const a = { tenantId: actor.tenantId ?? null,
      actorId: actor.actorId ?? null, role: actor.role ?? "viewer" };
    try {
      const base = "/api/platform/cv-site";
      if (method === "PUT" && clean === `${base}/profile`)
        return { status: 200, body: service.upsertProfile(a, body) };
      if (method === "GET" && clean === `${base}/profile`)
        return { status: 200, body: service.getOwnProfile(a) };
      if (method === "GET" && clean === `${base}/cvs`)
        return { status: 200, body: service.listCvs(a) };
      if (method === "POST" && clean === `${base}/entries`)
        return { status: 201, body: service.addEntry(a, body) };
      if (method === "POST" && clean === `${base}/skills`)
        return { status: 201, body: service.addSkill(a, body) };
      if (method === "GET" && clean === `${base}/preview`)
        return { status: 200, body: service.preview(a) };
      if (method === "POST" && clean === `${base}/publish`)
        return { status: 200, body: await service.publish(a, body) };
      if (method === "POST" && clean === `${base}/withdraw`)
        return { status: 200,
          body: service.withdraw(a, null, body) };
      if (method === "POST" && clean === `${base}/contact-visibility`)
        return { status: 200,
          body: service.setContactVisibility(a, body) };
      if (method === "POST" && clean === `${base}/clear-contact`)
        return { status: 200, body: service.clearContact(a) };
      if (method === "POST" && clean === `${base}/export`)
        return { status: 201,
          body: await service.requestExport(a, body) };
      if (method === "GET" && clean === `${base}/screen`)
        return { status: 200, body: { screen: cvSiteScreen(
          service.screenData(a, query.slug ?? null), locale) } };
      if (method === "GET" && clean === `${base}/audit`)
        return { status: 200, body: service.auditTrail(a) };
      if (method === "GET" && clean === `${base}/stats`)
        return { status: 200, body: service.stats(a) };
      let m = clean.match(new RegExp(
        `^${base}/entries/([^/]+)$`));
      if (method === "PATCH" && m)
        return { status: 200,
          body: service.updateEntry(a, dec(m[1]), body) };
      if (method === "DELETE" && m)
        return { status: 200,
          body: service.removeEntry(a, dec(m[1])) };
      m = clean.match(new RegExp(`^${base}/skills/([^/]+)$`));
      if (method === "PATCH" && m)
        return { status: 200,
          body: service.updateSkill(a, dec(m[1]), body) };
      if (method === "DELETE" && m)
        return { status: 200,
          body: service.removeSkill(a, dec(m[1])) };
      m = clean.match(new RegExp(`^${base}/reinstate/([^/]+)$`));
      if (method === "POST" && m)
        return { status: 200,
          body: service.reinstate(a, dec(m[1]), body) };
      m = clean.match(new RegExp(`^${base}/exports/([^/]+)$`));
      if (method === "GET" && m)
        return { status: 200, body: service.getExport(a, dec(m[1])) };
      m = clean.match(new RegExp(`^${base}/public/([^/]+)$`));
      if (method === "GET" && m)
        return { status: 200, body: service.getPublic(a, dec(m[1])) };
      const known = clean.startsWith(base);
      const code = known ? "VALIDATION" : "NOT_FOUND";
      return { status: known ? 405 : 404,
        body: { error: { code, messages: errorMessages(code) },
          screen: cvSiteErrorScreen(code, locale) } };
    } catch (e) {
      const code = e.code ?? "INTERNAL";
      const details = e.details ? { details: e.details } : {};
      return { status: e.status ?? 500,
        body: { error: { code, messages: errorMessages(code), ...details },
          screen: cvSiteErrorScreen(code, locale) } };
    }
  };
}
