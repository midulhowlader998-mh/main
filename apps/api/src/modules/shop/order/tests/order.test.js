// QA tests (steps 396-399): main flow, honest pending states,
// refund/receipt rules, edge cases, screen/API agreement, bn/en.
import { test } from "node:test";
import assert from "node:assert/strict";
import { OrderService, createOrderRoutes, screenForOrder,
  screenForOrders, screenForReceipt, screenForRefundRequest }
  from "../index.js";

const checkout = { tenantId: "t1", userId: "checkout1", role: "checkout" };
const buyer = { tenantId: "t1", userId: "buyer1", role: "buyer" };
const seller = { tenantId: "t1", userId: "seller1", role: "seller" };
const admin = { tenantId: "t1", userId: "admin1", role: "institution_admin" };
const ops = { tenantId: "t1", userId: "ops1", role: "ops", isOps: true };

const verifierOk = async ({ amountMinor, currency }) =>
  ({ verified: true, amountMinor, currency });
const granterOk = {
  grant: async ({ itemId }) =>
    ({ granted: true, entitlementRef: `ent-secret-${itemId}` }),
  revoke: async () => ({ revoked: true }),
};
const refundOk = async ({ amountMinor, currency }) =>
  ({ refunded: true, refundRef: "rf-secret-1", amountMinor, currency });
const fullPorts = () => ({
  paymentVerifier: verifierOk, entitlementPort: granterOk,
  refundProcessor: refundOk,
});

let n = 0;
function orderInput(over = {}) {
  n += 1;
  return {
    buyerId: "buyer1", sellerId: "seller1",
    checkoutRef: `chk-${n}`, paymentRef: `pay-secret-${n}`,
    currency: "BDT",
    items: [{
      productId: `prod-${n}`, productVersion: "1",
      titleBn: `পণ্য ${n}`, titleEn: `Product ${n}`,
      deliveryType: "download", quantity: 1, unitPriceMinor: 50000,
    }],
    ...over,
  };
}
const code = async (fn) => {
  try { await fn(); } catch (e) { return e.code; }
  throw new Error("expected throw");
};
const syncCode = (fn) => {
  try { fn(); } catch (e) { return e.code; }
  throw new Error("expected throw");
};

test("main flow: verified payment + entitlement grant -> fulfilled, receipt, access", async () => {
  const svc = new OrderService(fullPorts());
  const o = await svc.createOrder(checkout, orderInput());
  assert.equal(o.status, "fulfilled");
  assert.equal(o.paymentStatus, "verified");
  assert.equal(o.totalMinor, 50000);
  assert.equal(o.items[0].entitlementStatus, "active");
  assert.equal(svc.listMine(buyer).length, 1);
  assert.equal(svc.listSold(seller).length, 1);
  const receipt = svc.getReceipt(buyer, o.id);
  assert.equal(receipt.totalMinor, o.totalMinor);
  assert.equal(receipt.items[0].lineTotalMinor, 50000);
  assert.equal(receipt.netMinor, 50000);
  assert.ok(receipt.paymentRefMasked.startsWith("•••"));
  const access = svc.checkAccess(buyer, o.id);
  assert.deepEqual(access.access.map((x) => x.allowed), [true]);
  const actions = svc.listAudit(buyer, o.id).map((x) => x.action);
  assert.ok(actions.includes("order.payment_verified"));
  assert.ok(actions.includes("order.entitlement_granted"));
  assert.ok(actions.includes("order.fulfilled"));
});

test("unbound verifier: pending_payment, no receipt, no access; retry after wiring", async () => {
  const svc = new OrderService({ entitlementPort: granterOk });
  const o = await svc.createOrder(checkout, orderInput());
  assert.equal(o.status, "pending_payment");
  assert.equal(o.items[0].entitlementStatus, "pending");
  assert.equal(syncCode(() => svc.getReceipt(buyer, o.id)),
    "RECEIPT_NOT_AVAILABLE");
  assert.equal(svc.checkAccess(buyer, o.id).access[0].allowed, false);
  // Fulfil can never run ahead of verified payment.
  assert.equal((await svc.fulfil(buyer, o.id)).status, "pending_payment");
  svc.paymentVerifier = verifierOk; // host wires the port
  assert.equal((await svc.verifyPayment(buyer, o.id)).status, "fulfilled");
});

