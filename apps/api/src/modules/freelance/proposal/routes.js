import { ProposalError, ERROR_TEXT } from "./errors.js";
import { proposalCompareScreen, proposalAcceptScreen, proposalWriteScreen } from "./screen.js";

/**
 * Route factory (step 438) — NOT wired into the shared server here; the
 * coordinator mounts it. Tenant and actor come from the host session
 * context only; any tenantId/actorId in the body is ignored (spoof-proof).
 *
 *   POST /api/jobs/:id/proposals        submit
 *   GET  /api/jobs/:id/proposals        list (owner: all, proposer: own)
 *   GET  /api/jobs/:id/proposals/compare owner comparison + screen
 *   GET  /api/proposals/:id             participant view
 *   POST /api/proposals/:id/revise|counter|counter/respond|discuss
 *   POST /api/proposals/:id/accept|withdraw|reject
 *   GET  /api/proposals/write-screen
 */
export function createProposalRoutes(service) {
  const routes = [
    ["POST", /^\/api\/jobs\/([^/]+)\/proposals$/, (c, b, [jobId]) =>
      service.submitProposal({ ...b, tenantId: c.tenantId, actorId: c.actorId, jobId })],
    ["GET", /^\/api\/jobs\/([^/]+)\/proposals$/, (c, b, [jobId]) =>
      service.listForJob({ tenantId: c.tenantId, actorId: c.actorId, jobId })],
    ["GET", /^\/api\/jobs\/([^/]+)\/proposals\/compare$/, async (c, b, [jobId]) => {
      const compare = await service.compareForJob({ tenantId: c.tenantId, actorId: c.actorId, jobId });
      return { compare, screen: proposalCompareScreen(compare, c.locale) };
    }],
    ["GET", /^\/api\/proposals\/write-screen$/, (c) => proposalWriteScreen(c.locale)],
    ["GET", /^\/api\/proposals\/([^/]+)$/, (c, b, [proposalId]) =>
      service.getProposal({ tenantId: c.tenantId, actorId: c.actorId, proposalId })],
    ["GET", /^\/api\/proposals\/([^/]+)\/accept-screen$/, async (c, b, [proposalId]) => {
      const p = await service.getProposal({ tenantId: c.tenantId, actorId: c.actorId, proposalId });
      return proposalAcceptScreen(p, c.locale);
    }],
    ["POST", /^\/api\/proposals\/([^/]+)\/revise$/, (c, b, [proposalId]) =>
      service.reviseProposal({ ...b, tenantId: c.tenantId, actorId: c.actorId, proposalId })],
    ["POST", /^\/api\/proposals\/([^/]+)\/discuss$/, (c, b, [proposalId]) =>
      service.addDiscussionMessage({ ...b, tenantId: c.tenantId, actorId: c.actorId, proposalId })],
    ["POST", /^\/api\/proposals\/([^/]+)\/counter$/, (c, b, [proposalId]) =>
      service.counterOffer({ ...b, tenantId: c.tenantId, actorId: c.actorId, proposalId })],
    ["POST", /^\/api\/proposals\/([^/]+)\/counter\/respond$/, (c, b, [proposalId]) =>
      service.respondCounter({ ...b, tenantId: c.tenantId, actorId: c.actorId, proposalId })],
    ["POST", /^\/api\/proposals\/([^/]+)\/accept$/, (c, b, [proposalId]) =>
      service.acceptProposal({ ...b, tenantId: c.tenantId, actorId: c.actorId, proposalId })],
    ["POST", /^\/api\/proposals\/([^/]+)\/withdraw$/, (c, b, [proposalId]) =>
      service.withdrawProposal({ tenantId: c.tenantId, actorId: c.actorId, proposalId, expectedVersion: b?.expectedVersion })],
    ["POST", /^\/api\/proposals\/([^/]+)\/reject$/, (c, b, [proposalId]) =>
      service.rejectProposal({ tenantId: c.tenantId, actorId: c.actorId, proposalId, reasonCode: b?.reasonCode })],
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
        if (e instanceof ProposalError) {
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
