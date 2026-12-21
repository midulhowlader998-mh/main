// Refunds (steps 121-125): controlled partial/full refund of a paid
// digital service. Ships NO provider and invents no endpoint: the host
// registers a real merchant adapter; without one an approved refund
// waits honestly in approved_awaiting_provider, never fake-completed.
// Paid amount/currency/payer come from the server-side invoice port;
// the server sums counting refunds so the total can never exceed the
// paid amount. A provider "succeeded" claim is never completed until
// server verification (fetchRefundStatus, or a host event whose
// signature the webhook topic already verified) echoes amount,
// currency, invoice reference and provider refund id exactly, and the
// ledger reversal + invoice effect + entitlement effect ports have
// all accepted, once, idempotently. Self-approval needs a second,
// different admin.
import { randomUUID } from "node:crypto";
import { fail } from "./errors.js";
import { findForbiddenField } from "../adapter/forbidden-fields.js";

export const REFUND_STATUSES = Object.freeze([
  "pending_approval", "pending_second_approval",
  "approved_awaiting_provider", "dispatching", "provider_pending",
  "awaiting_verification", "pending_verification", "settlement_pending",
  "completed", "rejected", "provider_rejected", "quarantined",
  "provider_error",
]);
// Statuses that hold money against the paid-amount ceiling. Rejected /
// provider-rejected free the ceiling; provider_error (unknown outcome)
// keeps holding it, because money may already have moved.
const COUNTING = ["pending_approval", "pending_second_approval",
  "approved_awaiting_provider", "dispatching", "provider_pending",
  "awaiting_verification", "pending_verification", "settlement_pending",
  "quarantined", "provider_error", "completed"];
const PROVIDER_STATUSES = ["pending", "succeeded", "failed", "rejected"];
const REQUESTER_ROLES = ["tenant_owner", "buyer", "platform_admin"];

function assertNoForbiddenFields(value) {
  const found = findForbiddenField(value);
  if (found)
    fail(found.kind === "card" ? "CARD_DATA_FORBIDDEN" : "SECRET_DATA_FORBIDDEN",
      { field: found.field });
}
const isId = (v) => typeof v === "string" && v.length >= 1 && v.length <= 200 && !/[\s\x00-\x1f]/.test(v);
const isMinor = (v) => Number.isSafeInteger(v) && v > 0;
const isCurrency = (v) => typeof v === "string" && /^[A-Z]{3}$/.test(v);
const isReason = (v) => typeof v === "string" && v.trim().length >= 1 && v.trim().length <= 500;

function assertActor(actor) {
  if (!actor?.tenantId || !actor?.accountId) fail("UNAUTHENTICATED");
  return actor;
}
function assertAdmin(actor) {
  assertActor(actor);
  if (actor.role !== "platform_admin") fail("FORBIDDEN");
}

export class RefundService {
  constructor({ invoicePort, ledgerPort = null, entitlementPort = null,
                now = () => Date.now(),
                requestRateLimit = { max: 10, windowMs: 60 * 1000 },
                idGen = () => randomUUID() } = {}) {
    if (!invoicePort?.getPaidInvoice) fail("VALIDATION_FAILED", { field: "invoicePort" });
    this.invoicePort = invoicePort;
    this.ledgerPort = ledgerPort;
    this.entitlementPort = entitlementPort;
    this.now = now;
    this.rateLimit = requestRateLimit;
    this.idGen = idGen;
    this.providers = new Map();    // id -> {id, adapter, currencies, enabled}
    this.refunds = new Map();      // refundId -> refund (reference store)
    this.byIdempotency = new Map(); // tenant|requester|key -> refundId
    this.events = [];              // append-only observations
    this.requestHits = new Map();  // tenant|requester -> [timestamps]
  }

