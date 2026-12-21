import { test } from "node:test";
import assert from "node:assert/strict";
import { EarningLedgerService } from "../service.js";
import { createEarningLedgerRoutes } from "../routes.js";
import { screenForEarnings, formatMinor } from "../screen.js";

const T0 = Date.parse("2026-01-01T00:00:00Z");
function setup(opts = {}) {
  let now = T0;
  const svc = new EarningLedgerService({ now: () => now, ...opts });
  return { svc, advance: (ms) => { now += ms; } };
}
const system = { tenantId: "t1", userId: "sys1", role: "ledger_system" };
const creator = { tenantId: "t1", userId: "c1", role: "creator" };
const otherCreator = { tenantId: "t1", userId: "c2", role: "creator" };
const ops = { tenantId: "t1", userId: "ops1", role: "ops", isOps: true };
const ops2 = { tenantId: "t1", userId: "ops2", role: "ops", isOps: true };
const DAY = 86_400_000;

function sale(svc, over = {}) {
  return svc.recordSale(system, {
    creatorId: "c1", grossMinor: 100_000, currency: "BDT",
    feeBps: 1000, policyVersion: "fee-v1",
    sourceType: "order", sourceId: "order-1", sourceEventId: "paid-1",
    ...over,
  });
}
const code = (fn) => {
  try { fn(); } catch (e) { return e.code; }
  return null;
};

test("sale posts one balanced transaction; held is not available", () => {
  const { svc } = setup();
  const tx = sale(svc);
  const debit = tx.lines.reduce((s, l) => s + l.debitMinor, 0);
  const credit = tx.lines.reduce((s, l) => s + l.creditMinor, 0);
  assert.equal(debit, credit);
  assert.equal(debit, 100_000);
  const s = svc.summary(creator, { currency: "BDT" });
  assert.equal(s.grossMinor, 100_000);
  assert.equal(s.feeMinor, 10_000);
  assert.equal(s.heldMinor, 90_000);
  assert.equal(s.availableMinor, 0);
  assert.equal(s.payoutEligibleMinor, 0);
  assert.equal(s.isEmpty, false);
});

test("empty ledger is honest zero, no sample amount", () => {
  const { svc } = setup();
  const s = svc.summary(creator, { currency: "BDT" });
  assert.equal(s.isEmpty, true);
  assert.equal(s.availableMinor, 0);
  assert.equal(s.heldMinor, 0);
  const html = screenForEarnings(s, [], "bn");
  assert.match(html, /এখনো কোনো আয়ের এন্ট্রি নেই/);
  assert.match(html, /০\.০০ BDT/);
});

test("affiliate split sums exactly; creator cannot be own affiliate", () => {
  const { svc } = setup();
  const tx = sale(svc, { affiliateBps: 500, affiliateId: "a1" });
  const byAccount = Object.fromEntries(
    tx.lines.map((l) => [l.account, l.creditMinor || l.debitMinor]));
  assert.equal(byAccount.creator_held, 85_000);
  assert.equal(byAccount.platform_fee, 10_000);
  assert.equal(byAccount.affiliate_held, 5_000);
  assert.equal(code(() => sale(svc, {
    sourceId: "order-2", sourceEventId: "paid-2",
    affiliateBps: 500, affiliateId: "c1" })), "VALIDATION");
  assert.equal(code(() => sale(svc, {
    sourceId: "order-3", sourceEventId: "paid-3",
    feeBps: 9000, affiliateBps: 2000, affiliateId: "a1" })), "VALIDATION");
});

test("no source event, no policy version, no entry", () => {
  const { svc } = setup();
  assert.equal(code(() => sale(svc, { sourceEventId: undefined })),
    "SOURCE_REQUIRED");
  assert.equal(code(() => sale(svc, { sourceId: "" })), "SOURCE_REQUIRED");
  assert.equal(code(() => sale(svc, { policyVersion: undefined })),
    "VALIDATION");
  assert.equal(svc.summary(creator, {}).entryCount, 0);
});

