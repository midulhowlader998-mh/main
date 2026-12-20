import { test } from "node:test";
import assert from "node:assert/strict";
// Real packages/db adapter over a recording fake pool: withTenant
// framing is genuine, only the server is scripted. No live PostgreSQL
// is claimed.
// @ts-ignore -- JS package, no types
import { createPostgresAdapter } from "../../../../../../packages/db/src/index.js";
import {
  PostgresBillingStore, billingScopeKey, invoiceSequenceOf,
} from "../postgres-store.ts";
import { BillingService } from "../service.ts";

type ScriptEntry = { match: string; rows?: any[]; error?: any };

function fakeStore(script: ScriptEntry[]) {
  const calls: { sql: string; params: unknown[] }[] = [];
  const queue = [...script];
  async function query(text: string, params: unknown[] = []) {
    calls.push({ sql: text, params });
    if (["BEGIN", "COMMIT", "ROLLBACK"].includes(text.trim()) ||
        text.includes("set_config")) {
      return { rows: [{ set_config: params[0] }], rowCount: 1 };
    }
    const entry = queue.shift();
    assert.ok(entry, `unscripted statement: ${text}`);
    assert.ok(text.includes(entry.match),
      `expected statement containing ${JSON.stringify(entry.match)}, got: ${text}`);
    if (entry.error) throw entry.error;
    return { rows: entry.rows ?? [], rowCount: (entry.rows ?? []).length };
  }
  const pool = {
    query,
    async connect() { return { query, release() {} }; },
    async end() {},
  };
  const store = new PostgresBillingStore(createPostgresAdapter({ pool }) as any);
  return { store, calls, queue };
}

const pgError = (code: string, constraint: string) =>
  Object.assign(new Error(`duplicate key ${constraint}`), { code, constraint });