test("unbound entitlement port: paid_pending_fulfilment, receipt yes, access no", async () => {
  const svc = new OrderService({ paymentVerifier: verifierOk });
  const o = await svc.createOrder(checkout, orderInput());
  assert.equal(o.status, "paid_pending_fulfilment");
  assert.equal(svc.getReceipt(buyer, o.id).totalMinor, 50000);
  assert.equal(svc.checkAccess(buyer, o.id).access[0].reason, "pending");
  svc.granter.port = granterOk;
  assert.equal((await svc.fulfil(buyer, o.id)).status, "fulfilled");
  assert.equal(svc.checkAccess(buyer, o.id).access[0].allowed, true);
});

test("entitlement failure: fulfilment_failed, partial grant truth, retry grants missing only", async () => {
  let grants = 0;
  const flaky = {
    grant: async ({ productId, itemId }) => {
      grants += 1;
      if (productId === "prod-b" && grants < 4)
        return { granted: false };
      return { granted: true, entitlementRef: `ent-${itemId}` };
    },
    revoke: async () => ({ revoked: true }),
  };
  const svc = new OrderService({
    paymentVerifier: verifierOk, entitlementPort: flaky });
  const o = await svc.createOrder(checkout, orderInput({
    items: [
      { productId: "prod-a", productVersion: "1", titleBn: "ক",
        titleEn: "A", quantity: 1, unitPriceMinor: 10000 },
      { productId: "prod-b", productVersion: "1", titleBn: "খ",
        titleEn: "B", quantity: 2, unitPriceMinor: 20000 },
    ],
  }));
  assert.equal(o.totalMinor, 50000);
  assert.equal(o.status, "fulfilment_failed");
  assert.equal(o.items[0].entitlementStatus, "active");
  assert.equal(o.items[1].entitlementStatus, "pending");
  const access = svc.checkAccess(buyer, o.id).access;
  // The granted item is real access; the pending one is not.
  assert.deepEqual(access.map((x) => x.allowed), [true, false]);
  const retried = await svc.fulfil(buyer, o.id);
  assert.equal(retried.status, "fulfilment_failed");
  assert.equal((await svc.fulfil(buyer, o.id)).status, "fulfilled");
  assert.deepEqual(
    svc.checkAccess(buyer, o.id).access.map((x) => x.allowed),
    [true, true]);
});

test("payment not verified / amount mismatch -> payment_failed, no access", async () => {
  const svc = new OrderService({
    paymentVerifier: async () => ({ verified: false }),
    entitlementPort: granterOk });
  const o = await svc.createOrder(checkout, orderInput());
  assert.equal(o.status, "payment_failed");
  assert.equal(svc.checkAccess(buyer, o.id).access[0].allowed, false);
  assert.equal(syncCode(() => svc.getReceipt(buyer, o.id)),
    "RECEIPT_NOT_AVAILABLE");

  const svc2 = new OrderService({
    paymentVerifier: async ({ currency }) =>
      ({ verified: true, amountMinor: 1, currency }),
    entitlementPort: granterOk });
  const o2 = await svc2.createOrder(checkout, orderInput());
  assert.equal(o2.status, "payment_failed");
  assert.equal(o2.items[0].entitlementStatus, "pending");
});

test("verifier error or incomplete answer stays pending, retryable", async () => {
  let mode = "throw";
  const svc = new OrderService({
    paymentVerifier: async ({ amountMinor, currency }) => {
      if (mode === "throw") throw new Error("provider down");
      if (mode === "bare") return { verified: true };
      return { verified: true, amountMinor, currency };
    },
    entitlementPort: granterOk });
  const o = await svc.createOrder(checkout, orderInput());
  assert.equal(o.status, "pending_payment");
  mode = "bare";
  assert.equal((await svc.verifyPayment(buyer, o.id)).status,
    "pending_payment");
  mode = "ok";
  assert.equal((await svc.verifyPayment(buyer, o.id)).status, "fulfilled");
});

test("free order needs explicit isFree and still needs entitlement port", async () => {
  const svc = new OrderService({ entitlementPort: granterOk });
  const freeItem = [{ productId: "free-1", productVersion: "1",
    titleBn: "বিনামূল্যে", titleEn: "Free", quantity: 1,
    unitPriceMinor: 0 }];
  assert.equal(await code(() => svc.createOrder(checkout, orderInput({
    items: freeItem, paymentRef: undefined }))), "VALIDATION");
  const o = await svc.createOrder(checkout, orderInput({
    items: freeItem, isFree: true, paymentRef: undefined }));
  assert.equal(o.status, "fulfilled");
  assert.equal(o.paymentStatus, "not_required");
  assert.equal(svc.getReceipt(buyer, o.id).totalMinor, 0);
  assert.equal(await code(() => svc.createOrder(checkout, orderInput({
    isFree: true }))), "VALIDATION");
});