test("unbalanced generic transaction is refused", () => {
  const { svc } = setup();
  assert.equal(code(() => svc.postTransaction(system, {
    kind: "adjustment", sourceType: "manual", sourceId: "m1",
    sourceEventId: "e1", policyVersion: "adj-v1", currency: "BDT",
    creatorId: "c1",
    lines: [
      { account: "adjustment_clearing", debitMinor: 500 },
      { account: "creator_available", ownerId: "c1", creditMinor: 400 },
    ] })), "UNBALANCED");
  assert.equal(code(() => svc.postTransaction(system, {
    kind: "adjustment", sourceType: "manual", sourceId: "m1",
    sourceEventId: "e2", policyVersion: "adj-v1", currency: "BDT",
    creatorId: "c1",
    lines: [
      { account: "adjustment_clearing", debitMinor: 500 },
      { account: "creator_available", creditMinor: 500 },
    ] })), "VALIDATION"); // owner account without owner
});

test("same source event twice: duplicate returns original, diff conflicts", () => {
  const { svc } = setup();
  const first = sale(svc);
  const again = sale(svc);
  assert.equal(again.duplicate, true);
  assert.equal(again.id, first.id);
  assert.equal(svc.summary(creator, {}).heldMinor, 90_000);
  assert.equal(code(() => sale(svc, { grossMinor: 200_000 })),
    "SOURCE_CONFLICT");
  assert.equal(svc.summary(creator, {}).heldMinor, 90_000);
});

test("hold release: not before due, receipt confirms early, cap enforced", () => {
  const { svc, advance } = setup();
  const tx = sale(svc);
  assert.equal(code(() => svc.releaseHold(system, {
    saleTxId: tx.id, sourceEventId: "rel-1" })), "HOLD_NOT_DUE");
  assert.equal(code(() => svc.releaseHold(system, {
    saleTxId: tx.id, sourceEventId: "rel-2", amountMinor: 90_001,
    receiptConfirmed: true })), "EXCEEDS_HELD");
  const part = svc.releaseHold(system, {
    saleTxId: tx.id, sourceEventId: "rel-3", amountMinor: 40_000,
    receiptConfirmed: true });
  assert.equal(part.kind, "hold_release");
  let s = svc.summary(creator, {});
  assert.equal(s.heldMinor, 50_000);
  assert.equal(s.availableMinor, 40_000);
  advance(7 * DAY);
  svc.releaseHold(system, { saleTxId: tx.id, sourceEventId: "rel-4" });
  s = svc.summary(creator, {});
  assert.equal(s.heldMinor, 0);
  assert.equal(s.availableMinor, 90_000);
  assert.equal(s.payoutEligibleMinor, 90_000);
  assert.equal(code(() => svc.releaseHold(system, {
    saleTxId: tx.id, sourceEventId: "rel-5" })), "EXCEEDS_HELD");
});

test("refund before release comes out of held and fee, proportionally", () => {
  const { svc } = setup();
  const tx = sale(svc);
  svc.recordRefund(system, {
    saleTxId: tx.id, refundGrossMinor: 30_000, policyVersion: "fee-v1",
    sourceType: "refund", sourceId: "refund-1", sourceEventId: "ref-1" });
  const s = svc.summary(creator, {});
  assert.equal(s.refundedMinor, 30_000);
  assert.equal(s.heldMinor, 63_000);
  assert.equal(s.feeMinor, 7_000);
  assert.equal(s.availableMinor, 0);
  const { entries } = svc.listEntries(creator, {});
  assert.equal(entries.find((e) => e.kind === "sale").status,
    "partially_refunded");
});

test("partial refunds converge exactly on the original split", () => {
  const { svc } = setup();
  const tx = sale(svc, { grossMinor: 99_999, feeBps: 333,
    affiliateBps: 777, affiliateId: "a1" });
  for (const [i, amount] of [33_333, 33_333, 33_333].entries())
    svc.recordRefund(system, {
      saleTxId: tx.id, refundGrossMinor: amount, policyVersion: "fee-v1",
      sourceType: "refund", sourceId: `refund-${i}`,
      sourceEventId: `ref-${i}` });
  const s = svc.summary(creator, {});
  assert.equal(s.refundedMinor, 99_999);
  assert.equal(s.heldMinor, 0);
  assert.equal(s.feeMinor, 0);
  assert.equal(code(() => svc.recordRefund(system, {
    saleTxId: tx.id, refundGrossMinor: 1, policyVersion: "fee-v1",
    sourceType: "refund", sourceId: "refund-x",
    sourceEventId: "ref-x" })), "EXCEEDS_REFUNDABLE");
  assert.equal(svc.reconcile(ops).ok, true);
});

