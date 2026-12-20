import { test } from "node:test";
import assert from "node:assert/strict";
import { PaymentsService, signWebhook } from "../index.js";

let seq = 0;
const SECRET = "whsec_test_only_secret_0123456789abcdef"; // test-only, >=32 (SEC-26)
function makeService(opts = {}) {
  let clock = Date.parse("2026-01-01T10:00:00.000Z");
  const svc = new PaymentsService({
    now: () => new Date(clock).toISOString(),
    idGen: (p) => `${p}_${++seq}`,
    ...opts,
  });
  return { svc, advance: (ms) => { clock += ms; }, nowSec: () => Math.floor(clock / 1000) };
}
/** Test double ONLY — the module ships no provider. Behaviour is scripted per test. */
function fakeAdapter(over = {}) {
  const calls = { charge: 0, refund: 0, getCharge: 0 };
  return {
    calls,
    async createCharge({ amountMinor, currency }) {
      calls.charge++;
      return { providerChargeId: `ch_${calls.charge}`, status: "pending",
        redirectUrl: "https://pay.example/checkout", amountMinor, currency };
    },
    async createRefund({ amountMinor, currency }) {
      calls.refund++;
      return { providerRefundId: `re_${calls.refund}`, status: "pending", amountMinor, currency };
    },
    async getCharge() { calls.getCharge++; return { providerChargeId: "ch_1", status: "pending" }; },
    ...over,
  };
}
function setup(adapterOver = {}, providerOver = {}) {
  const ctx = makeService();
  const adapter = fakeAdapter(adapterOver);
  ctx.svc.registerProvider({ id: "gw1", adapter, webhookSecret: SECRET, currencies: ["BDT", "USD"], ...providerOver });
  ctx.adapter = adapter;
  return ctx;
}
const pay = (svc, over = {}) => svc.createPayment({
  providerId: "gw1", amountMinor: 50000, currency: "BDT",
  idempotencyKey: `pay-key-${++seq}-xxxx`, reference: "order-1", payerId: "user1", ...over,
});
function webhook(svc, nowSec, event, { secret = SECRET, ts = null } = {}) {
  const rawBody = JSON.stringify(event);
  const signatureHeader = signWebhook({ secret, rawBody, timestampSeconds: ts ?? nowSec() });
  return svc.handleWebhook({ providerId: "gw1", rawBody, signatureHeader });
}
const succeededEvent = (payment, over = {}) => ({
  eventId: `evt_${++seq}`, type: "payment.succeeded", paymentId: payment.id,
  providerChargeId: payment.providerChargeId, amountMinor: payment.amountMinor,
  currency: payment.currency, ...over,
});
async function settledPayment(ctx, over = {}) {
  const p = await pay(ctx.svc, over);
  const r = await webhook(ctx.svc, ctx.nowSec, succeededEvent(p));
  assert.equal(r.outcome, "settled");
  return ctx.svc.getPayment(p.id);
}
const rejects = (promise, code) => assert.rejects(promise, (e) => e.code === code, code);

