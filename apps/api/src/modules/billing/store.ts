/**
 * Billing persistence boundary. In-memory implementation is real working
 * storage for local dev/tests, NOT production persistence. Production is
 * PostgreSQL with migrations/0001_billing.sql (tenant_id + RLS, unique
 * webhook event + idempotency constraints). Service rules must not change
 * when the store is swapped.
 */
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

export interface BillingStore {
  prices: Map<string, Price>;
  checkouts: Map<string, CheckoutSession>;
  paymentIntents: Map<string, PaymentIntent>;
  subscriptions: Map<string, Subscription>;
  invoices: Map<string, Invoice>;
  refunds: Map<string, Refund>;
  splits: Map<string, SplitRecord>;
  webhookEvents: WebhookEventRecord[];
  /** SEC-17 scope JSON [tenant, principal, op, key] -> { payloadHash, recordId } */
  operationIndex: Map<string, { payloadHash: string; recordId: string }>;
  /** tenantId -> last invoice sequence number */
  invoiceSequences: Map<string, number>;
}

export class InMemoryBillingStore implements BillingStore {
  prices = new Map<string, Price>();
  checkouts = new Map<string, CheckoutSession>();
  paymentIntents = new Map<string, PaymentIntent>();
  subscriptions = new Map<string, Subscription>();
  invoices = new Map<string, Invoice>();
  refunds = new Map<string, Refund>();
  splits = new Map<string, SplitRecord>();
  webhookEvents: WebhookEventRecord[] = [];
  operationIndex = new Map<string, { payloadHash: string; recordId: string }>();
  invoiceSequences = new Map<string, number>();
}
