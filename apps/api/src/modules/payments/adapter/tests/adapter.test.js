// Steps 111-115 payment adapter: counted QA + security probes.
// Fake provider/invoice/ledger ports only — no real gateway, no money.
import { test } from "node:test";
import assert from "node:assert/strict";
import { PaymentAdapterService } from "../service.js";
import { createPaymentAdapterRoutes } from "../routes.js";
import { screenForAttempt, screenForError } from "../screen.js";

const owner = { tenantId: "t1", accountId: "u1", role: "tenant_owner" };
const buyer = { tenantId: "t1", accountId: "u1", role: "buyer" };
const otherPayer = { tenantId: "t1", accountId: "u2", role: "buyer" };
const otherTenant = { tenantId: "t2", accountId: "u1", role: "tenant_owner" };
const admin = { tenantId: "t1", accountId: "admin1", role: "platform_admin" };
const staff = { tenantId: "t1", accountId: "s1", role: "staff" };

function harness({ provider, invoice, ledger = true, markPaid = true, now } = {}) {
  const calls = { checkout: [], fetch: [], ledger: [], markPaid: [] };
  const inv = invoice ?? { id: "inv1", tenantId: "t1", payerId: "u1",
    amountMinor: 50000, currency: "BDT", status: "issued" };
  const svc = new PaymentAdapterService({
    invoicePort: {
      getPayableInvoice: async ({ invoiceId }) => (invoiceId === inv.id ? inv : null),
      ...(markPaid ? { markPaid: async (x) => { calls.markPaid.push(x); inv.status = "paid"; } } : {}),
    },
    ledgerPort: ledger ? { postDoubleEntry: async (x) => { calls.ledger.push(x); } } : null,
    returnUrlOrigins: ["https://app.example"],
    ...(now ? { now } : {}),
  });
  if (provider !== null) {
    svc.registerProvider({ id: "gw", currencies: ["BDT"], adapter: provider ?? {
      createCheckout: async (x) => { calls.checkout.push(x);
        return { providerSessionId: "sess1", status: "requires_action",
                 redirectUrl: "https://pay.example/sess1" }; },
      fetchStatus: async (x) => { calls.fetch.push(x);
        return { providerSessionId: "sess1", status: "succeeded",
                 amountMinor: 50000, currency: "BDT", reference: "inv1" }; },
    }});
  }
  return { svc, calls, inv };
}
const co = (svc, extra = {}) => svc.checkout({ actor: owner, invoiceId: "inv1",
  providerId: "gw", idempotencyKey: "key-0001", ...extra });
const rejects = async (p, code) => assert.rejects(p, (e) => e.code === code);

