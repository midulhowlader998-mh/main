/**
 * Wave 12 Dev3: shop + freelance + creator + portfolio + jobs +
 * booking wired end to end over real HTTP — session auth, public
 * redacted catalogs, ownership/party privacy, dotted platform gates
 * (moderation vs money kept separate), body-spoofing attempts
 * (actorId/ownerId/isOps/isAdmin/entitlementRef in the body must
 * never grant anything), and honest money defaults (no verifier =
 * paid gates stay shut, nothing is marked paid/funded on a claim).
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { createWiredApp } from "../wiring.js";
import { MARKETPLACE_ROUTE_PERMISSIONS } from "../marketplace-wiring.js";
import { createShopRoutes } from "../../modules/shop/index.js";
import { createFreelanceRoutes } from "../../modules/freelance/index.js";
import { createCreatorRoutes } from "../../modules/creator/index.js";
import { createPortfolioRoutes } from "../../modules/portfolio/index.js";
import { createJobsRoutes } from "../../modules/jobs/index.js";
import { createBookingRoutes } from "../../modules/booking/index.js";
import { PERMISSION_BY_CODE } from "../../modules/rbac/catalog.js";
import { isValidPermission } from "../permissions.js";

const START = Date.parse("2026-01-01T10:00:00.000Z");

async function withWired(options, fn) {
  let clock = START;
  const app = await createWiredApp({
    loadModuleCode: false, rateLimit: false,
    now: () => new Date(clock),
    ...options,
  });
  const { port } = await app.start(0);
  try {
    return await fn(app, `http://127.0.0.1:${port}`, {
      advanceDays: (d) => { clock += d * 86_400_000; },
      advanceHours: (h) => { clock += h * 3_600_000; },
    });
  } finally {
    await app.close();
  }
}

class Client {
  constructor(base) {
    this.base = base;
    this.cookies = new Map();
  }
  async req(method, path, { body, csrf = true, headers = {} } = {}) {
    const h = { ...headers };
    if (this.cookies.size) {
      h.cookie = [...this.cookies].map(([k, v]) => `${k}=${v}`).join("; ");
    }
    if (csrf && !["GET", "HEAD"].includes(method)) {
      const token = [...this.cookies].find(([k]) => k.endsWith("csrf"))?.[1];
      if (token) h["x-csrf-token"] = token;
    }
    if (body !== undefined) h["content-type"] = "application/json";
    const res = await fetch(`${this.base}${path}`, {
      method, headers: h, body: body === undefined ? undefined : JSON.stringify(body),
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
  patch(p, body = {}, opts) { return this.req("PATCH", p, { body, ...opts }); }
  delete(p, opts) { return this.req("DELETE", p, opts); }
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

function makeOps(app, user) {
  app.services.rbac.bootstrapPlatformSuperAdmin(user.accountId, {
    by: "test-host", reason: "marketplace wiring test operator",
  });
}

test("route tables: 253 routes, every dotted gate exists in the catalog", () => {
  const tables = [
    ...createShopRoutes({}), ...createFreelanceRoutes({}),
    ...createCreatorRoutes({}), ...createPortfolioRoutes({}),
    ...createJobsRoutes({}), ...createBookingRoutes({}),
  ];
  assert.equal(tables.length, 253);
  assert.equal(Object.keys(MARKETPLACE_ROUTE_PERMISSIONS).length, 253);
  const seen = new Set();
  for (const route of tables) {
    const key = `${route.method} ${route.path}`;
    assert.ok(!seen.has(key), `duplicate route ${key}`);
    seen.add(key);
    assert.equal(MARKETPLACE_ROUTE_PERMISSIONS[key], route.permission, key);
    assert.ok(route.path.startsWith("/api/v1/"), route.path);
    assert.ok(isValidPermission(route.permission), `${key} -> ${route.permission}`);
    if (route.permission.includes(".")) {
      assert.ok(PERMISSION_BY_CODE.has(route.permission),
        `${route.permission} exists in the RBAC catalog (not unknown_permission)`);
    }
  }
  // Moderation and money are different gates, on purpose.
  assert.equal(
    MARKETPLACE_ROUTE_PERMISSIONS["POST /api/v1/creator/contents/:id/review"],
    "platform.content.moderate");
  assert.equal(
    MARKETPLACE_ROUTE_PERMISSIONS["POST /api/v1/creator/payouts/:id/confirm-paid"],
    "platform.payment.operate");
  assert.equal(
    MARKETPLACE_ROUTE_PERMISSIONS["POST /api/v1/shop/refunds/:id/process"],
    "platform.billing.refund");
});

test("honest defaults: public catalogs empty, paid gates shut, ops gates deny", async () => {
  await withWired({}, async (_app, base) => {
    const anon = new Client(base);
    for (const [path, check] of [
      ["/api/v1/shop/products", (d) => assert.deepEqual(d.products, [])],
      ["/api/v1/freelance/gigs", (d) => assert.deepEqual(d.gigs, [])],
      ["/api/v1/creator/creators", (d) => assert.equal(d.total, 0)],
      ["/api/v1/creator/contents", (d) => assert.equal(d.total, 0)],
      ["/api/v1/portfolio/public", (d) => assert.equal(d.total, 0)],
      ["/api/v1/jobs/board", (d) => assert.equal(d.total, 0)],
      ["/api/v1/booking/offerings", (d) => assert.deepEqual(d.offerings, [])],
    ]) {
      const res = await anon.get(path);
      assert.equal(res.status, 200, path);
      check(res.data);
    }
    // Personal routes need a session; ops routes deny plain users.
    assert.equal((await anon.get("/api/v1/shop/my-shops")).status, 401);
    assert.equal((await anon.get("/api/v1/jobs/my-applications")).status, 401);
    const user = await makeUser(base, "plain_user");
    for (const [method, path, permission] of [
      ["POST", "/api/v1/shop/shops/x/suspend", "platform.content.moderate"],
      ["POST", "/api/v1/shop/refunds/x/process", "platform.billing.refund"],
      ["POST", "/api/v1/freelance/disputes/x/resolve", "platform.billing.refund"],
      ["POST", "/api/v1/creator/admin/earnings", "platform.payment.operate"],
      ["POST", "/api/v1/creator/payouts/x/approve", "platform.wallet.operate"],
      ["POST", "/api/v1/portfolio/verify", "platform.content.moderate"],
      ["POST", "/api/v1/jobs/employers/x/suspend", "platform.content.moderate"],
      ["GET", "/api/v1/booking/admin/summary", "platform.billing.read"],
    ]) {
      const res = await user.client.req(method, path,
        method === "GET" ? {} : { body: { isOps: true, isAdmin: true } });
      assert.equal(res.status, 403, `${method} ${path}`);
      assert.equal(res.error.details.permission, permission, path);
    }
    // CSRF still guards cookie writes.
    assert.equal((await user.client.post("/api/v1/shop/shops",
      { name: "No Csrf", slug: "no-csrf" }, { csrf: false })).status, 403);
  });
});

test("shop: catalog redaction, checkout, verifier-gated payment, escrow, refund", async () => {
  // No verifyPayment injected: a paid order can never confirm.
  await withWired({}, async (app, base) => {
    const seller = await makeUser(base, "shop_seller");
    const buyer = await makeUser(base, "shop_buyer");
    const stranger = await makeUser(base, "shop_stranger");
    const anon = new Client(base);

    const shop = await seller.client.post("/api/v1/shop/shops", {
      name: "Digital Store", slug: "digital-store",
      ownerId: buyer.accountId, // spoof: ignored, seller owns it
    });
    assert.equal(shop.status, 201, JSON.stringify(shop.json));
    assert.equal(shop.data.ownerId, seller.accountId);
    const shopId = shop.data.id;

    // Physical fields are rejected, not dropped.
    const physical = await seller.client.post(`/api/v1/shop/shops/${shopId}/products`, {
      title: "Chair", kind: "ebook", assetRef: "f1", priceMinor: 100,
      currency: "BDT", shippingMinor: 50,
    });
    assert.equal(physical.status, 400);
    assert.equal(physical.error.code, "PHYSICAL_GOODS_FORBIDDEN");

    const product = await seller.client.post(`/api/v1/shop/shops/${shopId}/products`, {
      title: "Ebook Pro", kind: "ebook", deliveryType: "download",
      assetRef: "file_secret_1", priceMinor: 50000, currency: "BDT",
    });
    assert.equal(product.status, 201, JSON.stringify(product.json));
    const productId = product.data.id;
    // Draft does not leak publicly.
    assert.equal((await anon.get(`/api/v1/shop/products/${productId}`)).status, 404);
    assert.equal((await buyer.client.post(
      `/api/v1/shop/products/${productId}/publish`, {})).status, 403,
      "only the shop owner publishes");
    assert.equal((await seller.client.post(
      `/api/v1/shop/products/${productId}/publish`, {})).status, 200);

    const pub = await anon.get(`/api/v1/shop/products/${productId}`);
    assert.equal(pub.status, 200);
    assert.equal(pub.data.assetRef, undefined, "asset is the goods: never public");
    assert.equal(pub.data.sellerId, undefined);
    const pubShop = await anon.get(`/api/v1/shop/shops/${shopId}`);
    assert.equal(pubShop.data.ownerId, undefined);

    // Self-purchase and spoofed buyer are both refused/ignored.
    assert.equal((await seller.client.post("/api/v1/shop/checkouts", {
      idempotencyKey: "self-buy-0001", items: [{ productId, qty: 1 }],
    })).error.code, "SELF_PURCHASE_FORBIDDEN");
    const checkout = await buyer.client.post("/api/v1/shop/checkouts", {
      idempotencyKey: "checkout-0001", buyerId: seller.accountId,
      items: [{ productId, qty: 1 }],
    });
    assert.equal(checkout.status, 201, JSON.stringify(checkout.json));
    assert.equal(checkout.data.buyerId, buyer.accountId, "body buyerId ignored");
    assert.equal(checkout.data.items[0].assetRef, undefined,
      "no asset before payment");
    const orderId = checkout.data.id;
    const replay = await buyer.client.post("/api/v1/shop/checkouts", {
      idempotencyKey: "checkout-0001", items: [{ productId, qty: 1 }],
    });
    assert.equal(replay.data.id, orderId, "idempotent replay");

    // Stranger cannot read the order; seller sees no paymentRef.
    assert.equal((await stranger.client.get(`/api/v1/shop/orders/${orderId}`)).status, 403);
    const sellerView = await seller.client.get(`/api/v1/shop/orders/${orderId}`);
    assert.equal(sellerView.data.paymentRef, undefined);

    // Paid gate stays shut without a host verifier — even with a
    // plausible paymentRef and isOps in the body.
    const claim = await buyer.client.post(
      `/api/v1/shop/orders/${orderId}/confirm-payment`, {
        paymentRef: "pay_claim_1", amountMinor: 50000, currency: "BDT",
        isOps: true, paid: true,
      });
    assert.equal(claim.status, 503);
    assert.equal(claim.error.code, "PAYMENT_VERIFIER_NOT_CONFIGURED");
    assert.equal((await buyer.client.get(`/api/v1/shop/orders/${orderId}`))
      .data.status, "pending_payment");
    assert.deepEqual(
      (await buyer.client.get("/api/v1/shop/my-entitlements")).data.entitlements, []);

    // Free product: buyer confirms with no verifier, delivery grants.
    const free = await seller.client.post(`/api/v1/shop/shops/${shopId}/products`, {
      title: "Free Sample", kind: "document", deliveryType: "download",
      assetRef: "file_free_1", priceMinor: 0, currency: "BDT",
    });
    await seller.client.post(`/api/v1/shop/products/${free.data.id}/publish`, {});
    const freeOrder = await buyer.client.post("/api/v1/shop/checkouts", {
      idempotencyKey: "checkout-free1", items: [{ productId: free.data.id, qty: 1 }],
    });
    const freePaid = await buyer.client.post(
      `/api/v1/shop/orders/${freeOrder.data.id}/confirm-payment`,
      { amountMinor: 0, currency: "BDT" });
    assert.equal(freePaid.status, 200, JSON.stringify(freePaid.json));
    assert.equal(freePaid.data.deliveries[0].assetRef, "file_free_1");
    const confirmed = await buyer.client.post(
      `/api/v1/shop/orders/${freeOrder.data.id}/confirm-delivery`, {});
    assert.equal(confirmed.data.status, "completed");
  });

  // With a host verifier: full paid flow, dispute + ops refund.
  const verifiedRefs = new Set(["pay_real_1", "pay_real_2"]);
  await withWired({
    shopDeps: {
      verifyPayment: async ({ paymentRef, amountMinor, order }) =>
        verifiedRefs.has(paymentRef) && amountMinor === order.totalMinor,
    },
  }, async (app, base) => {
    const seller = await makeUser(base, "paid_seller");
    const buyer = await makeUser(base, "paid_buyer");
    const ops = await makeUser(base, "paid_person");
    makeOps(app, ops);
    const shop = await seller.client.post("/api/v1/shop/shops",
      { name: "Paid Store", slug: "paid-store" });
    const product = await seller.client.post(
      `/api/v1/shop/shops/${shop.data.id}/products`, {
        title: "License Pro", kind: "license", deliveryType: "license_key",
        priceMinor: 50000, currency: "BDT", licenseStock: 5,
      });
    await seller.client.post(`/api/v1/shop/products/${product.data.id}/publish`, {});
    const checkout = await buyer.client.post("/api/v1/shop/checkouts", {
      idempotencyKey: "paid-checkout1",
      items: [{ productId: product.data.id, qty: 1 }],
    });
    const orderId = checkout.data.id;
    // Wrong ref: verifier says no, nothing grants.
    const bad = await buyer.client.post(
      `/api/v1/shop/orders/${orderId}/confirm-payment`,
      { paymentRef: "pay_fake_9", amountMinor: 50000, currency: "BDT" });
    assert.equal(bad.status, 422);
    assert.equal(bad.error.code, "PAYMENT_NOT_VERIFIED");
    const paid = await buyer.client.post(
      `/api/v1/shop/orders/${orderId}/confirm-payment`,
      { paymentRef: "pay_real_1", amountMinor: 50000, currency: "BDT" });
    assert.equal(paid.status, 200, JSON.stringify(paid.json));
    assert.equal(paid.data.order.status, "delivered");
    assert.equal(paid.data.order.escrow.status, "held");
    const licenseKey = paid.data.deliveries[0].licenseKey;
    assert.ok(licenseKey, "license key shown once at delivery");
    const entitlementId = paid.data.deliveries[0].entitlementId;
    const verify = await buyer.client.post("/api/v1/shop/license/verify",
      { entitlementId, licenseKey });
    assert.equal(verify.data.valid, true);
    assert.equal((await seller.client.post("/api/v1/shop/license/verify",
      { entitlementId, licenseKey })).status, 404,
      "license verify is owner-only");

    // Seller cannot release own escrow; buyer dispute freezes it;
    // ops partial-refund resolution records the executed refund.
    assert.equal((await seller.client.post(
      `/api/v1/shop/orders/${orderId}/release-escrow`, {})).status, 403);
    const dispute = await buyer.client.post(`/api/v1/shop/orders/${orderId}/dispute`,
      { reason: "license key did not activate" });
    assert.equal(dispute.data.status, "disputed");
    assert.equal((await buyer.client.post(
      `/api/v1/shop/orders/${orderId}/resolve-dispute`,
      { resolution: "refund_buyer", refundRef: "rf_1" })).status, 403,
      "dispute resolution is a platform money gate");
    const resolved = await ops.client.post(
      `/api/v1/shop/orders/${orderId}/resolve-dispute`,
      { resolution: "partial_refund", amountMinor: 20000, refundRef: "rf_real_1" });
    assert.equal(resolved.status, 200, JSON.stringify(resolved.json));
    assert.equal(resolved.data.refund.status, "processed");
    assert.equal(resolved.data.order.refundedMinor, 20000);
    // Buyer confirms the rest: escrow releases with fee on kept amount.
    const done = await buyer.client.post(
      `/api/v1/shop/orders/${orderId}/confirm-delivery`, {});
    assert.equal(done.data.escrow.heldMinor, 0);
    const report = await seller.client.get("/api/v1/shop/seller-report");
    assert.equal(report.data.source, "recorded_orders_only");
    assert.equal(report.data.byCurrency[0].grossMinor, 50000);
    const ledger = await ops.client.get("/api/v1/shop/admin/ledger");
    assert.ok(ledger.data.entries.length >= 3);
    assert.equal((await buyer.client.get("/api/v1/shop/admin/ledger")).status, 403);
  });
});

test("freelance: gig, proposal, contract, escrow-verified milestones, dispute", async () => {
  const gigBody = {
    kind: "request", title: "Build a landing page",
    description: "A fast responsive landing page for our online course launch.",
    category: "web-design", skills: ["html", "css"], languages: ["bn", "en"],
    amountMinor: 100000, currency: "BDT", deliveryDays: 14, revisionsIncluded: 2,
  };
  const proposalBody = {
    coverLetter: "I have built many landing pages and can deliver this in ten days.",
    amountMinor: 90000, deliveryDays: 10,
    milestonePlan: [
      { title: "Design mockup", amountMinor: 30000 },
      { title: "Build and deliver", amountMinor: 60000 },
    ],
  };

  // No escrow verifier: funding claim is refused, milestone stays pending.
  await withWired({}, async (_app, base) => {
    const client = await makeUser(base, "free_client");
    const freelancer = await makeUser(base, "free_worker");
    const anon = new Client(base);
    const gig = await client.client.post("/api/v1/freelance/gigs", {
      ...gigBody, ownerId: freelancer.accountId, // spoof ignored
    });
    assert.equal(gig.status, 201, JSON.stringify(gig.json));
    assert.equal(gig.data.ownerId, client.accountId);
    assert.equal((await anon.get(`/api/v1/freelance/gigs/${gig.data.id}`)).status, 404,
      "draft gig hidden");
    const physical = await client.client.post("/api/v1/freelance/gigs",
      { ...gigBody, title: "On-site plumbing job", deliveryMode: "on-site" });
    assert.equal(physical.error.code, "DIGITAL_ONLY");
    await client.client.post(`/api/v1/freelance/gigs/${gig.data.id}/publish`, {});
    const pub = await anon.get(`/api/v1/freelance/gigs/${gig.data.id}`);
    assert.equal(pub.status, 200);
    assert.equal(pub.data.ownerId, undefined, "owner account id not public");

    assert.equal((await client.client.post(
      `/api/v1/freelance/gigs/${gig.data.id}/proposals`, proposalBody)).status, 403,
      "no self-proposal");
    const proposal = await freelancer.client.post(
      `/api/v1/freelance/gigs/${gig.data.id}/proposals`,
      { ...proposalBody, proposerId: client.accountId });
    assert.equal(proposal.status, 201, JSON.stringify(proposal.json));
    assert.equal(proposal.data.proposerId, freelancer.accountId);
    // Rival proposals are private: client sees all, stranger sees none of it.
    const stranger = await makeUser(base, "free_stranger");
    assert.equal((await stranger.client.get(
      `/api/v1/freelance/proposals/${proposal.data.id}`)).status, 403);
    assert.deepEqual((await stranger.client.get(
      `/api/v1/freelance/gigs/${gig.data.id}/proposals`)).data.proposals, []);

    const accepted = await client.client.post(
      `/api/v1/freelance/proposals/${proposal.data.id}/accept`, {});
    assert.equal(accepted.status, 201, JSON.stringify(accepted.json));
    const contractId = accepted.data.contract.id;
    const milestoneId = accepted.data.milestones[0].id;
    assert.equal((await stranger.client.get(
      `/api/v1/freelance/contracts/${contractId}`)).status, 403);
    const fundClaim = await client.client.post(
      `/api/v1/freelance/milestones/${milestoneId}/fund`,
      { escrowRef: "escrow_claim_1", amountMinor: 30000, isOps: true });
    assert.equal(fundClaim.status, 503);
    assert.equal(fundClaim.error.code, "ESCROW_VERIFIER_NOT_CONFIGURED");
    assert.equal((await freelancer.client.get(
      `/api/v1/freelance/milestones/${milestoneId}`)).data.status, "pending_funding");
  });

  // With a host escrow verifier: fund -> work -> approve -> dispute split.
  await withWired({
    freelanceDeps: {
      verifyEscrow: async ({ escrowRef, amountMinor, milestone }) =>
        escrowRef.startsWith("escrow_real_") && amountMinor === milestone.amountMinor,
    },
  }, async (app, base) => {
    const client = await makeUser(base, "esc_client");
    const freelancer = await makeUser(base, "esc_worker");
    const ops = await makeUser(base, "esc_person");
    makeOps(app, ops);
    const gig = await client.client.post("/api/v1/freelance/gigs", gigBody);
    await client.client.post(`/api/v1/freelance/gigs/${gig.data.id}/publish`, {});
    const proposal = await freelancer.client.post(
      `/api/v1/freelance/gigs/${gig.data.id}/proposals`, proposalBody);
    const accepted = await client.client.post(
      `/api/v1/freelance/proposals/${proposal.data.id}/accept`, {});
    const [m1, m2] = accepted.data.milestones;

    // Freelancer cannot fund; client claim with bad ref cannot fund.
    assert.equal((await freelancer.client.post(
      `/api/v1/freelance/milestones/${m1.id}/fund`,
      { escrowRef: "escrow_real_1" })).status, 403);
    assert.equal((await client.client.post(
      `/api/v1/freelance/milestones/${m1.id}/fund`,
      { escrowRef: "escrow_fake_1" })).error.code, "ESCROW_NOT_VERIFIED");
    const funded = await client.client.post(
      `/api/v1/freelance/milestones/${m1.id}/fund`,
      { escrowRef: "escrow_real_1", amountMinor: 30000 });
    assert.equal(funded.data.status, "funded", JSON.stringify(funded.json));
    await freelancer.client.post(`/api/v1/freelance/milestones/${m1.id}/start`, {});
    await freelancer.client.post(`/api/v1/freelance/milestones/${m1.id}/submit`, {
      deliverableNote: "First version is ready for your review online.",
      deliverableUrl: "https://example.com/preview",
    });
    const approved = await client.client.post(
      `/api/v1/freelance/milestones/${m1.id}/approve`, {});
    assert.equal(approved.data.milestone.status, "approved");
    assert.equal(approved.data.release.grossMinor, 30000);
    assert.equal(approved.data.release.feeMinor, 3000);
    assert.equal(approved.data.release.netMinor, 27000);

    // Second milestone: fund, dispute, ops split resolution.
    await client.client.post(`/api/v1/freelance/milestones/${m2.id}/fund`,
      { escrowRef: "escrow_real_2", amountMinor: 60000 });
    await freelancer.client.post(`/api/v1/freelance/milestones/${m2.id}/start`, {});
    const dispute = await client.client.post(
      `/api/v1/freelance/milestones/${m2.id}/dispute`, {
        reason: "work_not_as_described",
        description: "The delivered page does not match the agreed design at all.",
      });
    assert.equal(dispute.status, 201, JSON.stringify(dispute.json));
    assert.equal((await client.client.post(
      `/api/v1/freelance/disputes/${dispute.data.id}/resolve`,
      { outcome: "refund_to_client" })).status, 403,
      "parties cannot resolve their own dispute");
    const resolved = await ops.client.post(
      `/api/v1/freelance/disputes/${dispute.data.id}/resolve`,
      { outcome: "split", freelancerShareBps: 5000, note: "half the work usable" });
    assert.equal(resolved.status, 200, JSON.stringify(resolved.json));
    assert.equal(resolved.data.milestone.status, "resolved_split");
    assert.equal(resolved.data.contract.status, "completed");
    const summary = await freelancer.client.get("/api/v1/freelance/my-summary");
    assert.equal(summary.data.source, "recorded_rows_only");
    assert.equal(summary.data.contractsCompleted, 1);
    const ledger = await freelancer.client.get("/api/v1/freelance/my-ledger");
    assert.ok(ledger.data.entries.every((e) => e.partyId === freelancer.accountId));
  });
});

test("creator: profile, review-gated publishing, locked paid body, earnings to payout", async () => {
  await withWired({
    creatorDeps: { holdDays: 0, minPayoutMinor: 1000 },
  }, async (app, base) => {
    const creator = await makeUser(base, "creator_one");
    const fan = await makeUser(base, "creator_fan");
    const ops = await makeUser(base, "creator_person");
    makeOps(app, ops);
    const anon = new Client(base);

    const profile = await creator.client.post("/api/v1/creator/profiles", {
      handle: "rahim-teaches", displayName: "Rahim Teaches",
      bio: "Bangla programming lessons for beginners, step by step.",
      categories: ["programming", "education"], languages: ["bn", "en"],
      ownerId: fan.accountId, // spoof ignored
    });
    assert.equal(profile.status, 201, JSON.stringify(profile.json));
    assert.equal(profile.data.ownerId, creator.accountId);
    const profileId = profile.data.id;
    assert.equal((await anon.get(`/api/v1/creator/creators/${profileId}`)).status, 404,
      "draft profile hidden");
    await creator.client.post(`/api/v1/creator/profiles/${profileId}/activate`, {});
    const pub = await anon.get(`/api/v1/creator/creators/${profileId}`);
    assert.equal(pub.status, 200);
    assert.equal(pub.data.ownerId, undefined);
    assert.equal(pub.data.payoutEligibility, undefined, "KYC internals not public");

    const content = await creator.client.post(
      `/api/v1/creator/profiles/${profileId}/contents`, {
        kind: "video", title: "JavaScript basics in Bangla",
        summary: "Variables and functions, gently.",
        bodyRef: "https://cdn.example.com/v1.mp4", category: "programming",
        languages: ["bn"], tags: ["javascript"], access: "paid",
        priceMinor: 50000, currency: "BDT",
      });
    assert.equal(content.status, 201, JSON.stringify(content.json));
    const contentId = content.data.id;
    const submitted = await creator.client.post(
      `/api/v1/creator/contents/${contentId}/publish`, {});
    assert.equal(submitted.data.status, "pending_review",
      "pending review is not published");
    assert.equal((await anon.get(`/api/v1/creator/contents/${contentId}`)).status, 404);
    assert.equal((await creator.client.post(
      `/api/v1/creator/contents/${contentId}/review`,
      { decision: "approve", isOps: true })).status, 403,
      "creator cannot review own content");
    const approved = await ops.client.post(
      `/api/v1/creator/contents/${contentId}/review`, { decision: "approve" });
    assert.equal(approved.data.status, "published");

    // Paid body stays locked: public, fan, and spoofed entitlement.
    for (const [client, path] of [
      [anon, `/api/v1/creator/contents/${contentId}`],
      [fan.client, `/api/v1/creator/contents/${contentId}/access?entitlementRef=forged`],
    ]) {
      const view = await client.get(path);
      assert.equal(view.status, 200, path);
      assert.equal(view.data.locked, true, path);
      assert.equal(view.data.bodyRef, undefined, path);
    }
    const ownerView = await creator.client.get(
      `/api/v1/creator/contents/${contentId}/access`);
    assert.equal(ownerView.data.locked, false);
    assert.equal(ownerView.data.bodyRef, "https://cdn.example.com/v1.mp4");

    // Follow counts derive from rows; identities are not exposed.
    await fan.client.post(`/api/v1/creator/profiles/${profileId}/follow`, {});
    const followStatus = await fan.client.get(
      `/api/v1/creator/profiles/${profileId}/follow-status`);
    assert.deepEqual(
      { following: followStatus.data.following, n: followStatus.data.followerCount },
      { following: true, n: 1 });

    // Money: creator cannot credit self or set own eligibility.
    assert.equal((await creator.client.post("/api/v1/creator/admin/earnings", {
      profileId, sourceKind: "content-sale", sourceRef: "sale_self_1",
      grossMinor: 100000, currency: "BDT", isSystem: true,
    })).status, 403);
    assert.equal((await creator.client.post(
      `/api/v1/creator/profiles/${profileId}/payout-eligibility`,
      { status: "verified", verificationRef: "kyc_self" })).status, 403);
    const earning = await ops.client.post("/api/v1/creator/admin/earnings", {
      profileId, sourceKind: "content-sale", sourceRef: "sale_real_1",
      grossMinor: 100000, currency: "BDT", contentId,
    });
    assert.equal(earning.status, 201, JSON.stringify(earning.json));
    assert.equal(earning.data.netMinor, 90000);
    assert.equal(earning.data.status, "available", "holdDays 0 in this app");
    const replay = await ops.client.post("/api/v1/creator/admin/earnings", {
      profileId, sourceKind: "content-sale", sourceRef: "sale_real_1",
      grossMinor: 100000, currency: "BDT", contentId,
    });
    assert.equal(replay.data.id, earning.data.id, "webhook replay is idempotent");
    assert.equal((await fan.client.get(
      `/api/v1/creator/profiles/${profileId}/balance`)).status, 403);
    const balance = await creator.client.get(
      `/api/v1/creator/profiles/${profileId}/balance`);
    assert.equal(balance.data.byCurrency.BDT.availableMinor, 90000);

    // Payout method: raw secrets rejected; token never echoed back.
    const rawSecret = await creator.client.post(
      `/api/v1/creator/profiles/${profileId}/payout-methods`, {
        kind: "mobile-banking", destinationRef: "tok_wallet_1",
        accountNumber: "01700000000",
      });
    assert.equal(rawSecret.error.code, "RAW_SECRET_REJECTED");
    const method = await creator.client.post(
      `/api/v1/creator/profiles/${profileId}/payout-methods`, {
        kind: "mobile-banking", destinationRef: "tok_wallet_1",
        label: "Main wallet", last4: "1234",
      });
    assert.equal(method.status, 201, JSON.stringify(method.json));
    assert.equal(method.data.destinationRef, undefined);
    const methodId = method.data.id;

    // Payout before eligibility/verification is refused honestly.
    const early = await creator.client.post(
      `/api/v1/creator/profiles/${profileId}/payouts`, {
        methodId, amountMinor: 50000, currency: "BDT",
        idempotencyKey: "payout-early-1",
      });
    assert.equal(early.error.code, "PAYOUT_NOT_ELIGIBLE");
    await ops.client.post(`/api/v1/creator/profiles/${profileId}/payout-eligibility`,
      { status: "verified", verificationRef: "kyc-check-1" });
    assert.equal((await creator.client.post(
      `/api/v1/creator/payout-methods/${methodId}/verify`,
      { verificationRef: "self-check" })).status, 403);
    await ops.client.post(`/api/v1/creator/payout-methods/${methodId}/verify`,
      { verificationRef: "method-check-1" });

    const payout = await creator.client.post(
      `/api/v1/creator/profiles/${profileId}/payouts`, {
        methodId, amountMinor: 50000, currency: "BDT",
        idempotencyKey: "payout-real-01",
      });
    assert.equal(payout.status, 201, JSON.stringify(payout.json));
    assert.equal(payout.data.status, "requested", "requested is not paid");
    const payoutId = payout.data.id;
    assert.equal((await creator.client.post(
      `/api/v1/creator/payouts/${payoutId}/approve`, {})).status, 403);
    // Confirm-paid before processing cannot jump the state machine.
    assert.equal((await ops.client.post(
      `/api/v1/creator/payouts/${payoutId}/confirm-paid`, {
        confirmationRef: "conf_early", amountMinor: 50000, currency: "BDT",
      })).error.code, "INVALID_STATE");
    await ops.client.post(`/api/v1/creator/payouts/${payoutId}/approve`, {});
    const processing = await ops.client.post(
      `/api/v1/creator/payouts/${payoutId}/start-processing`,
      { providerRef: "prov_payout_1" });
    assert.equal(processing.data.status, "processing");
    assert.equal((await ops.client.post(
      `/api/v1/creator/payouts/${payoutId}/confirm-paid`, {
        confirmationRef: "conf_wrong", amountMinor: 49999, currency: "BDT",
      })).error.code, "AMOUNT_MISMATCH");
    const paidOut = await ops.client.post(
      `/api/v1/creator/payouts/${payoutId}/confirm-paid`, {
        confirmationRef: "conf_real_1", amountMinor: 50000, currency: "BDT",
      });
    assert.equal(paidOut.data.status, "paid");
    const summary = await creator.client.get(
      `/api/v1/creator/profiles/${profileId}/summary`);
    assert.equal(summary.data.payoutsByStatus.paid, 1);
    assert.equal(summary.data.balance.BDT.availableMinor, 40000);
  });
});

test("portfolio: snapshot publishing, contact privacy, provenance, reports", async () => {
  await withWired({}, async (app, base) => {
    const owner = await makeUser(base, "folio_owner");
    const visitor = await makeUser(base, "folio_visitor");
    const ops = await makeUser(base, "folio_person");
    makeOps(app, ops);
    const anon = new Client(base);

    const created = await owner.client.post("/api/v1/portfolio/portfolios", {
      slug: "ayesha-dev", displayName: "Ayesha Rahman",
      headline: "Frontend developer",
      bio: "I build accessible web apps for education platforms in Bangladesh.",
      locationText: "Dhaka, Bangladesh",
      contactEmail: "ayesha@example.com", contactPhone: "+8801700000000",
      links: [{ kind: "github", url: "https://github.com/ayesha" }],
      ownerId: visitor.accountId, // spoof ignored
    });
    assert.equal(created.status, 201, JSON.stringify(created.json));
    assert.equal(created.data.ownerId, owner.accountId);
    const portfolioId = created.data.id;
    assert.equal((await anon.get("/api/v1/portfolio/public/ayesha-dev")).status, 404,
      "unpublished slug does not leak existence");
    assert.equal((await visitor.client.get(
      `/api/v1/portfolio/portfolios/${portfolioId}`)).status, 403);

    // Self-verification claims are rejected, not dropped.
    const selfVerified = await owner.client.post(
      `/api/v1/portfolio/portfolios/${portfolioId}/projects`, {
        title: "Course Player", summary: "Accessible video course player",
        skills: ["react"], provenance: "platform_verified",
        evidenceRef: "forged-evidence",
      });
    assert.equal(selfVerified.status, 403);
    assert.equal(selfVerified.error.code, "PROVENANCE_FORBIDDEN");

    const project = await owner.client.post(
      `/api/v1/portfolio/portfolios/${portfolioId}/projects`, {
        title: "Course Player", summary: "Accessible video course player",
        description: "Built with React and captions.", skills: ["react", "css"],
        liveUrl: "https://example.com/player", startDate: "2025-01-01",
        current: true, featured: true,
      });
    assert.equal(project.status, 201, JSON.stringify(project.json));
    assert.equal(project.data.provenance, "self_reported");
    await owner.client.post(`/api/v1/portfolio/projects/${project.data.id}/publish`, {});
    const skill = await owner.client.post(
      `/api/v1/portfolio/portfolios/${portfolioId}/skills`,
      { name: "react", level: "advanced", yearsExperience: 3 });
    assert.equal(skill.status, 201);

    const published = await owner.client.post(
      `/api/v1/portfolio/portfolios/${portfolioId}/publish`, {});
    assert.equal(published.status, 200, JSON.stringify(published.json));
    assert.equal(published.data.publishVersion, 1);
    const site = await anon.get("/api/v1/portfolio/public/ayesha-dev");
    assert.equal(site.status, 200);
    assert.equal(site.data.projects.length, 1);
    assert.deepEqual(site.data.contact, {}, "contact private by default");
    assert.equal(site.data.projects[0].provenance, "self_reported");

    // Later edits do not leak into the frozen snapshot.
    await owner.client.patch(`/api/v1/portfolio/projects/${project.data.id}`,
      { title: "Course Player V2" });
    const stillFrozen = await anon.get("/api/v1/portfolio/public/ayesha-dev");
    assert.equal(stillFrozen.data.projects[0].title, "Course Player");
    const preview = await owner.client.post(
      `/api/v1/portfolio/portfolios/${portfolioId}/preview`, {});
    assert.equal(preview.data.hasUnpublishedChanges, true);

    // Ops verification stamps provenance; institution stamp without
    // host wiring honestly fails; owner can never verify.
    assert.equal((await owner.client.post("/api/v1/portfolio/verify", {
      kind: "project", itemId: project.data.id,
      provenance: "platform_verified", evidenceRef: "ev-1", isOps: true,
    })).status, 403);
    const institutionClaim = await ops.client.post("/api/v1/portfolio/verify", {
      kind: "skill", itemId: skill.data.id,
      provenance: "institution_confirmed", evidenceRef: "ev-2",
      institutionId: "forged-institution",
    });
    assert.equal(institutionClaim.status, 403,
      "body institutionId never forwarded");
    const verified = await ops.client.post("/api/v1/portfolio/verify", {
      kind: "project", itemId: project.data.id,
      provenance: "platform_verified", evidenceRef: "ev-real-1",
    });
    assert.equal(verified.data.provenance, "platform_verified");

    // Report -> ops suspend -> public site offline -> restore to
    // unpublished (never silently back live).
    const report = await visitor.client.post("/api/v1/portfolio/reports", {
      slug: "ayesha-dev", reason: "false_claim",
      detail: "The project claim looks copied from another portfolio.",
      reporterId: owner.accountId, // spoof ignored
    });
    assert.equal(report.status, 201, JSON.stringify(report.json));
    assert.equal(report.data.reporterId, visitor.accountId);
    assert.equal((await owner.client.post(
      `/api/v1/portfolio/reports/${report.data.id}/resolve`,
      { outcome: "dismiss", note: "mine is fine" })).status, 403);
    const resolved = await ops.client.post(
      `/api/v1/portfolio/reports/${report.data.id}/resolve`,
      { outcome: "suspend", note: "claim needs evidence" });
    assert.equal(resolved.data.status, "actioned");
    assert.equal((await anon.get("/api/v1/portfolio/public/ayesha-dev")).status, 404);
    await ops.client.post(`/api/v1/portfolio/portfolios/${portfolioId}/restore`, {});
    assert.equal((await anon.get("/api/v1/portfolio/public/ayesha-dev")).status, 404,
      "restore lands unpublished; owner must republish");
    const republished = await owner.client.post(
      `/api/v1/portfolio/portfolios/${portfolioId}/publish`, {});
    assert.equal(republished.data.publishVersion, 2);
    const cv = await anon.get("/api/v1/portfolio/public/ayesha-dev/cv");
    assert.equal(cv.data.meta.source, "published_snapshot_v2");
    assert.equal(cv.data.basics.email, null, "hidden contact stays out of public CV");
  });
});

test("jobs: verified-employer gate, public board privacy, application pipeline", async () => {
  await withWired({}, async (app, base) => {
    const employerOwner = await makeUser(base, "job_employer");
    const seeker = await makeUser(base, "job_seeker");
    const rival = await makeUser(base, "job_rival");
    const ops = await makeUser(base, "job_person");
    makeOps(app, ops);
    const anon = new Client(base);
    const jobBody = {
      title: "Remote React Developer",
      description: "Build and maintain our learning platform frontend with React and TypeScript, fully remote, async-first team across Bangladesh.",
      category: "web-development", employmentType: "full-time",
      experienceLevel: "mid", skills: ["react", "typescript"],
      languages: ["bn", "en"], eligibleCountries: ["BD"],
      timezoneOverlapHours: 4,
      salaryMinMinor: 8000000, salaryMaxMinor: 12000000,
      salaryCurrency: "BDT", salaryPeriod: "monthly",
      openings: 1, screeningQuestions: ["Link to a React project you built?"],
      applicationDeadline: "2026-02-01T00:00:00.000Z",
    };

    const employer = await employerOwner.client.post("/api/v1/jobs/employers", {
      name: "Dhaka Soft Ltd", slug: "dhaka-soft",
      websiteUrl: "https://dhakasoft.example.com",
      description: "We build education software for institutions in Bangladesh.",
      industry: "software", country: "BD",
      contactEmail: "hr@dhakasoft.example.com",
      ownerId: seeker.accountId, // spoof ignored
    });
    assert.equal(employer.status, 201, JSON.stringify(employer.json));
    assert.equal(employer.data.ownerId, employerOwner.accountId);
    const employerId = employer.data.id;
    const pubEmployer = await anon.get(`/api/v1/jobs/employers/${employerId}`);
    assert.equal(pubEmployer.data.contactEmail, undefined);
    assert.equal(pubEmployer.data.members, undefined);
    assert.equal(pubEmployer.data.verified, false);
    assert.equal((await seeker.client.get(
      `/api/v1/jobs/employers/${employerId}/manage`)).status, 403);

    const sensitive = await employerOwner.client.post("/api/v1/jobs/jobs", {
      ...jobBody, employerId, nid: "1234567890",
    });
    assert.equal(sensitive.error.code, "SENSITIVE_DATA");
    const hybrid = await employerOwner.client.post("/api/v1/jobs/jobs", {
      ...jobBody, employerId, workMode: "hybrid",
    });
    assert.equal(hybrid.error.code, "REMOTE_ONLY");

    const job = await employerOwner.client.post("/api/v1/jobs/jobs",
      { ...jobBody, employerId, actorId: seeker.accountId });
    assert.equal(job.status, 201, JSON.stringify(job.json));
    assert.equal(job.data.createdBy, employerOwner.accountId);
    const jobId = job.data.id;
    assert.equal((await seeker.client.get(`/api/v1/jobs/jobs/${jobId}`)).status, 404,
      "draft job hidden from non-members");
    // Unverified employer cannot publish.
    const earlyPublish = await employerOwner.client.post(
      `/api/v1/jobs/jobs/${jobId}/publish`, {});
    assert.equal(earlyPublish.status, 403);
    assert.equal(earlyPublish.error.code, "EMPLOYER_NOT_VERIFIED");
    assert.equal((await anon.get("/api/v1/jobs/board")).data.total, 0);

    await employerOwner.client.post(
      `/api/v1/jobs/employers/${employerId}/verification`,
      { evidenceRefs: ["files/trade-licence.pdf"] });
    assert.equal((await employerOwner.client.post(
      `/api/v1/jobs/employers/${employerId}/verification/review`,
      { decision: "approve", isOps: true })).status, 403,
      "nobody verifies their own employer");
    const reviewed = await ops.client.post(
      `/api/v1/jobs/employers/${employerId}/verification/review`,
      { decision: "approve" });
    assert.equal(reviewed.data.verificationStatus, "verified");
    await employerOwner.client.post(`/api/v1/jobs/jobs/${jobId}/publish`, {});
    const board = await anon.get("/api/v1/jobs/board");
    assert.equal(board.data.total, 1);
    assert.equal(board.data.jobs[0].applicationCount, undefined,
      "public board carries no application data");
    assert.equal(board.data.jobs[0].employer.verified, true);

    // Employer member cannot apply; seeker applies; rival cannot read it.
    assert.equal((await employerOwner.client.post(
      `/api/v1/jobs/jobs/${jobId}/applications`, {
        coverLetter: "I have three years of React experience and love remote work.",
        resumeRef: "files/resume.pdf", answers: ["https://example.com/p"],
      })).status, 403);
    const application = await seeker.client.post(
      `/api/v1/jobs/jobs/${jobId}/applications`, {
        coverLetter: "I have three years of React experience and love remote async work.",
        resumeRef: "files/resume-seeker.pdf",
        answers: ["https://example.com/my-react-project"],
        applicantId: rival.accountId, // spoof ignored
      });
    assert.equal(application.status, 201, JSON.stringify(application.json));
    assert.equal(application.data.applicantId, seeker.accountId);
    assert.equal(application.data.internalNotes, undefined);
    const applicationId = application.data.id;
    assert.equal((await rival.client.get(
      `/api/v1/jobs/applications/${applicationId}`)).status, 403);
    assert.equal((await seeker.client.post(
      `/api/v1/jobs/jobs/${jobId}/applications`, {
        coverLetter: "Applying again with the same enthusiasm and experience.",
        resumeRef: "files/resume-seeker.pdf",
        answers: ["https://example.com/my-react-project"],
      })).error.code, "DUPLICATE_APPLICATION");

    // Pipeline: note stays employer-side; forward-only to hired.
    await employerOwner.client.post(
      `/api/v1/jobs/applications/${applicationId}/notes`,
      { note: "Strong portfolio, fast-track." });
    const seekerView = await seeker.client.get(
      `/api/v1/jobs/applications/${applicationId}`);
    assert.equal(seekerView.data.internalNotes, undefined,
      "internal notes never shown to applicant");
    assert.equal((await seeker.client.post(
      `/api/v1/jobs/applications/${applicationId}/transition`,
      { to: "hired" })).status, 403);
    for (const to of ["screening", "shortlisted", "interview", "offer", "hired"]) {
      const moved = await employerOwner.client.post(
        `/api/v1/jobs/applications/${applicationId}/transition`, { to });
      assert.equal(moved.data.status, to, JSON.stringify(moved.json));
    }
    const summary = await seeker.client.get("/api/v1/jobs/my-summary");
    assert.equal(summary.data.applicationsByStatus.hired, 1);

    // Scam report: ops suspends employer, published jobs pause at once.
    const job2 = await employerOwner.client.post("/api/v1/jobs/jobs",
      { ...jobBody, employerId, title: "Remote Node Developer" });
    await employerOwner.client.post(`/api/v1/jobs/jobs/${job2.data.id}/publish`, {});
    assert.equal((await anon.get("/api/v1/jobs/board")).data.total, 2);
    const report = await rival.client.post("/api/v1/jobs/reports", {
      targetType: "employer", targetId: employerId, reason: "asks_for_money",
      detail: "They asked applicants to pay a training fee before interview.",
    });
    assert.equal(report.status, 201, JSON.stringify(report.json));
    const reportReviewed = await ops.client.post(
      `/api/v1/jobs/reports/${report.data.id}/review`,
      { decision: "resolve", action: "suspend_employer", resolution: "fee scam" });
    assert.equal(reportReviewed.data.status, "resolved");
    assert.equal((await anon.get("/api/v1/jobs/board")).data.total, 0,
      "suspension takes published jobs off the board immediately");
  });
});

test("booking: published slots, verifier-gated payment, meeting link, refund pending", async () => {
  const offeringBody = {
    slug: "tutoring-1to1", title: "1:1 Tutoring", durationMinutes: 60,
    priceMinor: 100000, currency: "BDT", capacity: 1,
    fullRefundBeforeHours: 24, partialRefundBeforeHours: 4,
    partialRefundPercent: 50, meetingRef: "https://meet.example/secret",
  };
  // No paymentVerifier/refundProcessor: paid booking never confirms.
  await withWired({}, async (_app, base) => {
    const host = await makeUser(base, "book_host");
    const client = await makeUser(base, "book_client");
    const anon = new Client(base);
    const offering = await host.client.post("/api/v1/booking/offerings",
      { ...offeringBody, actorId: client.accountId });
    assert.equal(offering.status, 201, JSON.stringify(offering.json));
    assert.equal(offering.data.hostId, host.accountId);
    const offeringId = offering.data.id;
    assert.equal((await anon.get(`/api/v1/booking/offerings/${offeringId}`)).status, 404,
      "draft offering hidden");
    await host.client.post(`/api/v1/booking/offerings/${offeringId}/availability`, {
      weekday: 1, startTime: "09:00", endTime: "12:00", timezone: "Asia/Dhaka",
    });
    const generated = await host.client.post(
      `/api/v1/booking/offerings/${offeringId}/slots/generate`,
      { fromDate: "2026-01-05", toDate: "2026-01-05" });
    assert.equal(generated.data.created, 3, JSON.stringify(generated.json));
    await host.client.post(`/api/v1/booking/offerings/${offeringId}/publish`, {});
    const pub = await anon.get(`/api/v1/booking/offerings/${offeringId}`);
    assert.equal(pub.status, 200);
    assert.equal(pub.data.meetingRef, null, "meeting link never public");
    const slots = await anon.get(
      `/api/v1/booking/offerings/${offeringId}/slots?onlyAvailable=true`);
    assert.equal(slots.data.slots.length, 3);
    assert.equal(slots.data.slots[0].meetingRef, undefined);
    const slotId = slots.data.slots[0].id;

    assert.equal((await host.client.post(
      `/api/v1/booking/slots/${slotId}/book`, {})).status, 403,
      "host cannot book own session");
    const booking = await client.client.post(`/api/v1/booking/slots/${slotId}/book`,
      { clientId: host.accountId, idempotencyKey: "book-key-0001" });
    assert.equal(booking.status, 201, JSON.stringify(booking.json));
    assert.equal(booking.data.clientId, client.accountId, "body clientId ignored");
    assert.equal(booking.data.status, "pending_payment");
    assert.equal(booking.data.meetingRef, null, "no meeting link before payment");
    const claim = await client.client.post(
      `/api/v1/booking/bookings/${booking.data.id}/confirm-payment`,
      { paymentId: "pay_claim_1", isAdmin: true });
    assert.equal(claim.status, 503);
    assert.equal(claim.error.code, "PAYMENT_VERIFIER_NOT_CONFIGURED");
    assert.equal((await client.client.get(
      `/api/v1/booking/bookings/${booking.data.id}`)).data.status, "pending_payment");
    // Cancellation is always available; unpaid hold owes no refund.
    const cancelled = await client.client.post(
      `/api/v1/booking/bookings/${booking.data.id}/cancel`, { reason: "changed plans" });
    assert.equal(cancelled.data.status, "cancelled_by_client");
    assert.equal(cancelled.data.refundStatus, "none");
  });

  // With host verifier+processor doubles: confirm, meet, cancel, refund.
  let refundSeq = 0;
  await withWired({
    bookingDeps: {
      paymentVerifier: async ({ amountMinor, currency, clientId, offeringId }) =>
        ({ status: "succeeded", amountMinor, currency, clientId, offeringId }),
      refundProcessor: async ({ amountMinor, currency, bookingId }) =>
        ({ status: "succeeded", amountMinor, currency, bookingId,
           refundId: `rf_${++refundSeq}` }),
    },
  }, async (app, base) => {
    const host = await makeUser(base, "paid_host");
    const client = await makeUser(base, "paid_client");
    const stranger = await makeUser(base, "paid_stranger");
    const ops = await makeUser(base, "paid_book_person");
    makeOps(app, ops);
    const offering = await host.client.post("/api/v1/booking/offerings", offeringBody);
    const offeringId = offering.data.id;
    await host.client.post(`/api/v1/booking/offerings/${offeringId}/publish`, {});
    const slot = await host.client.post(`/api/v1/booking/offerings/${offeringId}/slots`,
      { startAt: "2026-01-06T10:00:00.000Z" });
    assert.equal(slot.status, 201, JSON.stringify(slot.json));
    const booking = await client.client.post(
      `/api/v1/booking/slots/${slot.data.id}/book`, {});
    const confirmed = await client.client.post(
      `/api/v1/booking/bookings/${booking.data.id}/confirm-payment`,
      { paymentId: "pay_real_1" });
    assert.equal(confirmed.status, 200, JSON.stringify(confirmed.json));
    assert.equal(confirmed.data.status, "confirmed");
    assert.equal(confirmed.data.meetingRef, "https://meet.example/secret",
      "confirmed client gets the meeting link");
    assert.equal((await stranger.client.get(
      `/api/v1/booking/bookings/${booking.data.id}`)).status, 403);

    // Host cancel: 100% refund owed (pending), then processor settles.
    const hostCancelled = await host.client.post(
      `/api/v1/booking/bookings/${booking.data.id}/cancel`,
      { reason: "host unavailable" });
    assert.equal(hostCancelled.data.status, "cancelled_by_host");
    assert.equal(hostCancelled.data.refundStatus, "pending");
    assert.equal(hostCancelled.data.refundAmountMinor, 100000);
    assert.equal(hostCancelled.data.meetingRef, null);
    assert.equal((await client.client.post(
      `/api/v1/booking/bookings/${booking.data.id}/process-refund`, {})).status, 403,
      "client cannot process own refund");
    const refunded = await host.client.post(
      `/api/v1/booking/bookings/${booking.data.id}/process-refund`, {});
    assert.equal(refunded.data.refundStatus, "refunded");
    assert.ok(refunded.data.refundId);
    const summary = await ops.client.get("/api/v1/booking/admin/summary");
    assert.equal(summary.data.source, "recorded_bookings_only");
    assert.equal(summary.data.money.BDT.refundedMinor, 100000);
    assert.equal(summary.data.money.BDT.netMinor, 0);
  });
});
