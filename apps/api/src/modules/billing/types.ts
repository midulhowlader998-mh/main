/**
 * Billing domain types and ports.
 *
 * Ownership (architecture 02): billing owns plans/prices, checkout
 * sessions, payment intents, webhook events, subscriptions, invoices,
 * refunds and ledger splits. Gateway adapters and the wallet ledger sit
 * behind ports; foundation modules never import each other directly.
 *
 * Core rule (developer docs vol.01 ch.6): no product/course/benefit
 * unlocks without proof of payment — a signature-verified webhook whose
 * amount exactly matches the server-computed checkout total. No merchant
 * account / gateway configured => GATEWAY_UNAVAILABLE, never fake success.
 */
import type { CurrencyCode, SplitPart } from "./money.ts";

export interface ActorContext {
  accountId: string;
  tenantId: string;
  permissions: readonly string[];
  requestId: string;
}

export type PriceInterval = "one_time" | "month" | "year";

export interface Price {
  id: string;
  tenantId: string;
  /** What is being sold (course/plan/product reference from its module). */
  productRef: string;
  currency: CurrencyCode;
  amountMinor: number;
  interval: PriceInterval;
  taxRateBps: number;
  taxInclusive: boolean;
  /**
   * Free-trial length for this plan, set by the seller/ops at price
   * creation (0 = no trial). Buyers can never choose or extend it —
   * a client-sent trial length was the trial-abuse flaw (Wave9).
   * Granted at most once per account per productRef, ever.
   */
  trialDays: number;
  active: boolean;
  /** Prices are immutable; a change creates a new version (old checkouts keep their snapshot). */
  version: number;
  createdAt: string;
}

export type CheckoutStatus = "open" | "completed" | "expired" | "cancelled";

export interface CheckoutSession {
  id: string;
  tenantId: string;
  buyerAccountId: string;
  priceId: string;
  subscriptionId: string | null;
  currency: CurrencyCode;
  /** Server-computed snapshot at creation; later price changes never alter it. */
  subtotalMinor: number;
  taxMinor: number;
  totalMinor: number;
  status: CheckoutStatus;
  expiresAt: string;
  createdAt: string;
  updatedAt: string;
}

export type PaymentIntentStatus =
  | "requires_payment"
  | "processing"
  | "succeeded"
  | "failed"
  | "cancelled";

export interface PaymentIntent {
  id: string;
  tenantId: string;
  checkoutSessionId: string;
  gatewayId: string;
  /** Gateway-side reference; null until the gateway accepts the intent. */
  gatewayRef: string | null;
  amountMinor: number;
  currency: CurrencyCode;
  status: PaymentIntentStatus;
  createdAt: string;
  updatedAt: string;
}

export type WebhookEventType = "payment.succeeded" | "payment.failed" | "refund.succeeded";

export interface VerifiedWebhookEvent {
  eventId: string;
  type: WebhookEventType;
  gatewayRef: string;
  amountMinor: number;
  currency: CurrencyCode;
}

export interface WebhookEventRecord {
  id: string;
  gatewayId: string;
  eventId: string;
  type: WebhookEventType;
  gatewayRef: string;
  status: "processed" | "duplicate" | "amount_mismatch" | "unknown_payment";
  receivedAt: string;
}

/**
 * Port to one payment gateway. Implemented per gateway from its official
 * documentation once a merchant account exists. A gateway with no
 * official docs or no merchant account is simply not registered, and
 * billing reports it honestly as unavailable.
 */
export interface GatewayPort {
  readonly gatewayId: string;
  createPayment(input: {
    amountMinor: number;
    currency: CurrencyCode;
    idempotencyKey: string;
    metadata: Record<string, string>;
  }): Promise<{ gatewayRef: string; redirectUrl?: string; clientSecret?: string }>;
  /** Must verify the signature over the raw body; throws on any mismatch. */
  verifyWebhook(input: { rawBody: string; signature: string }): Promise<VerifiedWebhookEvent>;
  /** Refunds always go back to the original payment method — no destination input exists. */
  refund(input: {
    gatewayRef: string;
    amountMinor: number;
    currency: CurrencyCode;
    idempotencyKey: string;
  }): Promise<{ gatewayRefundRef: string }>;
}

/**
 * Port to the wallet ledger (published interface of the wallet module).
 * Called before a payment is marked succeeded; if it throws, the webhook
 * is not marked processed and the gateway retry can complete it. In
 * PostgreSQL this becomes the same DB transaction (ADR-008).
 */
export interface LedgerPort {
  recordPayment(input: {
    tenantId: string;
    amountMinor: number;
    currency: CurrencyCode;
    reference: string;
    idempotencyKey: string;
  }): Promise<void>;
}

export type SubscriptionStatus =
  | "incomplete"
  | "trialing"
  | "active"
  | "past_due"
  | "cancelled"
  | "expired";

export interface Subscription {
  id: string;
  tenantId: string;
  accountId: string;
  priceId: string;
  status: SubscriptionStatus;
  currentPeriodStart: string;
  currentPeriodEnd: string;
  /**
   * When this subscription's trial ends/ended; null = never trialled.
   * Retained after renewal/cancel as the trial-used record that blocks
   * repeat trials for the same account + product.
   */
  trialEndsAt: string | null;
  cancelAtPeriodEnd: boolean;
  failedRenewals: number;
  createdAt: string;
  updatedAt: string;
}

export interface InvoiceLine {
  description: string;
  amountMinor: number;
}

export type InvoiceStatus = "draft" | "open" | "paid" | "void" | "uncollectible";

export interface Invoice {
  id: string;
  tenantId: string;
  accountId: string;
  /** Human-readable sequential number per tenant, e.g. INV-000001. */
  number: string;
  subscriptionId: string | null;
  checkoutSessionId: string | null;
  paymentIntentId: string | null;
  currency: CurrencyCode;
  lines: InvoiceLine[];
  subtotalMinor: number;
  taxMinor: number;
  totalMinor: number;
  amountPaidMinor: number;
  amountRefundedMinor: number;
  status: InvoiceStatus;
  issuedAt: string;
  voidReason: string | null;
  /** Correction chain: this invoice replaces a voided one. */
  replacesInvoiceId: string | null;
  createdAt: string;
  updatedAt: string;
}

export type RefundStatus = "pending" | "succeeded" | "failed";

export interface Refund {
  id: string;
  tenantId: string;
  paymentIntentId: string;
  invoiceId: string | null;
  amountMinor: number;
  currency: CurrencyCode;
  status: RefundStatus;
  reason: string;
  gatewayRefundRef: string | null;
  failureReason: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface SplitRecord {
  id: string;
  tenantId: string;
  orderRef: string;
  totalMinor: number;
  currency: CurrencyCode;
  parts: SplitPart[];
  createdAt: string;
}

export interface BillingServiceConfig {
  /** Registered gateways by id. Empty = no merchant account yet: honest unavailability. */
  gateways: Record<string, GatewayPort>;
  ledger?: LedgerPort | null;
  /** Kill-switch (architecture 02 rule 5). Default true. */
  enabled?: boolean;
  checkoutTtlMinutes?: number;
  /** Days a past_due subscription keeps entitlement while renewal retries. */
  pastDueGraceDays?: number;
  maxFailedRenewals?: number;
  now?: () => Date;
  newId?: (prefix: string) => string;
}
