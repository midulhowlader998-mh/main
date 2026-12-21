// Refund flow (steps 401-405): buyer request -> seller/ops decision ->
// provider execution -> entitlement revocation, one ledger-backed journey
// for digital goods only (course/book/subscription/digital service).
// Existing payments/shop code is untouched; this module is disjoint.
//
// Honesty (customers 0, revenue 0, pilot 0): money moves ONLY through the
// host-bound providerPort. Unbound provider/ledger => status stays
// `approved` with executionState `blocked_*`; nothing is ever called
// refunded/completed without a provider result whose amount+currency
// match. Provider `pending` stays `provider_pending`; a partial provider
// result leaves the remainder open (`partially_completed`), never
// silently completed. Entitlement revocation runs only after provider
// completion; if that port is unbound/fails the state says so
// (`completed_revocation_blocked`) and can be retried.
//
// Four-eyes: an approval needs a second, distinct approver when the
// amount reaches `fourEyesThresholdMinor` OR when ops (not the seller of
// the product) approves. The buyer can never decide; the executor must
// differ from every approver. Amounts are integer minor units and can
// never exceed paid minus already-refunded (also a DB CHECK in the
// migration). Ledger reversal (creator share + platform fee as separate
// debit lines, buyer payable as credit, debits == credits) is posted
// through ledgerPort BEFORE the provider is called; no ledger, no money.
//
// Tenant isolation: every lookup is tenant-scoped; another tenant's id,
// or a non-party's id, answers NOT_FOUND (existence/evidence not leaked).
// Actor/tenant come from the host session argument only.
import { randomUUID } from "node:crypto";
import { fail } from "./errors.js";

export const REFUND_STATUSES = Object.freeze([
  "submitted", "under_review", "info_requested", "approved", "rejected",
  "provider_pending", "partially_completed", "completed",
  "completed_revocation_blocked", "failed",
]);
export const REASON_CODES = Object.freeze([
  "not_as_described", "access_not_delivered", "duplicate_purchase",
  "technical_failure", "policy_goodwill", "other",
]);
const OPEN = ["submitted", "under_review", "info_requested", "approved",
  "provider_pending", "partially_completed", "completed_revocation_blocked"];
const clone = (v) => structuredClone(v);
function reqStr(v, f, { min = 1, max = 200 } = {}) {
  if (typeof v !== "string") fail("VALIDATION", `${f} is required`);
  const s = v.trim();
  if (s.length < min || s.length > max) fail("VALIDATION", `${f} must be ${min}-${max} characters`);
  return s;
}
function actorOf(actor) {
  if (!actor || typeof actor.tenantId !== "string" || !actor.tenantId ||
      typeof actor.accountId !== "string" || !actor.accountId)
    fail("ACTOR_REQUIRED", "tenantId and accountId from the host session are required");
  return actor;
}
function minorOf(v, f) {
  if (!Number.isSafeInteger(v) || v <= 0) fail("VALIDATION", `${f} must be a positive integer (minor units)`);
  return v;
}

export class RefundFlowService {
  constructor({
    now = () => new Date().toISOString(),
    idGen = (p) => `${p}_${randomUUID()}`,
    can = () => false,            // host RBAC; default deny
    orderPort = null,             // { getOrder({tenantId, orderId}) -> order snapshot | null }
    providerPort = null,          // { refund({refund, paymentRef, amountMinor, currency, idempotencyKey}) }
    ledgerPort = null,            // { postReversal({refund, entries, idempotencyKey}) -> {entryIds} }
    entitlementPort = null,       // { revoke({refund, entitlementIds}) -> {revokedIds} }
    fourEyesThresholdMinor = 100000,
  } = {}) {
    if (!Number.isSafeInteger(fourEyesThresholdMinor) || fourEyesThresholdMinor < 1)
      fail("VALIDATION", "fourEyesThresholdMinor must be a positive integer");
    this.now = now; this.idGen = idGen; this.can = can;
    this.orderPort = orderPort; this.providerPort = providerPort;
    this.ledgerPort = ledgerPort; this.entitlementPort = entitlementPort;
    this.fourEyesThresholdMinor = fourEyesThresholdMinor;
    this.refunds = new Map(); this.audit = []; this.keys = new Map();
  }

