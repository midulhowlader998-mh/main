import { test } from "node:test";
import assert from "node:assert/strict";
import { PricingTestService, createPricingTestRoutes } from "../index.js";

const ops = { tenantId: "t1", actorId: "ops1", role: "pricing_ops" };
const ops2 = { tenantId: "t1", actorId: "ops2", role: "pricing_ops" };
const fin = { tenantId: "t1", actorId: "fin1", role: "finance_observer" };
const root = { tenantId: "t1", actorId: "root1", role: "super_admin" };
const buyer = (id, over = {}) => ({ tenantId: "t1", actorId: id,
  role: "member", adultAttested: true, ...over });
const grantPort = async ({ tenantId, actorId, role }) =>
  ({ verified: true, tenantId, actorId, role, scope: "pricing_test" });
const SECRET = "test-quote-secret-0123456789";
const make = (opts = {}) => new PricingTestService(
  { staffGrantPort: grantPort, quoteSecret: SECRET, ...opts });
const body = (over = {}) => ({
  packageRef: "pro-plan", currency: "BDT", maxAssignments: 100,
  hypothesisBn: "কম মূল্যে বেশি ক্রেতা সম্পন্ন পেমেন্ট করবেন বলে অনুমান।",
  hypothesisEn: "More buyers will complete payment at the lower price.",
  variants: [
    { key: "low", labelBn: "কম", labelEn: "Low",
      priceMinor: 29900, weightBps: 5000 },
    { key: "high", labelBn: "বেশি", labelEn: "High",
      priceMinor: 49900, weightBps: 5000 }],
  ...over });
const running = async (s, over = {}) => {
  const e = await s.createExperiment(ops, body(over));
  await s.startExperiment(ops, e.experimentRef, { expectedVersion: 1 });
  return e.experimentRef;
};
const code = async (p) => {
  try { await p; return null; } catch (e) { return e.code; }
};

test("grant অসংযুক্ত: staff/finance denied, super_admin চলবে", async () => {
  const s = new PricingTestService({ quoteSecret: SECRET });
  assert.equal(await code(s.createExperiment(ops, body())), "FORBIDDEN");
  assert.equal(await code(s.listExperiments(fin)), "FORBIDDEN");
  assert.equal(await code(s.summary(ops)), "FORBIDDEN");
  const e = await s.createExperiment(root, body());
  assert.equal(e.status, "draft");
});

test("grant অমিল: ভিন্ন ভাড়াটে/ভূমিকার grant denied", async () => {
  const wrong = new PricingTestService({ quoteSecret: SECRET,
    staffGrantPort: async ({ actorId, role }) =>
      ({ verified: true, tenantId: "other", actorId, role }) });
  assert.equal(await code(wrong.createExperiment(ops, body())), "FORBIDDEN");
  const unverified = new PricingTestService({ quoteSecret: SECRET,
    staffGrantPort: async () => ({ verified: false }) });
  assert.equal(await code(unverified.listExperiments(fin)), "FORBIDDEN");
  const throwing = new PricingTestService({ quoteSecret: SECRET,
    staffGrantPort: async () => { throw new Error("down"); } });
  assert.equal(await code(throwing.listExperiments(ops)), "FORBIDDEN");
});

test("ভূমিকা-সীমা: member তৈরি/ফল নয়, finance শুধু পড়েন", async () => {
  const s = make();
  const ref = await running(s);
  assert.equal(await code(s.createExperiment(buyer("u1"), body())),
    "FORBIDDEN");
  assert.equal(await code(s.results(buyer("u1"), ref)), "FORBIDDEN");
  assert.equal(await code(s.createExperiment(fin, body())), "FORBIDDEN");
  assert.equal(await code(s.withdrawExperiment(fin, ref,
    { expectedVersion: 2, reason: "কারণ" })), "FORBIDDEN");
  const res = await s.results(fin, ref);
  assert.equal(res.results.totals.assigned, 0);
  assert.equal(await code(s.quote(ops, ref)), "FORBIDDEN");
  assert.equal(await code(s.stats(ops)), "FORBIDDEN");
  const stats = await s.stats(root);
  assert.equal(stats.customers, 0); assert.equal(stats.revenue, 0);
});

