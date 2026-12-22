import { test } from "node:test";
import assert from "node:assert/strict";
import { RevenueShareService, createRevenueShareRoutes } from "../index.js";

const fin1 = { tenantId: "t1", actorId: "fin1", role: "finance_manager" };
const fin2 = { tenantId: "t1", actorId: "fin2", role: "finance_manager" };
const crossFin = { tenantId: "t2", actorId: "fin1", role: "finance_manager" };
const admin = { tenantId: "t1", actorId: "root1", role: "super_admin" };
const crossAdmin = { tenantId: "t2", actorId: "root1", role: "super_admin" };
const dev = { tenantId: "t1", actorId: "dev1", role: "developer" };
const otherDev = { tenantId: "t1", actorId: "dev2", role: "developer" };
const crossDev = { tenantId: "t2", actorId: "dev1", role: "developer" };
const SALE = { verified: true, saleRef: "sale-1", developerActorId: "dev1",
  productSlug: "pay-plugin", currency: "BDT", grossMinor: 10000,
  paymentCostMinor: 300, taxMinor: 500 };
const make = (opts = {}) => new RevenueShareService({
  verifiedSalePort: async () => ({ ...SALE }),
  verifiedRefundPort: async ({ refundRef }) => ({ verified: true, refundRef,
    saleRef: "sale-1", currency: "BDT", refundGrossMinor: 2000,
    paymentCostReversalMinor: 60, taxReversalMinor: 100 }),
  ...opts });
const seeded = async (opts = {}) => {
  const s = make(opts);
  const p = s.proposeRule(fin1, { developerBps: 7000, platformBps: 3000,
    payoutThresholdMinor: 1000, reason: "হার" });
  s.approveRule(fin2, p.proposalRef);
  await s.recordSale(fin1, { saleRef: "sale-1" });
  return s;
};

test("অন্য ভাড়াটে বা অন্য ডেভেলপার বিবরণী/ভুক্তি পায় না", async () => {
  const s = await seeded();
  const snap = s.generateStatement(dev, { currency: "BDT" });
  for (const actor of [otherDev, crossDev]) {
    assert.equal(s.listEntries(actor).total, 0);
    assert.equal(s.statement(actor, { currency: "BDT" }).statement
      .developerShareMinor, 0);
    assert.throws(() => s.getStatement(actor, snap.statementRef),
      (e) => e.code === "NOT_FOUND" && e.status === 404);
    assert.equal(s.listPayouts(actor).total, 0);
  }
  assert.throws(() => s.statement(dev, { developerActorId: "dev2" }),
    (e) => e.code === "FORBIDDEN");
  // অস্বীকৃত চেষ্টার অডিট চাওয়া ভাড়াটের খাতায়
  assert.ok(s.auditTrail(crossFin).audit.some((r) => r.outcome === "denied"));
  assert.ok(!s.auditTrail(fin1).audit.some(
    (r) => r.tenantId === "t2"));
});

test("ডেভেলপার হার বদল, বিক্রি-ভুক্তি, নিষ্পত্তি বা পেআউট চালাতে পারে না", async () => {
  const s = await seeded();
  assert.throws(() => s.proposeRule(dev, { developerBps: 10000,
    platformBps: 0, payoutThresholdMinor: 0, reason: "আমার সব" }),
    (e) => e.code === "FORBIDDEN");
  await assert.rejects(() => s.recordSale(dev, { saleRef: "sale-2" }),
    (e) => e.code === "FORBIDDEN");
  await assert.rejects(() => s.recordRefund(dev,
    { saleRef: "sale-1", refundRef: "refund-1" }),
    (e) => e.code === "FORBIDDEN");
  const claw = await s.recordRefund(fin1,
    { saleRef: "sale-1", refundRef: "refund-1" });
  assert.throws(() => s.settleClawback(dev, claw.entryRef),
    (e) => e.code === "FORBIDDEN");
  const pay = s.requestPayout(dev, { amountMinor: 1000, currency: "BDT" });
  await assert.rejects(() => s.processPayout(dev, pay.payoutRef),
    (e) => e.code === "FORBIDDEN");
  assert.throws(() => s.auditTrail(dev), (e) => e.code === "FORBIDDEN");
  assert.throws(() => s.stats(dev), (e) => e.code === "FORBIDDEN");
});

