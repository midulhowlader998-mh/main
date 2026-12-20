import { test } from "node:test";
import assert from "node:assert/strict";
import { FeesService } from "../index.js";

const T = "tenant-1";
const admin = { accountId: "admin-1", tenantId: T, role: "admin" };
const admin2 = { accountId: "admin-2", tenantId: T, role: "admin" };
const accountant = { accountId: "acc-1", tenantId: T, role: "accountant" };
const student = { accountId: "stu-1", tenantId: T, role: "student" };
const otherStudent = { accountId: "stu-2", tenantId: T, role: "student" };
const ops = { accountId: "ops-1", tenantId: "elsewhere", role: "viewer", isOps: true };
let clock = "2026-12-20T10:00:00.000Z";
const svc = (opts = {}) => new FeesService({ now: () => clock, ...opts });
const code = (fn) => { try { fn(); } catch (e) { return e.code; } assert.fail("expected throw"); };
const acode = async (p) => { try { await p; } catch (e) { return e.code; } assert.fail("expected throw"); };

function issuedInvoice(s, { total = 100000, dueDate = "2026-12-31", payer = "stu-1" } = {}) {
  const inv = s.createInvoice({
    tenantId: T, actor: accountant, payerAccountId: payer, periodLabel: "2026-12",
    dueDate, currency: "BDT", idempotencyKey: `inv-${Math.random()}`,
    items: [{ code: "tuition", label: "Tuition", amountMinor: total }],
  });
  return s.issueInvoice({ tenantId: T, actor: accountant, invoiceId: inv.id });
}
const collect = (s, inv, amountMinor, extra = {}) => s.recordCollection({
  tenantId: T, actor: accountant, invoiceId: inv.id, method: "cash",
  amountMinor, reference: `cash-${Math.random()}`, idempotencyKey: `col-${Math.random()}`, ...extra,
});

test("plan totals are server-computed; invoice snapshots items; numbers sequential per tenant", () => {
  const s = svc();
  const plan = s.createFeePlan({
    tenantId: T, actor: admin, name: "Class 10 monthly", currency: "BDT", idempotencyKey: "p1",
    items: [
      { code: "tuition", label: "Tuition", amountMinor: 150000 },
      { code: "exam", label: "Exam fee", amountMinor: 50000 },
    ],
  });
  assert.equal(plan.totalMinor, 200000);
  const a = s.createInvoice({ tenantId: T, actor: accountant, payerAccountId: "stu-1", feePlanId: plan.id, periodLabel: "2026-12", dueDate: "2026-12-31", idempotencyKey: "i1" });
  assert.equal(a.status, "draft"); assert.equal(a.invoiceNumber, null); assert.equal(a.totalMinor, 200000);
  const issued = s.issueInvoice({ tenantId: T, actor: accountant, invoiceId: a.id });
  assert.equal(issued.status, "issued"); assert.equal(issued.invoiceNumber, "FEE-000001");
  assert.equal(issued.outstandingMinor, 200000); assert.equal(issued.settledMinor, 0);
  const b = issuedInvoice(s);
  assert.equal(b.invoiceNumber, "FEE-000002");
  // duplicate plan create replays; different payload conflicts
  assert.equal(s.createFeePlan({ tenantId: T, actor: admin, name: "Class 10 monthly", currency: "BDT", idempotencyKey: "p1", items: plan.items.map(({ code, label, amountMinor }) => ({ code, label, amountMinor })) }).duplicate, true);
  assert.equal(code(() => s.createFeePlan({ tenantId: T, actor: admin, name: "Other", currency: "BDT", idempotencyKey: "p1", items: [{ code: "x", label: "X", amountMinor: 1 }] })), "IDEMPOTENCY_CONFLICT");
});

