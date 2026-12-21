import { createHash, randomUUID } from "node:crypto";
import { fail } from "./errors.js";

/**
 * Escrow-status submodule (steps 441-445). Standalone beside the freelance
 * core: imports nothing from existing modules, owns no shared state.
 *
 * Money truth comes ONLY from the host escrow-provider port. Local workflow
 * (delivered / approved / dispute) never moves money by itself:
 *   - provider unbound or malformed  -> providerStatus "not_connected",
 *     every milestone stays pending_funding; fund/release/refund fail with
 *     PROVIDER_NOT_CONNECTED. Nothing is ever shown held or released.
 *   - held / released / refunded     -> only after the provider confirms
 *     the exact amount, currency, tenant, contract and milestone, with a
 *     provider reference. A contract that merely *claims* an existing hold
 *     is verified through provider.getStatus before anything reads held.
 *   - provider throws (unknown)      -> funding_unknown /
 *     reconciliation_required; the outcome is never guessed.
 *   - provider amount mismatch       -> reconciliation_required, no ledger
 *     entry and no money-state claim.
 * Every provider-confirmed transition writes balanced ledger lines in the
 * same step; escrow money sits in escrow_liability, never platform revenue
 * (only the explicit fee line reaches platform_fee_revenue).
 *
 * Contract truth (parties, milestones, fee, release terms) comes from the
 * host contract port and is snapshotted immutably at creation; clients can
 * never submit amounts beyond a partial release/refund of already-held
 * money, states, provider references or fee terms.
 */
export const MILESTONE_STATES = Object.freeze([
  "pending_funding", "funding_unknown", "held", "delivered", "approved",
  "partially_released", "partially_refunded", "partially_settled",
  "released", "refunded", "dispute_frozen", "funding_reversed",
  "reconciliation_required", "cancelled",
]);
const FORBIDDEN_INPUT = new Set([
  "status", "state", "moneyState", "workflowState", "held", "released",
  "refunded", "escrowHeld", "providerRef", "escrowRef", "providerStatus",
  "feeBps", "feePayer", "feeMinor", "buyerId", "freelancerId", "totalMinor",
  "currency", "milestones", "ledger", "ledgerEntries", "balanceMinor",
  "heldMinor", "releasedMinor", "fundedMinor", "isVerified", "approvedBy",
]);
const DISPUTE_REASONS = new Set([
  "not_delivered", "quality", "scope", "buyer_unresponsive",
  "freelancer_unresponsive", "payment_issue", "other",
]);

const clone = (v) => structuredClone(v);
const hash = (s) => createHash("sha256").update(s).digest("hex");
const deepFreeze = (v) => {
  if (v && typeof v === "object") { Object.values(v).forEach(deepFreeze); Object.freeze(v); }
  return v;
};

function reqId(v, field) {
  if (typeof v !== "string" || !v.trim() || v.trim().length > 128) fail("VALIDATION", `${field} is required`);
  return v.trim();
}
function minor(v, field, { allowZero = false } = {}) {
  if (!Number.isSafeInteger(v) || v < (allowZero ? 0 : 1)) {
    fail("VALIDATION", `${field} must be a ${allowZero ? "non-negative" : "positive"} integer (minor units)`);
  }
  return v;
}
function rejectUnknown(input, allowed) {
  for (const k of Object.keys(input ?? {})) {
    if (FORBIDDEN_INPUT.has(k)) fail("FORBIDDEN_FIELD", `${k} must not be submitted`, 422, { field: k });
    if (!allowed.has(k)) fail("VALIDATION", `unknown field: ${k}`, 422, { field: k });
  }
}
function opaqueRef(v, field) {
  if (v === undefined || v === null) return null;
  if (typeof v !== "string" || !/^[A-Za-z0-9_-]{1,128}$/.test(v)) {
    fail("VALIDATION", `${field} must be an opaque reference`, 422, { field });
  }
  return v;
}

const AUDIT_TEXT = {
  created: { bn: "চুক্তি থেকে এসক্রো তৈরি হয়েছে।", en: "Escrow created from the contract." },
  provider_not_connected: {
    bn: "এসক্রো সরবরাহকারী যুক্ত নেই; টাকা আটকানো হয়নি।",
    en: "Escrow provider is not connected; no money is held.",
  },
  funded: { bn: "সরবরাহকারী টাকা আটকানো নিশ্চিত করেছে।", en: "Provider confirmed the money is held." },
  funding_declined: { bn: "সরবরাহকারী টাকা আটকানোর অনুরোধ নেয়নি।", en: "Provider declined the funding request." },
  funding_unknown: { bn: "টাকা আটকানোর ফল অজানা; মিলকরণ প্রয়োজন।", en: "Funding outcome unknown; reconciliation required." },
  delivered: { bn: "মাইলফলক সরবরাহ হয়েছে বলে জানানো হয়েছে।", en: "Milestone marked delivered." },
  approved: { bn: "ক্রেতা মাইলফলক অনুমোদন করেছেন।", en: "Buyer approved the milestone." },
  released: { bn: "সরবরাহকারী টাকা ছাড় নিশ্চিত করেছে।", en: "Provider confirmed the release." },
  refunded: { bn: "সরবরাহকারী টাকা ফেরত নিশ্চিত করেছে।", en: "Provider confirmed the refund." },
  refund_consent: { bn: "ফেরতের সম্মতি লেখা হয়েছে।", en: "Refund consent recorded." },
  dispute_opened: { bn: "বিরোধ শুরু হয়েছে; ছাড় ও ফেরত আটকে আছে।", en: "Dispute opened; release and refund are frozen." },
  dispute_resolution_proposed: {
    bn: "পরিচালনা বিরোধের ভাগ প্রস্তাব করেছে।", en: "Operations proposed a dispute split.",
  },
  dispute_resolved: { bn: "বিরোধের সিদ্ধান্ত সরবরাহকারী নিশ্চিত করেছে।", en: "Provider confirmed the dispute resolution." },
  funding_reversed: {
    bn: "সরবরাহকারী আটকানো টাকা ফিরিয়ে নিয়েছে বলে জানিয়েছে।",
    en: "Provider reported the held funding was reversed.",
  },
  reconciliation_required: { bn: "সরবরাহকারীর তথ্য মেলেনি; মিলকরণ প্রয়োজন।", en: "Provider data did not match; reconciliation required." },
  reconciled: { bn: "সরবরাহকারীর তথ্যের সঙ্গে মিল হয়েছে।", en: "Reconciled against provider data." },
  split_proposed: { bn: "মাইলফলকের ভাগ বদলের প্রস্তাব দেওয়া হয়েছে।", en: "Milestone split change proposed." },
  split_applied: { bn: "দুই পক্ষের সম্মতিতে মাইলফলকের ভাগ বদলেছে।", en: "Milestone split changed with both parties' consent." },
  split_rejected: { bn: "মাইলফলকের ভাগ বদলের প্রস্তাব প্রত্যাখ্যাত হয়েছে।", en: "Milestone split change rejected." },
  cancelled: { bn: "টাকা আটকানোর আগেই এসক্রো বাতিল হয়েছে।", en: "Escrow cancelled before any funding." },
};

