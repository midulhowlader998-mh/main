/**
 * Billing module public interface. Other modules import from here only;
 * they must not reach into billing tables or internals (architecture 02).
 */
export { BillingError, billingErrorBody } from "./errors.ts";
export type { BillingErrorCode } from "./errors.ts";
export { BillingService, BILLING_PERMISSIONS, MAX_TRIAL_DAYS, addInterval } from "./service.ts";
export { createBillingRouter, billingRoutes } from "./routes.ts";
export type { BillingHttpRequest, BillingHttpResponse, BillingRoute } from "./routes.ts";
export { InMemoryBillingStore } from "./store.ts";
export { PostgresBillingStore, createPostgresBillingStore, billingScopeKey, invoiceSequenceOf } from "./postgres-store.ts";
export type { BillingStore } from "./store.ts";
export { computeSplit, computeTax } from "./money.ts";
export type { SplitPart, SplitShare, TaxBreakdown } from "./money.ts";
export type {
  ActorContext,
  BillingServiceConfig,
  CheckoutSession,
  CheckoutStatus,
  GatewayPort,
  Invoice,
  InvoiceStatus,
  LedgerPort,
  PaymentIntent,
  PaymentIntentStatus,
  Price,
  PriceInterval,
  Refund,
  RefundStatus,
  SplitRecord,
  Subscription,
  SubscriptionStatus,
  VerifiedWebhookEvent,
  WebhookEventRecord,
} from "./types.ts";