// ---- no provider = no fake success ----
test("no provider configured: charge refused, nothing created, nothing settled", async () => {
  const { svc } = makeService();
  await rejects(svc.createPayment({ providerId: "gw1", amountMinor: 100, currency: "BDT",
    idempotencyKey: "key-12345678", reference: "r1" }), "PROVIDER_NOT_CONFIGURED");
  assert.equal(svc.listPayments().length, 0);
  assert.equal(svc.listSettlements().length, 0);
  assert.deepEqual(svc.summary().byCurrency, {});
});
test("adapter without createCharge is rejected at registration", () => {
  const { svc } = makeService();
  assert.throws(() => svc.registerProvider({ id: "x", adapter: {} }), (e) => e.code === "INVALID_PROVIDER");
  assert.throws(() => svc.registerProvider({ id: "x", adapter: fakeAdapter(), webhookSecret: "short" }),
    (e) => e.code === "INVALID_PROVIDER");
});
test("provider view never leaks the webhook secret; capabilities are honest", () => {
  const { svc } = setup();
  const view = svc.getProvider("gw1");
  assert.equal(JSON.stringify(view).includes(SECRET), false);
  assert.deepEqual(view.capabilities, { refund: true, reconcile: true, customWebhookVerify: false, customWebhookParse: false });
  assert.equal(view.webhookConfigured, true);
});
test("disabled provider refuses new charges but still settles in-flight webhooks", async () => {
  const ctx = setup();
  const p = await pay(ctx.svc);
  ctx.svc.setProviderEnabled("gw1", false, { by: "ops1", reason: "provider outage" });
  await rejects(pay(ctx.svc), "PROVIDER_DISABLED");
  const r = await webhook(ctx.svc, ctx.nowSec, succeededEvent(p));
  assert.equal(r.outcome, "settled");
});
test("unsupported currency refused before any provider call", async () => {
  const ctx = setup();
  await rejects(pay(ctx.svc, { currency: "EUR" }), "CURRENCY_NOT_SUPPORTED");
  assert.equal(ctx.adapter.calls.charge, 0);
});

// ---- exact minor amounts ----
test("floats, zero, negatives and unsafe integers are rejected, never rounded", async () => {
  const { svc } = setup();
  for (const amountMinor of [10.5, 0, -100, Number.MAX_SAFE_INTEGER + 1, "5000", NaN]) {
    await rejects(pay(svc, { amountMinor }), "INVALID_AMOUNT");
  }
  await rejects(pay(svc, { currency: "bdt" }), "INVALID_CURRENCY");
  assert.equal(svc.listPayments().length, 0);
});
test("card data in metadata is refused", async () => {
  const { svc } = setup();
  await rejects(pay(svc, { metadata: { cardNumber: "4111" } }), "VALIDATION_FAILED");
});

// ---- create + idempotency ----
test("pending charge is pending (not paid) with redirect; no settlement", async () => {
  const { svc } = setup();
  const p = await pay(svc);
  assert.equal(p.status, "pending");
  assert.equal(p.settled, false);
  assert.equal(p.redirectUrl, "https://pay.example/checkout");
  assert.equal(svc.getSettlement(p.id), null);
});
test("same idempotency key + same payload returns original, one provider call", async () => {
  const ctx = setup();
  const a = await pay(ctx.svc, { idempotencyKey: "same-key-1234" });
  const b = await pay(ctx.svc, { idempotencyKey: "same-key-1234" });
  assert.equal(b.id, a.id);
  assert.equal(b.duplicateDelivery, true);
  assert.equal(ctx.adapter.calls.charge, 1);
  await rejects(pay(ctx.svc, { idempotencyKey: "same-key-1234", amountMinor: 1 }), "IDEMPOTENCY_CONFLICT");
});
test("sync succeeded WITH exact echo settles; without echo only pending_verification", async () => {
  const exact = setup({ async createCharge({ amountMinor, currency }) {
    return { providerChargeId: "ch_x", status: "succeeded", amountMinor, currency }; } });
  const p1 = await pay(exact.svc);
  assert.equal(p1.status, "succeeded");
  assert.equal(exact.svc.getSettlement(p1.id).source, "provider_response");

  const bare = setup({ async createCharge() { return { providerChargeId: "ch_y", status: "succeeded" }; } });
  const p2 = await pay(bare.svc);
  assert.equal(p2.status, "pending_verification");
  assert.equal(p2.settled, false);
  assert.equal(bare.svc.listSettlements().length, 0);
  // A later exact webhook completes it.
  const r = await webhook(bare.svc, bare.nowSec, succeededEvent(p2));
  assert.equal(r.outcome, "settled");
});
test("sync succeeded with WRONG amount echo is quarantined, never settled", async () => {
  const ctx = setup({ async createCharge({ currency }) {
    return { providerChargeId: "ch_z", status: "succeeded", amountMinor: 1, currency }; } });
  const p = await pay(ctx.svc);
  assert.equal(p.status, "quarantined");
  assert.equal(p.mismatch.reportedMinor, 1);
  assert.equal(ctx.svc.listSettlements().length, 0);
});
test("provider throw => provider_error, honest error, retry with same key does not re-charge", async () => {
  const ctx = setup({ async createCharge() { throw new Error("network down"); } });
  await rejects(pay(ctx.svc, { idempotencyKey: "err-key-12345" }), "PROVIDER_ERROR");
  const [p] = ctx.svc.listPayments();
  assert.equal(p.status, "provider_error");
  assert.equal(p.settled, false);
  const again = await pay(ctx.svc, { idempotencyKey: "err-key-12345" });
  assert.equal(again.id, p.id);
  assert.equal(again.duplicateDelivery, true);
});