  /* Host-only provider registration (never routed). Secrets stay in
     the adapter closure / host secret store: secret-shaped fields are
     refused so they can never be stored or echoed by this module. */
  registerProvider({ id, adapter, currencies, enabled = true, ...rest } = {}) {
    if (!isId(id)) fail("INVALID_PROVIDER", { field: "id" });
    const forbidden = findForbiddenField(rest);
    if (forbidden) fail("INVALID_PROVIDER", { field: forbidden.field });
    if (!adapter || typeof adapter.createRefund !== "function")
      fail("INVALID_PROVIDER", { field: "adapter.createRefund" });
    if (adapter.fetchRefundStatus !== undefined &&
        typeof adapter.fetchRefundStatus !== "function")
      fail("INVALID_PROVIDER", { field: "adapter.fetchRefundStatus" });
    if (!Array.isArray(currencies) || !currencies.length || !currencies.every(isCurrency))
      fail("INVALID_PROVIDER", { field: "currencies" });
    this.providers.set(id, { id, adapter, currencies: [...currencies], enabled: enabled !== false });
    return this.providerView(id);
  }
  setProviderEnabled(id, enabled) {
    const p = this.providers.get(id);
    if (!p) fail("PROVIDER_NOT_CONFIGURED", { providerId: id });
    p.enabled = enabled === true;
    return this.providerView(id);
  }
  providerView(id) {
    const p = this.providers.get(id);
    return p ? { id: p.id, currencies: [...p.currencies], enabled: p.enabled,
                 verifySupported: typeof p.adapter.fetchRefundStatus === "function" } : null;
  }
  listProviders() { return [...this.providers.keys()].map((id) => this.providerView(id)); }

