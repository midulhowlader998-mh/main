import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { test } from "node:test";
import { BILLING_PERMISSIONS, BillingService } from "../service.ts";
import type { ActorContext } from "../types.ts";

// SEC-29: gateway/ledger calls run outside the service lock.
const SECRET = "test-double-secret";
const actor = (id: string, perms: string[]): ActorContext =>
  ({ accountId: id, tenantId: "tenant-1", permissions: perms, requestId: "r" });
const seller = actor("seller", [BILLING_PERMISSIONS.seller, BILLING_PERMISSIONS.read]);
const buyer = actor("buyer", [BILLING_PERMISSIONS.write, BILLING_PERMISSIONS.read]);
const ops = actor("ops", [BILLING_PERMISSIONS.ops]);

function deferred<T>() {
  let resolve!: (v: T) => void;
  const promise = new Promise<T>((r) => { resolve = r; });
  return { promise, resolve };
}

function makeService(gateway: Record<string, unknown>, ledger?: unknown) {
  return new BillingService({
    gateways: { gw: gateway },
    ...(ledger ? { ledger } : {}),
  } as never);
}

async function checkoutOf(svc: BillingService, key: string) {
  const price = await svc.createPrice(seller, {
    productRef: `p-${key}`, currency: "BDT", amountMinor: 10000,
    interval: "one_time", taxRateBps: 0,
  });
  return svc.createCheckout(buyer, { priceId: price.id, idempotencyKey: `${key}-checkout-key` });
}

test("SEC-29: slow gateway createPayment does not block other operations", async () => {
  const gate = deferred<{ gatewayRef: string }>();
  let calls = 0;
  const svc = makeService({
    gatewayId: "gw",
    createPayment: () => { calls++; return gate.promise; },
    verifyWebhook: async () => { throw new Error("unused"); },
    refund: async () => ({ gatewayRefundRef: "r1" }),
  });
  const co1 = await checkoutOf(svc, "a");
  const co2 = await checkoutOf(svc, "b");
  const slow = svc.createPaymentIntent(buyer, {
    checkoutSessionId: co1.id, gatewayId: "gw", idempotencyKey: "a-intent-key",
  });
  // While the gateway call is in flight, an unrelated locked
  // operation completes (previously it queued behind the gateway).
  const price = await svc.createPrice(seller, {
    productRef: "p-other", currency: "BDT", amountMinor: 100,
    interval: "one_time", taxRateBps: 0,
  });
  assert.ok(price.id);
  // Concurrent retry with the same key replays the claimed intent,
  // no second gateway call.
  const replay = await svc.createPaymentIntent(buyer, {
    checkoutSessionId: co1.id, gatewayId: "gw", idempotencyKey: "a-intent-key",
  });
  assert.equal(replay.status, "requires_payment");
  assert.equal(calls, 1);
  gate.resolve({ gatewayRef: "gw-1" });
  const intent = await slow;
  assert.equal(intent.status, "processing");
  assert.equal(intent.gatewayRef, "gw-1");
  assert.ok(co2.id);
});

test("SEC-29: concurrent refunds cannot exceed captured amount", async () => {
  const gate = deferred<{ gatewayRefundRef: string }>();
  const svc = makeService({
    gatewayId: "gw",
    createPayment: async () => ({ gatewayRef: "gw-1" }),
    verifyWebhook: async (input: { rawBody: string; signature: string }) => {
      const expected = createHmac("sha256", SECRET).update(input.rawBody).digest("hex");
      if (input.signature !== expected) throw new Error("bad");
      return JSON.parse(input.rawBody);
    },
    refund: () => gate.promise,
  });
  const co = await checkoutOf(svc, "r");
  const intent = await svc.createPaymentIntent(buyer, {
    checkoutSessionId: co.id, gatewayId: "gw", idempotencyKey: "r-intent-key",
  });
  const event = {
    eventId: "ev1", type: "payment.succeeded", gatewayRef: "gw-1",
    amountMinor: intent.amountMinor, currency: "BDT",
  };
  const rawBody = JSON.stringify(event);
  await svc.handleWebhook("gw", {
    rawBody, signature: createHmac("sha256", SECRET).update(rawBody).digest("hex"),
  });
  const first = svc.createRefund(ops, {
    paymentIntentId: intent.id, amountMinor: intent.amountMinor,
    reason: "full", idempotencyKey: "refund-key-1",
  });
  // Second refund while the first is pending at the gateway: the
  // pending amount already counts against the cap.
  await assert.rejects(
    svc.createRefund(ops, {
      paymentIntentId: intent.id, amountMinor: 1,
      reason: "extra", idempotencyKey: "refund-key-2",
    }),
    (e: unknown) => (e as { code: string }).code === "REFUND_NOT_ALLOWED");
  gate.resolve({ gatewayRefundRef: "gw-ref-1" });
  assert.equal((await first).status, "succeeded");
});
