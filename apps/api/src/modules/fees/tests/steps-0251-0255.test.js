import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  FeesService, createFeesRoutes, screenForFeeBoard, screenForStatement,
  screenForReceipt, formatMinor,
} from "../index.js";

const T = "tenant-1";
const admin = { accountId: "admin-1", tenantId: T, role: "admin" };
const admin2 = { accountId: "admin-2", tenantId: T, role: "admin" };
const accountant = { accountId: "acc-1", tenantId: T, role: "accountant" };
const guardian = { accountId: "g-1", tenantId: T, role: "guardian", childAccountIds: ["stu-1"] };
const otherGuardian = { accountId: "g-2", tenantId: T, role: "guardian", childAccountIds: ["stu-9"] };
const svc = (opts = {}) => new FeesService({ now: () => "2026-12-20T10:00:00.000Z", ...opts });
const code = (fn) => { try { fn(); } catch (e) { return e.code; } assert.fail("expected throw"); };

function planWithClasses(s) {
  return s.createFeePlan({
    tenantId: T, actor: admin, name: "Monthly", currency: "BDT", idempotencyKey: "plan-1",
    items: [
      { code: "tuition", label: "Tuition", labelBn: "বেতন", labelEn: "Tuition", amountMinor: 100000 },
      { code: "lab", label: "Lab", labelBn: "ল্যাব ফি", labelEn: "Lab fee", amountMinor: 20000, classIds: ["class-10"] },
      { code: "play", label: "Play", labelBn: "খেলার ফি", labelEn: "Play fee", amountMinor: 5000, classIds: ["class-1"] },
    ],
  });
}
function issued(s, { payer = "stu-1", classId = "class-10", key = "inv-1", plan } = {}) {
  const inv = s.createInvoice({
    tenantId: T, actor: accountant, payerAccountId: payer, feePlanId: plan.id,
    periodLabel: "2026-12", dueDate: "2026-12-31", classId, idempotencyKey: key,
  });
  return s.issueInvoice({ tenantId: T, actor: accountant, invoiceId: inv.id });
}

test("251/252: fee heads apply per class; charge snapshots heads and amounts", () => {
  const s = svc(); const plan = planWithClasses(s);
  const inv10 = issued(s, { plan });
  assert.equal(inv10.classId, "class-10");
  assert.deepEqual(inv10.items.map((i) => i.code), ["tuition", "lab"]); // no play fee
  assert.equal(inv10.totalMinor, 120000);
  const inv1 = issued(s, { plan, payer: "stu-2", classId: "class-1", key: "inv-2" });
  assert.deepEqual(inv1.items.map((i) => i.code), ["tuition", "play"]);
  assert.equal(inv1.totalMinor, 105000);
  // No applicable head / unknown class shape: honest error, nothing written.
  const before = s.listInvoices({ tenantId: T, actor: admin }).length;
  assert.equal(code(() => s.createInvoice({
    tenantId: T, actor: accountant, payerAccountId: "stu-3", periodLabel: "2026-12",
    dueDate: "2026-12-31", currency: "BDT", classId: "class-9", idempotencyKey: "inv-x",
    items: [{ code: "lab", label: "Lab", amountMinor: 1, classIds: ["class-10"] }],
  })), "INVALID_INPUT");
  assert.equal(s.listInvoices({ tenantId: T, actor: admin }).length, before);
  // Head amount change after charging (new plan) never rewrites the charge.
  s.deactivateFeePlan({ tenantId: T, actor: admin, planId: plan.id });
  s.createFeePlan({
    tenantId: T, actor: admin, name: "Monthly v2", currency: "BDT", idempotencyKey: "plan-2",
    items: [{ code: "tuition", label: "Tuition", amountMinor: 999999 }],
  });
  assert.equal(s.getInvoice({ tenantId: T, actor: admin, invoiceId: inv10.id }).totalMinor, 120000);
});