test("four-eyes: ভূমিকা বদলেও নিজের প্রস্তাব নয়, পুরোনো প্রস্তাব অচল", async () => {
  const s = make();
  const p1 = s.proposeRule(fin1, { developerBps: 7000, platformBps: 3000,
    payoutThresholdMinor: 0, reason: "এক" });
  const asAdmin = { tenantId: "t1", actorId: "fin1", role: "super_admin" };
  assert.throws(() => s.approveRule(asAdmin, p1.proposalRef),
    (e) => e.code === "FOUR_EYES_REQUIRED");
  const p2 = s.proposeRule(fin2, { developerBps: 6000, platformBps: 4000,
    payoutThresholdMinor: 0, reason: "দুই" });
  s.approveRule(fin2, p1.proposalRef); // সংস্করণ ১
  // p2 পুরোনো ভিত্তির (০) ওপর: এখন অনুমোদন অচল
  assert.throws(() => s.approveRule(fin1, p2.proposalRef),
    (e) => e.code === "INVALID_STATE");
  assert.equal(s.getRule(dev).rule.version, 1);
  assert.throws(() => s.approveRule(crossFin, p2.proposalRef),
    (e) => e.code === "NOT_FOUND");
  const rejected = s.rejectRule(fin1, p2.proposalRef);
  assert.equal(rejected.status, "rejected");
});

test("দেহে টাকা, ভাড়াটে, ভূমিকা বা যাচাইয়ের দাবি বসানো যায় না", async () => {
  const s = await seeded();
  for (const body of [
    { saleRef: "sale-2", grossMinor: 999999 },
    { saleRef: "sale-2", developerShareMinor: 999999 },
    { saleRef: "sale-2", tenantId: "t2" },
    { saleRef: "sale-2", role: "super_admin" },
    { saleRef: "sale-2", verified: true },
    { saleRef: "sale-2", currency: "USD" },
    { saleRef: "sale-2", developerActorId: "dev2" },
  ]) await assert.rejects(() => s.recordSale(fin1, body),
    (e) => e.code === "FORBIDDEN_FIELD", JSON.stringify(body));
  assert.throws(() => s.requestPayout(dev,
    { amountMinor: 1000, currency: "BDT", paid: true }),
    (e) => e.code === "FORBIDDEN_FIELD");
  assert.throws(() => s.requestPayout(dev,
    { amountMinor: 1000, currency: "BDT", providerRef: "fake" }),
    (e) => e.code === "FORBIDDEN_FIELD");
  assert.equal(s.listEntries(dev).total, 1);
});

test("port-এর মিথ্যা বা অমিল উত্তর: ভুক্তি হয় না", async () => {
  const lies = [
    { ...SALE, verified: false },
    { ...SALE, saleRef: "other-sale" },
    { ...SALE, tenantId: "t2" },
    { ...SALE, currency: "bdt" },
    { ...SALE, grossMinor: 100.5 },
    { ...SALE, grossMinor: -100 },
    { ...SALE, developerActorId: "" },
    null, "yes",
  ];
  for (const lie of lies) {
    const s = make({ verifiedSalePort: async () => lie });
    const p = s.proposeRule(fin1, { developerBps: 7000, platformBps: 3000,
      payoutThresholdMinor: 0, reason: "হার" });
    s.approveRule(fin2, p.proposalRef);
    await assert.rejects(() => s.recordSale(fin1, { saleRef: "sale-1" }),
      (e) => e.code === "SALE_NOT_VERIFIED", JSON.stringify(lie));
    assert.equal(s.listEntries(dev).total, 0);
  }
  const throwing = make({ verifiedSalePort: async () => {
    throw new Error("down"); } });
  const p = throwing.proposeRule(fin1, { developerBps: 7000,
    platformBps: 3000, payoutThresholdMinor: 0, reason: "হার" });
  throwing.approveRule(fin2, p.proposalRef);
  await assert.rejects(() => throwing.recordSale(fin1, { saleRef: "sale-1" }),
    (e) => e.code === "SALE_PORT_UNBOUND" && e.status === 503);
});

