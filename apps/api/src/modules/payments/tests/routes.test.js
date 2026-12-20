/**
 * Wave 11 Dev1: payments HTTP routes — dotted gates, payer ownership,
 * forced payer/actor ids, namespaced idempotency, signed webhook,
 * platform-only refund/reconcile/summary, bn/en error envelope.
 * The adapter below is a TEST DOUBLE ONLY; the module ships no provider.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { PaymentsService, createPaymentsRouter, paymentsRoutes, signWebhook } from "../index.js";

const SECRET = "whsec_test_only_routes_secret_0123456789"; // test-only, >=32 (SEC-26)
let seq = 0;

function setup() {
  const clock = Date.parse("2026-12-20T10:00:00.000Z");
  const svc = new PaymentsService({
    now: () => new Date(clock).toISOString(),
    idGen: (p) => `${p}_${++seq}`,
  });
  const calls = { charge: 0, refund: 0 };
  svc.registerProvider({
    id: "gw1",
    webhookSecret: SECRET,
    currencies: ["BDT"],
    adapter: {
      async createCharge({ amountMinor, currency }) {
        calls.charge += 1;
        return { providerChargeId: `ch_${calls.charge}`, status: "pending", amountMinor, currency };
      },
      async createRefund({ amountMinor, currency }) {
        calls.refund += 1;
        return { providerRefundId: `re_${calls.refund}`, status: "succeeded", amountMinor, currency };
      },
      async getCharge() { return { providerChargeId: "ch_1", status: "pending" }; },
    },
  });
  return { svc, router: createPaymentsRouter(svc), calls, nowSec: Math.floor(clock / 1000) };
}

const actor = (accountId, permissions, tenantId = "tenant-1") => ({
  accountId, tenantId, permissions, requestId: "req-routes-test",
});
const payer = (id = "payer-1") => actor(id, ["tenant.payment.read", "tenant.payment.write"]);
const reader = (id = "reader-1") => actor(id, ["tenant.payment.read"]);
const platform = (id = "ops-1") => actor(id, ["platform.payment.read", "platform.payment.operate"], null);

const create = (router, who, over = {}) => router({
  method: "POST", path: "/api/v1/payments", actor: who,
  body: {
    providerId: "gw1", amountMinor: 50000, currency: "BDT",
    reference: "order-1", idempotencyKey: "routes-key-0001", ...over,
  },
});

test("route table: 9 routes, every one dotted or signature-verified, static before :id", () => {
  assert.equal(paymentsRoutes.length, 9);
  for (const r of paymentsRoutes) {
    assert.match(r.permission, /^(tenant|platform)\.payment\.(read|write|operate)$|^public:signature-verified$/,
      `${r.method} ${r.pattern}`);
  }
  const patterns = paymentsRoutes.map((r) => r.pattern);
  assert.ok(patterns.indexOf("/api/v1/payments/summary") < patterns.indexOf("/api/v1/payments/:id"));
  assert.ok(patterns.indexOf("/api/v1/payments/providers") < patterns.indexOf("/api/v1/payments/:id"));
});

test("create forces payerId from actor; ownership hides other payers' payments", async () => {
  const { router } = setup();
  const made = await create(router, payer(), { payerId: "victim-9" });
  assert.equal(made.status, 201, JSON.stringify(made.body));
  assert.equal(made.body.data.payerId, "payer-1", "body payerId ignored");
  assert.equal(made.body.data.status, "pending");
  const id = made.body.data.id;

  const own = await router({ method: "GET", path: `/api/v1/payments/${id}`, actor: payer() });
  assert.equal(own.status, 200);
  const other = await router({ method: "GET", path: `/api/v1/payments/${id}`, actor: reader("reader-2") });
  assert.equal(other.status, 404);
  assert.equal(other.body.error.code, "PAYMENT_NOT_FOUND");
  assert.ok(other.body.error.message.bn.length > 0);
  const ops = await router({ method: "GET", path: `/api/v1/payments/${id}`, actor: platform() });
  assert.equal(ops.status, 200, "platform reader may inspect");

  const listOther = await router({ method: "GET", path: "/api/v1/payments", actor: reader("reader-2") });
  assert.deepEqual(listOther.body.data.payments, []);
  const listOps = await router({
    method: "GET", path: "/api/v1/payments",
    actor: actor("ops-1", ["tenant.payment.read", "platform.payment.read"]),
  });
  assert.equal(listOps.body.data.payments.length, 1);
});

test("gates: reader cannot create, payer cannot refund/reconcile/summary, no tenant no create", async () => {
  const { router } = setup();
  const made = await create(router, payer());
  const id = made.body.data.id;
  assert.equal((await create(router, reader())).status, 403);
  const refund = await router({
    method: "POST", path: `/api/v1/payments/${id}/refunds`, actor: payer(),
    body: { amountMinor: 100, idempotencyKey: "refund-key-001" },
  });
  assert.equal(refund.status, 403);
  assert.equal(refund.body.error.code, "FORBIDDEN");
  assert.equal((await router({
    method: "POST", path: `/api/v1/payments/${id}/reconcile`, actor: payer(), body: {},
  })).status, 403);
  assert.equal((await router({ method: "GET", path: "/api/v1/payments/summary", actor: payer() })).status, 403);
  assert.equal((await router({ method: "GET", path: "/api/v1/payments/summary", actor: platform() })).status, 200);
  const noTenant = await create(router, actor("payer-1", ["tenant.payment.write"], null),
    { idempotencyKey: "routes-key-0002" });
  assert.equal(noTenant.status, 403);
  assert.equal(noTenant.body.error.code, "TENANT_CONTEXT_REQUIRED");
  const providers = await router({ method: "GET", path: "/api/v1/payments/providers", actor: reader() });
  assert.equal(providers.status, 200);
  assert.equal(providers.body.data.providers[0].id, "gw1");
  assert.ok(!JSON.stringify(providers.body).includes(SECRET), "secret never returned");
});

test("idempotency: replay returns original, conflict 409, same key other payer is separate", async () => {
  const { router, calls } = setup();
  const first = await create(router, payer());
  const replay = await create(router, payer());
  assert.equal(replay.body.data.id, first.body.data.id);
  assert.equal(replay.body.data.duplicateDelivery, true);
  assert.equal(calls.charge, 1, "provider charged once");
  const conflict = await create(router, payer(), { amountMinor: 60000 });
  assert.equal(conflict.status, 409);
  assert.equal(conflict.body.error.code, "IDEMPOTENCY_CONFLICT");
  const otherPayer = await create(router, payer("payer-2"));
  assert.equal(otherPayer.status, 201, "namespaced key: no cross-payer collision/probe");
  assert.notEqual(otherPayer.body.data.id, first.body.data.id);
  const noKey = await create(router, payer(), { idempotencyKey: "" });
  assert.equal(noKey.status, 400);
  assert.equal(noKey.body.error.code, "IDEMPOTENCY_KEY_REQUIRED");
});

test("webhook settles only with a valid signature; platform refund then succeeds", async () => {
  const { router, nowSec } = setup();
  const made = await create(router, payer());
  const payment = made.body.data;
  const event = {
    eventId: "evt-routes-1", type: "payment.succeeded", paymentId: payment.id,
    providerChargeId: payment.providerChargeId, amountMinor: 50000, currency: "BDT",
  };
  const rawBody = JSON.stringify(event);
  const bad = await router({
    method: "POST", path: "/api/v1/payments/webhooks/gw1",
    actor: actor("", [], null), rawBody, headers: { "x-signature": "deadbeef" },
  });
  assert.equal(bad.status, 400);
  assert.equal(bad.body.error.code, "WEBHOOK_SIGNATURE_INVALID");
  const still = await router({ method: "GET", path: `/api/v1/payments/${payment.id}`, actor: payer() });
  assert.equal(still.body.data.status, "pending", "unverified event moved nothing");

  const good = await router({
    method: "POST", path: "/api/v1/payments/webhooks/gw1",
    actor: actor("", [], null), rawBody,
    headers: { "x-signature": signWebhook({ secret: SECRET, rawBody, timestampSeconds: nowSec }) },
  });
  assert.equal(good.status, 200, JSON.stringify(good.body));
  assert.equal(good.body.data.outcome, "settled");

  const refund = await router({
    method: "POST", path: `/api/v1/payments/${payment.id}/refunds`, actor: platform(),
    body: { amountMinor: 20000, idempotencyKey: "refund-key-002", actorId: "spoofed" },
  });
  assert.equal(refund.status, 201, JSON.stringify(refund.body));
  assert.equal(refund.body.data.status, "succeeded");
  assert.equal(refund.body.data.actorId, "ops-1", "body actorId ignored");
  const refunds = await router({
    method: "GET", path: `/api/v1/payments/${payment.id}/refunds`, actor: payer(),
  });
  assert.equal(refunds.body.data.refunds.length, 1);
  const summary = await router({ method: "GET", path: "/api/v1/payments/summary", actor: platform() });
  assert.equal(summary.body.data.byCurrency.BDT.settledMinor, 50000);
  assert.equal(summary.body.data.byCurrency.BDT.refundedMinor, 20000);
});

test("honest failures: unknown provider 503, unknown route 404, sensitive metadata refused", async () => {
  const { router } = setup();
  const noProvider = await create(router, payer(), { providerId: "nope", idempotencyKey: "routes-key-0003" });
  assert.equal(noProvider.status, 503);
  assert.equal(noProvider.body.error.code, "PROVIDER_NOT_CONFIGURED");
  assert.ok(noProvider.body.error.message.bn.length > 0);
  const missing = await router({ method: "GET", path: "/api/v1/payments/nope", actor: payer() });
  assert.equal(missing.status, 404);
  const card = await create(router, payer(), {
    idempotencyKey: "routes-key-0004", metadata: { cardNumber: "4242" },
  });
  assert.equal(card.status, 400);
  assert.equal(card.body.error.code, "VALIDATION_FAILED");
});

test("SEC-17: refund retry by a different operator dedupes; same key in another tenant is separate", async () => {
  const { router, svc, calls, nowSec } = setup();
  const made = await create(router, payer());
  const payment = made.body.data;
  assert.equal(payment.tenantId, "tenant-1");
  const rawBody = JSON.stringify({
    eventId: "evt-sec17-1", type: "payment.succeeded", paymentId: payment.id,
    providerChargeId: payment.providerChargeId, amountMinor: 50000, currency: "BDT",
  });
  const good = await router({
    method: "POST", path: "/api/v1/payments/webhooks/gw1",
    actor: actor("", [], null), rawBody,
    headers: { "x-signature": signWebhook({ secret: SECRET, rawBody, timestampSeconds: nowSec }) },
  });
  assert.equal(good.body.data.outcome, "settled");
  const refund = (who) => router({
    method: "POST", path: `/api/v1/payments/${payment.id}/refunds`, actor: who,
    body: { amountMinor: 20000, idempotencyKey: "sec17-route-refund" },
  });
  const first = await refund(platform("ops-1"));
  assert.equal(first.status, 201, JSON.stringify(first.body));
  const retry = await refund(platform("ops-2"));
  assert.equal(retry.status, 201, JSON.stringify(retry.body));
  assert.equal(retry.body.data.id, first.body.data.id, "cross-operator retry replays, never double-refunds");
  assert.equal(retry.body.data.duplicateDelivery, true);
  assert.equal(calls.refund, 1);
  assert.equal(svc.listRefunds(payment.id).length, 1);
  // Same payer account + same key under another tenant: separate payment.
  const otherTenant = await create(router, actor("payer-1",
    ["tenant.payment.read", "tenant.payment.write"], "tenant-2"));
  assert.equal(otherTenant.status, 201, JSON.stringify(otherTenant.body));
  assert.notEqual(otherTenant.body.data.id, payment.id);
  assert.equal(otherTenant.body.data.tenantId, "tenant-2");
  // Same account under tenant-2 cannot read tenant-1's payment.
  const crossTenantRead = await router({
    method: "GET", path: `/api/v1/payments/${payment.id}`,
    actor: actor("payer-1", ["tenant.payment.read"], "tenant-2"),
  });
  assert.equal(crossTenantRead.status, 404);
  assert.equal(crossTenantRead.body.error.code, "PAYMENT_NOT_FOUND");
});
