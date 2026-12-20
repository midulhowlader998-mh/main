import { randomUUID } from "node:crypto";
import { fail } from "./errors.js";
import { KillSwitch } from "./kill-switch.js";
import { assertDigitalOnly, validateCategory, slugList, languageList } from "./catalog.js";
import { reqString, optString, minorUnits, currency as validateCurrency, httpsUrl, isoDate, intInRange } from "./validation.js";
import { validateBps, feeSplit, disputeSplit } from "./money.js";

export const GIG_KINDS = Object.freeze(["service", "request"]);
export const GIG_STATUSES = Object.freeze(["draft", "published", "paused", "filled", "closed", "expired", "archived"]);
export const PROPOSAL_STATUSES = Object.freeze(["submitted", "accepted", "rejected", "withdrawn", "expired"]);
export const CONTRACT_STATUSES = Object.freeze(["active", "disputed", "completed", "cancelled"]);
export const MILESTONE_STATUSES = Object.freeze([
  "pending_funding", "funded", "in_progress", "submitted", "revision_requested",
  "approved", "disputed", "resolved_released", "resolved_refunded", "resolved_split", "cancelled",
]);
export const DISPUTE_STATUSES = Object.freeze(["open", "under_review", "resolved", "withdrawn"]);
export const DISPUTE_REASONS = Object.freeze([
  "work_not_delivered", "work_not_as_described", "quality_issue",
  "missed_deadline", "client_unresponsive", "freelancer_unresponsive",
  "scope_disagreement", "other",
]);
export const DISPUTE_OUTCOMES = Object.freeze(["release_to_freelancer", "refund_to_client", "split"]);
export const LEDGER_TYPES = Object.freeze([
  "milestone_release", "platform_fee", "milestone_refund",
  "dispute_release", "dispute_refund",
]);
const MILESTONE_TERMINAL = Object.freeze(["approved", "resolved_released", "resolved_refunded", "resolved_split", "cancelled"]);
const clone = (v) => structuredClone(v);
const DAY_MS = 86_400_000;

/**
 * Freelance marketplace for digital services only, in-memory reference
 * implementation. Two gig kinds share one flow:
 *  - `service`: a freelancer lists a digital service (amount = starting price);
 *    a client proposes a concrete job at >= that price.
 *  - `request`: a client posts digital work (amount = budget cap);
 *    a freelancer proposes at <= that budget.
 * The gig owner accepts one proposal -> a contract with sequential escrow
 * milestones (from the proposal's milestone plan, summing exactly to the
 * agreed amount) -> fund / work / submit / approve-or-revise / dispute.
 *
 * Honest money: this module never collects or pays money. Funding records an
 * external `escrowRef` supplied by the parent app (payments/wallet), and
 * releases/refunds/fees are append-only ledger *instructions* with
 * status "recorded" for the parent app to execute — never "paid".
 * actorId/isOps are inputs, not proof of identity or role; the parent app
 * must wire auth, HTTP routes, escrow/payment execution and persistence
 * (see migrations/).
 */
export class FreelanceService {
  constructor({
    now = () => new Date().toISOString(),
    idGen = (prefix) => `${prefix}_${randomUUID()}`,
    killSwitch = new KillSwitch({ now }),
    platformFeeBps = 1000,
    reviewWindowDays = 7,
    proposalTtlDays = 30,
    limits = {},
  } = {}) {
    this.now = now;
    this.idGen = idGen;
    this.killSwitch = killSwitch;
    this.platformFeeBps = validateBps(platformFeeBps, "platformFeeBps", { max: 5_000 });
    this.reviewWindowDays = intInRange(reviewWindowDays, "reviewWindowDays", { required: true, min: 1, max: 90 });
    this.proposalTtlDays = intInRange(proposalTtlDays, "proposalTtlDays", { required: true, min: 1, max: 365 });
    this.limits = {
      maxActiveGigsPerOwner: limits.maxActiveGigsPerOwner ?? 50,
      maxProposalsPerGig: limits.maxProposalsPerGig ?? 200,
      maxMilestonesPerContract: limits.maxMilestonesPerContract ?? 20,
      maxEvidencePerDispute: limits.maxEvidencePerDispute ?? 50,
    };
    for (const [k, v] of Object.entries(this.limits)) {
      if (!Number.isSafeInteger(v) || v < 1) fail("VALIDATION", `limit ${k} must be a positive integer`);
    }
    this.gigs = new Map();
    this.proposals = new Map();
    this.contracts = new Map();
    this.milestones = new Map();
    this.disputes = new Map();
    this.ledger = [];   // append-only release/refund/fee instructions
    this.audit = [];
  }