test("duplicate checkout replays one order; different data and paymentRef reuse conflict", async () => {
  let grants = 0;
  const counting = {
    grant: async ({ itemId }) => {
      grants += 1;
      return { granted: true, entitlementRef: `ent-${itemId}` };
    },
    revoke: async () => ({ revoked: true }),
  };
  const svc = new OrderService({
    paymentVerifier: verifierOk, entitlementPort: counting });
  const input = orderInput();
  const first = await svc.createOrder(checkout, input);
  const replay = await svc.createOrder(checkout, input);
  assert.equal(replay.id, first.id);
  assert.equal(replay.duplicate, true);
  assert.equal(grants, 1);
  assert.equal(svc.listMine(buyer).length, 1);
  assert.equal(await code(() => svc.createOrder(checkout, {
    ...input,
    items: [{ ...input.items[0], unitPriceMinor: 1 }],
  })), "IDEMPOTENCY_CONFLICT");
  assert.equal(await code(() => svc.createOrder(checkout, orderInput({
    paymentRef: input.paymentRef }))), "PAYMENT_REF_CONFLICT");
});

test("server totals: caller total/line mismatch, fake fields, buyer creation rejected", async () => {
  const svc = new OrderService(fullPorts());
  assert.equal(await code(() => svc.createOrder(checkout,
    orderInput({ totalMinor: 1 }))), "VALIDATION");
  const badLine = orderInput();
  badLine.items = [{ ...badLine.items[0], lineTotalMinor: 1 }];
  assert.equal(await code(() => svc.createOrder(checkout, badLine)),
    "VALIDATION");
  for (const extra of [{ status: "fulfilled" },
      { paymentVerified: true }, { delivered: true },
      { discountPercent: 50 }, { entitlementRef: "x" }])
    assert.equal(await code(() => svc.createOrder(checkout,
      orderInput(extra))), "VALIDATION");
  assert.equal(await code(() => svc.createOrder(checkout,
    orderInput({ shippingAddress: "Dhaka" }))),
    "PHYSICAL_GOODS_FORBIDDEN");
  assert.equal(await code(() => svc.createOrder(buyer, orderInput())),
    "FORBIDDEN");
  assert.equal(await code(() => svc.createOrder(checkout, orderInput({
    sellerId: "buyer1" }))), "SELF_PURCHASE_FORBIDDEN");
});

test("refund: approval suspends access and stays pending until port confirms", async () => {
  const svc = new OrderService({
    paymentVerifier: verifierOk, entitlementPort: granterOk });
  const o = await svc.createOrder(checkout, orderInput());
  const req = svc.requestRefund(buyer, o.id, { reason: "ভুল কেনা" });
  assert.equal(req.order.status, "refund_requested");
  assert.equal(req.refundRequest.amountMinor, 50000);
  // A request alone does not suspend; approval does.
  assert.equal(svc.checkAccess(buyer, o.id).access[0].allowed, true);
  const decided = await svc.decideRefund(admin, o.id,
    { decision: "approve" });
  assert.equal(decided.processing, "pending");
  assert.equal(decided.order.status, "refund_pending");
  assert.equal(decided.order.items[0].entitlementStatus, "suspended");
  assert.equal(svc.checkAccess(buyer, o.id).access[0].reason, "suspended");
  svc.refundProcessor = refundOk; // host wires the port
  const done = await svc.processRefund(ops, o.id);
  assert.equal(done.processing, "refunded");
  assert.equal(done.order.status, "refunded");
  assert.equal(done.order.refundedMinor, 50000);
  assert.equal(done.order.netMinor, 0);
  assert.equal(svc.checkAccess(buyer, o.id).access[0].reason, "refunded");
  const receipt = svc.getReceipt(buyer, o.id);
  assert.equal(receipt.totalMinor, 50000); // original snapshot intact
  assert.equal(receipt.refundedMinor, 50000);
  assert.equal(receipt.adjustments.length, 1);
});

