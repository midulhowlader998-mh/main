import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { RevenueShareService, REVENUE_SHARE_ROUTES, computeSplit,
  revenueShareScreen, createRevenueShareRoutes, errorMessages }
  from "../index.js";

const fin1 = { tenantId: "t1", actorId: "fin1", role: "finance_manager" };
const fin2 = { tenantId: "t1", actorId: "fin2", role: "finance_manager" };
const admin = { tenantId: "t1", actorId: "root1", role: "super_admin" };
const dev = { tenantId: "t1", actorId: "dev1", role: "developer" };
const SALES = {
  "sale-1": { verified: true, saleRef: "sale-1", developerActorId: "dev1",
    productSlug: "pay-plugin", currency: "BDT", grossMinor: 10000,
    paymentCostMinor: 300, taxMinor: 500 },
  "sale-odd": { verified: true, saleRef: "sale-odd", developerActorId: "dev1",
    productSlug: "pay-plugin", currency: "BDT", grossMinor: 201,
    paymentCostMinor: 50, taxMinor: 50 },
  "sale-usd": { verified: true, saleRef: "sale-usd", developerActorId: "dev1",
    productSlug: "pay-plugin", currency: "USD", grossMinor: 5000,
    paymentCostMinor: 150, taxMinor: 0 },
};
const REFUNDS = {
  "refund-1": { verified: true, refundRef: "refund-1", saleRef: "sale-1",
    currency: "BDT", refundGrossMinor: 2000,
    paymentCostReversalMinor: 60, taxReversalMinor: 100 },
};
const make = (opts = {}) => new RevenueShareService({
  verifiedSalePort: async ({ saleRef }) => SALES[saleRef] ?? { verified: false },
  verifiedRefundPort: async ({ refundRef }) =>
    REFUNDS[refundRef] ?? { verified: false },
  ...opts });
const approveRule = (s, over = {}) => {
  const p = s.proposeRule(fin1, { developerBps: 7000, platformBps: 3000,
    payoutThresholdMinor: 1000, reason: "প্রথম হার", ...over });
  return s.approveRule(fin2, p.proposalRef);
};
const seeded = async (opts = {}) => {
  const s = make(opts); approveRule(s);
  await s.recordSale(fin1, { saleRef: "sale-1" });
  return s;
};

test("নিয়ম: প্রস্তাব ও four-eyes অনুমোদনে হার চালু, ডেভেলপার দেখেন", () => {
  const s = make();
  assert.equal(s.getRule(dev).rule, null);
  const p = s.proposeRule(fin1, { developerBps: 7000, platformBps: 3000,
    payoutThresholdMinor: 1000, reason: "প্রথম হার" });
  assert.throws(() => s.approveRule(fin1, p.proposalRef),
    (e) => e.code === "FOUR_EYES_REQUIRED");
  const done = s.approveRule(fin2, p.proposalRef);
  assert.equal(done.rule.version, 1);
  assert.equal(done.rule.developerPercent, 70);
  assert.equal(s.getRule(dev).rule.platformPercent, 30);
  assert.deepEqual(s.getRule(dev).pendingProposals, []);
});

test("নিয়ম ছাড়া বা port অসংযুক্ত হলে ভুক্তি শূন্য, বিবরণী সৎ খালি", async () => {
  const noRule = make();
  await assert.rejects(() => noRule.recordSale(fin1, { saleRef: "sale-1" }),
    (e) => e.code === "RULE_NOT_CONFIGURED" && e.status === 409);
  const unbound = new RevenueShareService();
  approveRule(unbound);
  await assert.rejects(() => unbound.recordSale(fin1, { saleRef: "sale-1" }),
    (e) => e.code === "SALE_PORT_UNBOUND" && e.status === 503);
  const st = unbound.statement(dev, { currency: "BDT" }).statement;
  assert.equal(st.entryCount, 0); assert.equal(st.developerShareMinor, 0);
  assert.equal(st.availableMinor, 0);
  assert.equal(unbound.listEntries(dev).total, 0);
});

test("ভাগের হিসাব হাতে মেলানো: মোট−খরচ−কর=নিট, অবশিষ্ট ডেভেলপারের", async () => {
  const s = await seeded();
  const e = s.listEntries(dev).entries[0];
  assert.equal(e.netMinor, 9200); // 10000-300-500
  assert.equal(e.platformShareMinor, 2760);
  assert.equal(e.developerShareMinor, 6440);
  await s.recordSale(fin1, { saleRef: "sale-odd" }); // নিট 101
  const odd = s.listEntries(dev).entries.find((x) => x.saleRef === "sale-odd");
  assert.equal(odd.platformShareMinor, 30); // floor(101*30%)
  assert.equal(odd.developerShareMinor, 71); // অবশিষ্ট ডেভেলপারের
  assert.equal(odd.developerShareMinor + odd.platformShareMinor, odd.netMinor);
  assert.deepEqual(computeSplit(1, 7000, 3000),
    { developerShareMinor: 1, platformShareMinor: 0,
      roundingRemainderTo: "developer" });
});