// ---- webhook signature verification ----
test("valid signed webhook settles exactly once; redelivery is duplicate", async () => {
  const ctx = setup();
  const p = await pay(ctx.svc);
  const ev = succeededEvent(p);
  const r1 = await webhook(ctx.svc, ctx.nowSec, ev);
  assert.equal(r1.outcome, "settled");
  const r2 = await webhook(ctx.svc, ctx.nowSec, ev);
  assert.equal(r2.duplicate, true);
  assert.equal(r2.outcome, "settled");
  assert.equal(ctx.svc.listSettlements().length, 1);
  assert.equal(ctx.svc.getPayment(p.id).status, "succeeded");
});
test("second success event (different id) does not double-settle", async () => {
  const ctx = setup();
  const p = await settledPayment(ctx);
  const r = await webhook(ctx.svc, ctx.nowSec, succeededEvent(p));
  assert.equal(r.outcome, "duplicate_settlement");
  assert.equal(ctx.svc.listSettlements().length, 1);
  assert.equal(ctx.svc.summary().byCurrency.BDT.settledMinor, 50000);
});
test("bad signature, wrong secret, tampered body and missing signature all rejected, no state change", async () => {
  const ctx = setup();
  const p = await pay(ctx.svc);
  const ev = succeededEvent(p);
  await rejects(webhook(ctx.svc, ctx.nowSec, ev, { secret: "whsec_test_only_wrong_secret_0123456789" }), "WEBHOOK_SIGNATURE_INVALID");
  const rawBody = JSON.stringify(ev);
  const sig = signWebhook({ secret: SECRET, rawBody, timestampSeconds: ctx.nowSec() });
  await rejects(ctx.svc.handleWebhook({ providerId: "gw1",
    rawBody: rawBody.replace("50000", "99999"), signatureHeader: sig }), "WEBHOOK_SIGNATURE_INVALID");
  await rejects(ctx.svc.handleWebhook({ providerId: "gw1", rawBody }), "WEBHOOK_SIGNATURE_INVALID");
  assert.equal(ctx.svc.getPayment(p.id).status, "pending");
  assert.equal(ctx.svc.listSettlements().length, 0);
  assert.equal(ctx.svc.listWebhookEvents().length, 0);
});
test("SEC-26: stale timestamp and bare-hex signature rejected (replay guard)", async () => {
  const ctx = setup();
  const p = await pay(ctx.svc);
  await rejects(webhook(ctx.svc, ctx.nowSec, succeededEvent(p), { ts: ctx.nowSec() - 3600 }),
    "WEBHOOK_TIMESTAMP_STALE");
  // Bare hex HMAC of the body alone: captured once, replayable forever.
  const ev = succeededEvent(p);
  const rawBody = JSON.stringify(ev);
  const { createHmac } = await import("node:crypto");
  const bare = createHmac("sha256", SECRET).update(rawBody).digest("hex");
  await rejects(ctx.svc.handleWebhook({ providerId: "gw1", rawBody, signatureHeader: bare }),
    "WEBHOOK_SIGNATURE_INVALID");
  // v1 without t= is the same replay hole in a different wrapper.
  await rejects(ctx.svc.handleWebhook({ providerId: "gw1", rawBody,
    signatureHeader: `v1=${bare}` }), "WEBHOOK_SIGNATURE_INVALID");
  assert.equal(ctx.svc.getPayment(p.id).settled, false);
  assert.equal(ctx.svc.listSettlements().length, 0);
  // The timestamped form still settles.
  const r = await webhook(ctx.svc, ctx.nowSec, ev);
  assert.equal(r.outcome, "settled");
});
test("SEC-26: webhook secret floor is 32 chars at registration and signing", () => {
  const { svc } = makeService();
  for (const weak of ["", "short", "x".repeat(31)])
    assert.throws(() => svc.registerProvider({ id: `w${weak.length}`, adapter: fakeAdapter(), webhookSecret: weak }),
      (e) => e.code === "INVALID_PROVIDER", `len ${weak.length}`);
  svc.registerProvider({ id: "ok32", adapter: fakeAdapter(), webhookSecret: "test-only-webhook-secret-0123456789ab" });
  // SEC-34: 32 repeated chars is length, not strength.
  assert.throws(() => svc.registerProvider({ id: "weak32", adapter: fakeAdapter(), webhookSecret: "x".repeat(32) }),
    (e) => e.code === "INVALID_PROVIDER");
  assert.throws(() => signWebhook({ secret: "x".repeat(31), rawBody: "{}", timestampSeconds: 1 }),
    (e) => e.code === "WEBHOOK_NOT_CONFIGURED");
});
test("no webhook secret and no custom verifier => webhooks rejected, not trusted", async () => {
  const ctx = setup({}, { webhookSecret: null });
  const p = await pay(ctx.svc);
  await rejects(webhook(ctx.svc, ctx.nowSec, succeededEvent(p)), "WEBHOOK_NOT_CONFIGURED");
  assert.equal(ctx.svc.getPayment(p.id).settled, false);
});
test("custom adapter verify/parse hooks are used; false verify rejects", async () => {
  const ctx = setup({
    async verifyWebhook({ headers }) { return headers["x-custom"] === "ok"; },
    async parseWebhook({ rawBody }) { const j = JSON.parse(rawBody); return { ...j, eventId: j.id }; },
  }, { webhookSecret: null });
  const p = await pay(ctx.svc);
  const ev = { ...succeededEvent(p), id: "evt_custom_1" };
  delete ev.eventId;
  await rejects(ctx.svc.handleWebhook({ providerId: "gw1", rawBody: JSON.stringify(ev), headers: {} }),
    "WEBHOOK_SIGNATURE_INVALID");
  const r = await ctx.svc.handleWebhook({ providerId: "gw1", rawBody: JSON.stringify(ev), headers: { "x-custom": "ok" } });
  assert.equal(r.outcome, "settled");
});
test("webhook amount/currency mismatch quarantined; correct event later settles", async () => {
  const ctx = setup();
  const p = await pay(ctx.svc);
  const bad = await webhook(ctx.svc, ctx.nowSec, succeededEvent(p, { amountMinor: 49999 }));
  assert.equal(bad.outcome, "quarantined_amount_mismatch");
  assert.equal(bad.accepted, false);
  assert.equal(ctx.svc.getPayment(p.id).status, "quarantined");
  assert.equal(ctx.svc.listSettlements().length, 0);
  const good = await webhook(ctx.svc, ctx.nowSec, succeededEvent(p));
  assert.equal(good.outcome, "settled");
  assert.equal(ctx.svc.getPayment(p.id).mismatch, null);
});
test("same event id with different body is a conflict", async () => {
  const ctx = setup();
  const p = await pay(ctx.svc);
  const ev = succeededEvent(p);
  await webhook(ctx.svc, ctx.nowSec, ev);
  await rejects(webhook(ctx.svc, ctx.nowSec, { ...ev, amountMinor: 1 }), "WEBHOOK_EVENT_CONFLICT");
});
test("unknown payment webhook throws (provider retries) and is not recorded/deduped", async () => {
  const ctx = setup();
  const ev = { eventId: "evt_unknown_1", type: "payment.succeeded", paymentId: "pay_nope",
    amountMinor: 100, currency: "BDT" };
  await rejects(webhook(ctx.svc, ctx.nowSec, ev), "WEBHOOK_UNKNOWN_PAYMENT");
  assert.equal(ctx.svc.listWebhookEvents().length, 0);
});
test("failed after settled is ignored; success after failed is quarantined contradiction", async () => {
  const ctx = setup();
  const p = await settledPayment(ctx);
  const r = await webhook(ctx.svc, ctx.nowSec, succeededEvent(p, { type: "payment.failed" }));
  assert.equal(r.outcome, "ignored_out_of_order");
  assert.equal(ctx.svc.getPayment(p.id).status, "succeeded");

  const q = await pay(ctx.svc);
  await webhook(ctx.svc, ctx.nowSec, succeededEvent(q, { type: "payment.failed" }));
  assert.equal(ctx.svc.getPayment(q.id).status, "failed");
  const r2 = await webhook(ctx.svc, ctx.nowSec, succeededEvent(q));
  assert.equal(r2.outcome, "quarantined_contradiction");
  assert.equal(ctx.svc.getSettlement(q.id), null);
});
test("webhook without amount is rejected (nothing exact to settle against)", async () => {
  const ctx = setup();
  const p = await pay(ctx.svc);
  const ev = succeededEvent(p); delete ev.amountMinor;
  await rejects(webhook(ctx.svc, ctx.nowSec, ev), "INVALID_AMOUNT");
});

