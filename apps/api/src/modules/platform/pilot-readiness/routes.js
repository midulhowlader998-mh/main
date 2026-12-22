// ধাপ ৮০৩ পথ-কারখানা: যৌথ সার্ভারে যুক্ত করা সমন্বয়কারীর কাজ
// (unwired)। ভাড়াটে/অভিনেতা/ভূমিকা/staffGrant হোস্ট অধিবেশনের
// tenant membership থেকে; দেহ থেকে কখনো নয়। খণ্ডের API
// (POST /pilot/cohorts, POST /pilot/cohorts/:id/members,
// PATCH /pilot/checklist/:id, GET /pilot/cohorts/:id/readiness)
// এই নাম-স্থানের নিচে বসে, যাতে সংঘর্ষ না হয়।
import { errorMessages } from "./errors.js";
import { pilotReadinessScreen, pilotReadinessErrorScreen }
  from "./screen.js";
const dec = (v) => { try { return decodeURIComponent(v); } catch { return v; } };
export const PILOT_READINESS_ROUTES = Object.freeze([
  "POST /api/platform/pilot-readiness/cohorts",
  "GET /api/platform/pilot-readiness/cohorts",
  "GET /api/platform/pilot-readiness/cohorts/:id",
  "POST /api/platform/pilot-readiness/cohorts/:id/patch",
  "POST /api/platform/pilot-readiness/cohorts/:id/members",
  "GET /api/platform/pilot-readiness/cohorts/:id/members",
  "POST /api/platform/pilot-readiness/cohorts/:id/members/:memberActorId/revoke-invite",
  "POST /api/platform/pilot-readiness/cohorts/:id/members/:memberActorId/remove",
  "POST /api/platform/pilot-readiness/cohorts/:id/accept-invite",
  "POST /api/platform/pilot-readiness/cohorts/:id/decline",
  "POST /api/platform/pilot-readiness/cohorts/:id/consent",
  "POST /api/platform/pilot-readiness/cohorts/:id/withdraw-consent",
  "GET /api/platform/pilot-readiness/cohorts/:id/checklist",
  "POST /api/platform/pilot-readiness/cohorts/:id/checklist/:key",
  "GET /api/platform/pilot-readiness/cohorts/:id/readiness",
  "POST /api/platform/pilot-readiness/cohorts/:id/open",
  "POST /api/platform/pilot-readiness/cohorts/:id/close",
  "GET /api/platform/pilot-readiness/cohorts/:id/access",
  "GET /api/platform/pilot-readiness/cohorts/:id/evidence",
  "GET /api/platform/pilot-readiness/me",
  "GET /api/platform/pilot-readiness/screen",
  "GET /api/admin/platform/pilot-readiness/audit",
  "GET /api/admin/platform/pilot-readiness/stats",
]);
export function createPilotReadinessRoutes(service) {
  return async function handle(
    { method, path, actor = {}, body = {}, query = {} } = {}) {
    const locale = query.locale === "en" ? "en" : "bn";
    const clean = String(path ?? "").split("?")[0];
    const a = { tenantId: actor.tenantId ?? null,
      actorId: actor.actorId ?? null, role: actor.role ?? "pilot_member",
      staffGrant: actor.staffGrant === true };
    try {
      const base = "/api/platform/pilot-readiness";
      if (method === "POST" && clean === `${base}/cohorts`)
        return { status: 201, body: service.createCohort(a, body) };
      if (method === "GET" && clean === `${base}/cohorts`)
        return { status: 200, body: service.listCohorts(a) };
      if (method === "GET" && clean === `${base}/me`)
        return { status: 200, body: service.myMemberships(a) };
      if (method === "GET" && clean === `${base}/screen`)
        return { status: 200, body: { screen: pilotReadinessScreen(
          await service.screenData(a, query.cohortId ?? null), locale) } };
      if (method === "GET"
        && clean === "/api/admin/platform/pilot-readiness/audit")
        return { status: 200, body: service.auditTrail(a) };
      if (method === "GET"
        && clean === "/api/admin/platform/pilot-readiness/stats")
        return { status: 200, body: service.stats(a) };
      let m = clean.match(new RegExp(
        `^${base}/cohorts/([^/]+)/members/([^/]+)/`
        + "(revoke-invite|remove)$"));
      if (method === "POST" && m)
        return { status: 200, body: m[3] === "remove"
          ? service.removeMember(a, dec(m[1]), dec(m[2]), body)
          : service.revokeInvite(a, dec(m[1]), dec(m[2]), body) };
      m = clean.match(new RegExp(
        `^${base}/cohorts/([^/]+)/checklist/([^/]+)$`));
      if (method === "POST" && m)
        return { status: 200, body: await service.setChecklistItem(
          a, dec(m[1]), dec(m[2]), body) };
      m = clean.match(new RegExp(
        `^${base}/cohorts/([^/]+)/`
        + "(patch|members|accept-invite|decline|consent|"
        + "withdraw-consent|open|close)$"));
      if (method === "POST" && m) {
        const id = dec(m[1]);
        const fn = { patch: "patchCohort", members: "inviteMember",
          "accept-invite": "acceptInvite", decline: "declineInvite",
          consent: "giveConsent", "withdraw-consent": "withdrawConsent",
          open: "openCohort", close: "closeCohort" }[m[2]];
        return { status: m[2] === "members" ? 201 : 200,
          body: await service[fn](a, id, body) };
      }
      m = clean.match(new RegExp(
        `^${base}/cohorts/([^/]+)/`
        + "(members|checklist|readiness|access|evidence)$"));
      if (method === "GET" && m) {
        const id = dec(m[1]);
        const fn = { members: "listMembers", checklist: "listChecklist",
          readiness: "readiness", access: "access",
          evidence: "listEvidence" }[m[2]];
        return { status: 200, body: await service[fn](a, id) };
      }
      m = clean.match(new RegExp(`^${base}/cohorts/([^/]+)$`));
      if (method === "GET" && m)
        return { status: 200, body: service.getCohort(a, dec(m[1])) };
      const known = clean.startsWith(base)
        || clean.startsWith("/api/admin/platform/pilot-readiness");
      const code = known ? "VALIDATION" : "NOT_FOUND";
      return { status: known ? 405 : 404,
        body: { error: { code, messages: errorMessages(code) },
          screen: pilotReadinessErrorScreen(code, locale) } };
    } catch (e) {
      const code = e.code ?? "INTERNAL";
      const details = e.details ? { details: e.details } : {};
      return { status: e.status ?? 500,
        body: { error: { code, messages: errorMessages(code), ...details },
          screen: pilotReadinessErrorScreen(code, locale) } };
    }
  };
}
