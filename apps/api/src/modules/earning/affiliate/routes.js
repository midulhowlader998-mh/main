import { AffiliateError, ERROR_TEXT } from "./errors.js";
import { affiliateLinksScreen, affiliateEarningsScreen, affiliateDisclosureScreen } from "./screen.js";
/** Route factory (step 468) — NOT wired into the shared server here; the
 * coordinator mounts it. Tenant/actor/role come from the host session
 * only; body tenantId/actorId/role are overridden/ignored. The click
 * token travels in the request body, never required in a URL. */
export function createAffiliateRoutes(service) {
  const me = (c, b) => ({ ...b, tenantId: c.tenantId, actorId: c.actorId, role: c.role });
  const routes = [
    ["POST", /^\/api\/me\/affiliate-links$/, (c, b) => service.createLink(me(c, b))],
    ["GET", /^\/api\/me\/affiliate-links$/, (c, b) => service.listLinks(me(c, b))],
    ["GET", /^\/api\/me\/affiliate-links\/list-screen$/, async (c) =>
      affiliateLinksScreen(await service.listLinks({ tenantId: c.tenantId, actorId: c.actorId, role: c.role }), c.locale)],
    ["GET", /^\/api\/me\/affiliate-earnings$/, (c, b) => service.earnings(me(c, b))],
    ["GET", /^\/api\/me\/affiliate-earnings\/screen$/, async (c) =>
      affiliateEarningsScreen(await service.earnings({ tenantId: c.tenantId, actorId: c.actorId, role: c.role }), c.locale)],
    ["GET", /^\/api\/me\/affiliate-earnings\/export$/, (c, b) => service.exportEarnings(me(c, b))],
    ["GET", /^\/api\/me\/affiliate\/audit$/, (c, b) => service.listAudit(me(c, b))],
    ["POST", /^\/api\/affiliate\/clicks$/, (c, b) =>
      service.recordClick({ tenantId: c.tenantId, code: b?.code, visitorKey: b?.visitorKey })],
    ["POST", /^\/api\/affiliate\/disclosure$/, (c, b) =>
      affiliateDisclosureScreen(service.disclosure({ tenantId: c.tenantId, code: b?.code }), c.locale)],
    ["POST", /^\/api\/affiliate\/conversions$/, (c, b) => service.recordConversion(me(c, b))],
    ["GET", /^\/api\/me\/affiliate-links\/([^/]+)$/, (c, b, [linkId]) =>
      service.getLink({ tenantId: c.tenantId, actorId: c.actorId, role: c.role, linkId })],
    ["DELETE", /^\/api\/me\/affiliate-links\/([^/]+)$/, (c, b, [linkId]) =>
      service.disableLink({ tenantId: c.tenantId, actorId: c.actorId, role: c.role, linkId, confirm: b?.confirm })],
    ["POST", /^\/api\/affiliate\/conversions\/([^/]+)\/finalize$/, (c, b, [conversionId]) =>
      service.finalizeConversion({ tenantId: c.tenantId, actorId: c.actorId, role: c.role, conversionId })],
    ["POST", /^\/api\/affiliate\/conversions\/([^/]+)\/refund$/, (c, b, [conversionId]) =>
      service.recordRefund({ ...me(c, b), conversionId })],
    ["GET", /^\/api\/me\/affiliate\/seller-summary$/, (c, b) => service.sellerSummary(me(c, b))],
    ["GET", /^\/api\/ops\/affiliate\/review-queue$/, (c, b) => service.opsReviewQueue(me(c, b))],
    ["POST", /^\/api\/ops\/affiliate\/conversions\/([^/]+)\/review$/, (c, b, [conversionId]) =>
      service.reviewConversion({ ...me(c, b), conversionId })],
  ];
  return async function handle({ method, path, context, body = {} }) {
    for (const [m, pattern, fn] of routes) {
      if (m !== method) continue;
      const match = pattern.exec(path); if (!match) continue;
      try {
        const data = await fn(context, body ?? {}, match.slice(1).map(decodeURIComponent));
        return { status: method === "POST" ? 201 : 200, body: { data } };
      } catch (e) {
        if (e instanceof AffiliateError) {
          const text = ERROR_TEXT[e.code] ?? ERROR_TEXT.VALIDATION;
          return { status: e.status, body: { error: { code: e.code, message: context?.locale === "en" ? text.en : text.bn, details: null } } };
        }
        throw e;
      }
    }
    return { status: 404, body: { error: { code: "NOT_FOUND", message: ERROR_TEXT.NOT_FOUND.bn, details: null } } };
  };
}
