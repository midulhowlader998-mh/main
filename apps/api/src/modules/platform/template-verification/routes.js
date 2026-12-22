// ধাপ ৯৭৩ পথ-কারখানা: যৌথ সার্ভারে যুক্ত করা সমন্বয়কারীর কাজ।
// ভাড়াটে/অভিনেতা/ভূমিকা/staffGrant হোস্ট অধিবেশন থেকে; দেহ থেকে
// কখনো নয়। সব পথ এই নাম-স্থানের নিচে, যাতে সংঘর্ষ না হয়।
// খণ্ডের POST /api/templates/submissions,
// POST .../submissions/{id}/validate,
// GET .../submissions/{id}/report,
// POST .../submissions/{id}/decision এখানে নাম-স্থানসহ একই
// কাজে মিলেছে।
import { errorMessages } from "./errors.js";
import { templateVerificationScreen,
  templateVerificationErrorScreen } from "./screen.js";
const dec = (v) => { try { return decodeURIComponent(v); } catch { return v; } };
export const TEMPLATE_VERIFICATION_ROUTES = Object.freeze([
  "POST /api/platform/template-verification/submissions",
  "GET /api/platform/template-verification/submissions",
  "GET /api/platform/template-verification/submissions/:submissionId/report",
  "POST /api/platform/template-verification/submissions/:submissionId/validate",
  "POST /api/platform/template-verification/submissions/:submissionId/withdraw",
  "GET /api/platform/template-verification/screen",
  "GET /api/admin/platform/template-verification/review-queue",
  "POST /api/admin/platform/template-verification/submissions/:submissionId/decision",
  "POST /api/admin/platform/template-verification/submissions/:submissionId/revoke",
  "GET /api/admin/platform/template-verification/audit",
  "GET /api/admin/platform/template-verification/stats",
]);
export function createTemplateVerificationRoutes(service) {
  return async function handle(
    { method, path, actor = {}, body = {}, query = {} } = {}) {
    const locale = query.locale === "en" ? "en" : "bn";
    const clean = String(path ?? "").split("?")[0];
    const a = { tenantId: actor.tenantId ?? null,
      actorId: actor.actorId ?? null, role: actor.role ?? "member",
      staffGrant: actor.staffGrant === true };
    const base = "/api/platform/template-verification";
    const admin = "/api/admin/platform/template-verification";
    try {
      if (method === "POST" && clean === `${base}/submissions`) {
        const result = service.submit(a, body);
        return { status: result.alreadySubmitted ? 200 : 201,
          body: result };
      }
      if (method === "GET" && clean === `${base}/submissions`)
        return { status: 200, body: service.listSubmissions(a) };
      if (method === "GET" && clean === `${base}/screen`)
        return { status: 200, body: { screen:
          templateVerificationScreen(
            service.screenData(a, query.submissionId ?? null),
            locale) } };
      if (method === "GET" && clean === `${admin}/review-queue`)
        return { status: 200, body: service.listReviewQueue(a) };
      if (method === "GET" && clean === `${admin}/audit`)
        return { status: 200, body: service.auditTrail(a) };
      if (method === "GET" && clean === `${admin}/stats`)
        return { status: 200, body: service.stats(a) };
      let m = clean.match(new RegExp(
        `^${admin}/submissions/([^/]+)/(decision|revoke)$`));
      if (method === "POST" && m) {
        const fn = m[2] === "decision" ? "decide" : "revoke";
        return { status: 200,
          body: service[fn](a, dec(m[1]), body) };
      }
      m = clean.match(new RegExp(
        `^${base}/submissions/([^/]+)/report$`));
      if (method === "GET" && m)
        return { status: 200,
          body: service.getReport(a, dec(m[1])) };
      m = clean.match(new RegExp(
        `^${base}/submissions/([^/]+)/(validate|withdraw)$`));
      if (method === "POST" && m) {
        const fn = m[2] === "validate"
          ? "validateSubmission" : "withdraw";
        return { status: 200,
          body: await service[fn](a, dec(m[1]), body) };
      }
      const known = clean.startsWith(base) || clean.startsWith(admin);
      const code = known ? "VALIDATION" : "NOT_FOUND";
      return { status: known ? 405 : 404,
        body: { error: { code, messages: errorMessages(code) },
          screen: templateVerificationErrorScreen(code, locale) } };
    } catch (e) {
      const code = e.code ?? "INTERNAL";
      const details = e.details ? { details: e.details } : {};
      return { status: e.status ?? 500,
        body: { error: { code, messages: errorMessages(code),
          ...details },
          screen: templateVerificationErrorScreen(code, locale) } };
    }
  };
}