test("দ্বৈত বিক্রি-ঘটনায় একই ভুক্তি, দ্বিগুণ আয় নয়", async () => {
  const s = await seeded();
  const dup = await s.recordSale(fin2, { saleRef: "sale-1" });
  assert.equal(dup.duplicate, true);
  assert.equal(s.listEntries(dev).total, 1);
  assert.equal(s.statement(dev, { currency: "BDT" }).statement.saleCount, 1);
});

test("হার বদল পেছনে নয়: পুরোনো ভুক্তিতে পুরোনো হার-ছবি থাকে", async () => {
  const s = await seeded();
  const p = s.proposeRule(fin2, { developerBps: 5000, platformBps: 5000,
    payoutThresholdMinor: 1000, reason: "নতুন হার" });
  s.approveRule(fin1, p.proposalRef);
  await s.recordSale(fin1, { saleRef: "sale-odd" }); // নিট 101, নতুন হার
  const rows = s.listEntries(dev).entries;
  const old = rows.find((x) => x.saleRef === "sale-1");
  const fresh = rows.find((x) => x.saleRef === "sale-odd");
  assert.equal(old.ruleVersion, 1); assert.equal(old.developerShareMinor, 6440);
  assert.equal(fresh.ruleVersion, 2);
  assert.equal(fresh.platformShareMinor, 50); // floor(101*50%)
  assert.equal(fresh.developerShareMinor, 51);
});

test("ফেরত-প্রত্যাহার pending: নিষ্পত্তির আগে জমা কমে না, পরে কমে", async () => {
  const s = await seeded();
  const claw = await s.recordRefund(fin1,
    { saleRef: "sale-1", refundRef: "refund-1" });
  assert.equal(claw.status, "pending");
  assert.equal(claw.netMinor, -1840); // -(2000-60-100)
  assert.equal(claw.developerShareMinor, -1288);
  assert.equal(claw.platformShareMinor, -552);
  let st = s.statement(dev, { currency: "BDT" }).statement;
  assert.equal(st.pendingClawbackCount, 1);
  assert.equal(st.pendingClawbackDeveloperMinor, 1288);
  assert.equal(st.availableMinor, 6440); // pending থাকতে কমেনি
  assert.throws(() => s.settleClawback(fin1, claw.entryRef),
    (e) => e.code === "FOUR_EYES_REQUIRED");
  s.settleClawback(fin2, claw.entryRef);
  st = s.statement(dev, { currency: "BDT" }).statement;
  assert.equal(st.settledClawbackCount, 1);
  assert.equal(st.developerShareMinor, 6440 - 1288);
  assert.equal(st.availableMinor, 5152);
  assert.equal(st.grossMinor, 8000); // মূল ভুক্তি অক্ষত, বিপরীত ভুক্তি যোগ
  assert.equal(s.listEntries(dev).total, 2);
});

test("আংশিক ফেরতে মূল হারের ছবি, মাঝে হার বদলালেও", async () => {
  const s = await seeded();
  const p = s.proposeRule(fin1, { developerBps: 1000, platformBps: 9000,
    payoutThresholdMinor: 0, reason: "বদল" });
  s.approveRule(fin2, p.proposalRef);
  const claw = await s.recordRefund(fin1,
    { saleRef: "sale-1", refundRef: "refund-1" });
  assert.equal(claw.developerBps, 7000); // মূল বিক্রির হার
  assert.equal(claw.developerShareMinor, -1288);
});

test("payout port অসংযুক্ত: অনুরোধ pending, paid শূন্য, জমা আটকানো", async () => {
  const s = await seeded(); // payoutPort নেই
  const pay = s.requestPayout(dev, { amountMinor: 6000, currency: "BDT" });
  assert.equal(pay.status, "pending"); assert.equal(pay.paidMinor, 0);
  await assert.rejects(() => s.processPayout(fin1, pay.payoutRef),
    (e) => e.code === "PAYOUT_PORT_UNBOUND" && e.status === 503);
  const after = s.listPayouts(dev).payouts[0];
  assert.equal(after.status, "pending"); assert.equal(after.paidMinor, 0);
  assert.equal(after.providerRef, null);
  const st = s.statement(dev, { currency: "BDT" }).statement;
  assert.equal(st.pendingPayoutMinor, 6000);
  assert.equal(st.availableMinor, 440); // hold বাদে
  assert.throws(() => s.requestPayout(dev,
    { amountMinor: 1000, currency: "BDT" }),
    (e) => e.code === "PAYOUT_EXCEEDS_AVAILABLE");
});

