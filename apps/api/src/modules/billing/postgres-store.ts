import { BillingError } from "./errors.ts";
import { InMemoryBillingStore } from "./store.ts";
import type { BillingStore } from "./store.ts";
import type {
  CheckoutSession,
  Invoice,
  PaymentIntent,
  Price,
  Refund,
  SplitRecord,
  Subscription,
  WebhookEventRecord,
} from "./types.ts";

/**
 * PostgreSQL persistence for Billing over the packages/db adapter port.
 *
 * Host wiring (coordinator-owned):
 *   import { createPostgresAdapter } from ".../packages/db/src/index.js";
 *   const pg = new PostgresBillingStore(createPostgresAdapter({ env }));
 *   const store = await pg.hydrate(tenantId);  // BillingStore for BillingService
 *   const service = new BillingService(config, store);
 * Requires migrations 0001 + 0002 (FORCE RLS; webhook events deny-all
 * for the app role) + 0003 (SEC-17 scope) applied.
 *
 * Honest scope: BillingService is synchronous over the in-memory
 * BillingStore, so this adapter is the durable layer beside it, NOT a
 * drop-in store: hydrate() loads one tenant's snapshot at boot and the
 * write methods below persist each record in the exact shapes the
 * service produces. Wiring every service mutation through to these
 * writes in ONE DB transaction with the wallet ledger (ADR-008), or
 * making the service async, is host/coordinator work; nothing here
 * claims the live service is already database-backed, and no live
 * PostgreSQL has been exercised by the tests (recording fake pool).
 *
 * RLS: the seven tenant tables carry billing_tenant_isolation keyed on
 * app.tenant_id, FORCE-bound since 0002. Every tenant operation runs
 * through db.withTenant(tenantId, ...) when the adapter provides it
 * (packages/db does) AND filters by tenant_id in SQL.
 * billing_webhook_events has NO tenant and NO policy (0002): deny-all
 * for the app role. Webhook insert/list therefore run on the plain
 * connection, which must be the BYPASSRLS service role named in 0002
 * (signature-verified webhook path only, never a user API) -- on the
 * app role they fail closed instead of leaking.
 *
 * Idempotency (SEC-17, migration 0003): billing_idempotency_keys
 * carries the operation index. Entity tables with a NOT NULL
 * idempotency_key column the service records do not carry
 * (subscriptions, checkouts, payment intents, refunds, splits) take
 * the caller's key explicitly on insert -- never invented here. A
 * duplicate scoped key maps to IDEMPOTENCY_CONFLICT. The one
 * processed webhook per (gateway, event) maps to
 * IDEMPOTENCY_CONFLICT too: the replay is a duplicate delivery, and
 * the caller records/returns it as such instead of crediting twice.
 *
 * Invoice sequences: hydrate() derives each tenant's sequence from
 * the highest INV-<n> number actually stored, so a restart can never
 * reissue a number. Money: bigint columns come back from pg as
 * strings; converted with a safe-integer check, never rounded.
 */

export interface PostgresDbPort {
  query(text: string, params?: unknown[]): Promise<{ rows: any[]; rowCount: number }>;
  transaction<T>(fn: (tx: PostgresDbPort) => Promise<T>): Promise<T>;
  withTenant?<T>(tenantId: string, fn: (tx: PostgresDbPort) => Promise<T>): Promise<T>;
}

const PRICE_COLS =
  "id, tenant_id, product_ref, currency, amount_minor, interval, tax_rate_bps, " +
  "tax_inclusive, trial_days, active, version, created_at";
const CHECKOUT_COLS =
  "id, tenant_id, buyer_account_id, price_id, subscription_id, currency, " +
  "subtotal_minor, tax_minor, total_minor, status, expires_at, created_at, updated_at";
const INTENT_COLS =
  "id, tenant_id, checkout_session_id, gateway_id, gateway_ref, amount_minor, " +
  "currency, status, created_at, updated_at";
const SUBSCRIPTION_COLS =
  "id, tenant_id, account_id, price_id, status, current_period_start, " +
  "current_period_end, trial_ends_at, cancel_at_period_end, failed_renewals, " +
  "created_at, updated_at";
