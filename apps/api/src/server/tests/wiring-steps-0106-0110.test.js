/**
 * Steps 106-110 invoice wiring: session actor is truth, owner
 * reads+pays, accountant read-only, platform admin oversight but
 * never pay, member nothing, cross-tenant 404, absent port honest
 * 503, checkout never marks paid — only the host-verified payment
 * event does. Real InvoiceService behind the handlers (no fake
 * success). Mounting (incl. the existing /billing/invoices
 * collision decision), real ports and live PostgreSQL are the
 * coordinator's steps and are NOT claimed here.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  createInvoiceWiring, sanitizeInvoiceBody,
  invoiceWiringHttpError, INVOICE_ROUTE_PERMISSIONS,
} from "../wiring-steps-0106-0110.js";

const ROLES = { "t1|owner1": "owner", "t1|acct1": "accountant",
  "t1|member1": "member", "t2|owner2": "owner" };
function setup(deps = {}) {
  let seq = 0;
  const ledgerPosts = [];
  const wiring = createInvoiceWiring({
    idGen: () => `inv-${++seq}`,
    membershipRole: (t, a) => ROLES[`${t}|${a}`] ?? null,
    isPlatformAdmin: (ctx) => ctx.accountId === "admin1",
    priceBook: { resolve: async ({ ref }) => ref === "plan-pro"
      ? { unitAmountMinor: 50000, currency: "BDT", description: "Pro plan" }
      : null },
    taxEngine: { rateBps: async () => 1500 },
    ledger: { post: async (p) => { ledgerPosts.push(p); return { id: "l1" }; } },
    paymentGateway: { createCheckout: async () =>
      ({ checkoutRef: "co-secret", redirectUrl: "https://pay.example/x" }) },
    ...deps,
  });
  const route = (method, path) => {
    const found = wiring.routes.find(
      (r) => r.method === method && r.path === path);
    assert.ok(found, `route ${method} ${path} exists`);
    return found;
  };
  const call = (method, path, ctx) => route(method, path).handler(
    { params: {}, query: {}, body: {}, headers: {}, ...ctx });
  const owner = { accountId: "owner1", tenantId: "t1" };
  const seedIssued = async () => {
    const draft = await wiring.createDraftFromSubscriptionEvent({
      tenantId: "t1", subscriptionId: "sub1", subscriptionEventId: "evt1",
      lines: [{ ref: "plan-pro", quantity: 1 }],
      billing: { name: "T1", email: "t1@example.com" },
      idempotencyKey: "create-1",
    });
    const issued = await wiring.issueInvoice(draft.invoice.id,
      { tenantId: "t1", idempotencyKey: "issue-1" });
    return issued.invoice;
  };
  return { wiring, route, call, owner, seedIssued, ledgerPosts };
}
const LIST = "/api/v1/billing/invoices";
const DETAIL = "/api/v1/billing/invoices/:id";
const PAY = "/api/v1/billing/invoices/:id/pay";
const PDF = "/api/v1/billing/invoices/:id/pdf";
const rejects = (p, status, code) => assert.rejects(p, (e) =>
  e.status === status && e.code === code && typeof e.messageBn === "string");

test("route table: 4 unique routes, exact gates, boot guards", () => {
  const { wiring } = setup();
  assert.deepEqual(
    wiring.routes.map((r) => [r.method, r.path, r.permission]),
    [["GET", LIST, "tenant.billing.read"],
     ["GET", DETAIL, "tenant.billing.read"],
     ["POST", PAY, "tenant.billing.write"],
     ["GET", PDF, "tenant.billing.read"]]);
  assert.deepEqual({ ...INVOICE_ROUTE_PERMISSIONS }, {
    [`GET ${LIST}`]: "tenant.billing.read",
    [`GET ${DETAIL}`]: "tenant.billing.read",
    [`POST ${PAY}`]: "tenant.billing.write",
    [`GET ${PDF}`]: "tenant.billing.read",
  });
  assert.deepEqual(wiring.portsConfigured, { priceBook: true,
    taxEngine: true, ledger: true, paymentGateway: true });
  // Half-configured host fails at boot, never silently degrades.
  assert.throws(() => createInvoiceWiring({}), TypeError);
  assert.throws(() => setup({ priceBook: {} }), TypeError);
  assert.throws(() => setup({ paymentGateway: {} }), TypeError);
  assert.throws(() => setup({ service: {} }), TypeError);
});

test("owner: list/detail, checkout stays issued, verified event pays", async () => {
  const { wiring, call, owner, seedIssued, ledgerPosts } = setup();
  const inv = await seedIssued();
  assert.equal(inv.number, "INV-000001");
  assert.equal(inv.totalMinor, 57500); // 50000 + 15% tax, server-computed
  const list = await call("GET", LIST, owner);
  assert.equal(list.status, 200);
  assert.equal(list.body.items.length, 1);
  assert.equal(list.body.items[0].billingEmail, undefined);
  const detail = await call("GET", DETAIL,
    { ...owner, params: { id: inv.id },
      body: { tenantId: "t2", role: "platform_admin" } }); // body ignored
  assert.equal(detail.body.invoice.status, "issued");
  const pay = await call("POST", PAY, { ...owner, params: { id: inv.id },
    headers: { "idempotency-key": "pay-1" }, body: { amountMinor: 57500 } });
  assert.equal(pay.status, 200);
  assert.equal(pay.body.invoice.status, "issued"); // checkout is NOT paid
  assert.equal(pay.body.checkout.redirectUrl, "https://pay.example/x");
  assert.equal(JSON.stringify(pay.body).includes("co-secret"), false);
  // Unverified event refused; verified exact event pays.
  await rejects(wiring.recordVerifiedPayment({ tenantId: "t1",
    gatewayEventId: "g1", invoiceId: inv.id, amountMinor: 57500,
    currency: "BDT", gatewayRef: "gw1" }), 400, "PAYMENT_NOT_VERIFIED");
  const paid = await wiring.recordVerifiedPayment({ tenantId: "t1",
    gatewayEventId: "g1", invoiceId: inv.id, amountMinor: 57500,
    currency: "BDT", gatewayRef: "gw1", signatureVerified: true });
  assert.equal(paid.invoice.status, "paid");
  assert.equal(JSON.stringify(paid).includes("gw1"), false);
  assert.ok(ledgerPosts.length >= 2);
  for (const p of ledgerPosts) {
    const d = p.entries.reduce((a, e) => a + e.debitMinor, 0);
    const c = p.entries.reduce((a, e) => a + e.creditMinor, 0);
    assert.equal(d, c);
  }
});

test("roles: accountant read-only, admin no pay, member nothing", async () => {
  const { call, seedIssued } = setup();
  const inv = await seedIssued();
  const acct = { accountId: "acct1", tenantId: "t1" };
  assert.equal((await call("GET", DETAIL,
    { ...acct, params: { id: inv.id } })).status, 200);
  await rejects(call("POST", PAY, { ...acct, params: { id: inv.id },
    headers: { "idempotency-key": "p-acct" } }), 403, "FORBIDDEN");
  const admin = { accountId: "admin1", tenantId: "t1" };
  assert.equal((await call("GET", DETAIL,
    { ...admin, params: { id: inv.id } })).status, 200);
  await rejects(call("POST", PAY, { ...admin, params: { id: inv.id },
    headers: { "idempotency-key": "p-admin" } }), 403, "FORBIDDEN");
  const member = { accountId: "member1", tenantId: "t1" };
  await rejects(call("GET", LIST, member), 403, "FORBIDDEN");
  await rejects(call("GET", DETAIL,
    { ...member, params: { id: inv.id } }), 403, "FORBIDDEN");
});

test("session truth: unauth 401, non-member 403, cross-tenant 404", async () => {
  const { call, seedIssued } = setup();
  const inv = await seedIssued();
  await rejects(call("GET", LIST, {}), 401, "UNAUTHENTICATED");
  await rejects(call("GET", LIST,
    { accountId: "ghost", tenantId: "t1" }), 403, "PERMISSION_DENIED");
  const other = { accountId: "owner2", tenantId: "t2" };
  await rejects(call("GET", DETAIL,
    { ...other, params: { id: inv.id },
      body: { tenantId: "t1", accountId: "owner1", role: "owner" } }),
    404, "INVOICE_NOT_FOUND");
  await rejects(call("GET", PDF,
    { ...other, params: { id: "INV-000001" } }), 404, "INVOICE_NOT_FOUND");
  assert.equal((await call("GET", LIST, other)).body.items.length, 0);
});

test("absent ports: honest 503, no fake invoice/checkout/paid", async () => {
  const noPrice = setup({ priceBook: null, taxEngine: null });
  assert.equal(noPrice.wiring.portsConfigured.priceBook, false);
  await rejects(noPrice.wiring.createDraftFromSubscriptionEvent({
    tenantId: "t1", subscriptionId: "s", subscriptionEventId: "e",
    lines: [{ ref: "plan-pro", quantity: 1 }],
    billing: { name: "T1" }, idempotencyKey: "c1",
  }), 503, "DEPENDENCY_UNAVAILABLE");
  const noGateway = setup({ paymentGateway: null });
  assert.equal(noGateway.wiring.portsConfigured.paymentGateway, false);
  const inv = await noGateway.seedIssued();
  await rejects(noGateway.call("POST", PAY,
    { ...noGateway.owner, params: { id: inv.id },
      headers: { "idempotency-key": "pay-ng" } }),
    503, "GATEWAY_UNAVAILABLE");
  const after = await noGateway.call("GET", DETAIL,
    { ...noGateway.owner, params: { id: inv.id } });
  assert.equal(after.body.invoice.status, "issued"); // unchanged
  const noLedger = setup({ ledger: null });
  const draft = await noLedger.wiring.createDraftFromSubscriptionEvent({
    tenantId: "t1", subscriptionId: "sub1", subscriptionEventId: "evt1",
    lines: [{ ref: "plan-pro", quantity: 1 }],
    billing: { name: "T1" }, idempotencyKey: "create-1" });
  await rejects(noLedger.wiring.issueInvoice(draft.invoice.id,
    { tenantId: "t1", idempotencyKey: "issue-1" }),
    503, "DEPENDENCY_UNAVAILABLE");
});

test("pay guards: amount mismatch, missing idempotency key", async () => {
  const { call, owner, seedIssued } = setup();
  const inv = await seedIssued();
  await rejects(call("POST", PAY, { ...owner, params: { id: inv.id },
    headers: { "idempotency-key": "pay-low" }, body: { amountMinor: 1 } }),
    409, "AMOUNT_MISMATCH");
  await rejects(call("POST", PAY, { ...owner, params: { id: inv.id } }),
    400, "IDEMPOTENCY_KEY_REQUIRED");
  const detail = await call("GET", DETAIL, { ...owner, params: { id: inv.id } });
  assert.equal(detail.body.invoice.status, "issued");
});

test("pdf: real bytes for issued, draft refused 409", async () => {
  const { wiring, call, owner, seedIssued } = setup();
  const inv = await seedIssued();
  const pdf = await call("GET", PDF, { ...owner, params: { id: inv.id } });
  assert.equal(pdf.status, 200);
  assert.equal(pdf.headers["content-type"], "application/pdf");
  assert.equal(new TextDecoder().decode(pdf.bodyBytes.slice(0, 5)), "%PDF-");
  const draft = await wiring.createDraftFromSubscriptionEvent({
    tenantId: "t1", subscriptionId: "sub2", subscriptionEventId: "evt2",
    lines: [{ ref: "plan-pro", quantity: 1 }],
    billing: { name: "T1" }, idempotencyKey: "create-2" });
  await rejects(call("GET", PDF, { ...owner, params: { id: draft.invoice.id } }),
    409, "INVOICE_STATE_INVALID");
});

test("sanitize + error translation strip internals", () => {
  assert.deepEqual(sanitizeInvoiceBody({ id: "i1", gatewayRef: "g",
    nested: [{ checkoutRef: "c", totalMinor: 5 }] }),
    { id: "i1", nested: [{ totalMinor: 5 }] });
  const err = new Error("x");
  err.code = "DEPENDENCY_UNAVAILABLE"; err.statusCode = 503;
  err.details = { dependency: "ledger", secret: "no" };
  const http = invoiceWiringHttpError(err);
  assert.equal(http.status, 503);
  assert.deepEqual(http.details, { dependency: "ledger" });
  assert.ok(http.messageBn.length > 0);
});
