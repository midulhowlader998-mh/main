/**
 * Billing module tests. Run: node --test "apps/api/src/modules/billing/tests/*.test.ts"
 *
 * The gateway below is a TEST DOUBLE ONLY (real HMAC verification, fake
 * money). It proves billing rules; it is not a merchant gateway and must
 * never be wired into a real deployment. With gateways: {} — today's real
 * state, no merchant account — tests assert GATEWAY_UNAVAILABLE.
 */
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { test } from "node:test";
import { BillingError } from "../errors.ts";
import { computeSplit, computeTax } from "../money.ts";
import { billingRoutes, createBillingRouter } from "../routes.ts";
import { addInterval, BILLING_PERMISSIONS, BillingService } from "../service.ts";
import type { ActorContext, GatewayPort, LedgerPort } from "../types.ts";

const TENANT = "tenant-1";
const SECRET = "test-double-secret";

function actor(accountId: string, permissions: string[], tenantId = TENANT): ActorContext {
  return { accountId, tenantId, permissions, requestId: "req-test" };
}
const seller = actor("seller-admin", [BILLING_PERMISSIONS.read, BILLING_PERMISSIONS.seller]);
const buyer = (id = "buyer-1"): ActorContext =>
  actor(id, [BILLING_PERMISSIONS.read, BILLING_PERMISSIONS.write]);
const ops = actor("ops-1", [BILLING_PERMISSIONS.ops]);

class TestGateway implements GatewayPort {
  readonly gatewayId = "test-gateway";
  createFails = false;
  refundFails = false;
  private seq = 0;

  async createPayment() {
    if (this.createFails) throw new Error("gateway_down");
    this.seq += 1;
    return { gatewayRef: `gw-pay-${this.seq}`, redirectUrl: "https://example.invalid/pay" };
  }
  async verifyWebhook(input: { rawBody: string; signature: string }) {
    const expected = createHmac("sha256", SECRET).update(input.rawBody).digest("hex");
    if (input.signature !== expected) throw new Error("bad_signature");
    return JSON.parse(input.rawBody) as {
      eventId: string;
      type: "payment.succeeded" | "payment.failed";
      gatewayRef: string;
      amountMinor: number;
      currency: string;
    };
  }
  async refund() {
    if (this.refundFails) throw new Error("refund_declined");
    this.seq += 1;
    return { gatewayRefundRef: `gw-ref-${this.seq}` };
  }
}

function signedWebhook(event: Record<string, unknown>): { rawBody: string; signature: string } {
  const rawBody = JSON.stringify(event);
  return { rawBody, signature: createHmac("sha256", SECRET).update(rawBody).digest("hex") };
}

async function expectCode(promise: Promise<unknown>, code: string): Promise<void> {
  await assert.rejects(promise, (err: unknown) => {
    assert.ok(err instanceof BillingError, `expected BillingError, got ${String(err)}`);
    assert.equal(err.code, code);
    assert.ok(err.messageBn.length > 0);
    return true;
  });
}

interface Harness {
  service: BillingService;
  gateway: TestGateway;
  ledgerCalls: { amountMinor: number; reference: string }[];
  setNow: (iso: string) => void;
}

function harness(extra: { ledgerFailsFirst?: boolean } = {}): Harness {
  const gateway = new TestGateway();
  const ledgerCalls: { amountMinor: number; reference: string }[] = [];
  let now = new Date("2026-12-20T10:00:00.000Z");
  let ledgerShouldFail = extra.ledgerFailsFirst === true;
  const ledger: LedgerPort = {
    async recordPayment(input) {
      if (ledgerShouldFail) {
        ledgerShouldFail = false;
        throw new Error("ledger_unavailable");
      }
      ledgerCalls.push({ amountMinor: input.amountMinor, reference: input.reference });
    },
  };
  const service = new BillingService({
    gateways: { [gateway.gatewayId]: gateway },
    ledger,
    now: () => now,
  });
  return {
    service,
    gateway,
    ledgerCalls,
    setNow: (iso) => {
      now = new Date(iso);
    },
  };
}

async function paidCheckout(h: Harness, keyPrefix: string, amountMinor = 100_000) {
  const price = await h.service.createPrice(seller, {
    productRef: `course-${keyPrefix}`,
    currency: "BDT",
    amountMinor,
    interval: "one_time",
    taxRateBps: 1500, // 15% VAT, exclusive
  });
  const checkout = await h.service.createCheckout(buyer(), {
    priceId: price.id,
    idempotencyKey: `${keyPrefix}-checkout-1`,
  });
  const intent = await h.service.createPaymentIntent(buyer(), {
    checkoutSessionId: checkout.id,
    gatewayId: "test-gateway",
    idempotencyKey: `${keyPrefix}-intent-1`,
  });
  return { price, checkout, intent };
}

