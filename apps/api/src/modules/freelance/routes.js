/**
 * HTTP route table for the freelance module (Wave 12 Dev3).
 *
 * Actor identity comes only from the verified session
 * (ctx.accountId); body fields naming a user (ownerId, proposerId,
 * actorId, isOps, …) are never read — handlers allowlist what they
 * forward. Physical/on-site fields are forwarded on purpose so the
 * service rejects them with DIGITAL_ONLY instead of the route
 * silently dropping them.
 *
 * Permissions: public gig discovery is published+unexpired only
 * (service-enforced) with the owner's account id redacted. Personal
 * and party flows are "authenticated"; the service re-checks gig
 * ownership and contract party membership on every call. Ops:
 * dispute review + expiry sweep + dispute list are
 * platform.content.moderate, dispute resolution (money split) is
 * platform.billing.refund, ledger read platform.billing.read, audit
 * platform.audit.read. `can(accountId, code)` is injected from RBAC
 * by the wiring layer and defaults to deny.
 *
 * Escrow funding never trusts a client claim: fund-milestone needs
 * the host-injected verifyEscrow({ accountId, milestone, escrowRef,
 * amountMinor }) to return true (the parent payment system actually
 * holds the money under that reference). With none configured it
 * answers 503 ESCROW_VERIFIER_NOT_CONFIGURED and the milestone stays
 * pending_funding. NOT exposed: kill-switch toggles, other parties'
 * contracts/proposals/ledger.
 */
import { FreelanceError } from "./errors.js";

const STATUS_BY_CODE = {
  VALIDATION: 400, DIGITAL_ONLY: 400, INVALID_CATEGORY: 400,
  REASON_REQUIRED: 400, UNKNOWN_FLAG: 400,
  ACTOR_REQUIRED: 401,
  FORBIDDEN: 403,
  NOT_FOUND: 404,
  DUPLICATE: 409, INVALID_STATE: 409,
  LIMIT_EXCEEDED: 422, REVISION_LIMIT: 422, ESCROW_NOT_VERIFIED: 422,
  MODULE_DISABLED: 503, ESCROW_VERIFIER_NOT_CONFIGURED: 503,
};

const BN_BY_STATUS = {
  400: "তথ্য ঠিকভাবে দেওয়া হয়নি",
  401: "প্রথমে লগইন করতে হবে",
  403: "এই কাজের অনুমতি আপনার নেই",
  404: "খুঁজে পাওয়া যায়নি",
  409: "একই তথ্য আগেই আছে বা অবস্থা বদলে গেছে",
  422: "বর্তমান অবস্থায় এই কাজ করা যাবে না",
  503: "এই সেবা সাময়িকভাবে বন্ধ আছে",
};

export function freelanceHttpError(err) {
  if (err instanceof FreelanceError) {
    const status = STATUS_BY_CODE[err.code] ?? 400;
    const out = new Error(err.message);
    out.status = status;
    out.code = err.code;
    out.messageBn = BN_BY_STATUS[status] ?? BN_BY_STATUS[400];
    if (err.details !== undefined) out.details = err.details;
    return out;
  }
  return err;
}

const pick = (obj, keys) => {
  const out = {};
  for (const k of keys) if (obj && obj[k] !== undefined) out[k] = obj[k];
  return out;
};
const intOrUndefined = (v) => {
  if (v === undefined) return undefined;
  const n = Number(v);
  return Number.isFinite(n) ? Math.trunc(n) : undefined;
};

