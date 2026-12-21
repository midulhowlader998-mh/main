import { DisputeError, ERROR_TEXT } from "./errors.js";
import { disputePartyScreen, disputeReviewScreen, disputeDecisionScreen } from "./screen.js";

/**
 * Route factory (step 448) — NOT wired into the shared server here; the
 * coordinator mounts it. Tenant, actor and role come from the host session
 * context only; any tenantId/actorId/actorRole in the body is ignored
 * (spoof-proof).
 *
 *   POST /api/disputes                       open (contract-bound, escrow frozen)
 *   GET  /api/disputes                       mine (party or assigned decider)
 *   GET  /api/disputes/:id                   privacy-filtered view + party screen
 *   GET  /api/disputes/:id/review-screen     decider side-by-side screen
 *   GET  /api/disputes/:id/decision-screen   bn/en decision + split
 *   POST /api/disputes/:id/respond|evidence|assign-decider|review|reopen-evidence
 *   POST /api/disputes/:id/decide|acknowledge|close-appeal-window|execute
 *   POST /api/disputes/:id/appeal|assign-appeal-decider|decide-appeal
 *   POST /api/disputes/:id/settlement|settlement/respond|withdraw
 */
export function createDisputeRoutes(service) {
  // actorRole is forwarded only to the role-checked actions; other service
  // methods reject unknown fields, and body-supplied roles never survive.
  const ctx = (c, b, extra = {}) => ({
    ...b, tenantId: c.tenantId, actorId: c.actorId, ...extra,
  });
  const ctxRole = (c, b, extra = {}) => ctx(c, b, { actorRole: c.actorRole, ...extra });
  const routes = [
    ["POST", /^\/api\/disputes$/, (c, b) => service.openDispute(ctx(c, b))],
    ["GET", /^\/api\/disputes$/, (c) =>
      service.listMine({ tenantId: c.tenantId, actorId: c.actorId })],
    ["GET", /^\/api\/disputes\/([^/]+)$/, async (c, b, [disputeId]) => {
      const dispute = await service.getDispute({ tenantId: c.tenantId, actorId: c.actorId, disputeId });
      return { dispute, screen: disputePartyScreen(dispute, c.locale) };
    }],
    ["GET", /^\/api\/disputes\/([^/]+)\/review-screen$/, async (c, b, [disputeId]) => {
      const dispute = await service.getDispute({ tenantId: c.tenantId, actorId: c.actorId, disputeId });
      if (c.actorId !== dispute.deciderId && c.actorId !== dispute.appealDeciderId) {
        throw new DisputeError("NOT_FOUND", "dispute not found", 404);
      }
      return disputeReviewScreen(dispute, c.locale);
    }],
    ["GET", /^\/api\/disputes\/([^/]+)\/decision-screen$/, async (c, b, [disputeId]) => {
      const dispute = await service.getDispute({ tenantId: c.tenantId, actorId: c.actorId, disputeId });
      return disputeDecisionScreen(dispute, c.locale);
    }],
    ["POST", /^\/api\/disputes\/([^/]+)\/respond$/, (c, b, [disputeId]) =>
      service.respondDispute(ctx(c, b, { disputeId }))],
    ["POST", /^\/api\/disputes\/([^/]+)\/evidence$/, (c, b, [disputeId]) =>
      service.addEvidence(ctx(c, b, { disputeId }))],
    ["POST", /^\/api\/disputes\/([^/]+)\/assign-decider$/, (c, b, [disputeId]) =>
      service.assignDecider(ctxRole(c, b, { disputeId }))],
    ["POST", /^\/api\/disputes\/([^/]+)\/review$/, (c, b, [disputeId]) =>
      service.moveToReview(ctx(c, b, { disputeId }))],
    ["POST", /^\/api\/disputes\/([^/]+)\/reopen-evidence$/, (c, b, [disputeId]) =>
      service.reopenEvidence(ctx(c, b, { disputeId }))],
    ["POST", /^\/api\/disputes\/([^/]+)\/decide$/, (c, b, [disputeId]) =>
      service.decide(ctx(c, b, { disputeId }))],
    ["POST", /^\/api\/disputes\/([^/]+)\/acknowledge$/, (c, b, [disputeId]) =>
      service.acknowledgeDecision(ctx(c, b, { disputeId }))],
    ["POST", /^\/api\/disputes\/([^/]+)\/close-appeal-window$/, (c, b, [disputeId]) =>
      service.closeAppealWindow(ctxRole(c, b, { disputeId }))],
    ["POST", /^\/api\/disputes\/([^/]+)\/execute$/, (c, b, [disputeId]) =>
      service.executeDecision(ctxRole(c, b, { disputeId }))],
    ["POST", /^\/api\/disputes\/([^/]+)\/appeal$/, (c, b, [disputeId]) =>
      service.appeal(ctx(c, b, { disputeId }))],
    ["POST", /^\/api\/disputes\/([^/]+)\/assign-appeal-decider$/, (c, b, [disputeId]) =>
      service.assignAppealDecider(ctxRole(c, b, { disputeId }))],
    ["POST", /^\/api\/disputes\/([^/]+)\/decide-appeal$/, (c, b, [disputeId]) =>
      service.decideAppeal(ctx(c, b, { disputeId }))],
    ["POST", /^\/api\/disputes\/([^/]+)\/settlement$/, (c, b, [disputeId]) =>
      service.proposeSettlement(ctx(c, b, { disputeId }))],
    ["POST", /^\/api\/disputes\/([^/]+)\/settlement\/respond$/, (c, b, [disputeId]) =>
      service.respondSettlement(ctx(c, b, { disputeId }))],
    ["POST", /^\/api\/disputes\/([^/]+)\/withdraw$/, (c, b, [disputeId]) =>
      service.withdrawDispute(ctx(c, b, { disputeId }))],
  ];

  return async function handle({ method, path, context, body = {} }) {
    for (const [m, pattern, fn] of routes) {
      if (m !== method) continue;
      const match = pattern.exec(path);
      if (!match) continue;
      try {
        const data = await fn(context, body ?? {}, match.slice(1).map(decodeURIComponent));
        return { status: method === "POST" ? 201 : 200, body: { data } };
      } catch (e) {
        if (e instanceof DisputeError) {
          const text = ERROR_TEXT[e.code] ?? ERROR_TEXT.VALIDATION;
          return {
            status: e.status,
            body: { error: { code: e.code, message: context?.locale === "en" ? text.en : text.bn, details: e.details ?? null } },
          };
        }
        throw e;
      }
    }
    return { status: 404, body: { error: { code: "NOT_FOUND", message: ERROR_TEXT.NOT_FOUND.bn, details: null } } };
  };
}