export function createEscrowStatusService({
  contractPort = null,
  providerPort = null,
  clock = () => Date.now(),
  idGen = () => randomUUID(),
  limits = {},
  enabled = {},
} = {}) {
  const L = { actionsPerWindow: 60, windowMs: 60 * 60 * 1000, ...limits };
  const flags = { funding: true, release: true, refund: true, creation: true, ...enabled };

  const escrows = new Map(); // id -> record (tenantId inside, checked on every access)
  const audit = [];          // append-only, bn/en, never evidence/note text
  const ledger = [];         // append-only balanced lines, provider-confirmed only
  const outbox = [];         // notifications pending host delivery, never "sent"
  const idempotency = new Map(); // tenant|actor|escrow|milestone|action|key -> {fingerprint, result}
  const actionLog = [];      // {tenantId, actorId, at} rate limiting
  const locks = new Set();   // escrowId|milestoneId during a provider call
  let seq = 0;

  const now = () => clock();
  const providerBound = () => Boolean(
    providerPort
    && typeof providerPort.providerId === "string" && providerPort.providerId.trim()
    && typeof providerPort.fund === "function"
    && typeof providerPort.release === "function"
    && typeof providerPort.refund === "function"
    && typeof providerPort.getStatus === "function",
  );
  const providerStatus = () => (providerBound() ? "connected" : "not_connected");

  function logAudit(e, action, actorId, milestoneId = null) {
    audit.push({
      seq: ++seq, tenantId: e.tenantId, escrowId: e.id, contractId: e.contractId,
      milestoneId, action, actorId, at: new Date(now()).toISOString(),
      messages: { ...AUDIT_TEXT[action] },
    });
  }
  function notify(e, recipientId, kind) {
    outbox.push({
      id: idGen(), tenantId: e.tenantId, escrowId: e.id, recipientId, kind,
      status: "pending_host_delivery", at: new Date(now()).toISOString(),
    });
  }
  function rateCheck(tenantId, actorId) {
    const since = now() - L.windowMs;
    const count = actionLog.filter((x) => x.tenantId === tenantId && x.actorId === actorId && x.at > since).length;
    if (count >= L.actionsPerWindow) fail("RATE_LIMITED", "rate limit exceeded", 429);
    actionLog.push({ tenantId, actorId, at: now() });
  }

  // ---- derived state -----------------------------------------------------
  const remaining = (m) => m.fundedMinor - m.releasedMinor - m.refundedMinor;
  function milestoneState(e, m) {
    if (e.cancelled) return "cancelled";
    if (m.reconciliation) return "reconciliation_required";
    if (m.fundingUnknown) return "funding_unknown";
    if (m.fundingReversed) return "funding_reversed";
    if (m.dispute) return "dispute_frozen";
    if (m.fundedMinor === 0) return "pending_funding";
    const rem = remaining(m);
    if (rem === 0) {
      if (m.refundedMinor === 0) return "released";
      if (m.releasedMinor === 0) return "refunded";
      return "partially_settled";
    }
    if (m.releasedMinor > 0 && m.refundedMinor > 0) return "partially_settled";
    if (m.releasedMinor > 0) return "partially_released";
    if (m.refundedMinor > 0) return "partially_refunded";
    if (m.workflow === "approved") return "approved";
    if (m.workflow === "delivered") return "delivered";
    return "held";
  }
  function allowedActions(e, m, actorId, actorRole) {
    const state = milestoneState(e, m);
    const isBuyer = actorId === e.buyerId;
    const isFreelancer = actorId === e.freelancerId;
    const acts = [];
    if (!providerBound()) return acts; // honest: no money action exists unbound
    if (state === "pending_funding" && isBuyer && flags.funding) acts.push("fund");
    if ((state === "held" || state === "partially_released" || state === "partially_refunded"
      || state === "partially_settled") && isFreelancer && m.workflow === "in_progress") acts.push("deliver");
    if (state === "delivered" && isBuyer) acts.push("approve", "release");
    if (state === "approved" && isBuyer && flags.release) acts.push("release");
    if (["held", "delivered", "approved", "partially_released", "partially_refunded", "partially_settled"]
      .includes(state) && (isBuyer || isFreelancer)) acts.push("dispute", "refund_consent");
    if (state === "held" && isBuyer && flags.refund) acts.push("refund");
    if (m.dispute && actorRole === "ops") acts.push(m.dispute.resolution ? "dispute_resolve_approve" : "dispute_resolve_propose");
    if (["funding_unknown", "reconciliation_required", "held", "delivered", "approved"].includes(state)
      && (isBuyer || isFreelancer || actorRole === "ops")) acts.push("sync");
    return acts;
  }
  function milestoneView(e, m, actorId, actorRole) {
    return {
      id: m.id, position: m.position, titleBn: m.titleBn, titleEn: m.titleEn,
      amountMinor: m.amountMinor, currency: e.currency,
      state: milestoneState(e, m),
      // Money figures are provider-confirmed only; unbound/unfunded = 0 held.
      fundedMinor: m.fundedMinor, heldMinor: Math.max(remaining(m), 0),
      releasedMinor: m.releasedMinor, refundedMinor: m.refundedMinor,
      feeTakenMinor: m.feeTakenMinor,
      providerRef: m.providerRef, // null until the provider confirms a hold
      workflow: m.workflow,
      dispute: m.dispute ? {
        reasonCode: m.dispute.reasonCode, openedBy: m.dispute.openedBy,
        resolutionProposed: Boolean(m.dispute.resolution),
      } : null,
      refundConsents: [...m.refundConsents],
      allowedActions: allowedActions(e, m, actorId, actorRole),
    };
  }
  function escrowView(e, actorId, actorRole) {
    const milestones = e.milestones.map((m) => milestoneView(e, m, actorId, actorRole));
    const heldMinor = milestones.reduce((a, m) => a + m.heldMinor, 0);
    let state;
    if (e.cancelled) state = "cancelled";
    else if (!providerBound() && milestones.every((m) => m.fundedMinor === 0)) state = "not_connected";
    else if (milestones.some((m) => m.state === "reconciliation_required")) state = "reconciliation_required";
    else if (milestones.some((m) => m.state === "dispute_frozen")) state = "dispute_frozen";
    else if (milestones.every((m) => m.state === "released")) state = "released";
    else if (milestones.every((m) => m.state === "refunded")) state = "refunded";
    else if (milestones.some((m) => m.fundedMinor > 0)) state = "held";
    else state = "created";
    return {
      id: e.id, tenantId: e.tenantId, contractId: e.contractId,
      buyerId: e.buyerId, freelancerId: e.freelancerId,
      totalMinor: e.totalMinor, currency: e.currency,
      feeBps: e.feeBps, feePayer: e.feePayer,
      releaseTerms: clone(e.releaseTerms),
      providerStatus: providerStatus(),
      providerId: providerBound() ? providerPort.providerId : null,
      state, version: e.version,
      heldMinor, // provider-confirmed remaining only; escrow is not platform revenue
      releasedMinor: milestones.reduce((a, m) => a + m.releasedMinor, 0),
      refundedMinor: milestones.reduce((a, m) => a + m.refundedMinor, 0),
      pendingSplit: e.pendingSplit ? clone(e.pendingSplit) : null,
      milestones,
      createdAt: e.createdAt,
    };
  }

  // ---- access ------------------------------------------------------------
  function getEscrow(tenantId, escrowId) {
    const e = escrows.get(escrowId);
    if (!e || e.tenantId !== tenantId) fail("NOT_FOUND", "escrow not found", 404);
    return e;
  }
  function participant(tenantId, actorId, escrowId, actorRole) {
    const e = getEscrow(tenantId, escrowId);
    // Participants and tenant ops may view; everyone else gets NOT_FOUND so
    // amounts and even existence do not leak.
    if (actorId !== e.buyerId && actorId !== e.freelancerId && actorRole !== "ops") {
      fail("NOT_FOUND", "escrow not found", 404);
    }
    return e;
  }
  function getMilestone(e, milestoneId) {
    const m = e.milestones.find((x) => x.id === milestoneId);
    if (!m) fail("NOT_FOUND", "milestone not found", 404);
    return m;
  }
  function checkVersion(e, expectedVersion) {
    if (expectedVersion !== undefined && expectedVersion !== e.version) {
      fail("VERSION_CONFLICT", "escrow version changed", 409);
    }
  }
  async function withLock(e, m, fn) {
    const key = `${e.id}|${m.id}`;
    if (locks.has(key)) fail("ACTION_IN_PROGRESS", "another action is in progress on this milestone", 409);
    locks.add(key);
    try { return await fn(); } finally { locks.delete(key); }
  }
  function idemLookup(tenantId, actorId, e, m, action, key, fingerprint) {
    if (key === undefined) return null;
    const scoped = `${tenantId}|${actorId}|${e.id}|${m.id}|${action}|${reqId(key, "idempotencyKey")}`;
    const prior = idempotency.get(scoped);
    if (!prior) return { scoped };
    if (prior.fingerprint !== fingerprint) {
      fail("IDEMPOTENCY_CONFLICT", "idempotency key reused for a different request", 409);
    }
    return { scoped, result: clone(prior.result) };
  }
  function idemStore(scoped, fingerprint, result) {
    if (scoped) idempotency.set(scoped, { fingerprint, result: clone(result) });
  }

  // ---- ledger (balanced, provider-confirmed transitions only) ------------
  function postLedger(e, m, kind, providerRef, lines) {
    const debit = lines.reduce((a, l) => a + (l.debitMinor ?? 0), 0);
    const credit = lines.reduce((a, l) => a + (l.creditMinor ?? 0), 0);
    if (debit !== credit || debit <= 0) fail("PROVIDER_MISMATCH", "ledger lines do not balance", 502);
    const txId = idGen();
    for (const l of lines) {
      if ((l.debitMinor ?? 0) === 0 && (l.creditMinor ?? 0) === 0) continue;
      ledger.push({
        seq: ++seq, txId, tenantId: e.tenantId, escrowId: e.id, milestoneId: m.id,
        kind, providerRef, currency: e.currency, account: l.account,
        debitMinor: l.debitMinor ?? 0, creditMinor: l.creditMinor ?? 0,
        at: new Date(now()).toISOString(),
      });
    }
    return txId;
  }
  const feeForCumulative = (e, cumulativeMinor) => Math.floor((cumulativeMinor * e.feeBps) / 10000);
  // A milestone's fee share is its slice of the contract-level fee, so the
  // shares always sum exactly to floor(total * feeBps / 10000).
  function milestoneFeeShare(e, m) {
    let before = 0;
    for (const x of e.milestones) {
      if (x.id === m.id) return feeForCumulative(e, before + m.amountMinor) - feeForCumulative(e, before);
      before += x.amountMinor;
    }
    return 0;
  }

  // ---- provider confirmation validation ----------------------------------
  function requireProvider(e, actorId, m) {
    if (!providerBound()) {
      logAudit(e, "provider_not_connected", actorId, m?.id ?? null);
      fail("PROVIDER_NOT_CONNECTED", "escrow provider is not connected; no money is held or released", 503);
    }
  }
  function validateProviderReply(e, m, reply, expectedStatus, expectedAmountMinor) {
    const ok = reply && reply.status === expectedStatus
      && typeof reply.providerRef === "string" && reply.providerRef.trim()
      && reply.amountMinor === expectedAmountMinor
      && reply.currency === e.currency
      && (reply.tenantId === undefined || reply.tenantId === e.tenantId)
      && (reply.contractId === undefined || reply.contractId === e.contractId)
      && (reply.milestoneId === undefined || reply.milestoneId === m.id);
    if (!ok) {
      m.reconciliation = { kind: expectedStatus, at: new Date(now()).toISOString() };
      logAudit(e, "reconciliation_required", "system", m.id);
      fail("PROVIDER_MISMATCH", "provider reply does not match the contract; reconciliation required", 502);
    }
    return reply.providerRef.trim();
  }

  // ---- creation ------------------------------------------------------------
  async function createEscrow(input = {}) {
    rejectUnknown(input, new Set(["tenantId", "actorId", "actorRole", "contractId"]));
    const tenantId = reqId(input.tenantId, "tenantId");
    const actorId = reqId(input.actorId, "actorId");
    const contractId = reqId(input.contractId, "contractId");
    if (!flags.creation) fail("MODULE_DISABLED", "escrow creation is disabled", 503);
    // One escrow per contract per tenant: replay returns the same record.
    for (const e of escrows.values()) {
      if (e.tenantId === tenantId && e.contractId === contractId) {
        if (actorId !== e.buyerId && actorId !== e.freelancerId && input.actorRole !== "ops") {
          fail("NOT_FOUND", "escrow not found", 404);
        }
        return escrowView(e, actorId, input.actorRole);
      }
    }
    if (!contractPort?.getContract) {
      fail("CONTRACT_UNAVAILABLE", "contract port is not connected; no escrow was created", 503);
    }
    let c;
    try {
      c = await contractPort.getContract({ tenantId, contractId });
    } catch {
      fail("CONTRACT_UNAVAILABLE", "contract cannot be verified; no escrow was created", 503);
    }
    if (!c || c.tenantId !== tenantId || c.id !== contractId) fail("NOT_FOUND", "contract not found", 404);
    if (!["accepted", "active", "escrow_pending", "escrow_held"].includes(c.state)) {
      fail("INVALID_STATE", "escrow needs an accepted contract", 409);
    }
    const buyerId = reqId(c.buyerId, "contract.buyerId");
    const freelancerId = reqId(c.freelancerId, "contract.freelancerId");
    if (buyerId === freelancerId) fail("VALIDATION", "buyer and freelancer must differ", 422);
    if (actorId !== buyerId && actorId !== freelancerId && input.actorRole !== "ops") {
      fail("NOT_FOUND", "contract not found", 404);
    }
    const totalMinor = minor(c.totalMinor, "contract.totalMinor");
    const currency = reqId(c.currency, "contract.currency").toUpperCase();
    if (!/^[A-Z]{3}$/.test(currency)) fail("VALIDATION", "contract currency must be an ISO 4217 code", 422);
    if (!Number.isSafeInteger(c.feeBps) || c.feeBps < 0 || c.feeBps > 5000) {
      fail("VALIDATION", "contract feeBps must be 0-5000", 422);
    }
    if (!["freelancer", "buyer"].includes(c.feePayer)) fail("VALIDATION", "contract feePayer is invalid", 422);
    if (!Array.isArray(c.milestones) || c.milestones.length < 1 || c.milestones.length > 20) {
      fail("VALIDATION", "contract milestones must contain 1-20 items", 422);
    }
    const releaseTerms = c.releaseTerms ?? { mode: "buyer_approval" };
    if (!["buyer_approval", "auto_after_delivery"].includes(releaseTerms.mode)) {
      fail("VALIDATION", "contract releaseTerms.mode is invalid", 422);
    }
    if (releaseTerms.mode === "auto_after_delivery"
      && (!Number.isSafeInteger(releaseTerms.autoReleaseWindowMs) || releaseTerms.autoReleaseWindowMs < 1)) {
      fail("VALIDATION", "auto release terms need a contract-defined window", 422);
    }
    const seen = new Set();
    const milestones = c.milestones.map((mm, i) => {
      const id = mm.id !== undefined ? reqId(mm.id, `milestones[${i}].id`) : `m${i + 1}`;
      if (seen.has(id)) fail("VALIDATION", "contract milestone ids must be unique", 422);
      seen.add(id);
      return {
        id, position: i + 1,
        titleBn: typeof mm.titleBn === "string" ? mm.titleBn : null,
        titleEn: typeof mm.titleEn === "string" ? mm.titleEn : null,
        amountMinor: minor(mm.amountMinor, `milestones[${i}].amountMinor`),
        fundedMinor: 0, releasedMinor: 0, refundedMinor: 0,
        feeTakenMinor: 0, feePrepaidMinor: 0, feePrepaidSettledMinor: 0,
        providerRef: null, workflow: "in_progress", deliveredAtMs: null,
        dispute: null, refundConsents: [], fundingUnknown: false,
        fundingReversed: false, reconciliation: null, pendingAction: null,
      };
    });
    if (milestones.reduce((a, m) => a + m.amountMinor, 0) !== totalMinor) {
      fail("VALIDATION", "contract milestones must sum exactly to the total", 422);
    }
    const e = {
      id: idGen(), tenantId, contractId, buyerId, freelancerId,
      totalMinor, currency, feeBps: c.feeBps, feePayer: c.feePayer,
      releaseTerms: deepFreeze(clone(releaseTerms)),
      // A hold claimed by the contract is a candidate only; it reads as held
      // solely after provider.getStatus confirms it in syncStatus().
      claimedProviderRef: typeof c.escrowRef === "string" && c.escrowRef ? c.escrowRef : null,
      claimedHeldMinor: Number.isSafeInteger(c.escrowHeldMinor) ? c.escrowHeldMinor : null,
      milestones, pendingSplit: null, cancelled: false, version: 1,
      createdAt: new Date(now()).toISOString(),
    };
    e.snapshotHash = hash(JSON.stringify({
      contractId, buyerId, freelancerId, totalMinor, currency,
      feeBps: e.feeBps, feePayer: e.feePayer, releaseTerms: e.releaseTerms,
      milestones: milestones.map((m) => [m.id, m.amountMinor]),
    }));
    escrows.set(e.id, e);
    logAudit(e, "created", actorId);
    if (!providerBound()) logAudit(e, "provider_not_connected", actorId);
    notify(e, actorId === buyerId ? freelancerId : buyerId, "escrow_created");
    return escrowView(e, actorId, input.actorRole);
  }

  async function getEscrowView({ tenantId, actorId, actorRole, escrowId } = {}) {
    const e = participant(reqId(tenantId, "tenantId"), reqId(actorId, "actorId"),
      reqId(escrowId, "escrowId"), actorRole);
    return escrowView(e, actorId, actorRole);
  }

  async function listForActor({ tenantId, actorId, actorRole } = {}) {
    tenantId = reqId(tenantId, "tenantId"); actorId = reqId(actorId, "actorId");
    return [...escrows.values()]
      .filter((e) => e.tenantId === tenantId
        && (actorRole === "ops" || actorId === e.buyerId || actorId === e.freelancerId))
      .map((e) => escrowView(e, actorId, actorRole));
  }

  /** Ops overview: totals count provider-confirmed held money only. */
  async function opsOverview({ tenantId, actorId, actorRole } = {}) {
    tenantId = reqId(tenantId, "tenantId"); actorId = reqId(actorId, "actorId");
    if (actorRole !== "ops") fail("FORBIDDEN", "only operations can view the escrow overview", 403);
    const rows = [...escrows.values()].filter((e) => e.tenantId === tenantId);
    const byCurrency = {};
    const disputes = [];
    let notConnected = 0;
    for (const e of rows) {
      const v = escrowView(e, actorId, actorRole);
      if (v.state === "not_connected") notConnected += 1;
      byCurrency[e.currency] ??= { heldMinor: 0, releasedMinor: 0, refundedMinor: 0 };
      byCurrency[e.currency].heldMinor += v.heldMinor;
      byCurrency[e.currency].releasedMinor += v.releasedMinor;
      byCurrency[e.currency].refundedMinor += v.refundedMinor;
      for (const m of v.milestones) {
        if (m.state === "dispute_frozen") {
          disputes.push({
            escrowId: e.id, contractId: e.contractId, milestoneId: m.id,
            heldMinor: m.heldMinor, currency: e.currency, reasonCode: m.dispute.reasonCode,
          });
        }
      }
    }
    return {
      tenantId, providerStatus: providerStatus(), escrowCount: rows.length,
      notConnectedCount: notConnected, byCurrency, disputes,
    };
  }

  // ---- funding -------------------------------------------------------------
  function applyFunding(e, m, providerRef, actorId, kind = "funding") {
    const feePrepaid = e.feePayer === "buyer" ? milestoneFeeShare(e, m) : 0;
    m.fundedMinor = m.amountMinor;
    m.feePrepaidMinor = feePrepaid;
    m.providerRef = providerRef;
    m.fundingUnknown = false;
    m.fundingReversed = false;
    postLedger(e, m, kind, providerRef, [
      { account: "buyer_funding_clearing", debitMinor: m.amountMinor + feePrepaid },
      { account: "escrow_liability", creditMinor: m.amountMinor },
      { account: "escrow_fee_prepaid", creditMinor: feePrepaid },
    ]);
    e.version += 1;
    logAudit(e, "funded", actorId, m.id);
    notify(e, e.freelancerId, "escrow_funded");
  }

  async function fundMilestone(input = {}) {
    rejectUnknown(input, new Set(["tenantId", "actorId", "actorRole", "escrowId",
      "milestoneId", "expectedVersion", "consent", "idempotencyKey"]));
    const tenantId = reqId(input.tenantId, "tenantId");
    const actorId = reqId(input.actorId, "actorId");
    const e = participant(tenantId, actorId, reqId(input.escrowId, "escrowId"), input.actorRole);
    const m = getMilestone(e, reqId(input.milestoneId, "milestoneId"));
    if (actorId !== e.buyerId) fail("FORBIDDEN", "only the buyer can fund escrow", 403);
    if (input.consent !== true) fail("CONSENT_REQUIRED", "explicit consent to fund is required", 422);
    const idem = idemLookup(tenantId, actorId, e, m, "fund", input.idempotencyKey, "fund");
    if (idem?.result) return idem.result;
    if (!flags.funding) fail("MODULE_DISABLED", "escrow funding is disabled", 503);
    if (e.cancelled) fail("INVALID_STATE", "escrow is cancelled", 409);
    if (e.claimedProviderRef) {
      fail("INVALID_STATE", "contract claims an existing hold; verify it with sync instead of funding again", 409);
    }
    checkVersion(e, input.expectedVersion);
    requireProvider(e, actorId, m);
    return withLock(e, m, async () => {
      if (m.fundedMinor > 0) fail("INVALID_STATE", "milestone is already funded", 409);
      if (m.dispute) fail("DISPUTE_FROZEN", "milestone is dispute-frozen", 409);
      if (m.reconciliation) fail("INVALID_STATE", "milestone needs reconciliation first", 409);
      rateCheck(tenantId, actorId);
      const feePrepaid = e.feePayer === "buyer" ? milestoneFeeShare(e, m) : 0;
      const requiredMinor = m.amountMinor + feePrepaid;
      let reply;
      try {
        reply = await providerPort.fund({
          tenantId, escrowId: e.id, contractId: e.contractId, milestoneId: m.id,
          buyerId: e.buyerId, freelancerId: e.freelancerId,
          amountMinor: requiredMinor, currency: e.currency,
          // Deterministic: a retry after an unknown outcome dedupes at the
          // provider instead of holding the money twice.
          idempotencyKey: `escrow-fund:${e.id}:${m.id}`,
        });
      } catch {
        m.fundingUnknown = true;
        e.version += 1;
        logAudit(e, "funding_unknown", actorId, m.id);
        fail("PROVIDER_UNKNOWN", "funding outcome unknown; sync to reconcile, money is not claimed held", 502);
      }
      if (reply?.status === "declined") {
        logAudit(e, "funding_declined", actorId, m.id);
        fail("PROVIDER_DECLINED", "provider declined funding; nothing is held", 402);
      }
      const providerRef = validateProviderReply(e, m, reply, "held", requiredMinor);
      applyFunding(e, m, providerRef, actorId);
      const result = escrowView(e, actorId, input.actorRole);
      idemStore(idem?.scoped, "fund", result);
      return result;
    });
  }

  // ---- workflow (never moves money) ----------------------------------------
  async function deliverMilestone(input = {}) {
    rejectUnknown(input, new Set(["tenantId", "actorId", "actorRole", "escrowId", "milestoneId", "expectedVersion"]));
    const actorId = reqId(input.actorId, "actorId");
    const e = participant(reqId(input.tenantId, "tenantId"), actorId,
      reqId(input.escrowId, "escrowId"), input.actorRole);
    const m = getMilestone(e, reqId(input.milestoneId, "milestoneId"));
    if (actorId !== e.freelancerId) fail("FORBIDDEN", "only the freelancer can mark delivery", 403);
    checkVersion(e, input.expectedVersion);
    if (m.dispute) fail("DISPUTE_FROZEN", "milestone is dispute-frozen", 409);
    if (remaining(m) <= 0) {
      fail("NOT_FUNDED", "work cannot be delivered against unheld money", 409);
    }
    if (m.workflow !== "in_progress") fail("INVALID_STATE", "milestone is not awaiting delivery", 409);
    m.workflow = "delivered";
    m.deliveredAtMs = now();
    e.version += 1;
    logAudit(e, "delivered", actorId, m.id);
    notify(e, e.buyerId, "milestone_delivered");
    return escrowView(e, actorId, input.actorRole);
  }

  async function approveMilestone(input = {}) {
    rejectUnknown(input, new Set(["tenantId", "actorId", "actorRole", "escrowId",
      "milestoneId", "expectedVersion", "consent"]));
    const actorId = reqId(input.actorId, "actorId");
    const e = participant(reqId(input.tenantId, "tenantId"), actorId,
      reqId(input.escrowId, "escrowId"), input.actorRole);
    const m = getMilestone(e, reqId(input.milestoneId, "milestoneId"));
    if (actorId !== e.buyerId) fail("FORBIDDEN", "only the buyer can approve", 403);
    if (input.consent !== true) fail("CONSENT_REQUIRED", "explicit approval consent is required", 422);
    checkVersion(e, input.expectedVersion);
    if (m.dispute) fail("DISPUTE_FROZEN", "milestone is dispute-frozen", 409);
    if (m.workflow !== "delivered" || remaining(m) <= 0) {
      fail("INVALID_STATE", "only a delivered, funded milestone can be approved", 409);
    }
    m.workflow = "approved";
    e.version += 1;
    logAudit(e, "approved", actorId, m.id);
    notify(e, e.freelancerId, "milestone_approved");
    return escrowView(e, actorId, input.actorRole);
  }

  // ---- release / refund legs (provider-confirmed only) ---------------------
  function applyRelease(e, m, amountMinor, providerRef, actorId, kind = "release") {
    const share = milestoneFeeShare(e, m);
    const cumReleased = m.releasedMinor + amountMinor;
    let feeDue = (cumReleased === m.amountMinor
      ? share
      : Math.floor((share * cumReleased) / m.amountMinor)) - m.feeTakenMinor;
    // Final settlement plugs any rounding remainder of buyer-prepaid fee.
    if (e.feePayer === "buyer" && cumReleased + m.refundedMinor === m.amountMinor) {
      feeDue = share - m.feePrepaidSettledMinor;
    }
    m.releasedMinor += amountMinor;
    m.feeTakenMinor += feeDue;
    if (e.feePayer === "freelancer") {
      postLedger(e, m, kind, providerRef, [
        { account: "escrow_liability", debitMinor: amountMinor },
        { account: "freelancer_payable", creditMinor: amountMinor - feeDue },
        { account: "platform_fee_revenue", creditMinor: feeDue },
      ]);
    } else {
      m.feePrepaidSettledMinor += feeDue;
      postLedger(e, m, kind, providerRef, [
        { account: "escrow_liability", debitMinor: amountMinor },
        { account: "escrow_fee_prepaid", debitMinor: feeDue },
        { account: "freelancer_payable", creditMinor: amountMinor },
        { account: "platform_fee_revenue", creditMinor: feeDue },
      ]);
    }
    e.version += 1;
    logAudit(e, "released", actorId, m.id);
    notify(e, e.freelancerId, "escrow_released");
  }
  function applyRefund(e, m, amountMinor, providerRef, actorId, kind = "refund") {
    // Buyer-paid fee returns in proportion to the refunded share; cumulative
    // rounding keeps released-fee + refunded-fee exactly the prepaid fee.
    let feeBack = 0;
    if (e.feePayer === "buyer") {
      const share = milestoneFeeShare(e, m);
      const cumRefunded = m.refundedMinor + amountMinor;
      const alreadyBack = m.feePrepaidSettledMinor - m.feeTakenMinor;
      feeBack = Math.floor((share * cumRefunded) / m.amountMinor) - alreadyBack;
      if (cumRefunded + m.releasedMinor === m.amountMinor) {
        feeBack = share - m.feePrepaidSettledMinor;
      }
      feeBack = Math.max(feeBack, 0);
      m.feePrepaidSettledMinor += feeBack;
    }
    m.refundedMinor += amountMinor;
    postLedger(e, m, kind, providerRef, [
      { account: "escrow_liability", debitMinor: amountMinor },
      { account: "escrow_fee_prepaid", debitMinor: feeBack },
      { account: "buyer_refund_payable", creditMinor: amountMinor + feeBack },
    ]);
    e.version += 1;
    logAudit(e, "refunded", actorId, m.id);
    notify(e, e.buyerId, "escrow_refunded");
  }

  async function providerLeg(e, m, actorId, kind, amountMinor, idempotencyKey) {
    // kind: "release" | "refund". Returns providerRef or throws honestly.
    let reply;
    try {
      reply = await providerPort[kind]({
        tenantId: e.tenantId, escrowId: e.id, contractId: e.contractId, milestoneId: m.id,
        providerRef: m.providerRef, buyerId: e.buyerId, freelancerId: e.freelancerId,
        amountMinor, currency: e.currency, idempotencyKey,
      });
    } catch {
      m.pendingAction = { kind, amountMinor, idempotencyKey };
      m.reconciliation = { kind, at: new Date(now()).toISOString() };
      e.version += 1;
      logAudit(e, "reconciliation_required", actorId, m.id);
      fail("PROVIDER_UNKNOWN", `${kind} outcome unknown; reconciliation required, state not guessed`, 502);
    }
    if (reply?.status === "declined") {
      fail("PROVIDER_DECLINED", `provider declined the ${kind}; state unchanged`, 402);
    }
    return validateProviderReply(e, m, reply, kind === "release" ? "released" : "refunded", amountMinor);
  }

  function moneyAmount(m, amountMinor) {
    const rem = remaining(m);
    if (rem <= 0) fail("NOT_FUNDED", "no provider-confirmed held money remains", 409);
    const amount = amountMinor === undefined ? rem : minor(amountMinor, "amountMinor");
    if (amount > rem) fail("AMOUNT_EXCEEDS_HELD", "amount exceeds remaining held money", 422);
    return amount;
  }

  async function releaseMilestone(input = {}) {
    rejectUnknown(input, new Set(["tenantId", "actorId", "actorRole", "escrowId", "milestoneId",
      "amountMinor", "expectedVersion", "consent", "idempotencyKey"]));
    const tenantId = reqId(input.tenantId, "tenantId");
    const actorId = reqId(input.actorId, "actorId");
    const e = participant(tenantId, actorId, reqId(input.escrowId, "escrowId"), input.actorRole);
    const m = getMilestone(e, reqId(input.milestoneId, "milestoneId"));
    const isBuyer = actorId === e.buyerId;
    const isFreelancer = actorId === e.freelancerId;
    if (!isBuyer && !isFreelancer) fail("FORBIDDEN", "only the buyer, or the freelancer under contract auto-release terms, can release", 403);
    if (input.consent !== true) fail("CONSENT_REQUIRED", "explicit release consent is required", 422);
    const fingerprint = `release:${input.amountMinor ?? "all"}`;
    const idem = idemLookup(tenantId, actorId, e, m, "release", input.idempotencyKey, fingerprint);
    if (idem?.result) return idem.result;
    if (!flags.release) fail("MODULE_DISABLED", "escrow release is disabled", 503);
    checkVersion(e, input.expectedVersion);
    requireProvider(e, actorId, m);
    return withLock(e, m, async () => {
      if (m.dispute) fail("DISPUTE_FROZEN", "release is frozen during a dispute", 409);
      if (m.reconciliation || m.fundingUnknown) fail("INVALID_STATE", "milestone needs reconciliation first", 409);
      const amount = moneyAmount(m, input.amountMinor);
      if (isBuyer) {
        // Buyer release is itself the approval for this amount, but work
        // must have been delivered first — no release of undelivered work.
        if (!["delivered", "approved"].includes(m.workflow)) {
          fail("INVALID_STATE", "milestone must be delivered before buyer release", 409);
        }
      } else {
        // Freelancer-triggered release exists only under the contract's own
        // auto-release terms, never by assumption.
        const terms = e.releaseTerms;
        const eligible = terms.mode === "auto_after_delivery"
          && m.workflow === "delivered"
          && m.deliveredAtMs !== null
          && now() - m.deliveredAtMs >= terms.autoReleaseWindowMs;
        if (!eligible) {
          fail("FORBIDDEN", "freelancer release needs the contract auto-release condition to be met", 403);
        }
      }
      rateCheck(tenantId, actorId);
      const key = `escrow-release:${e.id}:${m.id}:${m.releasedMinor}:${amount}`;
      const providerRef = await providerLeg(e, m, actorId, "release", amount, key);
      if (isBuyer && m.workflow === "delivered") m.workflow = "approved";
      applyRelease(e, m, amount, providerRef, actorId);
      const result = escrowView(e, actorId, input.actorRole);
      idemStore(idem?.scoped, fingerprint, result);
      return result;
    });
  }

  async function consentRefund(input = {}) {
    rejectUnknown(input, new Set(["tenantId", "actorId", "actorRole", "escrowId", "milestoneId", "consent"]));
    const actorId = reqId(input.actorId, "actorId");
    const e = participant(reqId(input.tenantId, "tenantId"), actorId,
      reqId(input.escrowId, "escrowId"), input.actorRole);
    const m = getMilestone(e, reqId(input.milestoneId, "milestoneId"));
    if (actorId !== e.buyerId && actorId !== e.freelancerId) fail("FORBIDDEN", "only a party can consent to a refund", 403);
    if (input.consent !== true) fail("CONSENT_REQUIRED", "explicit refund consent is required", 422);
    if (remaining(m) <= 0) fail("NOT_FUNDED", "no held money to refund", 409);
    if (!m.refundConsents.includes(actorId)) m.refundConsents.push(actorId);
    e.version += 1;
    logAudit(e, "refund_consent", actorId, m.id);
    notify(e, actorId === e.buyerId ? e.freelancerId : e.buyerId, "escrow_refund_consent");
    return escrowView(e, actorId, input.actorRole);
  }

  async function refundMilestone(input = {}) {
    rejectUnknown(input, new Set(["tenantId", "actorId", "actorRole", "escrowId", "milestoneId",
      "amountMinor", "expectedVersion", "consent", "idempotencyKey"]));
    const tenantId = reqId(input.tenantId, "tenantId");
    const actorId = reqId(input.actorId, "actorId");
    const e = participant(tenantId, actorId, reqId(input.escrowId, "escrowId"), input.actorRole);
    const m = getMilestone(e, reqId(input.milestoneId, "milestoneId"));
    if (actorId !== e.buyerId) fail("FORBIDDEN", "only the buyer executes a refund; the freelancer consents", 403);
    if (input.consent !== true) fail("CONSENT_REQUIRED", "explicit refund consent is required", 422);
    const fingerprint = `refund:${input.amountMinor ?? "all"}`;
    const idem = idemLookup(tenantId, actorId, e, m, "refund", input.idempotencyKey, fingerprint);
    if (idem?.result) return idem.result;
    if (!flags.refund) fail("MODULE_DISABLED", "escrow refund is disabled", 503);
    checkVersion(e, input.expectedVersion);
    requireProvider(e, actorId, m);
    return withLock(e, m, async () => {
      if (m.dispute) fail("DISPUTE_FROZEN", "refund is frozen during a dispute", 409);
      if (m.reconciliation || m.fundingUnknown) fail("INVALID_STATE", "milestone needs reconciliation first", 409);
      const amount = moneyAmount(m, input.amountMinor);
      // Delivered work is not refunded unilaterally: freelancer consent (or
      // a dispute decision) is required once delivery has happened.
      if (["delivered", "approved"].includes(m.workflow) && !m.refundConsents.includes(e.freelancerId)) {
        fail("CONSENT_REQUIRED", "delivered work needs freelancer consent or a dispute decision to refund", 422);
      }
      rateCheck(tenantId, actorId);
      const key = `escrow-refund:${e.id}:${m.id}:${m.refundedMinor}:${amount}`;
      const providerRef = await providerLeg(e, m, actorId, "refund", amount, key);
      applyRefund(e, m, amount, providerRef, actorId);
      const result = escrowView(e, actorId, input.actorRole);
      idemStore(idem?.scoped, fingerprint, result);
      return result;
    });
  }

  // ---- dispute ---------------------------------------------------------------
  async function openDispute(input = {}) {
    rejectUnknown(input, new Set(["tenantId", "actorId", "actorRole", "escrowId",
      "milestoneId", "reasonCode", "evidenceRef", "expectedVersion"]));
    const actorId = reqId(input.actorId, "actorId");
    const e = participant(reqId(input.tenantId, "tenantId"), actorId,
      reqId(input.escrowId, "escrowId"), input.actorRole);
    const m = getMilestone(e, reqId(input.milestoneId, "milestoneId"));
    if (actorId !== e.buyerId && actorId !== e.freelancerId) fail("FORBIDDEN", "only a party can open a dispute", 403);
    if (!DISPUTE_REASONS.has(input.reasonCode)) fail("VALIDATION", "unknown dispute reasonCode", 422);
    const evidenceRef = opaqueRef(input.evidenceRef, "evidenceRef");
    checkVersion(e, input.expectedVersion);
    if (locks.has(`${e.id}|${m.id}`)) fail("ACTION_IN_PROGRESS", "a money action is in progress on this milestone", 409);
    if (m.dispute) fail("INVALID_STATE", "a dispute is already open", 409);
    if (remaining(m) <= 0) fail("NOT_FUNDED", "a dispute needs provider-confirmed held money", 409);
    m.dispute = {
      reasonCode: input.reasonCode, evidenceRef, openedBy: actorId,
      openedAt: new Date(now()).toISOString(), resolution: null,
    };
    e.version += 1;
    logAudit(e, "dispute_opened", actorId, m.id);
    notify(e, actorId === e.buyerId ? e.freelancerId : e.buyerId, "escrow_dispute_opened");
    return escrowView(e, actorId, input.actorRole);
  }

  async function proposeDisputeResolution(input = {}) {
    rejectUnknown(input, new Set(["tenantId", "actorId", "actorRole", "escrowId", "milestoneId",
      "releaseMinor", "refundMinor", "evidenceRef", "consent"]));
    const actorId = reqId(input.actorId, "actorId");
    const e = participant(reqId(input.tenantId, "tenantId"), actorId,
      reqId(input.escrowId, "escrowId"), input.actorRole);
    const m = getMilestone(e, reqId(input.milestoneId, "milestoneId"));
    if (input.actorRole !== "ops") fail("FORBIDDEN", "only operations can propose a dispute split", 403);
    if (actorId === e.buyerId || actorId === e.freelancerId) fail("FORBIDDEN", "a party cannot decide their own dispute", 403);
    if (input.consent !== true) fail("CONSENT_REQUIRED", "explicit consent is required", 422);
    const evidenceRef = opaqueRef(input.evidenceRef, "evidenceRef");
    if (!evidenceRef) fail("VALIDATION", "a dispute decision needs an evidence reference", 422);
    if (!m.dispute) fail("INVALID_STATE", "no open dispute on this milestone", 409);
    if (m.reconciliation || m.fundingUnknown) fail("INVALID_STATE", "milestone needs reconciliation first", 409);
    if (m.dispute.resolution) fail("INVALID_STATE", "a resolution is already proposed", 409);
    const releaseMinor = minor(input.releaseMinor, "releaseMinor", { allowZero: true });
    const refundMinor = minor(input.refundMinor, "refundMinor", { allowZero: true });
    if (releaseMinor + refundMinor !== remaining(m)) {
      fail("VALIDATION", "dispute split must account for exactly the remaining held money", 422);
    }
    m.dispute.resolution = { releaseMinor, refundMinor, evidenceRef, proposedBy: actorId };
    e.version += 1;
    logAudit(e, "dispute_resolution_proposed", actorId, m.id);
    return escrowView(e, actorId, input.actorRole);
  }

  async function approveDisputeResolution(input = {}) {
    rejectUnknown(input, new Set(["tenantId", "actorId", "actorRole", "escrowId", "milestoneId", "consent"]));
    const actorId = reqId(input.actorId, "actorId");
    const e = participant(reqId(input.tenantId, "tenantId"), actorId,
      reqId(input.escrowId, "escrowId"), input.actorRole);
    const m = getMilestone(e, reqId(input.milestoneId, "milestoneId"));
    if (input.actorRole !== "ops") fail("FORBIDDEN", "only operations can approve a dispute split", 403);
    if (input.consent !== true) fail("CONSENT_REQUIRED", "explicit consent is required", 422);
    if (!m.dispute?.resolution) fail("INVALID_STATE", "no proposed dispute resolution", 409);
    // Four eyes: proposer, approver and the two parties are all distinct.
    if (actorId === m.dispute.resolution.proposedBy || actorId === e.buyerId || actorId === e.freelancerId) {
      fail("SECOND_APPROVER_REQUIRED", "dispute approval needs a second, distinct operations approver", 403);
    }
    if (m.reconciliation || m.fundingUnknown) fail("INVALID_STATE", "milestone needs reconciliation first", 409);
    requireProvider(e, actorId, m);
    return withLock(e, m, async () => {
      const { releaseMinor, refundMinor } = m.dispute.resolution;
      if (releaseMinor + refundMinor !== remaining(m)) {
        fail("INVALID_STATE", "held money changed since the resolution was proposed", 409);
      }
      rateCheck(e.tenantId, actorId);
      // Each leg is provider-confirmed before it is recorded. If a later leg
      // fails, the confirmed leg stands in the ledger and the milestone goes
      // to reconciliation — never a claimed full resolution.
      try {
        if (releaseMinor > 0) {
          const ref = await providerLeg(e, m, actorId, "release", releaseMinor,
            `escrow-dispute-release:${e.id}:${m.id}:${m.releasedMinor}:${releaseMinor}`);
          applyRelease(e, m, releaseMinor, ref, actorId, "dispute_release");
        }
        if (refundMinor > 0) {
          const ref = await providerLeg(e, m, actorId, "refund", refundMinor,
            `escrow-dispute-refund:${e.id}:${m.id}:${m.refundedMinor}:${refundMinor}`);
          applyRefund(e, m, refundMinor, ref, actorId, "dispute_refund");
        }
      } catch (err) {
        if (remaining(m) === 0) m.dispute = null;
        else if (m.dispute) m.dispute.resolution = null; // re-propose for the remainder
        throw err;
      }
      m.dispute = null;
      e.version += 1;
      logAudit(e, "dispute_resolved", actorId, m.id);
      notify(e, e.buyerId, "escrow_dispute_resolved");
      notify(e, e.freelancerId, "escrow_dispute_resolved");
      return escrowView(e, actorId, input.actorRole);
    });
  }

  // ---- milestone split amendment (both parties, before any funding) --------
  async function proposeSplit(input = {}) {
    rejectUnknown(input, new Set(["tenantId", "actorId", "actorRole", "escrowId", "amountsMinor"]));
    const actorId = reqId(input.actorId, "actorId");
    const e = participant(reqId(input.tenantId, "tenantId"), actorId,
      reqId(input.escrowId, "escrowId"), input.actorRole);
    if (actorId !== e.buyerId && actorId !== e.freelancerId) fail("FORBIDDEN", "only a party can propose a split change", 403);
    if (e.cancelled || e.milestones.some((m) => m.fundedMinor > 0 || m.dispute || m.fundingUnknown)) {
      fail("INVALID_STATE", "milestone split cannot change once money is held or disputed", 409);
    }
    if (e.pendingSplit) fail("INVALID_STATE", "a split change is already pending", 409);
    if (!Array.isArray(input.amountsMinor) || input.amountsMinor.length !== e.milestones.length) {
      fail("VALIDATION", "amountsMinor must match the milestone count", 422);
    }
    const amounts = input.amountsMinor.map((a, i) => minor(a, `amountsMinor[${i}]`));
    if (amounts.reduce((a, b) => a + b, 0) !== e.totalMinor) {
      fail("VALIDATION", "split amounts must sum exactly to the contract total", 422);
    }
    e.pendingSplit = { amountsMinor: amounts, proposedBy: actorId };
    e.version += 1;
    logAudit(e, "split_proposed", actorId);
    notify(e, actorId === e.buyerId ? e.freelancerId : e.buyerId, "escrow_split_proposed");
    return escrowView(e, actorId, input.actorRole);
  }

  async function respondSplit(input = {}) {
    rejectUnknown(input, new Set(["tenantId", "actorId", "actorRole", "escrowId", "accept", "consent"]));
    const actorId = reqId(input.actorId, "actorId");
    const e = participant(reqId(input.tenantId, "tenantId"), actorId,
      reqId(input.escrowId, "escrowId"), input.actorRole);
    if (!e.pendingSplit) fail("INVALID_STATE", "no pending split change", 409);
    if (actorId === e.pendingSplit.proposedBy) fail("FORBIDDEN", "the proposer cannot approve their own split change", 403);
    if (actorId !== e.buyerId && actorId !== e.freelancerId) fail("FORBIDDEN", "only the other party can respond", 403);
    if (typeof input.accept !== "boolean") fail("VALIDATION", "accept must be a boolean");
    if (input.accept && input.consent !== true) fail("CONSENT_REQUIRED", "explicit consent is required", 422);
    if (e.milestones.some((m) => m.fundedMinor > 0)) {
      e.pendingSplit = null;
      fail("INVALID_STATE", "milestone split cannot change once money is held", 409);
    }
    if (input.accept) {
      e.milestones.forEach((m, i) => { m.amountMinor = e.pendingSplit.amountsMinor[i]; });
      logAudit(e, "split_applied", actorId);
    } else {
      logAudit(e, "split_rejected", actorId);
    }
    e.pendingSplit = null;
    e.version += 1;
    return escrowView(e, actorId, input.actorRole);
  }

  async function cancelEscrow(input = {}) {
    rejectUnknown(input, new Set(["tenantId", "actorId", "actorRole", "escrowId", "consent"]));
    const actorId = reqId(input.actorId, "actorId");
    const e = participant(reqId(input.tenantId, "tenantId"), actorId,
      reqId(input.escrowId, "escrowId"), input.actorRole);
    if (actorId !== e.buyerId) fail("FORBIDDEN", "only the buyer can cancel an unfunded escrow", 403);
    if (input.consent !== true) fail("CONSENT_REQUIRED", "explicit consent is required", 422);
    if (e.cancelled) fail("INVALID_STATE", "escrow is already cancelled", 409);
    if (e.milestones.some((m) => m.fundedMinor > 0 || m.fundingUnknown || m.dispute)) {
      fail("INVALID_STATE", "funded escrow exits through refund or dispute, not cancellation", 409);
    }
    e.cancelled = true;
    e.pendingSplit = null;
    e.version += 1;
    logAudit(e, "cancelled", actorId);
    notify(e, e.freelancerId, "escrow_cancelled");
    return escrowView(e, actorId, input.actorRole);
  }

  // ---- provider sync / reconciliation ---------------------------------------
  function applyReversal(e, m, actorId) {
    const rem = remaining(m);
    const feeRemaining = m.feePrepaidMinor - m.feePrepaidSettledMinor;
    if (rem > 0 || feeRemaining > 0) {
      postLedger(e, m, "funding_reversal", m.providerRef, [
        { account: "escrow_liability", debitMinor: rem },
        { account: "escrow_fee_prepaid", debitMinor: feeRemaining },
        { account: "buyer_funding_clearing", creditMinor: rem + feeRemaining },
      ]);
      m.feePrepaidSettledMinor = m.feePrepaidMinor;
      // The provider took the remaining held money back: it is no longer
      // held, released or refundable here.
      m.fundedMinor -= rem;
    }
    m.fundingReversed = true;
    m.fundingUnknown = false;
    m.reconciliation = null;
    m.pendingAction = null;
    e.version += 1;
    logAudit(e, "funding_reversed", actorId, m.id);
    notify(e, e.buyerId, "escrow_funding_reversed");
    notify(e, e.freelancerId, "escrow_funding_reversed");
  }

  async function syncStatus(input = {}) {
    rejectUnknown(input, new Set(["tenantId", "actorId", "actorRole", "escrowId"]));
    const tenantId = reqId(input.tenantId, "tenantId");
    const actorId = reqId(input.actorId, "actorId");
    const e = participant(tenantId, actorId, reqId(input.escrowId, "escrowId"), input.actorRole);
    if (!providerBound()) {
      // Honest read: unbound means not_connected, never held/released.
      return escrowView(e, actorId, input.actorRole);
    }
    // Contract-claimed hold: verify once through the provider before any
    // milestone reads held. Amount must cover total (+ buyer-paid fee).
    if (e.claimedProviderRef && e.milestones.every((m) => m.fundedMinor === 0 && !m.fundingUnknown)) {
      const feeTotal = e.feePayer === "buyer" ? feeForCumulative(e, e.totalMinor) : 0;
      const requiredMinor = e.totalMinor + feeTotal;
      let reply;
      try {
        reply = await providerPort.getStatus({
          tenantId, escrowId: e.id, contractId: e.contractId,
          providerRef: e.claimedProviderRef, currency: e.currency,
        });
      } catch {
        fail("PROVIDER_UNKNOWN", "provider status unknown; claimed hold is not shown as held", 502);
      }
      if (reply?.status === "not_found" || reply?.status === "declined") {
        fail("PROVIDER_MISMATCH", "provider does not confirm the contract-claimed hold", 502);
      }
      const first = e.milestones[0];
      const providerRef = validateProviderReply(e, first, reply, "held", requiredMinor);
      if (reply.providerRef !== e.claimedProviderRef) {
        first.reconciliation = { kind: "held", at: new Date(now()).toISOString() };
        fail("PROVIDER_MISMATCH", "provider reference does not match the contract claim", 502);
      }
      for (const m of e.milestones) applyFunding(e, m, providerRef, actorId, "funding_verified");
      e.claimedProviderRef = null;
      e.claimedAllocated = true;
      logAudit(e, "reconciled", actorId);
      return escrowView(e, actorId, input.actorRole);
    }
    for (const m of e.milestones) {
      if (e.cancelled) continue;
      if (m.fundedMinor === 0 && !m.fundingUnknown && !m.reconciliation) continue;
      if (m.fundedMinor > 0 && remaining(m) === 0 && !m.reconciliation) continue;
      if (locks.has(`${e.id}|${m.id}`)) continue;
      let reply;
      try {
        reply = await providerPort.getStatus({
          tenantId, escrowId: e.id, contractId: e.contractId, milestoneId: m.id,
          providerRef: m.providerRef, currency: e.currency,
          idempotencyKey: `escrow-fund:${e.id}:${m.id}`,
        });
      } catch {
        fail("PROVIDER_UNKNOWN", "provider status unknown; local state left unchanged", 502);
      }
      if (!reply || typeof reply.status !== "string"
        || (reply.tenantId !== undefined && reply.tenantId !== tenantId)
        || (reply.contractId !== undefined && reply.contractId !== e.contractId)
        || (reply.milestoneId !== undefined && reply.milestoneId !== m.id)
        || (reply.currency !== undefined && reply.currency !== e.currency)) {
        fail("PROVIDER_MISMATCH", "provider status reply is malformed or for another escrow", 502);
      }
      if (reply.status === "reversed" || reply.status === "chargeback") {
        if (remaining(m) > 0 || m.fundingUnknown) applyReversal(e, m, actorId);
        continue;
      }
      if (m.fundingUnknown) {
        if (reply.status === "not_found") {
          m.fundingUnknown = false;
          e.version += 1;
          logAudit(e, "reconciled", actorId, m.id);
          continue;
        }
        const feePrepaid = e.feePayer === "buyer" ? milestoneFeeShare(e, m) : 0;
        const providerRef = validateProviderReply(e, m, reply, "held", m.amountMinor + feePrepaid);
        applyFunding(e, m, providerRef, actorId, "funding_reconciled");
        continue;
      }
      if (m.reconciliation && m.pendingAction) {
        const { kind, amountMinor } = m.pendingAction;
        const settled = kind === "release" ? reply.releasedMinor : reply.refundedMinor;
        const localSettled = kind === "release" ? m.releasedMinor : m.refundedMinor;
        if (Number.isSafeInteger(settled) && settled === localSettled + amountMinor
          && typeof reply.providerRef === "string" && reply.providerRef) {
          m.reconciliation = null;
          m.pendingAction = null;
          if (kind === "release") applyRelease(e, m, amountMinor, reply.providerRef, actorId, "release_reconciled");
          else applyRefund(e, m, amountMinor, reply.providerRef, actorId, "refund_reconciled");
          if (remaining(m) === 0) m.dispute = null;
          else if (m.dispute) m.dispute.resolution = null;
          logAudit(e, "reconciled", actorId, m.id);
          continue;
        }
        if (Number.isSafeInteger(reply.heldMinor) && reply.heldMinor === remaining(m)
          && settled === localSettled) {
          // Provider still holds the full remainder: the unknown leg did
          // not settle, so the freeze lifts without inventing an outcome.
          m.reconciliation = null;
          m.pendingAction = null;
          e.version += 1;
          logAudit(e, "reconciled", actorId, m.id);
          continue;
        }
        fail("PROVIDER_MISMATCH", "provider status does not resolve the unknown leg", 502);
      }
      // Steady state: provider must still agree money is held, unless the
      // milestone is fully settled locally.
      if (remaining(m) > 0 && (reply.status !== "held"
        || (Number.isSafeInteger(reply.heldMinor) && !e.claimedAllocated
          && reply.heldMinor !== remaining(m)))) {
        m.reconciliation = { kind: reply.status, at: new Date(now()).toISOString() };
        logAudit(e, "reconciliation_required", actorId, m.id);
        fail("PROVIDER_MISMATCH", "provider no longer reports this milestone as held", 502);
      }
    }
    return escrowView(e, actorId, input.actorRole);
  }

  // ---- audit / ledger / notifications ---------------------------------------
  function auditFor({ tenantId, actorId, actorRole, escrowId } = {}) {
    const e = participant(reqId(tenantId, "tenantId"), reqId(actorId, "actorId"),
      reqId(escrowId, "escrowId"), actorRole);
    return clone(audit.filter((a) => a.tenantId === e.tenantId && a.escrowId === e.id));
  }
  function ledgerFor({ tenantId, actorId, actorRole, escrowId } = {}) {
    const e = participant(reqId(tenantId, "tenantId"), reqId(actorId, "actorId"),
      reqId(escrowId, "escrowId"), actorRole);
    const entries = clone(ledger.filter((l) => l.tenantId === e.tenantId && l.escrowId === e.id));
    const debitMinor = entries.reduce((a, l) => a + l.debitMinor, 0);
    const creditMinor = entries.reduce((a, l) => a + l.creditMinor, 0);
    return { escrowId: e.id, currency: e.currency, entries, debitMinor, creditMinor, balanced: debitMinor === creditMinor };
  }
  function notificationsFor({ tenantId, recipientId } = {}) {
    tenantId = reqId(tenantId, "tenantId"); recipientId = reqId(recipientId, "recipientId");
    return clone(outbox.filter((n) => n.tenantId === tenantId && n.recipientId === recipientId));
  }
  function setEnabled(next = {}) {
    for (const k of ["funding", "release", "refund", "creation"]) {
      if (next[k] !== undefined) flags[k] = next[k] === true;
    }
    return { ...flags };
  }

  return {
    createEscrow, getEscrowView, listForActor, opsOverview,
    fundMilestone, deliverMilestone, approveMilestone,
    releaseMilestone, consentRefund, refundMilestone,
    openDispute, proposeDisputeResolution, approveDisputeResolution,
    proposeSplit, respondSplit, cancelEscrow, syncStatus,
    auditFor, ledgerFor, notificationsFor, setEnabled,
  };
}