const NOW = "2026-12-20T00:00:00.000Z";
const LATER = "2027-01-20T00:00:00.000Z";
const price = {
  id: "prc_1", tenantId: "ten_1", productRef: "course_1", currency: "BDT",
  amountMinor: 10000, interval: "month" as const, taxRateBps: 500,
  taxInclusive: false, trialDays: 7, active: true, version: 1, createdAt: NOW,
};
const priceRow = {
  id: "prc_1", tenant_id: "ten_1", product_ref: "course_1", currency: "BDT",
  amount_minor: "10000", interval: "month", tax_rate_bps: 500,
  tax_inclusive: false, trial_days: 7, active: true, version: 1,
  created_at: new Date(NOW),
};
const subscription = {
  id: "sub_1", tenantId: "ten_1", accountId: "acc_1", priceId: "prc_1",
  status: "active" as const, currentPeriodStart: NOW, currentPeriodEnd: LATER,
  trialEndsAt: null, cancelAtPeriodEnd: false, failedRenewals: 0,
  createdAt: NOW, updatedAt: NOW,
};
const subscriptionRow = {
  id: "sub_1", tenant_id: "ten_1", account_id: "acc_1", price_id: "prc_1",
  status: "active", current_period_start: NOW, current_period_end: LATER,
  trial_ends_at: null, cancel_at_period_end: false, failed_renewals: 0,
  created_at: NOW, updated_at: NOW,
};
const checkout = {
  id: "chk_1", tenantId: "ten_1", buyerAccountId: "acc_1", priceId: "prc_1",
  subscriptionId: "sub_1", currency: "BDT", subtotalMinor: 10000, taxMinor: 500,
  totalMinor: 10500, status: "completed" as const, expiresAt: LATER,
  createdAt: NOW, updatedAt: NOW,
};
const checkoutRow = {
  id: "chk_1", tenant_id: "ten_1", buyer_account_id: "acc_1", price_id: "prc_1",
  subscription_id: "sub_1", currency: "BDT", subtotal_minor: "10000",
  tax_minor: "500", total_minor: "10500", status: "completed", expires_at: LATER,
  created_at: NOW, updated_at: NOW,
};
const intent = {
  id: "pin_1", tenantId: "ten_1", checkoutSessionId: "chk_1", gatewayId: "gw_1",
  gatewayRef: "gwref_1", amountMinor: 10500, currency: "BDT",
  status: "succeeded" as const, createdAt: NOW, updatedAt: NOW,
};
const intentRow = {
  id: "pin_1", tenant_id: "ten_1", checkout_session_id: "chk_1", gateway_id: "gw_1",
  gateway_ref: "gwref_1", amount_minor: "10500", currency: "BDT",
  status: "succeeded", created_at: NOW, updated_at: NOW,
};
const invoice = {
  id: "inv_1", tenantId: "ten_1", accountId: "acc_1", number: "INV-000007",
  subscriptionId: "sub_1", checkoutSessionId: "chk_1", paymentIntentId: "pin_1",
  currency: "BDT", lines: [{ description: "Course", amountMinor: 10000 }],
  subtotalMinor: 10000, taxMinor: 500, totalMinor: 10500, amountPaidMinor: 10500,
  amountRefundedMinor: 0, status: "paid" as const, issuedAt: NOW,
  voidReason: null, replacesInvoiceId: null, createdAt: NOW, updatedAt: NOW,
};
const invoiceRow = {
  id: "inv_1", tenant_id: "ten_1", account_id: "acc_1", number: "INV-000007",
  subscription_id: "sub_1", checkout_session_id: "chk_1", payment_intent_id: "pin_1",
  currency: "BDT", lines: [{ description: "Course", amountMinor: 10000 }],
  subtotal_minor: "10000", tax_minor: "500", total_minor: "10500",
  amount_paid_minor: "10500", amount_refunded_minor: "0", status: "paid",
  issued_at: NOW, void_reason: null, replaces_invoice_id: null,
  created_at: NOW, updated_at: NOW,
};
const refund = {
  id: "ref_1", tenantId: "ten_1", paymentIntentId: "pin_1", invoiceId: "inv_1",
  amountMinor: 1000, currency: "BDT", status: "pending" as const,
  reason: "duplicate charge", gatewayRefundRef: null, failureReason: null,
  createdAt: NOW, updatedAt: NOW,
};
const refundRow = {
  id: "ref_1", tenant_id: "ten_1", payment_intent_id: "pin_1", invoice_id: "inv_1",
  amount_minor: "1000", currency: "BDT", status: "pending",
  reason: "duplicate charge", gateway_refund_ref: null, failure_reason: null,
  created_at: NOW, updated_at: NOW,
};
const split = {
  id: "spl_1", tenantId: "ten_1", orderRef: "order_1", totalMinor: 10500,
  currency: "BDT",
  parts: [
    { partyId: "seller_1", bps: 9000, amountMinor: 9450 },
    { partyId: "platform", bps: 1000, amountMinor: 1050 },
  ],
  createdAt: NOW,
};
const splitRow = {
  id: "spl_1", tenant_id: "ten_1", order_ref: "order_1", total_minor: "10500",
  currency: "BDT", parts: split.parts, created_at: NOW,
};
const webhook = {
  id: "whe_1", gatewayId: "gw_1", eventId: "evt_1",
  type: "payment.succeeded" as const, gatewayRef: "gwref_1",
  status: "processed" as const, receivedAt: NOW,
};
const webhookRow = {
  id: "whe_1", gateway_id: "gw_1", event_id: "evt_1", type: "payment.succeeded",
  gateway_ref: "gwref_1", status: "processed", received_at: NOW,
};

test("constructor refuses a missing packages/db adapter", () => {
  assert.throws(() => new PostgresBillingStore(null as any), TypeError);
  assert.throws(() => new PostgresBillingStore({} as any), TypeError);
});

