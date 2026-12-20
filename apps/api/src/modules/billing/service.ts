/**
 * Billing service — prices, checkout, gateway payments, webhooks,
 * subscriptions, invoices, refunds, splits.
 *
 * Invariants (developer docs vol.01 ch.6 + architecture 04):
 *  1. Checkout totals are computed on the server from the price snapshot;
 *     a client-sent amount is never trusted, and later price changes do
 *     not alter an open checkout.
 *  2. Nothing unlocks without proof: a signature-verified webhook whose
 *     amount + currency exactly match the payment intent.
 *  3. No registered gateway (no merchant account) => GATEWAY_UNAVAILABLE.
 *     Honest failure, no fake success, no invented endpoints.
 *  4. Idempotency key on every money write, scoped tenant+principal+
 *     operation (SEC-17): another actor in the same tenant reusing a key
 *     gets their own record — never someone else's replay, never a
 *     conflict oracle. The principal is the acting account, except for
 *     ops-on-resource work (renew/refund) where it is the resource, so a
 *     retry by a different operator still dedupes instead of double-
 *     charging/refunding; those paths are permission-gated before the
 *     claim, so the replay is only ever shown to an authorized caller.
 *     Webhook events deduped by (gateway, eventId).
 *  5. Refunds go to the original payment method only (the gateway port
 *     has no destination input) and never exceed the captured amount.
 *  6. Split parts always sum exactly to the total (largest-remainder).
 *  7. Tenant + owner isolation: other tenants'/buyers' records do not exist.
 *
 * Mutations are serialized in-process here; the PostgreSQL store must use
 * one DB transaction per money movement (ADR-008).
 */
import { createHash, randomUUID } from "node:crypto";
import { BillingError } from "./errors.ts";
import {
  assertAmountMinor,
  assertBps,
  assertCurrency,
  assertId,
  computeSplit,
  computeTax,
  requireIdempotencyKey,
} from "./money.ts";
import type { SplitShare } from "./money.ts";
import { InMemoryBillingStore } from "./store.ts";
import type { BillingStore } from "./store.ts";
import type {
  ActorContext,
  BillingServiceConfig,
  CheckoutSession,
  Invoice,
  PaymentIntent,
  Price,
  PriceInterval,
  Refund,
  SplitRecord,
  Subscription,
  WebhookEventRecord,
} from "./types.ts";

/** Hard cap on a seller-configured trial; buyers never set trial length. */
export const MAX_TRIAL_DAYS = 90;

export const BILLING_PERMISSIONS = {
  read: "billing:read",
  /** Buyer actions: checkout, payment intent, subscription. */
  write: "billing:write",
  /** Seller/tenant-admin actions: prices, splits. Buyers must not hold this. */
  seller: "billing:seller",
  ops: "billing:ops",
} as const;