test("payout port বাঁধা: provider-প্রমাণে paid, ব্যর্থতায় pending-ই", async () => {
  let outcome = { paid: false };
  const s = await seeded({ payoutPort: async () => outcome });
  const pay = s.requestPayout(dev, { amountMinor: 6000, currency: "BDT" });
  await assert.rejects(() => s.processPayout(fin1, pay.payoutRef),
    (e) => e.code === "PAYOUT_NOT_PAID");
  assert.equal(s.listPayouts(dev).payouts[0].status, "pending");
  outcome = { paid: true, providerRef: "provider-123", amountMinor: 6000,
    currency: "BDT" };
  const done = await s.processPayout(fin1, pay.payoutRef);
  assert.equal(done.status, "paid"); assert.equal(done.paidMinor, 6000);
  const again = await s.processPayout(fin2, pay.payoutRef);
  assert.equal(again.duplicate, true); // দ্বিতীয়বার টাকা নয়
  const st = s.statement(dev, { currency: "BDT" }).statement;
  assert.equal(st.paidOutMinor, 6000);
  assert.equal(st.availableMinor, 440);
});

test("বিবরণী আসল গণনা থেকে, মুদ্রা আলাদা, ছবি জমাট থাকে", async () => {
  const s = await seeded();
  await s.recordSale(fin1, { saleRef: "sale-odd" });
  await s.recordSale(fin1, { saleRef: "sale-usd" });
  const all = s.statement(dev);
  assert.equal(all.totalEntries, 3);
  assert.deepEqual(all.statements.map((x) => x.currency), ["BDT", "USD"]);
  const bdt = all.statements[0], usd = all.statements[1];
  assert.equal(bdt.saleCount, 2); assert.equal(bdt.grossMinor, 10201);
  assert.equal(bdt.developerShareMinor, 6440 + 71);
  assert.equal(usd.netMinor, 4850);
  assert.equal(usd.platformShareMinor, 1455);
  const snap = s.generateStatement(dev, { currency: "BDT" });
  assert.equal(s.getStatement(dev, snap.statementRef).statement.saleCount, 2);
});

test("খালি পর্দা সৎ, একটিমাত্র বাংলা|EN বদল, দুই ভাষায় লেখা", () => {
  const s = make();
  const { statement, rule } = s.statement(dev, { currency: "BDT" });
  const bn = revenueShareScreen({ statement, rule }, "bn");
  const en = revenueShareScreen({ statement, rule }, "en");
  assert.equal(bn.layout, "mobile-first");
  assert.equal(bn.languageToggle.count, 1);
  assert.ok(bn.emptyLabel.includes("নেই"));
  assert.ok(en.emptyLabel.includes("No verified"));
  assert.ok(bn.ruleLabel.includes("অনুমোদিত হয়নি"));
  assert.equal(bn.saleCount, 0);
  assert.ok(bn.rows.every((r) => r.amountMinor === 0));
});

test("ভুল হার প্রত্যাখ্যাত: যোগ ১০০০০ নয়, ভগ্নাংশ, ঋণাত্মক", () => {
  const s = make();
  for (const body of [
    { developerBps: 7000, platformBps: 2000 },
    { developerBps: 7000.5, platformBps: 2999.5 },
    { developerBps: -1, platformBps: 10001 },
    { developerBps: 7000, platformBps: 3000, payoutThresholdMinor: -5 },
    { developerBps: 7000, platformBps: 3000, payoutThresholdMinor: 1.5 },
  ]) assert.throws(() => s.proposeRule(fin1,
    { payoutThresholdMinor: 0, reason: "x", ...body }),
    (e) => e.code === "VALIDATION", JSON.stringify(body));
  assert.throws(() => computeSplit(100, 7000, 2000),
    (e) => e.code === "VALIDATION");
  assert.throws(() => computeSplit(10.5, 7000, 3000),
    (e) => e.code === "VALIDATION");
});

test("খরচ অজানা বা মোটের বেশি হলে হিসাব থামে, ভুক্তি হয় না", async () => {
  const cases = [
    [{ paymentCostMinor: null }, "SALE_INCOMPLETE"],
    [{ taxMinor: undefined }, "SALE_INCOMPLETE"],
    [{ paymentCostMinor: 9000, taxMinor: 2000 }, "COST_EXCEEDS_GROSS"],
  ];
  for (const [over, code] of cases) {
    const s = make({ verifiedSalePort: async () =>
      ({ ...SALES["sale-1"], ...over }) });
    approveRule(s);
    await assert.rejects(() => s.recordSale(fin1, { saleRef: "sale-1" }),
      (e) => e.code === code, code);
    assert.equal(s.listEntries(dev).total, 0, code);
  }
});

