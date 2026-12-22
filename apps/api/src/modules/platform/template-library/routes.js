// ধাপ ৮৭৮ পথ-কারখানা: যৌথ সার্ভারে যুক্ত করা সমন্বয়কারীর কাজ।
// ভাড়াটে/অভিনেতা/ভূমিকা/staffGrant হোস্ট অধিবেশন থেকে; দেহ থেকে
// কখনো নয়। সব পথ এই নাম-স্থানের নিচে, যাতে সংঘর্ষ না হয়।
// খণ্ডের GET /templates, POST /templates/:id/install,
// POST /ops/templates/:id/review, GET /templates/:id/preview
// এখানে নাম-স্থানসহ একই কাজে মিলেছে।
import { errorMessages } from "./errors.js";
import { templateLibraryScreen, templateLibraryErrorScreen }
  from "./screen.js";
const dec = (v) => { try { return decodeURIComponent(v); } catch { return v; } };
export const TEMPLATE_LIBRARY_ROUTES = Object.freeze([
  "POST /api/platform/template-library/templates",
  "GET /api/platform/template-library/templates",
  "GET /api/platform/template-library/templates/:templateId",
  "GET /api/platform/template-library/templates/:templateId/preview",
  "POST /api/platform/template-library/templates/:templateId/versions",
  "POST /api/platform/template-library/templates/:templateId/versions/:version/submit",
  "POST /api/platform/template-library/templates/:templateId/install",
  "GET /api/platform/template-library/installations",
  "GET /api/platform/template-library/installations/:installationId",
  "POST /api/platform/template-library/installations/:installationId/process",
  "POST /api/platform/template-library/installations/:installationId/content",
  "POST /api/platform/template-library/installations/:installationId/upgrade",
  "POST /api/platform/template-library/installations/:installationId/revoke",
  "DELETE /api/platform/template-library/installations/:installationId",
  "GET /api/platform/template-library/screen",
  "POST /api/admin/platform/template-library/templates/:templateId/versions/:version/review",
  "POST /api/admin/platform/template-library/templates/:templateId/suspend",
  "POST /api/admin/platform/template-library/templates/:templateId/reinstate",
  "GET /api/admin/platform/template-library/review-queue",
  "GET /api/admin/platform/template-library/audit",
  "GET /api/admin/platform/template-library/stats",
]);
export function createTemplateLibraryRoutes(service) {
  return async function handle(
    { method, path, actor = {}, body = {}, query = {} } = {}) {
    const locale = query.locale === "en" ? "en" : "bn";
    const clean = String(path ?? "").split("?")[0];
    const a = { tenantId: actor.tenantId ?? null,
      actorId: actor.actorId ?? null, role: actor.role ?? "member",
      staffGrant: actor.staffGrant === true };
    const base = "/api/platform/template-library";
    const admin = "/api/admin/platform/template-library";
    try {
      if (method === "POST" && clean === `${base}/templates`)
        return { status: 201, body: service.createTemplate(a, body) };
      if (method === "GET" && clean === `${base}/templates`)
        return { status: 200, body: service.listTemplates(a) };
      if (method === "GET" && clean === `${base}/installations`)
        return { status: 200, body: service.listInstallations(a) };
      if (method === "GET" && clean === `${base}/screen`)
        return { status: 200, body: { screen: templateLibraryScreen(
          service.screenData(a, query.installationId ?? null),
          locale) } };
      if (method === "GET" && clean === `${admin}/review-queue`)
        return { status: 200, body: service.listReviewQueue(a) };
      if (method === "GET" && clean === `${admin}/audit`)
        return { status: 200, body: service.auditTrail(a) };
      if (method === "GET" && clean === `${admin}/stats`)
        return { status: 200, body: service.stats(a) };
      let m = clean.match(new RegExp(
        `^${admin}/templates/([^/]+)/versions/(\\d+)/review$`));
      if (method === "POST" && m)
        return { status: 200, body: await service.reviewVersion(
          a, dec(m[1]), Number(m[2]), body) };
      m = clean.match(new RegExp(
        `^${admin}/templates/([^/]+)/(suspend|reinstate)$`));
      if (method === "POST" && m) {
        const fn = m[2] === "suspend"
          ? "suspendTemplate" : "reinstateTemplate";
        return { status: 200,
          body: service[fn](a, dec(m[1]), body) };
      }
      m = clean.match(new RegExp(
        `^${base}/templates/([^/]+)/versions/(\\d+)/submit$`));
      if (method === "POST" && m)
        return { status: 200, body: service.submitVersion(
          a, dec(m[1]), Number(m[2]), body) };
      m = clean.match(new RegExp(
        `^${base}/templates/([^/]+)/versions$`));
      if (method === "POST" && m)
        return { status: 201,
          body: service.addVersion(a, dec(m[1]), body) };
      m = clean.match(new RegExp(
        `^${base}/templates/([^/]+)/install$`));
      if (method === "POST" && m) {
        const result = await service.installTemplate(
          a, dec(m[1]), body);
        return { status: result.status === "installed" ? 201 : 202,
          body: result };
      }
      m = clean.match(new RegExp(
        `^${base}/templates/([^/]+)/preview$`));
      if (method === "GET" && m)
        return { status: 200,
          body: service.previewTemplate(a, dec(m[1])) };
      m = clean.match(new RegExp(`^${base}/templates/([^/]+)$`));
      if (method === "GET" && m)
        return { status: 200,
          body: service.getTemplate(a, dec(m[1])) };
      m = clean.match(new RegExp(
        `^${base}/installations/([^/]+)/`
        + "(process|content|upgrade|revoke)$"));
      if (method === "POST" && m) {
        const fns = { process: "processInstallation",
          content: "setOwnContent", upgrade: "upgradeInstallation",
          revoke: "revokeInstallation" };
        return { status: 200,
          body: await service[fns[m[2]]](a, dec(m[1]), body) };
      }
      m = clean.match(new RegExp(
        `^${base}/installations/([^/]+)$`));
      if (method === "GET" && m)
        return { status: 200,
          body: service.getInstallation(a, dec(m[1])) };
      if (method === "DELETE" && m)
        return { status: 200,
          body: service.revokeInstallation(a, dec(m[1]), body) };
      const known = clean.startsWith(base) || clean.startsWith(admin);
      const code = known ? "VALIDATION" : "NOT_FOUND";
      return { status: known ? 405 : 404,
        body: { error: { code, messages: errorMessages(code) },
          screen: templateLibraryErrorScreen(code, locale) } };
    } catch (e) {
      const code = e.code ?? "INTERNAL";
      const details = e.details ? { details: e.details } : {};
      return { status: e.status ?? 500,
        body: { error: { code, messages: errorMessages(code), ...details },
          screen: templateLibraryErrorScreen(code, locale) } };
    }
  };
}
