/**
 * Steps 91-115 coordinator merge regression: wallet ledger +
 * balance over the shared WalletService, billing plans with the
 * platform.billing.plan.manage gate, the unified invoice surface
 * (legacy + new module, one system live, no duplicate routes),
 * the payment adapter with no merchant (honest 503, no attempt),
 * and the app.js binary bodyBytes answer path. Real HTTP over
 * createWiredApp, in-memory; live PostgreSQL, a licensed merchant,
 * a tax/price/ledger provider and real usage counts are NOT
 * proven here (blocked, honestly). Customers 0, revenue 0, pilot 0.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { createWiredApp } from "../wiring.js";
import { createApp } from "../app.js";

const PW = "correct-horse-9";

class Client {
  constructor(base) { this.base = base; this.cookies = new Map(); }
  async req(method, path, { body, headers = {} } = {}) {
    const h = { ...headers };
    if (this.cookies.size) {
      h.cookie = [...this.cookies].map(([k, v]) => `${k}=${v}`).join("; ");
    }
    if (!["GET", "HEAD"].includes(method)) {
      const token = [...this.cookies].find(([k]) => k.endsWith("csrf"))?.[1];
      if (token) h["x-csrf-token"] = token;
    }
    if (body !== undefined) h["content-type"] = "application/json";
    const res = await fetch(`${this.base}${path}`, {
      method, headers: h,
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    for (const sc of res.headers.getSetCookie()) {
      const [pair] = sc.split(";");
      const eq = pair.indexOf("=");
      const name = pair.slice(0, eq).trim();
      const value = pair.slice(eq + 1).trim();
      if (value === "" || /max-age=0/i.test(sc)) this.cookies.delete(name);
      else this.cookies.set(name, value);
    }
    const json = await res.json().catch(() => null);
    return { status: res.status, json, data: json?.data,
      error: json?.error, headers: res.headers };
  }
  get(p, o) { return this.req("GET", p, o); }
  post(p, b = {}, o) { return this.req("POST", p, { body: b, ...o }); }
  patch(p, b = {}, o) { return this.req("PATCH", p, { body: b, ...o }); }
}

async function makeUser(base, handle) {
  const client = new Client(base);
  const reg = await client.post("/api/v1/auth/register", {
    email: `${handle}@example.com`, handle, displayName: handle,
    password: PW, termsAccepted: true, termsVersion: "v1",
    dateOfBirth: "2000-01-15",
  });
  assert.equal(reg.status, 202, JSON.stringify(reg.json));
  const login = await client.post("/api/v1/auth/login", {
    email: `${handle}@example.com`, password: PW,
  });
  assert.equal(login.status, 200, JSON.stringify(login.json));
  return { client, id: login.data.accountId };
}

async function makeGroup(base, slug, kind = "school") {
  const owner = await makeUser(base, `${slug}_owner`);
  const created = await owner.client.post("/api/v1/tenants", {
    slug, kind, displayName: slug,
    idempotencyKey: `tenant-create-${slug}`,
  });
  assert.equal(created.status, 201, JSON.stringify(created.json));
  const tenant = created.data;
  const out = { owner, tenant };
  for (const [key, role] of [["member", "member"], ["viewer", "viewer"]]) {
    out[key] = await makeUser(base, `${slug}_${key}`);
    const invited = await owner.client.post(
      `/api/v1/tenants/${tenant.id}/members`,
      { accountId: out[key].id, role });
    assert.equal(invited.status, 202, JSON.stringify(invited.json));
    const accepted = await out[key].client.post(
      `/api/v1/tenants/invites/${invited.data.id}/accept`, {});
    assert.equal(accepted.status, 201, JSON.stringify(accepted.json));
    const ctx = await out[key].client.post(
      "/api/v1/tenants/context", { tenantId: tenant.id });
    assert.equal(ctx.status, 200, JSON.stringify(ctx.json));
  }
  return out;
}

async function withApp(fn) {
  const app = await createWiredApp({ loadModuleCode: false, rateLimit: false });
  const { port } = await app.start(0);
  try {
    return await fn(app, `http://127.0.0.1:${port}`);
  } finally {
    await app.close();
  }
}

const NEW_ROUTES = [
  ["GET", "/api/v1/wallet/ledger-history", "tenant.wallet.read"],
  ["POST", "/api/v1/wallet/ledger/:id/reverse", "platform.wallet.operate"],
  ["GET", "/api/v1/balance/wallets/:walletId", "tenant.wallet.read"],
  ["GET", "/api/v1/balance/wallets/:walletId/verify", "platform.wallet.operate"],
  ["POST", "/api/v1/balance/wallets/:walletId/snapshot/refresh", "platform.wallet.operate"],
  ["GET", "/api/v1/billing/plans", "authenticated"],
  ["GET", "/api/v1/billing/subscription", "tenant.billing.read"],
  ["POST", "/api/v1/admin/billing/plans", "platform.billing.plan.manage"],
  ["PATCH", "/api/v1/admin/billing/plans/:id", "platform.billing.plan.manage"],
  ["POST", "/api/v1/billing/subscription/change", "tenant.billing.write"],
  ["GET", "/api/v1/billing/invoices", "tenant.billing.read"],
  ["GET", "/api/v1/billing/invoices/:id", "tenant.billing.read"],
  ["POST", "/api/v1/billing/invoices/:id/pay", "tenant.billing.write"],
  ["GET", "/api/v1/billing/invoices/:id/pdf", "tenant.billing.read"],
  ["POST", "/api/v1/payments/checkout", "tenant.payment.write"],
  ["POST", "/api/v1/payments/verify", "tenant.payment.write"],
  ["GET", "/api/v1/payments/attempts/:id", "tenant.payment.read"],
];

test("steps 91-115 merge: route table, gates, no duplicate invoice routes, anon 401",
  async () => {
    await withApp(async (app, base) => {
      const routes = app.router.list();
      for (const [method, path, permission] of NEW_ROUTES) {
        const found = routes.filter(
          (r) => r.method === method && r.path === path);
        assert.equal(found.length, 1,
          `${method} ${path} mounted exactly once, got ${found.length}`);
        assert.equal(found[0].permission, permission,
          `${method} ${path} gate`);
      }
      // No phantom catalog entries: balance is the only newly wired
      // module name and it is a real discovered module.
      const summary = app.registry.summary();
      assert.ok(summary.wired.includes("balance"));
      assert.ok(!summary.wired.includes("wallet-ledger"));
      assert.ok(!summary.wired.includes("billing-plans"));
      assert.ok(!summary.wired.includes("payment-adapter"));
      // Anonymous callers get 401 on every new route.
      for (const [method, path] of NEW_ROUTES) {
        const url = path.replace(/:[a-zA-Z]+/g, "missing-1");
        const res = await fetch(`${base}${url}`, {
          method,
          headers: method === "GET" ? {} : { "content-type": "application/json" },
          body: method === "GET" ? undefined : "{}",
        });
        assert.equal(res.status, 401, `anon ${method} ${url}`);
        await res.text();
      }
      // Honest defaults are visible in the services, not claimed away.
      assert.equal(app.services.billingPlanWiring.paymentAvailable, false);
      assert.equal(app.services.billingPlanWiring.usageConfigured, false);
      assert.equal(app.services.paymentAdapterWiring.providerConfigured, false);
      assert.deepEqual(app.services.invoices106.portsConfigured, {
        priceBook: false, taxEngine: false, ledger: false,
        paymentGateway: false,
      });
    });
  });

test("steps 91-100 merge: shared wallet ledger history + balance, ops gates",
  async () => {
    await withApp(async (app, base) => {
      const { owner, member, viewer, tenant } =
        await makeGroup(base, "merge9115a");
      const ops = await makeUser(base, "merge9115_person");
      app.services.rbac.bootstrapPlatformSuperAdmin(
        ops.id, { reason: "merge regression bootstrap" });
      // Ops joins the tenant as a member so a tenant context can
      // bind (wallet records are tenant-scoped, ops included).
      const invited = await owner.client.post(
        `/api/v1/tenants/${tenant.id}/members`,
        { accountId: ops.id, role: "member" });
      assert.equal(invited.status, 202, JSON.stringify(invited.json));
      await ops.client.post(
        `/api/v1/tenants/invites/${invited.data.id}/accept`, {});
      await ops.client.post("/api/v1/tenants/context",
        { tenantId: tenant.id });

      const opened = await member.client.post(
        "/api/v1/wallet/account", { currency: "BDT" });
      assert.equal(opened.status, 201, JSON.stringify(opened.json));
      const walletId = opened.data.id;
      assert.equal(opened.data.status, "pending_provider",
        "no licensed provider: wallet honestly pending");

      // Own history: honest empty list, nothing fabricated.
      const history = await member.client.get(
        `/api/v1/wallet/ledger-history?walletId=${walletId}`);
      assert.equal(history.status, 200, JSON.stringify(history.json));
      assert.deepEqual(history.data.items, []);
      // Another member's wallet and a missing wallet: same 404.
      const otherHistory = await owner.client.get(
        `/api/v1/wallet/ledger-history?walletId=${walletId}`);
      assert.equal(otherHistory.status, 404);
      const missingHistory = await member.client.get(
        "/api/v1/wallet/ledger-history?walletId=missing-1");
      assert.equal(missingHistory.status, 404);
      assert.equal(otherHistory.error.code, missingHistory.error.code);

      // Own balance via the shared ledger: honest zeros.
      const balance = await member.client.get(
        `/api/v1/balance/wallets/${walletId}`);
      assert.equal(balance.status, 200, JSON.stringify(balance.json));
      const otherBalance = await owner.client.get(
        `/api/v1/balance/wallets/${walletId}`);
      assert.equal(otherBalance.status, 404);

      // Reversal is platform-ops only: member/owner/viewer 403 even
      // claiming ops in the body; ops reaches the module (404 for a
      // transaction that does not exist, nothing invented).
      for (const who of [member, owner, viewer]) {
        const denied = await who.client.post(
          "/api/v1/wallet/ledger/missing-1/reverse",
          { reason: "correction", idempotencyKey: "rev-key-0001",
            role: "platform_admin", permissions: ["wallet:ops"] });
        assert.equal(denied.status, 403, JSON.stringify(denied.json));
      }
      const opsReverse = await ops.client.post(
        "/api/v1/wallet/ledger/missing-1/reverse",
        { reason: "correction", idempotencyKey: "rev-key-0001" });
      assert.equal(opsReverse.status, 404, JSON.stringify(opsReverse.json));

      // Balance verify is ops-only and counts-only; snapshot refresh
      // honestly 503s with no snapshot store bound.
      assert.equal((await member.client.get(
        `/api/v1/balance/wallets/${walletId}/verify`)).status, 403);
      const verify = await ops.client.get(
        `/api/v1/balance/wallets/${walletId}/verify`);
      assert.equal(verify.status, 200, JSON.stringify(verify.json));
      assert.equal((await member.client.post(
        `/api/v1/balance/wallets/${walletId}/snapshot/refresh`, {}))
        .status, 403);
      const refresh = await ops.client.post(
        `/api/v1/balance/wallets/${walletId}/snapshot/refresh`, {});
      assert.equal(refresh.status, 503, JSON.stringify(refresh.json));
    });
  });

test("steps 101-105 merge: plan gate, tenantType truth, honest payment 503",
  async () => {
    await withApp(async (app, base) => {
      const { owner, member } = await makeGroup(base, "merge9115b");
      const shop = await makeGroup(base, "merge9115shop", "shop");
      const ops = await makeUser(base, "merge9115_boss");
      app.services.rbac.bootstrapPlatformSuperAdmin(
        ops.id, { reason: "merge regression bootstrap" });

      const planInput = {
        nameBn: "প্রো", nameEn: "Pro", tenantTypes: ["school"],
        prices: [{ currency: "BDT", interval: "month", amountMinor: 49900 }],
        limits: { seats: 100, storageBytes: 10_000_000,
          apiCallsPerMonth: 50_000 },
        entitlements: [{ key: "dashboard.view",
          roles: ["tenant_owner", "member"] }],
      };
      // Member/owner cannot manage plans, even claiming admin.
      for (const who of [member, owner]) {
        const denied = await who.client.post("/api/v1/admin/billing/plans",
          { ...planInput, role: "platform_admin" });
        assert.equal(denied.status, 403, JSON.stringify(denied.json));
      }
      const created = await ops.client.post(
        "/api/v1/admin/billing/plans", planInput);
      assert.equal(created.status, 201, JSON.stringify(created.json));
      const plan = created.data.plan;
      assert.equal(plan.status, "draft");
      // Draft is hidden from tenants.
      assert.equal((await member.client.get("/api/v1/billing/plans"))
        .data.plans.length, 0);
      const published = await ops.client.patch(
        `/api/v1/admin/billing/plans/${plan.id}`,
        { expectedVersion: plan.version, status: "published" });
      assert.equal(published.status, 200, JSON.stringify(published.json));
      // School tenant sees it; shop tenant does not (tenantType is
      // the tenant record's kind, re-read per request).
      const listed = await member.client.get("/api/v1/billing/plans");
      assert.equal(listed.data.plans.length, 1);
      assert.equal(listed.data.plans[0].id, plan.id);
      assert.equal((await shop.member.client.get("/api/v1/billing/plans"))
        .data.plans.length, 0);

      // No merchant: owner change is an honest 503, no state moves.
      const change = await owner.client.post(
        "/api/v1/billing/subscription/change",
        { planId: plan.id, currency: "BDT", interval: "month",
          idempotencyKey: "change-key-0001" });
      assert.equal(change.status, 503, JSON.stringify(change.json));
      assert.equal(change.error.code, "PAYMENT_UNAVAILABLE");
      const sub = await owner.client.get("/api/v1/billing/subscription");
      assert.equal(sub.status, 200, JSON.stringify(sub.json));
      assert.equal(sub.data.subscription, null);
      // Member cannot even ask.
      assert.equal((await member.client.post(
        "/api/v1/billing/subscription/change",
        { planId: plan.id, currency: "BDT", interval: "month",
          idempotencyKey: "change-key-0002" })).status, 403);
    });
  });

test("steps 106-115 merge: unified invoices, adapter no-merchant 503",
  async () => {
    await withApp(async (app, base) => {
      const { owner, member, viewer } = await makeGroup(base, "merge9115c");

      // One unified list; empty is honest, member-readable as before.
      const list = await member.client.get("/api/v1/billing/invoices");
      assert.equal(list.status, 200, JSON.stringify(list.json));
      assert.deepEqual(list.data.items, []);
      assert.equal((await owner.client.get("/api/v1/billing/invoices"))
        .status, 200);
      // Missing detail/pay/pdf: 404, never a fabricated invoice.
      assert.equal((await member.client.get(
        "/api/v1/billing/invoices/missing-1")).status, 404);
      const payMissing = await owner.client.post(
        "/api/v1/billing/invoices/missing-1/pay",
        { idempotencyKey: "pay-key-0001" });
      assert.equal(payMissing.status, 404, JSON.stringify(payMissing.json));
      assert.equal((await owner.client.get(
        "/api/v1/billing/invoices/missing-1/pdf")).status, 404);
      // PDF is owner/accountant-only in the new module design.
      assert.equal((await member.client.get(
        "/api/v1/billing/invoices/missing-1/pdf")).status, 403);
      // Viewer cannot pay (gate), member cannot be upgraded by body.
      assert.equal((await viewer.client.post(
        "/api/v1/billing/invoices/missing-1/pay",
        { idempotencyKey: "pay-key-0002" })).status, 403);

      // No merchant registered: checkout 503, no attempt created,
      // client-sent amount never becomes truth.
      const checkout = await member.client.post("/api/v1/payments/checkout", {
        invoiceId: "missing-1", providerId: "any-provider",
        idempotencyKey: "checkout-key-0001", amountMinor: 1,
        currency: "BDT",
      });
      assert.equal(checkout.status, 503, JSON.stringify(checkout.json));
      assert.equal(checkout.error.code, "PROVIDER_NOT_CONFIGURED");
      assert.equal(app.services.paymentAdapterWiring.counts().attempts, 0);
      // Card fields are rejected outright, not dropped.
      const card = await member.client.post("/api/v1/payments/checkout", {
        invoiceId: "missing-1", providerId: "any-provider",
        idempotencyKey: "checkout-key-0002", cardNumber: "4242424242424242",
      });
      assert.equal(card.status, 400, JSON.stringify(card.json));
      // Verify/attempt reads of missing attempts: 404, no oracle.
      assert.equal((await member.client.post("/api/v1/payments/verify",
        { attemptId: "missing-1" })).status, 404);
      assert.equal((await member.client.get(
        "/api/v1/payments/attempts/missing-1")).status, 404);
      assert.equal((await viewer.client.post("/api/v1/payments/checkout", {
        invoiceId: "missing-1", providerId: "any-provider",
        idempotencyKey: "checkout-key-0003",
      })).status, 403);
    });
  });

test("app.js binary path: bodyBytes served as PDF, JSON path unchanged",
  async () => {
    const app = await createApp({ loadModuleCode: false, rateLimit: false });
    const pdf = Buffer.from("%PDF-1.4 merge-test", "utf8");
    app.registry.registerModule({
      name: "balance",
      routes: [
        { method: "GET", path: "/api/v1/test/pdf", permission: "public",
          handler: async () => ({ status: 200, bodyBytes: pdf,
            headers: { "content-type": "application/pdf",
              "content-disposition": "attachment; filename=\"inv-1.pdf\"" } }) },
        { method: "GET", path: "/api/v1/test/pdf-evil", permission: "public",
          handler: async () => ({ status: 200, bodyBytes: pdf,
            headers: { "content-type": "application/pdf",
              "content-disposition":
                "attachment; filename=\"x.pdf\"; x-evil: 1" } }) },
        { method: "GET", path: "/api/v1/test/pdf-bad-type",
          permission: "public",
          handler: async () => ({ status: 200, bodyBytes: pdf,
            headers: { "content-type": "text/html" } }) },
        { method: "GET", path: "/api/v1/test/json", permission: "public",
          handler: async () => ({ status: 200, body: { ok: true } }) },
      ],
    });
    const { port } = await app.start(0);
    const base = `http://127.0.0.1:${port}`;
    try {
      const res = await fetch(`${base}/api/v1/test/pdf`);
      assert.equal(res.status, 200);
      assert.equal(res.headers.get("content-type"), "application/pdf");
      assert.equal(res.headers.get("content-disposition"),
        "attachment; filename=\"inv-1.pdf\"");
      assert.equal(res.headers.get("x-content-type-options"), "nosniff");
      assert.equal(res.headers.get("cache-control"), "no-store");
      assert.deepEqual(Buffer.from(await res.arrayBuffer()), pdf);
      const head = await fetch(`${base}/api/v1/test/pdf`,
        { method: "HEAD" });
      assert.equal(head.status, 200);
      assert.equal(head.headers.get("content-length"), String(pdf.length));
      assert.equal(await head.text(), "");
      // Malformed disposition is dropped, bytes still served safely.
      const evil = await fetch(`${base}/api/v1/test/pdf-evil`);
      assert.equal(evil.status, 200);
      assert.equal(evil.headers.get("content-disposition"), null);
      assert.equal(evil.headers.get("x-evil"), null);
      await evil.arrayBuffer();
      // Non-PDF binary claims fail honestly as JSON 500, never HTML.
      const bad = await fetch(`${base}/api/v1/test/pdf-bad-type`);
      assert.equal(bad.status, 500);
      assert.match(bad.headers.get("content-type"), /application\/json/);
      await bad.text();
      // JSON path unchanged: envelope + content type.
      const json = await fetch(`${base}/api/v1/test/json`);
      assert.equal(json.status, 200);
      assert.match(json.headers.get("content-type"), /application\/json/);
      assert.deepEqual((await json.json()).data, { ok: true });
    } finally {
      await app.close();
    }
  });
