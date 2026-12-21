// Payment adapter (steps 111-115): one internal contract to a licensed
// provider so invoice/ledger never change when the provider does.
// Ships NO provider and invents no endpoint: the host registers a real
// merchant adapter; without one checkout is honestly config-gated (503,
// no attempt created, never fake success). Amount/currency always come
// from the server-side invoice, never the browser. A provider "succeeded"
// claim is never paid until server-to-server verification echoes amount,
// currency, invoice reference and session exactly, and the double-entry
// ledger + invoice mark-paid ports have both accepted (once, idempotently).
import { randomUUID } from "node:crypto";
import { fail } from "./errors.js";
import { findForbiddenField } from "./forbidden-fields.js";

export const ATTEMPT_STATUSES = Object.freeze([
  "awaiting_provider", "awaiting_verification", "pending_verification",
  "settlement_pending", "verified_paid", "failed", "cancelled",
  "expired", "provider_error", "quarantined",
]);
const PROVIDER_STATUSES = ["pending", "requires_action", "succeeded", "failed", "cancelled", "expired"];
const PAYABLE_INVOICE = ["issued", "open", "unpaid", "due"];
const PAYER_ROLES = ["tenant_owner", "buyer"];
// Statuses that block a fresh checkout for the same invoice: money may
// already have moved, so a second charge must never start beside them.
const BLOCKING = ["awaiting_provider", "awaiting_verification", "pending_verification",
  "settlement_pending", "provider_error", "quarantined", "verified_paid"];
/* Card/secret fields are refused wherever they hide in a request
 * (nested objects and arrays included), matched by field-name
 * token boundary so companyName is not a PAN — see
 * forbidden-fields.js. */
function assertNoForbiddenFields(value) {
  const found = findForbiddenField(value);
  if (found)
    fail(found.kind === "card" ? "CARD_DATA_FORBIDDEN" : "SECRET_DATA_FORBIDDEN",
      { field: found.field });
}

const isId = (v) => typeof v === "string" && v.length >= 1 && v.length <= 200 && !/[\s\x00-\x1f]/.test(v);
const isMinor = (v) => Number.isSafeInteger(v) && v > 0;
const isCurrency = (v) => typeof v === "string" && /^[A-Z]{3}$/.test(v);

function assertActor(actor) {
  if (!actor?.tenantId || !actor?.accountId) fail("UNAUTHENTICATED");
  return actor;
}
function assertPayer(actor) {
  assertActor(actor);
  if (!PAYER_ROLES.includes(actor.role)) fail("FORBIDDEN");
}

export class PaymentAdapterService {
  constructor({ invoicePort, ledgerPort = null, returnUrlOrigins = [],
                now = () => Date.now(), attemptTtlMs = 30 * 60 * 1000,
                checkoutRateLimit = { max: 10, windowMs: 60 * 1000 },
                idGen = () => randomUUID() } = {}) {
    if (!invoicePort?.getPayableInvoice) fail("VALIDATION_FAILED", { field: "invoicePort" });
    this.invoicePort = invoicePort;
    this.ledgerPort = ledgerPort;
    this.returnUrlOrigins = new Set(returnUrlOrigins);
    this.now = now;
    this.attemptTtlMs = attemptTtlMs;
    this.rateLimit = checkoutRateLimit;
    this.idGen = idGen;
    this.providers = new Map();   // id -> {id, adapter, currencies, enabled}
    this.attempts = new Map();    // attemptId -> attempt (reference store)
    this.byIdempotency = new Map(); // tenant|payer|key -> attemptId
    this.events = [];             // append-only provider observations
    this.checkoutHits = new Map(); // tenant|payer -> [timestamps]
  }