test("ফেরত মূল বিক্রি ছাড়াতে পারে না, দ্বৈত ফেরত একই ভুক্তি", async () => {
  const s = await seeded({
    verifiedRefundPort: async ({ refundRef }) => ({ verified: true, refundRef,
      saleRef: "sale-1", currency: "BDT",
      refundGrossMinor: refundRef === "big" ? 10001 : 6000,
      paymentCostReversalMinor: 0, taxReversalMinor: 0 }) });
  await assert.rejects(() => s.recordRefund(fin1,
    { saleRef: "sale-1", refundRef: "big" }),
    (e) => e.code === "REFUND_EXCEEDS_SALE");
  const first = await s.recordRefund(fin1,
    { saleRef: "sale-1", refundRef: "r1" });
  const dup = await s.recordRefund(fin2,
    { saleRef: "sale-1", refundRef: "r1" });
  assert.equal(dup.duplicate, true);
  assert.equal(dup.entryRef, first.entryRef);
  // দ্বিতীয় ফেরত মিলিয়ে মোটের বেশি
  await assert.rejects(() => s.recordRefund(fin1,
    { saleRef: "sale-1", refundRef: "r2" }),
    (e) => e.code === "REFUND_EXCEEDS_SALE");
  await assert.rejects(() => s.recordRefund(fin1,
    { saleRef: "no-sale", refundRef: "r3" }),
    (e) => e.code === "NOT_FOUND");
  const unbound = await seeded({ verifiedRefundPort: null });
  await assert.rejects(() => unbound.recordRefund(fin1,
    { saleRef: "sale-1", refundRef: "r9" }),
    (e) => e.code === "REFUND_PORT_UNBOUND" && e.status === 503);
});

test("পেআউট: জমার বেশি, সীমার নিচে, ভগ্নাংশ বা ভুল মুদ্রা নয়", async () => {
  const s = await seeded(); // জমা 6440, সীমা 1000
  const cases = [
    [{ amountMinor: 6441, currency: "BDT" }, "PAYOUT_EXCEEDS_AVAILABLE"],
    [{ amountMinor: 999, currency: "BDT" }, "PAYOUT_BELOW_THRESHOLD"],
    [{ amountMinor: 1000.5, currency: "BDT" }, "VALIDATION"],
    [{ amountMinor: -1000, currency: "BDT" }, "VALIDATION"],
    [{ amountMinor: 1000, currency: "USD" }, "PAYOUT_EXCEEDS_AVAILABLE"],
    [{ amountMinor: 1000, currency: "bdt" }, "VALIDATION"],
  ];
  for (const [body, code] of cases)
    assert.throws(() => s.requestPayout(dev, body),
      (e) => e.code === code, JSON.stringify(body));
  assert.equal(s.listPayouts(dev).total, 0);
  // অর্থ-কর্মী ডেভেলপারের নামে পেআউট চাইতে পারেন না
  assert.throws(() => s.requestPayout(fin1,
    { amountMinor: 1000, currency: "BDT" }), (e) => e.code === "FORBIDDEN");
});

test("অন্য ভাড়াটের অর্থ-কর্মী ভুক্তি, অডিট বা পরিসংখ্যান পায় না", async () => {
  const s = await seeded();
  assert.equal(s.listEntries(crossFin).total, 0);
  assert.equal(s.auditTrail(crossFin).total, 0);
  assert.equal(s.stats(crossAdmin).entries, 0);
  assert.equal(s.getRule(crossDev).rule, null);
  const pay = s.requestPayout(dev, { amountMinor: 1000, currency: "BDT" });
  await assert.rejects(() => s.processPayout(crossFin, pay.payoutRef),
    (e) => e.code === "NOT_FOUND");
  const claw = await s.recordRefund(fin1,
    { saleRef: "sale-1", refundRef: "refund-1" });
  assert.throws(() => s.settleClawback(crossFin, claw.entryRef),
    (e) => e.code === "NOT_FOUND");
  assert.equal(s.stats(admin).entries, 2);
});