const INVOICE_COLS =
  "id, tenant_id, account_id, number, subscription_id, checkout_session_id, " +
  "payment_intent_id, currency, lines, subtotal_minor, tax_minor, total_minor, " +
  "amount_paid_minor, amount_refunded_minor, status, issued_at, void_reason, " +
  "replaces_invoice_id, created_at, updated_at";
const REFUND_COLS =
  "id, tenant_id, payment_intent_id, invoice_id, amount_minor, currency, status, " +
  "reason, gateway_refund_ref, failure_reason, created_at, updated_at";
const SPLIT_COLS = "id, tenant_id, order_ref, total_minor, currency, parts, created_at";
const WEBHOOK_COLS = "id, gateway_id, event_id, type, gateway_ref, status, received_at";

function iso(value: unknown): string {
  if (value instanceof Date) return value.toISOString();
  return new Date(value as string).toISOString();
}
function isoOpt(value: unknown): string | null {
  return value === null || value === undefined ? null : iso(value);
}
function num(value: unknown, field: string): number {
  const n = typeof value === "number" ? value : Number(value);
  if (!Number.isSafeInteger(n)) {
    throw new Error(`billing ${field} is not a safe integer: ${String(value)}`);
  }
  return n;
}
function json(value: unknown): any {
  return typeof value === "string" ? JSON.parse(value) : value;
}