test("NO FAKE PAID: recording cash does not pay; four-eyes verification settles; receipt only then", async () => {
  const s = svc();
  const inv = issuedInvoice(s);
  const c = await collect(s, inv, 100000);
  assert.equal(c.status, "pending_verification");
  assert.equal(c.invoice.status, "issued"); // not paid, not partially_paid
  assert.equal(c.invoice.settledMinor, 0);
  assert.equal(c.invoice.pendingMinor, 100000);
  assert.equal(c.invoice.outstandingMinor, 100000);
  assert.equal(code(() => s.getReceipt({ tenantId: T, actor: admin, collectionId: c.id })), "NOT_SETTLED");
  // recorder cannot verify own collection
  assert.equal(code(() => s.verifyCollection({ tenantId: T, actor: accountant, collectionId: c.id })), "FOUR_EYES_REQUIRED");
  const settled = s.verifyCollection({ tenantId: T, actor: admin, collectionId: c.id });
  assert.equal(settled.status, "settled");
  assert.equal(settled.receiptNumber, "RCPT-000001");
  assert.equal(settled.invoice.status, "paid");
  assert.equal(settled.invoice.settlementBasis, "payment");
  assert.equal(s.getReceipt({ tenantId: T, actor: student, collectionId: c.id }).amountMinor, 100000);
  // summary counts settled only
  const sum = s.collectionSummary({ tenantId: T, actor: admin });
  assert.equal(sum.collectedMinor, 100000); assert.equal(sum.pendingVerificationMinor, 0);
});

test("partial payments, pending blocks over-collection, overpayment rejected, reject frees capacity", async () => {
  const s = svc();
  const inv = issuedInvoice(s);
  const c1 = await collect(s, inv, 40000);
  s.verifyCollection({ tenantId: T, actor: admin, collectionId: c1.id });
  let view = s.getInvoice({ tenantId: T, actor: admin, invoiceId: inv.id });
  assert.equal(view.status, "partially_paid"); assert.equal(view.outstandingMinor, 60000);
  const c2 = await collect(s, inv, 60000);
  assert.equal(await acode(collect(s, inv, 1)), "OVERPAYMENT"); // pending already commits the rest
  s.rejectCollection({ tenantId: T, actor: admin, collectionId: c2.id, reason: "cash not received" });
  view = s.getInvoice({ tenantId: T, actor: admin, invoiceId: inv.id });
  assert.equal(view.status, "partially_paid"); assert.equal(view.pendingMinor, 0);
  const c3 = await collect(s, inv, 60000);
  s.verifyCollection({ tenantId: T, actor: admin2, collectionId: c3.id });
  assert.equal(s.getInvoice({ tenantId: T, actor: admin, invoiceId: inv.id }).status, "paid");
});

test("status mass-assignment is rejected everywhere", async () => {
  const s = svc();
  assert.equal(code(() => s.createInvoice({
    tenantId: T, actor: admin, payerAccountId: "stu-1", periodLabel: "2026-12", dueDate: "2026-12-31",
    currency: "BDT", status: "paid", idempotencyKey: "x1",
    items: [{ code: "t", label: "T", amountMinor: 100 }],
  })), "INVALID_FIELD");
  const inv = issuedInvoice(s);
  assert.equal(await acode(collect(s, inv, 100000, { status: "settled" })), "INVALID_FIELD");
  assert.equal(s.getInvoice({ tenantId: T, actor: admin, invoiceId: inv.id }).status, "issued");
});

test("gateway: no verifier => PROVIDER_NOT_CONFIGURED, nothing created; exact echo settles; mismatch quarantines", async () => {
  const s = svc();
  const inv = issuedInvoice(s);
  assert.equal(await acode(collect(s, inv, 100000, { method: "gateway", reference: "gw-1" })), "PROVIDER_NOT_CONFIGURED");
  assert.equal(s.listCollections({ tenantId: T, actor: admin }).length, 0);
  assert.equal(s.getInvoice({ tenantId: T, actor: admin, invoiceId: inv.id }).status, "issued");

  let claim = { status: "verified", amountMinor: 99999, currency: "BDT", gatewayRef: "g1" }; // wrong amount
  const s2 = svc({ paymentVerifier: async () => claim });
  const inv2 = issuedInvoice(s2);
  const q = await collect(s2, inv2, 100000, { method: "gateway", reference: "gw-2", idempotencyKey: "gwk1" });
  assert.equal(q.status, "quarantined");
  assert.equal(q.invoice.status, "issued"); assert.equal(q.invoice.settledMinor, 0);
  // correct proof on retry with same idempotency key settles the same record
  claim = { status: "verified", amountMinor: 100000, currency: "BDT", gatewayRef: "g1" };
  const settled = await collect(s2, inv2, 100000, { method: "gateway", reference: "gw-2", idempotencyKey: "gwk1" });
  assert.equal(settled.id, q.id); assert.equal(settled.status, "settled");
  assert.equal(settled.invoice.status, "paid");

  // pending claim settles nothing; verifier throw keeps pending + honest error
  const s3 = svc({ paymentVerifier: async () => ({ status: "pending" }) });
  const inv3 = issuedInvoice(s3);
  const p = await collect(s3, inv3, 100000, { method: "gateway", reference: "gw-3" });
  assert.equal(p.status, "pending_verification"); assert.equal(p.invoice.status, "issued");
  const s4 = svc({ paymentVerifier: async () => { throw new Error("gateway down"); } });
  const inv4 = issuedInvoice(s4);
  assert.equal(await acode(collect(s4, inv4, 100000, { method: "gateway", reference: "gw-4" })), "PROVIDER_ERROR");
  assert.equal(s4.listCollections({ tenantId: T, actor: admin })[0].status, "pending_verification");
  assert.equal(s4.collectionSummary({ tenantId: T, actor: admin }).collectedMinor, 0);
});