test("ডেভেলপারের উত্তরে অন্যের পরিচয় বা ভিতরের ক্ষেত্র ফাঁস নয়", async () => {
  const s = await seeded();
  const entry = s.listEntries(dev).entries[0];
  for (const field of ["developerActorId", "recordedBy", "tenantId"])
    assert.ok(!(field in entry), field);
  const st = s.statement(dev, { currency: "BDT" });
  assert.ok(!JSON.stringify(st).includes("fin1"));
  const staffEntry = s.listEntries(fin1).entries[0];
  assert.equal(staffEntry.developerActorId, "dev1");
});

test("বিবরণীর ছবি জমাট: পরের বিক্রিতে পুরোনো ছবি বদলায় না", async () => {
  const s = await seeded();
  const snap = s.generateStatement(dev, { currency: "BDT" });
  await s.recordSale(fin1, { saleRef: "sale-1" }); // দ্বৈত, ভুক্তি নয়
  const s2 = await seeded({ verifiedSalePort: async ({ saleRef }) =>
    ({ ...SALE, saleRef }) });
  const snap2 = s2.generateStatement(dev, { currency: "BDT" });
  await s2.recordSale(fin1, { saleRef: "sale-2" });
  assert.equal(s2.getStatement(dev, snap2.statementRef).statement
    .saleCount, 1);
  assert.equal(s2.statement(dev, { currency: "BDT" }).statement
    .saleCount, 2);
  assert.equal(s.getStatement(dev, snap.statementRef).statement.saleCount, 1);
});

test("পথে ভূমিকা/ভাড়াটে বদলের চেষ্টা: অধিবেশনই চূড়ান্ত", async () => {
  const s = await seeded();
  const handle = createRevenueShareRoutes(s);
  const spoof = await handle({ method: "POST",
    path: "/api/admin/developer/revenue-share/sales", actor: dev,
    body: { saleRef: "sale-2", role: "finance_manager" },
    query: { role: "finance_manager", tenantId: "t2" } });
  assert.equal(spoof.status, 400); // দেহে role মানেই নিষিদ্ধ ক্ষেত্র
  assert.equal(spoof.body.error.code, "FORBIDDEN_FIELD");
  const spoof2 = await handle({ method: "POST",
    path: "/api/admin/developer/revenue-share/sales", actor: dev,
    body: { saleRef: "sale-2" },
    query: { role: "finance_manager", tenantId: "t2" } });
  assert.equal(spoof2.status, 403); // query-র দাবি অধিবেশন বদলায় না
  const cross = await handle({ method: "GET",
    path: "/api/developer/revenue-share/statement", actor: crossDev,
    query: { currency: "BDT", developerActorId: "dev1" } });
  assert.equal(cross.status, 200); // নিজের (খালি) হিসাব, অন্যের নয়
  assert.equal(cross.body.statement.developerShareMinor, 0);
  const noActor = await handle({ method: "GET",
    path: "/api/developer/revenue-share/statement", actor: {},
    query: { currency: "BDT" } });
  assert.equal(noActor.status, 403);
});

test("payout port-এর অমিল paid দাবি: paid হয় না", async () => {
  const outcomes = [
    { paid: true }, // provider-প্রমাণ নেই
    { paid: true, providerRef: "x", amountMinor: 1 },
    { paid: true, providerRef: "x", currency: "USD" },
    { paid: "yes", providerRef: "x" },
  ];
  for (const outcome of outcomes) {
    const s = await seeded({ payoutPort: async () => outcome });
    const pay = s.requestPayout(dev, { amountMinor: 1000, currency: "BDT" });
    await assert.rejects(() => s.processPayout(fin1, pay.payoutRef),
      (e) => e.code === "PAYOUT_NOT_PAID", JSON.stringify(outcome));
    assert.equal(s.listPayouts(dev).payouts[0].paidMinor, 0);
  }
});