// ---- reconcile ----
test("reconcile settles only with exact echo; unsupported reconcile is honest", async () => {
  const ctx = setup({ async getCharge({ providerChargeId }) {
    return { providerChargeId, status: "succeeded", amountMinor: 50000, currency: "BDT" }; } });
  const p = await pay(ctx.svc);
  const r = await ctx.svc.reconcilePayment(p.id);
  assert.equal(r.outcome, "settled");
  const again = await ctx.svc.reconcilePayment(p.id);
  assert.equal(again.duplicateDelivery, true);

  const noRec = setup({ getCharge: undefined });
  const q = await pay(noRec.svc);
  await rejects(noRec.svc.reconcilePayment(q.id), "RECONCILE_NOT_SUPPORTED");
});

// ---- refunds ----
test("refund flow: pending -> webhook succeeded -> partially_refunded -> refunded", async () => {
  const ctx = setup();
  const p = await settledPayment(ctx);
  const r1 = await ctx.svc.requestRefund({ paymentId: p.id, amountMinor: 20000,
    idempotencyKey: "rfd-key-00001", actorId: "ops1", reason: "partial" });
  assert.equal(r1.status, "pending");
  assert.equal(ctx.svc.getPayment(p.id).status, "succeeded"); // not refunded until proven
  const w = await webhook(ctx.svc, ctx.nowSec, { eventId: "evt_rfd_1", type: "refund.succeeded",
    refundId: r1.id, providerRefundId: r1.providerRefundId, amountMinor: 20000, currency: "BDT" });
  assert.equal(w.outcome, "refund_settled");
  let after = ctx.svc.getPayment(p.id);
  assert.equal(after.status, "partially_refunded");
  assert.equal(after.refundedMinor, 20000);
  assert.equal(after.refundableMinor, 30000);
  // duplicate refund webhook (new event) does not double-count
  const dup = await webhook(ctx.svc, ctx.nowSec, { eventId: "evt_rfd_2", type: "refund.succeeded",
    refundId: r1.id, amountMinor: 20000, currency: "BDT" });
  assert.equal(dup.outcome, "duplicate_refund_settlement");
  assert.equal(ctx.svc.getPayment(p.id).refundedMinor, 20000);

  const r2 = await ctx.svc.requestRefund({ paymentId: p.id, amountMinor: 30000,
    idempotencyKey: "rfd-key-00002", actorId: "ops1" });
  await webhook(ctx.svc, ctx.nowSec, { eventId: "evt_rfd_3", type: "refund.succeeded",
    refundId: r2.id, amountMinor: 30000, currency: "BDT" });
  after = ctx.svc.getPayment(p.id);
  assert.equal(after.status, "refunded");
  assert.equal(after.refundableMinor, 0);
  assert.equal(ctx.svc.summary().byCurrency.BDT.refundedMinor, 50000);
});
test("refunds cannot exceed settled amount; pending refunds reserve", async () => {
  const ctx = setup();
  const p = await settledPayment(ctx);
  await rejects(ctx.svc.requestRefund({ paymentId: p.id, amountMinor: 50001,
    idempotencyKey: "rfd-key-10001", actorId: "ops1" }), "REFUND_EXCEEDS_SETTLED");
  await ctx.svc.requestRefund({ paymentId: p.id, amountMinor: 40000,
    idempotencyKey: "rfd-key-10002", actorId: "ops1" });
  await rejects(ctx.svc.requestRefund({ paymentId: p.id, amountMinor: 10001,
    idempotencyKey: "rfd-key-10003", actorId: "ops1" }), "REFUND_EXCEEDS_SETTLED");
});
test("refund of unsettled payment refused; no-refund provider refused honestly", async () => {
  const ctx = setup();
  const p = await pay(ctx.svc);
  await rejects(ctx.svc.requestRefund({ paymentId: p.id, amountMinor: 1,
    idempotencyKey: "rfd-key-20001", actorId: "ops1" }), "PAYMENT_NOT_SETTLED");

  const noRefund = setup({ createRefund: undefined });
  const q = await settledPayment(noRefund);
  await rejects(noRefund.svc.requestRefund({ paymentId: q.id, amountMinor: 1,
    idempotencyKey: "rfd-key-20002", actorId: "ops1" }), "REFUND_NOT_SUPPORTED");
  assert.equal(noRefund.svc.listRefunds().length, 0);
});
test("refund idempotency: same key returns original, one provider call; conflict on different amount", async () => {
  const ctx = setup();
  const p = await settledPayment(ctx);
  const a = await ctx.svc.requestRefund({ paymentId: p.id, amountMinor: 1000,
    idempotencyKey: "rfd-key-30001", actorId: "ops1" });
  const b = await ctx.svc.requestRefund({ paymentId: p.id, amountMinor: 1000,
    idempotencyKey: "rfd-key-30001", actorId: "ops1" });
  assert.equal(b.id, a.id);
  assert.equal(b.duplicateDelivery, true);
  assert.equal(ctx.adapter.calls.refund, 1);
  await rejects(ctx.svc.requestRefund({ paymentId: p.id, amountMinor: 2000,
    idempotencyKey: "rfd-key-30001", actorId: "ops1" }), "IDEMPOTENCY_CONFLICT");
});
test("sync refund succeeded needs exact echo; failed refund frees the reservation", async () => {
  const bare = setup({ async createRefund() { return { providerRefundId: "re_bare", status: "succeeded" }; } });
  const p = await settledPayment(bare);
  const r = await bare.svc.requestRefund({ paymentId: p.id, amountMinor: 50000,
    idempotencyKey: "rfd-key-40001", actorId: "ops1" });
  assert.equal(r.status, "pending_verification");
  assert.equal(bare.svc.getPayment(p.id).refundedMinor, 0);

  const failing = setup({ async createRefund({ amountMinor, currency }) {
    return { providerRefundId: "re_fail", status: "failed", amountMinor, currency }; } });
  const q = await settledPayment(failing);
  const fr = await failing.svc.requestRefund({ paymentId: q.id, amountMinor: 50000,
    idempotencyKey: "rfd-key-40002", actorId: "ops1" });
  assert.equal(fr.status, "failed");
  const retry = await failing.svc.requestRefund({ paymentId: q.id, amountMinor: 50000,
    idempotencyKey: "rfd-key-40003", actorId: "ops1" });
  assert.equal(retry.status, "failed"); // reservation was freed, provider called again
});
test("refund webhook amount mismatch quarantines refund, payment stays succeeded", async () => {
  const ctx = setup();
  const p = await settledPayment(ctx);
  const r = await ctx.svc.requestRefund({ paymentId: p.id, amountMinor: 10000,
    idempotencyKey: "rfd-key-50001", actorId: "ops1" });
  const w = await webhook(ctx.svc, ctx.nowSec, { eventId: "evt_rfd_bad", type: "refund.succeeded",
    refundId: r.id, amountMinor: 9999, currency: "BDT" });
  assert.equal(w.outcome, "quarantined_amount_mismatch");
  assert.equal(ctx.svc.getRefund(r.id).status, "quarantined");
  assert.equal(ctx.svc.getPayment(p.id).status, "succeeded");
  assert.equal(ctx.svc.getPayment(p.id).refundedMinor, 0);
});