test("refund rejection restores fulfilled and active access; reason required", async () => {
  const svc = new OrderService(fullPorts());
  const o = await svc.createOrder(checkout, orderInput());
  svc.requestRefund(buyer, o.id, { reason: "মন বদলেছে" });
  assert.equal(await code(() => svc.decideRefund(admin, o.id,
    { decision: "reject" })), "REASON_REQUIRED");
  const decided = await svc.decideRefund(admin, o.id,
    { decision: "reject", reason: "শর্ত অনুযায়ী নয়" });
  assert.equal(decided.order.status, "fulfilled");
  assert.equal(svc.checkAccess(buyer, o.id).access[0].allowed, true);
});

test("partial refund by item: other item keeps access, net matches", async () => {
  const svc = new OrderService(fullPorts());
  const o = await svc.createOrder(checkout, orderInput({
    items: [
      { productId: "keep-1", productVersion: "1", titleBn: "রাখা",
        titleEn: "Keep", quantity: 1, unitPriceMinor: 30000 },
      { productId: "back-1", productVersion: "1", titleBn: "ফেরত",
        titleEn: "Back", quantity: 1, unitPriceMinor: 20000 },
    ],
  }));
  const backItem = o.items.find((i) => i.productId === "back-1");
  const req = svc.requestRefund(buyer, o.id,
    { reason: "একটি লাগবে না", itemIds: [backItem.id] });
  assert.equal(req.refundRequest.amountMinor, 20000);
  const decided = await svc.decideRefund(admin, o.id,
    { decision: "approve" });
  assert.equal(decided.order.status, "partially_refunded");
  assert.equal(decided.order.netMinor, 30000);
  const access = svc.checkAccess(buyer, o.id).access;
  assert.deepEqual(access.map((x) => [x.productId, x.allowed]),
    [["keep-1", true], ["back-1", false]]);
});

test("refund port mismatch stays pending; revocation lag is reported, access still blocked", async () => {
  let mode = "mismatch";
  const svc = new OrderService({
    paymentVerifier: verifierOk,
    entitlementPort: {
      grant: granterOk.grant,
      revoke: async () => ({ revoked: false }),
    },
    refundProcessor: async ({ amountMinor, currency }) =>
      mode === "mismatch"
        ? { refunded: true, refundRef: "rf-x", amountMinor: 1, currency }
        : { refunded: true, refundRef: "rf-x", amountMinor, currency },
  });
  const o = await svc.createOrder(checkout, orderInput());
  svc.requestRefund(buyer, o.id, { reason: "ফেরত" });
  const decided = await svc.decideRefund(admin, o.id,
    { decision: "approve" });
  assert.equal(decided.processing, "pending");
  assert.equal(decided.order.status, "refund_pending");
  assert.equal(decided.refundRequest.processingError, "refund_mismatch");
  mode = "ok";
  const done = await svc.processRefund(admin, o.id);
  assert.equal(done.order.status, "refunded");
  assert.equal(done.order.items[0].revocationPending, true);
  assert.equal(svc.checkAccess(buyer, o.id).access[0].allowed, false);
});

test("dispute: restore keeps access; refund outcome enters refund path", async () => {
  const svc = new OrderService(fullPorts());
  const o = await svc.createOrder(checkout, orderInput());
  assert.equal(svc.openDispute(buyer, o.id, { reason: "সমস্যা" })
    .dispute.status, "open");
  const restored = await svc.resolveDispute(admin, o.id,
    { outcome: "restore", reason: "ঠিক আছে" });
  assert.equal(restored.order.status, "fulfilled");
  assert.equal(svc.checkAccess(buyer, o.id).access[0].allowed, true);
  svc.openDispute(buyer, o.id, { reason: "আবার সমস্যা" });
  const refunded = await svc.resolveDispute(admin, o.id,
    { outcome: "refund", reason: "ক্রেতার পক্ষে" });
  assert.equal(refunded.order.status, "refunded");
  assert.equal(svc.checkAccess(buyer, o.id).access[0].allowed, false);
});

test("receipt export: unbound/failing/non-https is honest 503, bound https works", async () => {
  const svc = new OrderService(fullPorts());
  const o = await svc.createOrder(checkout, orderInput());
  assert.equal(await code(() => svc.exportReceipt(buyer, o.id)),
    "RECEIPT_EXPORT_UNAVAILABLE");
  svc.receiptExporter = async () => ({ url: "http://insecure.example/r" });
  assert.equal(await code(() => svc.exportReceipt(buyer, o.id)),
    "RECEIPT_EXPORT_UNAVAILABLE");
  svc.receiptExporter = async () => { throw new Error("down"); };
  assert.equal(await code(() => svc.exportReceipt(buyer, o.id)),
    "RECEIPT_EXPORT_UNAVAILABLE");
  svc.receiptExporter = async (receipt) =>
    ({ url: `https://files.example/${receipt.receiptNumber}.pdf` });
  const exported = await svc.exportReceipt(buyer, o.id);
  assert.ok(exported.url.startsWith("https://"));
});

