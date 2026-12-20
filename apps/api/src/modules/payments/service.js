import { createHash, randomUUID } from "node:crypto";
import { fail, PaymentsError } from "./errors.js";
import { KillSwitch } from "./kill-switch.js";
import { amountsMatch, assertAmountMinor, assertCurrency, assertId, requireIdempotencyKey } from "./money.js";
import {
  normalizeChargeResult, normalizeRefundResult, normalizeWebhookEvent,
  validateAdapter, verifyWebhookSignature, assertWebhookSecret, MIN_WEBHOOK_SECRET_LENGTH,
  MAX_WEBHOOK_TOLERANCE_SECONDS,
} from "./provider.js";

/**
 * Payment gateway framework. Ships NO provider: without a registered,
 * configured adapter every charge/refund fails honestly
 * (PROVIDER_NOT_CONFIGURED / REFUND_NOT_SUPPORTED) — there is no sandbox,
 * demo, or fallback path that reports success.
 *
 * Payment: pending | requires_action | pending_verification | succeeded |
 *          partially_refunded | refunded | failed | provider_error | quarantined
 * Refund:  pending | pending_verification | succeeded | failed |
 *          provider_error | quarantined
 *
 * Settlement is idempotent and exact: one settlement per payment, created
 * only from a succeeded claim carrying the exact amountMinor+currency.
 * Duplicate webhooks / duplicate success claims never settle twice.
 *
 * Idempotency keys are scoped tenant+principal+operation (SEC-17,
 * Wave 15): a charge's principal is the payer account, a refund's is
 * the payment resource (permission-gated ops work, so a different
 * operator's retry dedupes instead of refunding twice). Another
 * payer/tenant reusing a key gets neither a replay of someone else's
 * payment nor a conflict oracle. The provider only ever sees a hash
 * of the scope, so raw-key collisions cannot collide provider-side.
 */
const SETTLEABLE = new Set(["pending", "requires_action", "pending_verification", "provider_error", "quarantined"]);
const SENSITIVE_KEY = /(card|cvv|cvc|pan|password|secret|token|pin)/i;