  // ---------- helpers ----------
  #audit(actorId, action, entityKind, entityId, detail = {}) {
    this.audit.push({ id: this.idGen("audit"), actorId, action, entityKind, entityId, detail, at: this.now() });
  }
  listAudit({ entityId = null } = {}) {
    return clone(entityId ? this.audit.filter((a) => a.entityId === entityId) : this.audit);
  }
  #gig(id) { const g = this.gigs.get(id); if (!g) fail("NOT_FOUND", `gig not found: ${id}`); return g; }
  #proposal(id) { const p = this.proposals.get(id); if (!p) fail("NOT_FOUND", `proposal not found: ${id}`); return p; }
  #contract(id) { const c = this.contracts.get(id); if (!c) fail("NOT_FOUND", `contract not found: ${id}`); return c; }
  #milestone(id) { const m = this.milestones.get(id); if (!m) fail("NOT_FOUND", `milestone not found: ${id}`); return m; }
  #dispute(id) { const d = this.disputes.get(id); if (!d) fail("NOT_FOUND", `dispute not found: ${id}`); return d; }
  #actor(actorId) { if (!actorId) fail("ACTOR_REQUIRED", "actorId is required"); return actorId; }
  #assertGigOwner(gig, actorId) {
    this.#actor(actorId);
    if (gig.ownerId !== actorId) fail("FORBIDDEN", "actor does not own this gig");
  }
  #assertParty(contract, actorId) {
    this.#actor(actorId);
    if (actorId !== contract.clientId && actorId !== contract.freelancerId) {
      fail("FORBIDDEN", "actor is not a party to this contract");
    }
  }
  #transition(entity, allowed, to, kind) {
    if (!allowed.includes(entity.status)) {
      fail("INVALID_STATE", `${kind} in status ${entity.status} cannot become ${to}`);
    }
    entity.status = to;
    entity.updatedAt = this.now();
  }
  #isExpiredAt(iso) { return iso !== null && Date.parse(iso) <= Date.parse(this.now()); }
  #contractMilestones(contractId) {
    return [...this.milestones.values()].filter((m) => m.contractId === contractId)
      .sort((a, b) => a.seq - b.seq);
  }
  #ledgerEntry(type, contract, milestone, { partyId, amountMinor, disputeId = null, detail = {} }) {
    if (amountMinor === 0) return null; // no zero-value noise entries
    const entry = {
      id: this.idGen("ledger"), type, status: "recorded",
      contractId: contract.id, milestoneId: milestone?.id ?? null, disputeId,
      partyId, amountMinor, currency: contract.currency, detail, at: this.now(),
    };
    this.ledger.push(entry);
    return entry;
  }
  /** Record a freelancer release (net) + platform fee; sums to gross. */
  #recordRelease(contract, milestone, grossMinor, { disputeId = null, autoApproved = false } = {}) {
    const { feeMinor, netMinor } = feeSplit(grossMinor, contract.platformFeeBps);
    const type = disputeId ? "dispute_release" : "milestone_release";
    this.#ledgerEntry(type, contract, milestone, {
      partyId: contract.freelancerId, amountMinor: netMinor, disputeId,
      detail: { grossMinor, feeMinor, feeBps: contract.platformFeeBps, autoApproved },
    });
    this.#ledgerEntry("platform_fee", contract, milestone, {
      partyId: "platform", amountMinor: feeMinor, disputeId,
      detail: { grossMinor, feeBps: contract.platformFeeBps },
    });
    return { grossMinor, feeMinor, netMinor };
  }
  #maybeCompleteContract(contract, actorId) {
    if (!["active", "disputed"].includes(contract.status)) return;
    const ms = this.#contractMilestones(contract.id);
    if (!ms.every((m) => MILESTONE_TERMINAL.includes(m.status))) return;
    const anyRelease = ms.some((m) => ["approved", "resolved_released", "resolved_split"].includes(m.status));
    const anyRefund = ms.some((m) => ["resolved_refunded", "resolved_split"].includes(m.status));
    contract.status = "completed";
    contract.outcome = anyRelease && anyRefund ? "completed_with_refund"
      : anyRelease ? "completed" : "completed_all_refunded";
    contract.completedAt = this.now();
    contract.updatedAt = this.now();
    this.#audit(actorId, "contract.completed", "contract", contract.id, { outcome: contract.outcome });
  }
  #gigView(g) {
    const proposals = [...this.proposals.values()].filter((p) => p.gigId === g.id);
    return {
      ...clone(g),
      proposalCount: proposals.length,
      submittedProposalCount: proposals.filter((p) => p.status === "submitted").length,
    };
  }
  #contractView(c) {
    const ms = this.#contractMilestones(c.id);
    const sum = (pred) => ms.filter(pred).reduce((s, m) => s + m.amountMinor, 0);
    return {
      ...clone(c),
      milestoneCount: ms.length,
      fundedMinor: sum((m) => m.escrowRef !== null),
      releasedGrossMinor: ms.reduce((s, m) => s + (m.releasedGrossMinor ?? 0), 0),
      refundedMinor: ms.reduce((s, m) => s + (m.refundedMinor ?? 0), 0),
    };
  }

  // ---------- gigs ----------
  createGig(input = {}) {
    this.killSwitch.assertEnabled("gigCreation");
    assertDigitalOnly(input, { deliveryMode: input.deliveryMode });
    const kind = reqString(input.kind, "kind", { max: 16 }).toLowerCase();
    if (!GIG_KINDS.includes(kind)) fail("VALIDATION", `kind must be one of ${GIG_KINDS.join(", ")}`);
    const ownerId = reqString(input.ownerId, "ownerId", { max: 128 });
    const active = [...this.gigs.values()].filter((g) => g.ownerId === ownerId
      && ["draft", "published", "paused"].includes(g.status)).length;
    if (active >= this.limits.maxActiveGigsPerOwner) {
      fail("LIMIT_EXCEEDED", `owner already has ${active} active gigs (max ${this.limits.maxActiveGigsPerOwner})`);
    }
    const expiresAt = isoDate(input.expiresAt, "expiresAt");
    if (expiresAt && this.#isExpiredAt(expiresAt)) fail("VALIDATION", "expiresAt must be in the future");
    const gig = {
      id: this.idGen("gig"), ownerId, kind,
      title: reqString(input.title, "title", { min: 5, max: 120 }),
      description: reqString(input.description, "description", { min: 20, max: 5000 }),
      category: validateCategory(input.category),
      skills: slugList(input.skills, "skills"),
      languages: languageList(input.languages),
      deliveryMode: "digital",
      amountMinor: minorUnits(input.amountMinor, "amountMinor"),
      currency: validateCurrency(input.currency),
      deliveryDays: intInRange(input.deliveryDays, "deliveryDays", { required: true, min: 1, max: 365 }),
      revisionsIncluded: intInRange(input.revisionsIncluded, "revisionsIncluded", { min: 0, max: 20, fallback: 2 }),
      expiresAt, status: "draft", publishedAt: null, closedReason: null,
      createdAt: this.now(), updatedAt: this.now(),
    };
    if (gig.skills.length === 0) fail("VALIDATION", "skills must list at least one skill");
    this.gigs.set(gig.id, gig);
    this.#audit(ownerId, "gig.created", "gig", gig.id, { kind, category: gig.category });
    return this.#gigView(gig);
  }
  getGig(gigId) { return this.#gigView(this.#gig(gigId)); }
  updateGig({ gigId, actorId, ...patch } = {}) {
    this.killSwitch.assertEnabled("gigCreation");
    assertDigitalOnly(patch, { deliveryMode: patch.deliveryMode });
    const gig = this.#gig(gigId);
    this.#assertGigOwner(gig, actorId);
    if (!["draft", "paused"].includes(gig.status)) {
      fail("INVALID_STATE", `gig in status ${gig.status} cannot be edited; pause it first`);
    }
    if (patch.title !== undefined) gig.title = reqString(patch.title, "title", { min: 5, max: 120 });
    if (patch.description !== undefined) gig.description = reqString(patch.description, "description", { min: 20, max: 5000 });
    if (patch.category !== undefined) gig.category = validateCategory(patch.category);
    if (patch.skills !== undefined) {
      gig.skills = slugList(patch.skills, "skills");
      if (gig.skills.length === 0) fail("VALIDATION", "skills must list at least one skill");
    }
    if (patch.languages !== undefined) gig.languages = languageList(patch.languages);
    if (patch.amountMinor !== undefined) gig.amountMinor = minorUnits(patch.amountMinor, "amountMinor");
    if (patch.currency !== undefined) {
      const c = validateCurrency(patch.currency);
      const hasProposals = [...this.proposals.values()].some((p) => p.gigId === gig.id && p.status === "submitted");
      if (hasProposals && c !== gig.currency) fail("INVALID_STATE", "currency cannot change while submitted proposals exist");
      gig.currency = c;
    }
    if (patch.deliveryDays !== undefined) gig.deliveryDays = intInRange(patch.deliveryDays, "deliveryDays", { required: true, min: 1, max: 365 });
    if (patch.revisionsIncluded !== undefined) gig.revisionsIncluded = intInRange(patch.revisionsIncluded, "revisionsIncluded", { min: 0, max: 20 });
    if (patch.expiresAt !== undefined) {
      gig.expiresAt = isoDate(patch.expiresAt, "expiresAt");
      if (gig.expiresAt && this.#isExpiredAt(gig.expiresAt)) fail("VALIDATION", "expiresAt must be in the future");
    }
    gig.updatedAt = this.now();
    this.#audit(actorId, "gig.updated", "gig", gig.id, {});
    return this.#gigView(gig);
  }
  publishGig({ gigId, actorId } = {}) {
    this.killSwitch.assertEnabled("gigCreation");
    const gig = this.#gig(gigId);
    this.#assertGigOwner(gig, actorId);
    if (this.#isExpiredAt(gig.expiresAt)) fail("INVALID_STATE", "gig has expired; extend expiresAt before publishing");
    this.#transition(gig, ["draft", "paused"], "published", "gig");
    gig.publishedAt = this.now();
    this.#audit(actorId, "gig.published", "gig", gig.id, {});
    return this.#gigView(gig);
  }
  pauseGig({ gigId, actorId } = {}) {
    this.killSwitch.assertEnabled("module");
    const gig = this.#gig(gigId);
    this.#assertGigOwner(gig, actorId);
    this.#transition(gig, ["published"], "paused", "gig");
    this.#audit(actorId, "gig.paused", "gig", gig.id, {});
    return this.#gigView(gig);
  }
  closeGig({ gigId, actorId, reason = null } = {}) {
    this.killSwitch.assertEnabled("module");
    const gig = this.#gig(gigId);
    this.#assertGigOwner(gig, actorId);
    this.#transition(gig, ["draft", "published", "paused"], "closed", "gig");
    gig.closedReason = optString(reason, "reason", { max: 500 });
    // Submitted proposals can no longer be accepted; reject them honestly.
    for (const p of this.proposals.values()) {
      if (p.gigId === gig.id && p.status === "submitted") {
        p.status = "rejected"; p.rejectionReason = "gig_closed"; p.updatedAt = this.now();
      }
    }
    this.#audit(actorId, "gig.closed", "gig", gig.id, { reason: gig.closedReason });
    return this.#gigView(gig);
  }
  archiveGig({ gigId, actorId } = {}) {
    this.killSwitch.assertEnabled("module");
    const gig = this.#gig(gigId);
    this.#assertGigOwner(gig, actorId);
    this.#transition(gig, ["closed", "expired", "filled", "draft"], "archived", "gig");
    this.#audit(actorId, "gig.archived", "gig", gig.id, {});
    return this.#gigView(gig);
  }
  /** Public discovery: published, unexpired gigs only. No fake listings. */
  listGigs({ kind = null, category = null, skill = null, language = null, currency = null,
             maxAmountMinor = null, query = null, limit = 50 } = {}) {
    const lim = intInRange(limit, "limit", { required: true, min: 1, max: 200 });
    if (kind !== null && !GIG_KINDS.includes(kind)) fail("VALIDATION", `kind must be one of ${GIG_KINDS.join(", ")}`);
    const cat = category === null ? null : validateCategory(category);
    const cur = currency === null ? null : validateCurrency(currency);
    const q = query === null ? null : reqString(query, "query", { max: 120 }).toLowerCase();
    return [...this.gigs.values()]
      .filter((g) => g.status === "published" && !this.#isExpiredAt(g.expiresAt))
      .filter((g) => !kind || g.kind === kind)
      .filter((g) => !cat || g.category === cat)
      .filter((g) => !skill || g.skills.includes(String(skill).toLowerCase()))
      .filter((g) => !language || g.languages.includes(String(language).toLowerCase()))
      .filter((g) => !cur || g.currency === cur)
      .filter((g) => maxAmountMinor === null || g.amountMinor <= minorUnits(maxAmountMinor, "maxAmountMinor"))
      .filter((g) => !q || g.title.toLowerCase().includes(q) || g.description.toLowerCase().includes(q))
      .sort((a, b) => b.publishedAt.localeCompare(a.publishedAt) || a.id.localeCompare(b.id))
      .slice(0, lim)
      .map((g) => this.#gigView(g));
  }
  listMyGigs({ ownerId, status = null } = {}) {
    reqString(ownerId, "ownerId", { max: 128 });
    if (status !== null && !GIG_STATUSES.includes(status)) fail("VALIDATION", `status must be one of ${GIG_STATUSES.join(", ")}`);
    return [...this.gigs.values()].filter((g) => g.ownerId === ownerId && (!status || g.status === status))
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt)).map((g) => this.#gigView(g));
  }

  // ---------- proposals ----------
  #validateMilestonePlan(plan, totalMinor) {
    if (!Array.isArray(plan) || plan.length === 0) fail("VALIDATION", "milestonePlan must list at least one milestone");
    if (plan.length > this.limits.maxMilestonesPerContract) {
      fail("VALIDATION", `milestonePlan allows at most ${this.limits.maxMilestonesPerContract} milestones`);
    }
    const out = plan.map((m, i) => ({
      seq: i + 1,
      title: reqString(m?.title, `milestonePlan[${i}].title`, { min: 3, max: 120 }),
      amountMinor: minorUnits(m?.amountMinor, `milestonePlan[${i}].amountMinor`),
      dueInDays: intInRange(m?.dueInDays, `milestonePlan[${i}].dueInDays`, { min: 1, max: 365, fallback: null }),
    }));
    const sum = out.reduce((s, m) => s + m.amountMinor, 0);
    if (sum !== totalMinor) {
      fail("VALIDATION", `milestonePlan amounts sum to ${sum}, must equal proposal amountMinor ${totalMinor} exactly`);
    }
    return out;
  }
  #validateProposalAmount(gig, amountMinor, currencyValue) {
    const cur = validateCurrency(currencyValue ?? gig.currency);
    if (cur !== gig.currency) fail("VALIDATION", `proposal currency ${cur} must match gig currency ${gig.currency}`);
    if (gig.kind === "request" && amountMinor > gig.amountMinor) {
      fail("VALIDATION", `proposal amountMinor ${amountMinor} exceeds the gig budget ${gig.amountMinor}`);
    }
    if (gig.kind === "service" && amountMinor < gig.amountMinor) {
      fail("VALIDATION", `proposal amountMinor ${amountMinor} is below the service starting price ${gig.amountMinor}`);
    }
    return cur;
  }
  submitProposal(input = {}) {
    this.killSwitch.assertEnabled("proposals");
    assertDigitalOnly(input, { deliveryMode: input.deliveryMode });
    const gig = this.#gig(input.gigId);
    const proposerId = reqString(input.proposerId, "proposerId", { max: 128 });
    if (proposerId === gig.ownerId) fail("FORBIDDEN", "you cannot propose on your own gig");
    if (gig.status !== "published") fail("INVALID_STATE", `gig in status ${gig.status} does not accept proposals`);
    if (this.#isExpiredAt(gig.expiresAt)) fail("INVALID_STATE", "gig has expired and does not accept proposals");
    const existing = [...this.proposals.values()].filter((p) => p.gigId === gig.id);
    if (existing.some((p) => p.proposerId === proposerId && p.status === "submitted")) {
      fail("DUPLICATE", "proposer already has a submitted proposal on this gig; update or withdraw it first");
    }
    if (existing.filter((p) => p.status === "submitted").length >= this.limits.maxProposalsPerGig) {
      fail("LIMIT_EXCEEDED", `gig already has ${this.limits.maxProposalsPerGig} submitted proposals`);
    }
    const amountMinor = minorUnits(input.amountMinor, "amountMinor");
    const cur = this.#validateProposalAmount(gig, amountMinor, input.currency);
    const ttlExpiry = new Date(Date.parse(this.now()) + this.proposalTtlDays * DAY_MS).toISOString();
    let expiresAt = isoDate(input.expiresAt, "expiresAt") ?? ttlExpiry;
    if (this.#isExpiredAt(expiresAt)) fail("VALIDATION", "expiresAt must be in the future");
    if (gig.expiresAt && Date.parse(expiresAt) > Date.parse(gig.expiresAt)) expiresAt = gig.expiresAt;
    const proposal = {
      id: this.idGen("proposal"), gigId: gig.id, proposerId,
      coverLetter: reqString(input.coverLetter, "coverLetter", { min: 20, max: 5000 }),
      amountMinor, currency: cur,
      deliveryDays: intInRange(input.deliveryDays, "deliveryDays", { required: true, min: 1, max: 365 }),
      revisionsIncluded: intInRange(input.revisionsIncluded, "revisionsIncluded",
        { min: 0, max: 20, fallback: gig.revisionsIncluded }),
      milestonePlan: this.#validateMilestonePlan(input.milestonePlan, amountMinor),
      status: "submitted", rejectionReason: null, contractId: null,
      expiresAt, createdAt: this.now(), updatedAt: this.now(),
    };
    this.proposals.set(proposal.id, proposal);
    this.#audit(proposerId, "proposal.submitted", "proposal", proposal.id, { gigId: gig.id, amountMinor });
    return clone(proposal);
  }
  getProposal(proposalId) { return clone(this.#proposal(proposalId)); }
  updateProposal({ proposalId, actorId, ...patch } = {}) {
    this.killSwitch.assertEnabled("proposals");
    assertDigitalOnly(patch, { deliveryMode: patch.deliveryMode });
    const p = this.#proposal(proposalId);
    this.#actor(actorId);
    if (p.proposerId !== actorId) fail("FORBIDDEN", "only the proposer can update this proposal");
    if (p.status !== "submitted") fail("INVALID_STATE", `proposal in status ${p.status} cannot be updated`);
    if (this.#isExpiredAt(p.expiresAt)) fail("INVALID_STATE", "proposal has expired");
    const gig = this.#gig(p.gigId);
    const amountMinor = patch.amountMinor !== undefined ? minorUnits(patch.amountMinor, "amountMinor") : p.amountMinor;
    this.#validateProposalAmount(gig, amountMinor, patch.currency ?? p.currency);
    if (patch.coverLetter !== undefined) p.coverLetter = reqString(patch.coverLetter, "coverLetter", { min: 20, max: 5000 });
    if (patch.deliveryDays !== undefined) p.deliveryDays = intInRange(patch.deliveryDays, "deliveryDays", { required: true, min: 1, max: 365 });
    if (patch.revisionsIncluded !== undefined) p.revisionsIncluded = intInRange(patch.revisionsIncluded, "revisionsIncluded", { min: 0, max: 20 });
    // Amount and plan move together so they can never disagree.
    if (patch.amountMinor !== undefined || patch.milestonePlan !== undefined) {
      p.milestonePlan = this.#validateMilestonePlan(patch.milestonePlan ?? p.milestonePlan, amountMinor);
      p.amountMinor = amountMinor;
    }
    p.updatedAt = this.now();
    this.#audit(actorId, "proposal.updated", "proposal", p.id, { amountMinor: p.amountMinor });
    return clone(p);
  }
  withdrawProposal({ proposalId, actorId } = {}) {
    this.killSwitch.assertEnabled("module");
    const p = this.#proposal(proposalId);
    this.#actor(actorId);
    if (p.proposerId !== actorId) fail("FORBIDDEN", "only the proposer can withdraw this proposal");
    this.#transition(p, ["submitted"], "withdrawn", "proposal");
    this.#audit(actorId, "proposal.withdrawn", "proposal", p.id, {});
    return clone(p);
  }
  rejectProposal({ proposalId, actorId, reason = null } = {}) {
    this.killSwitch.assertEnabled("module");
    const p = this.#proposal(proposalId);
    const gig = this.#gig(p.gigId);
    this.#assertGigOwner(gig, actorId);
    this.#transition(p, ["submitted"], "rejected", "proposal");
    p.rejectionReason = optString(reason, "reason", { max: 500 }) ?? "rejected_by_gig_owner";
    this.#audit(actorId, "proposal.rejected", "proposal", p.id, { reason: p.rejectionReason });
    return clone(p);
  }
  listProposalsForGig({ gigId, actorId } = {}) {
    const gig = this.#gig(gigId);
    this.#actor(actorId);
    const all = [...this.proposals.values()].filter((p) => p.gigId === gig.id)
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
    // Gig owner sees all; anyone else sees only their own proposals.
    return clone(gig.ownerId === actorId ? all : all.filter((p) => p.proposerId === actorId));
  }
  listMyProposals({ proposerId, status = null } = {}) {
    reqString(proposerId, "proposerId", { max: 128 });
    if (status !== null && !PROPOSAL_STATUSES.includes(status)) fail("VALIDATION", `status must be one of ${PROPOSAL_STATUSES.join(", ")}`);
    return clone([...this.proposals.values()]
      .filter((p) => p.proposerId === proposerId && (!status || p.status === status))
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt)));
  }

  // ---------- contracts ----------
  acceptProposal({ proposalId, actorId } = {}) {
    this.killSwitch.assertEnabled("contracts");
    const p = this.#proposal(proposalId);
    const gig = this.#gig(p.gigId);
    this.#assertGigOwner(gig, actorId);
    if (p.status !== "submitted") fail("INVALID_STATE", `proposal in status ${p.status} cannot be accepted`);
    if (this.#isExpiredAt(p.expiresAt)) fail("INVALID_STATE", "proposal has expired and cannot be accepted");
    if (gig.status !== "published") fail("INVALID_STATE", `gig in status ${gig.status} cannot start a contract`);
    // Parties derive from gig kind; the proposer is never the gig owner
    // (enforced at submission), so client and freelancer always differ.
    const clientId = gig.kind === "request" ? gig.ownerId : p.proposerId;
    const freelancerId = gig.kind === "request" ? p.proposerId : gig.ownerId;
    const contract = {
      id: this.idGen("contract"), gigId: gig.id, proposalId: p.id,
      clientId, freelancerId, title: gig.title, category: gig.category,
      totalMinor: p.amountMinor, currency: p.currency,
      deliveryDays: p.deliveryDays, revisionsIncluded: p.revisionsIncluded,
      platformFeeBps: this.platformFeeBps,
      status: "active", outcome: null,
      cancelRequestedBy: null, cancelReason: null,
      startedAt: this.now(), completedAt: null, cancelledAt: null,
      createdAt: this.now(), updatedAt: this.now(),
    };
    this.contracts.set(contract.id, contract);
    const milestones = p.milestonePlan.map((m) => {
      const ms = {
        id: this.idGen("milestone"), contractId: contract.id, seq: m.seq,
        title: m.title, amountMinor: m.amountMinor, currency: p.currency,
        dueInDays: m.dueInDays, status: "pending_funding",
        escrowRef: null, fundedAt: null, startedAt: null,
        deliverableNote: null, deliverableUrl: null, deliverableFileRef: null,
        submittedAt: null, submissionCount: 0, revisionCount: 0,
        revisionReason: null, approvedAt: null, autoApproved: false,
        releasedGrossMinor: 0, refundedMinor: 0,
        createdAt: this.now(), updatedAt: this.now(),
      };
      this.milestones.set(ms.id, ms);
      return ms;
    });
    p.status = "accepted"; p.contractId = contract.id; p.updatedAt = this.now();
    if (gig.kind === "request") {
      // One hire fills a request; other live proposals are rejected openly.
      gig.status = "filled"; gig.updatedAt = this.now();
      for (const other of this.proposals.values()) {
        if (other.gigId === gig.id && other.id !== p.id && other.status === "submitted") {
          other.status = "rejected"; other.rejectionReason = "gig_filled"; other.updatedAt = this.now();
        }
      }
    }
    // A service gig stays published: a freelancer may serve many clients.
    this.#audit(actorId, "contract.created", "contract", contract.id,
      { gigId: gig.id, proposalId: p.id, totalMinor: contract.totalMinor, currency: contract.currency });
    return { proposal: clone(p), contract: this.#contractView(contract), milestones: clone(milestones) };
  }
  getContract({ contractId, actorId = null, isOps = false } = {}) {
    const c = this.#contract(contractId);
    if (!isOps) this.#assertParty(c, actorId);
    return this.#contractView(c);
  }
  listMyContracts({ userId, status = null } = {}) {
    reqString(userId, "userId", { max: 128 });
    if (status !== null && !CONTRACT_STATUSES.includes(status)) fail("VALIDATION", `status must be one of ${CONTRACT_STATUSES.join(", ")}`);
    return [...this.contracts.values()]
      .filter((c) => (c.clientId === userId || c.freelancerId === userId) && (!status || c.status === status))
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt)).map((c) => this.#contractView(c));
  }
  requestCancelContract({ contractId, actorId, reason } = {}) {
    this.killSwitch.assertEnabled("module");
    const c = this.#contract(contractId);
    this.#assertParty(c, actorId);
    if (c.status !== "active") fail("INVALID_STATE", `contract in status ${c.status} cannot be cancelled`);
    if (c.cancelRequestedBy) fail("INVALID_STATE", "a cancellation is already awaiting the other party");
    c.cancelRequestedBy = actorId;
    c.cancelReason = reqString(reason, "reason", { min: 3, max: 1000 });
    c.updatedAt = this.now();
    this.#audit(actorId, "contract.cancel_requested", "contract", c.id, {});
    return this.#contractView(c);
  }
  declineCancelContract({ contractId, actorId } = {}) {
    this.killSwitch.assertEnabled("module");
    const c = this.#contract(contractId);
    this.#assertParty(c, actorId);
    if (!c.cancelRequestedBy) fail("INVALID_STATE", "no cancellation is pending");
    if (c.cancelRequestedBy === actorId) fail("FORBIDDEN", "the requesting party cannot decline their own request");
    c.cancelRequestedBy = null; c.cancelReason = null; c.updatedAt = this.now();
    this.#audit(actorId, "contract.cancel_declined", "contract", c.id, {});
    return this.#contractView(c);
  }
  /** Mutual cancel: unfunded milestones cancel; a funded/submitted milestone
   *  is refunded to the client in full (no fee) via a ledger instruction. */
  acceptCancelContract({ contractId, actorId } = {}) {
    this.killSwitch.assertEnabled("module");
    const c = this.#contract(contractId);
    this.#assertParty(c, actorId);
    if (!c.cancelRequestedBy) fail("INVALID_STATE", "no cancellation is pending");
    if (c.cancelRequestedBy === actorId) fail("FORBIDDEN", "cancellation needs the other party's agreement");
    if (c.status !== "active") fail("INVALID_STATE", `contract in status ${c.status} cannot be cancelled; resolve any dispute first`);
    for (const m of this.#contractMilestones(c.id)) {
      if (MILESTONE_TERMINAL.includes(m.status)) continue;
      if (m.escrowRef !== null) {
        m.refundedMinor = m.amountMinor;
        this.#ledgerEntry("milestone_refund", c, m, {
          partyId: c.clientId, amountMinor: m.amountMinor, detail: { reason: "mutual_cancel" },
        });
      }
      m.status = "cancelled"; m.updatedAt = this.now();
    }
    c.status = "cancelled"; c.outcome = "cancelled_by_mutual_agreement";
    c.cancelledAt = this.now(); c.updatedAt = this.now();
    this.#audit(actorId, "contract.cancelled", "contract", c.id, { requestedBy: c.cancelRequestedBy });
    return this.#contractView(c);
  }

  // ---------- milestones ----------
  listMilestones({ contractId, actorId = null, isOps = false } = {}) {
    const c = this.#contract(contractId);
    if (!isOps) this.#assertParty(c, actorId);
    return clone(this.#contractMilestones(c.id));
  }
  getMilestone({ milestoneId, actorId = null, isOps = false } = {}) {
    const m = this.#milestone(milestoneId);
    if (!isOps) this.#assertParty(this.#contract(m.contractId), actorId);
    return clone(m);
  }
  #milestoneContext(milestoneId, actorId, role) {
    const m = this.#milestone(milestoneId);
    const c = this.#contract(m.contractId);
    this.#actor(actorId);
    if (role === "client" && actorId !== c.clientId) fail("FORBIDDEN", "only the client can do this");
    if (role === "freelancer" && actorId !== c.freelancerId) fail("FORBIDDEN", "only the freelancer can do this");
    if (role === "party") this.#assertParty(c, actorId);
    return { m, c };
  }
  /** Fund escrow for the earliest unfinished milestone. `escrowRef` is the
   *  parent payment system's reference — this module records it, it does not
   *  collect money, and funding a later milestone early is refused so a
   *  client never has more escrow locked than the current step needs. */
  fundMilestone({ milestoneId, actorId, escrowRef, amountMinor = null } = {}) {
    this.killSwitch.assertEnabled("milestones");
    const { m, c } = this.#milestoneContext(milestoneId, actorId, "client");
    if (c.status !== "active") fail("INVALID_STATE", `contract in status ${c.status} cannot fund milestones`);
    if (m.status !== "pending_funding") fail("INVALID_STATE", `milestone in status ${m.status} cannot be funded`);
    const earlier = this.#contractMilestones(c.id).filter((x) => x.seq < m.seq && !MILESTONE_TERMINAL.includes(x.status));
    if (earlier.length) fail("INVALID_STATE", `milestone ${earlier[0].seq} must finish before milestone ${m.seq} can be funded`);
    if (amountMinor !== null && minorUnits(amountMinor, "amountMinor") !== m.amountMinor) {
      fail("VALIDATION", `funding amount must equal the milestone amount ${m.amountMinor} exactly`);
    }
    const ref = reqString(escrowRef, "escrowRef", { min: 3, max: 200 });
    const clash = [...this.milestones.values()].some((x) => x.id !== m.id && x.escrowRef === ref);
    if (clash) fail("DUPLICATE", "escrowRef is already recorded on another milestone");
    m.escrowRef = ref;
    m.status = "funded"; m.fundedAt = this.now(); m.updatedAt = this.now();
    this.#audit(actorId, "milestone.funded", "milestone", m.id, { contractId: c.id, amountMinor: m.amountMinor });
    return clone(m);
  }
  startMilestone({ milestoneId, actorId } = {}) {
    this.killSwitch.assertEnabled("milestones");
    const { m, c } = this.#milestoneContext(milestoneId, actorId, "freelancer");
    if (c.status !== "active") fail("INVALID_STATE", `contract in status ${c.status} cannot start work`);
    this.#transition(m, ["funded"], "in_progress", "milestone");
    m.startedAt = this.now();
    this.#audit(actorId, "milestone.started", "milestone", m.id, { contractId: c.id });
    return clone(m);
  }
  submitMilestone(input = {}) {
    this.killSwitch.assertEnabled("milestones");
    assertDigitalOnly(input);
    const { m, c } = this.#milestoneContext(input.milestoneId, input.actorId, "freelancer");
    if (c.status !== "active") fail("INVALID_STATE", `contract in status ${c.status} cannot accept submissions`);
    if (!["in_progress", "revision_requested"].includes(m.status)) {
      fail("INVALID_STATE", `milestone in status ${m.status} cannot become submitted`);
    }
    const note = reqString(input.deliverableNote, "deliverableNote", { min: 10, max: 5000 });
    const url = input.deliverableUrl ? httpsUrl(input.deliverableUrl, "deliverableUrl") : null;
    const fileRef = optString(input.deliverableFileRef, "deliverableFileRef", { max: 500 });
    if (!url && !fileRef) {
      fail("VALIDATION", "a digital deliverable needs deliverableUrl (https) or deliverableFileRef");
    }
    m.status = "submitted";
    m.deliverableNote = note; m.deliverableUrl = url; m.deliverableFileRef = fileRef;
    m.submittedAt = this.now();
    m.submissionCount += 1;
    m.updatedAt = this.now();
    this.#audit(input.actorId, "milestone.submitted", "milestone", m.id,
      { contractId: c.id, submissionCount: m.submissionCount });
    return clone(m);
  }
  requestRevision({ milestoneId, actorId, reason } = {}) {
    this.killSwitch.assertEnabled("milestones");
    const { m, c } = this.#milestoneContext(milestoneId, actorId, "client");
    if (m.status !== "submitted") fail("INVALID_STATE", `milestone in status ${m.status} cannot go back for revision`);
    if (m.revisionCount >= c.revisionsIncluded) {
      fail("REVISION_LIMIT", `all ${c.revisionsIncluded} included revisions are used; approve the milestone or open a dispute`);
    }
    m.status = "revision_requested";
    m.revisionCount += 1;
    m.revisionReason = reqString(reason, "reason", { min: 3, max: 2000 });
    m.updatedAt = this.now();
    this.#audit(actorId, "milestone.revision_requested", "milestone", m.id,
      { contractId: c.id, revisionCount: m.revisionCount });
    return clone(m);
  }
  #approve(m, c, actorId, autoApproved) {
    const split = this.#recordRelease(c, m, m.amountMinor, { autoApproved });
    m.status = "approved";
    m.approvedAt = this.now();
    m.autoApproved = autoApproved;
    m.releasedGrossMinor = m.amountMinor;
    m.updatedAt = this.now();
    this.#audit(actorId, autoApproved ? "milestone.auto_approved" : "milestone.approved",
      "milestone", m.id, { contractId: c.id, ...split });
    this.#maybeCompleteContract(c, actorId);
    return { milestone: clone(m), contract: this.#contractView(c), release: split };
  }
  approveMilestone({ milestoneId, actorId } = {}) {
    this.killSwitch.assertEnabled("milestones");
    const { m, c } = this.#milestoneContext(milestoneId, actorId, "client");
    if (m.status !== "submitted") fail("INVALID_STATE", `milestone in status ${m.status} cannot be approved`);
    return this.#approve(m, c, actorId, false);
  }
  /** If the client neither approves, asks for a revision, nor disputes within
   *  the review window, the freelancer may claim approval. The claim is an
   *  explicit transition at claim time — no silent timer pays anyone. */
  claimAutoApproval({ milestoneId, actorId } = {}) {
    this.killSwitch.assertEnabled("milestones");
    const { m, c } = this.#milestoneContext(milestoneId, actorId, "freelancer");
    if (m.status !== "submitted") fail("INVALID_STATE", `milestone in status ${m.status} cannot be auto-approved`);
    const dueAt = Date.parse(m.submittedAt) + this.reviewWindowDays * DAY_MS;
    if (Date.parse(this.now()) < dueAt) {
      fail("INVALID_STATE", `review window runs until ${new Date(dueAt).toISOString()}; the client still has time to respond`);
    }
    return this.#approve(m, c, actorId, true);
  }

  // ---------- disputes ----------
  openDispute(input = {}) {
    this.killSwitch.assertEnabled("disputes");
    const { m, c } = this.#milestoneContext(input.milestoneId, input.actorId, "party");
    if (!["funded", "in_progress", "submitted", "revision_requested"].includes(m.status)) {
      fail("INVALID_STATE", `milestone in status ${m.status} cannot be disputed (nothing is in escrow, or it is already settled)`);
    }
    const reason = reqString(input.reason, "reason", { max: 40 }).toLowerCase();
    if (!DISPUTE_REASONS.includes(reason)) fail("VALIDATION", `reason must be one of ${DISPUTE_REASONS.join(", ")}`);
    const dispute = {
      id: this.idGen("dispute"), contractId: c.id, milestoneId: m.id,
      openedBy: input.actorId, reason,
      description: reqString(input.description, "description", { min: 20, max: 5000 }),
      status: "open", evidence: [],
      milestoneStatusBefore: m.status,
      outcome: null, freelancerShareBps: null, resolution: null,
      resolvedBy: null, resolvedAt: null,
      createdAt: this.now(), updatedAt: this.now(),
    };
    this.disputes.set(dispute.id, dispute);
    m.status = "disputed"; m.updatedAt = this.now();   // escrow frozen
    c.status = "disputed"; c.updatedAt = this.now();
    this.#audit(input.actorId, "dispute.opened", "dispute", dispute.id,
      { contractId: c.id, milestoneId: m.id, reason });
    return clone(dispute);
  }
  getDispute({ disputeId, actorId = null, isOps = false } = {}) {
    const d = this.#dispute(disputeId);
    if (!isOps) this.#assertParty(this.#contract(d.contractId), actorId);
    return clone(d);
  }
  listDisputes({ actorId = null, isOps = false, status = null } = {}) {
    if (status !== null && !DISPUTE_STATUSES.includes(status)) fail("VALIDATION", `status must be one of ${DISPUTE_STATUSES.join(", ")}`);
    return clone([...this.disputes.values()]
      .filter((d) => !status || d.status === status)
      .filter((d) => isOps || [this.#contract(d.contractId).clientId, this.#contract(d.contractId).freelancerId].includes(actorId))
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt)));
  }
  addDisputeEvidence(input = {}) {
    this.killSwitch.assertEnabled("module");
    assertDigitalOnly(input);
    const d = this.#dispute(input.disputeId);
    const c = this.#contract(d.contractId);
    this.#assertParty(c, input.actorId);
    if (!["open", "under_review"].includes(d.status)) fail("INVALID_STATE", `dispute in status ${d.status} cannot take evidence`);
    if (d.evidence.length >= this.limits.maxEvidencePerDispute) fail("LIMIT_EXCEEDED", "evidence limit reached for this dispute");
    const item = {
      id: this.idGen("evidence"), by: input.actorId,
      note: reqString(input.note, "note", { min: 3, max: 2000 }),
      url: input.url ? httpsUrl(input.url, "url") : null,
      fileRef: optString(input.fileRef, "fileRef", { max: 500 }),
      at: this.now(),
    };
    d.evidence.push(item);
    d.updatedAt = this.now();
    this.#audit(input.actorId, "dispute.evidence_added", "dispute", d.id, { evidenceId: item.id });
    return clone(d);
  }
  startDisputeReview({ disputeId, actorId, isOps = false } = {}) {
    this.killSwitch.assertEnabled("disputes");
    const d = this.#dispute(disputeId);
    const c = this.#contract(d.contractId);
    this.#actor(actorId);
    if (!isOps) fail("FORBIDDEN", "only ops can review a dispute");
    if (actorId === c.clientId || actorId === c.freelancerId) fail("FORBIDDEN", "a contract party cannot review their own dispute");
    this.#transition(d, ["open"], "under_review", "dispute");
    this.#audit(actorId, "dispute.under_review", "dispute", d.id, {});
    return clone(d);
  }
  withdrawDispute({ disputeId, actorId } = {}) {
    this.killSwitch.assertEnabled("module");
    const d = this.#dispute(disputeId);
    const c = this.#contract(d.contractId);
    const m = this.#milestone(d.milestoneId);
    this.#actor(actorId);
    if (d.openedBy !== actorId) fail("FORBIDDEN", "only the party who opened the dispute can withdraw it");
    this.#transition(d, ["open", "under_review"], "withdrawn", "dispute");
    m.status = d.milestoneStatusBefore; m.updatedAt = this.now();  // unfreeze as-was
    c.status = "active"; c.updatedAt = this.now();
    this.#audit(actorId, "dispute.withdrawn", "dispute", d.id, { restoredMilestoneStatus: m.status });
    return clone(d);
  }
  /** Ops resolution. Split amounts are exact integer minor units summing to
   *  the escrowed milestone; the platform fee applies only to the
   *  freelancer's share, never to a client refund. */
  resolveDispute({ disputeId, actorId, isOps = false, outcome, freelancerShareBps = null, note = null } = {}) {
    this.killSwitch.assertEnabled("disputes");
    const d = this.#dispute(disputeId);
    const c = this.#contract(d.contractId);
    const m = this.#milestone(d.milestoneId);
    this.#actor(actorId);
    if (!isOps) fail("FORBIDDEN", "only ops can resolve a dispute");
    if (actorId === c.clientId || actorId === c.freelancerId) fail("FORBIDDEN", "a contract party cannot resolve their own dispute");
    if (!["open", "under_review"].includes(d.status)) fail("INVALID_STATE", `dispute in status ${d.status} cannot be resolved`);
    const oc = reqString(outcome, "outcome", { max: 32 }).toLowerCase();
    if (!DISPUTE_OUTCOMES.includes(oc)) fail("VALIDATION", `outcome must be one of ${DISPUTE_OUTCOMES.join(", ")}`);
    let shareBps;
    if (oc === "release_to_freelancer") shareBps = 10_000;
    else if (oc === "refund_to_client") shareBps = 0;
    else {
      if (freelancerShareBps === null) fail("VALIDATION", "split outcome requires freelancerShareBps");
      shareBps = validateBps(freelancerShareBps, "freelancerShareBps");
      if (shareBps === 0 || shareBps === 10_000) {
        fail("VALIDATION", "split freelancerShareBps must be 1-9999; use refund_to_client or release_to_freelancer for a full award");
      }
    }
    if ((oc !== "split") && freelancerShareBps !== null && freelancerShareBps !== shareBps) {
      fail("VALIDATION", `freelancerShareBps conflicts with outcome ${oc}`);
    }
    const split = disputeSplit(m.amountMinor, shareBps, c.platformFeeBps);
    if (split.freelancerGrossMinor > 0) {
      this.#recordRelease(c, m, split.freelancerGrossMinor, { disputeId: d.id });
    }
    if (split.clientRefundMinor > 0) {
      this.#ledgerEntry("dispute_refund", c, m, {
        partyId: c.clientId, amountMinor: split.clientRefundMinor, disputeId: d.id,
        detail: { reason: "dispute_resolution", outcome: oc },
      });
    }
    m.releasedGrossMinor = split.freelancerGrossMinor;
    m.refundedMinor = split.clientRefundMinor;
    m.status = oc === "release_to_freelancer" ? "resolved_released"
      : oc === "refund_to_client" ? "resolved_refunded" : "resolved_split";
    m.updatedAt = this.now();
    d.status = "resolved"; d.outcome = oc; d.freelancerShareBps = shareBps;
    d.resolution = { ...split, note: optString(note, "note", { max: 2000 }) };
    d.resolvedBy = actorId; d.resolvedAt = this.now(); d.updatedAt = this.now();
    c.status = "active"; c.updatedAt = this.now();
    this.#audit(actorId, "dispute.resolved", "dispute", d.id, { outcome: oc, ...split });
    this.#maybeCompleteContract(c, actorId);
    return { dispute: clone(d), milestone: clone(m), contract: this.#contractView(c) };
  }

  // ---------- ledger, summary, expiry ----------
  listLedgerEntries({ contractId = null, partyId = null, actorId = null, isOps = false } = {}) {
    if (contractId !== null && !isOps) this.#assertParty(this.#contract(contractId), actorId);
    if (contractId === null && !isOps && partyId !== actorId) {
      fail("FORBIDDEN", "without ops, ledger access needs a contract you are party to, or your own partyId");
    }
    return clone(this.ledger.filter((e) =>
      (contractId === null || e.contractId === contractId)
      && (partyId === null || e.partyId === partyId)));
  }
  /** Honest counts/amounts from recorded rows only, per currency — amounts
   *  are never summed across currencies and nothing here is "earnings paid";
   *  ledger entries are instructions until the parent app executes them. */
  summaryForUser({ userId } = {}) {
    reqString(userId, "userId", { max: 128 });
    const contracts = [...this.contracts.values()]
      .filter((c) => c.clientId === userId || c.freelancerId === userId);
    const byCurrency = {};
    for (const e of this.ledger.filter((x) => x.partyId === userId)) {
      byCurrency[e.currency] ??= { releaseNetMinor: 0, refundMinor: 0, feeMinor: 0 };
      if (e.type === "milestone_release" || e.type === "dispute_release") byCurrency[e.currency].releaseNetMinor += e.amountMinor;
      if (e.type === "milestone_refund" || e.type === "dispute_refund") byCurrency[e.currency].refundMinor += e.amountMinor;
      if (e.type === "platform_fee") byCurrency[e.currency].feeMinor += e.amountMinor;
    }
    return {
      userId, source: "recorded_rows_only",
      gigs: [...this.gigs.values()].filter((g) => g.ownerId === userId).length,
      proposalsSubmitted: [...this.proposals.values()].filter((p) => p.proposerId === userId).length,
      contractsAsClient: contracts.filter((c) => c.clientId === userId).length,
      contractsAsFreelancer: contracts.filter((c) => c.freelancerId === userId).length,
      contractsActive: contracts.filter((c) => ["active", "disputed"].includes(c.status)).length,
      contractsCompleted: contracts.filter((c) => c.status === "completed").length,
      disputesOpen: [...this.disputes.values()].filter((d) => ["open", "under_review"].includes(d.status)
        && contracts.some((c) => c.id === d.contractId)).length,
      ledgerByCurrency: byCurrency,
    };
  }
  /** Expire due gigs/proposals. Explicit sweep — nothing expires silently
   *  in the background, and accepted proposals/contracts are never touched. */
  expireDue({ actorId } = {}) {
    this.killSwitch.assertEnabled("module");
    this.#actor(actorId);
    let gigsExpired = 0, proposalsExpired = 0;
    for (const g of this.gigs.values()) {
      if (["published", "paused", "draft"].includes(g.status) && this.#isExpiredAt(g.expiresAt)) {
        g.status = "expired"; g.updatedAt = this.now(); gigsExpired += 1;
      }
    }
    for (const p of this.proposals.values()) {
      if (p.status === "submitted" && this.#isExpiredAt(p.expiresAt)) {
        p.status = "expired"; p.updatedAt = this.now(); proposalsExpired += 1;
      }
    }
    this.#audit(actorId, "freelance.expire_due", "freelance", "sweep", { gigsExpired, proposalsExpired });
    return { gigsExpired, proposalsExpired };
  }
}