// ---- kill-switch ----
test("kill-switch: checkout/webhooks/refunds flags block honestly, reads stay up", async () => {
  const ctx = setup();
  const p = await settledPayment(ctx);
  ctx.svc.killSwitch.set("checkout", false, { by: "ops1", reason: "incident" });
  await rejects(pay(ctx.svc), "MODULE_DISABLED");
  ctx.svc.killSwitch.set("refunds", false, { by: "ops1", reason: "incident" });
  await rejects(ctx.svc.requestRefund({ paymentId: p.id, amountMinor: 1,
    idempotencyKey: "rfd-key-60001", actorId: "ops1" }), "MODULE_DISABLED");
  const q = ctx.svc.getPayment(p.id); // reads still work
  assert.equal(q.status, "succeeded");
  ctx.svc.killSwitch.set("webhooks", false, { by: "ops1", reason: "incident" });
  // Webhook is rejected (not acked-and-dropped) so the provider retries later.
  await rejects(webhook(ctx.svc, ctx.nowSec, succeededEvent(q)), "MODULE_DISABLED");
  assert.throws(() => ctx.svc.killSwitch.set("checkout", false, { by: "ops1" }),
    (e) => e.code === "REASON_REQUIRED");
  assert.throws(() => ctx.svc.killSwitch.set("nope", false, { by: "ops1", reason: "x" }),
    (e) => e.code === "UNKNOWN_FLAG");
  ctx.svc.killSwitch.set("webhooks", true, { by: "ops1" });
  const r = await webhook(ctx.svc, ctx.nowSec, succeededEvent(q));
  assert.equal(r.outcome, "duplicate_settlement"); // event was not lost
});
test("summary never sums across currencies", async () => {
  const ctx = setup();
  await settledPayment(ctx);
  await settledPayment(ctx, { currency: "USD", amountMinor: 1000 });
  const s = ctx.svc.summary();
  assert.equal(s.byCurrency.BDT.settledMinor, 50000);
  assert.equal(s.byCurrency.USD.settledMinor, 1000);
  assert.equal(s.source, "recorded_settlements_only");
});