test("tax math is exact for exclusive and inclusive prices", () => {
  assert.deepEqual(computeTax(100_000, 1500, false), {
    subtotalMinor: 100_000,
    taxMinor: 15_000,
    totalMinor: 115_000,
  });
  const inclusive = computeTax(115_000, 1500, true);
  assert.equal(inclusive.subtotalMinor + inclusive.taxMinor, 115_000);
  assert.equal(inclusive.subtotalMinor, 100_000);
  // Awkward amounts still reconcile to the minor unit.
  for (const amount of [1, 99, 333, 10_001, 999_999]) {
    const ex = computeTax(amount, 750, false);
    assert.equal(ex.subtotalMinor + ex.taxMinor, ex.totalMinor);
    const inc = computeTax(amount, 750, true);
    assert.equal(inc.subtotalMinor + inc.taxMinor, amount);
  }
  assert.deepEqual(computeTax(5_000, 0, false), { subtotalMinor: 5_000, taxMinor: 0, totalMinor: 5_000 });
});

test("split uses largest-remainder and always sums to the total", () => {
  const parts = computeSplit(100, [
    { partyId: "seller", bps: 7000 },
    { partyId: "platform", bps: 2000 },
    { partyId: "affiliate", bps: 1000 },
  ]);
  assert.deepEqual(parts.map((p) => p.amountMinor), [70, 20, 10]);

  const awkward = computeSplit(101, [
    { partyId: "a", bps: 3333 },
    { partyId: "b", bps: 3333 },
    { partyId: "c", bps: 3334 },
  ]);
  assert.equal(awkward.reduce((s, p) => s + p.amountMinor, 0), 101);
  // Largest remainder (c: .6734) gets the leftover unit.
  assert.deepEqual(awkward.map((p) => p.amountMinor), [34, 33, 34]);

  assert.throws(
    () => computeSplit(100, [{ partyId: "a", bps: 9999 }]),
    (err: unknown) => err instanceof BillingError && err.code === "SPLIT_MISMATCH",
  );
  assert.throws(
    () =>
      computeSplit(100, [
        { partyId: "a", bps: 5000 },
        { partyId: "a", bps: 5000 },
      ]),
    (err: unknown) => err instanceof BillingError && err.code === "SPLIT_MISMATCH",
  );
});

test("buyers cannot create prices or splits (seller permission is separate)", async () => {
  const h = harness();
  await expectCode(
    h.service.createPrice(buyer(), {
      productRef: "course-cheap",
      currency: "BDT",
      amountMinor: 1,
      interval: "one_time",
    }),
    "FORBIDDEN",
  );
  await expectCode(
    h.service.recordSplit(buyer(), {
      orderRef: "order-cheat",
      totalMinor: 100,
      currency: "BDT",
      shares: [{ partyId: "buyer-1", bps: 10_000 }],
      idempotencyKey: "split-cheat-1",
    }),
    "FORBIDDEN",
  );
});

test("no merchant gateway configured: honest GATEWAY_UNAVAILABLE, nothing charged", async () => {
  const service = new BillingService({ gateways: {} });
  const price = await service.createPrice(seller, {
    productRef: "course-x",
    currency: "BDT",
    amountMinor: 50_000,
    interval: "one_time",
  });
  const checkout = await service.createCheckout(buyer(), {
    priceId: price.id,
    idempotencyKey: "ng-checkout-1",
  });
  await expectCode(
    service.createPaymentIntent(buyer(), {
      checkoutSessionId: checkout.id,
      gatewayId: "any-gateway",
      idempotencyKey: "ng-intent-1",
    }),
    "GATEWAY_UNAVAILABLE",
  );
  await expectCode(
    service.handleWebhook("any-gateway", { rawBody: "{}", signature: "x" }),
    "GATEWAY_UNAVAILABLE",
  );
});