test("tenant writes run inside withTenant; bigint strings become exact numbers", async () => {
  const { store, calls, queue } = fakeStore([
    { match: "INSERT INTO billing_prices", rows: [priceRow] },
    { match: "INSERT INTO billing_subscriptions", rows: [subscriptionRow] },
    { match: "INSERT INTO billing_checkout_sessions", rows: [checkoutRow] },
    { match: "INSERT INTO billing_payment_intents", rows: [intentRow] },
    { match: "INSERT INTO billing_invoices", rows: [invoiceRow] },
    { match: "INSERT INTO billing_refunds", rows: [refundRow] },
    { match: "INSERT INTO billing_ledger_splits", rows: [splitRow] },
  ]);
  assert.deepEqual(await store.insertPrice(price as any), price);
  assert.deepEqual(await store.insertSubscription(subscription as any, "key-sub-1"), subscription);
  assert.deepEqual(await store.insertCheckout(checkout as any, "key-chk-1"), checkout);
  assert.deepEqual(await store.insertPaymentIntent(intent as any, "key-pin-1"), intent);
  assert.deepEqual(await store.insertInvoice(invoice as any), invoice);
  assert.deepEqual(await store.insertRefund(refund as any, "key-ref-1"), refund);
  assert.deepEqual(await store.insertSplit(split as any, "key-spl-1"), split);
  assert.equal(queue.length, 0);
  const setConfigs = calls.filter((c) => c.sql.includes("set_config"));
  assert.equal(setConfigs.length, 7);
  assert.ok(setConfigs.every((c) => c.params[0] === "ten_1"));
  const checkoutInsert = calls.find((c) => c.sql.includes("billing_checkout_sessions"));
  assert.ok(checkoutInsert?.params.includes("key-chk-1"));
});

test("updates are tenant-pinned and report no-match honestly", async () => {
  const { store, calls, queue } = fakeStore([
    { match: "UPDATE billing_prices", rows: [{ id: "prc_1" }] },
    { match: "UPDATE billing_checkout_sessions", rows: [{ id: "chk_1" }] },
    { match: "UPDATE billing_payment_intents", rows: [] },
    { match: "UPDATE billing_subscriptions", rows: [{ id: "sub_1" }] },
    { match: "UPDATE billing_invoices", rows: [{ id: "inv_1" }] },
    { match: "UPDATE billing_refunds", rows: [{ id: "ref_1" }] },
  ]);
  assert.equal(await store.updatePrice(price as any), true);
  assert.equal(await store.updateCheckout(checkout as any), true);
  assert.equal(await store.updatePaymentIntent(intent as any), false);
  assert.equal(await store.updateSubscription(subscription as any), true);
  assert.equal(await store.updateInvoice(invoice as any), true);
  assert.equal(await store.updateRefund(refund as any), true);
  assert.equal(queue.length, 0);
  for (const c of calls.filter((x) => x.sql.startsWith("UPDATE"))) {
    assert.match(c.sql, /tenant_id = \$2/);
  }
});

test("webhook events run WITHOUT tenant context (service-role path, 0002)", async () => {
  const { store, calls } = fakeStore([
    { match: "INSERT INTO billing_webhook_events", rows: [webhookRow] },
    { match: "FROM billing_webhook_events", rows: [webhookRow] },
  ]);
  assert.deepEqual(await store.insertWebhookEvent(webhook as any), webhook);
  assert.deepEqual(await store.listWebhookEvents(), [webhook]);
  assert.ok(!calls.some((c) => c.sql.includes("set_config")));
});