/* ---- 111/112: config gate, server amount, main flow ---- */
test("no merchant registered: 503 config-gated, no attempt created", async () => {
  const { svc } = harness({ provider: null });
  await rejects(co(svc), "PROVIDER_NOT_CONFIGURED");
  assert.equal(svc.counts().attempts, 0);
});
test("disabled provider and unsupported currency are honest, no attempt", async () => {
  const { svc } = harness();
  svc.setProviderEnabled("gw", false);
  await rejects(co(svc), "PROVIDER_DISABLED");
  svc.setProviderEnabled("gw", true);
  const usd = harness({ invoice: { id: "inv1", tenantId: "t1", payerId: "u1",
    amountMinor: 100, currency: "USD", status: "issued" } });
  await rejects(co(usd.svc), "PROVIDER_CURRENCY_UNSUPPORTED");
  assert.equal(svc.counts().attempts + usd.svc.counts().attempts, 0);
});
test("amount/currency come from invoice; browser amount ignored", async () => {
  const { svc, calls } = harness();
  const { attempt } = await co(svc, { amountMinor: 1, currency: "USD" });
  assert.equal(attempt.amountMinor, 50000);
  assert.equal(attempt.currency, "BDT");
  assert.equal(calls.checkout[0].amountMinor, 50000);
  assert.equal(attempt.status, "awaiting_verification");
});
test("full flow: checkout -> verify exact echo -> ledger+markPaid once -> verified_paid", async () => {
  const { svc, calls, inv } = harness();
  const { attempt } = await co(svc);
  const v = await svc.verify({ actor: buyer, attemptId: attempt.id });
  assert.equal(v.attempt.status, "verified_paid");
  assert.ok(v.attempt.verifiedAt);
  assert.equal(inv.status, "paid");
  assert.equal(calls.ledger.length, 1);
  const [d, c] = calls.ledger[0].entries;
  assert.equal(d.direction, "debit"); assert.equal(c.direction, "credit");
  assert.equal(d.amountMinor, c.amountMinor);
  const again = await svc.verify({ actor: owner, attemptId: attempt.id });
  assert.equal(again.deduplicated, true);
  assert.equal(calls.ledger.length, 1);
  assert.equal(calls.markPaid.length, 1);
});
test("provider succeeded claim at checkout is NOT paid before verify", async () => {
  const { svc, calls } = harness({ provider: {
    createCheckout: async () => ({ providerSessionId: "s1", status: "succeeded" }),
    fetchStatus: async () => ({ providerSessionId: "s1", status: "pending" }),
  }});
  const { attempt } = await co(svc);
  assert.equal(attempt.status, "awaiting_verification");
  const v = await svc.verify({ actor: owner, attemptId: attempt.id });
  assert.equal(v.attempt.status, "awaiting_verification");
  assert.equal(calls.ledger.length, 0);
});

