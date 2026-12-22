/**
 * Steps 466-490 coordinator merge regression: affiliate,
 * coupon, bundle, community group, forum — 87 operations
 * mounted once under earning/shop/community, membership
 * re-read per request, no tenant user is affiliate ops, a
 * platform coupon creator, a forum moderator or a
 * community moderator, coupon audit bound to the tenant
 * chain, bundle proposed codes riding existing catalog
 * gates only, and sale/catalog/entitlement/adult-verified
 * ports honestly unbound (honest 503 CATALOG_UNAVAILABLE /
 * ORDER_UNAVAILABLE / CATALOG_PORT_UNBOUND, honest 403
 * ADULT_ONLY / AGE_RESTRICTED, counted-empty lists — never
 * fake success, commission, redemption, entitlement or
 * adult verification). The community-group surface mounts
 * under /api/v1/community/member-groups because the live
 * community module owns /api/v1/community/groups....
 * Real HTTP over createWiredApp, in-memory; live
 * PostgreSQL migration/RLS is NOT proven here. Customers
 * 0, revenue 0, pilot 0.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { createWiredApp } from "../wiring.js";
import {
  AFFILIATE_ROUTE_PERMISSIONS,
  COUPON_ROUTE_PERMISSIONS,
  BUNDLE_ROUTE_PERMISSIONS,
  COMMUNITY_GROUP_ROUTE_PERMISSIONS,
  FORUM_ROUTE_PERMISSIONS,
  BUNDLE_GATE_MAP,
} from "../wiring-steps-0466-0490.js";

const PW = "correct-horse-9";

class Client {
  constructor(base) { this.base = base; this.cookies = new Map(); }
  async req(method, path, { body, headers = {} } = {}) {
    const h = { ...headers };
    if (this.cookies.size)
      h.cookie = [...this.cookies].map(([k, v]) => `${k}=${v}`).join("; ");
    if (!["GET", "HEAD"].includes(method)) {
      const token = [...this.cookies].find(([k]) => k.endsWith("csrf"))?.[1];
      if (token) h["x-csrf-token"] = token;
    }
    if (body !== undefined) h["content-type"] = "application/json";
    const res = await fetch(`${this.base}${path}`, {
      method, headers: h, redirect: "manual",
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
  delete(p, o) { return this.req("DELETE", p, o); }
}

async function makeUser(base, handle) {
  const client = new Client(base);
  const reg = await client.post("/api/v1/auth/register", {
    email: `${handle}@example.com`, handle, displayName: handle,
    password: PW, dateOfBirth: "2000-01-15",
    termsAccepted: true, termsVersion: "v1",
  });
  assert.equal(reg.status, 202, JSON.stringify(reg.json));
  const login = await client.post("/api/v1/auth/login", {
    email: `${handle}@example.com`, password: PW,
    dateOfBirth: "2000-01-15", termsAccepted: true, termsVersion: "v1",
  });
  assert.equal(login.status, 200, JSON.stringify(login.json));
  return { client, id: login.data.accountId };
}

async function makeTenant(user, slug) {
  const created = await user.client.post("/api/v1/tenants", {
    slug, kind: "school", displayName: slug,
    idempotencyKey: `tenant-create-${slug}`,
  });
  assert.equal(created.status, 201, JSON.stringify(created.json));
  return created.data;
}

async function addMember(owner, tenant, user, role) {
  const invited = await owner.client.post(
    `/api/v1/tenants/${tenant.id}/members`,
    { accountId: user.id, role });
  assert.equal(invited.status, 202, JSON.stringify(invited.json));
  const accepted = await user.client.post(
    `/api/v1/tenants/invites/${invited.data.id}/accept`, {});
  assert.equal(accepted.status, 201, JSON.stringify(accepted.json));
  const ctx = await user.client.post("/api/v1/tenants/context",
    { tenantId: tenant.id });
  assert.equal(ctx.status, 200, JSON.stringify(ctx.json));
}


const ALL = [
  ...Object.entries(AFFILIATE_ROUTE_PERMISSIONS),
  ...Object.entries(COUPON_ROUTE_PERMISSIONS),
  ...Object.entries(BUNDLE_ROUTE_PERMISSIONS),
  ...Object.entries(COMMUNITY_GROUP_ROUTE_PERMISSIONS),
  ...Object.entries(FORUM_ROUTE_PERMISSIONS),
].map(([key, permission]) => {
  const [method, path] = key.split(" ");
  return [method, path, permission];
});

test("466-490 routes mounted once with exact gates; anonymous refused", async () => {
  assert.equal(Object.keys(AFFILIATE_ROUTE_PERMISSIONS).length, 17);
  assert.equal(Object.keys(COUPON_ROUTE_PERMISSIONS).length, 9);
  assert.equal(Object.keys(BUNDLE_ROUTE_PERMISSIONS).length, 22);
  assert.equal(
    Object.keys(COMMUNITY_GROUP_ROUTE_PERMISSIONS).length, 10);
  assert.equal(Object.keys(FORUM_ROUTE_PERMISSIONS).length, 29);
  // Bundle proposed codes map to existing catalog gates only.
  assert.deepEqual(BUNDLE_GATE_MAP, {
    "shop.audit.read": "tenant.audit.read",
    "shop.bundle.dispute.resolve": "tenant.content.moderate",
    "shop.bundle.entitlement.moderate":
      "tenant.content.moderate",
  });
  const app = await createWiredApp(
    { loadModuleCode: false, rateLimit: false });
  try {
    const list = app.router.list();
    for (const [method, path, permission] of ALL) {
      const rows = list.filter(
        (r) => r.method === method && r.path === path);
      assert.equal(rows.length, 1, `${method} ${path}`);
      assert.equal(rows[0].permission, permission, `${method} ${path}`);
      assert.equal(permission, "tenant.resource.read",
        `${method} ${path}`);
    }
    // The live community group routes stay intact, exactly
    // once, beside the member-groups surface.
    for (const [method, path] of [
      ["POST", "/api/v1/community/groups"],
      ["GET", "/api/v1/community/groups"],
      ["POST", "/api/v1/community/groups/:id/join"],
      ["GET", "/api/v1/community/groups/:id/posts"],
    ]) {
      const rows = list.filter(
        (r) => r.method === method && r.path === path);
      assert.equal(rows.length, 1, `${method} ${path}`);
    }
    const summary = app.registry.summary();
    for (const name of ["earning", "shop", "community"])
      assert.ok(summary.wired.includes(name), name);
    for (const phantom of ["affiliate", "coupon", "coupons",
      "bundle", "bundles", "community-group",
      "member-groups", "forum"])
      assert.ok(!summary.wired.includes(phantom), phantom);
    assert.deepEqual(summary.noEntry, []);
    assert.equal(summary.discovered, 49); // no new top-level module
    assert.equal(app.router.size, 3804); // +32 steps 991-1000, +86 steps 966-990, +115 steps 941-965, +120 steps 916-940, +106 steps 891-915, +94 steps 866-890, +98 steps 841-865, +96 steps 816-840, +93 steps 791-815, +69 steps 766-790, +86 steps 741-765, +93 steps 716-740, +104 steps 691-715, +76 steps 666-690, +93 steps 641-665, +69 steps 616-640, +81 steps 591-615, +90 steps 566-590, +97 steps 541-565, +89 steps 516-540, +77 steps 491-515, 1853 + 87
    const deletes = ALL.filter(([m]) => m === "DELETE")
      .map(([, p]) => p).sort();
    assert.deepEqual(deletes, [
      "/api/v1/forum/replies/:replyId",
      "/api/v1/forum/topics/:topicId",
      "/api/v1/me/affiliate-links/:linkId",
    ]);

    const { port } = await app.start(0);
    const base = `http://127.0.0.1:${port}`;
    const anon = new Client(base);
    for (const [method, path] of ALL) {
      const concrete = path.replace(/:[A-Za-z]+/g, "x");
      const res = await anon.req(method, concrete,
        { body: method === "GET" ? undefined : {} });
      assert.equal(res.status, 401, `${method} ${path}: ${res.status}`);
    }
    assert.deepEqual(app.services.affiliateWiring.portsBound,
      { catalog: false, saleVerifier: false,
        refundVerifier: false, identityRisk: false,
        opsSurface: false, internalAudit: true,
        auditChain: false });
    assert.deepEqual(app.services.couponWiring.portsBound,
      { catalogPort: false, orderPort: false,
        ledgerPort: false, audit: true,
        platformCoupon: false, opsSurface: false });
    assert.deepEqual(app.services.bundleWiring.portsBound,
      { catalogPort: false, consentPort: false,
        paymentPort: false, entitlementPort: false,
        refundPort: false, notifyPort: false,
        existingGateMapping: true, internalAudit: true,
        auditChain: false });
    assert.deepEqual(app.services.communityGroupWiring.portsBound,
      { adultVerified: false, notificationDelivery: false,
        internalAudit: true, auditChain: false });
    assert.deepEqual(app.services.forumWiring.portsBound,
      { adultVerified: false, membershipChecker: false,
        reputationLedger: false, searchIndex: false,
        authorActivityChecker: false, moderatorGrant: false,
        internalAudit: true, auditChain: false });
  } finally { await app.close(); }
});

test("466-490 chain: honest blocked sale/catalog/entitlement/adult, real counted rows", async () => {
  const app = await createWiredApp(
    { loadModuleCode: false, rateLimit: false });
  try {
    const { port } = await app.start(0);
    const base = `http://127.0.0.1:${port}`;
    const owner = await makeUser(base, "zeta466owner");
    const tenant = await makeTenant(owner, "zeta466school");
    const staff = await makeUser(base, "zeta466staff");
    await addMember(owner, tenant, staff, "manager");
    const student = await makeUser(base, "zeta466student");
    await addMember(owner, tenant, student, "member");

    // Affiliate: counted-empty links/earnings, fake
    // commission refused loudly, link creation honest 503
    // without a catalog port, conversion on an unknown
    // click refused, ops queue refuses even the owner,
    // seller summary counted-empty for a seller and
    // refused for a promoter — no commission is invented.
    let res = await student.client.get("/api/v1/me/affiliate-links");
    assert.equal(res.status, 200, JSON.stringify(res.json));
    assert.deepEqual(res.data.data, []);
    assert.equal(res.data.portsBound.catalog, false);
    assert.equal(res.data.portsBound.saleVerifier, false);
    res = await student.client.get("/api/v1/me/affiliate-earnings");
    assert.equal(res.status, 200, JSON.stringify(res.json));
    assert.deepEqual(res.data.data.links, []);
    assert.deepEqual(res.data.data.conversions, []);
    assert.deepEqual(res.data.data.byCurrency, {});
    res = await student.client.post("/api/v1/me/affiliate-links", {
      productId: "product-466", commissionMinor: 500,
      disclosureBn: "এটি সুপারিশ লিংক।",
      disclosureEn: "This is a referral link.",
    });
    assert.equal(res.status, 400, JSON.stringify(res.json));
    assert.equal(res.error.code, "FORBIDDEN_FIELD");
    res = await student.client.post("/api/v1/me/affiliate-links", {
      productId: "product-466",
      disclosureBn: "এটি সুপারিশ লিংক।",
      disclosureEn: "This is a referral link.",
      role: "ops", tenantId: "spoofed",
    });
    assert.equal(res.status, 503, JSON.stringify(res.json));
    assert.equal(res.error.code, "CATALOG_UNAVAILABLE");
    res = await student.client.post("/api/v1/affiliate/conversions", {
      saleEventId: "sale-466", clickToken: "nope-466",
    });
    assert.ok([404, 422].includes(res.status),
      JSON.stringify(res.json));
    res = await owner.client.get("/api/v1/ops/affiliate/review-queue");
    assert.equal(res.status, 403, JSON.stringify(res.json));
    res = await staff.client.get("/api/v1/me/affiliate/seller-summary");
    assert.equal(res.status, 200, JSON.stringify(res.json));
    assert.deepEqual(res.data.data.byCurrency, {});
    res = await student.client.get("/api/v1/me/affiliate/seller-summary");
    assert.equal(res.status, 403, JSON.stringify(res.json));

    // Coupon: a seller coupon row is real (audit chained),
    // platform-borne creation refused for a seller, another
    // seller sees an empty list and cannot deactivate it,
    // quote honest 503 without a catalog port, redemption
    // honest 503 without an order port, audit refused to
    // tenant users — nothing is redeemed or discounted.
    const couponBody = {
      code: "ZETA466", kind: "percent", percent: 10,
      currency: "BDT", maxRedemptions: 5, perBuyerLimit: 1,
      expiresAt: Date.now() + 86_400_000,
    };
    res = await student.client.post("/api/v1/coupons", couponBody);
    assert.equal(res.status, 403, JSON.stringify(res.json));
    res = await staff.client.post("/api/v1/coupons",
      { ...couponBody, bearer: "platform" });
    assert.equal(res.status, 403, JSON.stringify(res.json));
    res = await staff.client.post("/api/v1/coupons", couponBody);
    assert.equal(res.status, 201, JSON.stringify(res.json));
    const coupon = res.data.data;
    assert.equal(coupon.code, "ZETA466");
    assert.equal(coupon.ownerType, "seller");
    assert.equal(coupon.bearer, "seller");
    assert.equal(coupon.redeemedCount, 0);
    assert.equal(res.data.portsBound.catalogPort, false);
    assert.equal(res.data.portsBound.audit, true);
    res = await staff.client.get("/api/v1/coupons");
    assert.equal(res.data.data.length, 1);
    res = await owner.client.get("/api/v1/coupons");
    assert.deepEqual(res.data.data, []);
    res = await owner.client.post(
      `/api/v1/coupons/${coupon.id}/deactivate`, {});
    assert.equal(res.status, 404, JSON.stringify(res.json));
    res = await student.client.post("/api/v1/checkout/apply-coupon", {
      code: "ZETA466",
      items: [{ productId: "product-466", quantity: 1 }],
    });
    assert.equal(res.status, 503, JSON.stringify(res.json));
    assert.equal(res.error.code, "CATALOG_UNAVAILABLE");
    res = await student.client.post("/api/v1/coupons/redeem", {
      orderId: "order-466", code: "ZETA466",
    });
    assert.equal(res.status, 503, JSON.stringify(res.json));
    assert.equal(res.error.code, "ORDER_UNAVAILABLE");
    res = await staff.client.get("/api/v1/coupons/audit");
    assert.equal(res.status, 403, JSON.stringify(res.json));
    res = await staff.client.post(
      `/api/v1/coupons/${coupon.id}/deactivate`, {});
    assert.equal(res.status, 200, JSON.stringify(res.json));
    assert.equal(res.data.data.active, false);

    // Bundle: published/mine/library/ledger counted-empty,
    // savings claim refused loudly, creation honest 503
    // without a catalog port, unknown slug 404, purchase
    // intent on an unknown bundle 404. Audit rides the
    // existing tenant.audit.read gate (owner yes, member
    // no) and dispute resolution rides
    // tenant.content.moderate (owner reaches the counted
    // ledger and finds no line, member refused) — no new
    // permission code exists.
    res = await student.client.get("/api/v1/bundles");
    assert.equal(res.status, 200, JSON.stringify(res.json));
    assert.deepEqual(res.data.data, []);
    assert.equal(res.data.portsBound.entitlementPort, false);
    assert.equal(res.data.portsBound.existingGateMapping, true);
    res = await staff.client.get("/api/v1/bundles/mine");
    assert.deepEqual(res.data.data, []);
    res = await student.client.get("/api/v1/bundles/library");
    assert.deepEqual(res.data.data, []);
    res = await student.client.get("/api/v1/bundles/ledger");
    assert.deepEqual(res.data.data, []);
    res = await staff.client.post("/api/v1/bundles", {
      slug: "zeta466-bundle", titleBn: "বান্ডল",
      titleEn: "Bundle", currency: "BDT",
      bundlePriceMinor: 80000, savingsMinor: 20000,
      componentIds: ["a-466", "b-466"],
    });
    assert.equal(res.status, 400, JSON.stringify(res.json));
    assert.equal(res.error.code, "PRICE_CLAIM_FORBIDDEN");
    res = await staff.client.post("/api/v1/bundles", {
      slug: "zeta466-bundle", titleBn: "বান্ডল",
      titleEn: "Bundle", currency: "BDT",
      bundlePriceMinor: 80000,
      componentIds: ["a-466", "b-466"],
    });
    assert.equal(res.status, 503, JSON.stringify(res.json));
    assert.equal(res.error.code, "CATALOG_PORT_UNBOUND");
    res = await student.client.get("/api/v1/bundles/nope-466");
    assert.equal(res.status, 404, JSON.stringify(res.json));
    res = await student.client.post(
      "/api/v1/bundles/purchase-intents",
      { slug: "nope-466", idempotencyKey: "intent-466" });
    assert.equal(res.status, 404, JSON.stringify(res.json));
    res = await owner.client.get("/api/v1/bundles/audit");
    assert.equal(res.status, 200, JSON.stringify(res.json));
    assert.deepEqual(res.data.data, []);
    res = await student.client.get("/api/v1/bundles/audit");
    assert.equal(res.status, 403, JSON.stringify(res.json));
    res = await owner.client.post(
      "/api/v1/bundles/purchase-intents/nope-466/resolve-dispute",
      { componentId: "a-466" });
    assert.equal(res.status, 404, JSON.stringify(res.json));
    res = await student.client.post(
      "/api/v1/bundles/purchase-intents/nope-466/resolve-dispute",
      { componentId: "a-466" });
    assert.equal(res.status, 403, JSON.stringify(res.json));

    // Community group: no verified-adult source is bound,
    // so creation and list answer honest ADULT_ONLY even
    // for the owner and even with a body adult claim; the
    // live community groups surface stays its own route.
    res = await owner.client.post("/api/v1/community/member-groups", {
      name: "Zeta 466", adultVerified: true, role: "owner",
    });
    assert.equal(res.status, 403, JSON.stringify(res.json));
    assert.equal(res.error.code, "ADULT_ONLY");
    res = await student.client.get("/api/v1/community/member-groups");
    assert.equal(res.status, 403, JSON.stringify(res.json));
    assert.equal(res.error.code, "ADULT_ONLY");

    // Forum: public reads counted-empty (no sample
    // category or topic), writing honest AGE_RESTRICTED
    // without a verified-adult source even with a body age
    // claim, moderation queue and safety flags refuse
    // tenant users, unknown topic 404.
    res = await student.client.get("/api/v1/forum/categories");
    assert.equal(res.status, 200, JSON.stringify(res.json));
    assert.deepEqual(res.data.data.categories, []);
    assert.equal(res.data.data.emptyState, "no_categories");
    assert.equal(res.data.portsBound.adultVerified, false);
    assert.equal(res.data.portsBound.membershipChecker, false);
    res = await student.client.get("/api/v1/forum/search?query=zeta466");
    assert.equal(res.status, 200, JSON.stringify(res.json));
    res = await owner.client.post("/api/v1/forum/categories", {
      slug: "zeta466", titleBn: "আলোচনা", titleEn: "Discussion",
      visibility: "public", ageBand: "adult",
      isPlatformModerator: true,
    });
    assert.equal(res.status, 403, JSON.stringify(res.json));
    assert.equal(res.error.code, "AGE_RESTRICTED");
    res = await student.client.post("/api/v1/forum/topics", {
      categoryId: "nope-466", titleBn: "প্রশ্ন",
      titleEn: "Question", bodyBn: "বিবরণ", bodyEn: "Detail",
      ageBand: "adult",
    });
    assert.equal(res.status, 403, JSON.stringify(res.json));
    assert.equal(res.error.code, "AGE_RESTRICTED");
    res = await owner.client.get("/api/v1/forum/moderation/reports");
    assert.equal(res.status, 403, JSON.stringify(res.json));
    res = await owner.client.get("/api/v1/forum/moderation/safety-flags");
    assert.equal(res.status, 403, JSON.stringify(res.json));
    res = await student.client.get("/api/v1/forum/topics/nope-466");
    assert.equal(res.status, 404, JSON.stringify(res.json));
  } finally { await app.close(); }
});