test("অন্য ভাড়াটে: সব রেকর্ড NOT_FOUND, অস্তিত্ব ফাঁস নয়", async () => {
  const s = make();
  const ref = await running(s);
  const q = await s.quote(buyer("u1"), ref);
  const out = await s.checkout(buyer("u1"), ref,
    { quoteToken: q.quote.quoteToken, idempotencyKey: "c1" });
  const otherOps = { tenantId: "t2", actorId: "ops9", role: "pricing_ops" };
  const otherBuyer = buyer("u1", { tenantId: "t2" });
  assert.equal(await code(s.getExperiment(otherOps, ref)), "NOT_FOUND");
  assert.equal(await code(s.results(otherOps, ref)), "NOT_FOUND");
  assert.equal(await code(s.quote(otherBuyer, ref)), "NOT_FOUND");
  assert.equal(await code(s.verifyRefund(otherOps, out.payment.paymentRef)),
    "NOT_FOUND");
  assert.equal(await code(s.getExperiment(ops, "pex_missing")), "NOT_FOUND");
});

test("ক্রেতা অন্যের মূল্য/বিকল্প জানতে পারেন না", async () => {
  const s = make();
  const ref = await running(s);
  assert.equal(await code(s.getExperiment(buyer("u9"), ref)), "NOT_FOUND");
  const q = await s.quote(buyer("u1"), ref);
  const mine = await s.getExperiment(buyer("u1"), ref);
  assert.equal(mine.mine.priceMinor, q.quote.priceMinor);
  assert.equal(mine.experiment, undefined);
  assert.equal(JSON.stringify(mine).includes("weightBps"), false);
});

test("শিশু-লক্ষ্য নয়: দর্শক ও প্রাপ্তবয়স্ক-প্রমাণ ছাড়া বণ্টন নয়", async () => {
  const s = make();
  assert.equal(await code(s.createExperiment(ops,
    body({ audience: "children" }))), "ADULT_ONLY");
  assert.equal(await code(s.createExperiment(ops,
    body({ audience: "teen_13_17" }))), "ADULT_ONLY");
  const ref = await running(s);
  assert.equal(await code(s.quote(
    { tenantId: "t1", actorId: "kid1", role: "member" }, ref)),
    "ADULT_ONLY");
  assert.equal(await code(s.quote(buyer("u1"), ref,
    { isAdult: true })), "FORBIDDEN_FIELD");
});

test("দেহে মূল্য/হার/সাফল্য/পরিচয় বসানো যায় না", async () => {
  const s = make();
  const ref = await running(s);
  const q = await s.quote(buyer("u1"), ref);
  for (const extra of [{ priceMinor: 1 }, { amountMinor: 1 },
    { discountBps: 9000 }, { rate: 2 }, { paid: true },
    { variantKey: "low" }, { tenantId: "t2" }, { role: "super_admin" },
    { successDefinition: "clicks" }, { revenueMinor: 999 }]) {
    assert.equal(await code(s.checkout(buyer("u1"), ref,
      { quoteToken: q.quote.quoteToken, idempotencyKey: "cx", ...extra })),
      "FORBIDDEN_FIELD", JSON.stringify(extra));
  }
  assert.equal(await code(s.recordEvent(buyer("u1"), ref,
    { kind: "viewed", idempotencyKey: "e1", subjectId: "u2" })),
    "FORBIDDEN_FIELD");
});

test("উদ্ধৃতি-টোকেন বদলে কম মূল্য নয়; অন্যের টোকেন নয়", async () => {
  const s = make();
  const ref = await running(s);
  const q1 = await s.quote(buyer("u1"), ref);
  const q2 = await s.quote(buyer("u2"), ref);
  const [payload, sig] = q1.quote.quoteToken.split(".");
  const data = JSON.parse(Buffer.from(payload, "base64url").toString());
  data.p = 1;
  const forged = `${Buffer.from(JSON.stringify(data))
    .toString("base64url")}.${sig}`;
  assert.equal(await code(s.checkout(buyer("u1"), ref,
    { quoteToken: forged, idempotencyKey: "c1" })), "QUOTE_INVALID");
  assert.equal(await code(s.checkout(buyer("u1"), ref,
    { quoteToken: q2.quote.quoteToken, idempotencyKey: "c2" })),
    "QUOTE_INVALID");
  assert.equal(await code(s.checkout(buyer("u1"), ref,
    { quoteToken: "garbage", idempotencyKey: "c3" })), "QUOTE_INVALID");
  const noSecret = make({ quoteSecret: null });
  const ref2 = await running(noSecret);
  const q3 = await noSecret.quote(buyer("u1"), ref2);
  assert.equal(q3.quote.quoteToken, null);
  assert.equal(q3.quote.quoteTokenBound, false);
  assert.equal(await code(noSecret.checkout(buyer("u1"), ref2,
    { quoteToken: "x.y", idempotencyKey: "c1" })), "QUOTE_INVALID");
});

