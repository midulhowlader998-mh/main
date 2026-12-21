/**
 * Steps 111-115 payment-adapter wiring: session actor is truth,
 * no merchant => honest config-gated 503 with no attempt created,
 * another payer's invoice/attempt answers 404, staff gets 403,
 * amount comes from the invoice (client amount ignored), card/secret
 * fields are rejected. Real PaymentAdapterService behind the
 * handlers with fake invoice/ledger/provider ports only — no real
 * gateway, no money. Mounting in money-wiring, OpenAPI, the real
 * merchant adapter and live PostgreSQL are the coordinator's steps
 * and are NOT claimed here.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  createPaymentAdapterWiring, sanitizePaymentAdapterBody,
  paymentAdapterWiringHttpError, PAYMENT_ADAPTER_ROUTE_PERMISSIONS,
} from "../wiring-steps-0111-0115.js";

const CHECKOUT = "/api/v1/payments/checkout";
const VERIFY = "/api/v1/payments/verify";
const ATTEMPT = "/api/v1/payments/attempts/:id";

function setup(deps = {}) {
  const calls = { checkout: [], fetch: [], ledger: [], markPaid: [] };
  const inv = { id: "inv1", tenantId: "t1", payerId: "u1",
    amountMinor: 50000, currency: "BDT", status: "issued" };
  const roles = { u1: "owner", u2: "buyer", s1: "staff",
    admin1: "platform_admin" };
  const wiring = createPaymentAdapterWiring({
    invoicePort: {
      getPayableInvoice: async ({ invoiceId }) =>
        (invoiceId === inv.id ? inv : null),
      markPaid: async (x) => { calls.markPaid.push(x); inv.status = "paid"; },
    },
    ledgerPort: { postDoubleEntry: async (x) => { calls.ledger.push(x); } },
    returnUrlOrigins: ["https://app.example"],
    membershipRole: async (_tenantId, accountId) => roles[accountId] ?? null,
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
  const owner = { accountId: "u1", tenantId: "t1" };
  const checkoutBody = { invoiceId: "inv1", providerId: "gw",
    idempotencyKey: "key-0001" };
  const withProvider = () => wiring.registerProvider({
    id: "gw", currencies: ["BDT"], adapter: {
      createCheckout: async (x) => { calls.checkout.push(x);
        return { providerSessionId: "sess1", status: "requires_action",
                 redirectUrl: "https://pay.example/sess1" }; },
      fetchStatus: async (x) => { calls.fetch.push(x);
        return { providerSessionId: "sess1", status: "succeeded",
                 amountMinor: 50000, currency: "BDT", reference: "inv1" }; },
    } });
  return { wiring, route, call, owner, inv, calls, checkoutBody, withProvider };
}

test("route table: 3 unique routes, exact gates, boot guards", () => {
  const { wiring } = setup();
  assert.equal(wiring.routes.length, 3);
  assert.deepEqual(
    wiring.routes.map((r) => [r.method, r.path, r.permission]),
    [
      ["POST", CHECKOUT, "tenant.payment.write"],
      ["POST", VERIFY, "tenant.payment.write"],
      ["GET", ATTEMPT, "tenant.payment.read"],
    ]);
  assert.deepEqual({ ...PAYMENT_ADAPTER_ROUTE_PERMISSIONS }, {
    [`POST ${CHECKOUT}`]: "tenant.payment.write",
    [`POST ${VERIFY}`]: "tenant.payment.write",
    [`GET ${ATTEMPT}`]: "tenant.payment.read",
  });
  assert.ok(wiring.routes.every((r) => typeof r.handler === "function"));
  assert.equal(wiring.providerConfigured, false);
  // Half-configured host fails at boot, never silently degrades.
  assert.throws(() => createPaymentAdapterWiring({}), TypeError);
  assert.throws(() => createPaymentAdapterWiring({ service: {} }), TypeError);
  assert.throws(
    () => createPaymentAdapterWiring({ ...setupDeps(), providers: {} }),
    TypeError);
  function setupDeps() {
    return { invoicePort: { getPayableInvoice: async () => null } };
  }
});

test("no merchant: checkout 503 config-gated, no attempt created", async () => {
  const { wiring, call, owner, checkoutBody } = setup();
  await assert.rejects(
    call("POST", CHECKOUT, { ...owner, body: checkoutBody }),
    (err) => err.status === 503 && err.code === "PROVIDER_NOT_CONFIGURED" &&
      /চালু হয়নি/.test(err.messageBn));
  assert.equal(wiring.counts().attempts, 0);
  assert.equal(wiring.providerConfigured, false);
});

test("other payer's invoice 404, other payer's attempt 404 (no oracle)", async () => {
  const { wiring, call, owner, checkoutBody, withProvider } = setup();
  withProvider();
  // u2 is a buyer in the same tenant but the invoice is u1's.
  await assert.rejects(
    call("POST", CHECKOUT,
      { accountId: "u2", tenantId: "t1", body: checkoutBody }),
    (err) => err.status === 404 && err.code === "INVOICE_NOT_FOUND");
  assert.equal(wiring.counts().attempts, 0);
  // Owner checks out; the other payer cannot see or verify it, and a
  // body claiming to be the owner buys nothing.
  const res = await call("POST", CHECKOUT, { ...owner, body: checkoutBody });
  assert.equal(res.status, 201);
  const attemptId = res.body.attempt.id;
  const stranger = { accountId: "u2", tenantId: "t1",
    body: { attemptId, accountId: "u1", tenantId: "t1", role: "tenant_owner" } };
  await assert.rejects(
    call("GET", ATTEMPT, { ...stranger, params: { id: attemptId } }),
    (err) => err.status === 404 && err.code === "ATTEMPT_NOT_FOUND");
  await assert.rejects(call("POST", VERIFY, stranger),
    (err) => err.status === 404 && err.code === "ATTEMPT_NOT_FOUND");
  // Missing attempt for the owner looks identical.
  await assert.rejects(
    call("GET", ATTEMPT, { ...owner, params: { id: "nope" } }),
    (err) => err.status === 404 && err.code === "ATTEMPT_NOT_FOUND");
});

test("staff 403 on checkout/verify/read; platform_admin read-only", async () => {
  const { call, owner, checkoutBody, withProvider } = setup();
  withProvider();
  const staff = { accountId: "s1", tenantId: "t1" };
  await assert.rejects(
    call("POST", CHECKOUT, { ...staff, body: checkoutBody }),
    (err) => err.status === 403 && err.code === "FORBIDDEN");
  const res = await call("POST", CHECKOUT, { ...owner, body: checkoutBody });
  const attemptId = res.body.attempt.id;
  await assert.rejects(
    call("POST", VERIFY, { ...staff, body: { attemptId } }),
    (err) => err.status === 403 && err.code === "FORBIDDEN");
  await assert.rejects(
    call("GET", ATTEMPT, { ...staff, params: { id: attemptId } }),
    (err) => err.status === 403 && err.code === "FORBIDDEN");
  // Admin may read, never pay or verify for the payer.
  const admin = { accountId: "admin1", tenantId: "t1" };
  const seen = await call("GET", ATTEMPT,
    { ...admin, params: { id: attemptId } });
  assert.equal(seen.status, 200);
  await assert.rejects(
    call("POST", CHECKOUT, { ...admin, body: { ...checkoutBody,
      idempotencyKey: "key-admin" } }),
    (err) => err.status === 403 && err.code === "FORBIDDEN");
  await assert.rejects(
    call("POST", VERIFY, { ...admin, body: { attemptId } }),
    (err) => err.status === 403 && err.code === "FORBIDDEN");
  // No session: 401 before anything else.
  await assert.rejects(
    call("POST", CHECKOUT, { body: checkoutBody }),
    (err) => err.status === 401 && err.code === "UNAUTHENTICATED");
});

test("amount from invoice, client amount ignored; verify settles once", async () => {
  const { call, owner, inv, calls, checkoutBody, withProvider } = setup();
  withProvider();
  const res = await call("POST", CHECKOUT, { ...owner, body: {
    ...checkoutBody, amountMinor: 1, currency: "USD",
    accountId: "u2", payerId: "u2", tenantId: "t9", role: "platform_admin",
  } });
  assert.equal(res.status, 201);
  assert.equal(res.body.attempt.amountMinor, 50000);
  assert.equal(res.body.attempt.currency, "BDT");
  assert.equal(res.body.attempt.status, "awaiting_verification");
  assert.equal(calls.checkout.length, 1);
  assert.equal(calls.checkout[0].amountMinor, 50000);
  // Idempotent replay: same key, provider not called twice.
  const replay = await call("POST", CHECKOUT,
    { ...owner, body: checkoutBody });
  assert.equal(replay.status, 200);
  assert.equal(replay.body.deduplicated, true);
  assert.equal(calls.checkout.length, 1);
  // Server-to-server verify with exact echo settles exactly once.
  const attemptId = res.body.attempt.id;
  const v = await call("POST", VERIFY, { ...owner, body: { attemptId } });
  assert.equal(v.body.attempt.status, "verified_paid");
  assert.equal(inv.status, "paid");
  assert.equal(calls.ledger.length, 1);
  assert.equal(calls.markPaid.length, 1);
  const again = await call("POST", VERIFY, { ...owner, body: { attemptId } });
  assert.equal(again.body.deduplicated, true);
  assert.equal(calls.ledger.length, 1);
});

test("card/secret body fields rejected; registration secret rejected", async () => {
  const { wiring, call, owner, checkoutBody, withProvider } = setup();
  withProvider();
  for (const [extra, code] of [
    [{ cardNumber: "4242424242424242" }, "CARD_DATA_FORBIDDEN"],
    [{ cvv: "123" }, "CARD_DATA_FORBIDDEN"],
    [{ nested: { expiry: "12/30" } }, "CARD_DATA_FORBIDDEN"],
    // Regression (steps 66-115 security recheck P3-2): arrays recurse.
    [{ items: [{ cardNumber: "4242424242424242" }] }, "CARD_DATA_FORBIDDEN"],
    [{ items: [[{ pan: "4242424242424242" }]] }, "CARD_DATA_FORBIDDEN"],
    [{ items: [{ cvv: "123" }] }, "CARD_DATA_FORBIDDEN"],
    [{ items: [{ expiryMonth: 12 }] }, "CARD_DATA_FORBIDDEN"],
    [{ items: [{ apiKey: "must-not-pass" }] }, "SECRET_DATA_FORBIDDEN"],
    [{ pan: "4242424242424242" }, "CARD_DATA_FORBIDDEN"],
    [{ apiKey: "sk-live-must-not-pass" }, "SECRET_DATA_FORBIDDEN"],
    [{ webhookSecret: "whsec-must-not-pass" }, "SECRET_DATA_FORBIDDEN"],
  ]) {
    await assert.rejects(
      call("POST", CHECKOUT, { ...owner, body: { ...checkoutBody, ...extra } }),
      (err) => err.status === 400 && err.code === code &&
        !JSON.stringify(err.details ?? {}).includes("4242"));
  }
  assert.equal(wiring.counts().attempts, 0);
  // Regression (P3-3): boundary matching — companyName contains
  // "pan" only as a substring and must not be refused as card data;
  // companion/panel/secretary are likewise ordinary fields.
  const ok = await call("POST", CHECKOUT, { ...owner, body: {
    ...checkoutBody, companyName: "Acme Ltd", companionId: "c1",
    panelId: "p1", secretaryName: "Rina",
    items: [{ companyName: "Acme Ltd" }],
  } });
  assert.equal(ok.status, 201);
  assert.equal(ok.body.attempt.amountMinor, 50000);
  // Verify refuses array-hidden card fields too.
  await assert.rejects(
    call("POST", VERIFY, { ...owner, body: {
      attemptId: ok.body.attempt.id,
      items: [{ cardNumber: "4242424242424242" }] } }),
    (err) => err.status === 400 && err.code === "CARD_DATA_FORBIDDEN");
  // Host registration with a secret field is refused, not stored.
  assert.throws(
    () => wiring.registerProvider({ id: "gw2", currencies: ["BDT"],
      apiKey: "sk-live-must-not-pass",
      adapter: { createCheckout: async () => ({}) } }),
    (err) => err.code === "INVALID_PROVIDER");
  assert.equal(wiring.service.providerView("gw2"), null);
});

test("helpers: sanitize + error translation units", () => {
  assert.deepEqual(
    sanitizePaymentAdapterBody({ attempt: { status: "verified_paid",
      apiKey: "k", rawPayload: "r", nested: [{ token: "t", keep: 1 }] } }),
    { attempt: { status: "verified_paid", nested: [{ keep: 1 }] } });
  const err = new Error("payment provider is not configured yet");
  err.code = "PROVIDER_NOT_CONFIGURED";
  err.statusCode = 503;
  err.details = { providerId: "gw", amountMinor: 50000,
    apiKey: "must-not-leak" };
  const http = paymentAdapterWiringHttpError(err);
  assert.equal(http.status, 503);
  assert.equal(http.code, "PROVIDER_NOT_CONFIGURED");
  assert.deepEqual(http.details, { providerId: "gw" });
  assert.match(http.messageBn, /চালু হয়নি/);
  // Unknown errors pass through untouched (app layer collapses to 500).
  const boom = new Error("boom");
  assert.equal(paymentAdapterWiringHttpError(boom), boom);
});