function validateMetadata(metadata) {
  if (metadata === undefined || metadata === null) return {};
  if (typeof metadata !== "object" || Array.isArray(metadata)) {
    fail("VALIDATION_FAILED", "metadata must be a plain object");
  }
  for (const k of Object.keys(metadata)) {
    if (SENSITIVE_KEY.test(k)) {
      fail("VALIDATION_FAILED", `metadata must not contain sensitive key: ${k} (card data never touches this module)`);
    }
  }
  if (JSON.stringify(metadata).length > 2048) fail("VALIDATION_FAILED", "metadata too large (<=2048 bytes JSON)");
  return structuredClone(metadata);
}
function stableStringify(value) {
  if (value === null || typeof value !== "object") return JSON.stringify(value) ?? "null";
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(",")}]`;
  return `{${Object.keys(value).sort()
    .map((k) => `${JSON.stringify(k)}:${stableStringify(value[k])}`).join(",")}}`;
}
const fingerprint = (obj) => createHash("sha256").update(stableStringify(obj)).digest("hex");
/** SEC-17 scope key. JSON-encoded: no component can forge another
 *  scope with separator characters. */
const scopeKey = (tenantId, principal, op, key) =>
  JSON.stringify([tenantId ?? null, principal, op, key]);
/** Scoped key handed to the provider (see header). */
const providerKey = (scope) => createHash("sha256").update(scope).digest("hex");

export class PaymentsService {
  constructor({ now = () => new Date().toISOString(), idGen = (p) => `${p}_${randomUUID()}`,
                killSwitch = {}, webhookToleranceSeconds = 300 } = {}) {
    this.now = now;
    this.idGen = idGen;
    this.killSwitch = killSwitch instanceof KillSwitch ? killSwitch : new KillSwitch({ now, ...killSwitch });
    if (!Number.isFinite(webhookToleranceSeconds) || webhookToleranceSeconds < 0 ||
        webhookToleranceSeconds > MAX_WEBHOOK_TOLERANCE_SECONDS) {
      fail("INVALID_CONFIG",
        `webhookToleranceSeconds must be 0..${MAX_WEBHOOK_TOLERANCE_SECONDS} (replay window cap)`);
    }
    this.webhookToleranceSeconds = webhookToleranceSeconds;
    this.providers = new Map();       // id -> {id, adapter, webhookSecret, currencies, enabled}
    this.payments = new Map();        // id -> payment
    this.refunds = new Map();         // id -> refund
    this.settlements = new Map();     // paymentId -> settlement (exactly one per payment)
    this.webhookEvents = new Map();   // `${providerId}:${eventId}` -> event record
    this.paymentIdem = new Map();     // SEC-17 scope JSON -> {fingerprint, paymentId}
    this.refundIdem = new Map();      // SEC-17 scope JSON -> {fingerprint, refundId}
    this.audit = [];
  }

  _audit(action, entityId, detail = {}) {
    this.audit.push({ id: this.idGen("aud"), action, entityId, detail, at: this.now() });
  }
  listAudit() { return structuredClone(this.audit); }

  /* ---------------- provider registry ---------------- */

  registerProvider({ id, adapter, webhookSecret = null, currencies = [], enabled = true } = {}) {
    assertId(id, "provider id");
    if (this.providers.has(id)) fail("PROVIDER_EXISTS", `provider already registered: ${id}`);
    validateAdapter(id, adapter);
    if (webhookSecret !== null) {
      try { assertWebhookSecret(webhookSecret); } catch {
        fail("INVALID_PROVIDER",
          `webhookSecret must be at least ${MIN_WEBHOOK_SECRET_LENGTH} random chars (no placeholder/test fixture in production), or null (webhooks then rejected)`);
      }
    }
    if (!Array.isArray(currencies)) fail("INVALID_PROVIDER", "currencies must be an array");
    const curs = currencies.map((c) => assertCurrency(c));
    this.providers.set(id, { id, adapter, webhookSecret, currencies: curs, enabled: Boolean(enabled) });
    this._audit("provider.registered", id, { currencies: curs, webhookConfigured: Boolean(webhookSecret) });
    return this.getProvider(id);
  }

  /** Public provider view — the webhook secret is never returned. */
  getProvider(id) {
    const p = this.providers.get(id);
    if (!p) fail("PROVIDER_NOT_CONFIGURED", `no payment provider configured: ${id}`, { providerId: id });
    return {
      id: p.id, enabled: p.enabled, currencies: [...p.currencies],
      webhookConfigured: Boolean(p.webhookSecret) || typeof p.adapter.verifyWebhook === "function",
      capabilities: {
        refund: typeof p.adapter.createRefund === "function",
        reconcile: typeof p.adapter.getCharge === "function",
        customWebhookVerify: typeof p.adapter.verifyWebhook === "function",
        customWebhookParse: typeof p.adapter.parseWebhook === "function",
      },
    };
  }
  listProviders() { return [...this.providers.keys()].map((id) => this.getProvider(id)); }

  setProviderEnabled(id, enabled, { by, reason = null } = {}) {
    const p = this.providers.get(id);
    if (!p) fail("PROVIDER_NOT_CONFIGURED", `no payment provider configured: ${id}`);
    if (!by) fail("ACTOR_REQUIRED", "provider enable/disable requires an actor (by)");
    if (!enabled && !reason) fail("REASON_REQUIRED", "disabling a provider requires a reason");
    p.enabled = Boolean(enabled);
    this._audit(enabled ? "provider.enabled" : "provider.disabled", id, { by, reason });
    return this.getProvider(id);
    // Note: disabling stops NEW charges/refunds. Webhooks for money already
    // in flight are still verified and settled — disabling must not strand
    // a payment the customer already made.
  }

  _provider(id) {
    const p = this.providers.get(id);
    if (!p) fail("PROVIDER_NOT_CONFIGURED", `no payment provider configured: ${id} — refusing to fake a payment`, { providerId: id });
    return p;
  }

  /* ---------------- payments ---------------- */

  async createPayment({ tenantId = null, providerId, amountMinor, currency, idempotencyKey, reference, payerId = null, metadata } = {}) {
    this.killSwitch.assertEnabled("checkout");
    if (tenantId !== null) assertId(tenantId, "tenantId");
    assertId(providerId, "providerId");
    assertAmountMinor(amountMinor);
    assertCurrency(currency);
    requireIdempotencyKey(idempotencyKey);
    assertId(reference, "reference");
    if (payerId !== null) assertId(payerId, "payerId");
    const meta = validateMetadata(metadata);
    const fp = fingerprint({ tenantId, providerId, amountMinor, currency, reference, payerId, metadata: meta });
    const scope = scopeKey(tenantId, `account:${payerId ?? "anonymous"}`, "payment.create", idempotencyKey);
    const seen = this.paymentIdem.get(scope);
    if (seen) {
      if (seen.fingerprint !== fp) fail("IDEMPOTENCY_CONFLICT", "idempotencyKey already used with a different payment payload");
      return { ...this.getPayment(seen.paymentId), duplicateDelivery: true };
    }
    const provider = this._provider(providerId);
    if (!provider.enabled) fail("PROVIDER_DISABLED", `provider disabled: ${providerId}`);
    if (provider.currencies.length && !provider.currencies.includes(currency)) {
      fail("CURRENCY_NOT_SUPPORTED", `provider ${providerId} does not support ${currency}`, { currencies: provider.currencies });
    }
    // Record + claim the idempotency key BEFORE calling the provider, so a
    // concurrent/retried request can never create a second charge.
    const payment = {
      id: this.idGen("pay"), tenantId, providerId, providerChargeId: null,
      amountMinor, currency, reference, payerId, metadata: meta,
      status: "pending", redirectUrl: null, mismatch: null, lastError: null,
      createdAt: this.now(), updatedAt: this.now(), settledAt: null,
    };
    this.payments.set(payment.id, payment);
    this.paymentIdem.set(scope, { fingerprint: fp, paymentId: payment.id });
    this._audit("payment.created", payment.id, { providerId, amountMinor, currency, reference });
    let result;
    try {
      result = normalizeChargeResult(providerId, await provider.adapter.createCharge({
        paymentId: payment.id, amountMinor, currency,
        idempotencyKey: providerKey(scope), reference, payerId, metadata: meta,
      }));
    } catch (err) {
      // Outcome unknown (the charge may or may not exist provider-side).
      // Honest state + no automatic re-charge; reconcile resolves it.
      payment.status = "provider_error";
      payment.lastError = err instanceof PaymentsError ? err.code : "PROVIDER_ERROR";
      payment.updatedAt = this.now();
      this._audit("payment.provider_error", payment.id, { error: payment.lastError });
      if (err instanceof PaymentsError) throw err;
      fail("PROVIDER_ERROR", `provider ${providerId} charge failed; payment ${payment.id} needs reconciliation, not a blind retry`,
        { paymentId: payment.id });
    }
    payment.providerChargeId = result.providerChargeId;
    if (result.redirectUrl) payment.redirectUrl = result.redirectUrl;
    this._applyChargeOutcome(payment, result, "provider_response", null);
    return this.getPayment(payment.id);
  }

  /** Reconcile a non-terminal payment against the provider (adapter.getCharge). */
  async reconcilePayment(paymentId) {
    this.killSwitch.assertEnabled("module");
    const payment = this._payment(paymentId);
    if (this.settlements.has(payment.id)) return { ...this.getPayment(payment.id), duplicateDelivery: true };
    const provider = this._provider(payment.providerId);
    if (typeof provider.adapter.getCharge !== "function") {
      fail("RECONCILE_NOT_SUPPORTED", `provider ${payment.providerId} has no getCharge; settlement can only arrive by webhook`);
    }
    if (!payment.providerChargeId) fail("VALIDATION_FAILED", "payment has no providerChargeId to reconcile");
    const result = normalizeChargeResult(payment.providerId,
      await provider.adapter.getCharge({ providerChargeId: payment.providerChargeId, paymentId: payment.id }));
    if (result.providerChargeId !== payment.providerChargeId) {
      fail("PROVIDER_BAD_RESPONSE", "getCharge returned a different providerChargeId");
    }
    const outcome = this._applyChargeOutcome(payment, result, "reconcile", null);
    return { ...this.getPayment(payment.id), outcome };
  }

  _applyChargeOutcome(payment, result, source, eventId) {
    payment.updatedAt = this.now();
    if (result.status === "succeeded") {
      const hasEcho = result.amountMinor !== undefined && result.currency !== undefined;
      if (hasEcho && !amountsMatch(payment, result)) {
        payment.mismatch = { expectedMinor: payment.amountMinor, expectedCurrency: payment.currency,
          reportedMinor: result.amountMinor, reportedCurrency: result.currency, source, at: this.now() };
        if (!this.settlements.has(payment.id)) payment.status = "quarantined";
        this._audit("payment.amount_mismatch", payment.id, { ...payment.mismatch });
        return "quarantined_amount_mismatch";
      }
      if (this.settlements.has(payment.id)) return "duplicate_settlement";
      if (payment.status === "failed") {
        payment.status = "quarantined";
        payment.mismatch = { reason: "success_after_failure", source, at: this.now() };
        this._audit("payment.contradiction", payment.id, { source });
        return "quarantined_contradiction";
      }
      if (!hasEcho) {
        // A bare "succeeded" with no exact amount echo is a claim, not proof.
        if (SETTLEABLE.has(payment.status)) payment.status = "pending_verification";
        this._audit("payment.pending_verification", payment.id, { source });
        return "pending_verification";
      }
      const settlement = {
        id: this.idGen("stl"), paymentId: payment.id, providerId: payment.providerId,
        amountMinor: payment.amountMinor, currency: payment.currency,
        source, eventId, settledAt: this.now(),
      };
      this.settlements.set(payment.id, settlement);
      payment.settledAt = settlement.settledAt;
      payment.mismatch = null;
      this._refreshRefundStatus(payment);
      this._audit("payment.settled", payment.id, { settlementId: settlement.id, source, amountMinor: payment.amountMinor, currency: payment.currency });
      return "settled";
    }
    if (result.status === "failed") {
      if (this.settlements.has(payment.id)) return "ignored_out_of_order";
      if (result.amountMinor !== undefined && result.currency !== undefined && !amountsMatch(payment, result)) {
        payment.mismatch = { expectedMinor: payment.amountMinor, expectedCurrency: payment.currency,
          reportedMinor: result.amountMinor, reportedCurrency: result.currency, source, at: this.now() };
        this._audit("payment.amount_mismatch", payment.id, { ...payment.mismatch });
        return "quarantined_amount_mismatch";
      }
      payment.status = "failed";
      this._audit("payment.failed", payment.id, { source });
      return "failed_recorded";
    }
    // pending / requires_action
    if (this.settlements.has(payment.id)) return "ignored_out_of_order";
    if (payment.status !== "quarantined") payment.status = result.status;
    return result.status;
  }

  _refreshRefundStatus(payment) {
    if (!this.settlements.has(payment.id)) return;
    const refunded = this._refundedMinor(payment.id);
    payment.status = refunded === 0 ? "succeeded"
      : refunded < payment.amountMinor ? "partially_refunded" : "refunded";
    payment.updatedAt = this.now();
  }
  _refundedMinor(paymentId) {
    let sum = 0;
    for (const r of this.refunds.values()) {
      if (r.paymentId === paymentId && r.status === "succeeded") sum += r.amountMinor;
    }
    return sum;
  }
  _payment(id) {
    const p = this.payments.get(id);
    if (!p) fail("PAYMENT_NOT_FOUND", `payment not found: ${id}`);
    return p;
  }
  getPayment(id) {
    const p = this._payment(id);
    const refundedMinor = this._refundedMinor(id);
    return { ...structuredClone(p), refundedMinor,
      refundableMinor: this.settlements.has(id) ? p.amountMinor - refundedMinor : 0,
      settled: this.settlements.has(id) };
  }
  listPayments({ status = null, providerId = null } = {}) {
    return [...this.payments.values()]
      .filter((p) => (!status || p.status === status) && (!providerId || p.providerId === providerId))
      .map((p) => this.getPayment(p.id));
  }
  getSettlement(paymentId) {
    const s = this.settlements.get(paymentId);
    return s ? { ...s } : null;
  }
  listSettlements() { return [...this.settlements.values()].map((s) => ({ ...s })); }

  /* ---------------- refunds ---------------- */

  async requestRefund({ tenantId = null, paymentId, amountMinor, idempotencyKey, reason = null, actorId } = {}) {
    this.killSwitch.assertEnabled("refunds");
    if (tenantId !== null) assertId(tenantId, "tenantId");
    assertId(actorId, "actorId");
    assertAmountMinor(amountMinor);
    requireIdempotencyKey(idempotencyKey);
    const payment = this._payment(paymentId);
    // A caller naming another tenant must not reach this payment at
    // all (indistinguishable from missing), and the scope tenant is
    // the payment's own so no caller can fork the refund scope.
    if (tenantId !== null && payment.tenantId !== null && tenantId !== payment.tenantId) {
      fail("PAYMENT_NOT_FOUND", `payment not found: ${paymentId}`);
    }
    const scopeTenantId = payment.tenantId ?? tenantId;
    const fp = fingerprint({ paymentId, amountMinor, reason });
    const scope = scopeKey(scopeTenantId, `resource:payment:${payment.id}`, "payment.refund", idempotencyKey);
    const seen = this.refundIdem.get(scope);
    if (seen) {
      if (seen.fingerprint !== fp) fail("IDEMPOTENCY_CONFLICT", "idempotencyKey already used with a different refund payload");
      return { ...this.getRefund(seen.refundId), duplicateDelivery: true };
    }
    if (!this.settlements.has(payment.id)) {
      fail("PAYMENT_NOT_SETTLED", `payment ${payment.id} is ${payment.status}; only settled payments can be refunded`);
    }
    const provider = this._provider(payment.providerId);
    if (!provider.enabled) fail("PROVIDER_DISABLED", `provider disabled: ${payment.providerId}`);
    if (typeof provider.adapter.createRefund !== "function") {
      fail("REFUND_NOT_SUPPORTED", `provider ${payment.providerId} does not support refunds — not faking one`);
    }
    // Pending refunds reserve against the settled amount, so concurrent
    // partial refunds can never exceed what was actually collected.
    let reserved = 0;
    for (const r of this.refunds.values()) {
      if (r.paymentId === payment.id && ["pending", "pending_verification", "quarantined", "provider_error", "succeeded"].includes(r.status)) {
        reserved += r.amountMinor;
      }
    }
    if (reserved + amountMinor > payment.amountMinor) {
      fail("REFUND_EXCEEDS_SETTLED", `refund ${amountMinor} exceeds refundable ${payment.amountMinor - reserved} minor units`,
        { refundableMinor: payment.amountMinor - reserved });
    }
    const refund = {
      id: this.idGen("rfd"), tenantId: scopeTenantId, paymentId: payment.id, providerId: payment.providerId,
      providerRefundId: null, amountMinor, currency: payment.currency,
      status: "pending", reason, actorId, mismatch: null, lastError: null,
      createdAt: this.now(), updatedAt: this.now(), settledAt: null,
    };
    this.refunds.set(refund.id, refund);
    this.refundIdem.set(scope, { fingerprint: fp, refundId: refund.id });
    this._audit("refund.requested", refund.id, { paymentId: payment.id, amountMinor, actorId });
    let result;
    try {
      result = normalizeRefundResult(payment.providerId, await provider.adapter.createRefund({
        refundId: refund.id, paymentId: payment.id, providerChargeId: payment.providerChargeId,
        amountMinor, currency: payment.currency, idempotencyKey: providerKey(scope), reason,
      }));
    } catch (err) {
      refund.status = "provider_error";
      refund.lastError = err instanceof PaymentsError ? err.code : "PROVIDER_ERROR";
      refund.updatedAt = this.now();
      this._audit("refund.provider_error", refund.id, { error: refund.lastError });
      if (err instanceof PaymentsError) throw err;
      fail("PROVIDER_ERROR", `provider refund failed; refund ${refund.id} outcome unknown, reserved amount stays held`,
        { refundId: refund.id });
    }
    refund.providerRefundId = result.providerRefundId;
    this._applyRefundOutcome(refund, result, "provider_response");
    return this.getRefund(refund.id);
  }

  _applyRefundOutcome(refund, result, source) {
    refund.updatedAt = this.now();
    const payment = this._payment(refund.paymentId);
    if (result.status === "succeeded") {
      const hasEcho = result.amountMinor !== undefined && result.currency !== undefined;
      if (hasEcho && !amountsMatch(refund, result)) {
        refund.mismatch = { expectedMinor: refund.amountMinor, expectedCurrency: refund.currency,
          reportedMinor: result.amountMinor, reportedCurrency: result.currency, source, at: this.now() };
        if (refund.status !== "succeeded") refund.status = "quarantined";
        this._audit("refund.amount_mismatch", refund.id, { ...refund.mismatch });
        return "quarantined_amount_mismatch";
      }
      if (refund.status === "succeeded") return "duplicate_refund_settlement";
      if (refund.status === "failed") {
        refund.status = "quarantined";
        refund.mismatch = { reason: "success_after_failure", source, at: this.now() };
        this._audit("refund.contradiction", refund.id, { source });
        return "quarantined_contradiction";
      }
      if (!hasEcho) {
        refund.status = "pending_verification";
        this._audit("refund.pending_verification", refund.id, { source });
        return "pending_verification";
      }
      refund.status = "succeeded";
      refund.settledAt = this.now();
      refund.mismatch = null;
      this._refreshRefundStatus(payment);
      this._audit("refund.settled", refund.id, { paymentId: payment.id, amountMinor: refund.amountMinor, source });
      return "refund_settled";
    }
    if (result.status === "failed") {
      if (refund.status === "succeeded") return "ignored_out_of_order";
      refund.status = "failed";
      this._audit("refund.failed", refund.id, { source });
      return "refund_failed_recorded";
    }
    if (refund.status !== "succeeded" && refund.status !== "quarantined") refund.status = "pending";
    return "pending";
  }

  getRefund(id) {
    const r = this.refunds.get(id);
    if (!r) fail("REFUND_NOT_FOUND", `refund not found: ${id}`);
    return structuredClone(r);
  }
  listRefunds(paymentId = null) {
    return [...this.refunds.values()]
      .filter((r) => !paymentId || r.paymentId === paymentId)
      .map((r) => structuredClone(r));
  }

  /* ---------------- webhooks ---------------- */

  /**
   * Verify-then-process one provider webhook. Signature failure, unknown
   * provider, unconfigured secret, stale timestamp, and kill-switch-off all
   * THROW (parent returns non-2xx so the provider retries / the sender is
   * rejected) — an unverified event never touches money state, and a valid
   * event is never acked-and-dropped. Verified events are deduped by
   * (providerId, eventId); redelivery returns the original outcome.
   */
  async handleWebhook({ providerId, rawBody, headers = {}, signatureHeader = null } = {}) {
    this.killSwitch.assertEnabled("webhooks");
    assertId(providerId, "providerId");
    const provider = this._provider(providerId);
    if (rawBody === undefined || rawBody === null || rawBody === "") {
      fail("WEBHOOK_BAD_PAYLOAD", "rawBody (exact bytes received) is required");
    }
    const sig = signatureHeader ?? headers["x-signature"] ?? headers["signature"] ?? null;
    if (typeof provider.adapter.verifyWebhook === "function") {
      const ok = await provider.adapter.verifyWebhook({ rawBody, headers, secret: provider.webhookSecret });
      if (ok !== true) fail("WEBHOOK_SIGNATURE_INVALID", "provider webhook verification failed");
    } else if (provider.webhookSecret) {
      verifyWebhookSignature({ secret: provider.webhookSecret, rawBody, signatureHeader: sig,
        toleranceSeconds: this.webhookToleranceSeconds, nowMs: Date.parse(this.now()) });
    } else {
      fail("WEBHOOK_NOT_CONFIGURED", `provider ${providerId} has no webhook secret or verifier — rejecting unverifiable events`);
    }
    let parsed;
    if (typeof provider.adapter.parseWebhook === "function") {
      parsed = await provider.adapter.parseWebhook({ rawBody, headers });
    } else {
      try { parsed = JSON.parse(Buffer.isBuffer(rawBody) ? rawBody.toString("utf8") : String(rawBody)); }
      catch { fail("WEBHOOK_BAD_PAYLOAD", "webhook body is not valid JSON"); }
    }
    const event = normalizeWebhookEvent(providerId, parsed);
    const key = `${providerId}:${event.eventId}`;
    const bodyFp = fingerprint(Buffer.isBuffer(rawBody) ? rawBody.toString("utf8") : String(rawBody));
    const seen = this.webhookEvents.get(key);
    if (seen) {
      if (seen.bodyFingerprint !== bodyFp) {
        fail("WEBHOOK_EVENT_CONFLICT", `event ${event.eventId} redelivered with a different body`);
      }
      return { accepted: true, duplicate: true, outcome: seen.outcome, eventId: event.eventId,
        paymentId: seen.paymentId, refundId: seen.refundId };
    }
    // Resolve targets BEFORE recording the event: an unknown payment/refund
    // throws (provider retries; the payment may not be visible yet) and the
    // event stays unrecorded so the retry is processed, not deduped away.
    let payment = null, refund = null;
    if (event.type.startsWith("payment.")) {
      payment = event.paymentId ? this.payments.get(event.paymentId)
        : [...this.payments.values()].find((p) => p.providerId === providerId && p.providerChargeId === event.providerChargeId);
      if (!payment || payment.providerId !== providerId) {
        fail("WEBHOOK_UNKNOWN_PAYMENT", "webhook references an unknown payment; not acking so the provider retries");
      }
      if (event.providerChargeId && payment.providerChargeId && event.providerChargeId !== payment.providerChargeId) {
        fail("WEBHOOK_UNKNOWN_PAYMENT", "webhook providerChargeId does not match the payment");
      }
    } else {
      refund = event.refundId ? this.refunds.get(event.refundId)
        : [...this.refunds.values()].find((r) => r.providerId === providerId && r.providerRefundId === event.providerRefundId);
      if (!refund || refund.providerId !== providerId) {
        fail("WEBHOOK_UNKNOWN_REFUND", "webhook references an unknown refund; not acking so the provider retries");
      }
      payment = this._payment(refund.paymentId);
    }
    const outcome = event.type === "payment.succeeded"
      ? this._applyChargeOutcome(payment, { status: "succeeded", amountMinor: event.amountMinor, currency: event.currency }, "webhook", event.eventId)
      : event.type === "payment.failed"
        ? this._applyChargeOutcome(payment, { status: "failed", amountMinor: event.amountMinor, currency: event.currency }, "webhook", event.eventId)
        : event.type === "refund.succeeded"
          ? this._applyRefundOutcome(refund, { status: "succeeded", amountMinor: event.amountMinor, currency: event.currency }, "webhook")
          : this._applyRefundOutcome(refund, { status: "failed", amountMinor: event.amountMinor, currency: event.currency }, "webhook");
    const record = { id: this.idGen("whe"), providerId, eventId: event.eventId, type: event.type,
      paymentId: payment.id, refundId: refund?.id ?? null,
      amountMinor: event.amountMinor, currency: event.currency,
      outcome, bodyFingerprint: bodyFp, receivedAt: this.now() };
    this.webhookEvents.set(key, record);
    this._audit("webhook.processed", record.id, { providerId, eventId: event.eventId, type: event.type, outcome });
    return { accepted: !outcome.startsWith("quarantined"), duplicate: false, outcome,
      eventId: event.eventId, paymentId: payment.id, refundId: refund?.id ?? null,
      paymentStatus: payment.status, refundStatus: refund?.status ?? null };
  }
  listWebhookEvents() { return [...this.webhookEvents.values()].map((e) => ({ ...e })); }

  /** Honest totals: recorded settlements/refunds only, per currency, never summed across currencies. */
  summary() {
    const byCurrency = {};
    for (const s of this.settlements.values()) {
      byCurrency[s.currency] ??= { settledMinor: 0, refundedMinor: 0, settlements: 0 };
      byCurrency[s.currency].settledMinor += s.amountMinor;
      byCurrency[s.currency].settlements += 1;
    }
    for (const r of this.refunds.values()) {
      if (r.status !== "succeeded") continue;
      byCurrency[r.currency] ??= { settledMinor: 0, refundedMinor: 0, settlements: 0 };
      byCurrency[r.currency].refundedMinor += r.amountMinor;
    }
    const paymentsByStatus = {};
    for (const p of this.payments.values()) paymentsByStatus[p.status] = (paymentsByStatus[p.status] ?? 0) + 1;
    return { source: "recorded_settlements_only", providers: this.listProviders(),
      paymentsByStatus, byCurrency, webhookEvents: this.webhookEvents.size };
  }
}