test("refund after release can owe money; payout debit blocked until covered", () => {
  const { svc, advance } = setup();
  const tx = sale(svc);
  advance(7 * DAY);
  svc.releaseHold(system, { saleTxId: tx.id, sourceEventId: "rel-1" });
  svc.recordPayoutDebit(system, {
    creatorId: "c1", amountMinor: 90_000, currency: "BDT",
    sourceType: "payout", sourceId: "payout-1", sourceEventId: "pay-1" });
  svc.recordRefund(system, {
    saleTxId: tx.id, refundGrossMinor: 100_000, policyVersion: "fee-v1",
    sourceType: "refund", sourceId: "refund-1", sourceEventId: "ref-1" });
  const s = svc.summary(creator, {});
  assert.equal(s.availableMinor, -90_000);
  assert.equal(s.owedMinor, 90_000);
  assert.equal(s.payoutEligibleMinor, 0);
  assert.equal(s.withdrawnMinor, 90_000);
  assert.equal(code(() => svc.recordPayoutDebit(system, {
    creatorId: "c1", amountMinor: 1, currency: "BDT",
    sourceType: "payout", sourceId: "payout-2",
    sourceEventId: "pay-2" })), "INSUFFICIENT_AVAILABLE");
});

test("payout debit cannot exceed available or touch held money", () => {
  const { svc } = setup();
  sale(svc);
  assert.equal(code(() => svc.recordPayoutDebit(system, {
    creatorId: "c1", amountMinor: 1, currency: "BDT",
    sourceType: "payout", sourceId: "payout-1",
    sourceEventId: "pay-1" })), "INSUFFICIENT_AVAILABLE");
});

test("fee policy change never rewrites old entries", () => {
  const { svc } = setup();
  sale(svc);
  sale(svc, { sourceId: "order-2", sourceEventId: "paid-2",
    feeBps: 2000, policyVersion: "fee-v2" });
  const { entries } = svc.listEntries(creator, {});
  const versions = entries.map((e) => e.policyVersion).sort();
  assert.deepEqual(versions, ["fee-v1", "fee-v2"]);
  assert.equal(svc.summary(creator, {}).feeMinor, 30_000);
});

test("FX conversion needs rate source and records the rate", () => {
  const { svc } = setup();
  assert.equal(code(() => sale(svc, {
    grossMinor: 1000, fx: { fromCurrency: "USD",
      rateNumerator: 120, rateDenominator: 1 } })), "VALIDATION");
  const tx = sale(svc, {
    grossMinor: 1000,
    fx: { fromCurrency: "USD", rateNumerator: 12050,
      rateDenominator: 100, rateSource: "central-bank-ref" } });
  assert.equal(tx.fx.originalMinor, 1000);
  assert.equal(tx.fx.rateSource, "central-bank-ref");
  assert.equal(svc.summary(creator, {}).grossMinor, 120_500);
});

test("test entries are marked and excluded from real summary", () => {
  const { svc } = setup();
  sale(svc, { isTest: true });
  const s = svc.summary(creator, {});
  assert.equal(s.isEmpty, true);
  assert.equal(s.heldMinor, 0);
  assert.equal(code(() => svc.summary(creator, { includeTest: true })),
    "FORBIDDEN");
  const opsView = svc.summary(ops,
    { creatorId: "c1", currency: "BDT", includeTest: true });
  assert.equal(opsView.heldMinor, 90_000);
});

test("adjustment needs two ops; proposer cannot approve own", () => {
  const { svc } = setup();
  const proposal = svc.proposeAdjustment(ops, {
    creatorId: "c1", currency: "BDT", amountMinor: 5_000,
    direction: "credit", reasonCode: "correction",
    reason: "missed sale credit", sourceType: "ticket",
    sourceId: "ticket-1", policyVersion: "adj-v1" });
  assert.equal(svc.summary(creator, {}).availableMinor, 0);
  assert.equal(code(() => svc.decideAdjustment(ops, proposal.id, "approve")),
    "SELF_APPROVAL_FORBIDDEN");
  const decided = svc.decideAdjustment(ops2, proposal.id, "approve");
  assert.equal(decided.status, "approved");
  assert.ok(decided.txId);
  assert.equal(svc.summary(creator, {}).availableMinor, 5_000);
  assert.equal(code(() => svc.decideAdjustment(ops2, proposal.id, "approve")),
    "INVALID_STATE");
  assert.equal(code(() => svc.proposeAdjustment(creator, {
    creatorId: "c1", currency: "BDT", amountMinor: 1, direction: "credit",
    reasonCode: "other", reason: "x", sourceType: "t", sourceId: "t1",
    policyVersion: "adj-v1" })), "FORBIDDEN");
});

