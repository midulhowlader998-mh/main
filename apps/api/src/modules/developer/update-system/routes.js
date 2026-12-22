// ধাপ ৬৯৩ পথ-কারখানা: যৌথ সার্ভারে যুক্ত করা সমন্বয়কারীর
// কাজ। ভাড়াটে/অভিনেতা/ভূমিকা হোস্ট অধিবেশন থেকে; দেহ
// থেকে কখনো নয়। খণ্ডের API (POST /updates/releases,
// POST /updates/{id}/rollout, POST /updates/{id}/rollback)
// এই উপসর্গের নিচে বসে।
import { errorMessages } from "./errors.js";
import { updateSystemScreen,
  updateSystemErrorScreen } from "./screen.js";
const dec = (v) => {
  try { return decodeURIComponent(v); } catch { return v; }
};
export const UPDATE_SYSTEM_ROUTES = Object.freeze([
  "POST /api/developer/update-system/releases",
  "GET /api/developer/update-system/releases",
  "GET /api/developer/update-system/releases/:releaseId",
  "PATCH /api/developer/update-system/releases/:releaseId",
  "POST /api/developer/update-system/releases/:releaseId/approve",
  "POST /api/developer/update-system/releases/:releaseId/rollout/start",
  "POST /api/developer/update-system/releases/:releaseId/rollout/advance",
  "POST /api/developer/update-system/releases/:releaseId/rollout/pause",
  "POST /api/developer/update-system/releases/:releaseId/rollout/resume",
  "POST /api/developer/update-system/releases/:releaseId/rollout/halt",
  "POST /api/developer/update-system/releases/:releaseId/rollback",
  "POST /api/developer/update-system/availability/check",
  "GET /api/developer/update-system/screen",
  "GET /api/admin/developer/update-system/audit",
  "GET /api/admin/developer/update-system/stats",
]);
export function createUpdateSystemRoutes(service) {
  return async function handle(
    { method, path, actor = {}, body = {}, query = {} } = {}) {
    const locale = query.locale === "en" ? "en" : "bn";
    const clean = String(path ?? "").split("?")[0];
    const a = { tenantId: actor.tenantId ?? null,
      actorId: actor.actorId ?? null,
      role: actor.role ?? "developer" };
    try {
      const base = "/api/developer/update-system";
      if (method === "POST" && clean === `${base}/releases`)
        return { status: 201,
          body: service.createRelease(a, body) };
      if (method === "GET" && clean === `${base}/releases`)
        return { status: 200,
          body: service.listReleases(a) };
      if (method === "POST"
        && clean === `${base}/availability/check`)
        return { status: 200,
          body: await service.checkAvailability(a, body) };
      if (method === "GET" && clean === `${base}/screen`) {
        let availability = null;
        if (query.kind && query.artifactId && query.current) {
          availability = await service.checkAvailability(a, {
            kind: query.kind, artifactId: query.artifactId,
            currentVersion: query.current,
            ...(query.bucket !== undefined
              ? { bucket: Number(query.bucket) } : {}) });
        }
        return { status: 200, body: { screen:
          updateSystemScreen(
            { releases: service.listReleases(a).releases,
              availability, role: a.role,
              writesFrozen: service.isFrozen(),
              registryBound: service.registryPortBound() },
            locale) } };
      }
      if (method === "GET"
        && clean === "/api/admin/developer/update-system/audit")
        return { status: 200, body: service.auditTrail(a) };
      if (method === "GET"
        && clean === "/api/admin/developer/update-system/stats")
        return { status: 200, body: service.stats(a) };
      let m = clean.match(new RegExp(
        `^${base}/releases/([^/]+)/rollout/`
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
        `^${base}/releases/([^/]+)/(approve|rollback)$`));
      if (method === "POST" && m) {
        const id = dec(m[1]);
        if (m[2] === "approve")
          return { status: 200,
            body: service.approveRelease(a, id, body) };
        return { status: 200,
          body: service.rollbackRelease(a, id) };
      }
      m = clean.match(new RegExp(`^${base}/releases/([^/]+)$`));
      if (method === "GET" && m)
        return { status: 200,
          body: service.getRelease(a, dec(m[1])) };
      if (method === "PATCH" && m)
        return { status: 200,
          body: service.updateRelease(a, dec(m[1]), body) };
      const known = clean.startsWith(base)
        || clean.startsWith("/api/admin/developer/update-system");
      const code = known ? "VALIDATION" : "NOT_FOUND";
      return { status: known ? 405 : 404,
        body: { error: { code, messages: errorMessages(code) },
          screen: updateSystemErrorScreen(code, locale) } };
    } catch (e) {
      const code = e.code ?? "INTERNAL";
      const details = e.details ? { details: e.details } : {};
      return { status: e.status ?? 500,
        body: { error: { code, messages: errorMessages(code),
            ...details },
          screen: updateSystemErrorScreen(code, locale) } };
    }
  };
}