function toPrice(r: any): Price {
  return {
    id: r.id, tenantId: r.tenant_id, productRef: r.product_ref, currency: r.currency,
    amountMinor: num(r.amount_minor, "amount_minor"), interval: r.interval,
    taxRateBps: num(r.tax_rate_bps, "tax_rate_bps"), taxInclusive: Boolean(r.tax_inclusive),
    trialDays: num(r.trial_days, "trial_days"), active: Boolean(r.active),
    version: num(r.version, "version"), createdAt: iso(r.created_at),
  };
}
function priceParams(p: Price): unknown[] {
  return [p.id, p.tenantId, p.productRef, p.currency, p.amountMinor, p.interval,
    p.taxRateBps, p.taxInclusive, p.trialDays, p.active, p.version, p.createdAt];
}
function toCheckout(r: any): CheckoutSession {
  return {
    id: r.id, tenantId: r.tenant_id, buyerAccountId: r.buyer_account_id,
    priceId: r.price_id, subscriptionId: r.subscription_id ?? null, currency: r.currency,
    subtotalMinor: num(r.subtotal_minor, "subtotal_minor"),
    taxMinor: num(r.tax_minor, "tax_minor"), totalMinor: num(r.total_minor, "total_minor"),
    status: r.status, expiresAt: iso(r.expires_at),
    createdAt: iso(r.created_at), updatedAt: iso(r.updated_at),
  };
}
function checkoutParams(c: CheckoutSession): unknown[] {
  return [c.id, c.tenantId, c.buyerAccountId, c.priceId, c.subscriptionId, c.currency,
    c.subtotalMinor, c.taxMinor, c.totalMinor, c.status, c.expiresAt, c.createdAt, c.updatedAt];
}
function toIntent(r: any): PaymentIntent {
  return {
    id: r.id, tenantId: r.tenant_id, checkoutSessionId: r.checkout_session_id,
    gatewayId: r.gateway_id, gatewayRef: r.gateway_ref ?? null,
    amountMinor: num(r.amount_minor, "amount_minor"), currency: r.currency,
    status: r.status, createdAt: iso(r.created_at), updatedAt: iso(r.updated_at),
  };
}
function intentParams(i: PaymentIntent): unknown[] {
  return [i.id, i.tenantId, i.checkoutSessionId, i.gatewayId, i.gatewayRef,
    i.amountMinor, i.currency, i.status, i.createdAt, i.updatedAt];
}
function toSubscription(r: any): Subscription {
  return {
    id: r.id, tenantId: r.tenant_id, accountId: r.account_id, priceId: r.price_id,
    status: r.status, currentPeriodStart: iso(r.current_period_start),
    currentPeriodEnd: iso(r.current_period_end), trialEndsAt: isoOpt(r.trial_ends_at),
    cancelAtPeriodEnd: Boolean(r.cancel_at_period_end),
    failedRenewals: num(r.failed_renewals, "failed_renewals"),
    createdAt: iso(r.created_at), updatedAt: iso(r.updated_at),
  };
}
function subscriptionParams(s: Subscription): unknown[] {
  return [s.id, s.tenantId, s.accountId, s.priceId, s.status, s.currentPeriodStart,
    s.currentPeriodEnd, s.trialEndsAt, s.cancelAtPeriodEnd, s.failedRenewals,
    s.createdAt, s.updatedAt];
}
function toInvoice(r: any): Invoice {
  return {
    id: r.id, tenantId: r.tenant_id, accountId: r.account_id, number: r.number,
    subscriptionId: r.subscription_id ?? null, checkoutSessionId: r.checkout_session_id ?? null,
    paymentIntentId: r.payment_intent_id ?? null, currency: r.currency,
    lines: (json(r.lines) ?? []).map((l: any) => ({
      description: l.description, amountMinor: num(l.amountMinor, "lines.amountMinor"),
    })),
    subtotalMinor: num(r.subtotal_minor, "subtotal_minor"),
    taxMinor: num(r.tax_minor, "tax_minor"), totalMinor: num(r.total_minor, "total_minor"),
    amountPaidMinor: num(r.amount_paid_minor, "amount_paid_minor"),
    amountRefundedMinor: num(r.amount_refunded_minor, "amount_refunded_minor"),
    status: r.status, issuedAt: iso(r.issued_at), voidReason: r.void_reason ?? null,
    replacesInvoiceId: r.replaces_invoice_id ?? null,
    createdAt: iso(r.created_at), updatedAt: iso(r.updated_at),
  };
}
function invoiceParams(i: Invoice): unknown[] {
  return [i.id, i.tenantId, i.accountId, i.number, i.subscriptionId, i.checkoutSessionId,
    i.paymentIntentId, i.currency, JSON.stringify(i.lines), i.subtotalMinor, i.taxMinor,
    i.totalMinor, i.amountPaidMinor, i.amountRefundedMinor, i.status, i.issuedAt,
    i.voidReason, i.replacesInvoiceId, i.createdAt, i.updatedAt];
}
function toRefund(r: any): Refund {
  return {
    id: r.id, tenantId: r.tenant_id, paymentIntentId: r.payment_intent_id,
    invoiceId: r.invoice_id ?? null, amountMinor: num(r.amount_minor, "amount_minor"),
    currency: r.currency, status: r.status, reason: r.reason,
    gatewayRefundRef: r.gateway_refund_ref ?? null, failureReason: r.failure_reason ?? null,
    createdAt: iso(r.created_at), updatedAt: iso(r.updated_at),
  };
}
function refundParams(r: Refund): unknown[] {
  return [r.id, r.tenantId, r.paymentIntentId, r.invoiceId, r.amountMinor, r.currency,
    r.status, r.reason, r.gatewayRefundRef, r.failureReason, r.createdAt, r.updatedAt];
}
function toSplit(r: any): SplitRecord {
  return {
    id: r.id, tenantId: r.tenant_id, orderRef: r.order_ref,
    totalMinor: num(r.total_minor, "total_minor"), currency: r.currency,
    parts: (json(r.parts) ?? []).map((p: any) => ({
      partyId: p.partyId, bps: num(p.bps, "parts.bps"),
      amountMinor: num(p.amountMinor, "parts.amountMinor"),
    })),
    createdAt: iso(r.created_at),
  };
}
function toWebhook(r: any): WebhookEventRecord {
  return {
    id: r.id, gatewayId: r.gateway_id, eventId: r.event_id, type: r.type,
    gatewayRef: r.gateway_ref, status: r.status, receivedAt: iso(r.received_at),
  };
}

/** SEC-17 scope key, byte-identical to BillingService.operationScopeKey. */
export function billingScopeKey(
  tenantId: string, principal: string, operation: string, idempotencyKey: string,
): string {
  return JSON.stringify([tenantId, principal, operation, idempotencyKey]);
}