// ---- SEC-17 idempotency scope (Wave 15) ----
test("SEC-17: charge keys are tenant+payer scoped, no cross-payer replay/oracle, provider keys differ", async () => {
  const providerKeys = [];
  const ctx = setup({ async createCharge({ amountMinor, currency, idempotencyKey }) {
    providerKeys.push(idempotencyKey);
    return { providerChargeId: `ch_${providerKeys.length}`, status: "pending", amountMinor, currency };
  } });
  const mine = await pay(ctx.svc, { tenantId: "t1", payerId: "user1", idempotencyKey: "sec17-shared-key" });
  // Same key + same payload, different payer: a separate charge,
  // never a replay of user1's payment.
  const theirs = await pay(ctx.svc, { tenantId: "t1", payerId: "user2", idempotencyKey: "sec17-shared-key" });
  assert.notEqual(theirs.id, mine.id);
  assert.equal(theirs.payerId, "user2");
  assert.equal(theirs.duplicateDelivery, undefined);
  // Same key + different payload, different payer: no conflict oracle.
  const other = await pay(ctx.svc, { tenantId: "t1", payerId: "user3",
    idempotencyKey: "sec17-shared-key", amountMinor: 1 });
  assert.equal(other.amountMinor, 1);
  // Same payer + key in another tenant: separate scope.
  const otherTenant = await pay(ctx.svc, { tenantId: "t2", payerId: "user1", idempotencyKey: "sec17-shared-key" });
  assert.notEqual(otherTenant.id, mine.id);
  assert.equal(otherTenant.tenantId, "t2");
  // Anonymous (no payer) does not collide with a named payer.
  const anon = await pay(ctx.svc, { tenantId: "t1", payerId: null, idempotencyKey: "sec17-shared-key" });
  assert.notEqual(anon.id, mine.id);
  // Own retry still replays; own conflicting reuse still conflicts.
  const replay = await pay(ctx.svc, { tenantId: "t1", payerId: "user1", idempotencyKey: "sec17-shared-key" });
  assert.equal(replay.id, mine.id);
  assert.equal(replay.duplicateDelivery, true);
  await rejects(pay(ctx.svc, { tenantId: "t1", payerId: "user1",
    idempotencyKey: "sec17-shared-key", amountMinor: 1 }), "IDEMPOTENCY_CONFLICT");
  await rejects(pay(ctx.svc, { tenantId: "t1", payerId: "user1",
    idempotencyKey: "sec17-shared-key", metadata: { note: "changed" } }), "IDEMPOTENCY_CONFLICT");
  // The provider never saw the raw key, and no two scopes share a
  // provider key (a provider-side dedupe cannot return another
  // payer's charge).
  assert.equal(providerKeys.length, 5);
  assert.equal(new Set(providerKeys).size, 5);
  assert.ok(providerKeys.every((k) => k !== "sec17-shared-key"));
});