/* ---- 114: edge cases ---- */
test("double submit same key replays; provider called once; conflict on different payload", async () => {
  const { svc, calls } = harness();
  const a = await co(svc);
  const b = await co(svc);
  assert.equal(b.deduplicated, true);
  assert.equal(b.attempt.id, a.attempt.id);
  assert.equal(calls.checkout.length, 1);
  await rejects(svc.checkout({ actor: owner, invoiceId: "invX", providerId: "gw",
    idempotencyKey: "key-0001" }), "IDEMPOTENCY_CONFLICT");
});
test("concurrent same-key checkout calls provider once", async () => {
  const { svc, calls } = harness();
  const [a, b] = await Promise.all([co(svc), co(svc)]);
  assert.equal(a.attempt.id, b.attempt.id);
  assert.equal(calls.checkout.length, 1);
});
test("second checkout (new key) blocked while attempt active; allowed after failure", async () => {
  let status = "failed";
  const { svc } = harness({ provider: {
    createCheckout: async () => ({ providerSessionId: `s-${Math.random()}`, status,
      redirectUrl: "https://pay.example/x" }),
    fetchStatus: async () => ({ status: "failed" }),
  }});
  const a = await co(svc);
  assert.equal(a.attempt.status, "failed");
  status = "requires_action";
  const b = await svc.checkout({ actor: owner, invoiceId: "inv1", providerId: "gw",
    idempotencyKey: "key-0002" });
  assert.notEqual(b.attempt.id, a.attempt.id);
  await rejects(svc.checkout({ actor: owner, invoiceId: "inv1", providerId: "gw",
    idempotencyKey: "key-0003" }), "ACTIVE_ATTEMPT_EXISTS");
});
test("amount/currency/reference mismatch quarantines; later exact echo settles", async () => {
  let obs = { providerSessionId: "sess1", status: "succeeded",
    amountMinor: 49999, currency: "BDT", reference: "inv1" };
  const { svc, calls } = harness({ provider: {
    createCheckout: async () => ({ providerSessionId: "sess1", status: "requires_action",
      redirectUrl: "https://pay.example/sess1" }),
    fetchStatus: async () => obs,
  }});
  const { attempt } = await co(svc);
  let v = await svc.verify({ actor: owner, attemptId: attempt.id });
  assert.equal(v.attempt.status, "quarantined");
  assert.equal(v.attempt.mismatchCategory, "amount");
  assert.equal(calls.ledger.length, 0);
  obs = { ...obs, amountMinor: 50000, currency: "USD" };
  v = await svc.verify({ actor: owner, attemptId: attempt.id });
  assert.equal(v.attempt.mismatchCategory, "currency");
  obs = { ...obs, currency: "BDT", reference: "inv-other" };
  v = await svc.verify({ actor: owner, attemptId: attempt.id });
  assert.equal(v.attempt.mismatchCategory, "reference");
  obs = { ...obs, reference: "inv1" };
  v = await svc.verify({ actor: owner, attemptId: attempt.id });
  assert.equal(v.attempt.status, "verified_paid");
  assert.equal(calls.ledger.length, 1);
});
test("missing echo is pending_verification, never paid; no fetchStatus likewise", async () => {
  const a = harness({ provider: {
    createCheckout: async () => ({ providerSessionId: "s1", status: "requires_action",
      redirectUrl: "https://pay.example/s1" }),
    fetchStatus: async () => ({ status: "succeeded" }),
  }});
  const { attempt } = await co(a.svc);
  assert.equal((await a.svc.verify({ actor: owner, attemptId: attempt.id })).attempt.status,
    "pending_verification");
  const b = harness({ provider: {
    createCheckout: async () => ({ providerSessionId: "s1", status: "requires_action",
      redirectUrl: "https://pay.example/s1" }),
  }});
  const at2 = (await co(b.svc)).attempt;
  const v2 = await b.svc.verify({ actor: owner, attemptId: at2.id });
  assert.equal(v2.attempt.status, "pending_verification");
  assert.equal(v2.attempt.lastErrorCategory, "verify_not_supported");
});
test("success after failure quarantines as contradiction, never auto-settles", async () => {
  let obs = { providerSessionId: "sess1", status: "failed" };
  const { svc, calls } = harness({ provider: {
    createCheckout: async () => ({ providerSessionId: "sess1", status: "requires_action",
      redirectUrl: "https://pay.example/sess1" }),
    fetchStatus: async () => obs,
  }});
  const { attempt } = await co(svc);
  assert.equal((await svc.verify({ actor: owner, attemptId: attempt.id })).attempt.status, "failed");
  obs = { providerSessionId: "sess1", status: "succeeded", amountMinor: 50000,
    currency: "BDT", reference: "inv1" };
  const v = await svc.verify({ actor: owner, attemptId: attempt.id });
  assert.equal(v.attempt.status, "quarantined");
  assert.equal(v.attempt.lastErrorCategory, "contradiction");
  assert.equal(calls.ledger.length, 0);
});
test("provider throw at checkout: provider_error, replay does not re-charge", async () => {
  let n = 0;
  const { svc } = harness({ provider: {
    createCheckout: async () => { n++; throw new Error("down"); },
    fetchStatus: async () => ({ status: "pending" }),
  }});
  await rejects(co(svc), "PROVIDER_UNAVAILABLE");
  const replay = await co(svc);
  assert.equal(replay.attempt.status, "provider_error");
  assert.equal(n, 1);
});
test("lost verify answer: 502 retryable, state honest, retry settles", async () => {
  let failOnce = true;
  const { svc } = harness({ provider: {
    createCheckout: async () => ({ providerSessionId: "sess1", status: "requires_action",
      redirectUrl: "https://pay.example/sess1" }),
    fetchStatus: async () => { if (failOnce) { failOnce = false; throw new Error("lost"); }
      return { providerSessionId: "sess1", status: "succeeded", amountMinor: 50000,
        currency: "BDT", reference: "inv1" }; },
  }});
  const { attempt } = await co(svc);
  await rejects(svc.verify({ actor: owner, attemptId: attempt.id }), "PROVIDER_UNAVAILABLE");
  assert.equal(svc.getAttempt({ actor: owner, attemptId: attempt.id }).status, "pending_verification");
  assert.equal((await svc.verify({ actor: owner, attemptId: attempt.id })).attempt.status, "verified_paid");
});
test("settlement port missing/failing: settlement_pending, retry same key settles", async () => {
  const noLedger = harness({ ledger: false });
  const a1 = (await co(noLedger.svc)).attempt;
  const v1 = await noLedger.svc.verify({ actor: owner, attemptId: a1.id });
  assert.equal(v1.attempt.status, "settlement_pending");
  assert.equal(noLedger.inv.status, "issued");
  let failOnce = true; const keys = [];
  const h = harness();
  h.svc.ledgerPort = { postDoubleEntry: async (x) => { keys.push(x.idempotencyKey);
    if (failOnce) { failOnce = false; throw new Error("db down"); } } };
  const a2 = (await co(h.svc)).attempt;
  await rejects(h.svc.verify({ actor: owner, attemptId: a2.id }), "SETTLEMENT_PENDING");
  assert.equal((await h.svc.verify({ actor: owner, attemptId: a2.id })).attempt.status, "verified_paid");
  assert.equal(keys[0], keys[1]);
});
test("TTL expiry drops redirect but verify still settles exact success", async () => {
  let t = 1_000_000;
  const { svc } = harness({ now: () => t });
  const { attempt } = await co(svc);
  t += 31 * 60 * 1000;
  const got = svc.getAttempt({ actor: owner, attemptId: attempt.id });
  assert.equal(got.attemptExpired, true);
  assert.equal(got.redirectUrl, null);
  assert.equal((await svc.verify({ actor: owner, attemptId: attempt.id })).attempt.status, "verified_paid");
});
test("paid/cancelled invoice cannot checkout; rate limit caps new checkouts", async () => {
  const paid = harness({ invoice: { id: "inv1", tenantId: "t1", payerId: "u1",
    amountMinor: 100, currency: "BDT", status: "paid" } });
  await rejects(co(paid.svc), "INVOICE_ALREADY_PAID");
  const { svc } = harness({ provider: {
    createCheckout: async () => ({ providerSessionId: `s${Math.random()}`, status: "failed" }),
    fetchStatus: async () => ({ status: "failed" }),
  }});
  for (let i = 0; i < 10; i++)
    await svc.checkout({ actor: owner, invoiceId: "inv1", providerId: "gw",
      idempotencyKey: `key-r${i}xx` });
  await rejects(svc.checkout({ actor: owner, invoiceId: "inv1", providerId: "gw",
    idempotencyKey: "key-r99x" }), "RATE_LIMITED");
});