// Forwarded so the service rejects them loudly (see header).
const PHYSICAL_FIELDS = [
  "shippingAddress", "deliveryAddress", "postalAddress", "address",
  "location", "onSite", "inPerson", "physicalDelivery", "shipping",
  "meetInPerson", "siteVisit", "travelRequired", "deliveryMode",
];
const GIG_FIELDS = [
  "kind", "title", "description", "category", "skills", "languages",
  "amountMinor", "currency", "deliveryDays", "revisionsIncluded",
  "expiresAt", ...PHYSICAL_FIELDS,
];
const GIG_PATCH_FIELDS = [
  "title", "description", "category", "skills", "languages",
  "amountMinor", "currency", "deliveryDays", "revisionsIncluded",
  "expiresAt", ...PHYSICAL_FIELDS,
];
const PROPOSAL_FIELDS = [
  "coverLetter", "amountMinor", "currency", "deliveryDays",
  "revisionsIncluded", "milestonePlan", "expiresAt", ...PHYSICAL_FIELDS,
];
const PROPOSAL_PATCH_FIELDS = [
  "coverLetter", "amountMinor", "currency", "deliveryDays",
  "revisionsIncluded", "milestonePlan", ...PHYSICAL_FIELDS,
];

const MODERATE = "platform.content.moderate";
const REFUND = "platform.billing.refund";
const BILLING_READ = "platform.billing.read";
const AUDIT_READ = "platform.audit.read";

function routeError(status, code, message) {
  const err = new FreelanceError(code, message);
  err.status = status;
  return err;
}

