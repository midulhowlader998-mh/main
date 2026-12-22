/**
 * Steps 516-540 coordinator merge regression: ads
 * structure, analytics core, multi-vendor, membership,
 * online booking — 89 operations mounted once under
 * ads/analytics/shop/billing/booking, membership and
 * child-safety age band re-read per request, staff grant
 * absent = denied (no tenant user is an ads reviewer,
 * platform admin, marketplace admin, billing manager or
 * internal service), ads/analytics/multi-vendor audits
 * bound to the tenant chain, and payment/order/refund/
 * payout/producer ports honestly unbound (honest 503
 * PAYMENT_NOT_BOUND / PAYOUT_UNAVAILABLE, counted-empty
 * lists and ledgers — never fake funding, payout,
 * entitlement, confirmation or adult audience). The ads
 * and analytics families mount under ads-structure/
 * analytics-core because the live ads/analytics surfaces
 * already own campaigns submit/pause/report and POST
 * events. Real HTTP over createWiredApp, in-memory; live
 * PostgreSQL migration/RLS is NOT proven here. Customers
 * 0, revenue 0, pilot 0.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { createWiredApp } from "../wiring.js";
import {
  ADS_STRUCTURE_ROUTE_PERMISSIONS,
  ANALYTICS_CORE_ROUTE_PERMISSIONS,
  MULTI_VENDOR_ROUTE_PERMISSIONS,
  MEMBERSHIP_ROUTE_PERMISSIONS,
  ONLINE_BOOKING_ROUTE_PERMISSIONS,
} from "../wiring-steps-0516-0540.js";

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
  ...Object.entries(ADS_STRUCTURE_ROUTE_PERMISSIONS),
  ...Object.entries(ANALYTICS_CORE_ROUTE_PERMISSIONS),
  ...Object.entries(MULTI_VENDOR_ROUTE_PERMISSIONS),
  ...Object.entries(MEMBERSHIP_ROUTE_PERMISSIONS),
  ...Object.entries(ONLINE_BOOKING_ROUTE_PERMISSIONS),
].map(([key, permission]) => {
  const [method, path] = key.split(" ");
  return [method, path, permission];
});

test("516-540 routes mounted once with exact gates; anonymous refused", async () => {
  assert.equal(
    Object.keys(ADS_STRUCTURE_ROUTE_PERMISSIONS).length, 19);
  assert.equal(
    Object.keys(ANALYTICS_CORE_ROUTE_PERMISSIONS).length, 9);
  assert.equal(
    Object.keys(MULTI_VENDOR_ROUTE_PERMISSIONS).length, 24);
  assert.equal(
    Object.keys(MEMBERSHIP_ROUTE_PERMISSIONS).length, 20);
  assert.equal(
    Object.keys(ONLINE_BOOKING_ROUTE_PERMISSIONS).length, 17);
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
    // Both colliding live surfaces stay intact, once each.
    for (const [method, path] of [
      ["POST", "/api/v1/ads/campaigns/:id/submit"],
      ["POST", "/api/v1/ads/campaigns/:id/pause"],
      ["GET", "/api/v1/ads/campaigns/:id/report"],
      ["POST", "/api/v1/analytics/events"],
      ["POST", "/api/v1/ads-structure/campaigns/:id/submit"],
      ["POST", "/api/v1/analytics-core/events"],
    ]) {
      const rows = list.filter(
        (r) => r.method === method && r.path === path);
      assert.equal(rows.length, 1, `${method} ${path}`);
    }
    const summary = app.registry.summary();
    for (const name of ["ads", "analytics", "shop",
        "billing", "booking"])
      assert.ok(summary.wired.includes(name), name);
    for (const phantom of ["ads-structure", "analytics-core",
      "multi-vendor", "membership", "online-booking"])
      assert.ok(!summary.wired.includes(phantom), phantom);
    assert.deepEqual(summary.noEntry, []);
    assert.equal(summary.discovered, 49); // no new top-level module
    assert.equal(app.router.size, 3804); // +32 steps 991-1000, +86 steps 966-990, +115 steps 941-965, +120 steps 916-940, +106 steps 891-915, +94 steps 866-890, +98 steps 841-865, +96 steps 816-840, +93 steps 791-815, +69 steps 766-790, +86 steps 741-765, +93 steps 716-740, +104 steps 691-715, +76 steps 666-690, +93 steps 641-665, +69 steps 616-640, +81 steps 591-615, +90 steps 566-590, +97 steps 541-565, 2017 + 89
    assert.deepEqual(ALL.filter(([m]) => m === "DELETE"), []);

    const { port } = await app.start(0);
    const base = `http://127.0.0.1:${port}`;
    const anon = new Client(base);
    for (const [method, path] of ALL) {
      const concrete = path.replace(/:[A-Za-z]+/g, "x");
      const res = await anon.req(method, concrete,
        { body: method === "GET" ? undefined : {} });
      assert.equal(res.status, 401, `${method} ${path}: ${res.status}`);
    }
    assert.deepEqual(app.services.adsStructureWiring.portsBound,
      { audit: true, paymentPort: false, botSignal: false,
        reviewerGrant: false, platformAdmin: false,
        auditChain: true });
    assert.deepEqual(app.services.analyticsCoreWiring.portsBound,
      { audit: true, eventProducers: false,
        scopeSource: false, internalService: false,
        superAdmin: false, auditChain: true });
    assert.deepEqual(app.services.multiVendorWiring.portsBound,
      { audit: true, orderPort: false, refundPort: false,
        payoutPort: false, marketplaceAdmin: false,
        internalService: false, auditChain: true });
    assert.deepEqual(app.services.membershipWiring.portsBound,
      { paymentPort: false, refundPort: false,
        platformAdmin: false, billingManager: false,
        internalAudit: true, auditChain: false });
    assert.deepEqual(app.services.onlineBookingWiring.portsBound,
      { paymentPort: false, refundPort: false,
        platformAdmin: false, internalAudit: true,
        auditChain: false });
  } finally { await app.close(); }
});

test("516-540 chain: honest blocked payment/payout/entitlement, staff denied", async () => {
  const app = await createWiredApp(
    { loadModuleCode: false, rateLimit: false });
  try {
    const { port } = await app.start(0);
    const base = `http://127.0.0.1:${port}`;
    const owner = await makeUser(base, "zeta516owner");
    const tenant = await makeTenant(owner, "zeta516school");
    const student = await makeUser(base, "zeta516student");
    await addMember(owner, tenant, student, "member");

    // Ads: owner advertises (draft -> pending review),
    // funding honest 503 without a payment port, review
    // queue refuses even the owner, unproven audience is
    // served nothing (body adult claims never grant).
    let res = await owner.client.get(
      "/api/v1/ads-structure/campaigns");
    assert.equal(res.status, 200, JSON.stringify(res.json));
    assert.deepEqual(res.data.data.items, []);
    assert.equal(res.data.portsBound.paymentPort, false);
    res = await owner.client.post("/api/v1/ads-structure/campaigns", {
      category: "online_course", pricing: "cpc", currency: "BDT",
      creative: { headline: "গণিত কোর্স", body: "সরাসরি ক্লাস",
        destinationUrl: "https://example.com/course",
        advertiserName: "শিক্ষা প্রতিষ্ঠান" },
      targeting: { categories: ["online_course"],
        languages: ["bn"], ageBands: ["18-24"] },
      placements: ["home_feed"],
      totalMinor: 10000, dailyMinor: 5000, bidMinor: 100,
      idempotencyKey: "ads-516",
    });
    assert.equal(res.status, 201, JSON.stringify(res.json));
    const campaignId = res.data.data.campaignId;
    assert.equal(res.data.data.status, "draft");
    res = await owner.client.post(
      `/api/v1/ads-structure/campaigns/${campaignId}/submit`, {});
    assert.equal(res.status, 200, JSON.stringify(res.json));
    assert.equal(res.data.data.status, "pending_review");
    res = await owner.client.post(
      `/api/v1/ads-structure/campaigns/${campaignId}/fund`,
      { amountMinor: 1000, idempotencyKey: "fund-516" });
    assert.equal(res.status, 503, JSON.stringify(res.json));
    assert.equal(res.error.code, "PAYMENT_NOT_BOUND");
    res = await owner.client.get("/api/v1/admin/ads-structure/queue");
    assert.equal(res.status, 403, JSON.stringify(res.json));
    res = await student.client.get(
      "/api/v1/ads-structure/serve?placement=home_feed" +
      "&audience=adult&ageBand=adult");
    assert.equal(res.status, 200, JSON.stringify(res.json));
    assert.equal(res.data.data.served, false);

    // Analytics: owner reads counted zeros over the empty
    // recorded ledger and can record an event once
    // (duplicate never double-counts); a member is refused.
    res = await owner.client.get("/api/v1/analytics-core/overview");
    assert.equal(res.status, 200, JSON.stringify(res.json));
    assert.equal(res.data.data.empty, true);
    assert.ok(res.data.data.metrics.length > 0);
    assert.ok(res.data.data.metrics.every(
      (m) => m.source === "recorded_events"));
    assert.equal(res.data.portsBound.eventProducers, false);
    const event = { eventId: "evt-516", eventName: "lesson_started",
      subjectRef: "subj-516", scopeId: "course-1",
      day: "2026-12-20", dimensions: {} };
    res = await owner.client.post("/api/v1/analytics-core/events",
      event);
    assert.equal(res.status, 200, JSON.stringify(res.json));
    assert.equal(res.data.data.counted, true);
    res = await owner.client.post("/api/v1/analytics-core/events",
      event);
    assert.equal(res.status, 200, JSON.stringify(res.json));
    assert.equal(res.data.data.counted, false);
    res = await student.client.get("/api/v1/analytics-core/overview");
    assert.equal(res.status, 403, JSON.stringify(res.json));

    // Multi-vendor: owner applies (pending — no admin
    // grant approves by claim), listing/balance/payout
    // before approval are refused (no vendor, no money),
    // admin queue and internal sale refused.
    res = await owner.client.post("/api/v1/sellers/apply", {
      storeName: "জেটা দোকান", slug: "zeta-shop-516",
      description: "বর্ণনা", categories: ["general"],
    });
    assert.equal(res.status, 201, JSON.stringify(res.json));
    assert.equal(res.data.data.status, "pending");
    res = await owner.client.post("/api/v1/seller/listings", {
      title: "ডিজিটাল কোর্স", kind: "course",
      priceMinor: 5000, currency: "BDT",
    });
    assert.equal(res.status, 403, JSON.stringify(res.json));
    assert.equal(res.error.code, "VENDOR_NOT_APPROVED");
    res = await owner.client.get("/api/v1/seller/balance");
    assert.equal(res.status, 403, JSON.stringify(res.json));
    assert.equal(res.error.code, "VENDOR_NOT_APPROVED");
    res = await owner.client.post("/api/v1/seller/payouts",
      { amountMinor: 1000, currency: "BDT",
        idempotencyKey: "payout-516" });
    assert.equal(res.status, 403, JSON.stringify(res.json));
    assert.equal(res.error.code, "VENDOR_NOT_APPROVED");
    res = await owner.client.get("/api/v1/admin/sellers/applications");
    assert.equal(res.status, 403, JSON.stringify(res.json));
    res = await owner.client.post("/api/v1/internal/multi-vendor/sales",
      { orderId: "ord-516" });
    assert.equal(res.status, 403, JSON.stringify(res.json));

    // Membership: no plan exists without a platform grant
    // (counted-empty list, creation refused), entitlement
    // is honestly none, audit refuses tenant users.
    res = await student.client.get("/api/v1/memberships/plans");
    assert.equal(res.status, 200, JSON.stringify(res.json));
    assert.deepEqual(res.data.data.plans, []);
    assert.equal(res.data.portsBound.paymentPort, false);
    res = await owner.client.post("/api/v1/admin/memberships/plans", {
      nameBn: "পরিকল্পনা", nameEn: "Plan",
      prices: [{ currency: "BDT", interval: "month",
        amountMinor: 10000 }],
      entitlementKeys: ["course_access"], seatLimit: 1,
      graceDays: 7, status: "published",
    });
    assert.equal(res.status, 403, JSON.stringify(res.json));
    res = await student.client.get(
      "/api/v1/memberships/me/entitlements");
    assert.equal(res.status, 200, JSON.stringify(res.json));
    assert.equal(res.data.data.entitlement.entitled, false);
    assert.equal(res.data.data.entitlement.status, "none");
    res = await owner.client.get("/api/v1/memberships/audit");
    assert.equal(res.status, 403, JSON.stringify(res.json));

    // Booking: owner opens a paid slot, availability is
    // counted, body age claims are rejected loudly and an
    // unproven-age member cannot hold, stats refuse them.
    res = await owner.client.post("/api/v1/online-booking/slots", {
      kind: "online_session", titleBn: "গণিত সাক্ষাৎ",
      titleEn: "Maths session",
      startsAt: "2027-01-06T09:00:00Z",
      endsAt: "2027-01-06T10:00:00Z",
      capacity: 1, priceMinor: 50000, currency: "BDT",
      joinReference: "join-secret-516",
    });
    assert.equal(res.status, 201, JSON.stringify(res.json));
    const slotId = res.data.data.id;
    assert.equal(res.data.portsBound.paymentPort, false);
    assert.ok(!JSON.stringify(res.json).includes("join-secret-516"));
    res = await student.client.get(
      "/api/v1/online-booking/availability");
    assert.equal(res.status, 200, JSON.stringify(res.json));
    assert.equal(res.data.data.total, 1);
    res = await student.client.post(
      `/api/v1/online-booking/slots/${slotId}/hold`,
      { idempotencyKey: "hold-516", ageBand: "adult",
        guardianConsent: true });
    assert.equal(res.status, 400, JSON.stringify(res.json));
    assert.equal(res.error.code, "FORBIDDEN_FIELD");
    res = await student.client.post(
      `/api/v1/online-booking/slots/${slotId}/hold`,
      { idempotencyKey: "hold-516b" });
    assert.equal(res.status, 403, JSON.stringify(res.json));
    assert.equal(res.error.code, "CHILD_SAFETY");
    res = await student.client.get(
      "/api/v1/admin/online-booking/stats");
    assert.equal(res.status, 403, JSON.stringify(res.json));
    res = await owner.client.get("/api/v1/admin/online-booking/stats");
    assert.equal(res.status, 200, JSON.stringify(res.json));
  } finally { await app.close(); }
});