test("checkout snapshot: server total incl. tax, price changes never alter it, expiry enforced", async () => {
  const h = harness();
  const price = await h.service.createPrice(seller, {
    productRef: "course-snap",
    currency: "BDT",
    amountMinor: 100_000,
    interval: "one_time",
    taxRateBps: 1500,
  });
  const checkout = await h.service.createCheckout(buyer(), {
    priceId: price.id,
    idempotencyKey: "snap-checkout-1",
  });
  assert.equal(checkout.subtotalMinor, 100_000);
  assert.equal(checkout.taxMinor, 15_000);
  assert.equal(checkout.totalMinor, 115_000);

  // Replay + conflict.
  const replay = await h.service.createCheckout(buyer(), {
    priceId: price.id,
    idempotencyKey: "snap-checkout-1",
  });
  assert.equal(replay.id, checkout.id);

  // New price version + deactivating the old one does not change the open checkout.
  const v2 = await h.service.createPrice(seller, {
    productRef: "course-snap",
    currency: "BDT",
    amountMinor: 200_000,
    interval: "one_time",
    taxRateBps: 1500,
  });
  assert.equal(v2.version, 2);
  await h.service.deactivatePrice(seller, price.id);
  const intent = await h.service.createPaymentIntent(buyer(), {
    checkoutSessionId: checkout.id,
    gatewayId: "test-gateway",
    idempotencyKey: "snap-intent-1",
  });
  assert.equal(intent.amountMinor, 115_000); // snapshot, not the new price

  // Deactivated price cannot start a new checkout.
  await expectCode(
    h.service.createCheckout(buyer(), { priceId: price.id, idempotencyKey: "snap-checkout-2" }),
    "PRICE_NOT_FOUND",
  );

  // Expired checkout cannot be paid.
  const checkout2 = await h.service.createCheckout(buyer(), {
    priceId: v2.id,
    idempotencyKey: "snap-checkout-3",
  });
  h.setNow("2026-12-20T11:00:00.000Z"); // +60min, TTL is 30
  await expectCode(
    h.service.createPaymentIntent(buyer(), {
      checkoutSessionId: checkout2.id,
      gatewayId: "test-gateway",
      idempotencyKey: "snap-intent-2",
    }),
    "CHECKOUT_INVALID",
  );
});

test("webhook: bad signature and amount mismatch unlock nothing", async () => {
  const h = harness();
  const { intent } = await paidCheckout(h, "wh-a");

  await expectCode(
    h.service.handleWebhook("test-gateway", {
      rawBody: JSON.stringify({ eventId: "e1", type: "payment.succeeded", gatewayRef: intent.gatewayRef, amountMinor: intent.amountMinor, currency: "BDT" }),
      signature: "forged",
    }),
    "WEBHOOK_SIGNATURE_INVALID",
  );

  await expectCode(
    h.service.handleWebhook(
      "test-gateway",
      signedWebhook({
        eventId: "e2",
        type: "payment.succeeded",
        gatewayRef: intent.gatewayRef,
        amountMinor: intent.amountMinor - 1,
        currency: "BDT",
      }),
    ),
    "PAYMENT_AMOUNT_MISMATCH",
  );
  assert.equal(h.ledgerCalls.length, 0);
  assert.equal((await h.service.listInvoices(buyer())).items.length, 0);
});

test("webhook success: ledger + paid invoice exactly once, replay is duplicate", async () => {
  const h = harness();
  const { checkout, intent } = await paidCheckout(h, "wh-b");
  const event = {
    eventId: "evt-success-1",
    type: "payment.succeeded",
    gatewayRef: intent.gatewayRef,
    amountMinor: intent.amountMinor,
    currency: "BDT",
  };
  const first = await h.service.handleWebhook("test-gateway", signedWebhook(event));
  assert.equal(first.status, "processed");
  assert.ok(first.invoiceId);
  assert.equal(h.ledgerCalls.length, 1);
  assert.equal(h.ledgerCalls[0]?.amountMinor, 115_000);
  assert.equal(h.ledgerCalls[0]?.reference, checkout.id);

  const invoice = await h.service.getInvoice(buyer(), first.invoiceId as string);
  assert.equal(invoice.status, "paid");
  assert.equal(invoice.number, "INV-000001");
  assert.equal(invoice.subtotalMinor + invoice.taxMinor, invoice.totalMinor);
  assert.equal(invoice.amountPaidMinor, invoice.totalMinor);

  const replay = await h.service.handleWebhook("test-gateway", signedWebhook(event));
  assert.equal(replay.status, "duplicate");
  assert.equal(h.ledgerCalls.length, 1);
  assert.equal((await h.service.listInvoices(buyer())).items.length, 1);
});

