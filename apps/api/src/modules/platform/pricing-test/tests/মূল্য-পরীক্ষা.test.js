import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { PricingTestService, PRICING_TEST_ROUTES, formatPriceMinor,
  assignmentBucket, pricingTestScreen, pricingTestBuyerScreen,
  createPricingTestRoutes, errorMessages } from "../index.js";

const ops = { tenantId: "t1", actorId: "ops1", role: "pricing_ops" };
const ops2 = { tenantId: "t1", actorId: "ops2", role: "pricing_ops" };
const fin = { tenantId: "t1", actorId: "fin1", role: "finance_observer" };
const root = { tenantId: "t1", actorId: "root1", role: "super_admin" };
const buyer = (id) => ({ tenantId: "t1", actorId: id, role: "member",
  adultAttested: true });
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

test("তৈরি ও শুরু: খসড়া থেকে চলমান, সাফল্য-সংজ্ঞা সার্ভার-নির্ধারিত", async () => {
  const s = make();
  const e = await s.createExperiment(ops, body());
  assert.equal(e.status, "draft");
  assert.equal(e.audience, "adult_18_plus");
  assert.equal(e.successDefinition, "settled_payment_minus_refunds");
  assert.equal(e.variants[0].priceLabels.bn, "২৯৯.০০ BDT");
  const started = await s.startExperiment(ops, e.experimentRef,
    { expectedVersion: 1 });
  assert.equal(started.experiment.status, "running");
  assert.equal(started.experiment.version, 2);
  assert.equal(await code(s.startExperiment(ops, e.experimentRef,
    { expectedVersion: 2 })), "INVALID_STATE");
});

test("বিকল্প যাচাই: ওজন যোগ, আলাদা মূল্য, অনুপাত সর্বোচ্চ ৩, minor পূর্ণসংখ্যা", async () => {
  const s = make();
  const bad = (variants) => code(s.createExperiment(ops, body({ variants })));
  assert.equal(await bad([
    { key: "a", labelBn: "ক", labelEn: "A", priceMinor: 100, weightBps: 4000 },
    { key: "b", labelBn: "খ", labelEn: "B", priceMinor: 200, weightBps: 4000 }]),
    "VALIDATION"); // যোগ ৮০০০
  assert.equal(await bad([
    { key: "a", labelBn: "ক", labelEn: "A", priceMinor: 100, weightBps: 5000 },
    { key: "b", labelBn: "খ", labelEn: "B", priceMinor: 100, weightBps: 5000 }]),
    "VALIDATION"); // একই মূল্য
  assert.equal(await bad([
    { key: "a", labelBn: "ক", labelEn: "A", priceMinor: 100, weightBps: 5000 },
    { key: "b", labelBn: "খ", labelEn: "B", priceMinor: 400, weightBps: 5000 }]),
    "VALIDATION"); // অনুপাত ৪
  assert.equal(await bad([
    { key: "a", labelBn: "ক", labelEn: "A", priceMinor: 99.5, weightBps: 5000 },
    { key: "b", labelBn: "খ", labelEn: "B", priceMinor: 200, weightBps: 5000 }]),
    "VALIDATION"); // ভাসমান দশমিক
  assert.equal(await bad([
    { key: "a", labelBn: "ক", labelEn: "A", priceMinor: 0, weightBps: 5000 },
    { key: "b", labelBn: "খ", labelEn: "B", priceMinor: 200, weightBps: 5000 }]),
    "VALIDATION"); // শূন্য মূল্য
});

test("স্থির বণ্টন: একই ক্রেতা সবসময় একই মূল্য, বালতি নির্ণায়ক", async () => {
  const s = make();
  const ref = await running(s);
  const q1 = await s.quote(buyer("u1"), ref);
  const q2 = await s.quote(buyer("u1"), ref);
  assert.equal(q1.quote.variantKey, q2.quote.variantKey);
  assert.equal(q1.quote.priceMinor, q2.quote.priceMinor);
  assert.ok(q1.quote.quoteToken);
  assert.equal(assignmentBucket("t1", ref, "u1"),
    assignmentBucket("t1", ref, "u1"));
  const mine = await s.myQuote(buyer("u1"), ref);
  assert.equal(mine.quote.priceMinor, q1.quote.priceMinor);
  assert.match(q1.quote.disclosure.bn, /মূল্য পরীক্ষা/);
});

test("ঘটনা: দেখা/ছেড়ে-যাওয়া গণনায়, দ্বৈত জমায় দ্বৈত নয়, কেনা লেখা যায় না", async () => {
  const s = make();
  const ref = await running(s);
  await s.quote(buyer("u1"), ref);
  const ev = await s.recordEvent(buyer("u1"), ref,
    { kind: "viewed", idempotencyKey: "e1" });
  assert.equal(ev.duplicate, false);
  const dup = await s.recordEvent(buyer("u1"), ref,
    { kind: "viewed", idempotencyKey: "e1" });
  assert.equal(dup.duplicate, true);
  assert.equal(await code(s.recordEvent(buyer("u1"), ref,
    { kind: "paid", idempotencyKey: "e2" })), "VALIDATION");
  assert.equal(await code(s.recordEvent(buyer("u1"), ref,
    { kind: "abandoned", idempotencyKey: "e1" })), "IDEMPOTENCY_CONFLICT");
  const res = await s.results(fin, ref);
  assert.equal(res.results.totals.assigned, 1);
  assert.equal(res.results.totals.settledPayments, 0);
  assert.equal(res.results.proven, false);
});