test("DB backstops map to billing errors (idem, webhook-once, gateway ref, split, invoice, price)", async () => {
  const { store } = fakeStore([
    { match: "INSERT INTO billing_checkout_sessions",
      error: pgError("23505", "billing_checkout_sessions_idem_scope") },
    { match: "INSERT INTO billing_webhook_events",
      error: pgError("23505", "billing_webhook_events_processed_once") },
    { match: "INSERT INTO billing_payment_intents",
      error: pgError("23505", "billing_payment_intents_gateway_ref") },
    { match: "INSERT INTO billing_ledger_splits",
      error: pgError("23505", "billing_ledger_splits_tenant_id_order_ref_key") },
    { match: "INSERT INTO billing_invoices",
      error: pgError("23505", "billing_invoices_tenant_id_number_key") },
    { match: "INSERT INTO billing_prices",
      error: pgError("23505", "billing_prices_tenant_id_product_ref_interval_currency_version_key") },
    { match: "INSERT INTO billing_idempotency_keys",
      error: pgError("23505", "billing_idempotency_keys_pkey") },
  ]);
  await assert.rejects(store.insertCheckout(checkout as any, "key-chk-1"),
    (err: any) => err.code === "IDEMPOTENCY_CONFLICT");
  await assert.rejects(store.insertWebhookEvent(webhook as any),
    (err: any) => err.code === "IDEMPOTENCY_CONFLICT");
  await assert.rejects(store.insertPaymentIntent(intent as any, "key-pin-1"),
    (err: any) => err.code === "VALIDATION_FAILED");
  await assert.rejects(store.insertSplit(split as any, "key-spl-1"),
    (err: any) => err.code === "SPLIT_MISMATCH");
  await assert.rejects(store.insertInvoice(invoice as any),
    (err: any) => err.code === "VALIDATION_FAILED");
  await assert.rejects(store.insertPrice(price as any),
    (err: any) => err.code === "VALIDATION_FAILED");
  await assert.rejects(
    store.insertOperationKey({ tenantId: "ten_1", principal: "account:acc_1",
      operation: "checkout.create", idempotencyKey: "k1", payloadHash: "h", recordId: "chk_1" }),
    (err: any) => err.code === "IDEMPOTENCY_CONFLICT");
});

test("invoiceSequenceOf derives the highest issued number, ignoring foreign formats", () => {
  assert.equal(invoiceSequenceOf([]), 0);
  assert.equal(invoiceSequenceOf(["INV-000001", "INV-000007", "INV-000003"]), 7);
  assert.equal(invoiceSequenceOf(["OTHER-9", "INV-x"]), 0);
});

test("hydrate rebuilds the store, operation index and invoice sequence", async () => {
  const { store, queue } = fakeStore([
    { match: "FROM billing_prices", rows: [priceRow] },
    { match: "FROM billing_checkout_sessions", rows: [checkoutRow] },
    { match: "FROM billing_payment_intents", rows: [intentRow] },
    { match: "FROM billing_subscriptions", rows: [subscriptionRow] },
    { match: "FROM billing_invoices", rows: [invoiceRow] },
    { match: "FROM billing_refunds", rows: [refundRow] },
    { match: "FROM billing_ledger_splits", rows: [splitRow] },
    { match: "FROM billing_idempotency_keys", rows: [{
      tenant_id: "ten_1", principal: "account:acc_1", operation: "checkout.create",
      idempotency_key: "key-chk-1", payload_hash: "hash-chk", record_id: "chk_1",
    }] },
  ]);
  const hydrated = await store.hydrate("ten_1");
  assert.equal(queue.length, 0);
  assert.deepEqual(hydrated.prices.get("prc_1"), price);
  assert.deepEqual(hydrated.checkouts.get("chk_1"), checkout);
  assert.deepEqual(hydrated.paymentIntents.get("pin_1"), intent);
  assert.deepEqual(hydrated.subscriptions.get("sub_1"), subscription);
  assert.deepEqual(hydrated.invoices.get("inv_1"), invoice);
  assert.deepEqual(hydrated.refunds.get("ref_1"), refund);
  assert.deepEqual(hydrated.splits.get("spl_1"), split);
  assert.deepEqual(
    hydrated.operationIndex.get(
      billingScopeKey("ten_1", "account:acc_1", "checkout.create", "key-chk-1")),
    { payloadHash: "hash-chk", recordId: "chk_1" });
  // INV-000007 already issued: the next number can never reuse it.
  assert.equal(hydrated.invoiceSequences.get("ten_1"), 7);
  // The real service accepts the hydrated store (no gateway = honest).
  const service = new BillingService({ gateways: {} }, hydrated);
  assert.ok(service);
});