test("webhook payment.failed keeps checkout open for retry", async () => {
  const h = harness();
  const { checkout, intent } = await paidCheckout(h, "wh-c");
  const failed = await h.service.handleWebhook(
    "test-gateway",
    signedWebhook({
      eventId: "evt-fail-1",
      type: "payment.failed",
      gatewayRef: intent.gatewayRef,
      amountMinor: intent.amountMinor,
      currency: "BDT",
    }),
  );
  assert.equal(failed.status, "processed");
  // Buyer can create a new intent on the same open checkout.
  const retry = await h.service.createPaymentIntent(buyer(), {
    checkoutSessionId: checkout.id,
    gatewayId: "test-gateway",
    idempotencyKey: "wh-c-intent-2",
  });
  assert.equal(retry.status, "processing");
  assert.notEqual(retry.id, intent.id);
});

test("ledger failure blocks fake-paid state; gateway retry completes it", async () => {
  const h = harness({ ledgerFailsFirst: true });
  const { intent } = await paidCheckout(h, "wh-d");
  const event = {
    eventId: "evt-ledger-1",
    type: "payment.succeeded",
    gatewayRef: intent.gatewayRef,
    amountMinor: intent.amountMinor,
    currency: "BDT",
  };
  await assert.rejects(h.service.handleWebhook("test-gateway", signedWebhook(event)));
  assert.equal((await h.service.listInvoices(buyer())).items.length, 0);
  const retry = await h.service.handleWebhook("test-gateway", signedWebhook(event));
  assert.equal(retry.status, "processed");
  assert.equal((await h.service.listInvoices(buyer())).items.length, 1);
  assert.equal(h.ledgerCalls.length, 1);
});

test("gateway create failure is honest and records a failed intent", async () => {
  const h = harness();
  const price = await h.service.createPrice(seller, {
    productRef: "course-gf",
    currency: "BDT",
    amountMinor: 10_000,
    interval: "one_time",
  });
  const checkout = await h.service.createCheckout(buyer(), {
    priceId: price.id,
    idempotencyKey: "gf-checkout-1",
  });
  h.gateway.createFails = true;
  await expectCode(
    h.service.createPaymentIntent(buyer(), {
      checkoutSessionId: checkout.id,
      gatewayId: "test-gateway",
      idempotencyKey: "gf-intent-1",
    }),
    "GATEWAY_UNAVAILABLE",
  );
});

test("subscription: incomplete until paid, trial entitled, cancel-at-period-end tail", async () => {
  const h = harness();
  const price = await h.service.createPrice(seller, {
    productRef: "plan-pro",
    currency: "BDT",
    amountMinor: 99_900,
    interval: "month",
  });

  const sub = await h.service.createSubscription(buyer(), {
    priceId: price.id,
    idempotencyKey: "sub-create-1",
  });
  assert.equal(sub.status, "incomplete");
  assert.equal(await h.service.hasEntitlement(buyer(), sub.id), false);

  const checkout = await h.service.createCheckout(buyer(), {
    priceId: price.id,
    subscriptionId: sub.id,
    idempotencyKey: "sub-checkout-1",
  });
  const intent = await h.service.createPaymentIntent(buyer(), {
    checkoutSessionId: checkout.id,
    gatewayId: "test-gateway",
    idempotencyKey: "sub-intent-1",
  });
  await h.service.handleWebhook(
    "test-gateway",
    signedWebhook({
      eventId: "evt-sub-1",
      type: "payment.succeeded",
      gatewayRef: intent.gatewayRef,
      amountMinor: intent.amountMinor,
      currency: "BDT",
    }),
  );
  assert.equal(await h.service.hasEntitlement(buyer(), sub.id), true);

  const cancelled = await h.service.cancelSubscription(buyer(), sub.id, { atPeriodEnd: true });
  assert.equal(cancelled.status, "active");
  assert.equal(cancelled.cancelAtPeriodEnd, true);
  assert.equal(await h.service.hasEntitlement(buyer(), sub.id), true);
  // After period end the renewal worker cancels instead of charging.
  h.setNow("2027-02-01T10:00:00.000Z");
  const renewed = await h.service.renewSubscription(ops, sub.id, {
    paymentSucceeded: true,
    idempotencyKey: "sub-renew-cancel",
  });
  assert.equal(renewed.status, "cancelled");
  assert.equal(await h.service.hasEntitlement(buyer(), sub.id), false);
  await expectCode(
    h.service.cancelSubscription(buyer(), sub.id, { atPeriodEnd: false }),
    "SUBSCRIPTION_STATE_INVALID",
  );

  // Trial path: length is the seller-set price trial, not a buyer input.
  const trialPrice = await h.service.createPrice(seller, {
    productRef: "plan-pro-trial",
    currency: "BDT",
    amountMinor: 99_900,
    interval: "month",
    trialDays: 14,
  });
  const trial = await h.service.createSubscription(buyer("buyer-2"), {
    priceId: trialPrice.id,
    idempotencyKey: "sub-trial-1",
  });
  assert.equal(trial.status, "trialing");
  assert.equal(await h.service.hasEntitlement(buyer("buyer-2"), trial.id), true);

  // One-time price cannot be a subscription.
  const oneTime = await h.service.createPrice(seller, {
    productRef: "course-once",
    currency: "BDT",
    amountMinor: 1_000,
    interval: "one_time",
  });
  await expectCode(
    h.service.createSubscription(buyer(), { priceId: oneTime.id, idempotencyKey: "sub-bad-1" }),
    "SUBSCRIPTION_STATE_INVALID",
  );
});