test("cancel: pending only; paid order must use refund path", async () => {
  const svc = new OrderService({});
  const pending = await svc.createOrder(checkout, orderInput());
  assert.equal(syncCode(() => svc.cancel(seller, pending.id)), "NOT_FOUND");
  assert.equal(svc.cancel(buyer, pending.id).status, "cancelled");
  const svc2 = new OrderService(fullPorts());
  const paid = await svc2.createOrder(checkout, orderInput());
  assert.equal(syncCode(() => svc2.cancel(buyer, paid.id)),
    "INVALID_TRANSITION");
});

test("child safety: adults-only and guardian-required checked at creation", async () => {
  const svc = new OrderService(fullPorts());
  const adultItem = [{ productId: "adult-1", productVersion: "1",
    titleBn: "প্রাপ্তবয়স্ক", titleEn: "Adults", quantity: 1,
    unitPriceMinor: 1000, audience: "adults_only" }];
  assert.equal(await code(() => svc.createOrder(checkout, orderInput({
    items: adultItem, buyerIsChild: true, buyerAgeYears: 12 }))),
    "AUDIENCE_NOT_SUITABLE");
  const guardianItem = [{ ...adultItem[0], productId: "g-1",
    audience: "guardian_required" }];
  assert.equal(await code(() => svc.createOrder(checkout, orderInput({
    items: guardianItem, buyerIsChild: true }))),
    "AUDIENCE_NOT_SUITABLE");
  const ok = await svc.createOrder(checkout, orderInput({
    items: guardianItem, buyerIsChild: true,
    buyerGuardianConsent: true }));
  assert.equal(ok.status, "fulfilled");
});

test("audit sink failure rolls back a sync refund request", async () => {
  let failAudit = false;
  const svc = new OrderService({
    ...fullPorts(),
    auditSink: () => { if (failAudit) throw new Error("sink down"); },
  });
  const o = await svc.createOrder(checkout, orderInput());
  failAudit = true;
  assert.equal(syncCode(() =>
    svc.requestRefund(buyer, o.id, { reason: "ফেরত" })),
    "AUDIT_UNAVAILABLE");
  failAudit = false;
  assert.equal(svc.getOrder(buyer, o.id).status, "fulfilled");
  assert.equal(svc.getOrder(buyer, o.id).refundRequests.length, 0);
});

test("routes: spec paths, screens bn/en, spoof dropped, pending shown honestly", async () => {
  const svc = new OrderService({}); // no ports: everything pending
  const handle = createOrderRoutes(svc);
  const created = await handle({
    method: "POST", path: "/api/orders", actor: checkout,
    body: { ...orderInput(), role: "buyer", tenantId: "tX",
      status: undefined },
  });
  assert.equal(created.status, 201);
  assert.equal(created.body.data.status, "pending_payment");
  const id = created.body.data.id;
  const mine = await handle(
    { method: "GET", path: "/api/orders/me", actor: buyer });
  assert.equal(mine.body.data.length, 1);
  const detail = await handle(
    { method: "GET", path: `/api/orders/${id}`, actor: seller });
  assert.equal(detail.status, 200);
  const receipt = await handle(
    { method: "GET", path: `/api/orders/${id}/receipt`, actor: buyer });
  assert.equal(receipt.status, 409);
  assert.equal(receipt.body.error.code, "RECEIPT_NOT_AVAILABLE");
  assert.ok(receipt.body.error.message.bn);
  assert.ok(receipt.body.error.message.en);
  const refund = await handle({
    method: "POST", path: `/api/orders/${id}/refund-request`,
    actor: buyer, body: { reason: "ফেরত" },
  });
  assert.equal(refund.status, 409); // pending order: invalid transition
  const wrong = await handle(
    { method: "DELETE", path: `/api/orders/${id}`, actor: buyer });
  assert.equal(wrong.status, 405);
  const screenBn = await handle({
    method: "GET", path: "/api/orders/me/screen", actor: buyer,
    query: { locale: "bn" },
  });
  assert.ok(screenBn.body.html.includes("পরিশোধ যাচাই বাকি"));
  const screenEn = screenForOrder(created.body.data, "en");
  assert.ok(screenEn.includes("Payment verification pending"));
  assert.ok(screenForOrders([], "bn").includes("এখনো কোনো অর্ডার নেই"));
  assert.ok(screenForOrders([], "en").includes("No orders yet"));
  assert.ok(screenForReceipt(null, "en").includes("No receipt yet"));
  assert.ok(screenForRefundRequest(created.body.data, "bn")
    .includes("ফেরতের কারণ"));
  // Screen totals agree with API totals; HTML is escaped.
  const svc2 = new OrderService(fullPorts());
  const o2 = await svc2.createOrder(checkout, orderInput({
    items: [{ productId: "xss-1", productVersion: "1",
      titleBn: "<script>১</script>", titleEn: "<b>X</b>",
      quantity: 1, unitPriceMinor: 12345 }],
  }));
  const html = screenForOrder(o2, "en");
  assert.ok(html.includes("12345"));
  assert.ok(!html.includes("<b>X</b>"));
  assert.ok(html.includes("&lt;b&gt;"));
});