/** Highest INV-<n> sequence in a set of invoice numbers (0 = none). */
export function invoiceSequenceOf(numbers: Iterable<string>): number {
  let max = 0;
  for (const number of numbers) {
    const match = /^INV-(\d+)$/.exec(number);
    if (match) max = Math.max(max, Number(match[1]));
  }
  return max;
}

function pgCause(err: any): any {
  return err?.cause ?? err;
}

/** Map DB backstop violations to billing errors; null = propagate original. */
function mapDbError(err: any): BillingError | null {
  const cause = pgCause(err);
  const constraint = String(cause?.constraint ?? "");
  if (cause?.code === "23505") {
    if (constraint.includes("idem") || constraint.includes("idempotency") ||
        constraint === "billing_idempotency_keys_pkey" ||
        constraint.includes("webhook_events_processed_once")) {
      return new BillingError("IDEMPOTENCY_CONFLICT");
    }
    if (constraint.includes("gateway_ref")) {
      return new BillingError("VALIDATION_FAILED", { reason: "gateway_ref_already_recorded" });
    }
    if (constraint.includes("ledger_splits") && constraint.includes("order_ref")) {
      return new BillingError("SPLIT_MISMATCH", { reason: "split_already_recorded_for_order" });
    }
    if (constraint.includes("invoices") && constraint.includes("number")) {
      return new BillingError("VALIDATION_FAILED", { reason: "invoice_number_already_issued" });
    }
    if (constraint.includes("prices")) {
      return new BillingError("VALIDATION_FAILED", { reason: "price_version_already_exists" });
    }
  }
  return null;
}

export class PostgresBillingStore {
  private readonly db: PostgresDbPort;

  constructor(db: PostgresDbPort) {
    if (!db || typeof db.query !== "function" || typeof db.transaction !== "function") {
      throw new TypeError(
        "PostgresBillingStore needs a packages/db adapter ({ query, transaction, withTenant })");
    }
    this.db = db;
  }

  private async scoped<T>(
    tenantId: string,
    fn: (q: PostgresDbPort) => Promise<T>,
  ): Promise<T> {
    try {
      if (typeof this.db.withTenant === "function") {
        return await this.db.withTenant(tenantId, fn);
      }
      return await this.db.transaction(fn);
    } catch (err) {
      throw mapDbError(err) ?? err;
    }
  }
  /** Webhook events only: gateway-scoped, service-role connection (see header). */
  private async plain<T>(fn: (q: PostgresDbPort) => Promise<T>): Promise<T> {
    try {
      return await fn(this.db);
    } catch (err) {
      throw mapDbError(err) ?? err;
    }
  }

  // ---------- prices (immutable versions; active flag flips only) ----------

  async insertPrice(price: Price): Promise<Price> {
    const { rows } = await this.scoped(price.tenantId, (q) => q.query(
      `INSERT INTO billing_prices (${PRICE_COLS}) ` +
        `VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) RETURNING ${PRICE_COLS}`,
      priceParams(price)));
    return toPrice(rows[0]);
  }

  async updatePrice(price: Price): Promise<boolean> {
    const { rows } = await this.scoped(price.tenantId, (q) => q.query(
      "UPDATE billing_prices SET product_ref = $3, currency = $4, amount_minor = $5, " +
        "interval = $6, tax_rate_bps = $7, tax_inclusive = $8, trial_days = $9, " +
        "active = $10, version = $11, created_at = $12 " +
        "WHERE id = $1 AND tenant_id = $2 RETURNING id",
      priceParams(price)));
    return rows.length > 0;
  }

  // ---------- checkouts / intents / subscriptions ----------

  async insertCheckout(checkout: CheckoutSession, idempotencyKey: string): Promise<CheckoutSession> {
    const { rows } = await this.scoped(checkout.tenantId, (q) => q.query(
      "INSERT INTO billing_checkout_sessions (id, tenant_id, buyer_account_id, price_id, " +
        "subscription_id, currency, subtotal_minor, tax_minor, total_minor, status, " +
        "expires_at, idempotency_key, created_at, updated_at) " +
        `VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14) RETURNING ${CHECKOUT_COLS}`,
      [...checkoutParams(checkout).slice(0, 11), idempotencyKey,
        checkout.createdAt, checkout.updatedAt]));
    return toCheckout(rows[0]);
  }