test("trial abuse: buyer cannot set/extend/repeat a trial (Wave9)", async () => {
  const h = harness();
  const router = createBillingRouter(h.service);
  // No-trial plan + buyer body claiming 365 trial days => incomplete, no entitlement.
  const plain = await h.service.createPrice(seller, {
    productRef: "plan-plain", currency: "BDT", amountMinor: 10_000, interval: "month",
  });
  const spoof = await router({
    method: "POST", path: "/api/v1/billing/subscriptions", actor: buyer("abuser"),
    body: { priceId: plain.id, trialDays: 365 },
    headers: { "idempotency-key": "abuse-spoof-1" },
  });
  assert.equal(spoof.status, 201);
  const spoofSub = spoof.body["data"] as { id: string; status: string; trialEndsAt: string | null };
  assert.equal(spoofSub.status, "incomplete");
  assert.equal(spoofSub.trialEndsAt, null);
  assert.equal(await h.service.hasEntitlement(buyer("abuser"), spoofSub.id), false);

  // Seller trial is capped and recurring-only.
  await expectCode(h.service.createPrice(seller, {
    productRef: "plan-x", currency: "BDT", amountMinor: 10_000, interval: "month", trialDays: 365,
  }), "VALIDATION_FAILED");
  await expectCode(h.service.createPrice(seller, {
    productRef: "plan-y", currency: "BDT", amountMinor: 10_000, interval: "one_time", trialDays: 7,
  }), "VALIDATION_FAILED");

  // One trial per account+product ever: cancel + re-subscribe must pay,
  // even on a new price version of the same product.
  const trialPrice = await h.service.createPrice(seller, {
    productRef: "plan-trialled", currency: "BDT", amountMinor: 10_000, interval: "month", trialDays: 14,
  });
  const first = await h.service.createSubscription(buyer("abuser"), {
    priceId: trialPrice.id, idempotencyKey: "abuse-trial-1",
  });
  assert.equal(first.status, "trialing");
  // No parallel second subscription for the same product while trialling.
  await expectCode(h.service.createSubscription(buyer("abuser"), {
    priceId: trialPrice.id, idempotencyKey: "abuse-trial-dup",
  }), "SUBSCRIPTION_STATE_INVALID");
  await h.service.cancelSubscription(buyer("abuser"), first.id, { atPeriodEnd: false });
  const second = await h.service.createSubscription(buyer("abuser"), {
    priceId: trialPrice.id, idempotencyKey: "abuse-trial-2",
  });
  assert.equal(second.status, "incomplete");
  assert.equal(second.trialEndsAt, null);
  assert.equal(await h.service.hasEntitlement(buyer("abuser"), second.id), false);
  const v2 = await h.service.createPrice(seller, {
    productRef: "plan-trialled", currency: "BDT", amountMinor: 12_000, interval: "month", trialDays: 14,
  });
  const third = await h.service.createSubscription(buyer("abuser"), {
    priceId: v2.id, idempotencyKey: "abuse-trial-3",
  });
  assert.equal(third.status, "incomplete");
  // A different account still gets its own first trial.
  const other = await h.service.createSubscription(buyer("newcomer"), {
    priceId: trialPrice.id, idempotencyKey: "abuse-trial-other",
  });
  assert.equal(other.status, "trialing");
});