test("waiver: full waiver is waived not paid; partial + payment discloses basis; limits enforced", async () => {
  const s = svc();
  const inv = issuedInvoice(s);
  assert.equal(code(() => s.applyWaiver({ tenantId: T, actor: accountant, invoiceId: inv.id, amountMinor: 1000, reason: "r", idempotencyKey: "w0" })), "FORBIDDEN");
  assert.equal(code(() => s.applyWaiver({ tenantId: T, actor: admin, invoiceId: inv.id, amountMinor: 100001, reason: "r", idempotencyKey: "w1" })), "WAIVER_EXCEEDS_OUTSTANDING");
  const waived = s.applyWaiver({ tenantId: T, actor: admin, invoiceId: inv.id, amountMinor: 100000, reason: "scholarship", idempotencyKey: "w2" });
  assert.equal(waived.status, "waived"); assert.equal(waived.settlementBasis, "waiver");
  assert.equal(waived.settledMinor, 0);
  assert.equal(s.collectionSummary({ tenantId: T, actor: admin }).collectedMinor, 0);
  assert.equal(s.collectionSummary({ tenantId: T, actor: admin }).waivedMinor, 100000);

  const inv2 = issuedInvoice(s);
  s.applyWaiver({ tenantId: T, actor: admin, invoiceId: inv2.id, amountMinor: 30000, reason: "discount", idempotencyKey: "w3" });
  const c = await collect(s, inv2, 70000);
  const settled = s.verifyCollection({ tenantId: T, actor: admin, collectionId: c.id });
  assert.equal(settled.invoice.status, "paid");
  assert.equal(settled.invoice.settlementBasis, "payment_and_waiver");
  assert.equal(settled.invoice.waiverMinor, 30000); assert.equal(settled.invoice.settledMinor, 70000);
});

test("overdue is derived; late fee only when overdue; reversal un-pays honestly", async () => {
  clock = "2026-12-20T10:00:00.000Z";
  const s = svc();
  const inv = issuedInvoice(s, { dueDate: "2026-12-25" });
  assert.equal(code(() => s.assessLateFee({ tenantId: T, actor: admin, invoiceId: inv.id, amountMinor: 5000, reason: "late", idempotencyKey: "l1" })), "INVALID_STATE");
  clock = "2026-12-26T10:00:00.000Z";
  let view = s.getInvoice({ tenantId: T, actor: admin, invoiceId: inv.id });
  assert.equal(view.status, "issued"); assert.equal(view.effectiveStatus, "overdue"); assert.equal(view.isOverdue, true);
  view = s.assessLateFee({ tenantId: T, actor: accountant, invoiceId: inv.id, amountMinor: 5000, reason: "1 day late", idempotencyKey: "l2" });
  assert.equal(view.totalMinor, 105000); assert.equal(view.outstandingMinor, 105000);
  const c = await collect(s, inv, 105000);
  s.verifyCollection({ tenantId: T, actor: admin, collectionId: c.id });
  assert.equal(s.getInvoice({ tenantId: T, actor: admin, invoiceId: inv.id }).effectiveStatus, "paid");
  assert.equal(code(() => s.reverseCollection({ tenantId: T, actor: admin, collectionId: c.id, reason: "refund" })), "INVALID_INPUT"); // proofRef required
  const rev = s.reverseCollection({ tenantId: T, actor: admin, collectionId: c.id, reason: "refund", proofRef: "bank-ref-9" });
  assert.equal(rev.status, "reversed");
  assert.equal(rev.invoice.effectiveStatus, "overdue"); assert.equal(rev.invoice.settledMinor, 0);
  clock = "2026-12-20T10:00:00.000Z";
});