  async updateCheckout(checkout: CheckoutSession): Promise<boolean> {
    const { rows } = await this.scoped(checkout.tenantId, (q) => q.query(
      "UPDATE billing_checkout_sessions SET buyer_account_id = $3, price_id = $4, " +
        "subscription_id = $5, currency = $6, subtotal_minor = $7, tax_minor = $8, " +
        "total_minor = $9, status = $10, expires_at = $11, created_at = $12, " +
        "updated_at = $13 WHERE id = $1 AND tenant_id = $2 RETURNING id",
      checkoutParams(checkout)));
    return rows.length > 0;
  }

  async insertPaymentIntent(intent: PaymentIntent, idempotencyKey: string): Promise<PaymentIntent> {
    const { rows } = await this.scoped(intent.tenantId, (q) => q.query(
      "INSERT INTO billing_payment_intents (id, tenant_id, checkout_session_id, gateway_id, " +
        "gateway_ref, amount_minor, currency, status, idempotency_key, created_at, updated_at) " +
        `VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) RETURNING ${INTENT_COLS}`,
      [...intentParams(intent).slice(0, 8), idempotencyKey,
        intent.createdAt, intent.updatedAt]));
    return toIntent(rows[0]);
  }

  async updatePaymentIntent(intent: PaymentIntent): Promise<boolean> {
    const { rows } = await this.scoped(intent.tenantId, (q) => q.query(
      "UPDATE billing_payment_intents SET checkout_session_id = $3, gateway_id = $4, " +
        "gateway_ref = $5, amount_minor = $6, currency = $7, status = $8, " +
        "created_at = $9, updated_at = $10 WHERE id = $1 AND tenant_id = $2 RETURNING id",
      intentParams(intent)));
    return rows.length > 0;
  }

  async insertSubscription(subscription: Subscription, idempotencyKey: string): Promise<Subscription> {
    const { rows } = await this.scoped(subscription.tenantId, (q) => q.query(
      "INSERT INTO billing_subscriptions (id, tenant_id, account_id, price_id, status, " +
        "current_period_start, current_period_end, trial_ends_at, cancel_at_period_end, " +
        "failed_renewals, idempotency_key, created_at, updated_at) " +
        `VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13) RETURNING ${SUBSCRIPTION_COLS}`,
      [...subscriptionParams(subscription).slice(0, 10), idempotencyKey,
        subscription.createdAt, subscription.updatedAt]));
    return toSubscription(rows[0]);
  }

  async updateSubscription(subscription: Subscription): Promise<boolean> {
    const { rows } = await this.scoped(subscription.tenantId, (q) => q.query(
      "UPDATE billing_subscriptions SET account_id = $3, price_id = $4, status = $5, " +
        "current_period_start = $6, current_period_end = $7, trial_ends_at = $8, " +
        "cancel_at_period_end = $9, failed_renewals = $10, created_at = $11, " +
        "updated_at = $12 WHERE id = $1 AND tenant_id = $2 RETURNING id",
      subscriptionParams(subscription)));
    return rows.length > 0;
  }

  // ---------- invoices / refunds / splits ----------

  async insertInvoice(invoice: Invoice): Promise<Invoice> {
    const { rows } = await this.scoped(invoice.tenantId, (q) => q.query(
      "INSERT INTO billing_invoices (id, tenant_id, account_id, number, subscription_id, " +
        "checkout_session_id, payment_intent_id, currency, lines, subtotal_minor, tax_minor, " +
        "total_minor, amount_paid_minor, amount_refunded_minor, status, issued_at, " +
        "void_reason, replaces_invoice_id, created_at, updated_at) " +
        "VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9::jsonb,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20) " +
        `RETURNING ${INVOICE_COLS}`,
      invoiceParams(invoice)));
    return toInvoice(rows[0]);
  }

