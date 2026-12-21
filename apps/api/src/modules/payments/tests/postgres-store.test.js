import { test } from "node:test";
import assert from "node:assert/strict";
// Real packages/db adapter over a recording fake pool: transaction
// framing and DbError wrapping are genuine, only the server is
// scripted. No live PostgreSQL is claimed.
import { createPostgresAdapter } from "../../../../../../packages/db/src/index.js";
import { PostgresPaymentsStore, paymentsScopeKey } from "../postgres-store.js";

function fakeStore(script) {
  const calls = [];
  const queue = [...script];
  async function query(text, params = []) {
    calls.push({ sql: text, params });
    if (["BEGIN", "COMMIT", "ROLLBACK"].includes(text.trim()) ||
        text.includes("set_config('app.tenant_id'")) {
      return { rows: [], rowCount: 0 };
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
  return { store: new PostgresPaymentsStore(createPostgresAdapter({ pool })), calls, queue };
}

const pgError = (code, constraint, message) =>
  Object.assign(new Error(message ?? `duplicate key ${constraint}`), { code, constraint });

const NOW = "2026-12-20T00:00:00.000Z";
const providerView = {
  id: "gw_1", enabled: true, currencies: ["BDT"], webhookConfigured: true,
  capabilities: { refund: true, reconcile: true, customWebhookVerify: false, customWebhookParse: false },
};
const providerRow = {
  id: "gw_1", enabled: true, currencies: ["BDT"], webhook_configured: true,
  supports_refund: true, supports_reconcile: true,
  created_at: NOW, updated_at: NOW,
};
const payment = {
  id: "pay_1", tenantId: "ten_1", providerId: "gw_1", providerChargeId: "chg_1", amountMinor: 10500,
  currency: "BDT", reference: "order_1", payerId: "acc_1", metadata: { course: "c1" },
  status: "succeeded", redirectUrl: null, mismatch: null, lastError: null,
  createdAt: NOW, updatedAt: NOW, settledAt: NOW,
};
const paymentRow = {
  id: "pay_1", tenant_id: "ten_1", provider_id: "gw_1", provider_charge_id: "chg_1",
  amount_minor: "10500", currency: "BDT", reference: "order_1", payer_id: "acc_1",
  metadata: { course: "c1" }, status: "succeeded", redirect_url: null,
  mismatch: null, last_error: null, settled_at: new Date(NOW),
  created_at: NOW, updated_at: NOW,
};
const settlement = {
  id: "stl_1", paymentId: "pay_1", providerId: "gw_1", amountMinor: 10500,
  currency: "BDT", source: "webhook", eventId: "evt_1", settledAt: NOW,
};
const settlementRow = {
  id: "stl_1", payment_id: "pay_1", provider_id: "gw_1", amount_minor: "10500",
  currency: "BDT", source: "webhook", event_id: "evt_1", settled_at: NOW,
};
const refund = {
  id: "rfd_1", tenantId: "ten_1", paymentId: "pay_1", providerId: "gw_1", providerRefundId: "rchg_1",
  amountMinor: 1000, currency: "BDT", status: "succeeded", reason: "duplicate",
  actorId: "ops_1", mismatch: null, lastError: null,
  createdAt: NOW, updatedAt: NOW, settledAt: NOW,
};
const refundRow = {
  id: "rfd_1", tenant_id: "ten_1", payment_id: "pay_1", provider_id: "gw_1", provider_refund_id: "rchg_1",
  amount_minor: "1000", currency: "BDT", status: "succeeded", reason: "duplicate",
  actor_id: "ops_1", mismatch: null, last_error: null, settled_at: NOW,
  created_at: NOW, updated_at: NOW,
};
const webhook = {
  id: "whe_1", providerId: "gw_1", eventId: "evt_1", type: "payment.succeeded",
  paymentId: "pay_1", refundId: null, amountMinor: 10500, currency: "BDT",
  outcome: "settled", bodyFingerprint: "fp-body", receivedAt: NOW,
};
const webhookRow = {
  id: "whe_1", provider_id: "gw_1", event_id: "evt_1", type: "payment.succeeded",
  payment_id: "pay_1", refund_id: null, amount_minor: "10500", currency: "BDT",
  outcome: "settled", body_fingerprint: "fp-body", received_at: NOW,
};

test("constructor refuses a missing packages/db adapter", () => {
  assert.throws(() => new PostgresPaymentsStore(null), TypeError);
  assert.throws(() => new PostgresPaymentsStore({}), TypeError);
});

test("provider view persists without secrets; payment/settlement/refund round-trip", async () => {
  const { store, calls, queue } = fakeStore([
    { match: "INSERT INTO payments_providers", rows: [providerRow] },
    { match: "FROM payments_providers", rows: [providerRow] },
    { match: "INSERT INTO payments_payments", rows: [paymentRow] },
    { match: "INSERT INTO payments_settlements", rows: [settlementRow] },
    { match: "INSERT INTO payments_refunds", rows: [refundRow] },
    { match: "UPDATE payments_payments", rows: [{ id: "pay_1" }] },
    { match: "UPDATE payments_refunds", rows: [] },
    { match: "INSERT INTO payments_webhook_events", rows: [webhookRow] },
    { match: "INSERT INTO payments_audit_log" },
  ]);
  assert.deepEqual(await store.upsertProvider(providerView, { now: NOW }), providerView);
  assert.deepEqual(await store.listProviders(), [providerView]);
  assert.deepEqual(
    await store.insertPayment(payment, { idempotencyKey: "key-pay-1", fingerprint: "fp-pay" }),
    payment);
  assert.deepEqual(await store.insertSettlement(settlement), settlement);
  assert.deepEqual(
    await store.insertRefund(refund, { idempotencyKey: "key-rfd-1", fingerprint: "fp-rfd" }),
    refund);
  assert.equal(await store.updatePayment(payment), true);
  assert.equal(await store.updateRefund(refund), false);
  assert.deepEqual(await store.insertWebhookEvent(webhook), webhook);
  await store.appendAudit({ id: "aud_1", action: "payment.settled", entityId: "pay_1",
    detail: { amountMinor: 10500 }, at: NOW });
  assert.equal(queue.length, 0);
  // No secret-shaped column or param ever reaches the provider table.
  const providerInsert = calls.find((c) => c.sql.includes("payments_providers"));
  assert.ok(!/secret|adapter/i.test(providerInsert.sql));
  const paymentInsert = calls.find((c) => c.sql.includes("INSERT INTO payments_payments"));
  assert.ok(paymentInsert.params.includes("key-pay-1"));
  assert.ok(paymentInsert.params.includes("fp-pay"));
});

test("insert without caller idempotency material is refused before any SQL", async () => {
  const { store, calls } = fakeStore([]);
  await assert.rejects(store.insertPayment(payment, {}),
    (err) => err.code === "VALIDATION_FAILED");
  await assert.rejects(store.insertRefund(refund, { idempotencyKey: "k" }),
    (err) => err.code === "VALIDATION_FAILED");
  assert.equal(calls.length, 0);
});

test("DB backstops map to payments errors (idem, settlement-once, webhook, refund cap)", async () => {
  const { store } = fakeStore([
    { match: "INSERT INTO payments_payments",
      error: pgError("23505", "payments_payments_idem_scope") },
    { match: "INSERT INTO payments_settlements",
      error: pgError("23505", "payments_settlements_payment_id_key") },
    { match: "INSERT INTO payments_webhook_events",
      error: pgError("23505", "payments_webhook_events_provider_id_event_id_key") },
    { match: "INSERT INTO payments_refunds",
      error: pgError("P0001", "", "refund exceeds settled amount for payment pay_1") },
    { match: "INSERT INTO payments_refunds",
      error: pgError("P0001", "", "refund for unsettled payment pay_2") },
  ]);
  await assert.rejects(
    store.insertPayment(payment, { idempotencyKey: "k", fingerprint: "f" }),
    (err) => err.code === "IDEMPOTENCY_CONFLICT");
  await assert.rejects(store.insertSettlement(settlement),
    (err) => err.code === "IDEMPOTENCY_CONFLICT");
  await assert.rejects(store.insertWebhookEvent(webhook),
    (err) => err.code === "IDEMPOTENCY_CONFLICT");
  await assert.rejects(
    store.insertRefund(refund, { idempotencyKey: "k", fingerprint: "f" }),
    (err) => err.code === "REFUND_EXCEEDS_SETTLED");
  await assert.rejects(
    store.insertRefund(refund, { idempotencyKey: "k", fingerprint: "f" }),
    (err) => err.code === "PAYMENT_NOT_SETTLED");
});

test("hydrate restores records + idempotency; providers are NOT fabricated", async () => {
  const { store, queue } = fakeStore([
    { match: "FROM payments_providers", rows: [providerRow] },
    { match: "FROM payments_payments",
      rows: [{ ...paymentRow, idempotency_key: "key-pay-1", idempotency_fingerprint: "fp-pay",
        idempotency_principal: "account:acc_1" }] },
    { match: "FROM payments_settlements", rows: [settlementRow] },
    { match: "FROM payments_refunds",
      rows: [{ ...refundRow, idempotency_key: "key-rfd-1", idempotency_fingerprint: "fp-rfd",
        idempotency_principal: "resource:payment:pay_1" }] },
    { match: "FROM payments_webhook_events", rows: [webhookRow] },
    { match: "FROM payments_audit_log", rows: [{
      id: "aud_1", action: "payment.settled", entity_id: "pay_1",
      detail: { amountMinor: 10500 }, created_at: NOW,
    }] },
    { match: "FROM payments_kill_switch_history", rows: [{
      flag: "refunds", value: false, actor_id: "ops_1",
      reason: "incident", created_at: NOW,
    }] },
  ]);
  const { service, providers } = await store.hydrate();
  assert.equal(queue.length, 0);
  assert.deepEqual(providers, [providerView]);
  // No adapter was invented: the host must re-register before charging.
  assert.equal(service.providers.size, 0);
  assert.deepEqual(service.getSettlement("pay_1"), settlement);
  const view = service.getPayment("pay_1");
  assert.equal(view.settled, true);
  assert.equal(view.refundedMinor, 1000);
  assert.equal(view.refundableMinor, 9500);
  assert.deepEqual(
    service.paymentIdem.get(paymentsScopeKey("ten_1", "account:acc_1", "payment.create", "key-pay-1")),
    { fingerprint: "fp-pay", paymentId: "pay_1" });
  assert.deepEqual(
    service.refundIdem.get(paymentsScopeKey("ten_1", "resource:payment:pay_1", "payment.refund", "key-rfd-1")),
    { fingerprint: "fp-rfd", refundId: "rfd_1" });
  assert.equal(service.webhookEvents.get("gw_1:evt_1").outcome, "settled");
  assert.equal(service.listAudit().length, 1);
  assert.equal(service.killSwitch.isEnabled("refunds"), false,
    "kill-switch history hydrated (Wave 18)");
  // Charging with no registered provider fails honestly, never fakes.
  await assert.rejects(
    service.createPayment({ providerId: "gw_1", amountMinor: 100, currency: "BDT",
      idempotencyKey: "key-new-1", reference: "order_2" }),
    (err) => err.code === "PROVIDER_NOT_CONFIGURED");
});

test("unsafe bigint is refused, never rounded", async () => {
  const { store } = fakeStore([
    { match: "FROM payments_providers", rows: [] },
    { match: "FROM payments_payments",
      rows: [{ ...paymentRow, amount_minor: "9007199254740993",
        idempotency_key: "k", idempotency_fingerprint: "f",
        idempotency_principal: "account:acc_1" }] },
    { match: "FROM payments_settlements", rows: [] },
    { match: "FROM payments_refunds", rows: [] },
    { match: "FROM payments_webhook_events", rows: [] },
    { match: "FROM payments_audit_log", rows: [] },
    { match: "FROM payments_kill_switch_history", rows: [] },
  ]);
  await assert.rejects(store.loadSnapshot(), /not a safe integer/);
});

test("Wave 29 split: tenant money writes carry tenant context, platform/plain do not", async () => {
  const { store, calls } = fakeStore([
    { match: "INSERT INTO payments_payments", rows: [paymentRow] },
    { match: "INSERT INTO payments_settlements", rows: [settlementRow] },
    { match: "INSERT INTO payments_refunds", rows: [refundRow] },
    { match: "INSERT INTO payments_payments",
      rows: [{ ...paymentRow, tenant_id: null }] },
    { match: "INSERT INTO payments_webhook_events", rows: [webhookRow] },
    { match: "INSERT INTO payments_audit_log" },
  ]);
  await store.insertPayment(payment,
    { idempotencyKey: "k1", fingerprint: "f1" });
  await store.insertSettlement(settlement, { tenantId: "ten_1" });
  await store.insertRefund(refund,
    { idempotencyKey: "k2", fingerprint: "f2" });
  const contexts = () => calls
    .filter((c) => c.sql.includes("set_config('app.tenant_id'"))
    .map((c) => c.params[0]);
  assert.deepEqual(contexts(), ["ten_1", "ten_1", "ten_1"],
    "payment + settlement + refund each ran withTenant(ten_1)");
  // NULL-tenant platform charge, webhook and audit: plain, no
  // tenant context is invented for them.
  await store.insertPayment({ ...payment, id: "pay_platform",
    tenantId: null }, { idempotencyKey: "k3", fingerprint: "f3" });
  await store.insertWebhookEvent(webhook);
  await store.appendAudit({ id: "aud_2", action: "payment.settled",
    entityId: "pay_1", detail: {}, at: NOW });
  assert.deepEqual(contexts(), ["ten_1", "ten_1", "ten_1"],
    "platform/webhook/audit writes stayed on the plain connection");
});
