// ধাপ ৬৬৩ পথ-কারখানা: যৌথ সার্ভারে যুক্ত করা সমন্বয়কারীর কাজ।
// ভাড়াটে/অভিনেতা/ভূমিকা হোস্ট অধিবেশন থেকে; দেহ থেকে কখনো নয়।
import { errorMessages } from "./errors.js";
import { hostingStructureScreen, hostingStructureErrorScreen }
  from "./screen.js";
const dec = (v) => { try { return decodeURIComponent(v); } catch { return v; } };
export const HOSTING_STRUCTURE_ROUTES = Object.freeze([
  "POST /api/developer/hosting-structure/plans",
  "GET /api/developer/hosting-structure/plans",
  "GET /api/developer/hosting-structure/plans/:planId",
  "POST /api/developer/hosting-structure/plans/:planId/structure",
  "POST /api/developer/hosting-structure/plans/:planId/ready",
  "POST /api/developer/hosting-structure/plans/:planId/suspend",
  "POST /api/developer/hosting-structure/plans/:planId/unsuspend",
  "POST /api/developer/hosting-structure/deployments",
  "GET /api/developer/hosting-structure/plans/:planId/deployments",
  "GET /api/developer/hosting-structure/plans/:planId/usage",
  "POST /api/developer/hosting-structure/domains",
  "GET /api/developer/hosting-structure/plans/:planId/domains",
  "POST /api/developer/hosting-structure/domains/:hostname/verify",
  "POST /api/developer/hosting-structure/domains/:hostname/unbind",
  "POST /api/developer/hosting-structure/domains/:hostname/ssl/request",
  "POST /api/developer/hosting-structure/domains/:hostname/ssl/issue",
  "POST /api/developer/hosting-structure/domains/:hostname/ssl/revoke",
  "GET /api/developer/hosting-structure/screen",
  "GET /api/admin/developer/hosting-structure/audit",
  "GET /api/admin/developer/hosting-structure/stats",
]);
export function createHostingStructureRoutes(service) {
  return async function handle(
    { method, path, actor = {}, body = {}, query = {} } = {}) {
    const locale = query.locale === "en" ? "en" : "bn";
    const clean = String(path ?? "").split("?")[0];
    const a = { tenantId: actor.tenantId ?? null,
      actorId: actor.actorId ?? null, role: actor.role ?? "developer" };
    try {
      const base = "/api/developer/hosting-structure";
      if (method === "POST" && clean === `${base}/plans`)
        return { status: 201, body: service.createPlan(a, body) };
      if (method === "GET" && clean === `${base}/plans`)
        return { status: 200, body: service.listPlans(a) };
      if (method === "POST" && clean === `${base}/deployments`)
        return { status: 201, body: service.recordDeployment(a, body) };
      if (method === "POST" && clean === `${base}/domains`)
        return { status: 201, body: service.bindDomain(a, body) };
      if (method === "GET" && clean === `${base}/screen`) {
        const plans = service.listPlans(a).plans;
        let domains = [], usage = null;
        if (query.planId) {
          domains = service.listDomains(a, query.planId).domains;
          usage = service.usage(a, query.planId);
        }
        return { status: 200, body: { screen: hostingStructureScreen(
          { plans, domains, usage, role: a.role,
            writesFrozen: service.isFrozen(),
            verificationPortBound: Boolean(service.domainVerificationPort),
            sslPortBound: Boolean(service.sslPort) }, locale) } };
      }
      if (method === "GET"
        && clean === "/api/admin/developer/hosting-structure/audit")
        return { status: 200, body: service.auditTrail(a) };
      if (method === "GET"
        && clean === "/api/admin/developer/hosting-structure/stats")
        return { status: 200, body: service.stats(a) };
      let m = clean.match(new RegExp(
        `^${base}/domains/([^/]+)/ssl/(request|issue|revoke)$`));
      if (method === "POST" && m) {
        const hostname = dec(m[1]);
        if (m[2] === "request")
          return { status: 200, body: service.requestSsl(a, hostname) };
        if (m[2] === "issue")
          return { status: 200,
            body: await service.issueSsl(a, hostname) };
        return { status: 200,
          body: service.revokeSsl(a, hostname, body) };
      }
      m = clean.match(new RegExp(
        `^${base}/domains/([^/]+)/(verify|unbind)$`));
      if (method === "POST" && m) {
        const hostname = dec(m[1]);
        return { status: 200, body: m[2] === "verify"
          ? await service.verifyDomain(a, hostname)
          : service.unbindDomain(a, hostname, body) };
      }
      m = clean.match(new RegExp(
        `^${base}/plans/([^/]+)/(structure|suspend|unsuspend|ready)$`));
      if (method === "POST" && m) {
        const planId = dec(m[1]);
        if (m[2] === "structure")
          return { status: 200,
            body: service.updateStructure(a, planId, body) };
        if (m[2] === "suspend")
          return { status: 200,
            body: service.suspendPlan(a, planId, body) };
        if (m[2] === "unsuspend")
          return { status: 200, body: service.unsuspendPlan(a, planId) };
        return { status: 200, body: service.markReady(a, planId) };
      }
      m = clean.match(new RegExp(
        `^${base}/plans/([^/]+)/(deployments|domains|usage)$`));
      if (method === "GET" && m) {
        const planId = dec(m[1]);
        if (m[2] === "deployments")
          return { status: 200,
            body: service.listDeployments(a, planId) };
        if (m[2] === "domains")
          return { status: 200, body: service.listDomains(a, planId) };
        return { status: 200, body: service.usage(a, planId) };
      }
      m = clean.match(new RegExp(`^${base}/plans/([^/]+)$`));
      if (method === "GET" && m)
        return { status: 200, body: service.getPlan(a, dec(m[1])) };
      const known = clean.startsWith(base)
        || clean.startsWith("/api/admin/developer/hosting-structure");
      const code = known ? "VALIDATION" : "NOT_FOUND";
      return { status: known ? 405 : 404,
        body: { error: { code, messages: errorMessages(code) },
          screen: hostingStructureErrorScreen(code, locale) } };
    } catch (e) {
      const code = e.code ?? "INTERNAL";
      const details = e.details ? { details: e.details } : {};
      return { status: e.status ?? 500,
        body: { error: { code, messages: errorMessages(code), ...details },
          screen: hostingStructureErrorScreen(code, locale) } };
    }
  };
}