function stableStringify(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value) ?? "null";
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(",")}]`;
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${stableStringify(obj[k])}`).join(",")}}`;
}

function payloadHash(payload: unknown): string {
  return createHash("sha256").update(stableStringify(payload)).digest("hex");
}

/** Add one billing interval in UTC, clamping month-end (Jan 31 -> Feb 28). */
export function addInterval(from: Date, interval: PriceInterval): Date {
  const d = new Date(from.getTime());
  if (interval === "month" || interval === "year") {
    const months = interval === "month" ? 1 : 12;
    const day = d.getUTCDate();
    d.setUTCDate(1);
    d.setUTCMonth(d.getUTCMonth() + months);
    const lastDay = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate();
    d.setUTCDate(Math.min(day, lastDay));
    return d;
  }
  return d;
}

export class BillingService {
  private readonly store: BillingStore;
  private readonly config: BillingServiceConfig;
  private lock: Promise<unknown> = Promise.resolve();
  // SEC-29: process-local claims for operations whose external call
  // runs unlocked (webhook event/intent). Crash-safe because the
  // gateway/ledger calls carry idempotency keys and a retry after
  // restart re-claims cleanly.
  private inFlight = new Set<string>();

  constructor(config: BillingServiceConfig, store: BillingStore = new InMemoryBillingStore()) {
    this.config = config;
    this.store = store;
  }

  private now(): Date {
    return this.config.now ? this.config.now() : new Date();
  }

  private nowIso(): string {
    return this.now().toISOString();
  }

  private newId(prefix: string): string {
    return this.config.newId ? this.config.newId(prefix) : `${prefix}_${randomUUID()}`;
  }

  private assertEnabled(): void {
    if (this.config.enabled === false) throw new BillingError("BILLING_DISABLED");
  }

  private withLock<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.lock.then(fn, fn);
    this.lock = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  private has(actor: ActorContext, permission: string): boolean {
    return actor.permissions.includes(permission);
  }

  /**
   * SEC-17 scope key: tenant + principal + operation + key, JSON-encoded
   * so no component can forge another scope with separator characters.
   * Operation comes from the payload's own `op`, so claim and record can
   * never disagree about it.
   */
  private operationScopeKey(
    actor: ActorContext,
    principal: string,
    idempotencyKey: string,
    payload: { op: string },
  ): string {
    return JSON.stringify([actor.tenantId, principal, payload.op, idempotencyKey]);
  }

  private claimOperation<T extends { id: string }>(
    actor: ActorContext,
    principal: string,
    idempotencyKey: string,
    payload: { op: string },
    lookup: (recordId: string) => T | undefined,
  ): T | null {
    const existing = this.store.operationIndex.get(
      this.operationScopeKey(actor, principal, idempotencyKey, payload),
    );
    if (!existing) return null;
    if (existing.payloadHash !== payloadHash(payload)) {
      throw new BillingError("IDEMPOTENCY_CONFLICT", { idempotencyKey });
    }
    return lookup(existing.recordId) ?? null;
  }

  private recordOperation(
    actor: ActorContext,
    principal: string,
    idempotencyKey: string,
    payload: { op: string },
    recordId: string,
  ): void {
    this.store.operationIndex.set(this.operationScopeKey(actor, principal, idempotencyKey, payload), {
      payloadHash: payloadHash(payload),
      recordId,
    });
  }

  /** Scoped key handed to the gateway, so two actors sharing a raw key
   *  never collide at the provider either. */
  private gatewayIdempotencyKey(actor: ActorContext, principal: string, op: string, key: string): string {
    return createHash("sha256")
      .update(JSON.stringify([actor.tenantId, principal, op, key]))
      .digest("hex");
  }

  // -- prices ------------------------------------------------------------------

  /**
   * Create a price. Prices are immutable: changing an amount means a new
   * price (version+1 for the same productRef+interval+currency), so open
   * checkouts and existing subscriptions keep the amount they agreed to.
   */
  async createPrice(
    actor: ActorContext,
    input: {
      productRef: string;
      currency: string;
      amountMinor: number;
      interval: PriceInterval;
      taxRateBps?: number;
      taxInclusive?: boolean;
      /** Seller/ops-defined trial for this plan (0..MAX_TRIAL_DAYS). */
      trialDays?: number;
    },
  ): Promise<Price> {
    this.assertEnabled();
    if (!this.has(actor, BILLING_PERMISSIONS.ops) && !this.has(actor, BILLING_PERMISSIONS.seller)) {
      throw new BillingError("FORBIDDEN");
    }
    const productRef = assertId(input.productRef, "productRef");
    const currency = assertCurrency(input.currency);
    const amountMinor = assertAmountMinor(input.amountMinor);
    if (!["one_time", "month", "year"].includes(input.interval)) {
      throw new BillingError("VALIDATION_FAILED", { field: "interval" });
    }
    const taxRateBps = assertBps(input.taxRateBps ?? 0, "taxRateBps");
    const trialDays = input.trialDays ?? 0;
    if (
      !Number.isSafeInteger(trialDays) ||
      trialDays < 0 ||
      trialDays > MAX_TRIAL_DAYS ||
      (trialDays > 0 && input.interval === "one_time")
    ) {
      throw new BillingError("VALIDATION_FAILED", { field: "trialDays" });
    }
    return this.withLock(async () => {
      let version = 1;
      for (const p of this.store.prices.values()) {
        if (
          p.tenantId === actor.tenantId &&
          p.productRef === productRef &&
          p.interval === input.interval &&
          p.currency === currency
        ) {
          version = Math.max(version, p.version + 1);
        }
      }
      const price: Price = {
        id: this.newId("price"),
        tenantId: actor.tenantId,
        productRef,
        currency,
        amountMinor,
        interval: input.interval,
        taxRateBps,
        taxInclusive: input.taxInclusive === true,
        trialDays,
        active: true,
        version,
        createdAt: this.nowIso(),
      };
      this.store.prices.set(price.id, price);
      return price;
    });
  }

  async deactivatePrice(actor: ActorContext, priceId: string): Promise<Price> {
    if (!this.has(actor, BILLING_PERMISSIONS.ops) && !this.has(actor, BILLING_PERMISSIONS.seller)) {
      throw new BillingError("FORBIDDEN");
    }
    return this.withLock(async () => {
      const price = this.store.prices.get(priceId);
      if (!price || price.tenantId !== actor.tenantId) {
        throw new BillingError("PRICE_NOT_FOUND", { priceId });
      }
      price.active = false;
      return price;
    });
  }

  async listPrices(
    actor: ActorContext,
    page: { limit?: number; cursor?: string; activeOnly?: boolean } = {},
  ): Promise<{ items: Price[]; nextCursor: string | null }> {
    const limit = Math.min(Math.max(page.limit ?? 50, 1), 100);
    const offset = page.cursor ? Number.parseInt(page.cursor, 10) : 0;
    if (!Number.isSafeInteger(offset) || offset < 0) {
      throw new BillingError("VALIDATION_FAILED", { field: "cursor" });
    }
    const rows = [...this.store.prices.values()].filter(
      (p) => p.tenantId === actor.tenantId && (page.activeOnly === false || p.active),
    );
    const items = rows.slice(offset, offset + limit);
    const nextOffset = offset + items.length;
    return { items, nextCursor: nextOffset < rows.length ? String(nextOffset) : null };
  }

  private activePrice(tenantId: string, priceId: string): Price {
    const price = this.store.prices.get(priceId);
    if (!price || price.tenantId !== tenantId || !price.active) {
      throw new BillingError("PRICE_NOT_FOUND", { priceId });
    }
    return price;
  }

  // -- checkout ------------------------------------------------------------------

  /** Server-computed snapshot: subtotal, tax and total are all visible up front. */
  async createCheckout(
    actor: ActorContext,
    input: { priceId: string; subscriptionId?: string; idempotencyKey: string },
  ): Promise<CheckoutSession> {
    this.assertEnabled();
    const key = requireIdempotencyKey(input.idempotencyKey);
    const payload = {
      op: "checkout.create",
      buyer: actor.accountId,
      priceId: input.priceId,
      subscriptionId: input.subscriptionId ?? null,
    };
    return this.withLock(async () => {
      const replay = this.claimOperation(actor, `account:${actor.accountId}`, key, payload, (id) =>
        this.store.checkouts.get(id),
      );
      if (replay) return replay;
      const price = this.activePrice(actor.tenantId, input.priceId);
      if (input.subscriptionId) {
        const sub = this.store.subscriptions.get(input.subscriptionId);
        if (!sub || sub.tenantId !== actor.tenantId || sub.accountId !== actor.accountId) {
          throw new BillingError("CHECKOUT_INVALID", { reason: "subscription_not_found" });
        }
        if (sub.priceId !== price.id) {
          throw new BillingError("CHECKOUT_INVALID", { reason: "subscription_price_mismatch" });
        }
      }
      const tax = computeTax(price.amountMinor, price.taxRateBps, price.taxInclusive);
      const ttlMinutes = this.config.checkoutTtlMinutes ?? 30;
      const checkout: CheckoutSession = {
        id: this.newId("chk"),
        tenantId: actor.tenantId,
        buyerAccountId: actor.accountId,
        priceId: price.id,
        subscriptionId: input.subscriptionId ?? null,
        currency: price.currency,
        subtotalMinor: tax.subtotalMinor,
        taxMinor: tax.taxMinor,
        totalMinor: tax.totalMinor,
        status: "open",
        expiresAt: new Date(this.now().getTime() + ttlMinutes * 60_000).toISOString(),
        createdAt: this.nowIso(),
        updatedAt: this.nowIso(),
      };
      this.store.checkouts.set(checkout.id, checkout);
      this.recordOperation(actor, `account:${actor.accountId}`, key, payload, checkout.id);
      return checkout;
    });
  }

  /** Existence + ownership only (no status): the pre-replay check. */
  private checkoutForBuyer(actor: ActorContext, checkoutId: string): CheckoutSession {
    const checkout = this.store.checkouts.get(checkoutId);
    if (
      !checkout ||
      checkout.tenantId !== actor.tenantId ||
      (checkout.buyerAccountId !== actor.accountId && !this.has(actor, BILLING_PERMISSIONS.ops))
    ) {
      throw new BillingError("CHECKOUT_INVALID", { reason: "checkout_not_found" });
    }
    return checkout;
  }

  private openCheckoutForBuyer(actor: ActorContext, checkoutId: string): CheckoutSession {
    const checkout = this.checkoutForBuyer(actor, checkoutId);
    if (checkout.status === "open" && this.nowIso() > checkout.expiresAt) {
      checkout.status = "expired";
      checkout.updatedAt = this.nowIso();
    }
    if (checkout.status !== "open") {
      throw new BillingError("CHECKOUT_INVALID", { status: checkout.status });
    }
    return checkout;
  }

  // -- payment intents + webhooks ------------------------------------------------

  /**
   * Create a payment intent at a registered gateway for the checkout's
   * server-computed total. Unregistered gateway (no merchant account)
   * fails honestly; the client never supplies the amount.
   */
  async createPaymentIntent(
    actor: ActorContext,
    input: { checkoutSessionId: string; gatewayId: string; idempotencyKey: string },
  ): Promise<PaymentIntent & { redirectUrl?: string; clientSecret?: string }> {
    this.assertEnabled();
    const key = requireIdempotencyKey(input.idempotencyKey);
    const gatewayId = assertId(input.gatewayId, "gatewayId");
    const payload = { op: "payment.create", checkoutSessionId: input.checkoutSessionId, gatewayId };
    // SEC-29 claim -> call -> settle: state is claimed under the
    // lock, the gateway call happens UNLOCKED (a slow gateway must
    // not stall every tenant's money operations), and the result is
    // settled under the lock. The intent + operation record exist
    // before the call, so a concurrent retry replays the claimed
    // intent instead of creating a second charge; the gateway also
    // receives a scoped idempotency key.
    const claimed = await this.withLock(async () => {
      // Ownership before replay (SEC-17): the checkout must be the
      // actor's (or ops) before any stored intent is shown back. The
      // principal is the buyer, so an ops-created intent still dedupes
      // for the buyer's own retry with the same key.
      const owned = this.checkoutForBuyer(actor, input.checkoutSessionId);
      const principal = `account:${owned.buyerAccountId}`;
      const replay = this.claimOperation(actor, principal, key, payload, (id) =>
        this.store.paymentIntents.get(id),
      );
      if (replay) return { replay };
      const checkout = this.openCheckoutForBuyer(actor, input.checkoutSessionId);
      const gateway = this.config.gateways[gatewayId];
      if (!gateway) {
        throw new BillingError("GATEWAY_UNAVAILABLE", {
          gatewayId,
          reason: "gateway_not_configured",
        });
      }
      const intent: PaymentIntent = {
        id: this.newId("pay"),
        tenantId: actor.tenantId,
        checkoutSessionId: checkout.id,
        gatewayId,
        gatewayRef: null,
        amountMinor: checkout.totalMinor,
        currency: checkout.currency,
        status: "requires_payment",
        createdAt: this.nowIso(),
        updatedAt: this.nowIso(),
      };
      this.store.paymentIntents.set(intent.id, intent);
      this.recordOperation(actor, principal, key, payload, intent.id);
      return { intent, gateway, checkout, principal };
    });
    if (claimed.replay) return claimed.replay;
    const { intent, gateway, checkout, principal } = claimed;
    let created;
    try {
      created = await gateway.createPayment({
        amountMinor: intent.amountMinor,
        currency: intent.currency,
        idempotencyKey: this.gatewayIdempotencyKey(actor, principal, payload.op, key),
        metadata: { checkoutSessionId: checkout.id, tenantId: actor.tenantId },
      });
    } catch {
      await this.withLock(async () => {
        if (intent.status === "requires_payment") {
          intent.status = "failed";
          intent.updatedAt = this.nowIso();
        }
      });
      throw new BillingError("GATEWAY_UNAVAILABLE", { gatewayId, paymentIntentId: intent.id });
    }
    return this.withLock(async () => {
      intent.gatewayRef = created.gatewayRef;
      if (intent.status === "requires_payment") intent.status = "processing";
      intent.updatedAt = this.nowIso();
      return { ...intent, redirectUrl: created.redirectUrl, clientSecret: created.clientSecret };
    });
  }

  private nextInvoiceNumber(tenantId: string): string {
    const next = (this.store.invoiceSequences.get(tenantId) ?? 0) + 1;
    this.store.invoiceSequences.set(tenantId, next);
    return `INV-${String(next).padStart(6, "0")}`;
  }

  private issuePaidInvoice(input: {
    tenantId: string;
    accountId: string;
    subscriptionId: string | null;
    checkout: CheckoutSession;
    paymentIntentId: string;
    productRef: string;
  }): Invoice {
    const invoice: Invoice = {
      id: this.newId("inv"),
      tenantId: input.tenantId,
      accountId: input.accountId,
      number: this.nextInvoiceNumber(input.tenantId),
      subscriptionId: input.subscriptionId,
      checkoutSessionId: input.checkout.id,
      paymentIntentId: input.paymentIntentId,
      currency: input.checkout.currency,
      lines: [{ description: input.productRef, amountMinor: input.checkout.subtotalMinor }],
      subtotalMinor: input.checkout.subtotalMinor,
      taxMinor: input.checkout.taxMinor,
      totalMinor: input.checkout.totalMinor,
      amountPaidMinor: input.checkout.totalMinor,
      amountRefundedMinor: 0,
      status: "paid",
      issuedAt: this.nowIso(),
      voidReason: null,
      replacesInvoiceId: null,
      createdAt: this.nowIso(),
      updatedAt: this.nowIso(),
    };
    this.store.invoices.set(invoice.id, invoice);
    return invoice;
  }

  /**
   * Handle a gateway webhook. Signature verification is the gateway
   * adapter's job and happens before anything is trusted; then the event
   * is deduped, the amount is matched exactly, the ledger is recorded,
   * and only then is the payment marked succeeded and an invoice issued.
   * This endpoint is authenticated by signature, not by a user session.
   */
  async handleWebhook(
    gatewayId: string,
    input: { rawBody: string; signature: string },
  ): Promise<{
    status: "processed" | "duplicate";
    paymentIntentId: string | null;
    invoiceId: string | null;
  }> {
    this.assertEnabled();
    const gateway = this.config.gateways[gatewayId];
    if (!gateway) {
      throw new BillingError("GATEWAY_UNAVAILABLE", { gatewayId, reason: "gateway_not_configured" });
    }
    let event;
    try {
      event = await gateway.verifyWebhook(input);
    } catch {
      throw new BillingError("WEBHOOK_SIGNATURE_INVALID", { gatewayId });
    }
    // SEC-29 claim -> ledger (unlocked) -> settle. The claim marks
    // this event AND this intent in-flight, so a concurrent duplicate
    // delivery (same or different event id) cannot double-record the
    // ledger or double-issue the invoice while the first is settling.
    const eventClaim = `event:${gatewayId}:${event.eventId}`;
    const claimed = await this.withLock(async () => {
      const already = this.store.webhookEvents.find(
        (e) => e.gatewayId === gatewayId && e.eventId === event.eventId && e.status === "processed",
      );
      const intent = [...this.store.paymentIntents.values()].find(
        (p) => p.gatewayId === gatewayId && p.gatewayRef === event.gatewayRef,
      );
      if (already || this.inFlight.has(eventClaim) ||
          (intent && this.inFlight.has(`intent:${intent.id}`))) {
        this.store.webhookEvents.push({
          id: this.newId("whe"),
          gatewayId,
          eventId: event.eventId,
          type: event.type,
          gatewayRef: event.gatewayRef,
          status: "duplicate",
          receivedAt: this.nowIso(),
        });
        return { done: { status: "duplicate" as const, paymentIntentId: intent?.id ?? null, invoiceId: null } };
      }
      if (!intent) {
        this.recordWebhook(gatewayId, event, "unknown_payment");
        throw new BillingError("PAYMENT_NOT_FOUND", { gatewayRef: event.gatewayRef });
      }
      if (event.amountMinor !== intent.amountMinor || event.currency !== intent.currency) {
        this.recordWebhook(gatewayId, event, "amount_mismatch");
        // SEC-28: never return the expected amount/currency — a
        // caller probing amounts must not learn the right answer.
        throw new BillingError("PAYMENT_AMOUNT_MISMATCH", {
          paymentIntentId: intent.id,
        });
      }
      if (intent.status === "succeeded" && event.type === "payment.succeeded") {
        this.recordWebhook(gatewayId, event, "duplicate");
        return { done: { status: "duplicate" as const, paymentIntentId: intent.id, invoiceId: null } };
      }
      if (event.type === "payment.failed") {
        if (intent.status !== "succeeded") {
          intent.status = "failed";
          intent.updatedAt = this.nowIso();
        }
        // Checkout stays open until expiry so the buyer can retry payment.
        this.recordWebhook(gatewayId, event, "processed");
        return { done: { status: "processed" as const, paymentIntentId: intent.id, invoiceId: null } };
      }
      const checkout = this.store.checkouts.get(intent.checkoutSessionId);
      if (!checkout) throw new BillingError("CHECKOUT_INVALID", { reason: "checkout_missing" });
      this.inFlight.add(eventClaim);
      this.inFlight.add(`intent:${intent.id}`);
      return { intent, checkout };
    });
    if (claimed.done) return claimed.done;
    const { intent, checkout } = claimed;
    try {
      // Ledger first, unlocked (SEC-29): if recording fails, nothing
      // is marked succeeded and the gateway's retry can complete the
      // flow (no fake paid state). The ledger key is per-event, so a
      // retry after a crash here is idempotent at the ledger too.
      if (this.config.ledger) {
        await this.config.ledger.recordPayment({
          tenantId: intent.tenantId,
          amountMinor: intent.amountMinor,
          currency: intent.currency,
          reference: checkout.id,
          idempotencyKey: `webhook:${gatewayId}:${event.eventId}`,
        });
      }
    } catch (err) {
      this.inFlight.delete(eventClaim);
      this.inFlight.delete(`intent:${intent.id}`);
      throw err;
    }
    return this.withLock(async () => {
      this.inFlight.delete(eventClaim);
      this.inFlight.delete(`intent:${intent.id}`);
      if (intent.status === "succeeded") {
        this.recordWebhook(gatewayId, event, "duplicate");
        return { status: "duplicate" as const, paymentIntentId: intent.id, invoiceId: null };
      }
      intent.status = "succeeded";
      intent.updatedAt = this.nowIso();
      checkout.status = "completed";
      checkout.updatedAt = this.nowIso();
      const price = this.store.prices.get(checkout.priceId);
      const invoice = this.issuePaidInvoice({
        tenantId: intent.tenantId,
        accountId: checkout.buyerAccountId,
        subscriptionId: checkout.subscriptionId,
        checkout,
        paymentIntentId: intent.id,
        productRef: price?.productRef ?? checkout.priceId,
      });
      if (checkout.subscriptionId) {
        const sub = this.store.subscriptions.get(checkout.subscriptionId);
        if (sub && (sub.status === "incomplete" || sub.status === "past_due")) {
          const interval = price?.interval ?? "month";
          sub.status = "active";
          sub.currentPeriodStart = this.nowIso();
          sub.currentPeriodEnd = addInterval(this.now(), interval).toISOString();
          sub.failedRenewals = 0;
          sub.updatedAt = this.nowIso();
        }
      }
      this.recordWebhook(gatewayId, event, "processed");
      return { status: "processed" as const, paymentIntentId: intent.id, invoiceId: invoice.id };
    });
  }

  private recordWebhook(
    gatewayId: string,
    event: { eventId: string; type: WebhookEventRecord["type"]; gatewayRef: string },
    status: WebhookEventRecord["status"],
  ): void {
    this.store.webhookEvents.push({
      id: this.newId("whe"),
      gatewayId,
      eventId: event.eventId,
      type: event.type,
      gatewayRef: event.gatewayRef,
      status,
      receivedAt: this.nowIso(),
    });
  }

  // -- subscriptions ---------------------------------------------------------------

  /**
   * Create a subscription. Trial length comes ONLY from the seller-set
   * price (`price.trialDays`) — there is deliberately no trial input, so
   * a buyer cannot request 365 free days (Wave9 trial abuse). A trial is
   * granted at most once per account per productRef ever: cancel/expire
   * and re-subscribe (even on a new price version) starts `incomplete`
   * and must pay. Without a trial it starts `incomplete` and only a
   * verified payment (checkout with subscriptionId) activates it —
   * entitlement never precedes proof.
   */
  async createSubscription(
    actor: ActorContext,
    input: { priceId: string; idempotencyKey: string },
  ): Promise<Subscription> {
    this.assertEnabled();
    const key = requireIdempotencyKey(input.idempotencyKey);
    const payload = { op: "subscription.create", accountId: actor.accountId, priceId: input.priceId };
    return this.withLock(async () => {
      const replay = this.claimOperation(actor, `account:${actor.accountId}`, key, payload, (id) =>
        this.store.subscriptions.get(id),
      );
      if (replay) return replay;
      const price = this.activePrice(actor.tenantId, input.priceId);
      if (price.interval === "one_time") {
        throw new BillingError("SUBSCRIPTION_STATE_INVALID", { reason: "one_time_price" });
      }
      // Same account + product: no parallel entitled subscription, and no
      // second trial ever (trialEndsAt is retained as the used record).
      let trialAlreadyUsed = false;
      for (const sub of this.store.subscriptions.values()) {
        if (sub.tenantId !== actor.tenantId || sub.accountId !== actor.accountId) continue;
        const subPrice = this.store.prices.get(sub.priceId);
        if (!subPrice || subPrice.productRef !== price.productRef) continue;
        if (sub.trialEndsAt !== null) trialAlreadyUsed = true;
        if (["trialing", "active", "past_due"].includes(sub.status)) {
          throw new BillingError("SUBSCRIPTION_STATE_INVALID", {
            reason: "duplicate_active_subscription",
            subscriptionId: sub.id,
            status: sub.status,
          });
        }
      }
      const trialDays = trialAlreadyUsed ? 0 : price.trialDays;
      const now = this.now();
      const trialEndsAt =
        trialDays > 0 ? new Date(now.getTime() + trialDays * 86_400_000).toISOString() : null;
      const sub: Subscription = {
        id: this.newId("sub"),
        tenantId: actor.tenantId,
        accountId: actor.accountId,
        priceId: price.id,
        status: trialDays > 0 ? "trialing" : "incomplete",
        currentPeriodStart: now.toISOString(),
        currentPeriodEnd: trialEndsAt ?? now.toISOString(),
        trialEndsAt,
        cancelAtPeriodEnd: false,
        failedRenewals: 0,
        createdAt: this.nowIso(),
        updatedAt: this.nowIso(),
      };
      this.store.subscriptions.set(sub.id, sub);
      this.recordOperation(actor, `account:${actor.accountId}`, key, payload, sub.id);
      return sub;
    });
  }

  private accessibleSubscription(actor: ActorContext, subscriptionId: string): Subscription {
    const sub = this.store.subscriptions.get(subscriptionId);
    if (
      !sub ||
      sub.tenantId !== actor.tenantId ||
      (sub.accountId !== actor.accountId && !this.has(actor, BILLING_PERMISSIONS.ops))
    ) {
      throw new BillingError("SUBSCRIPTION_STATE_INVALID", { reason: "subscription_not_found" });
    }
    return sub;
  }

  async cancelSubscription(
    actor: ActorContext,
    subscriptionId: string,
    input: { atPeriodEnd: boolean },
  ): Promise<Subscription> {
    this.assertEnabled();
    return this.withLock(async () => {
      const sub = this.accessibleSubscription(actor, subscriptionId);
      if (sub.status === "cancelled" || sub.status === "expired") {
        throw new BillingError("SUBSCRIPTION_STATE_INVALID", { status: sub.status });
      }
      if (input.atPeriodEnd && (sub.status === "active" || sub.status === "trialing")) {
        // Benefit continues until period end; that end date is on the record.
        sub.cancelAtPeriodEnd = true;
      } else {
        sub.status = "cancelled";
        sub.cancelAtPeriodEnd = false;
      }
      sub.updatedAt = this.nowIso();
      return sub;
    });
  }

  /**
   * Record a renewal charge outcome (called by the renewal worker after
   * the gateway answers). Success extends the period and issues a paid
   * invoice; failure moves to past_due with grace, then expired after
   * the configured number of failed renewals. A subscription set to
   * cancel at period end is cancelled instead of charged.
   */
  async renewSubscription(
    actor: ActorContext,
    subscriptionId: string,
    input: { paymentSucceeded: boolean; idempotencyKey: string },
  ): Promise<Subscription> {
    this.assertEnabled();
    if (!this.has(actor, BILLING_PERMISSIONS.ops)) throw new BillingError("FORBIDDEN");
    const key = requireIdempotencyKey(input.idempotencyKey);
    const payload = { op: "subscription.renew", subscriptionId, paymentSucceeded: input.paymentSucceeded };
    // Ops-on-resource: principal is the subscription, so any operator's
    // retry with the same key dedupes (ops permission checked above).
    const principal = `resource:subscription:${subscriptionId}`;
    return this.withLock(async () => {
      const replay = this.claimOperation(actor, principal, key, payload, (id) =>
        this.store.subscriptions.get(id),
      );
      if (replay) return replay;
      const sub = this.accessibleSubscription(actor, subscriptionId);
      if (!["trialing", "active", "past_due"].includes(sub.status)) {
        throw new BillingError("SUBSCRIPTION_STATE_INVALID", { status: sub.status });
      }
      if (sub.cancelAtPeriodEnd) {
        sub.status = "cancelled";
        sub.cancelAtPeriodEnd = false;
        sub.updatedAt = this.nowIso();
        this.recordOperation(actor, principal, key, payload, sub.id);
        return sub;
      }
      const price = this.store.prices.get(sub.priceId);
      if (!price) throw new BillingError("PRICE_NOT_FOUND", { priceId: sub.priceId });
      if (input.paymentSucceeded) {
        const tax = computeTax(price.amountMinor, price.taxRateBps, price.taxInclusive);
        const periodStart = this.now();
        sub.status = "active";
        sub.currentPeriodStart = periodStart.toISOString();
        sub.currentPeriodEnd = addInterval(periodStart, price.interval).toISOString();
        // trialEndsAt is NOT cleared: it is the permanent trial-used
        // record that blocks a repeat trial after cancel + re-subscribe.
        sub.failedRenewals = 0;
        sub.updatedAt = this.nowIso();
        const invoice: Invoice = {
          id: this.newId("inv"),
          tenantId: sub.tenantId,
          accountId: sub.accountId,
          number: this.nextInvoiceNumber(sub.tenantId),
          subscriptionId: sub.id,
          checkoutSessionId: null,
          paymentIntentId: null,
          currency: price.currency,
          lines: [{ description: price.productRef, amountMinor: tax.subtotalMinor }],
          subtotalMinor: tax.subtotalMinor,
          taxMinor: tax.taxMinor,
          totalMinor: tax.totalMinor,
          amountPaidMinor: tax.totalMinor,
          amountRefundedMinor: 0,
          status: "paid",
          issuedAt: this.nowIso(),
          voidReason: null,
          replacesInvoiceId: null,
          createdAt: this.nowIso(),
          updatedAt: this.nowIso(),
        };
        this.store.invoices.set(invoice.id, invoice);
      } else {
        sub.failedRenewals += 1;
        const maxFailed = this.config.maxFailedRenewals ?? 3;
        sub.status = sub.failedRenewals >= maxFailed ? "expired" : "past_due";
        sub.updatedAt = this.nowIso();
      }
      this.recordOperation(actor, principal, key, payload, sub.id);
      return sub;
    });
  }

  /** Entitlement right now: paid/trialing period, cancel-at-period-end tail, or past-due grace. */
  async hasEntitlement(actor: ActorContext, subscriptionId: string): Promise<boolean> {
    const sub = this.accessibleSubscription(actor, subscriptionId);
    const now = this.nowIso();
    if (sub.status === "trialing" || sub.status === "active") {
      return now <= sub.currentPeriodEnd;
    }
    if (sub.status === "past_due") {
      const graceDays = this.config.pastDueGraceDays ?? 7;
      const graceEnd = new Date(
        new Date(sub.currentPeriodEnd).getTime() + graceDays * 86_400_000,
      ).toISOString();
      return now <= graceEnd;
    }
    if (sub.status === "cancelled" && sub.cancelAtPeriodEnd) {
      return now <= sub.currentPeriodEnd;
    }
    return false;
  }

  // -- invoices --------------------------------------------------------------------

  private accessibleInvoice(actor: ActorContext, invoiceId: string): Invoice {
    const invoice = this.store.invoices.get(invoiceId);
    if (
      !invoice ||
      invoice.tenantId !== actor.tenantId ||
      (invoice.accountId !== actor.accountId && !this.has(actor, BILLING_PERMISSIONS.ops))
    ) {
      throw new BillingError("INVOICE_NOT_FOUND", { invoiceId });
    }
    return invoice;
  }

  async getInvoice(actor: ActorContext, invoiceId: string): Promise<Invoice> {
    return this.accessibleInvoice(actor, assertId(invoiceId, "invoiceId"));
  }

  async listInvoices(
    actor: ActorContext,
    page: { limit?: number; cursor?: string } = {},
  ): Promise<{ items: Invoice[]; nextCursor: string | null }> {
    const limit = Math.min(Math.max(page.limit ?? 50, 1), 100);
    const offset = page.cursor ? Number.parseInt(page.cursor, 10) : 0;
    if (!Number.isSafeInteger(offset) || offset < 0) {
      throw new BillingError("VALIDATION_FAILED", { field: "cursor" });
    }
    const rows = [...this.store.invoices.values()].filter(
      (i) =>
        i.tenantId === actor.tenantId &&
        (i.accountId === actor.accountId || this.has(actor, BILLING_PERMISSIONS.ops)),
    );
    const items = rows.slice(offset, offset + limit);
    const nextOffset = offset + items.length;
    return { items, nextCursor: nextOffset < rows.length ? String(nextOffset) : null };
  }

  /** Void an unpaid invoice. Paid invoices are corrected by reissue, never edited. */
  async voidInvoice(actor: ActorContext, invoiceId: string, reason: string): Promise<Invoice> {
    if (!this.has(actor, BILLING_PERMISSIONS.ops)) throw new BillingError("FORBIDDEN");
    const voidReason = assertId(reason, "reason");
    return this.withLock(async () => {
      const invoice = this.accessibleInvoice(actor, invoiceId);
      if (invoice.status === "void") return invoice;
      if (invoice.status !== "draft" && invoice.status !== "open") {
        throw new BillingError("VALIDATION_FAILED", {
          reason: "only_unpaid_invoice_can_be_voided",
          status: invoice.status,
        });
      }
      invoice.status = "void";
      invoice.voidReason = voidReason;
      invoice.updatedAt = this.nowIso();
      return invoice;
    });
  }

  /**
   * Correct an invoice: the old one is voided (kept, marked) and a new
   * open invoice replaces it, linked by replacesInvoiceId. Amounts are
   * recomputed from the corrected lines + tax, never hand-edited totals.
   */
  async reissueInvoice(
    actor: ActorContext,
    invoiceId: string,
    input: { lines: { description: string; amountMinor: number }[]; taxRateBps: number; reason: string },
  ): Promise<Invoice> {
    if (!this.has(actor, BILLING_PERMISSIONS.ops)) throw new BillingError("FORBIDDEN");
    const reason = assertId(input.reason, "reason");
    assertBps(input.taxRateBps, "taxRateBps");
    if (!Array.isArray(input.lines) || input.lines.length === 0) {
      throw new BillingError("VALIDATION_FAILED", { field: "lines" });
    }
    for (const line of input.lines) {
      assertId(line.description, "description");
      assertAmountMinor(line.amountMinor, "lines.amountMinor");
    }
    return this.withLock(async () => {
      const old = this.accessibleInvoice(actor, invoiceId);
      if (old.status === "void") {
        throw new BillingError("VALIDATION_FAILED", { reason: "invoice_already_void" });
      }
      const subtotalMinor = input.lines.reduce((sum, l) => sum + l.amountMinor, 0);
      const tax = computeTax(subtotalMinor, input.taxRateBps, false);
      old.status = "void";
      old.voidReason = reason;
      old.updatedAt = this.nowIso();
      const invoice: Invoice = {
        id: this.newId("inv"),
        tenantId: old.tenantId,
        accountId: old.accountId,
        number: this.nextInvoiceNumber(old.tenantId),
        subscriptionId: old.subscriptionId,
        checkoutSessionId: old.checkoutSessionId,
        paymentIntentId: null,
        currency: old.currency,
        lines: input.lines.map((l) => ({ ...l })),
        subtotalMinor: tax.subtotalMinor,
        taxMinor: tax.taxMinor,
        totalMinor: tax.totalMinor,
        amountPaidMinor: 0,
        amountRefundedMinor: 0,
        status: "open",
        issuedAt: this.nowIso(),
        voidReason: null,
        replacesInvoiceId: old.id,
        createdAt: this.nowIso(),
        updatedAt: this.nowIso(),
      };
      this.store.invoices.set(invoice.id, invoice);
      return invoice;
    });
  }

  // -- refunds -----------------------------------------------------------------------

  /**
   * Refund a succeeded payment through its gateway, back to the original
   * method. Cumulative refunds can never exceed the captured amount.
   * Gateway failure leaves an honest `failed` refund record.
   */
  async createRefund(
    actor: ActorContext,
    input: { paymentIntentId: string; amountMinor: number; reason: string; idempotencyKey: string },
  ): Promise<Refund> {
    this.assertEnabled();
    if (!this.has(actor, BILLING_PERMISSIONS.ops)) throw new BillingError("FORBIDDEN");
    const amountMinor = assertAmountMinor(input.amountMinor);
    const reason = assertId(input.reason, "reason");
    const key = requireIdempotencyKey(input.idempotencyKey);
    const payload = { op: "refund.create", paymentIntentId: input.paymentIntentId, amountMinor, reason };
    // Ops-on-resource principal (see renew): cross-operator retry dedupes.
    const principal = `resource:payment-intent:${input.paymentIntentId}`;
    // SEC-29 claim -> gateway (unlocked) -> settle. Pending refunds
    // count against the captured amount at claim time, so two
    // concurrent refunds cannot both pass the cap while their
    // gateway calls are in flight.
    const claimed = await this.withLock(async () => {
      const replay = this.claimOperation(actor, principal, key, payload, (id) =>
        this.store.refunds.get(id),
      );
      if (replay) return { replay };
      const intent = this.store.paymentIntents.get(input.paymentIntentId);
      if (!intent || intent.tenantId !== actor.tenantId) {
        throw new BillingError("PAYMENT_NOT_FOUND", { paymentIntentId: input.paymentIntentId });
      }
      if (intent.status !== "succeeded" || !intent.gatewayRef) {
        throw new BillingError("REFUND_NOT_ALLOWED", { status: intent.status });
      }
      const alreadyRefunded = [...this.store.refunds.values()]
        .filter((r) => r.paymentIntentId === intent.id &&
          (r.status === "succeeded" || r.status === "pending"))
        .reduce((sum, r) => sum + r.amountMinor, 0);
      if (alreadyRefunded + amountMinor > intent.amountMinor) {
        throw new BillingError("REFUND_NOT_ALLOWED", {
          reason: "exceeds_captured_amount",
          capturedMinor: intent.amountMinor,
          alreadyRefundedMinor: alreadyRefunded,
          requestedMinor: amountMinor,
        });
      }
      const gateway = this.config.gateways[intent.gatewayId];
      if (!gateway) {
        throw new BillingError("GATEWAY_UNAVAILABLE", { gatewayId: intent.gatewayId });
      }
      const invoice = [...this.store.invoices.values()].find(
        (i) => i.paymentIntentId === intent.id && i.status !== "void",
      );
      const refund: Refund = {
        id: this.newId("ref"),
        tenantId: actor.tenantId,
        paymentIntentId: intent.id,
        invoiceId: invoice?.id ?? null,
        amountMinor,
        currency: intent.currency,
        status: "pending",
        reason,
        gatewayRefundRef: null,
        failureReason: null,
        createdAt: this.nowIso(),
        updatedAt: this.nowIso(),
      };
      this.store.refunds.set(refund.id, refund);
      this.recordOperation(actor, principal, key, payload, refund.id);
      return { refund, gateway, intent, invoice };
    });
    if (claimed.replay) return claimed.replay;
    const { refund, gateway, intent, invoice } = claimed;
    let result = null;
    let failure = null;
    try {
      result = await gateway.refund({
        gatewayRef: intent.gatewayRef as string,
        amountMinor,
        currency: intent.currency,
        idempotencyKey: this.gatewayIdempotencyKey(actor, principal, payload.op, key),
      });
    } catch (err) {
      failure = err;
    }
    return this.withLock(async () => {
      if (refund.status === "pending") {
        if (result) {
          refund.status = "succeeded";
          refund.gatewayRefundRef = result.gatewayRefundRef;
          if (invoice) {
            invoice.amountRefundedMinor += amountMinor;
            invoice.updatedAt = this.nowIso();
          }
        } else {
          refund.status = "failed";
          refund.failureReason = failure instanceof Error
            ? failure.message : "gateway_refund_failed";
        }
        refund.updatedAt = this.nowIso();
      }
      return refund;
    });
  }

  // -- splits --------------------------------------------------------------------------

  /** Record a commission split for an order; parts sum exactly to the total. */
  async recordSplit(
    actor: ActorContext,
    input: {
      orderRef: string;
      totalMinor: number;
      currency: string;
      shares: SplitShare[];
      idempotencyKey: string;
    },
  ): Promise<SplitRecord> {
    this.assertEnabled();
    if (!this.has(actor, BILLING_PERMISSIONS.ops) && !this.has(actor, BILLING_PERMISSIONS.seller)) {
      throw new BillingError("FORBIDDEN");
    }
    const orderRef = assertId(input.orderRef, "orderRef");
    const totalMinor = assertAmountMinor(input.totalMinor, "totalMinor");
    const currency = assertCurrency(input.currency);
    const key = requireIdempotencyKey(input.idempotencyKey);
    const payload = { op: "split.record", orderRef, totalMinor, currency, shares: input.shares };
    return this.withLock(async () => {
      const replay = this.claimOperation(actor, `account:${actor.accountId}`, key, payload, (id) =>
        this.store.splits.get(id),
      );
      if (replay) return replay;
      const parts = computeSplit(totalMinor, input.shares);
      const record: SplitRecord = {
        id: this.newId("split"),
        tenantId: actor.tenantId,
        orderRef,
        totalMinor,
        currency,
        parts,
        createdAt: this.nowIso(),
      };
      this.store.splits.set(record.id, record);
      this.recordOperation(actor, `account:${actor.accountId}`, key, payload, record.id);
      return record;
    });
  }

  async getSplit(actor: ActorContext, orderRef: string): Promise<SplitRecord> {
    const record = [...this.store.splits.values()].find(
      (s) => s.tenantId === actor.tenantId && s.orderRef === orderRef,
    );
    if (!record) throw new BillingError("SPLIT_MISMATCH", { reason: "split_not_found", orderRef });
    return record;
  }
}