/* ---- 115: security ---- */
test("tenant/payer isolation: other payer/tenant invoice and attempt are not-found", async () => {
  const { svc } = harness();
  await rejects(svc.checkout({ actor: otherPayer, invoiceId: "inv1", providerId: "gw",
    idempotencyKey: "key-0009" }), "INVOICE_NOT_FOUND");
  await rejects(svc.checkout({ actor: otherTenant, invoiceId: "inv1", providerId: "gw",
    idempotencyKey: "key-0009" }), "INVOICE_NOT_FOUND");
  const { attempt } = await co(svc);
  assert.throws(() => svc.getAttempt({ actor: otherPayer, attemptId: attempt.id }),
    (e) => e.code === "ATTEMPT_NOT_FOUND");
  await rejects(svc.verify({ actor: otherTenant, attemptId: attempt.id }), "ATTEMPT_NOT_FOUND");
});
test("roles: staff/admin cannot pay or verify; admin can read", async () => {
  const { svc } = harness();
  await rejects(svc.checkout({ actor: staff, invoiceId: "inv1", providerId: "gw",
    idempotencyKey: "key-0010" }), "FORBIDDEN");
  await rejects(co(svc, { actor: admin }), "FORBIDDEN");
  const { attempt } = await co(svc);
  await rejects(svc.verify({ actor: admin, attemptId: attempt.id }), "FORBIDDEN");
  assert.equal(svc.getAttempt({ actor: admin, attemptId: attempt.id }).id, attempt.id);
});
test("card data refused; secret registration refused and never echoed", async () => {
  const { svc } = harness();
  await rejects(co(svc, { cardNumber: "4242424242424242" }), "CARD_DATA_FORBIDDEN");
  assert.throws(() => svc.registerProvider({ id: "gw2", currencies: ["BDT"],
    apiKey: "should-not-store", adapter: { createCheckout: async () => ({}) } }),
    (e) => e.code === "INVALID_PROVIDER");
  assert.ok(!JSON.stringify(svc.listProviders()).includes("should-not-store"));
  const { attempt } = await co(svc);
  await svc.verify({ actor: owner, attemptId: attempt.id });
  assert.ok(!JSON.stringify(svc.listEvents({ actor: owner, attemptId: attempt.id }))
    .match(/secret|apiKey/i));
});
// Regression (steps 66-115 security recheck P3-2/P3-3): array-hidden
// card/secret fields are refused at module level too, and boundary
// matching lets companyName through while pan/cvv/cardNumber refuse.
test("array-hidden card/secret refused; companyName is not a PAN", async () => {
  const { svc } = harness();
  await rejects(co(svc, { items: [{ cardNumber: "4242424242424242" }] }),
    "CARD_DATA_FORBIDDEN");
  await rejects(co(svc, { items: [[{ pan: "4242424242424242" }]] }),
    "CARD_DATA_FORBIDDEN");
  await rejects(co(svc, { items: [{ cvv: "123" }] }), "CARD_DATA_FORBIDDEN");
  await rejects(co(svc, { items: [{ apiKey: "must-not-pass" }] }),
    "SECRET_DATA_FORBIDDEN");
  await rejects(co(svc, { pan: "4242424242424242" }), "CARD_DATA_FORBIDDEN");
  assert.equal(svc.counts().attempts, 0);
  const { attempt } = await co(svc, { companyName: "Acme Ltd",
    items: [{ companyName: "Acme Ltd", panelId: "p1" }] });
  assert.equal(attempt.amountMinor, 50000);
  await rejects(svc.verify({ actor: owner, attemptId: attempt.id,
    items: [{ cardNumber: "4242424242424242" }] }), "CARD_DATA_FORBIDDEN");
  // Module routes refuse the same shapes before the allowlist.
  const handle = createPaymentAdapterRoutes(svc);
  const bad = await handle({ method: "POST", path: "/api/payments/checkout",
    actor: owner, body: { invoiceId: "inv1", providerId: "gw",
      idempotencyKey: "key-0030",
      items: [{ cardNumber: "4242424242424242" }] } });
  assert.equal(bad.status, 400);
  assert.equal(bad.body.error.code, "CARD_DATA_FORBIDDEN");
});
test("returnUrl allowlist + https; provider http redirect rejected", async () => {
  const { svc } = harness();
  await rejects(co(svc, { returnUrl: "https://evil.example/back" }), "RETURN_URL_NOT_ALLOWED");
  await rejects(co(svc, { returnUrl: "http://app.example/back" }), "RETURN_URL_NOT_ALLOWED");
  const ok = await co(svc, { returnUrl: "https://app.example/back" });
  assert.equal(ok.attempt.status, "awaiting_verification");
  const bad = harness({ provider: {
    createCheckout: async () => ({ providerSessionId: "s1", status: "requires_action",
      redirectUrl: "http://pay.example/s1" }),
    fetchStatus: async () => ({ status: "pending" }),
  }});
  await rejects(co(bad.svc), "PROVIDER_BAD_RESPONSE");
});
test("fake success return is not proof: verify with provider pending stays unpaid", async () => {
  const { svc, calls, inv } = harness({ provider: {
    createCheckout: async () => ({ providerSessionId: "sess1", status: "requires_action",
      redirectUrl: "https://pay.example/sess1" }),
    fetchStatus: async () => ({ providerSessionId: "sess1", status: "pending" }),
  }});
  const { attempt } = await co(svc);
  const v = await svc.verify({ actor: owner, attemptId: attempt.id });
  assert.notEqual(v.attempt.status, "verified_paid");
  assert.equal(inv.status, "issued");
  assert.equal(calls.ledger.length, 0);
});