test("SEC-17: refund keys are payment-resource scoped, cross-operator retry never double-refunds", async () => {
  const ctx = setup();
  const p = await settledPayment(ctx, { tenantId: "t1" });
  const a = await ctx.svc.requestRefund({ tenantId: "t1", paymentId: p.id, amountMinor: 1000,
    idempotencyKey: "sec17-refund-key", actorId: "ops1" });
  // A different operator retrying the same refund dedupes.
  const b = await ctx.svc.requestRefund({ paymentId: p.id, amountMinor: 1000,
    idempotencyKey: "sec17-refund-key", actorId: "ops2" });
  assert.equal(b.id, a.id);
  assert.equal(b.duplicateDelivery, true);
  assert.equal(ctx.adapter.calls.refund, 1);
  // Same key + different amount on the same payment still conflicts.
  await rejects(ctx.svc.requestRefund({ paymentId: p.id, amountMinor: 2000,
    idempotencyKey: "sec17-refund-key", actorId: "ops2" }), "IDEMPOTENCY_CONFLICT");
  await rejects(ctx.svc.requestRefund({ paymentId: p.id, amountMinor: 1000,
    idempotencyKey: "sec17-refund-key", actorId: "ops2", reason: "changed" }), "IDEMPOTENCY_CONFLICT");
  // Same key on a different payment is a separate refund, no oracle.
  const q = await settledPayment(ctx, { tenantId: "t1", reference: "order-2" });
  const c = await ctx.svc.requestRefund({ paymentId: q.id, amountMinor: 2000,
    idempotencyKey: "sec17-refund-key", actorId: "ops2" });
  assert.notEqual(c.id, a.id);
  // Naming another tenant hides the payment entirely.
  await rejects(ctx.svc.requestRefund({ tenantId: "t2", paymentId: p.id, amountMinor: 1000,
    idempotencyKey: "sec17-refund-key-2", actorId: "ops1" }), "PAYMENT_NOT_FOUND");
});
