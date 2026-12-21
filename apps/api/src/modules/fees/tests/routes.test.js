/**
 * Wave 12 Dev2: fees HTTP routes — dotted gates declared, actor
 * role derived from membership/grants (owner/admin, accountant,
 * payer), payer own-record scoping, four-eyes verification, honest
 * gateway-unconfigured failure. Gate enforcement itself is proven
 * over real HTTP in server/tests/education-wiring.test.js.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { FeesService, createFeesRoutes } from "../index.js";

function setup(over = {}) {
  const svc = new FeesService({ now: () => "2026-12-20T10:00:00.000Z", ...over });
  return { svc, routes: createFeesRoutes(svc) };
}
function handler(routes, method, pattern) {
  const route = routes.find((r) => r.method === method && r.path === pattern);
  assert.ok(route, `${method} ${pattern} exists`);
  return route;
}
const ctx = (over = {}) => ({
  accountId: "owner-1", tenantId: "tenant-1", tenantRole: "owner",
  permissions: ["tenant.fees.read", "tenant.fees.collect", "tenant.fees.manage"],
  params: {}, query: {}, body: {}, headers: {}, ...over,
});
const accountant = (id = "acc-1", over = {}) => ctx({
  accountId: id, tenantRole: "manager",
  permissions: ["tenant.fees.read", "tenant.fees.collect"], ...over,
});
const payer = (id = "student-1", over = {}) => ctx({
  accountId: id, tenantRole: "member", permissions: ["tenant.fees.read"], ...over,
});

async function issuedInvoice(routes, payerId = "student-1") {
  const plan = await handler(routes, "POST", "/api/v1/fees/plans")
    .handler(ctx({ body: {
      name: "December", currency: "BDT",
      items: [{ code: "tuition", label: "Tuition", amountMinor: 50000 }],
      idempotencyKey: "plan-1", tenantId: "victim",
    } }));
  assert.equal(plan.body.tenantId, "tenant-1", "body tenantId ignored");
  const invoice = await handler(routes, "POST", "/api/v1/fees/invoices")
    .handler(accountant("acc-1", { body: {
      payerAccountId: payerId, feePlanId: plan.body.id,
      periodLabel: "2026-12", dueDate: "2026-12-31", idempotencyKey: "inv-1",
      status: "paid",
    } }));
  assert.equal(invoice.body.status, "draft", "body status never trusted");
  await handler(routes, "POST", "/api/v1/fees/invoices/:id/issue")
    .handler(accountant("acc-1", { params: { id: invoice.body.id } }));
  return { planId: plan.body.id, invoiceId: invoice.body.id };
}

test("route table: 29 routes, only fees read/collect/manage gates", () => {
  const { routes } = setup();
  assert.equal(routes.length, 29);
  for (const r of routes) {
    assert.match(r.permission, /^tenant\.fees\.(read|collect|manage)$/,
      `${r.method} ${r.path}`);
  }
});

test("payer reads own invoice/plans only; other payer gets 404", async () => {
  const { routes } = setup();
  const { invoiceId } = await issuedInvoice(routes);
  const own = await handler(routes, "GET", "/api/v1/fees/invoices/:id")
    .handler(payer("student-1", { params: { id: invoiceId } }));
  assert.equal(own.status, 200);
  await assert.rejects(
    handler(routes, "GET", "/api/v1/fees/invoices/:id")
      .handler(payer("student-2", { params: { id: invoiceId } })),
    (err) => err.code === "NOT_FOUND" && err.status === 404);
  const list = await handler(routes, "GET", "/api/v1/fees/invoices")
    .handler(payer("student-2", { query: { payerAccountId: "student-1" } }));
  assert.deepEqual(list.body.invoices, [], "payer list is own-only");
  const plans = await handler(routes, "GET", "/api/v1/fees/plans")
    .handler(payer("student-2"));
  assert.equal(plans.body.plans.length, 1, "plan catalog is readable");
});

test("manual collection settles only on four-eyes verification", async () => {
  const { routes } = setup();
  const { invoiceId } = await issuedInvoice(routes);
  const recorded = await handler(routes, "POST", "/api/v1/fees/invoices/:id/collections")
    .handler(accountant("acc-1", { params: { id: invoiceId }, body: {
      method: "cash", amountMinor: 50000, reference: "cash-1",
      idempotencyKey: "col-1", actor: { role: "owner" },
    } }));
  assert.equal(recorded.body.status, "pending_verification");
  assert.equal(recorded.body.invoice.status, "issued", "recording cash never pays");

  await assert.rejects(
    handler(routes, "POST", "/api/v1/fees/collections/:id/verify")
      .handler(accountant("acc-1", { params: { id: recorded.body.id } })),
    (err) => err.code === "FOUR_EYES_REQUIRED" && err.status === 403);
  const verified = await handler(routes, "POST", "/api/v1/fees/collections/:id/verify")
    .handler(accountant("acc-2", { params: { id: recorded.body.id } }));
  assert.equal(verified.body.status, "settled");
  assert.equal(verified.body.invoice.status, "paid");
  const receipt = await handler(routes, "GET", "/api/v1/fees/collections/:id/receipt")
    .handler(payer("student-1", { params: { id: recorded.body.id } }));
  assert.ok(receipt.body.receiptNumber.startsWith("RCPT-"));
});

test("accountant cannot waive/plan; gateway without verifier creates nothing", async () => {
  const { routes } = setup();
  const { invoiceId } = await issuedInvoice(routes);
  await assert.rejects(
    handler(routes, "POST", "/api/v1/fees/invoices/:id/waiver")
      .handler(accountant("acc-1", { params: { id: invoiceId }, body: {
        amountMinor: 1000, reason: "hardship", idempotencyKey: "w-1",
      } })),
    (err) => err.code === "FORBIDDEN", "waiver is owner/admin (manage gate + service)");
  await assert.rejects(
    handler(routes, "POST", "/api/v1/fees/invoices/:id/collections")
      .handler(accountant("acc-1", { params: { id: invoiceId }, body: {
        method: "gateway", amountMinor: 50000, reference: "gw-1",
        idempotencyKey: "col-gw-1",
      } })),
    (err) => err.code === "PROVIDER_NOT_CONFIGURED" && err.status === 503);
  const collections = await handler(routes, "GET", "/api/v1/fees/collections")
    .handler(accountant("acc-1"));
  assert.deepEqual(collections.body.collections, [], "nothing was created");
  const summary = await handler(routes, "GET", "/api/v1/fees/summary")
    .handler(accountant("acc-1"));
  assert.equal(summary.body.collectedMinor, 0, "pending/unconfigured is not income");
});