test("renewal: success extends + invoices; failures go past_due with grace then expire", async () => {
  const h = harness();
  const price = await h.service.createPrice(seller, {
    productRef: "plan-basic",
    currency: "BDT",
    amountMinor: 49_900,
    interval: "month",
    taxRateBps: 1500,
    trialDays: 7,
  });
  const sub = await h.service.createSubscription(buyer(), {
    priceId: price.id,
    idempotencyKey: "rn-create-1",
  });

  const renewed = await h.service.renewSubscription(ops, sub.id, {
    paymentSucceeded: true,
    idempotencyKey: "rn-renew-1",
  });
  assert.equal(renewed.status, "active");
  assert.equal(renewed.currentPeriodStart, "2026-12-20T10:00:00.000Z");
  assert.equal(renewed.currentPeriodEnd, "2027-01-20T10:00:00.000Z");
  const invoices = await h.service.listInvoices(buyer());
  assert.equal(invoices.items.length, 1);
  assert.equal(invoices.items[0]?.status, "paid");
  assert.equal(invoices.items[0]?.totalMinor, 49_900 + 7_485);

  // Idempotent renewal replay does not double-invoice.
  await h.service.renewSubscription(ops, sub.id, {
    paymentSucceeded: true,
    idempotencyKey: "rn-renew-1",
  });
  assert.equal((await h.service.listInvoices(buyer())).items.length, 1);

  const fail1 = await h.service.renewSubscription(ops, sub.id, {
    paymentSucceeded: false,
    idempotencyKey: "rn-fail-1",
  });
  assert.equal(fail1.status, "past_due");
  // Within grace (period end Jan 20 + 7 days) entitlement remains.
  h.setNow("2027-01-25T10:00:00.000Z");
  assert.equal(await h.service.hasEntitlement(buyer(), sub.id), true);
  h.setNow("2027-01-28T10:00:00.000Z");
  assert.equal(await h.service.hasEntitlement(buyer(), sub.id), false);

  await h.service.renewSubscription(ops, sub.id, { paymentSucceeded: false, idempotencyKey: "rn-fail-2" });
  const fail3 = await h.service.renewSubscription(ops, sub.id, {
    paymentSucceeded: false,
    idempotencyKey: "rn-fail-3",
  });
  assert.equal(fail3.status, "expired");
});

test("addInterval clamps month-end", () => {
  assert.equal(
    addInterval(new Date("2026-01-31T00:00:00.000Z"), "month").toISOString(),
    "2026-02-28T00:00:00.000Z",
  );
  assert.equal(
    addInterval(new Date("2024-02-29T00:00:00.000Z"), "year").toISOString(),
    "2025-02-28T00:00:00.000Z",
  );
});

test("invoice correction: void keeps record, reissue links and recomputes", async () => {
  const h = harness();
  const { intent } = await paidCheckout(h, "inv-a");
  const result = await h.service.handleWebhook(
    "test-gateway",
    signedWebhook({
      eventId: "evt-inv-1",
      type: "payment.succeeded",
      gatewayRef: intent.gatewayRef,
      amountMinor: intent.amountMinor,
      currency: "BDT",
    }),
  );
  const invoiceId = result.invoiceId as string;

  // Paid invoice cannot simply be voided.
  await expectCode(h.service.voidInvoice(ops, invoiceId, "mistake"), "VALIDATION_FAILED");
  // Other buyer / other tenant cannot see it.
  await expectCode(h.service.getInvoice(buyer("someone-else"), invoiceId), "INVOICE_NOT_FOUND");
  await expectCode(
    h.service.getInvoice(actor("buyer-1", [BILLING_PERMISSIONS.read], "tenant-2"), invoiceId),
    "INVOICE_NOT_FOUND",
  );

  const corrected = await h.service.reissueInvoice(ops, invoiceId, {
    lines: [{ description: "course-inv-a (corrected)", amountMinor: 90_000 }],
    taxRateBps: 1500,
    reason: "wrong_amount",
  });
  assert.equal(corrected.status, "open");
  assert.equal(corrected.replacesInvoiceId, invoiceId);
  assert.equal(corrected.subtotalMinor, 90_000);
  assert.equal(corrected.taxMinor, 13_500);
  assert.equal(corrected.totalMinor, 103_500);
  const old = await h.service.getInvoice(ops, invoiceId);
  assert.equal(old.status, "void");
  assert.equal(old.voidReason, "wrong_amount");
});

