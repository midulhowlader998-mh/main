// ধাপ ৯৮৮ পথ-কারখানা: যৌথ সার্ভারে যুক্ত করা সমন্বয়কারীর কাজ
// (unwired)। ভাড়াটে/অভিনেতা/ভূমিকা হোস্ট অধিবেশন থেকে; দেহ থেকে
// কখনো নয়। খণ্ডের API (GET/POST /api/sites/{siteId}/members,
// PATCH/DELETE /api/sites/{siteId}/members/{userId},
// GET /api/sites/{siteId}/my-permissions) এই নাম-স্থানের নিচে বসে,
// যাতে অন্য বিষয়ের পথের সঙ্গে সংঘর্ষ না হয়। কর্মী-ভূমিকার দাবি
// সেবায় denied হয়; সাইটের ভূমিকা শুধু সদস্যপদ থেকে আসে।
import { errorMessages } from "./errors.js";
import { sitePermissionScreen, sitePermissionErrorScreen }
  from "./screen.js";
const dec = (v) => { try { return decodeURIComponent(v); } catch { return v; } };
export const SITE_PERMISSION_ROUTES = Object.freeze([
  "POST /api/platform/site-permission/sites",
  "GET /api/platform/site-permission/sites",
  "GET /api/platform/site-permission/sites/:siteId",
  "GET /api/platform/site-permission/sites/:siteId/roles",
  "POST /api/platform/site-permission/sites/:siteId/roles",
  "GET /api/platform/site-permission/sites/:siteId/members",
  "POST /api/platform/site-permission/sites/:siteId/members",
  "PATCH /api/platform/site-permission/sites/:siteId/members/:userId",
  "DELETE /api/platform/site-permission/sites/:siteId/members/:userId",
  "POST /api/platform/site-permission/sites/:siteId/members/:userId/suspend",
  "POST /api/platform/site-permission/sites/:siteId/members/:userId/reactivate",
  "POST /api/platform/site-permission/sites/:siteId/members/:userId/expire-invite",
  "POST /api/platform/site-permission/sites/:siteId/invitations/accept",
  "POST /api/platform/site-permission/sites/:siteId/invitations/decline",
  "GET /api/platform/site-permission/sites/:siteId/my-permissions",
  "POST /api/platform/site-permission/sites/:siteId/check",
  "GET /api/platform/site-permission/sites/:siteId/history",
  "GET /api/platform/site-permission/sites/:siteId/approvals",
  "POST /api/platform/site-permission/sites/:siteId/approvals/:approvalId/approve",
  "POST /api/platform/site-permission/sites/:siteId/approvals/:approvalId/reject",
  "GET /api/platform/site-permission/sites/:siteId/stats",
  "GET /api/platform/site-permission/screen",
]);
export function createSitePermissionRoutes(service) {
  return async function handle(
    { method, path, actor = {}, body = {}, query = {} } = {}) {
    const locale = query.locale === "en" ? "en" : "bn";
    const clean = String(path ?? "").split("?")[0];
    const a = { tenantId: actor.tenantId ?? null,
      actorId: actor.actorId ?? null, role: actor.role ?? "member" };
    try {
      const base = "/api/platform/site-permission";
      if (method === "POST" && clean === `${base}/sites`)
        return { status: 201,
          body: await service.bootstrapSite(a, body) };
      if (method === "GET" && clean === `${base}/sites`)
        return { status: 200, body: service.listSites(a) };
      if (method === "GET" && clean === `${base}/screen`)
        return { status: 200, body: { screen: sitePermissionScreen(
          service.screenData(a, query.siteId ?? null), locale) } };
      let m = clean.match(new RegExp(
        `^${base}/sites/([^/]+)/members/([^/]+)`
        + "/(suspend|reactivate|expire-invite)$"));
      if (method === "POST" && m) {
        const fn = { suspend: "suspendMember",
          reactivate: "reactivateMember",
          "expire-invite": "expireInvitation" }[m[3]];
        return { status: 200, body: await service[fn](
          a, dec(m[1]), dec(m[2]), body) };
      }
      m = clean.match(new RegExp(
        `^${base}/sites/([^/]+)/approvals/([^/]+)/(approve|reject)$`));
      if (method === "POST" && m) {
        const fn = m[3] === "approve" ? "approveChange"
          : "rejectChange";
        return { status: 200, body: service[fn](
          a, dec(m[1]), dec(m[2]), body) };
      }
      m = clean.match(new RegExp(
        `^${base}/sites/([^/]+)/invitations/(accept|decline)$`));
      if (method === "POST" && m) {
        const fn = m[2] === "accept" ? "acceptInvitation"
          : "declineInvitation";
        return { status: 200, body: service[fn](a, dec(m[1]), body) };
      }
      m = clean.match(new RegExp(
        `^${base}/sites/([^/]+)/(roles|members)$`));
      if (m && method === "GET") {
        const fn = m[2] === "roles" ? "listRoles" : "listMembers";
        return { status: 200, body: service[fn](a, dec(m[1])) };
      }
      if (m && method === "POST") {
        if (m[2] === "roles")
          return { status: 201,
            body: service.createRole(a, dec(m[1]), body) };
        return { status: 201,
          body: await service.inviteMember(a, dec(m[1]), body) };
      }
      m = clean.match(new RegExp(
        `^${base}/sites/([^/]+)/members/([^/]+)$`));
      if (m && method === "PATCH")
        return { status: 200, body: service.changeRole(
          a, dec(m[1]), dec(m[2]), body) };
      if (m && method === "DELETE")
        return { status: 200, body: await service.removeMember(
          a, dec(m[1]), dec(m[2]), body) };
      m = clean.match(new RegExp(
        `^${base}/sites/([^/]+)/check$`));
      if (m && method === "POST")
        return { status: 200, body: service.checkPermission(
          a, dec(m[1]), body?.permissionKey) };
      m = clean.match(new RegExp(
        `^${base}/sites/([^/]+)/(my-permissions|history|approvals|stats)$`));
      if (m && method === "GET") {
        const fn = { "my-permissions": "myPermissions",
          history: "history", approvals: "listApprovals",
          stats: "stats" }[m[2]];
        return { status: 200, body: service[fn](a, dec(m[1])) };
      }
      m = clean.match(new RegExp(`^${base}/sites/([^/]+)$`));
      if (m && method === "GET")
        return { status: 200, body: service.getSite(a, dec(m[1])) };
      const known = clean.startsWith(base);
      const code = known ? "VALIDATION" : "NOT_FOUND";
      return { status: known ? 405 : 404,
        body: { error: { code, messages: errorMessages(code) },
          screen: sitePermissionErrorScreen(code, locale) } };
    } catch (e) {
      const code = e.code ?? "INTERNAL";
      const details = e.details ? { details: e.details } : {};
      return { status: e.status ?? 500,
        body: { error: { code, messages: errorMessages(code),
            ...details },
          screen: sitePermissionErrorScreen(code, locale) } };
    }
  };
}