  async updateInvoice(invoice: Invoice): Promise<boolean> {
    const { rows } = await this.scoped(invoice.tenantId, (q) => q.query(
      "UPDATE billing_invoices SET account_id = $3, number = $4, subscription_id = $5, " +
        "checkout_session_id = $6, payment_intent_id = $7, currency = $8, " +
        "lines = $9::jsonb, subtotal_minor = $10, tax_minor = $11, total_minor = $12, " +
        "amount_paid_minor = $13, amount_refunded_minor = $14, status = $15, " +
        "issued_at = $16, void_reason = $17, replaces_invoice_id = $18, " +
        "created_at = $19, updated_at = $20 WHERE id = $1 AND tenant_id = $2 RETURNING id",
      invoiceParams(invoice)));
    return rows.length > 0;
  }

  async insertRefund(refund: Refund, idempotencyKey: string): Promise<Refund> {
    const { rows } = await this.scoped(refund.tenantId, (q) => q.query(
      "INSERT INTO billing_refunds (id, tenant_id, payment_intent_id, invoice_id, " +
        "amount_minor, currency, status, reason, gateway_refund_ref, failure_reason, " +
        "idempotency_key, created_at, updated_at) " +
        `VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13) RETURNING ${REFUND_COLS}`,
      [...refundParams(refund).slice(0, 10), idempotencyKey,
        refund.createdAt, refund.updatedAt]));
    return toRefund(rows[0]);
  }

  async updateRefund(refund: Refund): Promise<boolean> {
    const { rows } = await this.scoped(refund.tenantId, (q) => q.query(
      "UPDATE billing_refunds SET payment_intent_id = $3, invoice_id = $4, " +
        "amount_minor = $5, currency = $6, status = $7, reason = $8, " +
        "gateway_refund_ref = $9, failure_reason = $10, created_at = $11, " +
        "updated_at = $12 WHERE id = $1 AND tenant_id = $2 RETURNING id",
      refundParams(refund)));
    return rows.length > 0;
  }

  async insertSplit(split: SplitRecord, idempotencyKey: string): Promise<SplitRecord> {
    const { rows } = await this.scoped(split.tenantId, (q) => q.query(
      "INSERT INTO billing_ledger_splits (id, tenant_id, order_ref, total_minor, currency, " +
        "parts, idempotency_key, created_at) " +
        `VALUES ($1,$2,$3,$4,$5,$6::jsonb,$7,$8) RETURNING ${SPLIT_COLS}`,
      [split.id, split.tenantId, split.orderRef, split.totalMinor, split.currency,
        JSON.stringify(split.parts), idempotencyKey, split.createdAt]));
    return toSplit(rows[0]);
  }

  // ---------- webhook events (service role; see header) ----------

  async insertWebhookEvent(event: WebhookEventRecord): Promise<WebhookEventRecord> {
    const { rows } = await this.plain((q) => q.query(
      `INSERT INTO billing_webhook_events (${WEBHOOK_COLS}) ` +
        `VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING ${WEBHOOK_COLS}`,
      [event.id, event.gatewayId, event.eventId, event.type, event.gatewayRef,
        event.status, event.receivedAt]));
    return toWebhook(rows[0]);
  }

  async listWebhookEvents(): Promise<WebhookEventRecord[]> {
    const { rows } = await this.plain((q) => q.query(
      `SELECT ${WEBHOOK_COLS} FROM billing_webhook_events ORDER BY received_at, id`));
    return rows.map(toWebhook);
  }

  // ---------- SEC-17 operation index ----------

  async insertOperationKey(input: {
    tenantId: string; principal: string; operation: string;
    idempotencyKey: string; payloadHash: string; recordId: string;
  }): Promise<void> {
    await this.scoped(input.tenantId, (q) => q.query(
      "INSERT INTO billing_idempotency_keys (tenant_id, principal, operation, " +
        "idempotency_key, payload_hash, record_id) VALUES ($1,$2,$3,$4,$5,$6)",
      [input.tenantId, input.principal, input.operation, input.idempotencyKey,
        input.payloadHash, input.recordId]));
  }

  // ---------- snapshot / hydrate ----------

