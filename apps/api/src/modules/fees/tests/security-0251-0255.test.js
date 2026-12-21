import { test } from "node:test";
import assert from "node:assert/strict";
import { FeesService, createFeesRoutes } from "../index.js";

// Step 255 security: attacks run directly at service/API level,
// bypassing any screen.
const T = "tenant-1";
const admin = { accountId: "admin-1", tenantId: T, role: "admin" };
const admin2 = { accountId: "admin-2", tenantId: T, role: "admin" };
const accountant = { accountId: "acc-1", tenantId: T, role: "accountant" };
const svc = (opts = {}) => new FeesService({ now: () => "2026-12-20T10:00:00.000Z", ...opts });
const code = (fn) => { try { fn(); } catch (e) { return e.code; } assert.fail("expected throw"); };

function setup(s) {
  const plan = s.createFeePlan({
    tenantId: T, actor: admin, name: "Monthly", currency: "BDT", idempotencyKey: "p1",
    items: [{ code: "tuition", label: "Tuition", labelBn: "বেতন", amountMinor: 100000 }],
  });
  const inv = s.issueInvoice({ tenantId: T, actor: accountant, invoiceId: s.createInvoice({
    tenantId: T, actor: accountant, payerAccountId: "stu-1", feePlanId: plan.id,
    periodLabel: "2026-12", dueDate: "2026-12-31", idempotencyKey: "i1",
  }).id });
  return { plan, inv };
}

test("cross-tenant: invoice, discount, statement, receipt all NOT_FOUND", async () => {
  const s = svc(); const { inv } = setup(s);
  const d = s.requestDiscount({
    tenantId: T, actor: accountant, invoiceId: inv.id, kind: "fixed", amountMinor: 1000,
    reason: "r", idempotencyKey: "d1",
  });
  const foreignAdmin = { accountId: "admin-9", tenantId: "tenant-2", role: "admin" };
  assert.equal(code(() => s.getInvoice({ tenantId: "tenant-2", actor: foreignAdmin, invoiceId: inv.id })), "NOT_FOUND");
  assert.equal(code(() => s.approveDiscount({ tenantId: "tenant-2", actor: foreignAdmin, discountId: d.id })), "NOT_FOUND");
  const foreignStatement = s.payerStatement({ tenantId: "tenant-2", actor: foreignAdmin, payerAccountId: "stu-1" });
  assert.equal(foreignStatement.invoiceCount, 0); // own tenant has no such charges
  assert.equal(foreignStatement.outstandingMinor, 0);
  assert.equal(code(() => s.verifyReceipt({ tenantId: "tenant-2", actor: foreignAdmin, receiptNumber: "RCPT-000001" })), "NOT_FOUND");
  assert.equal(s.listDiscounts({ tenantId: "tenant-2", actor: foreignAdmin }).length, 0);
  // Victim tenant claimed by a foreign actor: still nothing.
  assert.equal(code(() => s.getInvoice({ tenantId: T, actor: foreignAdmin, invoiceId: inv.id })), "NOT_FOUND");
});

test("amount tampering: overpayment, discount beyond outstanding, fake paid fields", async () => {
  const s = svc(); const { inv } = setup(s);
  await assert.rejects(s.recordCollection({
    tenantId: T, actor: accountant, invoiceId: inv.id, method: "cash",
    amountMinor: 100001, reference: "x", idempotencyKey: "c1",
  }), (e) => e.code === "OVERPAYMENT");
  await assert.rejects(s.recordCollection({
    tenantId: T, actor: accountant, invoiceId: inv.id, method: "cash",
    amountMinor: 100000, reference: "x", idempotencyKey: "c2", status: "settled", paid: true,
  }), (e) => e.code === "INVALID_FIELD");
  // Discount approved, then a second discount that no longer fits.
  const d1 = s.requestDiscount({
    tenantId: T, actor: accountant, invoiceId: inv.id, kind: "fixed", amountMinor: 60000,
    reason: "r", idempotencyKey: "d1",
  });
  const d2 = s.requestDiscount({
    tenantId: T, actor: accountant, invoiceId: inv.id, kind: "fixed", amountMinor: 60000,
    reason: "r", idempotencyKey: "d2",
  });
  s.approveDiscount({ tenantId: T, actor: admin, discountId: d1.id });
  assert.equal(code(() => s.approveDiscount({ tenantId: T, actor: admin2, discountId: d2.id })),
    "DISCOUNT_EXCEEDS_OUTSTANDING"); // revalidated at approval time
  assert.equal(s.getInvoice({ tenantId: T, actor: admin, invoiceId: inv.id }).outstandingMinor, 40000);
});