test("void rules, bulk generation dedupe, tenant + payer isolation, roles", async () => {
  const s = svc();
  const plan = s.createFeePlan({ tenantId: T, actor: admin, name: "Monthly", currency: "BDT", idempotencyKey: "bp", items: [{ code: "t", label: "Tuition", amountMinor: 50000 }] });
  const bulk = s.generateInvoices({ tenantId: T, actor: accountant, feePlanId: plan.id, periodLabel: "2026-12", dueDate: "2026-12-31", payerAccountIds: ["stu-1", "stu-2", "stu-1"] });
  assert.equal(bulk.created.length, 2); assert.equal(bulk.skipped.length, 0);
  const again = s.generateInvoices({ tenantId: T, actor: accountant, feePlanId: plan.id, periodLabel: "2026-12", dueDate: "2026-12-31", payerAccountIds: ["stu-1", "stu-3"] });
  assert.equal(again.created.length, 1); assert.equal(again.skipped.length, 1);
  assert.equal(again.skipped[0].reason, "already_exists");

  const mine = bulk.created[0];
  assert.equal(s.getInvoice({ tenantId: T, actor: student, invoiceId: mine.id }).id, mine.id);
  assert.equal(code(() => s.getInvoice({ tenantId: T, actor: otherStudent, invoiceId: mine.id })), "NOT_FOUND");
  assert.equal(s.listInvoices({ tenantId: T, actor: student }).length, 1);
  const foreign = { accountId: "admin-9", tenantId: "tenant-2", role: "admin" };
  assert.equal(code(() => s.getInvoice({ tenantId: T, actor: foreign, invoiceId: mine.id })), "NOT_FOUND");
  assert.equal(code(() => s.getInvoice({ tenantId: "tenant-2", actor: { ...admin, tenantId: "tenant-2" }, invoiceId: mine.id })), "NOT_FOUND");
  // student/ops cannot collect; ops can read
  assert.equal(await acode(s.recordCollection({ tenantId: T, actor: student, invoiceId: mine.id, method: "cash", amountMinor: 1, reference: "r", idempotencyKey: "sc1" })), "FORBIDDEN");
  assert.equal(s.getInvoice({ tenantId: T, actor: ops, invoiceId: mine.id }).id, mine.id);
  assert.equal(await acode(s.recordCollection({ tenantId: T, actor: ops, invoiceId: mine.id, method: "cash", amountMinor: 1, reference: "r", idempotencyKey: "sc2" })), "FORBIDDEN");

  // void: blocked with pending, allowed after reject, blocked with settled
  const c = await collect(s, mine, 50000);
  assert.equal(code(() => s.voidInvoice({ tenantId: T, actor: admin, invoiceId: mine.id, reason: "mistake" })), "PENDING_COLLECTIONS");
  s.rejectCollection({ tenantId: T, actor: admin, collectionId: c.id, reason: "not received" });
  assert.equal(s.voidInvoice({ tenantId: T, actor: admin, invoiceId: mine.id, reason: "mistake" }).status, "void");
  const inv2 = issuedInvoice(s);
  const c2 = await collect(s, inv2, 1000);
  s.verifyCollection({ tenantId: T, actor: admin, collectionId: c2.id });
  assert.equal(code(() => s.voidInvoice({ tenantId: T, actor: admin, invoiceId: inv2.id, reason: "x" })), "INVALID_STATE");
});

