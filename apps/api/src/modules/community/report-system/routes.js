import { ReportSystemError, ERROR_TEXT } from "./errors.js";
import { reportFormScreen, myReportsScreen, reviewQueueScreen, ownerNoticeScreen } from "./screen.js";
/** Route factory (step 503) — NOT wired into the shared server here; the
 * coordinator mounts it. Tenant, actor, reviewer flags and age band come
 * from the host session only; body copies are overridden/ignored. */
export function createReportSystemRoutes(service) {
  const host = (c) => ({ tenantId: c.tenantId, actorId: c.actorId ?? null,
    isReviewer: c.isReviewer === true, isPlatformAdmin: c.isPlatformAdmin === true,
    ageBand: c.ageBand });
  const routes = [
    ["POST", /^\/api\/reports$/, (c, b) => service.fileReport({ ...b, ...host(c) })],
    ["GET", /^\/api\/reports\/form-screen$/, async (c) => reportFormScreen(c.locale)],
    ["GET", /^\/api\/reports\/mine$/, (c) => service.myReports(host(c))],
    ["GET", /^\/api\/reports\/mine\/screen$/, async (c) =>
      myReportsScreen(await service.myReports(host(c)), c.locale)],
    ["GET", /^\/api\/reports\/owner-notices$/, (c) => service.ownerNotices(host(c))],
    ["GET", /^\/api\/reports\/owner-notices\/screen$/, async (c) =>
      ownerNoticeScreen(await service.ownerNotices(host(c)), c.locale)],
    ["POST", /^\/api\/reports\/([^/]+)\/appeal$/, (c, b, [reportId]) =>
      service.appealReport({ ...b, ...host(c), reportId })],
    ["GET", /^\/api\/reports\/([^/]+)\/evidence\/([^/]+)\/access$/, (c, b, [reportId, evidenceId]) =>
      service.evidenceAccess({ ...host(c), reportId, evidenceId })],
    ["GET", /^\/api\/admin\/reports$/, (c) => service.reviewQueue(host(c))],
    ["GET", /^\/api\/admin\/reports\/screen$/, async (c) =>
      reviewQueueScreen(await service.reviewQueue(host(c)), c.locale)],
    ["POST", /^\/api\/admin\/reports\/([^/]+)\/claim$/, (c, b, [reportId]) =>
      service.claimCluster({ ...b, ...host(c), reportId })],
    ["POST", /^\/api\/admin\/reports\/([^/]+)\/decision$/, (c, b, [reportId]) =>
      service.decideReport({ ...b, ...host(c), reportId })],
    ["POST", /^\/api\/admin\/reports\/appeals\/([^/]+)\/decision$/, (c, b, [appealId]) =>
      service.decideAppeal({ ...b, ...host(c), appealId })],
    ["GET", /^\/api\/admin\/reports\/audit$/, (c) => service.listAudit(host(c))],
  ];
  return async function handle({ method, path, context, body = {} }) {
    for (const [m, pattern, fn] of routes) {
      if (m !== method) continue;
      const match = pattern.exec(path); if (!match) continue;
      try {
        const data = await fn(context, body ?? {}, match.slice(1).map(decodeURIComponent));
        return { status: method === "POST" ? 201 : 200, body: { data } };
      } catch (e) {
        if (e instanceof ReportSystemError) {
          const text = ERROR_TEXT[e.code] ?? ERROR_TEXT.VALIDATION;
          return { status: e.status, body: { error: { code: e.code,
            message: context?.locale === "en" ? text.en : text.bn, details: e.details ?? null } } };
        }
        throw e;
      }
    }
    return { status: 404, body: { error: { code: "NOT_FOUND", message: ERROR_TEXT.NOT_FOUND.bn, details: null } } };
  };
}