test("self-approval paths closed: discount, waiver basis, collection four-eyes intact", async () => {
  const s = svc(); const { inv } = setup(s);
  const d = s.requestDiscount({
    tenantId: T, actor: admin, invoiceId: inv.id, kind: "fixed", amountMinor: 1000,
    reason: "r", idempotencyKey: "d1",
  });
  assert.equal(code(() => s.approveDiscount({ tenantId: T, actor: admin, discountId: d.id })), "FOUR_EYES_REQUIRED");
  assert.equal(code(() => s.rejectDiscount({ tenantId: T, actor: admin, discountId: d.id, reason: "x" })), "FOUR_EYES_REQUIRED");
  s.approveDiscount({ tenantId: T, actor: admin2, discountId: d.id });
  const c = await s.recordCollection({
    tenantId: T, actor: accountant, invoiceId: inv.id, method: "cash",
    amountMinor: 99000, reference: "x", idempotencyKey: "c1",
  });
  assert.equal(code(() => s.verifyCollection({ tenantId: T, actor: accountant, collectionId: c.id })), "FOUR_EYES_REQUIRED");
  assert.equal(s.getInvoice({ tenantId: T, actor: admin, invoiceId: inv.id }).status, "issued");
});

test("guardian/student financial data: no other-child leak in any view", async () => {
  const s = svc(); const { inv } = setup(s);
  const c = await s.recordCollection({
    tenantId: T, actor: accountant, invoiceId: inv.id, method: "cash",
    amountMinor: 100000, reference: "x", idempotencyKey: "c1",
  });
  s.verifyCollection({ tenantId: T, actor: admin, collectionId: c.id });
  const stranger = { accountId: "g-9", tenantId: T, role: "guardian", childAccountIds: ["stu-2"] };
  const student2 = { accountId: "stu-2", tenantId: T, role: "student" };
  for (const actor of [stranger, student2]) {
    assert.equal(code(() => s.getInvoice({ tenantId: T, actor, invoiceId: inv.id })), "NOT_FOUND");
    assert.equal(code(() => s.getReceipt({ tenantId: T, actor, collectionId: c.id })), "NOT_FOUND");
    assert.equal(code(() => s.payerStatement({ tenantId: T, actor, payerAccountId: "stu-1" })), "NOT_FOUND");
    assert.equal(s.listInvoices({ tenantId: T, actor }).length, 0);
    assert.equal(s.listCollections({ tenantId: T, actor }).length, 0);
    assert.equal(s.listDiscounts({ tenantId: T, actor }).length, 0);
  }
  // Audit carries no idempotency keys and is admin-only.
  assert.equal(code(() => s.auditLog({ tenantId: T, actor: accountant })), "FORBIDDEN");
  const audit = JSON.stringify(s.auditLog({ tenantId: T, actor: admin }));
  assert.ok(!audit.includes("idempotencyKey") && !audit.includes('"d1"'));
});

test("API: role/tenant/status in body ignored; discount routed with write-through wiring", async () => {
  const s = svc(); const { inv } = setup(s);
  const routes = createFeesRoutes(s);
  // Coordinator merge opened discount routes together with the
  // write-through mutating list + discounts collection.
  const discountRoutes = routes.filter((r) => r.path.includes("discount"));
  assert.equal(discountRoutes.length, 6);
  assert.ok(discountRoutes.every((r) =>
    /^tenant\.fees\.(read|collect|manage)$/.test(r.permission)));
  const create = routes.find((r) => r.method === "POST" && r.path === "/api/v1/fees/invoices");
  const out = await create.handler({
    accountId: "acc-1", tenantId: T, tenantRole: "manager",
    permissions: ["tenant.fees.collect"], params: {}, query: {},
    headers: { "idempotency-key": "api-1" },
    body: {
      payerAccountId: "stu-5", periodLabel: "2026-12", dueDate: "2026-12-31",
      currency: "BDT", items: [{ code: "t", label: "T", amountMinor: 500 }],
      role: "admin", tenantId: "tenant-2", status: "paid", isOps: true,
    },
  });
  assert.equal(out.body.tenantId, T);
  assert.equal(out.body.status, "draft"); // body "paid" never honoured
  assert.ok(inv.id);
});