test("kill-switch: flags block new work, reads stay, in-flight verification not stranded by collection flag", async () => {
  const s = svc();
  const inv = issuedInvoice(s);
  const c = await collect(s, inv, 100000);
  assert.equal(code(() => s.setKillSwitch("collection", false, {})), "ACTOR_REQUIRED");
  assert.equal(code(() => s.setKillSwitch("collection", false, { by: "admin-1" })), "REASON_REQUIRED");
  assert.equal(code(() => s.setKillSwitch("nope", false, { by: "a", reason: "r" })), "UNKNOWN_FLAG");
  s.setKillSwitch("collection", false, { by: "admin-1", reason: "audit" });
  assert.equal(await acode(collect(s, inv, 1)), "MODULE_DISABLED");
  // existing pending money can still be verified
  assert.equal(s.verifyCollection({ tenantId: T, actor: admin, collectionId: c.id }).invoice.status, "paid");
  s.setKillSwitch("module", false, { by: "admin-1", reason: "incident" });
  assert.equal(code(() => s.createInvoice({
    tenantId: T, actor: admin, payerAccountId: "stu-1", periodLabel: "2027-01", dueDate: "2027-01-31",
    currency: "BDT", idempotencyKey: "ks1", items: [{ code: "t", label: "T", amountMinor: 100 }],
  })), "MODULE_DISABLED");
  assert.equal(s.getInvoice({ tenantId: T, actor: admin, invoiceId: inv.id }).status, "paid"); // reads stay
  assert.equal(s.killSwitch.snapshot().history.length, 2);
  const sOff = svc({ enabled: false });
  assert.equal(code(() => sOff.createFeePlan({ tenantId: T, actor: admin, name: "X", currency: "BDT", idempotencyKey: "k", items: [{ code: "t", label: "T", amountMinor: 1 }] })), "MODULE_DISABLED");
});

test("validation: floats, bad currency/date, draft collection, deactivated plan, audit log", async () => {
  const s = svc();
  assert.equal(code(() => s.createFeePlan({ tenantId: T, actor: admin, name: "X", currency: "bdt", idempotencyKey: "v1", items: [{ code: "t", label: "T", amountMinor: 100 }] })), "INVALID_CURRENCY");
  assert.equal(code(() => s.createFeePlan({ tenantId: T, actor: admin, name: "X", currency: "BDT", idempotencyKey: "v2", items: [{ code: "t", label: "T", amountMinor: 10.5 }] })), "INVALID_AMOUNT");
  assert.equal(code(() => s.createInvoice({
    tenantId: T, actor: admin, payerAccountId: "stu-1", periodLabel: "2026-12", dueDate: "2026-02-30",
    currency: "BDT", idempotencyKey: "v3", items: [{ code: "t", label: "T", amountMinor: 100 }],
  })), "INVALID_INPUT");
  const draft = s.createInvoice({
    tenantId: T, actor: admin, payerAccountId: "stu-1", periodLabel: "2026-12", dueDate: "2026-12-31",
    currency: "BDT", idempotencyKey: "v4", items: [{ code: "t", label: "T", amountMinor: 100 }],
  });
  assert.equal(await acode(collect(s, draft, 100)), "INVALID_STATE");
  const plan = s.createFeePlan({ tenantId: T, actor: admin, name: "Old", currency: "BDT", idempotencyKey: "v5", items: [{ code: "t", label: "T", amountMinor: 100 }] });
  s.deactivateFeePlan({ tenantId: T, actor: admin, planId: plan.id });
  assert.equal(code(() => s.createInvoice({ tenantId: T, actor: admin, payerAccountId: "stu-1", feePlanId: plan.id, periodLabel: "2027-01", dueDate: "2027-01-31", idempotencyKey: "v6" })), "PLAN_INACTIVE");
  const audit = s.auditLog({ tenantId: T, actor: admin });
  assert.ok(audit.some((a) => a.type === "invoice.created"));
  assert.equal(code(() => s.auditLog({ tenantId: T, actor: accountant })), "FORBIDDEN");
});