  /**
   * Whole-tenant snapshot in BillingStore shape. Webhook events are
   * gateway-scoped (no tenant), so they are NOT part of a tenant
   * snapshot: load them with listWebhookEvents() on the service role
   * and assign store.webhookEvents at the host. The invoice sequence
   * is derived from stored numbers, never reset.
   */
  async loadSnapshot(tenantId: string): Promise<{
    prices: Price[]; checkouts: CheckoutSession[]; paymentIntents: PaymentIntent[];
    subscriptions: Subscription[]; invoices: Invoice[]; refunds: Refund[];
    splits: SplitRecord[];
    operationIndex: Map<string, { payloadHash: string; recordId: string }>;
    invoiceSequence: number;
  }> {
    return this.scoped(tenantId, async (q) => {
      const prices = await q.query(
        `SELECT ${PRICE_COLS} FROM billing_prices WHERE tenant_id = $1 ` +
          "ORDER BY created_at, id", [tenantId]);
      const checkouts = await q.query(
        `SELECT ${CHECKOUT_COLS} FROM billing_checkout_sessions WHERE tenant_id = $1 ` +
          "ORDER BY created_at, id", [tenantId]);
      const intents = await q.query(
        `SELECT ${INTENT_COLS} FROM billing_payment_intents WHERE tenant_id = $1 ` +
          "ORDER BY created_at, id", [tenantId]);
      const subscriptions = await q.query(
        `SELECT ${SUBSCRIPTION_COLS} FROM billing_subscriptions WHERE tenant_id = $1 ` +
          "ORDER BY created_at, id", [tenantId]);
      const invoices = await q.query(
        `SELECT ${INVOICE_COLS} FROM billing_invoices WHERE tenant_id = $1 ` +
          "ORDER BY created_at, id", [tenantId]);
      const refunds = await q.query(
        `SELECT ${REFUND_COLS} FROM billing_refunds WHERE tenant_id = $1 ` +
          "ORDER BY created_at, id", [tenantId]);
      const splits = await q.query(
        `SELECT ${SPLIT_COLS} FROM billing_ledger_splits WHERE tenant_id = $1 ` +
          "ORDER BY created_at, id", [tenantId]);
      const ops = await q.query(
        "SELECT tenant_id, principal, operation, idempotency_key, payload_hash, " +
          "record_id FROM billing_idempotency_keys WHERE tenant_id = $1 " +
          "ORDER BY created_at, principal, operation, idempotency_key", [tenantId]);

      const invoiceRows = invoices.rows.map(toInvoice);
      const operationIndex = new Map<string, { payloadHash: string; recordId: string }>();
      for (const r of ops.rows) {
        operationIndex.set(
          billingScopeKey(r.tenant_id, r.principal, r.operation, r.idempotency_key),
          { payloadHash: r.payload_hash, recordId: r.record_id });
      }
      return {
        prices: prices.rows.map(toPrice), checkouts: checkouts.rows.map(toCheckout),
        paymentIntents: intents.rows.map(toIntent),
        subscriptions: subscriptions.rows.map(toSubscription), invoices: invoiceRows,
        refunds: refunds.rows.map(toRefund), splits: splits.rows.map(toSplit),
        operationIndex,
        invoiceSequence: invoiceSequenceOf(invoiceRows.map((i) => i.number)),
      };
    });
  }

  /** Load a ready-to-use in-memory BillingStore for BillingService. */
  async hydrate(tenantId: string, store: BillingStore = new InMemoryBillingStore()): Promise<BillingStore> {
    const snapshot = await this.loadSnapshot(tenantId);
    for (const p of snapshot.prices) store.prices.set(p.id, p);
    for (const c of snapshot.checkouts) store.checkouts.set(c.id, c);
    for (const i of snapshot.paymentIntents) store.paymentIntents.set(i.id, i);
    for (const s of snapshot.subscriptions) store.subscriptions.set(s.id, s);
    for (const i of snapshot.invoices) store.invoices.set(i.id, i);
    for (const r of snapshot.refunds) store.refunds.set(r.id, r);
    for (const s of snapshot.splits) store.splits.set(s.id, s);
    for (const [k, v] of snapshot.operationIndex) store.operationIndex.set(k, v);
    if (snapshot.invoiceSequence > 0) {
      store.invoiceSequences.set(tenantId, snapshot.invoiceSequence);
    }
    return store;
  }
}

export function createPostgresBillingStore(db: PostgresDbPort): PostgresBillingStore {
  return new PostgresBillingStore(db);
}
