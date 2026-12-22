// ধাপ ৭৫৩ পথ-কারখানা: যৌথ সার্ভারে যুক্ত করা সমন্বয়কারীর
// কাজ। ভাড়াটে/অভিনেতা/ভূমিকা হোস্ট অধিবেশন থেকে; দেহ
// থেকে কখনো নয়। খণ্ডের API (POST /api/admin/releases,
// GET /api/admin/releases/:id/checks) এই উপসর্গের নিচে বসে।
import { errorMessages } from "./errors.js";
import { releaseProcessScreen,
  releaseProcessErrorScreen } from "./screen.js";
const dec = (v) => {
  try { return decodeURIComponent(v); } catch { return v; }
};
export const RELEASE_PROCESS_ROUTES = Object.freeze([
  "POST /api/developer/release-process/candidates",
  "GET /api/developer/release-process/candidates",
  "GET /api/developer/release-process/candidates/:releaseId",
  "PATCH /api/developer/release-process/candidates/:releaseId",
  "POST /api/developer/release-process/candidates/:releaseId/gates/:gate",
  "GET /api/developer/release-process/candidates/:releaseId/checks",
  "POST /api/developer/release-process/candidates/:releaseId/submit",
  "POST /api/developer/release-process/candidates/:releaseId/approve",
  "POST /api/developer/release-process/candidates/:releaseId/reject",
  "POST /api/developer/release-process/candidates/:releaseId/cancel",
  "POST /api/developer/release-process/candidates/:releaseId/rollout/start",
  "POST /api/developer/release-process/candidates/:releaseId/rollout/advance",
  "POST /api/developer/release-process/candidates/:releaseId/rollout/pause",
  "POST /api/developer/release-process/candidates/:releaseId/rollout/resume",
  "POST /api/developer/release-process/candidates/:releaseId/rollout/halt",
  "POST /api/developer/release-process/candidates/:releaseId/rollback",
  "GET /api/developer/release-process/screen",
  "GET /api/admin/developer/release-process/audit",
  "GET /api/admin/developer/release-process/stats",
]);
export function createReleaseProcessRoutes(service) {
  return async function handle(
    { method, path, actor = {}, body = {}, query = {} } = {}) {
    const locale = query.locale === "en" ? "en" : "bn";
    const clean = String(path ?? "").split("?")[0];
    const a = { tenantId: actor.tenantId ?? null,
      actorId: actor.actorId ?? null,
      role: actor.role ?? "developer" };
    try {
      const base = "/api/developer/release-process";
      if (method === "POST" && clean === `${base}/candidates`)
        return { status: 201,
          body: service.createCandidate(a, body) };
      if (method === "GET" && clean === `${base}/candidates`)
        return { status: 200,
          body: service.listCandidates(a) };
      if (method === "GET" && clean === `${base}/screen`)
        return { status: 200, body: { screen:
          releaseProcessScreen(
            { candidates: service.listCandidates(a).candidates,
              role: a.role,
              writesFrozen: service.isFrozen(),
              evidencePortBound: service.evidencePortBound() },
            locale) } };
      if (method === "GET"
        && clean === "/api/admin/developer/release-process/audit")
        return { status: 200, body: service.auditTrail(a) };
      if (method === "GET"
        && clean === "/api/admin/developer/release-process/stats")
        return { status: 200, body: service.stats(a) };
      let m = clean.match(new RegExp(
        `^${base}/candidates/([^/]+)/gates/([^/]+)$`));
      if (method === "POST" && m)
        return { status: 200, body: await service.attestGate(
          a, dec(m[1]), dec(m[2]), body) };
      m = clean.match(new RegExp(
        `^${base}/candidates/([^/]+)/checks$`));
      if (method === "GET" && m)
        return { status: 200,
          body: service.checks(a, dec(m[1])) };
      m = clean.match(new RegExp(
        `^${base}/candidates/([^/]+)/rollout/`
        + "(start|advance|pause|resume|halt)$"));
      if (method === "POST" && m) {
        const id = dec(m[1]);
        if (m[2] === "start")
          return { status: 200,
            body: service.startRollout(a, id) };
        if (m[2] === "advance")
          return { status: 200,
            body: service.advanceRollout(a, id) };
        if (m[2] === "pause")
          return { status: 200,
            body: service.pauseRollout(a, id) };
        if (m[2] === "resume")
          return { status: 200,
            body: service.resumeRollout(a, id) };
        return { status: 200,
          body: service.haltRollout(a, id, body) };
      }
      m = clean.match(new RegExp(
        `^${base}/candidates/([^/]+)/`
        + "(submit|approve|reject|cancel|rollback)$"));
      if (method === "POST" && m) {
        const id = dec(m[1]);
        if (m[2] === "submit")
          return { status: 200,
            body: service.submitForReview(a, id) };
        if (m[2] === "approve")
          return { status: 200,
            body: service.approve(a, id, body) };
        if (m[2] === "reject")
          return { status: 200,
            body: service.reject(a, id, body) };
        if (m[2] === "cancel")
          return { status: 200,
            body: service.cancelCandidate(a, id) };
        return { status: 200,
          body: service.rollback(a, id, body) };
      }
      m = clean.match(new RegExp(`^${base}/candidates/([^/]+)$`));
      if (method === "GET" && m)
        return { status: 200,
          body: service.getCandidate(a, dec(m[1])) };
      if (method === "PATCH" && m)
        return { status: 200,
          body: service.updateCandidate(a, dec(m[1]), body) };
      const known = clean.startsWith(base)
        || clean.startsWith("/api/admin/developer/release-process");
      const code = known ? "VALIDATION" : "NOT_FOUND";
      return { status: known ? 405 : 404,
        body: { error: { code, messages: errorMessages(code) },
          screen: releaseProcessErrorScreen(code, locale) } };
    } catch (e) {
      const code = e.code ?? "INTERNAL";
      const details = e.details ? { details: e.details } : {};
      return { status: e.status ?? 500,
        body: { error: { code, messages: errorMessages(code),
            ...details },
          screen: releaseProcessErrorScreen(code, locale) } };
    }
  };
}