test("payment port অসংযুক্ত: checkout pending, paid কখনো নয়", async () => {
  const s = make(); // paymentPort নেই
  const ref = await running(s);
  const q = await s.quote(buyer("u1"), ref);
  const out = await s.checkout(buyer("u1"), ref,
    { quoteToken: q.quote.quoteToken, idempotencyKey: "c1" });
  assert.equal(out.payment.status, "pending");
  assert.equal(out.payment.paid, false);
  assert.equal(out.payment.pendingReason, "port_unbound");
  assert.equal(out.payment.amountMinor, q.quote.priceMinor);
  const dup = await s.checkout(buyer("u1"), ref,
    { quoteToken: q.quote.quoteToken, idempotencyKey: "c1" });
  assert.equal(dup.duplicate, true);
  assert.equal(dup.payment.paymentRef, out.payment.paymentRef);
  const res = await s.results(fin, ref);
  assert.equal(res.results.totals.pendingPayments, 1);
  assert.equal(res.results.totals.netMinor, 0);
});

test("আসল settled পেমেন্ট ও ফেরত: নিট হিসাব, তারপরই গ্রহণ-সিদ্ধান্ত", async () => {
  let refunded = 0;
  const paymentPort = async (req) => req.kind === "charge"
    ? { verified: true, status: "settled", amountMinor: req.amountMinor,
        currency: req.currency, tenantId: req.tenantId,
        providerRef: "prov-1" }
    : { verified: true, providerRef: "prov-1", refundedMinor: refunded };
  const s = make({ paymentPort });
  const ref = await running(s);
  const q = await s.quote(buyer("u1"), ref);
  const out = await s.checkout(buyer("u1"), ref,
    { quoteToken: q.quote.quoteToken, idempotencyKey: "c1" });
  assert.equal(out.payment.status, "settled");
  assert.equal(out.payment.paid, true);
  // সৃষ্টিকারী নিজে সিদ্ধান্ত নিতে পারেন না
  assert.equal(await code(s.decide(ops, ref, { expectedVersion: 2,
    outcome: "adopt_variant", chosenVariantKey: q.quote.variantKey,
    rationaleBn: "নিট পেমেন্টের প্রমাণ আছে বলে গ্রহণ করা হলো।",
    rationaleEn: "Adopted on net settled payment evidence." })), "FORBIDDEN");
  // পুরো ফেরতের পর নিট শূন্য: গ্রহণ প্রমাণিত নয়
  refunded = out.payment.amountMinor;
  const rv = await s.verifyRefund(ops2, out.payment.paymentRef);
  assert.equal(rv.refundVerified, true);
  assert.equal(rv.payment.netMinor, 0);
  assert.equal(await code(s.decide(ops2, ref, { expectedVersion: 2,
    outcome: "adopt_variant", chosenVariantKey: q.quote.variantKey,
    rationaleBn: "নিট পেমেন্টের প্রমাণ আছে বলে গ্রহণ করা হলো।",
    rationaleEn: "Adopted on net settled payment evidence." })),
    "DECISION_NOT_PROVEN");
  const done = await s.decide(ops2, ref, { expectedVersion: 2,
    outcome: "inconclusive",
    rationaleBn: "ফেরতের পর নিট শূন্য, তাই সিদ্ধান্ত অমীমাংসিত।",
    rationaleEn: "Net is zero after refund, so inconclusive." });
  assert.equal(done.experiment.status, "decided");
  assert.equal(done.experiment.decision.evidence.netMinor, 0);
});

test("ক্লিক/আগ্রহে গ্রহণ নয়: settled ছাড়া DECISION_NOT_PROVEN", async () => {
  const s = make();
  const ref = await running(s);
  for (const id of ["u1", "u2", "u3"]) {
    await s.quote(buyer(id), ref);
    await s.recordEvent(buyer(id), ref,
      { kind: "viewed", idempotencyKey: `v-${id}` });
    await s.recordEvent(buyer(id), ref,
      { kind: "checkout_started", idempotencyKey: `s-${id}` });
  }
  assert.equal(await code(s.decide(ops2, ref, { expectedVersion: 2,
    outcome: "adopt_variant", chosenVariantKey: "low",
    rationaleBn: "অনেক ক্লিক এসেছে বলে গ্রহণ করা হলো।",
    rationaleEn: "Adopted because many clicks arrived." })),
    "DECISION_NOT_PROVEN");
});