test("kill-switch: নতুন বিক্রি/পেআউট/হার বন্ধ, ফেরত-প্রত্যাহার ও পাঠ চলে", async () => {
  const s = await seeded();
  s.writesEnabled = false;
  await assert.rejects(() => s.recordSale(fin1, { saleRef: "sale-odd" }),
    (e) => e.code === "MODULE_DISABLED");
  assert.throws(() => s.requestPayout(dev,
    { amountMinor: 1000, currency: "BDT" }),
    (e) => e.code === "MODULE_DISABLED");
  assert.throws(() => s.proposeRule(fin1, { developerBps: 5000,
    platformBps: 5000, payoutThresholdMinor: 0, reason: "x" }),
    (e) => e.code === "MODULE_DISABLED");
  const claw = await s.recordRefund(fin1,
    { saleRef: "sale-1", refundRef: "refund-1" });
  assert.equal(claw.status, "pending");
  s.settleClawback(fin2, claw.entryRef);
  assert.equal(s.statement(dev, { currency: "BDT" }).statement
    .availableMinor, 5152);
});

test("পথ-কারখানা: বিবরণী+পর্দা, হার প্রস্তাব-অনুমোদন, ত্রুটি দুই ভাষায়", async () => {
  const s = await seeded();
  const handle = createRevenueShareRoutes(s);
  assert.equal(REVENUE_SHARE_ROUTES.length, 17);
  const res = await handle({ method: "GET",
    path: "/api/developer/revenue-share/statement", actor: dev,
    query: { currency: "BDT", locale: "en" } });
  assert.equal(res.status, 200);
  assert.equal(res.body.screen.locale, "en");
  assert.equal(res.body.statement.developerShareMinor, 6440);
  const proposed = await handle({ method: "POST",
    path: "/api/admin/developer/revenue-share/rules", actor: fin1,
    body: { developerBps: 8000, platformBps: 2000,
      payoutThresholdMinor: 500, reason: "বদল" } });
  assert.equal(proposed.status, 201);
  const selfApprove = await handle({ method: "POST",
    path: `/api/admin/developer/revenue-share/rules/${proposed.body.proposalRef}/approve`,
    actor: fin1 });
  assert.equal(selfApprove.status, 403);
  assert.equal(selfApprove.body.error.code, "FOUR_EYES_REQUIRED");
  assert.ok(selfApprove.body.error.messages.bn.length > 0);
  assert.ok(selfApprove.body.error.messages.en.length > 0);
  const missing = await handle({ method: "GET",
    path: "/api/developer/revenue-share/nope", actor: dev });
  assert.equal(missing.status, 405);
});

test("মাইগ্রেশন পাঠে: ৫ টেবিলে জোরপূর্বক RLS, বাধা, down-এ ৫ DROP", () => {
  const sql = readFileSync(new URL(
    "../migrations/0001_revenue_share.sql", import.meta.url), "utf8");
  const down = readFileSync(new URL(
    "../migrations/0001_revenue_share.down.sql", import.meta.url), "utf8");
  assert.equal((sql.match(/FORCE ROW LEVEL SECURITY/g) ?? []).length, 5);
  assert.equal((sql.match(/CREATE TABLE/g) ?? []).length, 5);
  assert.ok(sql.includes("developer_bps + platform_bps = 10000"));
  assert.ok(sql.includes("approver_id <> proposer_id"));
  assert.ok(sql.includes("developer_share_minor + platform_share_minor = net_minor"));
  assert.ok(sql.includes("provider_ref IS NOT NULL"));
  assert.equal((down.match(/DROP TABLE IF EXISTS/g) ?? []).length, 5);
  assert.ok(sql.includes("NOT applied to any live database"));
});

test("পরিসংখ্যানে port-বাঁধন সৎ, গ্রাহক ০ আয় ০ পাইলট ০", async () => {
  const s = await seeded();
  const stats = s.stats(admin);
  assert.equal(stats.salePortBound, true);
  assert.equal(stats.payoutPortBound, false);
  assert.equal(stats.sales, 1);
  assert.deepEqual([stats.customers, stats.revenue, stats.pilot], [0, 0, 0]);
  assert.ok(errorMessages("SALE_PORT_UNBOUND").bn.includes("যুক্ত নয়"));
});