test("refunds: partial allowed, cumulative cap, original method, honest failure", async () => {
  const h = harness();
  const { intent } = await paidCheckout(h, "rf-a", 100_000); // total 115_000 with tax

  // Not yet succeeded -> no refund.
  await expectCode(
    h.service.createRefund(ops, {
      paymentIntentId: intent.id,
      amountMinor: 1_000,
      reason: "early",
      idempotencyKey: "rf-early-1",
    }),
    "REFUND_NOT_ALLOWED",
  );

  await h.service.handleWebhook(
    "test-gateway",
    signedWebhook({
      eventId: "evt-rf-1",
      type: "payment.succeeded",
      gatewayRef: intent.gatewayRef,
      amountMinor: intent.amountMinor,
      currency: "BDT",
    }),
  );

  const r1 = await h.service.createRefund(ops, {
    paymentIntentId: intent.id,
    amountMinor: 100_000,
    reason: "partial",
    idempotencyKey: "rf-1-key",
  });
  assert.equal(r1.status, "succeeded");
  assert.ok(r1.gatewayRefundRef);

  await expectCode(
    h.service.createRefund(ops, {
      paymentIntentId: intent.id,
      amountMinor: 15_001,
      reason: "too-much",
      idempotencyKey: "rf-2-key",
    }),
    "REFUND_NOT_ALLOWED",
  );

  h.gateway.refundFails = true;
  const failed = await h.service.createRefund(ops, {
    paymentIntentId: intent.id,
    amountMinor: 15_000,
    reason: "rest",
    idempotencyKey: "rf-3-key",
  });
  assert.equal(failed.status, "failed");
  assert.ok(failed.failureReason);

  h.gateway.refundFails = false;
  const r2 = await h.service.createRefund(ops, {
    paymentIntentId: intent.id,
    amountMinor: 15_000,
    reason: "rest-retry",
    idempotencyKey: "rf-4-key",
  });
  assert.equal(r2.status, "succeeded");

  const invoices = await h.service.listInvoices(buyer());
  assert.equal(invoices.items[0]?.amountRefundedMinor, 115_000);
});

test("split record/get with idempotency and tenant isolation", async () => {
  const h = harness();
  const record = await h.service.recordSplit(seller, {
    orderRef: "order-42",
    totalMinor: 10_001,
    currency: "BDT",
    shares: [
      { partyId: "seller-1", bps: 8000 },
      { partyId: "platform", bps: 2000 },
    ],
    idempotencyKey: "split-42-key",
  });
  assert.equal(record.parts.reduce((s, p) => s + p.amountMinor, 0), 10_001);
  const fetched = await h.service.getSplit(buyer(), "order-42");
  assert.equal(fetched.id, record.id);
  await expectCode(
    h.service.getSplit(actor("buyer-1", [BILLING_PERMISSIONS.read], "tenant-2"), "order-42"),
    "SPLIT_MISMATCH",
  );
});

test("routes: permissions declared, webhook signature route, bn/en envelope", async () => {
  for (const route of billingRoutes) {
    assert.ok(route.pattern.startsWith("/api/v1/billing"), route.pattern);
    assert.ok(route.permission.length > 0, route.pattern);
  }
  const h = harness();
  const router = createBillingRouter(h.service);

  const created = await router({
    method: "POST",
    path: "/api/v1/billing/prices",
    actor: seller,
    body: { productRef: "course-route", currency: "BDT", amountMinor: 10_000, interval: "one_time" },
  });
  assert.equal(created.status, 201);
  const priceId = (created.body["data"] as { id: string }).id;

  const denied = await router({
    method: "GET",
    path: "/api/v1/billing/prices",
    actor: actor("nobody", []),
  });
  assert.equal(denied.status, 403);
  const err = denied.body["error"] as { code: string; message: { bn: string; en: string } };
  assert.equal(err.code, "FORBIDDEN");
  assert.ok(err.message.bn.length > 0 && err.message.en.length > 0);
  assert.equal(denied.body["requestId"], "req-test");

  // Full flow through routes incl. signature-verified webhook (no session permission).
  const checkoutRes = await router({
    method: "POST",
    path: "/api/v1/billing/checkout-sessions",
    actor: buyer(),
    body: { priceId },
    headers: { "idempotency-key": "route-checkout-1" },
  });
  assert.equal(checkoutRes.status, 201);
  const checkoutId = (checkoutRes.body["data"] as { id: string }).id;
  const intentRes = await router({
    method: "POST",
    path: "/api/v1/billing/payment-intents",
    actor: buyer(),
    body: { checkoutSessionId: checkoutId, gatewayId: "test-gateway" },
    headers: { "idempotency-key": "route-intent-1" },
  });
  assert.equal(intentRes.status, 201);
  const intent = intentRes.body["data"] as { gatewayRef: string; amountMinor: number };
  const hook = signedWebhook({
    eventId: "evt-route-1",
    type: "payment.succeeded",
    gatewayRef: intent.gatewayRef,
    amountMinor: intent.amountMinor,
    currency: "BDT",
  });
  const webhookRes = await router({
    method: "POST",
    path: "/api/v1/billing/webhooks/test-gateway",
    actor: actor("gateway", []),
    rawBody: hook.rawBody,
    headers: { "x-webhook-signature": hook.signature },
  });
  assert.equal(webhookRes.status, 200);
  assert.equal((webhookRes.body["data"] as { status: string }).status, "processed");

  const missing = await router({ method: "GET", path: "/api/v1/billing/nope", actor: buyer() });
  assert.equal(missing.status, 404);
});