test("correction is a reversing transaction; original stays, once only", () => {
  const { svc } = setup();
  const tx = sale(svc);
  const reversal = svc.reverseTransaction(ops, {
    txId: tx.id, reason: "wrong creator", sourceEventId: "corr-1" });
  assert.equal(reversal.kind, "reversal");
  assert.equal(reversal.reversesTxId, tx.id);
  assert.equal(svc.summary(creator, {}).heldMinor, 0);
  assert.equal(svc.summary(creator, {}).feeMinor, 0);
  assert.equal(code(() => svc.reverseTransaction(ops, {
    txId: tx.id, reason: "again", sourceEventId: "corr-2" })),
    "ALREADY_REVERSED");
  assert.equal(code(() => svc.reverseTransaction(ops, {
    txId: reversal.id, reason: "undo", sourceEventId: "corr-3" })),
    "INVALID_STATE");
  assert.equal(code(() => svc.reverseTransaction(creator, {
    txId: tx.id, reason: "mine", sourceEventId: "corr-4" })), "FORBIDDEN");
  assert.equal(svc.reconcile(ops).ok, true);
});

test("reconcile reports tampering and blocks payout debit, never fixes", () => {
  const { svc, advance } = setup();
  const tx = sale(svc);
  advance(7 * DAY);
  svc.releaseHold(system, { saleTxId: tx.id, sourceEventId: "rel-1" });
  assert.equal(svc.reconcile(ops).ok, true);
  // Simulate silent tampering behind the service's back.
  svc.state.entries[0].debitMinor += 1;
  const report = svc.reconcile(ops);
  assert.equal(report.ok, false);
  assert.ok(report.mismatches.length >= 1);
  assert.equal(svc.summary(creator, {}).payoutEligibleMinor, 0);
  assert.equal(svc.summary(creator, {}).ledgerReconciled, false);
  assert.equal(code(() => svc.recordPayoutDebit(system, {
    creatorId: "c1", amountMinor: 100, currency: "BDT",
    sourceType: "payout", sourceId: "payout-1",
    sourceEventId: "pay-1" })), "LEDGER_MISMATCH");
});

test("creator reads only own ledger; ops read-only, cannot post sales", () => {
  const { svc } = setup();
  sale(svc);
  assert.equal(code(() => svc.summary(otherCreator, { creatorId: "c1" })),
    "NOT_FOUND");
  assert.equal(svc.summary(otherCreator, {}).isEmpty, true);
  assert.equal(svc.summary(ops, { creatorId: "c1" }).heldMinor, 90_000);
  assert.equal(code(() => svc.recordSale(ops, {
    creatorId: "c1", grossMinor: 100, currency: "BDT", feeBps: 0,
    policyVersion: "fee-v1", sourceType: "order", sourceId: "o9",
    sourceEventId: "e9" })), "FORBIDDEN");
  assert.equal(code(() => svc.recordSale(creator, {
    creatorId: "c1", grossMinor: 100, currency: "BDT", feeBps: 0,
    policyVersion: "fee-v1", sourceType: "order", sourceId: "o9",
    sourceEventId: "e9" })), "FORBIDDEN");
  assert.equal(code(() => svc.summary(
    { tenantId: "t1", userId: "b1", role: "buyer" }, {})), "FORBIDDEN");
});

test("fake balance fields are rejected, never stored", () => {
  const { svc } = setup();
  assert.equal(code(() => sale(svc, { availableMinor: 999_999 })),
    "VALIDATION");
  assert.equal(code(() => sale(svc, { balanceMinor: 1 })), "VALIDATION");
  assert.equal(svc.summary(creator, {}).entryCount, 0);
});

test("export carries only own ledger fields, no actor or buyer identity", () => {
  const { svc } = setup();
  sale(svc);
  const out = svc.exportEntries(creator, {});
  assert.match(out.content, /order-1/);
  assert.doesNotMatch(out.content, /sys1|buyer|ops1/);
  assert.equal(code(() => svc.exportEntries(otherCreator,
    { creatorId: "c1" })), "NOT_FOUND");
});

test("audit sink failure rolls the whole posting back", () => {
  const { svc } = setup({ auditSink: () => { throw new Error("down"); } });
  assert.equal(code(() => sale(svc)), "AUDIT_UNAVAILABLE");
  assert.equal(svc.state.transactions.length, 0);
  assert.equal(svc.state.entries.length, 0);
});