test("252: discount pending changes nothing; four-eyes approval; never counted as money", async () => {
  const s = svc(); const plan = planWithClasses(s); const inv = issued(s, { plan });
  const d = s.requestDiscount({
    tenantId: T, actor: accountant, invoiceId: inv.id, kind: "percent", percent: 10,
    reason: "sibling", idempotencyKey: "d1",
  });
  assert.equal(d.amountMinor, 12000); // 10% of 120000, server-computed
  assert.equal(d.status, "pending");
  assert.equal(d.invoice.outstandingMinor, 120000); // pending discount reduces nothing
  assert.equal(d.invoice.discountMinor, 0);
  // Duplicate request replays; different payload conflicts.
  assert.equal(s.requestDiscount({
    tenantId: T, actor: admin, invoiceId: inv.id, kind: "percent", percent: 10,
    reason: "sibling", idempotencyKey: "d1",
  }).duplicate, true);
  assert.equal(code(() => s.requestDiscount({
    tenantId: T, actor: accountant, invoiceId: inv.id, kind: "fixed", amountMinor: 1,
    reason: "sibling", idempotencyKey: "d1",
  })), "IDEMPOTENCY_CONFLICT");
  // Requester (even as admin requester) cannot self-approve.
  const own = s.requestDiscount({
    tenantId: T, actor: admin, invoiceId: inv.id, kind: "fixed", amountMinor: 1000,
    reason: "own", idempotencyKey: "d2",
  });
  assert.equal(code(() => s.approveDiscount({ tenantId: T, actor: admin, discountId: own.id })), "FOUR_EYES_REQUIRED");
  assert.equal(code(() => s.approveDiscount({ tenantId: T, actor: accountant, discountId: d.id })), "FORBIDDEN");
  const approved = s.approveDiscount({ tenantId: T, actor: admin, discountId: d.id });
  assert.equal(approved.invoice.discountMinor, 12000);
  assert.equal(approved.invoice.payableMinor, 108000);
  assert.equal(approved.invoice.settledMinor, 0);
  assert.equal(approved.invoice.status, "issued"); // discount alone is not paid
  const summary = s.collectionSummary({ tenantId: T, actor: admin });
  assert.equal(summary.discountMinor, 12000);
  assert.equal(summary.collectedMinor, 0); // discount is not income
  // Pay the rest: paid with basis disclosed, settled == payable exactly.
  const c = await s.recordCollection({
    tenantId: T, actor: accountant, invoiceId: inv.id, method: "cash",
    amountMinor: 108000, reference: "cash-1", idempotencyKey: "c1",
  });
  const settled = s.verifyCollection({ tenantId: T, actor: admin, collectionId: c.id });
  assert.equal(settled.invoice.status, "paid");
  assert.equal(settled.invoice.settlementBasis, "payment_and_discount");
  assert.equal(settled.invoice.outstandingMinor, 0);
});

test("254: percent rounding floors; full discount is waived not paid; reverse re-opens", () => {
  const s = svc();
  const inv = s.issueInvoice({ tenantId: T, actor: accountant, invoiceId: s.createInvoice({
    tenantId: T, actor: accountant, payerAccountId: "stu-1", periodLabel: "2026-12",
    dueDate: "2026-12-31", currency: "BDT", idempotencyKey: "i1",
    items: [{ code: "tuition", label: "Tuition", amountMinor: 99999 }],
  }).id });
  const d = s.requestDiscount({
    tenantId: T, actor: accountant, invoiceId: inv.id, kind: "percent", percent: 33,
    reason: "merit", idempotencyKey: "d1",
  });
  assert.equal(d.amountMinor, 32999); // floor(99999*33/100), never rounded up
  s.approveDiscount({ tenantId: T, actor: admin, discountId: d.id });
  assert.equal(code(() => s.reverseDiscount({
    tenantId: T, actor: admin, discountId: d.id, reason: "undo",
  })), "FOUR_EYES_REQUIRED"); // approver cannot reverse own approval
  const reversed = s.reverseDiscount({ tenantId: T, actor: admin2, discountId: d.id, reason: "wrong student" });
  assert.equal(reversed.invoice.discountMinor, 0);
  assert.equal(reversed.invoice.outstandingMinor, 99999); // honestly re-opened
  // Full discount: waived, never paid, collected stays 0.
  const full = s.requestDiscount({
    tenantId: T, actor: accountant, invoiceId: inv.id, kind: "percent", percent: 100,
    reason: "full scholarship", idempotencyKey: "d2",
  });
  const done = s.approveDiscount({ tenantId: T, actor: admin, discountId: full.id });
  assert.equal(done.invoice.status, "waived");
  assert.equal(done.invoice.settlementBasis, "discount");
  assert.equal(s.collectionSummary({ tenantId: T, actor: admin }).collectedMinor, 0);
});