  #audit(actor, action, entityId, detail = {}) {
    this.audit.push({ id: this.idGen("audit"), tenantId: actor.tenantId,
      actorId: actor.accountId, action, entityId, detail, at: this.now() });
  }
  listAudit(actor) {
    actorOf(actor);
    if (!this.can(actor.accountId, "shop.refund.audit.read")) fail("FORBIDDEN", "shop.refund.audit.read");
    return clone(this.audit.filter((a) => a.tenantId === actor.tenantId));
  }
  #isOps(actor) { return this.can(actor.accountId, "shop.refund.ops"); }
  #get(actor, refundId, { executor = false } = {}) {
    const r = this.refunds.get(refundId);
    if (!r || r.tenantId !== actor.tenantId) fail("NOT_FOUND", "refund");
    const party = actor.accountId === r.buyerId || actor.accountId === r.sellerId;
    const mayExecute = executor && this.can(actor.accountId, "shop.refund.execute");
    if (!party && !this.#isOps(actor) && !mayExecute) fail("NOT_FOUND", "refund");
    return r;
  }
  #event(r, actor, type, detail = {}) {
    r.events.push({ id: this.idGen("event"), type, actorId: actor.accountId,
      detail, at: this.now() }); // append-only; never edited or removed
  }
  #view(r, actor) {
    const v = clone(r);
    // Payment reference and evidence bodies are party/ops-only detail;
    // the buyer never sees the seller's evidence text and vice versa.
    if (actor.accountId === r.buyerId)
      v.evidence = v.evidence.filter((e) => e.addedBy === r.buyerId || e.shared);
    if (actor.accountId === r.sellerId)
      v.evidence = v.evidence.filter((e) => e.addedBy === r.sellerId || e.shared);
    return v;
  }

  async createRefund(actor, { orderId, amountMinor, reasonCode, note = null,
      evidenceRefs = [], idempotencyKey = null } = {}) {
    actorOf(actor);
    orderId = reqStr(orderId, "orderId", { max: 128 });
    amountMinor = minorOf(amountMinor, "amountMinor");
    if (!REASON_CODES.includes(reasonCode)) fail("REASON_REQUIRED", "valid reasonCode");
    if (!Array.isArray(evidenceRefs) || evidenceRefs.length > 10)
      fail("VALIDATION", "evidenceRefs must be an array of at most 10 opaque references");
    const fingerprint = JSON.stringify({ orderId, amountMinor, reasonCode });
    if (idempotencyKey) {
      const k = `${actor.tenantId}:${actor.accountId}:${reqStr(idempotencyKey, "idempotencyKey", { max: 128 })}`;
      const prior = this.keys.get(k);
      if (prior) {
        if (prior.fingerprint !== fingerprint) fail("IDEMPOTENCY_CONFLICT", "create");
        return this.#view(this.#get(actor, prior.refundId), actor);
      }
      var keySlot = k;
    }
    if (!this.orderPort) fail("ORDER_NOT_REFUNDABLE", "order source is not connected");
    const order = await this.orderPort.getOrder({ tenantId: actor.tenantId, orderId });
    // Another buyer's order reads as not found: ownership is not leaked.
    if (!order || order.tenantId !== actor.tenantId || order.buyerId !== actor.accountId)
      fail("NOT_FOUND", "order");
    if (order.status !== "completed" || !order.paymentRef || !order.policyVersion)
      fail("ORDER_NOT_REFUNDABLE", "completed order, payment record and policy version are required");
    if (order.policyEligible === false) fail("POLICY_EXPIRED", order.policyVersion);
    if (!Number.isSafeInteger(order.paidMinor) || order.paidMinor <= 0 ||
        !/^[A-Z]{3}$/.test(order.currency ?? ""))
      fail("ORDER_NOT_REFUNDABLE", "paid amount/currency missing from order record");
    const already = [...this.refunds.values()]
      .filter((r) => r.tenantId === actor.tenantId && r.orderId === orderId &&
        ["completed", "completed_revocation_blocked", "partially_completed"].includes(r.status))
      .reduce((n, r) => n + r.refundedMinor, 0);
    // Subscription mid-period: the used portion is not refundable when
    // the order record reports it (policy-version snapshot decides).
    const usedMinor = Number.isSafeInteger(order.usedMinor) ? order.usedMinor : 0;
    const ceiling = order.paidMinor - already - usedMinor;
    if (amountMinor > ceiling) fail("AMOUNT_EXCEEDS_PAID", `ceiling ${Math.max(ceiling, 0)}`);
    const open = [...this.refunds.values()].find((r) =>
      r.tenantId === actor.tenantId && r.orderId === orderId && OPEN.includes(r.status));
    if (open) fail("DUPLICATE_REFUND", open.id);
    const rejectedBefore = [...this.refunds.values()].some((r) =>
      r.tenantId === actor.tenantId && r.orderId === orderId && r.status === "rejected");
    if (rejectedBefore && evidenceRefs.length === 0)
      fail("VALIDATION", "re-applying after rejection requires new evidence");
    const r = {
      id: this.idGen("refund"), tenantId: actor.tenantId, orderId,
      buyerId: actor.accountId, sellerId: order.sellerId,
      amountMinor, refundedMinor: 0, currency: order.currency,
      paidMinor: order.paidMinor, paymentRef: order.paymentRef,
      policyVersion: order.policyVersion, reasonCode,
      note: note ? reqStr(note, "note", { max: 1000 }) : null,
      entitlementIds: Array.isArray(order.entitlementIds) ? [...order.entitlementIds] : [],
      creatorMinor: Number.isSafeInteger(order.creatorMinor) ? order.creatorMinor : order.paidMinor,
      platformFeeMinor: Number.isSafeInteger(order.platformFeeMinor) ? order.platformFeeMinor : 0,
      status: "submitted", executionState: "not_started",
      approvals: [], decision: null, revokeEntitlementIds: null,
      providerRef: null, ledgerEntryIds: [], revocationState: "not_started",
      evidence: evidenceRefs.map((ref) => ({ id: this.idGen("evidence"),
        ref: reqStr(ref, "evidenceRef", { max: 256 }), addedBy: actor.accountId, shared: true })),
      events: [], createdAt: this.now(), updatedAt: this.now(),
    };
    this.#event(r, actor, "submitted", { reasonCode, policyVersion: r.policyVersion });
    this.refunds.set(r.id, r);
    if (keySlot) this.keys.set(keySlot, { fingerprint, refundId: r.id });
    this.#audit(actor, "refund.submitted", r.id, { orderId, amountMinor });
    return this.#view(r, actor);
  }

  getRefund(actor, { refundId } = {}) {
    actorOf(actor);
    return this.#view(this.#get(actor, reqStr(refundId, "refundId", { max: 128 })), actor);
  }
  listRefunds(actor, { scope = "mine" } = {}) {
    actorOf(actor);
    let rows = [...this.refunds.values()].filter((r) => r.tenantId === actor.tenantId);
    if (scope === "mine") rows = rows.filter((r) => r.buyerId === actor.accountId);
    else if (scope === "seller") rows = rows.filter((r) => r.sellerId === actor.accountId);
    else if (scope === "ops") {
      if (!this.#isOps(actor)) fail("FORBIDDEN", "shop.refund.ops");
    } else fail("VALIDATION", "scope must be mine, seller or ops");
    return { total: rows.length, refunds: rows.map((r) => this.#view(r, actor)) };
  }

  addEvidence(actor, { refundId, ref, shared = true } = {}) {
    actorOf(actor);
    const r = this.#get(actor, reqStr(refundId, "refundId", { max: 128 }));
    if (!OPEN.includes(r.status) || r.status === "approved") fail("INVALID_STATE", r.status);
    const ev = { id: this.idGen("evidence"), ref: reqStr(ref, "ref", { max: 256 }),
      addedBy: actor.accountId, shared: shared === true };
    r.evidence.push(ev); r.updatedAt = this.now();
    this.#event(r, actor, "evidence_added", { evidenceId: ev.id });
    this.#audit(actor, "refund.evidence_added", r.id, { evidenceId: ev.id });
    return this.#view(r, actor);
  }

  requestInfo(actor, { refundId, reasonCode } = {}) {
    actorOf(actor);
    const r = this.#get(actor, reqStr(refundId, "refundId", { max: 128 }));
    this.#decider(actor, r);
    if (!["submitted", "under_review"].includes(r.status)) fail("INVALID_STATE", r.status);
    if (!REASON_CODES.includes(reasonCode)) fail("REASON_REQUIRED", "valid reasonCode");
    r.status = "info_requested"; r.updatedAt = this.now();
    this.#event(r, actor, "info_requested", { reasonCode });
    this.#audit(actor, "refund.info_requested", r.id, { reasonCode });
    return this.#view(r, actor);
  }
  respondInfo(actor, { refundId, note } = {}) {
    actorOf(actor);
    const r = this.#get(actor, reqStr(refundId, "refundId", { max: 128 }));
    if (actor.accountId !== r.buyerId) fail("FORBIDDEN", "only the buyer responds");
    if (r.status !== "info_requested") fail("INVALID_STATE", r.status);
    r.status = "under_review"; r.updatedAt = this.now();
    this.#event(r, actor, "info_provided", { note: reqStr(note, "note", { max: 1000 }) });
    this.#audit(actor, "refund.info_provided", r.id, {});
    return this.#view(r, actor);
  }

  // Seller decides only own product's refunds; ops decides any in tenant.
  #decider(actor, r) {
    if (actor.accountId === r.buyerId) fail("SELF_DECISION_FORBIDDEN", "buyer");
    if (actor.accountId === r.sellerId || this.#isOps(actor)) return;
    fail("NOT_FOUND", "refund");
  }

  decide(actor, { refundId, decision, reasonCode, revokeEntitlementIds = null } = {}) {
    actorOf(actor);
    const r = this.#get(actor, reqStr(refundId, "refundId", { max: 128 }));
    this.#decider(actor, r);
    if (!["approve", "reject"].includes(decision)) fail("VALIDATION", "decision must be approve or reject");
    if (!REASON_CODES.includes(reasonCode)) fail("REASON_REQUIRED", "valid reasonCode");
    if (!["submitted", "under_review", "info_requested"].includes(r.status))
      fail("INVALID_STATE", r.status);
    if (decision === "reject") {
      r.status = "rejected"; r.decision = { decision, reasonCode, by: actor.accountId };
      r.updatedAt = this.now();
      this.#event(r, actor, "rejected", { reasonCode });
      this.#audit(actor, "refund.rejected", r.id, { reasonCode });
      return this.#view(r, actor);
    }
    // Entitlement revocation rules, bound to the decision: a full refund
    // revokes every entitlement of the order; a partial refund must name
    // exactly which entitlements end (subset; the rest stay).
    const full = r.amountMinor === r.paidMinor;
    if (full) {
      if (revokeEntitlementIds !== null &&
          JSON.stringify([...revokeEntitlementIds].sort()) !== JSON.stringify([...r.entitlementIds].sort()))
        fail("REVOCATION_RULE", "a full refund revokes all entitlements of the order");
      r.revokeEntitlementIds = [...r.entitlementIds];
    } else {
      if (!Array.isArray(revokeEntitlementIds))
        fail("REVOCATION_RULE", "a partial refund must name the entitlements that end");
      for (const id of revokeEntitlementIds)
        if (!r.entitlementIds.includes(id)) fail("REVOCATION_RULE", `unknown entitlement ${id}`);
      r.revokeEntitlementIds = [...new Set(revokeEntitlementIds)];
    }
    if (r.approvals.some((a) => a.by === actor.accountId)) fail("SAME_APPROVER", actor.accountId);
    const opsApproval = actor.accountId !== r.sellerId;
    r.approvals.push({ by: actor.accountId, role: opsApproval ? "ops" : "seller", reasonCode });
    const needsSecond = r.amountMinor >= this.fourEyesThresholdMinor || opsApproval;
    this.#event(r, actor, "approval_recorded",
      { approvals: r.approvals.length, needsSecond });
    if (needsSecond && r.approvals.length < 2) {
      r.status = "under_review"; r.updatedAt = this.now();
      this.#audit(actor, "refund.approval_pending_second", r.id, {});
      return { ...this.#view(r, actor), secondApproverRequired: true };
    }
    r.status = "approved"; r.executionState = "awaiting_execution";
    r.decision = { decision, reasonCode, by: actor.accountId };
    r.updatedAt = this.now();
    this.#event(r, actor, "approved", { reasonCode, approvals: r.approvals.length });
    this.#audit(actor, "refund.approved", r.id, { approvals: r.approvals.length });
    return this.#view(r, actor);
  }

  #ledgerEntries(r) {
    // Proportional split of the approved amount; remainder to creator so
    // debits always equal the credit exactly (integer minor units).
    const feePart = r.paidMinor > 0
      ? Math.floor((r.amountMinor * r.platformFeeMinor) / r.paidMinor) : 0;
    const creatorPart = r.amountMinor - feePart;
    const entries = [
      { account: "creator_payable", debitMinor: creatorPart, creditMinor: 0, currency: r.currency },
      { account: "platform_fee_revenue", debitMinor: feePart, creditMinor: 0, currency: r.currency },
      { account: "buyer_refund_payable", debitMinor: 0, creditMinor: r.amountMinor, currency: r.currency },
    ].filter((e) => e.debitMinor > 0 || e.creditMinor > 0);
    const debits = entries.reduce((n, e) => n + e.debitMinor, 0);
    const credits = entries.reduce((n, e) => n + e.creditMinor, 0);
    if (debits !== credits) fail("VALIDATION", "ledger reversal does not balance");
    return entries;
  }

  async execute(actor, { refundId, idempotencyKey = null } = {}) {
    actorOf(actor);
    const r = this.#get(actor, reqStr(refundId, "refundId", { max: 128 }), { executor: true });
    if (!this.can(actor.accountId, "shop.refund.execute")) fail("FORBIDDEN", "shop.refund.execute");
    if (r.approvals.some((a) => a.by === actor.accountId))
      fail("EXECUTOR_MUST_DIFFER", actor.accountId);
    if (["completed", "completed_revocation_blocked"].includes(r.status))
      return this.#view(r, actor); // idempotent: never refund twice
    if (!["approved", "failed", "partially_completed", "provider_pending"].includes(r.status))
      fail("INVALID_STATE", r.status);
    const key = idempotencyKey ? reqStr(idempotencyKey, "idempotencyKey", { max: 128 })
      : `refund:${r.id}`;
    // Blocked honestly, never completed: no ledger or no provider.
    if (!this.ledgerPort) {
      r.executionState = "blocked_ledger_unbound"; r.updatedAt = this.now();
      this.#event(r, actor, "execution_blocked", { reason: "ledger_unbound" });
      this.#audit(actor, "refund.execution_blocked", r.id, { reason: "ledger_unbound" });
      return { ...this.#view(r, actor), blocked: "LEDGER_PORT_UNBOUND" };
    }
    if (!this.providerPort) {
      r.executionState = "blocked_provider_unbound"; r.updatedAt = this.now();
      this.#event(r, actor, "execution_blocked", { reason: "provider_unbound" });
      this.#audit(actor, "refund.execution_blocked", r.id, { reason: "provider_unbound" });
      return { ...this.#view(r, actor), blocked: "PROVIDER_PORT_UNBOUND" };
    }
    if (r.ledgerEntryIds.length === 0) {
      const posted = await this.ledgerPort.postReversal(
        { refund: clone(r), entries: this.#ledgerEntries(r), idempotencyKey: `${key}:ledger` });
      if (!posted || !Array.isArray(posted.entryIds) || posted.entryIds.length === 0)
        fail("LEDGER_PORT_UNBOUND", "ledger returned no entries");
      r.ledgerEntryIds = posted.entryIds;
      this.#event(r, actor, "ledger_reversal_posted", { entries: posted.entryIds.length });
    }
    const remaining = r.amountMinor - r.refundedMinor;
    let result;
    try {
      result = await this.providerPort.refund({ refund: clone(r),
        paymentRef: r.paymentRef, amountMinor: remaining, currency: r.currency,
        idempotencyKey: key });
    } catch {
      r.status = "failed"; r.executionState = "provider_error"; r.updatedAt = this.now();
      this.#event(r, actor, "provider_error", {});
      this.#audit(actor, "refund.provider_error", r.id, {});
      return this.#view(r, actor);
    }
    if (!result || result.currency !== r.currency ||
        !["completed", "pending", "failed", "partial"].includes(result.status))
      fail("PROVIDER_RESULT_MISMATCH", "status/currency");
    if (result.status === "pending") {
      r.status = "provider_pending"; r.executionState = "awaiting_provider";
      r.providerRef = result.providerRef ?? r.providerRef;
    } else if (result.status === "failed") {
      r.status = "failed"; r.executionState = "provider_failed";
    } else {
      const got = result.status === "completed" ? remaining : result.refundedMinor;
      if (!Number.isSafeInteger(got) || got <= 0 || got > remaining)
        fail("PROVIDER_RESULT_MISMATCH", "refundedMinor");
      if (result.status === "completed" && result.refundedMinor !== undefined &&
          result.refundedMinor !== remaining)
        fail("PROVIDER_RESULT_MISMATCH", "completed amount");
      r.refundedMinor += got;
      r.providerRef = result.providerRef ?? r.providerRef;
      if (r.refundedMinor < r.amountMinor) {
        // Remainder stays open and visible; not called completed.
        r.status = "partially_completed"; r.executionState = "remainder_open";
      } else {
        r.executionState = "provider_completed";
        await this.#revoke(actor, r);
      }
    }
    r.updatedAt = this.now();
    this.#event(r, actor, "provider_result",
      { status: r.status, refundedMinor: r.refundedMinor });
    this.#audit(actor, "refund.provider_result", r.id, { status: r.status });
    return this.#view(r, actor);
  }

  async #revoke(actor, r) {
    if (r.revokeEntitlementIds.length === 0) {
      r.revocationState = "none_required"; r.status = "completed"; return;
    }
    if (!this.entitlementPort) {
      r.revocationState = "blocked_entitlement_unbound";
      r.status = "completed_revocation_blocked"; return;
    }
    try {
      const out = await this.entitlementPort.revoke(
        { refund: clone(r), entitlementIds: [...r.revokeEntitlementIds] });
      const revoked = out?.revokedIds ?? [];
      if (JSON.stringify([...revoked].sort()) !==
          JSON.stringify([...r.revokeEntitlementIds].sort())) {
        r.revocationState = "revocation_incomplete";
        r.status = "completed_revocation_blocked"; return;
      }
      r.revocationState = "revoked"; r.status = "completed";
    } catch {
      r.revocationState = "revocation_failed";
      r.status = "completed_revocation_blocked";
    }
  }
  async retryRevocation(actor, { refundId } = {}) {
    actorOf(actor);
    const r = this.#get(actor, reqStr(refundId, "refundId", { max: 128 }), { executor: true });
    if (!this.can(actor.accountId, "shop.refund.execute")) fail("FORBIDDEN", "shop.refund.execute");
    if (r.status !== "completed_revocation_blocked") fail("INVALID_STATE", r.status);
    await this.#revoke(actor, r);
    r.updatedAt = this.now();
    this.#event(r, actor, "revocation_retried", { status: r.status });
    this.#audit(actor, "refund.revocation_retried", r.id, { status: r.status });
    return this.#view(r, actor);
  }
}