/* ---- 113: routes + screens ---- */
test("routes: checkout 201/replay 200, verify, get; body actor/amount ignored", async () => {
  const { svc } = harness();
  const handle = createPaymentAdapterRoutes(svc);
  const body = { invoiceId: "inv1", providerId: "gw", idempotencyKey: "key-0020",
    amountMinor: 1, tenantId: "t2", accountId: "u2", role: "platform_admin" };
  const r1 = await handle({ method: "POST", path: "/api/payments/checkout", actor: owner, body });
  assert.equal(r1.status, 201);
  assert.equal(r1.body.attempt.amountMinor, 50000);
  assert.equal(r1.body.screen.state, "redirecting");
  assert.ok(r1.body.screen.labels.bn && r1.body.screen.labels.en);
  const r2 = await handle({ method: "POST", path: "/api/payments/checkout", actor: owner, body });
  assert.equal(r2.status, 200); assert.equal(r2.body.deduplicated, true);
  const id = r1.body.attempt.id;
  const rv = await handle({ method: "POST", path: "/api/payments/verify",
    actor: owner, body: { attemptId: id }, query: { locale: "en" } });
  assert.equal(rv.body.attempt.status, "verified_paid");
  assert.equal(rv.body.screen.state, "success");
  const rg = await handle({ method: "GET", path: `/api/payments/attempts/${id}`, actor: owner });
  assert.equal(rg.status, 200);
  assert.equal((await handle({ method: "GET", path: "/api/payments/checkout", actor: owner })).status, 405);
  assert.equal((await handle({ method: "POST", path: "/api/payments/checkout", body })).status, 401);
});
test("routes: no merchant -> 503 with bn/en messages and not_configured screen", async () => {
  const { svc } = harness({ provider: null });
  const handle = createPaymentAdapterRoutes(svc);
  const r = await handle({ method: "POST", path: "/api/payments/checkout", actor: owner,
    body: { invoiceId: "inv1", providerId: "gw", idempotencyKey: "key-0021" } });
  assert.equal(r.status, 503);
  assert.equal(r.body.error.code, "PROVIDER_NOT_CONFIGURED");
  assert.ok(r.body.error.messages.bn && r.body.error.messages.en);
  assert.equal(r.body.screen.state, "not_configured");
});
test("screens: success only for verified_paid; failure retryable; bn/en both", () => {
  const base = { amountMinor: 50000, currency: "BDT", redirectUrl: null, attemptExpired: false };
  assert.equal(screenForAttempt({ ...base, status: "verified_paid" }).state, "success");
  for (const st of ["awaiting_verification", "pending_verification", "settlement_pending",
                    "provider_error", "quarantined"])
    assert.notEqual(screenForAttempt({ ...base, status: st }).state, "success", st);
  assert.equal(screenForAttempt({ ...base, status: "failed" }).canRetryCheckout, true);
  assert.equal(screenForAttempt(null).state, "pay");
  assert.equal(screenForError("PROVIDER_NOT_CONFIGURED").state, "not_configured");
  const s = screenForAttempt({ ...base, status: "verified_paid" }, "en");
  assert.ok(s.labels.bn.length > 0 && s.labels.en.length > 0 && s.amount.length > 0);
  assert.ok(s.minTouchTargetPx >= 44);
});