test("একই প্যাকেজে দুটি চলমান নয়; অংশগ্রহণকারী সীমা", async () => {
  const s = make();
  await running(s);
  const e2 = await s.createExperiment(ops, body());
  assert.equal(await code(s.startExperiment(ops, e2.experimentRef,
    { expectedVersion: 1 })), "EXPERIMENT_OVERLAP");
  const s2 = make();
  const ref2 = await running(s2, { maxAssignments: 2 });
  await s2.quote(buyer("a1"), ref2);
  await s2.quote(buyer("a2"), ref2);
  assert.equal(await code(s2.quote(buyer("a3"), ref2)), "EXPERIMENT_FULL");
  const again = await s2.quote(buyer("a1"), ref2); // পুরনো ক্রেতা চলবে
  assert.ok(again.quote.priceMinor > 0);
});

test("প্রত্যাহার: কারণসহ, তারপর বণ্টন/checkout বন্ধ", async () => {
  const s = make();
  const ref = await running(s);
  const q = await s.quote(buyer("u1"), ref);
  const w = await s.withdrawExperiment(ops, ref,
    { expectedVersion: 2, reason: "নকশায় ত্রুটি পাওয়া গেছে" });
  assert.equal(w.experiment.status, "withdrawn");
  assert.equal(await code(s.quote(buyer("u2"), ref)), "INVALID_STATE");
  assert.equal(await code(s.checkout(buyer("u1"), ref,
    { quoteToken: q.quote.quoteToken, idempotencyKey: "c9" })),
    "INVALID_STATE");
  assert.equal(await code(s.recordEvent(buyer("u1"), ref,
    { kind: "viewed", idempotencyKey: "late1" })), "INVALID_STATE");
});

test("পর্দা: মোবাইল-প্রথম, একটিমাত্র বাংলা|EN, সৎ খালি ও pending লেখা", async () => {
  const s = make();
  const summary = await s.summary(ops);
  const screen = pricingTestScreen({ summary }, "bn");
  assert.equal(screen.layout, "mobile-first");
  assert.equal(screen.languageToggle.count, 1);
  assert.ok(screen.emptyLabel);
  assert.match(screen.honestLabel, /গ্রাহক ০/);
  const ref = await running(s);
  const q = await s.quote(buyer("u1"), ref);
  const out = await s.checkout(buyer("u1"), ref,
    { quoteToken: q.quote.quoteToken, idempotencyKey: "c1" });
  const buyerScreen = pricingTestBuyerScreen(
    { quote: q.quote, payment: out.payment }, "en");
  assert.equal(buyerScreen.payment.paid, false);
  assert.match(buyerScreen.payment.statusLabel, /pending/);
  assert.equal(buyerScreen.languageToggle.count, 1);
});

test("পথ: ১৫টি, summary ও quote পর্দাসহ, অজানা পথ ৪০৪", async () => {
  assert.equal(PRICING_TEST_ROUTES.length, 15);
  const s = make();
  const handle = createPricingTestRoutes(s);
  const created = await handle({ method: "POST",
    path: "/api/platform/pricing-test/experiments", actor: ops,
    body: body() });
  assert.equal(created.status, 201);
  const ref = created.body.experimentRef;
  await handle({ method: "POST",
    path: `/api/platform/pricing-test/experiments/${ref}/start`,
    actor: ops, body: { expectedVersion: 1 } });
  const q = await handle({ method: "POST",
    path: `/api/platform/pricing-test/experiments/${ref}/quote`,
    actor: buyer("u1"), body: {} });
  assert.equal(q.status, 200);
  assert.equal(q.body.screen.languageToggle.count, 1);
  const missing = await handle({ method: "GET", path: "/nope", actor: ops });
  assert.equal(missing.status, 404);
  assert.ok(errorMessages("DECISION_NOT_PROVEN").bn.length > 0);
});

test("প্রদর্শন ও মাইগ্রেশন: minor ফরম্যাট, RLS, তারিখ-কলাম নেই", () => {
  assert.equal(formatPriceMinor(123456, "BDT", "bn"), "১,২৩৪.৫৬ BDT");
  assert.equal(formatPriceMinor(123456, "JPY", "en"), "123,456 JPY");
  const sql = readFileSync(new URL(
    "../migrations/0001_pricing_test.sql", import.meta.url), "utf8");
  assert.equal((sql.match(/ENABLE ROW LEVEL SECURITY/g) ?? []).length, 7);
  assert.equal((sql.match(/FORCE ROW LEVEL SECURITY/g) ?? []).length, 7);
  assert.doesNotMatch(sql, /timestamptz|timestamp|date\s|_at\s/i);
  assert.match(sql, /adult_18_plus/);
  assert.match(sql, /settled_payment_minus_refunds/);
  const down = readFileSync(new URL(
    "../migrations/0001_pricing_test.down.sql", import.meta.url), "utf8");
  assert.equal((down.match(/DROP TABLE/g) ?? []).length, 7);
});