test("concurrent duplicate checkout and fulfil grant once", async () => {
  let grants = 0;
  const svc = new OrderService({
    paymentVerifier: verifierOk,
    entitlementPort: {
      grant: async ({ itemId }) => {
        grants += 1;
        await new Promise((r) => setTimeout(r, 5));
        return { granted: true, entitlementRef: `ent-${itemId}` };
      },
      revoke: async () => ({ revoked: true }),
    },
  });
  const input = orderInput();
  const [a, b] = await Promise.all([
    svc.createOrder(checkout, input), svc.createOrder(checkout, input)]);
  assert.equal(a.id, b.id);
  assert.equal(grants, 1);
  await Promise.all([svc.fulfil(buyer, a.id), svc.fulfil(buyer, a.id)]);
  assert.equal(grants, 1);
});

test("refund before fulfilment and second refund after partial both settle honestly", async () => {
  const svc = new OrderService({
    paymentVerifier: verifierOk, refundProcessor: refundOk });
  const pending = await svc.createOrder(checkout, orderInput());
  assert.equal(pending.status, "paid_pending_fulfilment");
  svc.requestRefund(buyer, pending.id, { reason: "প্রবেশের আগেই ফেরত" });
  const decided = await svc.decideRefund(admin, pending.id,
    { decision: "approve" });
  assert.equal(decided.order.status, "refunded");
  assert.equal(decided.order.netMinor, 0);

  const svc2 = new OrderService(fullPorts());
  const o = await svc2.createOrder(checkout, orderInput({
    items: [
      { productId: "p1", productVersion: "1", titleBn: "এক",
        titleEn: "One", quantity: 1, unitPriceMinor: 10000 },
      { productId: "p2", productVersion: "1", titleBn: "দুই",
        titleEn: "Two", quantity: 1, unitPriceMinor: 20000 },
    ],
  }));
  svc2.requestRefund(buyer, o.id,
    { reason: "প্রথম", itemIds: [o.items[0].id] });
  await svc2.decideRefund(admin, o.id, { decision: "approve" });
  assert.equal(svc2.getOrder(buyer, o.id).status, "partially_refunded");
  svc2.requestRefund(buyer, o.id, { reason: "বাকিটাও" });
  const done = await svc2.decideRefund(admin, o.id,
    { decision: "approve" });
  assert.equal(done.order.status, "refunded");
  assert.equal(done.order.refundedMinor, 30000);
  assert.deepEqual(
    svc2.checkAccess(buyer, o.id).access.map((x) => x.allowed),
    [false, false]);
});

test("stale expectedVersion on refund decision conflicts, state unchanged", async () => {
  const svc = new OrderService(fullPorts());
  const o = await svc.createOrder(checkout, orderInput());
  svc.requestRefund(buyer, o.id, { reason: "ফেরত" });
  assert.equal(await code(() => svc.decideRefund(admin, o.id,
    { decision: "approve", expectedVersion: 999 })),
    "VERSION_CONFLICT");
  assert.equal(svc.getOrder(buyer, o.id).status, "refund_requested");
  assert.equal(svc.checkAccess(buyer, o.id).access[0].allowed, true);
});