test("payment port অমিল/ব্যর্থ: settled নয়, pending সৎ কারণসহ", async () => {
  const mismatch = make({ paymentPort: async (req) =>
    ({ verified: true, status: "settled", amountMinor: 1,
      currency: req.currency, providerRef: "prov-x" }) });
  const ref = await running(mismatch);
  const q = await mismatch.quote(buyer("u1"), ref);
  const out = await mismatch.checkout(buyer("u1"), ref,
    { quoteToken: q.quote.quoteToken, idempotencyKey: "c1" });
  assert.equal(out.payment.status, "pending");
  assert.equal(out.payment.paid, false);
  assert.equal(out.payment.pendingReason, "port_mismatch");
  const failing = make({ paymentPort: async () => {
    throw new Error("gateway down"); } });
  const ref2 = await running(failing);
  const q2 = await failing.quote(buyer("u1"), ref2);
  const out2 = await failing.checkout(buyer("u1"), ref2,
    { quoteToken: q2.quote.quoteToken, idempotencyKey: "c1" });
  assert.equal(out2.payment.pendingReason, "port_failed");
  assert.equal(out2.payment.paid, false);
});

test("ফেরত port ছাড়া গণনায় নয়; অমিল ফেরতও নয়", async () => {
  const chargeOnly = async (req) => req.kind === "charge"
    ? { verified: true, status: "settled", amountMinor: req.amountMinor,
        currency: req.currency, providerRef: "prov-1" }
    : { verified: true, providerRef: "prov-other", refundedMinor: 999999 };
  const s = make({ paymentPort: chargeOnly });
  const ref = await running(s);
  const q = await s.quote(buyer("u1"), ref);
  const out = await s.checkout(buyer("u1"), ref,
    { quoteToken: q.quote.quoteToken, idempotencyKey: "c1" });
  const rv = await s.verifyRefund(ops2, out.payment.paymentRef);
  assert.equal(rv.refundVerified, false);
  assert.equal(rv.payment.refundedMinor, 0);
  assert.equal(await code(s.verifyRefund(fin, out.payment.paymentRef)),
    "FORBIDDEN");
});

test("kill-switch: নতুন পরীক্ষা/বণ্টন/checkout বন্ধ, প্রত্যাহার চলবে", async () => {
  const s = make();
  const ref = await running(s);
  const q = await s.quote(buyer("u1"), ref);
  s.writesEnabled = false;
  assert.equal(await code(s.createExperiment(ops, body())),
    "MODULE_DISABLED");
  assert.equal(await code(s.quote(buyer("u2"), ref)), "MODULE_DISABLED");
  assert.equal(await code(s.checkout(buyer("u1"), ref,
    { quoteToken: q.quote.quoteToken, idempotencyKey: "c1" })),
    "MODULE_DISABLED");
  const mine = await s.myQuote(buyer("u1"), ref); // পাঠ চলবে
  assert.equal(mine.quote.priceMinor, q.quote.priceMinor);
  const w = await s.withdrawExperiment(ops, ref,
    { expectedVersion: 2, reason: "বন্ধ অবস্থায় প্রত্যাহার" });
  assert.equal(w.experiment.status, "withdrawn");
  const killed = make({ killSwitch: { isEnabled: () => false } });
  assert.equal(await code(killed.createExperiment(ops, body())),
    "MODULE_DISABLED");
});

test("অডিট: auditChain false, টোকেন/গোপন মান অডিটে নেই", async () => {
  const s = make();
  const ref = await running(s);
  const q = await s.quote(buyer("u1"), ref);
  await s.checkout(buyer("u1"), ref,
    { quoteToken: q.quote.quoteToken, idempotencyKey: "c1" });
  const trail = await s.auditTrail(fin);
  assert.equal(trail.auditChain, false);
  assert.ok(trail.total >= 3);
  const text = JSON.stringify(trail);
  assert.equal(text.includes(q.quote.quoteToken), false);
  assert.equal(text.includes(SECRET), false);
  assert.equal(await code(s.auditTrail(ops)), "FORBIDDEN");
});

test("পথ-স্তরে দেহের ভূমিকা উপেক্ষিত নয়, নিষিদ্ধ ক্ষেত্র আটকায়", async () => {
  const s = make();
  const handle = createPricingTestRoutes(s);
  const res = await handle({ method: "POST",
    path: "/api/platform/pricing-test/experiments", actor: buyer("u1"),
    body: { ...body(), role: "super_admin" } });
  assert.equal(res.status, 400);
  assert.equal(res.body.error.code, "FORBIDDEN_FIELD");
  assert.ok(res.body.error.messages.bn.length > 0);
  assert.ok(res.body.error.messages.en.length > 0);
  const visitor = await handle({ method: "GET",
    path: "/api/platform/pricing-test/summary", actor: {} });
  assert.equal(visitor.status, 403);
});
