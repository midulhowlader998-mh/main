import { EscrowStatusError, ERROR_TEXT } from "./errors.js";
import { escrowStatusScreen, escrowOpsScreen } from "./screen.js";

/**
 * Route factory (step 443) — NOT wired into the shared server here; the
 * coordinator mounts it. Tenant, actor and role come from the host session
 * context only; any tenantId/actorId/actorRole in the body is overwritten
 * (spoof-proof).
 *
 *   POST /api/escrow                              create from contract
 *   GET  /api/escrow                              list for actor / ops
 *   GET  /api/escrow/ops/overview                 ops totals + disputes
 *   GET  /api/escrow/:id                          status view
 *   GET  /api/escrow/:id/screen                   status screen model
 *   GET  /api/escrow/:id/audit | /ledger
 *   POST /api/escrow/:id/fund|release|refund      milestoneId in body
 *   POST /api/escrow/:id/milestones/:mid/deliver|approve|dispute
 *   POST /api/escrow/:id/milestones/:mid/refund-consent
 *   POST /api/escrow/:id/milestones/:mid/dispute/resolve-propose|resolve-approve
 *   POST /api/escrow/:id/split/propose|respond
 *   POST /api/escrow/:id/cancel | /sync
 */
export function createEscrowStatusRoutes(service) {
  const ctx = (c, b, extra = {}) => ({
    ...b, ...extra,
    tenantId: c.tenantId, actorId: c.actorId, actorRole: c.actorRole,
  });
  const routes = [
    ["POST", /^\/api\/escrow$/, 201, (c, b) => service.createEscrow(ctx(c, b))],
    ["GET", /^\/api\/escrow$/, 200, (c) =>
      service.listForActor({ tenantId: c.tenantId, actorId: c.actorId, actorRole: c.actorRole })],
    ["GET", /^\/api\/escrow\/ops\/overview$/, 200, async (c) => {
      const overview = await service.opsOverview(
        { tenantId: c.tenantId, actorId: c.actorId, actorRole: c.actorRole });
      return { overview, screen: escrowOpsScreen(overview, c.locale) };
    }],
    ["GET", /^\/api\/escrow\/([^/]+)$/, 200, (c, b, [escrowId]) =>
      service.getEscrowView({ tenantId: c.tenantId, actorId: c.actorId, actorRole: c.actorRole, escrowId })],
    ["GET", /^\/api\/escrow\/([^/]+)\/screen$/, 200, async (c, b, [escrowId]) => {
      const view = await service.getEscrowView(
        { tenantId: c.tenantId, actorId: c.actorId, actorRole: c.actorRole, escrowId });
      return escrowStatusScreen(view, c.locale);
    }],
    ["GET", /^\/api\/escrow\/([^/]+)\/audit$/, 200, (c, b, [escrowId]) =>
      service.auditFor({ tenantId: c.tenantId, actorId: c.actorId, actorRole: c.actorRole, escrowId })],
    ["GET", /^\/api\/escrow\/([^/]+)\/ledger$/, 200, (c, b, [escrowId]) =>
      service.ledgerFor({ tenantId: c.tenantId, actorId: c.actorId, actorRole: c.actorRole, escrowId })],
    ["POST", /^\/api\/escrow\/([^/]+)\/fund$/, 200, (c, b, [escrowId]) =>
      service.fundMilestone(ctx(c, b, { escrowId }))],
    ["POST", /^\/api\/escrow\/([^/]+)\/release$/, 200, (c, b, [escrowId]) =>
      service.releaseMilestone(ctx(c, b, { escrowId }))],
    ["POST", /^\/api\/escrow\/([^/]+)\/refund$/, 200, (c, b, [escrowId]) =>
      service.refundMilestone(ctx(c, b, { escrowId }))],
    ["POST", /^\/api\/escrow\/([^/]+)\/milestones\/([^/]+)\/deliver$/, 200,
      (c, b, [escrowId, milestoneId]) => service.deliverMilestone(ctx(c, b, { escrowId, milestoneId }))],
    ["POST", /^\/api\/escrow\/([^/]+)\/milestones\/([^/]+)\/approve$/, 200,
      (c, b, [escrowId, milestoneId]) => service.approveMilestone(ctx(c, b, { escrowId, milestoneId }))],
    ["POST", /^\/api\/escrow\/([^/]+)\/milestones\/([^/]+)\/refund-consent$/, 200,
      (c, b, [escrowId, milestoneId]) => service.consentRefund(ctx(c, b, { escrowId, milestoneId }))],
    ["POST", /^\/api\/escrow\/([^/]+)\/milestones\/([^/]+)\/dispute$/, 200,
      (c, b, [escrowId, milestoneId]) => service.openDispute(ctx(c, b, { escrowId, milestoneId }))],
    ["POST", /^\/api\/escrow\/([^/]+)\/milestones\/([^/]+)\/dispute\/resolve-propose$/, 200,
      (c, b, [escrowId, milestoneId]) => service.proposeDisputeResolution(ctx(c, b, { escrowId, milestoneId }))],
    ["POST", /^\/api\/escrow\/([^/]+)\/milestones\/([^/]+)\/dispute\/resolve-approve$/, 200,
      (c, b, [escrowId, milestoneId]) => service.approveDisputeResolution(ctx(c, b, { escrowId, milestoneId }))],
    ["POST", /^\/api\/escrow\/([^/]+)\/split\/propose$/, 200, (c, b, [escrowId]) =>
      service.proposeSplit(ctx(c, b, { escrowId }))],
    ["POST", /^\/api\/escrow\/([^/]+)\/split\/respond$/, 200, (c, b, [escrowId]) =>
      service.respondSplit(ctx(c, b, { escrowId }))],
    ["POST", /^\/api\/escrow\/([^/]+)\/cancel$/, 200, (c, b, [escrowId]) =>
      service.cancelEscrow(ctx(c, b, { escrowId }))],
    ["POST", /^\/api\/escrow\/([^/]+)\/sync$/, 200, (c, b, [escrowId]) =>
      service.syncStatus(ctx(c, b, { escrowId }))],
  ];

  return async function handle({ method, path, context, body = {} }) {
    for (const [m, pattern, status, fn] of routes) {
      if (m !== method) continue;
      const match = pattern.exec(path);
      if (!match) continue;
      try {
        const data = await fn(context, body ?? {}, match.slice(1).map(decodeURIComponent));
        return { status, body: { data } };
      } catch (e) {
        if (e instanceof EscrowStatusError) {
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
