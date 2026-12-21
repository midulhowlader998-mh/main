import { ModerationError, ERROR_TEXT } from "./errors.js";
import { moderationReportScreen, moderationQueueScreen, moderationDecisionScreen,
  moderationAppealScreen, moderationNoticeScreen } from "./screen.js";
/** Route factory (step 498) — NOT wired into the shared server here; the
 * coordinator mounts it. Tenant, actor, moderator/ops/system flags, age
 * band and relationship recusal come from the host session only; body
 * copies are overridden/ignored. */
export function createModerationRoutes(service) {
  const host = (c) => ({ tenantId: c.tenantId, actorId: c.actorId ?? null,
    isModerator: c.isModerator === true, isPlatformModerator: c.isPlatformModerator === true,
    isOps: c.isOps === true, isSystem: c.isSystem === true, ageBand: c.ageBand,
    relatedAuthorIds: c.relatedAuthorIds, recusedCaseIds: c.recusedCaseIds });
  const routes = [
    ["POST", /^\/api\/reports$/, (c, b) => service.fileReport({ ...b, ...host(c) })],
    ["GET", /^\/api\/reports\/screen$/, (c, b) => moderationReportScreen(b?.contentType, c.locale)],
    ["POST", /^\/api\/moderation\/automated-flags$/, (c, b) =>
      service.submitAutomatedFlag({ ...b, ...host(c) })],
    ["GET", /^\/api\/moderation\/queue$/, (c) => service.listQueue(host(c))],
    ["GET", /^\/api\/moderation\/queue\/screen$/, async (c) =>
      moderationQueueScreen(await service.listQueue(host(c)), c.locale)],
    ["GET", /^\/api\/moderation\/my-cases$/, (c) => service.listMyCases(host(c))],
    ["GET", /^\/api\/moderation\/audit$/, (c) => service.listAudit(host(c))],
    ["GET", /^\/api\/moderation\/actions$/, (c) => service.listActions(host(c))],
    ["POST", /^\/api\/moderation\/reports\/([^/]+)\/reveal-reporter$/, (c, b, [reportId]) =>
      service.revealReporter({ ...b, ...host(c), reportId })],
    ["GET", /^\/api\/moderation\/([^/]+)$/, (c, b, [caseId]) =>
      service.getCase({ ...host(c), caseId })],
    ["GET", /^\/api\/moderation\/([^/]+)\/decision-screen$/, async (c, b, [caseId]) =>
      moderationDecisionScreen(await service.getCase({ ...host(c), caseId }), c.locale)],
    ["GET", /^\/api\/moderation\/([^/]+)\/appeal-screen$/, async (c, b, [caseId]) =>
      moderationAppealScreen(await service.getCase({ ...host(c), caseId }), c.locale)],
    ["GET", /^\/api\/moderation\/([^/]+)\/notice-screen$/, async (c, b, [caseId]) =>
      moderationNoticeScreen(await service.getCase({ ...host(c), caseId }), c.locale)],
    ["POST", /^\/api\/moderation\/([^/]+)\/claim$/, (c, b, [caseId]) =>
      service.claimCase({ ...b, ...host(c), caseId })],
    ["POST", /^\/api\/moderation\/([^/]+)\/release$/, (c, b, [caseId]) =>
      service.releaseCase({ ...b, ...host(c), caseId })],
    ["POST", /^\/api\/moderation\/([^/]+)\/reassign$/, (c, b, [caseId]) =>
      service.reassignCase({ ...b, ...host(c), caseId })],
    ["POST", /^\/api\/moderation\/([^/]+)\/emergency-hide$/, (c, b, [caseId]) =>
      service.emergencyHide({ ...b, ...host(c), caseId })],
    ["POST", /^\/api\/moderation\/([^/]+)\/decide$/, (c, b, [caseId]) =>
      service.decideCase({ ...b, ...host(c), caseId })],
    ["POST", /^\/api\/moderation\/([^/]+)\/appeal$/, (c, b, [caseId]) =>
      service.appealCase({ ...b, ...host(c), caseId })],
    ["POST", /^\/api\/moderation\/appeals\/([^/]+)\/claim$/, (c, b, [appealId]) =>
      service.claimAppeal({ ...b, ...host(c), appealId })],
    ["POST", /^\/api\/moderation\/appeals\/([^/]+)\/decide$/, (c, b, [appealId]) =>
      service.decideAppeal({ ...b, ...host(c), appealId })],
  ];
  return async function handle({ method, path, context, body = {} }) {
    for (const [m, pattern, fn] of routes) {
      if (m !== method) continue;
      const match = pattern.exec(path); if (!match) continue;
      try {
        const data = await fn(context, body ?? {}, match.slice(1).map(decodeURIComponent));
        return { status: method === "POST" ? 201 : 200, body: { data } };
      } catch (e) {
        if (e instanceof ModerationError) {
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
