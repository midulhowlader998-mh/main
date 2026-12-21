/**
 * Wave 11 Dev1: wallet + billing + payments wired end to end over real
 * HTTP — dotted RBAC gates (tenant self-service vs platform operating
 * powers), tenant-context requirement, honest no-provider defaults,
 * and a full money flow with TEST-DOUBLE adapters injected by the
 * host (never a real provider/gateway; defaults stay unconfigured).
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import {
  createWiredApp, WALLET_ROUTE_PERMISSIONS, BILLING_ROUTE_PERMISSIONS,
  PAYMENTS_ROUTE_PERMISSIONS,
} from "../wiring.js";
import { PERMISSION_BY_CODE } from "../../modules/rbac/index.js";
import { signWebhook } from "../../modules/payments/index.js";

async function withWired(options, fn) {
  const app = await createWiredApp({ loadModuleCode: false, rateLimit: false, ...options });
  const { port } = await app.start(0);
  try {
    return await fn(app, `http://127.0.0.1:${port}`);
  } finally {
    await app.close();
  }
}

class Client {
  constructor(base) { this.base = base; this.cookies = new Map(); }
  async req(method, path, { body, csrf = true, headers = {}, rawBody = undefined } = {}) {
    const h = { ...headers };
    if (this.cookies.size) h.cookie = [...this.cookies].map(([k, v]) => `${k}=${v}`).join("; ");
    if (csrf && !["GET", "HEAD"].includes(method)) {
      const token = [...this.cookies].find(([k]) => k.endsWith("csrf"))?.[1];
      if (token) h["x-csrf-token"] = token;
    }
    if (body !== undefined || rawBody !== undefined) h["content-type"] = "application/json";
    const res = await fetch(`${this.base}${path}`, {
      method, headers: h,
      body: rawBody !== undefined ? rawBody : body === undefined ? undefined : JSON.stringify(body),
    });
    for (const setCookie of res.headers.getSetCookie()) {
      const [pair] = setCookie.split(";");
      const eq = pair.indexOf("=");
      const name = pair.slice(0, eq).trim();
      const value = pair.slice(eq + 1).trim();
      if (value === "" || /max-age=0/i.test(setCookie)) this.cookies.delete(name);
      else this.cookies.set(name, value);
    }
    const json = await res.json().catch(() => null);
    return { status: res.status, json, data: json?.data, error: json?.error };
  }
  get(p, opts) { return this.req("GET", p, opts); }
  post(p, body = {}, opts) { return this.req("POST", p, { body, ...opts }); }
}

const PASSWORD = "correct-horse-9";
async function makeUser(base, handle) {
  const client = new Client(base);
  const registered = await client.post("/api/v1/auth/register", {
    email: `${handle}@example.com`, handle, displayName: handle,
    password: PASSWORD, dateOfBirth: "2000-01-15",
    termsAccepted: true, termsVersion: "v1",
  });
  assert.equal(registered.status, 202, JSON.stringify(registered.json));
  const login = await client.post("/api/v1/auth/login", {
    email: `${handle}@example.com`, password: PASSWORD,
  });
  assert.equal(login.status, 200, JSON.stringify(login.json));
  return { client, accountId: login.data.accountId };
}
async function makeTenantWith(client, slug, members) {
  const created = await client.post("/api/v1/tenants", { slug, kind: "school", displayName: slug, idempotencyKey: `tenant-create-${slug}` });
  assert.equal(created.status, 201, JSON.stringify(created.json));
  for (const [user, role] of members) {
    const added = await client.post(`/api/v1/tenants/${created.data.id}/members`,
      { accountId: user.accountId, role });
    assert.ok([201, 202].includes(added.status), JSON.stringify(added.json));
    if (added.data?.status === "pending") {
      const accepted = await user.client.post(
        `/api/v1/tenants/invites/${added.data.id}/accept`, {});
      assert.ok([200, 201].includes(accepted.status), JSON.stringify(accepted.json));
    }
    assert.equal((await user.client.post("/api/v1/tenants/context",
      { tenantId: created.data.id })).status, 200);
  }
  return created.data;
}

test("honest defaults: no provider/gateway anywhere, gates separate self-service from ops", async () => {
  await withWired({}, async (_app, base) => {
    const anon = new Client(base);
    assert.equal((await anon.get("/api/v1/wallet/balance?walletId=x")).status, 401);
    assert.equal((await anon.get("/api/v1/payments/providers")).status, 401);

    const owner = await makeUser(base, "money_owner");
    const member = await makeUser(base, "money_member");
    const viewer = await makeUser(base, "money_viewer");
    // No tenant context yet: tenant.* money gates deny tenant_required.
    const early = await owner.client.post("/api/v1/wallet/account", { currency: "BDT" });
    assert.equal(early.status, 403);
    assert.equal(early.error.details.reason, "tenant_required");

    const tenant = await makeTenantWith(owner.client, "money-school",
      [[member, "member"], [viewer, "viewer"]]);
    assert.ok(tenant.id);

    // Wallet: opens honestly pending_provider; money cannot move.
    const opened = await owner.client.post("/api/v1/wallet/account", { currency: "BDT" });
    assert.equal(opened.status, 201, JSON.stringify(opened.json));
    assert.equal(opened.data.status, "pending_provider");
    const topup = await owner.client.post("/api/v1/wallet/topups",
      { walletId: opened.data.id, amountMinor: 10000 },
      { headers: { "idempotency-key": "honest-topup-1" } });
    assert.equal(topup.status, 409);
    assert.equal(topup.error.code, "WALLET_NOT_ACTIVE");
    assert.ok(topup.error.message.bn.length > 0);
    // CSRF still guards cookie writes on money routes.
    assert.equal((await owner.client.post("/api/v1/wallet/account",
      { currency: "USD" }, { csrf: false })).status, 403);

    // Viewer reads own records only; cannot write; IDOR is a 404.
    assert.equal((await viewer.client.post("/api/v1/wallet/account", { currency: "BDT" })).status, 403);
    const idor = await viewer.client.get(`/api/v1/wallet/balance?walletId=${opened.data.id}`);
    assert.equal(idor.status, 404);
    assert.equal(idor.error.code, "WALLET_NOT_FOUND");
    assert.equal((await viewer.client.get("/api/v1/billing/invoices")).status, 200);
    assert.equal((await viewer.client.get("/api/v1/payments/providers")).status, 200);

    // Billing: owner sells, member cannot; no gateway = honest 503.
    const price = await owner.client.post("/api/v1/billing/prices", {
      productRef: "course-1", currency: "BDT", amountMinor: 100000, interval: "one_time",
    });
    assert.equal(price.status, 201, JSON.stringify(price.json));
    assert.equal((await member.client.post("/api/v1/billing/prices", {
      productRef: "course-2", currency: "BDT", amountMinor: 1, interval: "one_time",
    })).status, 403, "member lacks tenant.billing.sell");
    const checkout = await member.client.post("/api/v1/billing/checkout-sessions",
      { priceId: price.data.id }, { headers: { "idempotency-key": "honest-checkout-1" } });
    assert.equal(checkout.status, 201, JSON.stringify(checkout.json));
    const intent = await member.client.post("/api/v1/billing/payment-intents",
      { checkoutSessionId: checkout.data.id, gatewayId: "any" },
      { headers: { "idempotency-key": "honest-intent-1" } });
    assert.equal(intent.status, 503);
    assert.equal(intent.error.code, "GATEWAY_UNAVAILABLE");

    // Payments: no provider registered = honest 503, nothing created.
    const payment = await member.client.post("/api/v1/payments", {
      providerId: "any", amountMinor: 50000, currency: "BDT", reference: "order-1",
    }, { headers: { "idempotency-key": "honest-payment-1" } });
    assert.equal(payment.status, 503);
    assert.equal(payment.error.code, "PROVIDER_NOT_CONFIGURED");
    assert.deepEqual((await member.client.get("/api/v1/payments")).data.payments, []);

    // Operating powers are platform-only: even the tenant owner is denied.
    for (const [path, body, permission] of [
      ["/api/v1/wallet/topups/x/confirm", { confirmationRef: "r" }, "platform.wallet.operate"],
      ["/api/v1/wallet/points/earn", { walletId: opened.data.id, points: 10, reason: "x" }, "platform.wallet.points"],
      ["/api/v1/wallet/payouts/x/execute", {}, "platform.wallet.operate"],
      ["/api/v1/billing/refunds", { paymentIntentId: "x", amountMinor: 1, reason: "x" }, "platform.billing.refund"],
      ["/api/v1/payments/x/refunds", { amountMinor: 1 }, "platform.payment.operate"],
    ]) {
      const res = await owner.client.post(path, body,
        { headers: { "idempotency-key": "honest-ops-0001" } });
      assert.equal(res.status, 403, path);
      assert.equal(res.error.details.permission, permission, path);
    }
    assert.equal((await owner.client.get("/api/v1/payments/summary")).status, 403);

    // Webhooks are signature-verified, never session-trusted: unknown
    // gateway/provider fails honestly instead of acking.
    const billingHook = await anon.req("POST", "/api/v1/billing/webhooks/any", {
      rawBody: JSON.stringify({ eventId: "e1" }), headers: { "x-webhook-signature": "bad" },
    });
    assert.equal(billingHook.status, 503);
    assert.equal(billingHook.error.code, "GATEWAY_UNAVAILABLE");
    const paymentsHook = await anon.req("POST", "/api/v1/payments/webhooks/any", {
      rawBody: JSON.stringify({ eventId: "e1" }), headers: { "x-signature": "bad" },
    });
    assert.equal(paymentsHook.status, 503);
    assert.equal(paymentsHook.error.code, "PROVIDER_NOT_CONFIGURED");
  });
});

// ---- test doubles (host-injected; NOT real providers/gateways) ----
const BILLING_SECRET = "test-double-billing-secret";
const PAYMENTS_SECRET = "whsec_test_only_money_secret_0123456789ab"; // test-only, >=32 (SEC-26)
function doubles() {
  let seq = 0;
  const walletProvider = {
    providerId: "test-double-only",
    async openAccount({ ownerAccountId }) {
      seq += 1;
      return { providerRef: `prov-${ownerAccountId}-${seq}`, kycTier: 2 };
    },
    async confirmTopup({ amountMinor, currency }) {
      return { confirmed: true, amountMinor, currency };
    },
    async payout() { seq += 1; return { providerPayoutRef: `prov-payout-${seq}` }; },
  };
  const gateway = {
    gatewayId: "test-gateway",
    async createPayment() { seq += 1; return { gatewayRef: `gw-pay-${seq}` }; },
    async verifyWebhook({ rawBody, signature }) {
      const expected = createHmac("sha256", BILLING_SECRET).update(rawBody).digest("hex");
      if (signature !== expected) throw new Error("bad_signature");
      return JSON.parse(rawBody);
    },
    async refund() { seq += 1; return { gatewayRefundRef: `gw-ref-${seq}` }; },
  };
  const ledgerCalls = [];
  const paymentsAdapter = {
    async createCharge({ amountMinor, currency }) {
      seq += 1;
      return { providerChargeId: `ch_${seq}`, status: "pending", amountMinor, currency };
    },
    async createRefund({ amountMinor, currency }) {
      seq += 1;
      return { providerRefundId: `re_${seq}`, status: "succeeded", amountMinor, currency };
    },
    async getCharge({ providerChargeId }) { return { providerChargeId, status: "pending" }; },
  };
  return {
    walletDeps: {
      provider: walletProvider,
      // Host-bound step-up + verified destination (never body fields).
      actorContext: () => ({
        stepUpVerifiedAt: new Date().toISOString(),
        verifiedPayoutDestinationRefs: ["bank:****1234"],
      }),
    },
    billingDeps: {
      gateways: { "test-gateway": gateway },
      ledger: { async recordPayment(input) { ledgerCalls.push(input); } },
    },
    paymentsDeps: {
      providers: [{
        id: "gw1", adapter: paymentsAdapter,
        webhookSecret: PAYMENTS_SECRET, currencies: ["BDT"],
      }],
    },
    ledgerCalls,
  };
}

test("full money flow: wallet, billing webhook+refund, payments webhook+refund", async () => {
  const deps = doubles();
  await withWired(deps, async (app, base) => {
    const owner = await makeUser(base, "flow_owner");
    const member = await makeUser(base, "flow_member");
    const viewer = await makeUser(base, "flow_viewer");
    await makeTenantWith(owner.client, "flow-school", [[member, "member"], [viewer, "viewer"]]);
    // Owner is also the platform operator (host bootstrap, never routed).
    app.services.rbac.bootstrapPlatformSuperAdmin(owner.accountId,
      { by: "host", reason: "money flow test operator" });

    // --- wallet: open, top up (member cannot confirm, platform can) ---
    const memberWallet = (await member.client.post("/api/v1/wallet/account", { currency: "BDT" })).data;
    const ownerWallet = (await owner.client.post("/api/v1/wallet/account", { currency: "BDT" })).data;
    assert.equal(memberWallet.status, "active");
    const topup = await member.client.post("/api/v1/wallet/topups",
      { walletId: memberWallet.id, amountMinor: 100000 },
      { headers: { "idempotency-key": "flow-topup-0001" } });
    assert.equal(topup.status, 201, JSON.stringify(topup.json));
    assert.equal((await member.client.post(`/api/v1/wallet/topups/${topup.data.id}/confirm`,
      { confirmationRef: "self-confirm" },
      { headers: { "idempotency-key": "flow-confirm-self" } })).status, 403,
    "payer cannot confirm own top-up");
    const confirmed = await owner.client.post(`/api/v1/wallet/topups/${topup.data.id}/confirm`,
      { confirmationRef: "provider-ref-1" },
      { headers: { "idempotency-key": "flow-confirm-0001" } });
    assert.equal(confirmed.status, 200, JSON.stringify(confirmed.json));
    let balance = (await member.client.get(`/api/v1/wallet/balance?walletId=${memberWallet.id}`)).data;
    assert.equal(balance.availableMinor, 100000);

    // Transfer + escrow release + points earn (platform) / spend (member).
    const transfer = await member.client.post("/api/v1/wallet/transfers", {
      fromWalletId: memberWallet.id, toWalletId: ownerWallet.id, amountMinor: 10000,
    }, { headers: { "idempotency-key": "flow-transfer-01" } });
    assert.equal(transfer.status, 201, JSON.stringify(transfer.json));
    const escrow = await member.client.post("/api/v1/wallet/escrow", {
      buyerWalletId: memberWallet.id, sellerWalletId: ownerWallet.id,
      amountMinor: 20000, reference: "order-escrow-1",
    }, { headers: { "idempotency-key": "flow-escrow-0001" } });
    assert.equal(escrow.status, 201, JSON.stringify(escrow.json));
    assert.equal((await member.client.post(`/api/v1/wallet/escrow/${escrow.data.id}/release`, {},
      { headers: { "idempotency-key": "flow-escrow-rel1" } })).status, 200);
    assert.equal((await member.client.post("/api/v1/wallet/points/earn",
      { walletId: memberWallet.id, points: 50, reason: "self" },
      { headers: { "idempotency-key": "flow-points-self" } })).status, 403,
    "member cannot mint own points");
    assert.equal((await owner.client.post("/api/v1/wallet/points/earn",
      { walletId: memberWallet.id, points: 50, reason: "welcome" },
      { headers: { "idempotency-key": "flow-points-0001" } })).status, 200);
    assert.equal((await member.client.post("/api/v1/wallet/points/spend",
      { walletId: memberWallet.id, points: 20, reason: "discount" },
      { headers: { "idempotency-key": "flow-points-spd1" } })).status, 200);
    assert.equal((await member.client.get(`/api/v1/wallet/points?walletId=${memberWallet.id}`)).data.points, 30);

    // Payout: member requests (host step-up), member cannot execute, platform does.
    const payout = await member.client.post("/api/v1/wallet/payouts", {
      walletId: memberWallet.id, amountMinor: 30000, destinationRef: "bank:****1234",
      stepUpVerified: true, destinationOwnershipVerified: true,
    }, { headers: { "idempotency-key": "flow-payout-0001" } });
    assert.equal(payout.status, 201, JSON.stringify(payout.json));
    assert.equal((await member.client.post(`/api/v1/wallet/payouts/${payout.data.id}/execute`, {},
      { headers: { "idempotency-key": "flow-payout-self" } })).status, 403);
    const executed = await owner.client.post(`/api/v1/wallet/payouts/${payout.data.id}/execute`, {},
      { headers: { "idempotency-key": "flow-payout-exec" } });
    assert.equal(executed.status, 200, JSON.stringify(executed.json));
    assert.equal(executed.data.status, "settled");
    balance = (await member.client.get(`/api/v1/wallet/balance?walletId=${memberWallet.id}`)).data;
    assert.equal(balance.availableMinor, 100000 - 10000 - 20000 - 30000);
    // Freeze blocks movement; unfreeze restores.
    assert.equal((await owner.client.post(`/api/v1/wallet/${memberWallet.id}/freeze`,
      { reason: "review", appealPath: "/support" })).status, 200);
    const frozenTransfer = await member.client.post("/api/v1/wallet/transfers", {
      fromWalletId: memberWallet.id, toWalletId: ownerWallet.id, amountMinor: 100,
    }, { headers: { "idempotency-key": "flow-transfer-frz" } });
    assert.equal(frozenTransfer.status, 409);
    assert.equal(frozenTransfer.error.code, "WALLET_FROZEN");
    assert.equal((await owner.client.post(`/api/v1/wallet/${memberWallet.id}/unfreeze`, {})).status, 200);

    // --- billing: sell, buy, signed webhook settles, platform refunds ---
    const price = (await owner.client.post("/api/v1/billing/prices", {
      productRef: "course-flow", currency: "BDT", amountMinor: 50000, interval: "one_time",
    })).data;
    const checkout = (await member.client.post("/api/v1/billing/checkout-sessions",
      { priceId: price.id }, { headers: { "idempotency-key": "flow-checkout-01" } })).data;
    const intent = (await member.client.post("/api/v1/billing/payment-intents",
      { checkoutSessionId: checkout.id, gatewayId: "test-gateway" },
      { headers: { "idempotency-key": "flow-intent-0001" } })).data;
    assert.equal(intent.status, "processing");
    assert.deepEqual((await member.client.get("/api/v1/billing/invoices")).data.items ?? [], [],
      "no invoice before proof of payment");
    const anon = new Client(base);
    const event = {
      eventId: "evt-billing-1", type: "payment.succeeded",
      gatewayRef: intent.gatewayRef, amountMinor: 50000, currency: "BDT",
    };
    const rawBody = JSON.stringify(event);
    const badHook = await anon.req("POST", "/api/v1/billing/webhooks/test-gateway", {
      rawBody, headers: { "x-webhook-signature": "bad" },
    });
    assert.equal(badHook.status, 400);
    assert.equal(badHook.error.code, "WEBHOOK_SIGNATURE_INVALID");
    const hook = await anon.req("POST", "/api/v1/billing/webhooks/test-gateway", {
      rawBody,
      headers: { "x-webhook-signature": createHmac("sha256", BILLING_SECRET).update(rawBody).digest("hex") },
    });
    assert.equal(hook.status, 200, JSON.stringify(hook.json));
    assert.equal(hook.data.status, "processed");
    assert.equal(deps.ledgerCalls.length, 1, "ledger recorded before success");
    const invoices = (await member.client.get("/api/v1/billing/invoices")).data;
    const invoiceList = invoices.items ?? invoices.invoices ?? invoices;
    assert.equal(invoiceList.length, 1);
    assert.equal(invoiceList[0].status, "paid");
    assert.equal((await member.client.post("/api/v1/billing/refunds", {
      paymentIntentId: intent.id, amountMinor: 10000, reason: "self-refund",
    }, { headers: { "idempotency-key": "flow-refund-self" } })).status, 403,
    "buyer cannot refund themselves");
    const refund = await owner.client.post("/api/v1/billing/refunds", {
      paymentIntentId: intent.id, amountMinor: 10000, reason: "partial refund",
    }, { headers: { "idempotency-key": "flow-refund-0001" } });
    assert.equal(refund.status, 201, JSON.stringify(refund.json));
    assert.equal(refund.data.status, "succeeded");

    // --- payments: payer-owned, signed webhook settles, platform refunds ---
    const payment = await member.client.post("/api/v1/payments", {
      providerId: "gw1", amountMinor: 25000, currency: "BDT",
      reference: "order-flow-1", payerId: owner.accountId,
    }, { headers: { "idempotency-key": "flow-payment-001" } });
    assert.equal(payment.status, 201, JSON.stringify(payment.json));
    assert.equal(payment.data.payerId, member.accountId, "body payerId ignored");
    const replay = await member.client.post("/api/v1/payments", {
      providerId: "gw1", amountMinor: 25000, currency: "BDT", reference: "order-flow-1",
    }, { headers: { "idempotency-key": "flow-payment-001" } });
    assert.equal(replay.data.id, payment.data.id);
    assert.equal(replay.data.duplicateDelivery, true);
    assert.equal((await viewer.client.get(`/api/v1/payments/${payment.data.id}`)).status, 404,
      "other payer's payment is invisible");
    assert.deepEqual((await viewer.client.get("/api/v1/payments")).data.payments, []);
    const payEvent = {
      eventId: "evt-payments-1", type: "payment.succeeded", paymentId: payment.data.id,
      providerChargeId: payment.data.providerChargeId, amountMinor: 25000, currency: "BDT",
    };
    const payRaw = JSON.stringify(payEvent);
    const payHook = await anon.req("POST", "/api/v1/payments/webhooks/gw1", {
      rawBody: payRaw,
      headers: {
        "x-signature": signWebhook({
          secret: PAYMENTS_SECRET, rawBody: payRaw,
          timestampSeconds: Math.floor(Date.now() / 1000),
        }),
      },
    });
    assert.equal(payHook.status, 200, JSON.stringify(payHook.json));
    assert.equal(payHook.data.outcome, "settled");
    assert.equal((await member.client.post(`/api/v1/payments/${payment.data.id}/refunds`,
      { amountMinor: 5000 }, { headers: { "idempotency-key": "flow-payref-self" } })).status, 403);
    const payRefund = await owner.client.post(`/api/v1/payments/${payment.data.id}/refunds`,
      { amountMinor: 5000, reason: "partial" },
      { headers: { "idempotency-key": "flow-payref-0001" } });
    assert.equal(payRefund.status, 201, JSON.stringify(payRefund.json));
    assert.equal(payRefund.data.status, "succeeded");
    const summary = await owner.client.get("/api/v1/payments/summary");
    assert.equal(summary.status, 200);
    assert.equal(summary.data.byCurrency.BDT.settledMinor, 25000);
    assert.equal(summary.data.byCurrency.BDT.refundedMinor, 5000);
  });
});

test("route tables: 25+12+9 routes, every dotted gate exists in the catalog", () => {
  const maps = [WALLET_ROUTE_PERMISSIONS, BILLING_ROUTE_PERMISSIONS, PAYMENTS_ROUTE_PERMISSIONS];
  assert.deepEqual(maps.map((m) => Object.keys(m).length), [25, 12, 9]);
  for (const map of maps) {
    for (const [route, permission] of Object.entries(map)) {
      if (permission === "public:signature-verified") continue;
      assert.ok(PERMISSION_BY_CODE.has(permission),
        `${route} -> ${permission} must be catalog-backed, not unknown_permission`);
    }
  }
});

test("SEC-03 default flow: step-up + destination verification, no host hook", async () => {
  // Provider double only — NO walletDeps.actorContext. Step-up comes
  // from the identity session stamp, destinations from the wallet
  // register -> ops-verify flow. This is the default-wiring path the
  // Wave 20 recheck found missing (payout fail-closed but unusable).
  const deps = doubles();
  delete deps.walletDeps.actorContext;
  await withWired(deps, async (app, base) => {
    const owner = await makeUser(base, "sec03_owner");
    const member = await makeUser(base, "sec03_member");
    await makeTenantWith(owner.client, "sec03-school", [[member, "member"]]);
    app.services.rbac.bootstrapPlatformSuperAdmin(owner.accountId,
      { by: "host", reason: "sec03 test operator" });

    const wallet = (await member.client.post("/api/v1/wallet/account",
      { currency: "BDT" })).data;
    const topup = await member.client.post("/api/v1/wallet/topups",
      { walletId: wallet.id, amountMinor: 50000 },
      { headers: { "idempotency-key": "sec03-topup-01" } });
    await owner.client.post(`/api/v1/wallet/topups/${topup.data.id}/confirm`,
      { confirmationRef: "sec03-ref" },
      { headers: { "idempotency-key": "sec03-confirm-1" } });

    // Body self-certification does nothing without a verified destination.
    const spoof = await member.client.post("/api/v1/wallet/payouts", {
      walletId: wallet.id, amountMinor: 10000, destinationRef: "bank:****7777",
      stepUpVerified: true, destinationOwnershipVerified: true,
    }, { headers: { "idempotency-key": "sec03-spoof-01" } });
    assert.equal(spoof.status, 403);
    assert.equal(spoof.error.code, "DESTINATION_NOT_VERIFIED");

    // Step-up: wrong password refused, correct password stamps session.
    assert.equal((await member.client.post("/api/v1/auth/step-up",
      { password: "wrong password!" })).status, 401);
    const stepped = await member.client.post("/api/v1/auth/step-up",
      { password: PASSWORD });
    assert.equal(stepped.status, 200, JSON.stringify(stepped.json));
    assert.equal(stepped.data.method, "password");

    // Register destination -> pending; payout still refused; member
    // cannot verify (platform gate); ops verifies with evidence.
    const dest = await member.client.post("/api/v1/wallet/payout-destinations",
      { destinationRef: "bank:****7777", label: "Main", last4: "7777" });
    assert.equal(dest.status, 201, JSON.stringify(dest.json));
    assert.equal(dest.data.status, "pending_verification");
    const early = await member.client.post("/api/v1/wallet/payouts", {
      walletId: wallet.id, amountMinor: 10000, destinationRef: "bank:****7777",
    }, { headers: { "idempotency-key": "sec03-early-01" } });
    assert.equal(early.status, 403);
    assert.equal(early.error.code, "DESTINATION_NOT_VERIFIED");
    assert.equal((await member.client.post(
      `/api/v1/wallet/payout-destinations/${dest.data.id}/verify`,
      { verificationRef: "self" })).status, 403);
    const verified = await owner.client.post(
      `/api/v1/wallet/payout-destinations/${dest.data.id}/verify`,
      { verificationRef: "name-match-42" });
    assert.equal(verified.status, 200, JSON.stringify(verified.json));
    assert.equal(verified.data.status, "verified");

    // Now the payout requests and settles end to end.
    const payout = await member.client.post("/api/v1/wallet/payouts", {
      walletId: wallet.id, amountMinor: 10000, destinationRef: "bank:****7777",
    }, { headers: { "idempotency-key": "sec03-payout-01" } });
    assert.equal(payout.status, 201, JSON.stringify(payout.json));
    const executed = await owner.client.post(
      `/api/v1/wallet/payouts/${payout.data.id}/execute`, {},
      { headers: { "idempotency-key": "sec03-exec-01" } });
    assert.equal(executed.status, 200, JSON.stringify(executed.json));
    assert.equal(executed.data.status, "settled");
    const balance = (await member.client.get(
      `/api/v1/wallet/balance?walletId=${wallet.id}`)).data;
    assert.equal(balance.availableMinor, 40000);
  });
});
