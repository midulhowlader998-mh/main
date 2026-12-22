// ধাপ ৮৭৩ পথ-কারখানা: যৌথ সার্ভারে যুক্ত করা সমন্বয়কারীর কাজ।
// ভাড়াটে/অভিনেতা/ভূমিকা/staffGrant হোস্ট অধিবেশন থেকে; দেহ থেকে
// কখনো নয়। খণ্ডের API (POST /forms, GET /forms/:slug,
// POST /forms/:slug/submissions, GET /forms/:id/submissions) এই
// নাম-স্থানের নিচে বসে; পরিচয় পাঠযোগ্য slug, কাঁচা নম্বর নয়।
import { errorMessages } from "./errors.js";
import { formBuilderScreen, formBuilderErrorScreen }
  from "./screen.js";
const dec = (v) => { try { return decodeURIComponent(v); } catch { return v; } };
export const FORM_BUILDER_ROUTES = Object.freeze([
  "POST /api/platform/form-builder/forms",
  "GET /api/platform/form-builder/forms",
  "GET /api/platform/form-builder/forms/:slug",
  "PATCH /api/platform/form-builder/forms/:slug",
  "POST /api/platform/form-builder/forms/:slug/publish",
  "POST /api/platform/form-builder/forms/:slug/archive",
  "POST /api/platform/form-builder/forms/:slug/submissions-open",
  "POST /api/platform/form-builder/forms/:slug/submissions",
  "GET /api/platform/form-builder/forms/:slug/submissions",
  "GET /api/platform/form-builder/forms/:slug/submissions/export",
  "POST /api/platform/form-builder/forms/:slug/submissions/:submissionId/review",
  "GET /api/platform/form-builder/screen",
  "GET /api/admin/platform/form-builder/audit",
  "GET /api/admin/platform/form-builder/stats",
]);
export function createFormBuilderRoutes(service) {
  return async function handle(
    { method, path, actor = {}, body = {}, query = {} } = {}) {
    const locale = query.locale === "en" ? "en" : "bn";
    const clean = String(path ?? "").split("?")[0];
    const a = { tenantId: actor.tenantId ?? null,
      actorId: actor.actorId ?? null, role: actor.role ?? "member",
      staffGrant: actor.staffGrant === true };
    try {
      const base = "/api/platform/form-builder";
      if (method === "POST" && clean === `${base}/forms`)
        return { status: 201, body: service.createForm(a, body) };
      if (method === "GET" && clean === `${base}/forms`)
        return { status: 200, body: service.listForms(a) };
      if (method === "GET" && clean === `${base}/screen`)
        return { status: 200, body: { screen: formBuilderScreen(
          service.screenData(a, query.form ?? null), locale) } };
      if (method === "GET"
        && clean === "/api/admin/platform/form-builder/audit")
        return { status: 200, body: service.auditTrail(a) };
      if (method === "GET"
        && clean === "/api/admin/platform/form-builder/stats")
        return { status: 200, body: service.stats(a) };
      let m = clean.match(new RegExp(
        `^${base}/forms/([^/]+)/submissions/([^/]+)/review$`));
      if (method === "POST" && m)
        return { status: 200, body: service.reviewSubmission(
          a, dec(m[1]), dec(m[2]), body) };
      m = clean.match(new RegExp(
        `^${base}/forms/([^/]+)/submissions/export$`));
      if (method === "GET" && m)
        return { status: 200,
          body: service.exportSubmissions(a, dec(m[1])) };
      m = clean.match(new RegExp(
        `^${base}/forms/([^/]+)/submissions$`));
      if (method === "POST" && m)
        return { status: 201, body: await service.submitForm(
          a, dec(m[1]), body) };
      if (method === "GET" && m)
        return { status: 200,
          body: service.listSubmissions(a, dec(m[1])) };
      m = clean.match(new RegExp(
        `^${base}/forms/([^/]+)/(publish|archive|submissions-open)$`));
      if (method === "POST" && m) {
        const fn = { publish: "publishForm",
          archive: "archiveForm",
          "submissions-open": "setSubmissionsOpen" }[m[2]];
        return { status: 200,
          body: service[fn](a, dec(m[1]), body) };
      }
      m = clean.match(new RegExp(`^${base}/forms/([^/]+)$`));
      if (method === "GET" && m)
        return { status: 200,
          body: service.getForm(a, dec(m[1])) };
      if (method === "PATCH" && m)
        return { status: 200, body: service.updateForm(
          a, dec(m[1]), body) };
      const known = clean.startsWith(base)
        || clean.startsWith("/api/admin/platform/form-builder");
      const code = known ? "VALIDATION" : "NOT_FOUND";
      return { status: known ? 405 : 404,
        body: { error: { code, messages: errorMessages(code) },
          screen: formBuilderErrorScreen(code, locale) } };
    } catch (e) {
      const code = e.code ?? "INTERNAL";
      const details = e.details ? { details: e.details } : {};
      return { status: e.status ?? 500,
        body: { error: { code, messages: errorMessages(code), ...details },
          screen: formBuilderErrorScreen(code, locale) } };
    }
  };
}