export function createFreelanceRoutes(svc, { can = () => false, verifyEscrow = null } = {}) {
  const wrap = (status, fn) => async (ctx) => {
    try {
      return { status, body: await fn(ctx) };
    } catch (err) {
      throw freelanceHttpError(err);
    }
  };
  const actor = (ctx) => ctx.accountId;
  const ops = (ctx, code) => Boolean(ctx.accountId) && can(ctx.accountId, code) === true;
  const publicGig = (gig) => {
    const { ownerId, closedReason, ...pub } = gig;
    return pub;
  };
  const proposalView = (proposal, ctx) => {
    const gig = svc.getGig(proposal.gigId);
    if (proposal.proposerId !== actor(ctx) && gig.ownerId !== actor(ctx)
        && !ops(ctx, MODERATE)) {
      throw routeError(403, "FORBIDDEN", "only the proposer or gig owner can view this proposal");
    }
    return proposal;
  };

  return [
    // ---- public discovery (published, unexpired, owner redacted) ----
    { method: "GET", path: "/api/v1/freelance/gigs", permission: "public",
      handler: wrap(200, (ctx) => ({
        gigs: svc.listGigs({
          kind: ctx.query?.kind ?? null,
          category: ctx.query?.category ?? null,
          skill: ctx.query?.skill ?? null,
          language: ctx.query?.language ?? null,
          currency: ctx.query?.currency ?? null,
          maxAmountMinor: intOrUndefined(ctx.query?.maxAmountMinor) ?? null,
          query: ctx.query?.q ?? null,
          limit: intOrUndefined(ctx.query?.limit) ?? 50,
        }).map(publicGig),
      })) },
    { method: "GET", path: "/api/v1/freelance/gigs/:id", permission: "public",
      handler: wrap(200, (ctx) => {
        const gig = svc.getGig(ctx.params.id);
        const expired = gig.expiresAt && Date.parse(gig.expiresAt) <= Date.now();
        if (gig.status !== "published" || expired) {
          throw routeError(404, "NOT_FOUND", `gig not found: ${ctx.params.id}`);
        }
        return publicGig(gig);
      }) },

    // ---- gigs (owner) ----
    { method: "POST", path: "/api/v1/freelance/gigs", permission: "authenticated",
      handler: wrap(201, (ctx) => svc.createGig({
        ...pick(ctx.body, GIG_FIELDS), ownerId: actor(ctx),
      })) },
    { method: "GET", path: "/api/v1/freelance/my-gigs", permission: "authenticated",
      handler: wrap(200, (ctx) => ({
        gigs: svc.listMyGigs({ ownerId: actor(ctx), status: ctx.query?.status ?? null }),
      })) },
    { method: "PATCH", path: "/api/v1/freelance/gigs/:id", permission: "authenticated",
      handler: wrap(200, (ctx) => svc.updateGig({
        ...pick(ctx.body, GIG_PATCH_FIELDS),
        gigId: ctx.params.id, actorId: actor(ctx),
      })) },
    { method: "POST", path: "/api/v1/freelance/gigs/:id/publish", permission: "authenticated",
      handler: wrap(200, (ctx) => svc.publishGig({ gigId: ctx.params.id, actorId: actor(ctx) })) },
    { method: "POST", path: "/api/v1/freelance/gigs/:id/pause", permission: "authenticated",
      handler: wrap(200, (ctx) => svc.pauseGig({ gigId: ctx.params.id, actorId: actor(ctx) })) },
    { method: "POST", path: "/api/v1/freelance/gigs/:id/close", permission: "authenticated",
      handler: wrap(200, (ctx) => svc.closeGig({
        gigId: ctx.params.id, actorId: actor(ctx), ...pick(ctx.body, ["reason"]),
      })) },
    { method: "POST", path: "/api/v1/freelance/gigs/:id/archive", permission: "authenticated",
      handler: wrap(200, (ctx) => svc.archiveGig({ gigId: ctx.params.id, actorId: actor(ctx) })) },

    // ---- proposals ----
    { method: "POST", path: "/api/v1/freelance/gigs/:id/proposals", permission: "authenticated",
      handler: wrap(201, (ctx) => svc.submitProposal({
        ...pick(ctx.body, PROPOSAL_FIELDS),
        gigId: ctx.params.id, proposerId: actor(ctx),
      })) },
    { method: "GET", path: "/api/v1/freelance/gigs/:id/proposals", permission: "authenticated",
      handler: wrap(200, (ctx) => ({
        proposals: svc.listProposalsForGig({ gigId: ctx.params.id, actorId: actor(ctx) }),
      })) },
    { method: "GET", path: "/api/v1/freelance/my-proposals", permission: "authenticated",
      handler: wrap(200, (ctx) => ({
        proposals: svc.listMyProposals({
          proposerId: actor(ctx), status: ctx.query?.status ?? null,
        }),
      })) },
    { method: "GET", path: "/api/v1/freelance/proposals/:id", permission: "authenticated",
      handler: wrap(200, (ctx) => proposalView(svc.getProposal(ctx.params.id), ctx)) },
    { method: "PATCH", path: "/api/v1/freelance/proposals/:id", permission: "authenticated",
      handler: wrap(200, (ctx) => svc.updateProposal({
        ...pick(ctx.body, PROPOSAL_PATCH_FIELDS),
        proposalId: ctx.params.id, actorId: actor(ctx),
      })) },
    { method: "POST", path: "/api/v1/freelance/proposals/:id/withdraw", permission: "authenticated",
      handler: wrap(200, (ctx) => svc.withdrawProposal({
        proposalId: ctx.params.id, actorId: actor(ctx),
      })) },
    { method: "POST", path: "/api/v1/freelance/proposals/:id/reject", permission: "authenticated",
      handler: wrap(200, (ctx) => svc.rejectProposal({
        proposalId: ctx.params.id, actorId: actor(ctx), ...pick(ctx.body, ["reason"]),
      })) },
    { method: "POST", path: "/api/v1/freelance/proposals/:id/accept", permission: "authenticated",
      handler: wrap(201, (ctx) => svc.acceptProposal({
        proposalId: ctx.params.id, actorId: actor(ctx),
      })) },

    // ---- contracts + milestones (parties only; service-enforced) ----
    { method: "GET", path: "/api/v1/freelance/my-contracts", permission: "authenticated",
      handler: wrap(200, (ctx) => ({
        contracts: svc.listMyContracts({
          userId: actor(ctx), status: ctx.query?.status ?? null,
        }),
      })) },
    { method: "GET", path: "/api/v1/freelance/contracts/:id", permission: "authenticated",
      handler: wrap(200, (ctx) => svc.getContract({
        contractId: ctx.params.id, actorId: actor(ctx), isOps: ops(ctx, MODERATE),
      })) },
    { method: "POST", path: "/api/v1/freelance/contracts/:id/cancel-request",
      permission: "authenticated",
      handler: wrap(200, (ctx) => svc.requestCancelContract({
        contractId: ctx.params.id, actorId: actor(ctx), ...pick(ctx.body, ["reason"]),
      })) },
    { method: "POST", path: "/api/v1/freelance/contracts/:id/cancel-decline",
      permission: "authenticated",
      handler: wrap(200, (ctx) => svc.declineCancelContract({
        contractId: ctx.params.id, actorId: actor(ctx),
      })) },
    { method: "POST", path: "/api/v1/freelance/contracts/:id/cancel-accept",
      permission: "authenticated",
      handler: wrap(200, (ctx) => svc.acceptCancelContract({
        contractId: ctx.params.id, actorId: actor(ctx),
      })) },
    { method: "GET", path: "/api/v1/freelance/contracts/:id/milestones",
      permission: "authenticated",
      handler: wrap(200, (ctx) => ({
        milestones: svc.listMilestones({
          contractId: ctx.params.id, actorId: actor(ctx), isOps: ops(ctx, MODERATE),
        }),
      })) },
    { method: "GET", path: "/api/v1/freelance/contracts/:id/ledger", permission: "authenticated",
      handler: wrap(200, (ctx) => ({
        entries: svc.listLedgerEntries({
          contractId: ctx.params.id, actorId: actor(ctx), isOps: ops(ctx, BILLING_READ),
        }),
      })) },
    { method: "GET", path: "/api/v1/freelance/milestones/:id", permission: "authenticated",
      handler: wrap(200, (ctx) => svc.getMilestone({
        milestoneId: ctx.params.id, actorId: actor(ctx), isOps: ops(ctx, MODERATE),
      })) },
    { method: "POST", path: "/api/v1/freelance/milestones/:id/fund", permission: "authenticated",
      handler: wrap(200, async (ctx) => {
        // Party gate first (403 for strangers), then host verification
        // of the escrow reference, then the service records funding.
        const milestone = svc.getMilestone({
          milestoneId: ctx.params.id, actorId: actor(ctx), isOps: false,
        });
        const escrowRef = ctx.body?.escrowRef;
        const amountMinor = ctx.body?.amountMinor ?? milestone.amountMinor;
        if (typeof verifyEscrow !== "function") {
          throw routeError(503, "ESCROW_VERIFIER_NOT_CONFIGURED",
            "no escrow verifier is configured; the milestone stays pending_funding");
        }
        const verified = await verifyEscrow({
          accountId: actor(ctx), milestone, escrowRef, amountMinor,
        });
        if (verified !== true) {
          throw routeError(422, "ESCROW_NOT_VERIFIED",
            "escrow funding could not be verified for this milestone");
        }
        return svc.fundMilestone({
          milestoneId: milestone.id, actorId: actor(ctx), escrowRef, amountMinor,
        });
      }) },
    { method: "POST", path: "/api/v1/freelance/milestones/:id/start", permission: "authenticated",
      handler: wrap(200, (ctx) => svc.startMilestone({
        milestoneId: ctx.params.id, actorId: actor(ctx),
      })) },
    { method: "POST", path: "/api/v1/freelance/milestones/:id/submit", permission: "authenticated",
      handler: wrap(200, (ctx) => svc.submitMilestone({
        ...pick(ctx.body, ["deliverableNote", "deliverableUrl", "deliverableFileRef",
          ...PHYSICAL_FIELDS]),
        milestoneId: ctx.params.id, actorId: actor(ctx),
      })) },
    { method: "POST", path: "/api/v1/freelance/milestones/:id/request-revision",
      permission: "authenticated",
      handler: wrap(200, (ctx) => svc.requestRevision({
        milestoneId: ctx.params.id, actorId: actor(ctx), ...pick(ctx.body, ["reason"]),
      })) },
    { method: "POST", path: "/api/v1/freelance/milestones/:id/approve", permission: "authenticated",
      handler: wrap(200, (ctx) => svc.approveMilestone({
        milestoneId: ctx.params.id, actorId: actor(ctx),
      })) },
    { method: "POST", path: "/api/v1/freelance/milestones/:id/claim-auto-approval",
      permission: "authenticated",
      handler: wrap(200, (ctx) => svc.claimAutoApproval({
        milestoneId: ctx.params.id, actorId: actor(ctx),
      })) },
    { method: "POST", path: "/api/v1/freelance/milestones/:id/dispute", permission: "authenticated",
      handler: wrap(201, (ctx) => svc.openDispute({
        ...pick(ctx.body, ["reason", "description"]),
        milestoneId: ctx.params.id, actorId: actor(ctx),
      })) },

    // ---- disputes (parties) + personal reads ----
    { method: "GET", path: "/api/v1/freelance/my-disputes", permission: "authenticated",
      handler: wrap(200, (ctx) => ({
        disputes: svc.listDisputes({
          actorId: actor(ctx), isOps: false, status: ctx.query?.status ?? null,
        }),
      })) },
    { method: "GET", path: "/api/v1/freelance/disputes/:id", permission: "authenticated",
      handler: wrap(200, (ctx) => svc.getDispute({
        disputeId: ctx.params.id, actorId: actor(ctx), isOps: ops(ctx, MODERATE),
      })) },
    { method: "POST", path: "/api/v1/freelance/disputes/:id/evidence", permission: "authenticated",
      handler: wrap(201, (ctx) => svc.addDisputeEvidence({
        ...pick(ctx.body, ["note", "url", "fileRef", ...PHYSICAL_FIELDS]),
        disputeId: ctx.params.id, actorId: actor(ctx),
      })) },
    { method: "POST", path: "/api/v1/freelance/disputes/:id/withdraw", permission: "authenticated",
      handler: wrap(200, (ctx) => svc.withdrawDispute({
        disputeId: ctx.params.id, actorId: actor(ctx),
      })) },
    { method: "GET", path: "/api/v1/freelance/my-ledger", permission: "authenticated",
      handler: wrap(200, (ctx) => ({
        entries: svc.listLedgerEntries({ partyId: actor(ctx), actorId: actor(ctx) }),
      })) },
    { method: "GET", path: "/api/v1/freelance/my-summary", permission: "authenticated",
      handler: wrap(200, (ctx) => svc.summaryForUser({ userId: actor(ctx) })) },

    // ---- ops ----
    { method: "POST", path: "/api/v1/freelance/disputes/:id/review", permission: MODERATE,
      handler: wrap(200, (ctx) => svc.startDisputeReview({
        disputeId: ctx.params.id, actorId: actor(ctx), isOps: ops(ctx, MODERATE),
      })) },
    { method: "POST", path: "/api/v1/freelance/disputes/:id/resolve", permission: REFUND,
      handler: wrap(200, (ctx) => svc.resolveDispute({
        disputeId: ctx.params.id, actorId: actor(ctx), isOps: ops(ctx, REFUND),
        ...pick(ctx.body, ["outcome", "freelancerShareBps", "note"]),
      })) },
    { method: "GET", path: "/api/v1/freelance/admin/disputes", permission: MODERATE,
      handler: wrap(200, (ctx) => ({
        disputes: svc.listDisputes({
          actorId: actor(ctx), isOps: ops(ctx, MODERATE),
          status: ctx.query?.status ?? null,
        }),
      })) },
    { method: "POST", path: "/api/v1/freelance/admin/expire-due", permission: MODERATE,
      handler: wrap(200, (ctx) => {
        if (!ops(ctx, MODERATE)) throw routeError(403, "FORBIDDEN", "only ops can run the expiry sweep");
        return svc.expireDue({ actorId: actor(ctx) });
      }) },
    { method: "GET", path: "/api/v1/freelance/admin/ledger", permission: BILLING_READ,
      handler: wrap(200, (ctx) => ({
        entries: svc.listLedgerEntries({
          contractId: typeof ctx.query?.contractId === "string" ? ctx.query.contractId : null,
          partyId: typeof ctx.query?.partyId === "string" ? ctx.query.partyId : null,
          actorId: actor(ctx), isOps: ops(ctx, BILLING_READ),
        }),
      })) },
    { method: "GET", path: "/api/v1/freelance/admin/audit", permission: AUDIT_READ,
      handler: wrap(200, (ctx) => ({
        entries: svc.listAudit({
          entityId: typeof ctx.query?.entityId === "string" ? ctx.query.entityId : null,
        }),
      })) },
  ];
}