test("bn/en number formatting and screen labels", () => {
  assert.equal(formatMinor(123_456, "en"), "1,234.56");
  assert.equal(formatMinor(123_456, "bn"), "১,২৩৪.৫৬");
  assert.equal(formatMinor(-500, "en"), "-5.00");
  const { svc } = setup();
  sale(svc);
  const summary = svc.summary(creator, {});
  const { entries } = svc.listEntries(creator, {});
  const bn = screenForEarnings(summary, entries, "bn");
  assert.match(bn, /আটকে আছে/);
  assert.match(bn, /৯০০\.০০ BDT/);
  const en = screenForEarnings(summary, entries, "en");
  assert.match(en, /Held \(not released\)/);
  assert.match(en, /900\.00 BDT/);
});

test("routes: spec paths work, balance-set and delete answer 405", async () => {
  const { svc } = setup();
  const handle = createEarningLedgerRoutes(svc);
  const posted = await handle({ method: "POST",
    path: "/api/internal/earnings/sales", actor: system,
    body: { creatorId: "c1", grossMinor: 100_000, currency: "BDT",
      feeBps: 1000, policyVersion: "fee-v1", sourceType: "order",
      sourceId: "order-1", sourceEventId: "paid-1",
      role: "ops", tenantId: "evil" } });
  assert.equal(posted.status, 201);
  const summary = await handle({ method: "GET",
    path: "/api/me/earnings", actor: creator, query: {} });
  assert.equal(summary.status, 200);
  assert.equal(summary.body.data.heldMinor, 90_000);
  const entries = await handle({ method: "GET",
    path: "/api/me/earnings/entries", actor: creator, query: {} });
  assert.equal(entries.body.data.total, 1);
  const screen = await handle({ method: "GET",
    path: "/api/me/earnings/screen", actor: creator,
    query: { locale: "en" } });
  assert.match(screen.body.html, /Earnings ledger/);
  for (const [method, path] of [
    ["POST", "/api/me/earnings"],
    ["PUT", "/api/me/earnings"],
    ["DELETE", "/api/me/earnings/entries"],
    ["PATCH", "/api/me/earnings/entries"],
  ]) {
    const res = await handle({ method, path, actor: creator, body: {} });
    assert.equal(res.status, 405, `${method} ${path}`);
    assert.ok(res.body.error.message.bn);
    assert.ok(res.body.error.message.en);
  }
  const fake = await handle({ method: "POST",
    path: "/api/internal/earnings/sales", actor: system,
    body: { creatorId: "c1", grossMinor: 100, currency: "BDT",
      policyVersion: "fee-v1", sourceType: "order", sourceId: "o2",
      sourceEventId: "e2", balanceMinor: 999 } });
  assert.equal(fake.status, 422);
  const anon = await handle({ method: "GET",
    path: "/api/me/earnings", actor: null, query: {} });
  assert.equal(anon.status, 401);
});

test("affiliate hold releases to affiliate, not to creator", () => {
  const { svc, advance } = setup();
  const tx = sale(svc, { affiliateBps: 500, affiliateId: "a1" });
  advance(7 * DAY);
  svc.releaseHold(system, { saleTxId: tx.id, beneficiary: "affiliate",
    sourceEventId: "rel-aff-1" });
  assert.equal(svc.accountNet("t1", "affiliate_available", "a1", "BDT"),
    5_000);
  assert.equal(svc.summary(creator, {}).availableMinor, 0);
  assert.equal(svc.summary(creator, {}).heldMinor, 85_000);
});

test("currencies never mix; reversal nets gross back to zero", () => {
  const { svc } = setup();
  const bdt = sale(svc);
  sale(svc, { currency: "USD", grossMinor: 1_000,
    sourceId: "order-usd", sourceEventId: "paid-usd" });
  assert.equal(svc.summary(creator, { currency: "BDT" }).grossMinor, 100_000);
  assert.equal(svc.summary(creator, { currency: "USD" }).grossMinor, 1_000);
  svc.reverseTransaction(ops, { txId: bdt.id, reason: "wrong order",
    sourceEventId: "corr-1" });
  assert.equal(svc.summary(creator, { currency: "BDT" }).grossMinor, 0);
  assert.equal(svc.summary(creator, { currency: "USD" }).grossMinor, 1_000);
});