test("254: discount reject/cancel/exceeds; student leaving keeps outstanding", async () => {
  const s = svc(); const plan = planWithClasses(s); const inv = issued(s, { plan });
  assert.equal(code(() => s.requestDiscount({
    tenantId: T, actor: accountant, invoiceId: inv.id, kind: "fixed", amountMinor: 120001,
    reason: "too much", idempotencyKey: "dx",
  })), "DISCOUNT_EXCEEDS_OUTSTANDING");
  const d1 = s.requestDiscount({
    tenantId: T, actor: accountant, invoiceId: inv.id, kind: "fixed", amountMinor: 5000,
    reason: "r", idempotencyKey: "d1",
  });
  assert.equal(s.rejectDiscount({ tenantId: T, actor: admin, discountId: d1.id, reason: "no proof" }).status, "rejected");
  const d2 = s.requestDiscount({
    tenantId: T, actor: accountant, invoiceId: inv.id, kind: "fixed", amountMinor: 5000,
    reason: "r", idempotencyKey: "d2",
  });
  assert.equal(s.cancelDiscount({ tenantId: T, actor: accountant, discountId: d2.id }).status, "cancelled");
  assert.equal(s.getInvoice({ tenantId: T, actor: admin, invoiceId: inv.id }).outstandingMinor, 120000);
  // Partial payment, then the student leaves: outstanding stays on record.
  const c = await s.recordCollection({
    tenantId: T, actor: accountant, invoiceId: inv.id, method: "cash",
    amountMinor: 20000, reference: "cash-1", idempotencyKey: "c1",
  });
  s.verifyCollection({ tenantId: T, actor: admin, collectionId: c.id });
  const st = s.payerStatement({ tenantId: T, actor: guardian, payerAccountId: "stu-1" });
  assert.equal(st.settledMinor, 20000);
  assert.equal(st.outstandingMinor, 100000);
  assert.equal(code(() => s.voidInvoice({
    tenantId: T, actor: admin, invoiceId: inv.id, reason: "left",
  })), "INVALID_STATE"); // settled money cannot be voided away
});

test("253: guardian sees only own child; statement separates pending from paid", async () => {
  const s = svc(); const plan = planWithClasses(s); const inv = issued(s, { plan });
  await s.recordCollection({
    tenantId: T, actor: accountant, invoiceId: inv.id, method: "cash",
    amountMinor: 120000, reference: "cash-1", idempotencyKey: "c1",
  }); // recorded, NOT verified
  const st = s.payerStatement({ tenantId: T, actor: guardian, payerAccountId: "stu-1" });
  assert.equal(st.pendingMinor, 120000);
  assert.equal(st.settledMinor, 0);
  assert.equal(st.outstandingMinor, 120000);
  assert.equal(st.invoices[0].status, "issued"); // no fake paid
  assert.equal(code(() => s.payerStatement({ tenantId: T, actor: otherGuardian, payerAccountId: "stu-1" })), "NOT_FOUND");
  assert.equal(code(() => s.getInvoice({ tenantId: T, actor: otherGuardian, invoiceId: inv.id })), "NOT_FOUND");
  assert.equal(s.getInvoice({ tenantId: T, actor: guardian, invoiceId: inv.id }).id, inv.id);
  assert.equal(s.listInvoices({ tenantId: T, actor: otherGuardian }).length, 0);
});

test("253: screens bn/en, honest empty, pending labelled not paid, escaped", async () => {
  const s = svc(); const plan = planWithClasses(s); const inv = issued(s, { plan });
  await s.recordCollection({
    tenantId: T, actor: accountant, invoiceId: inv.id, method: "cash",
    amountMinor: 120000, reference: "cash-1", idempotencyKey: "c1",
  });
  const st = s.payerStatement({ tenantId: T, actor: guardian, payerAccountId: "stu-1" });
  const bn = screenForStatement(st, "bn");
  assert.match(bn, /বেতন/); assert.match(bn, /ল্যাব ফি/);
  assert.match(bn, /যাচাই অপেক্ষমাণ \(পরিশোধিত নয়\)/);
  assert.match(bn, /min-height:44px/);
  const en = screenForStatement(st, "en");
  assert.match(en, /Lab fee/); assert.match(en, /Pending verification \(not paid\)/);
  assert.match(screenForFeeBoard([], "bn"), /এখনো কোনো ফি ধার্য হয়নি/);
  assert.match(screenForStatement({ invoices: [] }, "en"), /No fees have been charged yet/);
  assert.equal(formatMinor(120050, "BDT"), "1200.50 BDT");
  const evil = screenForFeeBoard([{ ...st.invoices[0], periodLabel: "<script>x</script>" }], "en");
  assert.ok(!evil.includes("<script>"));
  assert.match(screenForReceipt(null, "bn"), /রসিদ/);
});