  /* Host-only provider registration (never routed). Secrets stay in the
     adapter closure / host secret store: secret-shaped fields are refused
     so they can never be stored or echoed by this module. */
  registerProvider({ id, adapter, currencies, enabled = true, ...rest } = {}) {
    if (!isId(id)) fail("INVALID_PROVIDER", { field: "id" });
    const forbidden = findForbiddenField(rest);
    if (forbidden) fail("INVALID_PROVIDER", { field: forbidden.field });
    if (!adapter || typeof adapter.createCheckout !== "function")
      fail("INVALID_PROVIDER", { field: "adapter.createCheckout" });
    if (adapter.fetchStatus !== undefined && typeof adapter.fetchStatus !== "function")
      fail("INVALID_PROVIDER", { field: "adapter.fetchStatus" });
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
                 verifySupported: typeof p.adapter.fetchStatus === "function" } : null;
  }
  listProviders() { return [...this.providers.keys()].map((id) => this.providerView(id)); }

  #event(attempt, type, extra = {}) {
    this.events.push({ seq: this.events.length + 1, attemptId: attempt.id,
      tenantId: attempt.tenantId, type, at: new Date(this.now()).toISOString(), ...extra });
  }
  #view(a) {
    const expired = this.now() > a.expiresAtMs &&
      ["awaiting_provider", "awaiting_verification"].includes(a.status);
    return { id: a.id, invoiceId: a.invoiceId, providerId: a.providerId,
      amountMinor: a.amountMinor, currency: a.currency, status: a.status,
      redirectUrl: expired ? null : a.redirectUrl,
      providerSessionId: a.providerSessionId,
      mismatchCategory: a.mismatchCategory, lastErrorCategory: a.lastErrorCategory,
      createdAt: a.createdAt, expiresAt: new Date(a.expiresAtMs).toISOString(),
      verifiedAt: a.verifiedAt, attemptExpired: expired };
  }
  #owned(actor, attemptId) {
    const a = this.attempts.get(attemptId);
    if (!a || a.tenantId !== actor.tenantId ||
        (actor.role !== "platform_admin" && a.payerId !== actor.accountId))
      fail("ATTEMPT_NOT_FOUND");
    return a;
  }
  #assertReturnUrl(returnUrl) {
    if (returnUrl === undefined || returnUrl === null) return null;
    let u;
    try { u = new URL(returnUrl); } catch { fail("RETURN_URL_NOT_ALLOWED"); }
    if (u.protocol !== "https:" || !this.returnUrlOrigins.has(u.origin))
      fail("RETURN_URL_NOT_ALLOWED");
    return u.toString();
  }
  #rateCheck(actor) {
    const key = `${actor.tenantId}|${actor.accountId}`;
    const t = this.now();
    const hits = (this.checkoutHits.get(key) ?? []).filter((x) => t - x < this.rateLimit.windowMs);
    if (hits.length >= this.rateLimit.max) fail("RATE_LIMITED");
    hits.push(t);
    this.checkoutHits.set(key, hits);
  }

  /* Step 112 main flow, part 1: buyer starts from an invoice; the server
     records the attempt, then opens the provider session. Client-sent
     amount/currency are ignored on purpose. */
  async checkout({ actor, invoiceId, providerId, idempotencyKey, returnUrl, ...rest } = {}) {
    assertPayer(actor);
    assertNoForbiddenFields(rest);
    if (!isId(invoiceId)) fail("VALIDATION_FAILED", { field: "invoiceId" });
    if (!isId(providerId)) fail("VALIDATION_FAILED", { field: "providerId" });
    if (typeof idempotencyKey !== "string" || idempotencyKey.length < 8 || idempotencyKey.length > 200)
      fail("IDEMPOTENCY_KEY_REQUIRED");
    const safeReturnUrl = this.#assertReturnUrl(returnUrl);

    const idemKey = `${actor.tenantId}|${actor.accountId}|${idempotencyKey}`;
    const existingId = this.byIdempotency.get(idemKey);
    if (existingId) {
      const a = this.attempts.get(existingId);
      if (a.invoiceId !== invoiceId || a.providerId !== providerId) fail("IDEMPOTENCY_CONFLICT");
      return { attempt: this.#view(a), deduplicated: true };
    }

    const provider = this.providers.get(providerId);
    if (!provider) fail("PROVIDER_NOT_CONFIGURED", { providerId });
    if (!provider.enabled) fail("PROVIDER_DISABLED", { providerId });

    const invoice = await this.invoicePort.getPayableInvoice(
      { tenantId: actor.tenantId, invoiceId });
    if (!invoice || invoice.tenantId !== actor.tenantId || invoice.payerId !== actor.accountId)
      fail("INVOICE_NOT_FOUND");
    if (invoice.status === "paid") fail("INVOICE_ALREADY_PAID");
    if (!PAYABLE_INVOICE.includes(invoice.status)) fail("INVOICE_NOT_PAYABLE");
    if (!isMinor(invoice.amountMinor) || !isCurrency(invoice.currency)) fail("INVOICE_INVALID");
    if (!provider.currencies.includes(invoice.currency))
      fail("PROVIDER_CURRENCY_UNSUPPORTED", { currency: invoice.currency });

    // Re-check after the await: a concurrent same-key checkout may have
    // claimed the key while the invoice was loading. Claim + insert below
    // is synchronous, so the provider can never be called twice per key.
    const racedId = this.byIdempotency.get(idemKey);
    if (racedId) {
      const a = this.attempts.get(racedId);
      if (a.invoiceId !== invoiceId || a.providerId !== providerId) fail("IDEMPOTENCY_CONFLICT");
      return { attempt: this.#view(a), deduplicated: true };
    }
    for (const a of this.attempts.values()) {
      if (a.tenantId === actor.tenantId && a.invoiceId === invoiceId && BLOCKING.includes(a.status))
        fail("ACTIVE_ATTEMPT_EXISTS", { attemptId: a.id, status: a.status });
    }
    this.#rateCheck(actor);

    const attempt = { id: this.idGen(), tenantId: actor.tenantId, payerId: actor.accountId,
      invoiceId, providerId, amountMinor: invoice.amountMinor, currency: invoice.currency,
      status: "awaiting_provider", providerSessionId: null, redirectUrl: null,
      mismatchCategory: null, quarantineReason: null, lastErrorCategory: null,
      createdAt: new Date(this.now()).toISOString(),
      expiresAtMs: this.now() + this.attemptTtlMs, verifiedAt: null };
    this.attempts.set(attempt.id, attempt);
    this.byIdempotency.set(idemKey, attempt.id);
    this.#event(attempt, "checkout_created");

    let result;
    try {
      result = await provider.adapter.createCheckout({
        attemptId: attempt.id, invoiceId, amountMinor: attempt.amountMinor,
        currency: attempt.currency, returnUrl: safeReturnUrl,
        idempotencyKey: `attempt:${attempt.id}` });
    } catch {
      attempt.status = "provider_error";
      attempt.lastErrorCategory = "provider_unavailable";
      this.#event(attempt, "provider_error");
      fail("PROVIDER_UNAVAILABLE", { attemptId: attempt.id });
    }
    if (!result || !isId(result.providerSessionId) || !PROVIDER_STATUSES.includes(result.status) ||
        (["pending", "requires_action"].includes(result.status) &&
         !(typeof result.redirectUrl === "string" && result.redirectUrl.startsWith("https://")))) {
      attempt.status = "provider_error";
      attempt.lastErrorCategory = "provider_bad_response";
      if (result && isId(result.providerSessionId)) attempt.providerSessionId = result.providerSessionId;
      this.#event(attempt, "provider_bad_response");
      fail("PROVIDER_BAD_RESPONSE", { attemptId: attempt.id });
    }
    attempt.providerSessionId = result.providerSessionId;
    attempt.redirectUrl = result.redirectUrl ?? null;
    // A success claim at checkout is a claim, not proof: verify decides.
    attempt.status = result.status === "succeeded" ? "awaiting_verification"
      : ["failed", "cancelled", "expired"].includes(result.status) ? result.status
      : "awaiting_verification";
    this.#event(attempt, "provider_session", { providerStatus: result.status });
    return { attempt: this.#view(attempt), deduplicated: false };
  }

  /* Step 112 main flow, part 2: buyer returns; the server asks the
     provider directly and settles only on an exact echo, exactly once. */
  async verify({ actor, attemptId, ...rest } = {}) {
    assertPayer(actor);
    assertNoForbiddenFields(rest);
    if (!isId(attemptId)) fail("VALIDATION_FAILED", { field: "attemptId" });
    const a = this.#owned(actor, attemptId);
    if (a.status === "verified_paid") return { attempt: this.#view(a), deduplicated: true };
    const provider = this.providers.get(a.providerId);
    if (!provider?.adapter.fetchStatus || !a.providerSessionId) {
      a.lastErrorCategory = provider?.adapter.fetchStatus ? "no_provider_session" : "verify_not_supported";
      if (a.status === "awaiting_verification") a.status = "pending_verification";
      this.#event(a, "verify_unavailable", { category: a.lastErrorCategory });
      return { attempt: this.#view(a), deduplicated: false };
    }
    let obs;
    try {
      obs = await provider.adapter.fetchStatus(
        { providerSessionId: a.providerSessionId, attemptId: a.id });
    } catch {
      // Lost verify answer: state stays honest and retryable, never paid.
      if (a.status === "awaiting_verification") a.status = "pending_verification";
      a.lastErrorCategory = "provider_unavailable";
      this.#event(a, "verify_lost");
      fail("PROVIDER_UNAVAILABLE", { attemptId: a.id });
    }
    if (!obs || !PROVIDER_STATUSES.includes(obs.status)) {
      a.lastErrorCategory = "provider_bad_response";
      this.#event(a, "verify_bad_response");
      fail("PROVIDER_BAD_RESPONSE", { attemptId: a.id });
    }
    this.#event(a, "verify_observed", { providerStatus: obs.status,
      ...(isMinor(obs.amountMinor) ? { amountMinor: obs.amountMinor } : {}) });

    if (obs.status !== "succeeded") {
      if (a.status !== "quarantined") {
        a.status = ["failed", "cancelled", "expired"].includes(obs.status)
          ? obs.status : "awaiting_verification";
      }
      return { attempt: this.#view(a), deduplicated: false };
    }
    // Success claim: exact echo or it is not proof.
    const mismatch =
      obs.amountMinor !== undefined && obs.amountMinor !== a.amountMinor ? "amount"
      : obs.currency !== undefined && obs.currency !== a.currency ? "currency"
      : obs.reference !== undefined && obs.reference !== a.invoiceId ? "reference"
      : obs.providerSessionId !== undefined && obs.providerSessionId !== a.providerSessionId ? "session"
      : null;
    if (mismatch) {
      a.status = "quarantined"; a.mismatchCategory = mismatch;
      if (a.quarantineReason !== "contradiction") a.quarantineReason = "mismatch";
      a.lastErrorCategory = `mismatch_${mismatch}`;
      this.#event(a, "quarantined", { category: mismatch });
      return { attempt: this.#view(a), deduplicated: false };
    }
    if (obs.amountMinor === undefined || obs.currency === undefined ||
        obs.reference === undefined || obs.providerSessionId === undefined) {
      if (a.status !== "quarantined") a.status = "pending_verification";
      a.lastErrorCategory = "echo_incomplete";
      return { attempt: this.#view(a), deduplicated: false };
    }
    if (["failed", "cancelled", "expired"].includes(a.status) || a.quarantineReason === "contradiction") {
      // Success after a terminal failure: human review, never auto-settle.
      a.status = "quarantined"; a.quarantineReason = "contradiction";
      a.lastErrorCategory = "contradiction";
      this.#event(a, "quarantined", { category: "contradiction" });
      return { attempt: this.#view(a), deduplicated: false };
    }
    return { attempt: this.#view(await this.#settle(a)), deduplicated: false };
  }

  async #settle(a) {
    if (!this.ledgerPort?.postDoubleEntry || !this.invoicePort.markPaid) {
      a.status = "settlement_pending";
      a.lastErrorCategory = "settlement_not_configured";
      this.#event(a, "settlement_blocked");
      return a;
    }
    const key = `attempt:${a.id}:settlement`;
    try {
      await this.ledgerPort.postDoubleEntry({ tenantId: a.tenantId, attemptId: a.id,
        invoiceId: a.invoiceId, amountMinor: a.amountMinor, currency: a.currency,
        idempotencyKey: key,
        entries: [
          { account: "provider_clearing", direction: "debit", amountMinor: a.amountMinor, currency: a.currency },
          { account: "invoice_receivable", direction: "credit", amountMinor: a.amountMinor, currency: a.currency },
        ] });
      await this.invoicePort.markPaid({ tenantId: a.tenantId, invoiceId: a.invoiceId,
        attemptId: a.id, amountMinor: a.amountMinor, currency: a.currency, idempotencyKey: key });
    } catch {
      a.status = "settlement_pending";
      a.lastErrorCategory = "settlement_failed";
      this.#event(a, "settlement_pending");
      fail("SETTLEMENT_PENDING", { attemptId: a.id });
    }
    a.status = "verified_paid";
    a.verifiedAt = new Date(this.now()).toISOString();
    a.mismatchCategory = null; a.lastErrorCategory = null; a.redirectUrl = null;
    this.#event(a, "settled");
    return a;
  }

  getAttempt({ actor, attemptId } = {}) {
    assertActor(actor);
    if (actor.role !== "platform_admin" && !PAYER_ROLES.includes(actor.role)) fail("FORBIDDEN");
    return this.#view(this.#owned(actor, attemptId));
  }
  listEvents({ actor, attemptId } = {}) {
    assertActor(actor);
    if (actor.role !== "platform_admin" && !PAYER_ROLES.includes(actor.role)) fail("FORBIDDEN");
    const a = this.#owned(actor, attemptId);
    return this.events.filter((e) => e.attemptId === a.id).map((e) => ({ ...e }));
  }
  counts() {
    const byStatus = {};
    for (const a of this.attempts.values()) byStatus[a.status] = (byStatus[a.status] ?? 0) + 1;
    return { attempts: this.attempts.size, events: this.events.length,
             providers: this.providers.size, byStatus };
  }
}