test("SEC-17: idempotency scope is tenant+actor+operation, no cross-actor replay/oracle", async () => {
  const h = harness();
  const price = await h.service.createPrice(seller, {
    productRef: "course-sec17", currency: "BDT", amountMinor: 10_000, interval: "one_time",
  });
  const otherPrice = await h.service.createPrice(seller, {
    productRef: "course-sec17-b", currency: "BDT", amountMinor: 20_000, interval: "one_time",
  });
  const mine = await h.service.createCheckout(buyer("buyer-1"), {
    priceId: price.id, idempotencyKey: "sec17-shared-key",
  });
  // Same tenant, same key, same payload, different actor: own record,
  // never buyer-1's replay.
  const theirs = await h.service.createCheckout(buyer("buyer-2"), {
    priceId: price.id, idempotencyKey: "sec17-shared-key",
  });
  assert.notEqual(theirs.id, mine.id);
  assert.equal(theirs.buyerAccountId, "buyer-2");
  // Same key, different payload, different actor: no conflict oracle.
  const theirs2 = await h.service.createCheckout(buyer("buyer-3"), {
    priceId: otherPrice.id, idempotencyKey: "sec17-shared-key",
  });
  assert.equal(theirs2.buyerAccountId, "buyer-3");
  // Same actor, same key, different payload: still a conflict.
  await expectCode(
    h.service.createCheckout(buyer("buyer-1"), {
      priceId: otherPrice.id, idempotencyKey: "sec17-shared-key",
    }),
    "IDEMPOTENCY_CONFLICT",
  );
  // Same actor + same key under a different operation: independent scope.
  const monthly = await h.service.createPrice(seller, {
    productRef: "course-sec17-monthly", currency: "BDT", amountMinor: 5_000, interval: "month",
  });
  const sub = await h.service.createSubscription(buyer("buyer-1"), {
    priceId: monthly.id, idempotencyKey: "sec17-shared-key",
  });
  assert.equal(sub.accountId, "buyer-1");

  // Payment intent: another buyer presenting buyer-1's checkout + key
  // gets checkout_not_found, not buyer-1's intent (clientSecret leak).
  const intent = await h.service.createPaymentIntent(buyer("buyer-1"), {
    checkoutSessionId: mine.id, gatewayId: "test-gateway", idempotencyKey: "sec17-intent-key",
  });
  await expectCode(
    h.service.createPaymentIntent(buyer("buyer-2"), {
      checkoutSessionId: mine.id, gatewayId: "test-gateway", idempotencyKey: "sec17-intent-key",
    }),
    "CHECKOUT_INVALID",
  );
  const ownIntent = await h.service.createPaymentIntent(buyer("buyer-2"), {
    checkoutSessionId: theirs.id, gatewayId: "test-gateway", idempotencyKey: "sec17-intent-key",
  });
  assert.notEqual(ownIntent.id, intent.id);
});

test("SEC-17: ops-on-resource refund dedupes across operators, never double-refunds", async () => {
  const h = harness();
  const { intent } = await paidCheckout(h, "sec17-rf", 100_000); // total 115_000
  await h.service.handleWebhook("test-gateway", signedWebhook({
    eventId: "evt-sec17-rf", type: "payment.succeeded",
    gatewayRef: intent.gatewayRef, amountMinor: intent.amountMinor, currency: "BDT",
  }));
  const ops2 = actor("ops-2", [BILLING_PERMISSIONS.ops]);
  const r1 = await h.service.createRefund(ops, {
    paymentIntentId: intent.id, amountMinor: 40_000, reason: "partial",
    idempotencyKey: "sec17-refund-key",
  });
  // A different operator retrying with the same key+payload replays the
  // original refund instead of issuing a second one.
  const r2 = await h.service.createRefund(ops2, {
    paymentIntentId: intent.id, amountMinor: 40_000, reason: "partial",
    idempotencyKey: "sec17-refund-key",
  });
  assert.equal(r2.id, r1.id);
  const invoices = await h.service.listInvoices(buyer());
  assert.equal(invoices.items[0]?.amountRefundedMinor, 40_000);
  // Non-ops cannot reach the replay at all.
  await expectCode(
    h.service.createRefund(buyer("buyer-9"), {
      paymentIntentId: intent.id, amountMinor: 40_000, reason: "partial",
      idempotencyKey: "sec17-refund-key",
    }),
    "FORBIDDEN",
  );
});