  #event(refund, type, extra = {}) {
    this.events.push({ seq: this.events.length + 1, refundId: refund.id,
      tenantId: refund.tenantId, type,
      at: new Date(this.now()).toISOString(), ...extra });
  }
  #view(r) {
    return { id: r.id, tenantId: r.tenantId, invoiceId: r.invoiceId,
      requesterId: r.requesterId, providerId: r.providerId,
      providerRefundId: r.providerRefundId,
      amountMinor: r.amountMinor, currency: r.currency,
      paidAmountMinor: r.paidAmountMinor,
      refundedTotalMinor: this.#countingTotal(r.tenantId, r.invoiceId),
      fullyRefunded: r.status === "completed" &&
        this.#completedTotal(r.tenantId, r.invoiceId) >= r.paidAmountMinor,
      reason: r.reason, lines: r.lines.map((l) => ({ ...l })),
      status: r.status,
      approvals: r.approvals.map((a) => ({ ...a })),
      rejectedBy: r.rejectedBy, rejectReason: r.rejectReason,
      mismatchCategory: r.mismatchCategory,
      lastErrorCategory: r.lastErrorCategory,
      createdAt: r.createdAt, verifiedAt: r.verifiedAt,
      completedAt: r.completedAt };
  }
  #countingTotal(tenantId, invoiceId) {
    let sum = 0;
    for (const r of this.refunds.values())
      if (r.tenantId === tenantId && r.invoiceId === invoiceId && COUNTING.includes(r.status))
        sum += r.amountMinor;
    return sum;
  }
  #completedTotal(tenantId, invoiceId) {
    let sum = 0;
    for (const r of this.refunds.values())
      if (r.tenantId === tenantId && r.invoiceId === invoiceId && r.status === "completed")
        sum += r.amountMinor;
    return sum;
  }
  #visible(actor, refundId) {
    const r = this.refunds.get(refundId);
    if (!r || (!["platform_admin", "system"].includes(actor.role) &&
        (r.tenantId !== actor.tenantId || r.requesterId !== actor.accountId)))
      fail("REFUND_NOT_FOUND");
    return r;
  }
  #rateCheck(actor) {
    const key = `${actor.tenantId}|${actor.accountId}`;
    const t = this.now();
    const hits = (this.requestHits.get(key) ?? [])
      .filter((x) => t - x < this.rateLimit.windowMs);
    if (hits.length >= this.rateLimit.max) fail("RATE_LIMITED");
    hits.push(t);
    this.requestHits.set(key, hits);
  }
  #validateLines(lines, amountMinor) {
    if (lines === undefined || lines === null) return [];
    if (!Array.isArray(lines) || lines.length > 100)
      fail("VALIDATION_FAILED", { field: "lines" });
    const seen = new Set();
    let sum = 0;
    const out = lines.map((l) => {
      if (!l || !isId(l.lineId) || !isMinor(l.amountMinor) || seen.has(l.lineId))
        fail("VALIDATION_FAILED", { field: "lines" });
      seen.add(l.lineId);
      sum += l.amountMinor;
      return { lineId: l.lineId, amountMinor: l.amountMinor };
    });
    if (out.length && sum !== amountMinor)
      fail("VALIDATION_FAILED", { field: "lines", reason: "lines_must_sum_to_amount" });
    return out;
  }

  /* Step 122 main flow, part 1: buyer/owner (or admin) requests; the
     server reads the paid amount from the invoice and sums counting
     refunds before claiming the idempotency key. Client-sent paid
     amount/currency are ignored on purpose. */
  async requestRefund({ actor, invoiceId, tenantId, amountMinor, reason,
                        lines, providerId, idempotencyKey, ...rest } = {}) {
    assertActor(actor);
    if (!REQUESTER_ROLES.includes(actor.role)) fail("FORBIDDEN");
    assertNoForbiddenFields(rest);
    if (!isId(invoiceId)) fail("VALIDATION_FAILED", { field: "invoiceId" });
    if (!isMinor(amountMinor)) fail("VALIDATION_FAILED", { field: "amountMinor" });
    if (!isReason(reason)) fail("REASON_REQUIRED");
    if (providerId !== undefined && providerId !== null && !isId(providerId))
      fail("VALIDATION_FAILED", { field: "providerId" });
    if (typeof idempotencyKey !== "string" || idempotencyKey.length < 8 ||
        idempotencyKey.length > 200)
      fail("IDEMPOTENCY_KEY_REQUIRED");
    const cleanLines = this.#validateLines(lines, amountMinor);
    // Admin may request across tenants (tenant named explicitly);
    // buyer/owner tenant always comes from the session, never the body.
    const scopeTenant = actor.role === "platform_admin"
      ? (isId(tenantId) ? tenantId : fail("VALIDATION_FAILED", { field: "tenantId" }))
      : actor.tenantId;
    const payload = JSON.stringify({ scopeTenant, invoiceId, amountMinor,
      reason: reason.trim(), lines: cleanLines, providerId: providerId ?? null });
    const idemKey = `${scopeTenant}|${actor.accountId}|${idempotencyKey}`;
    const existingId = this.byIdempotency.get(idemKey);
    if (existingId) {
      const r = this.refunds.get(existingId);
      if (r.payload !== payload) fail("IDEMPOTENCY_CONFLICT");
      return { refund: this.#view(r), deduplicated: true };
    }

    const invoice = await this.invoicePort.getPaidInvoice(
      { tenantId: scopeTenant, invoiceId });
    if (!invoice || invoice.tenantId !== scopeTenant ||
        (actor.role !== "platform_admin" && invoice.payerId !== actor.accountId))
      fail("INVOICE_NOT_FOUND");
    if (invoice.status !== "paid") fail("INVOICE_NOT_REFUNDABLE", { status: invoice.status });
    const paidAmountMinor = invoice.amountPaidMinor ?? invoice.paidAmountMinor;
    if (!isMinor(paidAmountMinor) || !isCurrency(invoice.currency))
      fail("INVOICE_INVALID");

    // Re-check + ceiling + claim below is synchronous, so concurrent
    // requests can never both pass the ceiling or double-claim a key.
    const racedId = this.byIdempotency.get(idemKey);
    if (racedId) {
      const r = this.refunds.get(racedId);
      if (r.payload !== payload) fail("IDEMPOTENCY_CONFLICT");
      return { refund: this.#view(r), deduplicated: true };
    }
    const already = this.#countingTotal(scopeTenant, invoiceId);
    if (already + amountMinor > paidAmountMinor)
      fail("REFUND_EXCEEDS_PAID",
        { paidAmountMinor, alreadyRefundedMinor: already, requestedMinor: amountMinor });
    this.#rateCheck(actor);

    const refund = { id: this.idGen(), tenantId: scopeTenant, invoiceId,
      requesterId: actor.accountId, payerId: invoice.payerId,
      providerId: providerId ?? invoice.providerId ?? null,
      providerSessionId: invoice.providerSessionId ?? null,
      providerRefundId: null, amountMinor, currency: invoice.currency,
      paidAmountMinor, reason: reason.trim(), lines: cleanLines,
      status: "pending_approval", approvals: [],
      rejectedBy: null, rejectReason: null,
      mismatchCategory: null, quarantineReason: null,
      lastErrorCategory: null, payload,
      createdAt: new Date(this.now()).toISOString(),
      verifiedAt: null, completedAt: null };
    this.refunds.set(refund.id, refund);
    this.byIdempotency.set(idemKey, refund.id);
    this.#event(refund, "refund_requested", { amountMinor });
    return { refund: this.#view(refund), deduplicated: false };
  }

  /* Step 122 main flow, part 2: admin approval. Self-approval is only
     a first approval; a second, different admin must complete it.
     Once approved, dispatch to the provider; no provider is an honest
     waiting state, and re-calling approve retries dispatch only. */
  async approveRefund({ actor, refundId, ...rest } = {}) {
    assertAdmin(actor);
    assertNoForbiddenFields(rest);
    if (!isId(refundId)) fail("VALIDATION_FAILED", { field: "refundId" });
    const r = this.#visible(actor, refundId);
    if (["approved_awaiting_provider", "provider_error"].includes(r.status))
      return { refund: this.#view(await this.#dispatch(r)), deduplicated: false };
    // Concurrent/duplicate approve after dispatch began: idempotent
    // read of current state, never a second provider dispatch.
    if (["dispatching", "provider_pending", "awaiting_verification",
         "pending_verification", "settlement_pending", "quarantined",
         "completed"].includes(r.status))
      return { refund: this.#view(r), deduplicated: true };
    if (!["pending_approval", "pending_second_approval"].includes(r.status))
      fail("REFUND_STATE_INVALID", { status: r.status });
    if (r.approvals.some((a) => a.accountId === actor.accountId))
      return { refund: this.#view(r), deduplicated: true };
    r.approvals.push({ accountId: actor.accountId,
      at: new Date(this.now()).toISOString() });
    this.#event(r, "refund_approved", { approvals: r.approvals.length });
    const selfApproved = r.approvals.some((a) => a.accountId === r.requesterId);
    const distinct = new Set(r.approvals.map((a) => a.accountId)).size;
    if (selfApproved && distinct < 2) {
      r.status = "pending_second_approval";
      return { refund: this.#view(r), deduplicated: false };
    }
    r.status = "approved_awaiting_provider";
    return { refund: this.#view(await this.#dispatch(r)), deduplicated: false };
  }

  async rejectRefund({ actor, refundId, reason, ...rest } = {}) {
    assertAdmin(actor);
    assertNoForbiddenFields(rest);
    if (!isId(refundId)) fail("VALIDATION_FAILED", { field: "refundId" });
    if (!isReason(reason)) fail("REASON_REQUIRED");
    const r = this.#visible(actor, refundId);
    if (!["pending_approval", "pending_second_approval"].includes(r.status))
      fail("REFUND_STATE_INVALID", { status: r.status });
    r.status = "rejected";
    r.rejectedBy = actor.accountId;
    r.rejectReason = reason.trim();
    this.#event(r, "refund_rejected");
    return { refund: this.#view(r), deduplicated: false };
  }

  async #dispatch(r) {
    const provider = r.providerId ? this.providers.get(r.providerId) : null;
    if (!provider) {
      r.status = "approved_awaiting_provider";
      r.lastErrorCategory = "provider_not_configured";
      this.#event(r, "dispatch_blocked", { category: "provider_not_configured" });
      return r;
    }
    if (!provider.enabled) {
      r.status = "approved_awaiting_provider";
      r.lastErrorCategory = "provider_disabled";
      this.#event(r, "dispatch_blocked", { category: "provider_disabled" });
      return r;
    }
    if (!provider.currencies.includes(r.currency)) {
      r.status = "approved_awaiting_provider";
      r.lastErrorCategory = "provider_currency_unsupported";
      this.#event(r, "dispatch_blocked", { category: "provider_currency_unsupported" });
      return r;
    }
    // Synchronous claim before the provider call: concurrent approve
    // retries see dispatching/provider state, never a second dispatch.
    r.status = "dispatching";
    let result;
    try {
      result = await provider.adapter.createRefund({
        refundId: r.id, invoiceId: r.invoiceId,
        providerSessionId: r.providerSessionId,
        amountMinor: r.amountMinor, currency: r.currency,
        idempotencyKey: `refund:${r.id}` });
    } catch {
      r.status = "provider_error";
      r.lastErrorCategory = "provider_unavailable";
      this.#event(r, "provider_error");
      fail("PROVIDER_UNAVAILABLE", { refundId: r.id });
    }
    if (!result || !isId(result.providerRefundId) ||
        !PROVIDER_STATUSES.includes(result.status)) {
      r.status = "provider_error";
      r.lastErrorCategory = "provider_bad_response";
      if (result && isId(result.providerRefundId))
        r.providerRefundId = result.providerRefundId;
      this.#event(r, "provider_bad_response");
      fail("PROVIDER_BAD_RESPONSE", { refundId: r.id });
    }
    r.providerRefundId = result.providerRefundId;
    // A success claim at dispatch is a claim, not proof: verify decides.
    r.status = result.status === "succeeded" ? "awaiting_verification"
      : result.status === "pending" ? "provider_pending"
      : "provider_rejected";
    r.lastErrorCategory = null;
    this.#event(r, "provider_dispatched", { providerStatus: result.status });
    return r;
  }

  /* Step 122 main flow, part 3: server verification. Admin/system
     actor (host or webhook wiring); buyer/owner only read state. */
  async verifyRefund({ actor, refundId, ...rest } = {}) {
    assertActor(actor);
    if (!["platform_admin", "system"].includes(actor.role)) fail("FORBIDDEN");
    assertNoForbiddenFields(rest);
    if (!isId(refundId)) fail("VALIDATION_FAILED", { field: "refundId" });
    const r = this.#visible(actor, refundId);
    if (r.status === "completed") return { refund: this.#view(r), deduplicated: true };
    if (r.status === "settlement_pending")
      return { refund: this.#view(await this.#settle(r)), deduplicated: false };
    if (!["provider_pending", "awaiting_verification", "pending_verification",
          "quarantined", "provider_error"].includes(r.status))
      fail("REFUND_STATE_INVALID", { status: r.status });
    const provider = r.providerId ? this.providers.get(r.providerId) : null;
    if (!provider?.adapter.fetchRefundStatus || !r.providerRefundId) {
      r.lastErrorCategory = provider?.adapter.fetchRefundStatus
        ? "no_provider_refund" : "verify_not_supported";
      if (["awaiting_verification", "provider_pending"].includes(r.status))
        r.status = "pending_verification";
      this.#event(r, "verify_unavailable", { category: r.lastErrorCategory });
      return { refund: this.#view(r), deduplicated: false };
    }
    let obs;
    try {
      obs = await provider.adapter.fetchRefundStatus(
        { providerRefundId: r.providerRefundId, refundId: r.id });
    } catch {
      if (["awaiting_verification", "provider_pending"].includes(r.status))
        r.status = "pending_verification";
      r.lastErrorCategory = "provider_unavailable";
      this.#event(r, "verify_lost");
      fail("PROVIDER_UNAVAILABLE", { refundId: r.id });
    }
    return { refund: this.#view(await this.#applyObservation(r, obs)),
             deduplicated: false };
  }

  /* Host/webhook entry: call ONLY after the webhook topic verified
     the provider signature. The observation still must echo exactly;
     an unverified claim passed here is treated as a claim, and a
     mismatch quarantines instead of completing. */
  async applyProviderEvent({ refundId, providerRefundId, status,
                             amountMinor, currency, reference } = {}) {
    if (!isId(refundId)) fail("VALIDATION_FAILED", { field: "refundId" });
    const r = this.refunds.get(refundId);
    if (!r) fail("REFUND_NOT_FOUND");
    if (r.status === "completed") return { refund: this.#view(r), deduplicated: true };
    if (r.status === "settlement_pending")
      return { refund: this.#view(await this.#settle(r)), deduplicated: false };
    if (!["provider_pending", "awaiting_verification", "pending_verification",
          "quarantined", "provider_error", "dispatching"].includes(r.status))
      fail("REFUND_STATE_INVALID", { status: r.status });
    return { refund: this.#view(await this.#applyObservation(r,
      { providerRefundId, status, amountMinor, currency, reference })),
      deduplicated: false };
  }

  async #applyObservation(r, obs) {
    if (!obs || !PROVIDER_STATUSES.includes(obs.status)) {
      r.lastErrorCategory = "provider_bad_response";
      this.#event(r, "verify_bad_response");
      fail("PROVIDER_BAD_RESPONSE", { refundId: r.id });
    }
    this.#event(r, "verify_observed", { providerStatus: obs.status,
      ...(isMinor(obs.amountMinor) ? { amountMinor: obs.amountMinor } : {}) });
    if (obs.status !== "succeeded") {
      if (r.status === "awaiting_verification" || r.quarantineReason === "contradiction") {
        // Rejection/failure after a success claim: human review.
        r.status = "quarantined"; r.quarantineReason = "contradiction";
        r.lastErrorCategory = "contradiction";
        this.#event(r, "quarantined", { category: "contradiction" });
      } else if (r.status !== "quarantined") {
        r.status = obs.status === "pending" ? "provider_pending" : "provider_rejected";
      }
      return r;
    }
    const mismatch =
      obs.amountMinor !== undefined && obs.amountMinor !== r.amountMinor ? "amount"
      : obs.currency !== undefined && obs.currency !== r.currency ? "currency"
      : obs.reference !== undefined && obs.reference !== r.invoiceId ? "reference"
      : obs.providerRefundId !== undefined && obs.providerRefundId !== r.providerRefundId ? "session"
      : null;
    if (mismatch) {
      r.status = "quarantined"; r.mismatchCategory = mismatch;
      if (r.quarantineReason !== "contradiction") r.quarantineReason = "mismatch";
      r.lastErrorCategory = `mismatch_${mismatch}`;
      this.#event(r, "quarantined", { category: mismatch });
      return r;
    }
    if (obs.amountMinor === undefined || obs.currency === undefined ||
        obs.reference === undefined || obs.providerRefundId === undefined) {
      if (r.status !== "quarantined") r.status = "pending_verification";
      r.lastErrorCategory = "echo_incomplete";
      return r;
    }
    if (r.quarantineReason === "contradiction") return r;
    return this.#settle(r);
  }

  async #settle(r) {
    if (!this.ledgerPort?.postDoubleEntry || !this.invoicePort.recordRefund ||
        !this.entitlementPort?.applyRefundEffect) {
      r.status = "settlement_pending";
      r.lastErrorCategory = "settlement_not_configured";
      this.#event(r, "settlement_blocked");
      return r;
    }
    const key = `refund:${r.id}:settlement`;
    const fullyRefunded =
      this.#completedTotal(r.tenantId, r.invoiceId) + r.amountMinor >= r.paidAmountMinor;
    try {
      await this.ledgerPort.postDoubleEntry({ tenantId: r.tenantId,
        refundId: r.id, invoiceId: r.invoiceId,
        amountMinor: r.amountMinor, currency: r.currency, idempotencyKey: key,
        entries: [
          { account: "invoice_receivable", direction: "debit", amountMinor: r.amountMinor, currency: r.currency },
          { account: "provider_clearing", direction: "credit", amountMinor: r.amountMinor, currency: r.currency },
        ] });
      await this.invoicePort.recordRefund({ tenantId: r.tenantId,
        invoiceId: r.invoiceId, refundId: r.id,
        amountMinor: r.amountMinor, currency: r.currency,
        fullyRefunded, idempotencyKey: key });
      await this.entitlementPort.applyRefundEffect({ tenantId: r.tenantId,
        invoiceId: r.invoiceId, refundId: r.id, payerId: r.payerId,
        amountMinor: r.amountMinor, currency: r.currency,
        fullyRefunded, idempotencyKey: key });
    } catch {
      r.status = "settlement_pending";
      r.lastErrorCategory = "settlement_failed";
      this.#event(r, "settlement_pending");
      fail("SETTLEMENT_PENDING", { refundId: r.id });
    }
    r.status = "completed";
    r.verifiedAt = new Date(this.now()).toISOString();
    r.completedAt = r.verifiedAt;
    r.mismatchCategory = null; r.lastErrorCategory = null;
    this.#event(r, "refund_completed");
    return r;
  }

  listRefunds({ actor, tenantId, invoiceId, status, limit = 50 } = {}) {
    assertActor(actor);
    if (!REQUESTER_ROLES.includes(actor.role)) fail("FORBIDDEN");
    if (status !== undefined && !REFUND_STATUSES.includes(status))
      fail("VALIDATION_FAILED", { field: "status" });
    const cap = Number.isSafeInteger(limit) && limit > 0 ? Math.min(limit, 200) : 50;
    return [...this.refunds.values()]
      .filter((r) => actor.role === "platform_admin"
        ? (!tenantId || r.tenantId === tenantId)
        : (r.tenantId === actor.tenantId && r.requesterId === actor.accountId))
      .filter((r) => !invoiceId || r.invoiceId === invoiceId)
      .filter((r) => !status || r.status === status)
      .sort((a, b) => a.createdAt < b.createdAt ? 1 : -1)
      .slice(0, cap)
      .map((r) => this.#view(r));
  }
  getRefund({ actor, refundId } = {}) {
    assertActor(actor);
    if (!REQUESTER_ROLES.includes(actor.role)) fail("FORBIDDEN");
    return this.#view(this.#visible(actor, refundId));
  }
  listEvents({ actor, refundId } = {}) {
    assertActor(actor);
    if (!REQUESTER_ROLES.includes(actor.role)) fail("FORBIDDEN");
    const r = this.#visible(actor, refundId);
    return this.events.filter((e) => e.refundId === r.id).map((e) => ({ ...e }));
  }
  counts() {
    const byStatus = {};
    for (const r of this.refunds.values())
      byStatus[r.status] = (byStatus[r.status] ?? 0) + 1;
    return { refunds: this.refunds.size, events: this.events.length,
             providers: this.providers.size, byStatus };
  }
}