test("SEC-17: idempotency scope is tenant+principal+operation, no cross-principal replay/oracle", async () => {
  const s = svc();
  const planInput = (actor, over = {}) => ({
    tenantId: T, actor, name: "Class 10 monthly", currency: "BDT",
    idempotencyKey: "sec17-plan-key",
    items: [{ code: "tuition", label: "Tuition", amountMinor: 100000 }], ...over,
  });
  const mine = s.createFeePlan(planInput(admin));
  // Same key + same payload, different admin: separate plan, no replay.
  const theirs = s.createFeePlan(planInput(admin2));
  assert.notEqual(theirs.id, mine.id);
  assert.equal(theirs.duplicate, undefined);
  // Same key + different payload, different admin: no conflict oracle.
  const admin3 = { accountId: "admin-3", tenantId: T, role: "admin" };
  const other = s.createFeePlan(planInput(admin3, { name: "Other plan" }));
  assert.equal(other.name, "Other plan");
  // Own retry replays; own conflicting reuse conflicts.
  assert.equal(s.createFeePlan(planInput(admin)).id, mine.id);
  assert.equal(code(() => s.createFeePlan(planInput(admin, { name: "Changed" }))), "IDEMPOTENCY_CONFLICT");

  // Invoice principal is the payer: a second staff member retrying
  // the same deterministic key dedupes instead of double-invoicing,
  // while the same key for a different payer is separate (no oracle).
  const invInput = (actor, payerAccountId, over = {}) => ({
    tenantId: T, actor, payerAccountId, periodLabel: "2026-12",
    dueDate: "2026-12-31", currency: "BDT", idempotencyKey: "sec17-invoice-key",
    items: [{ code: "tuition", label: "Tuition", amountMinor: 100000 }], ...over,
  });
  const inv = s.createInvoice(invInput(accountant, "stu-1"));
  const invRetry = s.createInvoice(invInput(admin, "stu-1"));
  assert.equal(invRetry.id, inv.id);
  assert.equal(invRetry.duplicate, true);
  const invOtherPayer = s.createInvoice(invInput(accountant, "stu-2", {
    items: [{ code: "tuition", label: "Tuition", amountMinor: 5000 }],
  }));
  assert.notEqual(invOtherPayer.id, inv.id);
  assert.equal(code(() => s.createInvoice(invInput(admin, "stu-1", {
    items: [{ code: "tuition", label: "Tuition", amountMinor: 1 }],
  }))), "IDEMPOTENCY_CONFLICT");

  // Waiver / collection principal is the invoice resource:
  // cross-staff retries dedupe, money/waiver applied exactly once.
  const issued = s.issueInvoice({ tenantId: T, actor: accountant, invoiceId: inv.id });
  const waiver = { tenantId: T, invoiceId: issued.id, amountMinor: 10000,
    reason: "hardship", idempotencyKey: "sec17-waiver-key" };
  const w1 = s.applyWaiver({ ...waiver, actor: admin });
  const w2 = s.applyWaiver({ ...waiver, actor: admin2 });
  assert.equal(w2.duplicate, true);
  assert.equal(w2.waiverMinor, w1.waiverMinor);
  assert.equal(w2.waiverMinor, 10000, "waiver applied once, not twice");
  assert.equal(code(() => s.applyWaiver({ ...waiver, actor: admin2, amountMinor: 20000 })),
    "IDEMPOTENCY_CONFLICT");

  const colInput = (actor) => ({
    tenantId: T, actor, invoiceId: issued.id, method: "cash",
    amountMinor: 90000, reference: "cash-sec17", idempotencyKey: "sec17-collection-key",
  });
  const c1 = await s.recordCollection(colInput(accountant));
  const c2 = await s.recordCollection(colInput(admin));
  assert.equal(c2.id, c1.id);
  assert.equal(c2.duplicate, true);
  assert.equal(s.listCollections({ tenantId: T, actor: admin }).length, 1,
    "cash recorded once across staff retries");

  // Late fee on an overdue invoice: same resource scope.
  const overdue = issuedInvoice(s, { total: 50000, dueDate: "2026-12-01", payer: "stu-9" });
  const late = { tenantId: T, invoiceId: overdue.id, amountMinor: 1000,
    reason: "late", idempotencyKey: "sec17-late-key" };
  const l1 = s.assessLateFee({ ...late, actor: accountant });
  const l2 = s.assessLateFee({ ...late, actor: admin });
  assert.equal(l2.duplicate, true);
  assert.equal(l2.totalMinor, l1.totalMinor);
  assert.equal(l2.totalMinor, 51000, "late fee assessed once");
});