test("255: receipt verify — forged number and other payer learn nothing; reversal invalidates", async () => {
  const s = svc(); const plan = planWithClasses(s); const inv = issued(s, { plan });
  const c = await s.recordCollection({
    tenantId: T, actor: accountant, invoiceId: inv.id, method: "cash",
    amountMinor: 120000, reference: "cash-1", idempotencyKey: "c1",
  });
  s.verifyCollection({ tenantId: T, actor: admin, collectionId: c.id });
  const receipt = s.getReceipt({ tenantId: T, actor: guardian, collectionId: c.id });
  assert.equal(receipt.receiptNumber, "RCPT-000001");
  assert.equal(s.verifyReceipt({ tenantId: T, actor: guardian, receiptNumber: "RCPT-000001" }).valid, true);
  assert.equal(code(() => s.verifyReceipt({ tenantId: T, actor: guardian, receiptNumber: "RCPT-999999" })), "NOT_FOUND");
  assert.equal(code(() => s.verifyReceipt({ tenantId: T, actor: otherGuardian, receiptNumber: "RCPT-000001" })), "NOT_FOUND");
  s.reverseCollection({ tenantId: T, actor: admin, collectionId: c.id, reason: "refund", proofRef: "bank-1" });
  const after = s.verifyReceipt({ tenantId: T, actor: guardian, receiptNumber: "RCPT-000001" });
  assert.equal(after.valid, false);
  assert.equal(after.status, "reversed");
});

test("253/255: routes — guardian claim from session only, body claim ignored", async () => {
  const s = svc(); const plan = planWithClasses(s); const inv = issued(s, { plan });
  const routes = createFeesRoutes(s);
  const find = (m, p) => routes.find((r) => r.method === m && r.path === p);
  const ctx = {
    accountId: "g-1", tenantId: T, tenantRole: "member", permissions: ["tenant.fees.read"],
    childAccountIds: ["stu-1"], params: { id: "stu-1" }, query: {}, headers: {},
    body: { childAccountIds: ["stu-2"] },
  };
  const st = await find("GET", "/api/v1/fees/payers/:id/statement").handler(ctx);
  assert.equal(st.body.outstandingMinor, 120000);
  // Same caller without the session claim: body claim does not help.
  const noClaim = { ...ctx, childAccountIds: undefined };
  await assert.rejects(find("GET", "/api/v1/fees/payers/:id/statement").handler(noClaim),
    (e) => e.code === "NOT_FOUND" && e.status === 404);
  const verify = await find("GET", "/api/v1/fees/receipts/:number/verify")
    .handler({ ...ctx, params: { number: "RCPT-000001" } }).catch((e) => e);
  assert.equal(verify.code, "NOT_FOUND"); // nothing settled yet, no receipt exists
  assert.ok(inv.id);
});

test("255: mutation rate cap; mass-assignment on discount rejected", () => {
  const s = svc({ mutationLimitPerMinute: 2 });
  const plan = planWithClasses(s); const inv = issued(s, { plan }); // 3 mutations
  assert.equal(code(() => s.requestDiscount({
    tenantId: T, actor: accountant, invoiceId: inv.id, kind: "fixed", amountMinor: 1,
    reason: "r", idempotencyKey: "d1",
  })), "RATE_LIMITED");
  const s2 = svc(); const p2 = planWithClasses(s2); const i2 = issued(s2, { plan: p2 });
  assert.equal(code(() => s2.requestDiscount({
    tenantId: T, actor: accountant, invoiceId: i2.id, kind: "fixed", amountMinor: 1,
    reason: "r", idempotencyKey: "d1", status: "approved",
  })), "INVALID_FIELD");
});

test("251: migration 0005 keeps honest-paid guards discount-aware", () => {
  const up = readFileSync(new URL("../migrations/0005_fees_discounts_class.sql", import.meta.url), "utf8");
  const down = readFileSync(new URL("../migrations/0005_fees_discounts_class.down.sql", import.meta.url), "utf8");
  assert.match(up, /CREATE TABLE fees_discounts/);
  assert.match(up, /decided_by <> requested_by/);
  assert.match(up, /total_minor - waiver_minor - discount_minor/);
  assert.match(up, /FORCE ROW LEVEL SECURITY/);
  assert.match(down, /DROP TABLE IF EXISTS fees_discounts/);
});
