/**
 * Steps 391-415 coordinator merge regression: checkout, order,
 * refund flow, creator profile, publishing — 88 operations
 * mounted once under shop/creator, membership-derived roles
 * with real teacher proof, age claims from the child-safety
 * store, checkout catalog bound to the real product-catalog
 * store, checkout/order/creator-profile/publishing audit
 * sinks bound to the tenant chain, creator-profile works
 * bound to published publications and completed-order count
 * to fulfilled orders (counted from recorded rows), refund
 * grant names mapped from real tenant grants (no new RBAC
 * code), order creation host-checkout-internal (no user role
 * can claim a payment into existence), and payment/
 * entitlement/refund/export/review/verification/file-delivery
 * ports honestly unbound (pending_payment, honest 503, no
 * invented refund policy — never fake success, a granted
 * entitlement, a fabricated rating/badge or an invented file
 * link). Real HTTP over createWiredApp, in-memory; live
 * PostgreSQL migration/RLS is NOT proven here. Customers 0,
 * revenue 0, pilot 0.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { createWiredApp } from "../wiring.js";
import {
  CHECKOUT_ROUTE_PERMISSIONS,
  ORDER_ROUTE_PERMISSIONS,
  REFUND_FLOW_ROUTE_PERMISSIONS,
  CREATOR_PROFILE_ROUTE_PERMISSIONS,
  PUBLISHING_ROUTE_PERMISSIONS,
} from "../wiring-steps-0391-0415.js";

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
  ...Object.entries(CHECKOUT_ROUTE_PERMISSIONS),
  ...Object.entries(ORDER_ROUTE_PERMISSIONS),
  ...Object.entries(REFUND_FLOW_ROUTE_PERMISSIONS),
  ...Object.entries(CREATOR_PROFILE_ROUTE_PERMISSIONS),
  ...Object.entries(PUBLISHING_ROUTE_PERMISSIONS),
].map(([key, permission]) => {
  const [method, path] = key.split(" ");
  return [method, path, permission];
});

test("391-415 routes mounted once with exact gates; anonymous refused", async () => {
  assert.equal(Object.keys(CHECKOUT_ROUTE_PERMISSIONS).length, 14);
  assert.equal(Object.keys(ORDER_ROUTE_PERMISSIONS).length, 20);
  assert.equal(Object.keys(REFUND_FLOW_ROUTE_PERMISSIONS).length, 10);
  assert.equal(
    Object.keys(CREATOR_PROFILE_ROUTE_PERMISSIONS).length, 16);
  assert.equal(Object.keys(PUBLISHING_ROUTE_PERMISSIONS).length, 28);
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
    const summary = app.registry.summary();
    for (const name of ["shop", "creator"])
      assert.ok(summary.wired.includes(name), name);
    for (const phantom of ["checkout", "order", "refund-flow",
      "creator-profile", "publishing", "creators", "publications",
      "refunds", "orders"])
      assert.ok(!summary.wired.includes(phantom), phantom);
    assert.deepEqual(summary.noEntry, []);
    assert.equal(summary.discovered, 49); // no new top-level module
    assert.equal(app.router.size, 3804); // +32 steps 991-1000, +86 steps 966-990, +115 steps 941-965, +120 steps 916-940, +106 steps 891-915, +94 steps 866-890, +98 steps 841-865, +96 steps 816-840, +93 steps 791-815, +69 steps 766-790, +86 steps 741-765, +93 steps 716-740, +104 steps 691-715, +76 steps 666-690, +93 steps 641-665, +69 steps 616-640, +81 steps 591-615, +90 steps 566-590, +97 steps 541-565, +89 steps 516-540, +77 steps 491-515, +87 steps 466-490, +96 steps 441-465, +100 steps 416-440, 1569 + 88
    const deletes = ALL.filter(([m]) => m === "DELETE")
      .map(([, p]) => p).sort();
    assert.deepEqual(deletes, [
      "/api/v1/checkout/cart/items/:productId",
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
    assert.deepEqual(app.services.checkoutWiring.portsBound,
      { catalog: true, payment: false, entitlements: false,
        audit: true });
    assert.deepEqual(app.services.orderWiring.portsBound,
      { userOrderCreation: false, paymentVerifier: false,
        entitlement: false, refundProcessor: false,
        receiptExporter: false, audit: true });
    assert.deepEqual(app.services.refundFlowWiring.portsBound,
      { reviewerGrant: true, orderPort: false,
        providerPort: false, ledgerPort: false,
        entitlementPort: false, internalAudit: true,
        auditChain: false });
    assert.deepEqual(app.services.creatorProfileWiring.portsBound,
      { audit: true, works: true, reviews: true, sales: true,
        verification: false });
    assert.deepEqual(app.services.publishingWiring.portsBound,
      { audit: true, entitlements: false, fileDelivery: false });
  } finally { await app.close(); }
});

test("391-415 chain: real catalog rows, honest blocked money", async () => {
  const app = await createWiredApp(
    { loadModuleCode: false, rateLimit: false });
  try {
    const { port } = await app.start(0);
    const base = `http://127.0.0.1:${port}`;
    const owner = await makeUser(base, "zeta391owner");
    const tenant = await makeTenant(owner, "zeta391school");
    const admin = await makeUser(base, "zeta391admin");
    await addMember(owner, tenant, admin, "admin");
    const staff = await makeUser(base, "zeta391staff");
    await addMember(owner, tenant, staff, "manager");
    const student = await makeUser(base, "zeta391student");
    await addMember(owner, tenant, student, "member");

    // Real published product (steps 386-390 store) is the
    // checkout catalog truth.
    let res = await staff.client.post("/api/v1/store/products", {
      slug: "ebook-391", titleBn: "ইবুক ৩৯১",
      titleEn: "Ebook 391", descriptionBn: "বিবরণ",
      descriptionEn: "Description", kind: "document",
      priceMinor: 50000, currency: "BDT",
      licenceTermsBn: "ব্যক্তিগত ব্যবহার",
      licenceTermsEn: "Personal use", audience: "all_ages",
      rightsBasis: "own_work", rightsStatement: "নিজের তৈরি",
    });
    assert.equal(res.status, 201, JSON.stringify(res.json));
    const productId = res.data.data.id;
    res = await staff.client.post(
      `/api/v1/store/products/${productId}/assets`, {
        assetRef: "files/ebook-391", fileName: "book.pdf",
        mimeType: "application/pdf", sizeBytes: 12345,
        checksumSha256: "b".repeat(64),
      });
    assert.equal(res.status, 201, JSON.stringify(res.json));
    await staff.client.post(
      `/api/v1/store/products/${productId}/publish`, {});
    res = await admin.client.post(
      `/api/v1/store/products/${productId}/review`,
      { decision: "approve" });
    assert.equal(res.status, 200, JSON.stringify(res.json));
    assert.equal(res.data.data.status, "published");

    // Checkout: client amount refused loudly, cart total is
    // the recorded server price, session pending_payment,
    // pay honest 503 (entitlement port unbound checked before
    // any verification), access never granted.
    res = await student.client.post("/api/v1/checkout/cart/items",
      { productId, quantity: 1, priceMinor: 1 });
    assert.equal(res.status, 422, JSON.stringify(res.json));
    assert.equal(res.error.code, "CLIENT_AMOUNT_FORBIDDEN");
    res = await student.client.post("/api/v1/checkout/cart/items",
      { productId, quantity: 2, role: "seller" });
    assert.equal(res.status, 200, JSON.stringify(res.json));
    res = await student.client.get("/api/v1/checkout/cart");
    assert.equal(res.status, 200, JSON.stringify(res.json));
    assert.equal(res.data.data.subtotalMinor, 100000);
    assert.equal(res.data.portsBound.catalog, true);
    assert.equal(res.data.portsBound.payment, false);
    res = await staff.client.post("/api/v1/checkout/cart/items",
      { productId, quantity: 1 });
    assert.equal(res.status, 403, JSON.stringify(res.json));
    assert.equal(res.error.code, "SELF_PURCHASE_FORBIDDEN");
    res = await student.client.post("/api/v1/checkout/sessions",
      { idempotencyKey: "sess-391-a", totalMinor: 1 });
    assert.equal(res.status, 422, JSON.stringify(res.json));
    res = await student.client.post("/api/v1/checkout/sessions",
      { idempotencyKey: "sess-391-a" });
    assert.equal(res.status, 201, JSON.stringify(res.json));
    const session = res.data.data;
    assert.equal(session.status, "pending_payment");
    assert.equal(session.totalMinor, 100000);
    assert.equal(session.accessGranted, false);
    res = await student.client.post(
      `/api/v1/checkout/sessions/${session.id}/pay`,
      { paymentRef: "pay-391", idempotencyKey: "pay-391-a",
        status: "paid", accessGranted: true });
    assert.equal(res.status, 503, JSON.stringify(res.json));
    assert.equal(res.error.code, "ENTITLEMENT_PORT_UNBOUND");
    res = await student.client.get(
      `/api/v1/checkout/sessions/${session.id}`);
    assert.equal(res.data.data.status, "pending_payment");
    assert.equal(res.data.data.accessGranted, false);
    assert.ok(!JSON.stringify(res.json).includes("pay-391\""));
    // Other buyer scope: staff cannot read the session.
    res = await staff.client.get(
      `/api/v1/checkout/sessions/${session.id}`);
    assert.equal(res.status, 404, JSON.stringify(res.json));

    // Order: no user role creates one (host-checkout-internal),
    // lists are honestly empty, receipt/access NOT_FOUND.
    res = await student.client.post("/api/v1/orders", {
      buyerId: student.id, sellerId: staff.id,
      checkoutRef: session.id, paymentRef: "pay-391",
      currency: "BDT", totalMinor: 100000,
      items: [{ productId, productVersion: "1",
        titleBn: "ইবুক ৩৯১", titleEn: "Ebook 391",
        deliveryType: "download", quantity: 2,
        unitPriceMinor: 50000 }],
      idempotencyKey: "order-391-a",
    });
    assert.equal(res.status, 403, JSON.stringify(res.json));
    res = await owner.client.post("/api/v1/orders", {
      buyerId: student.id, sellerId: staff.id,
      checkoutRef: session.id, paymentRef: "pay-391",
      currency: "BDT", totalMinor: 100000, items: [],
      idempotencyKey: "order-391-b",
    });
    assert.equal(res.status, 403, JSON.stringify(res.json));
    res = await student.client.get("/api/v1/orders/me");
    assert.equal(res.status, 200, JSON.stringify(res.json));
    assert.deepEqual(res.data.data, []);
    assert.equal(res.data.portsBound.userOrderCreation, false);
    res = await student.client.get("/api/v1/orders/nope/receipt");
    assert.equal(res.status, 404, JSON.stringify(res.json));

    // Refund flow: no policy-bearing order source bound, so
    // creation is honestly not refundable (no invented
    // policy); list empty; audit grant from tenant.audit.read
    // (admin) but not for a plain member.
    res = await student.client.post("/api/v1/refunds", {
      orderId: "order-x", amountMinor: 50000,
      reasonCode: "not_as_described",
      idempotencyKey: "refund-391-a",
    });
    assert.equal(res.status, 422, JSON.stringify(res.json));
    assert.equal(res.error.code, "ORDER_NOT_REFUNDABLE");
    res = await student.client.get("/api/v1/refunds");
    assert.equal(res.status, 200, JSON.stringify(res.json));
    assert.deepEqual(res.data.data, { refunds: [], total: 0 });
    assert.equal(res.data.portsBound.orderPort, false);
    assert.equal(res.data.portsBound.providerPort, false);

    // Publishing: staff creator, self-review refused, non-owner
    // admin approves to published, public view hides fileRef/
    // rights/fee split, delivery honest 503.
    res = await student.client.post("/api/v1/publications", {
      slug: "buyer-pub-391", titleBn: "ক্রেতার প্রকাশনা",
      titleEn: "Buyer Publication",
    });
    assert.equal(res.status, 403, JSON.stringify(res.json));
    res = await staff.client.post("/api/v1/publications", {
      slug: "bangla-ebook-391", titleBn: "বাংলা ইবুক",
      titleEn: "Bangla Ebook", descriptionBn: "বিবরণ",
      descriptionEn: "Description", kind: "ebook",
      category: "education", fileRef: "files/pub-391",
      priceMinor: 30000, currency: "BDT", creatorShareBps: 7000,
      licenceTermsBn: "ব্যক্তিগত ব্যবহার",
      licenceTermsEn: "Personal use", audience: "all_ages",
      rightsBasis: "own_work", rightsStatement: "নিজের তৈরি",
      salesCount: 999,
    });
    assert.equal(res.status, 422, JSON.stringify(res.json));
    res = await staff.client.post("/api/v1/publications", {
      slug: "bangla-ebook-391", titleBn: "বাংলা ইবুক",
      titleEn: "Bangla Ebook", descriptionBn: "বিবরণ",
      descriptionEn: "Description", kind: "ebook",
      category: "education", fileRef: "files/pub-391",
      priceMinor: 30000, currency: "BDT", creatorShareBps: 7000,
      licenceTermsBn: "ব্যক্তিগত ব্যবহার",
      licenceTermsEn: "Personal use", audience: "all_ages",
      rightsBasis: "own_work", rightsStatement: "নিজের তৈরি",
    });
    assert.equal(res.status, 201, JSON.stringify(res.json));
    const pubId = res.data.data.id;
    res = await staff.client.post(
      `/api/v1/publications/${pubId}/submit`, {});
    assert.equal(res.status, 200, JSON.stringify(res.json));
    res = await staff.client.post(
      `/api/v1/publications/${pubId}/review`,
      { decision: "approve" });
    assert.equal(res.status, 403, JSON.stringify(res.json));
    assert.equal(res.error.code, "SELF_REVIEW_FORBIDDEN");
    res = await student.client.post(
      `/api/v1/publications/${pubId}/review`,
      { decision: "approve" });
    assert.equal(res.status, 403, JSON.stringify(res.json));
    res = await admin.client.post(
      `/api/v1/publications/${pubId}/review`,
      { decision: "approve" });
    assert.equal(res.status, 200, JSON.stringify(res.json));
    assert.equal(res.data.data.status, "published");
    res = await student.client.get(
      "/api/v1/publications/bangla-ebook-391");
    assert.equal(res.status, 200, JSON.stringify(res.json));
    assert.equal(res.data.data.priceMinor, 30000);
    assert.ok(!JSON.stringify(res.json).includes("files/pub-391"));
    assert.ok(!JSON.stringify(res.json).includes("creatorShareBps"));
    assert.ok(!JSON.stringify(res.json).includes("salesCount"));
    res = await student.client.post(
      `/api/v1/publications/${pubId}/file-delivery`, {});
    assert.equal(res.status, 503, JSON.stringify(res.json));
    assert.equal(res.error.code, "ENTITLEMENT_UNAVAILABLE");
    // Publish-due is ops-only; no tenant user is platform ops.
    res = await admin.client.post(
      "/api/v1/publications/publish-due", {});
    assert.equal(res.status, 403, JSON.stringify(res.json));

    // Creator profile: staff publishes, public view carries
    // the real published work and a counted 0 completed
    // orders, reviewSummary null (no review store), fake
    // follower field refused, badge decision honest 503
    // (verification port unbound), slug change redirects.
    res = await staff.client.patch("/api/v1/me/creator-profile", {
      slug: "staff-creator-391",
      displayNameBn: "রফিক হাসান", displayNameEn: "Rafiq Hasan",
      headlineBn: "গণিত শিক্ষক", headlineEn: "Mathematics teacher",
      bioBn: "দশ বছর ধরে গণিত পড়াই।",
      bioEn: "Teaching mathematics for years.",
      skills: [{ bn: "বীজগণিত", en: "Algebra" }],
      languages: ["bn", "en"], followerCount: 9999,
    });
    assert.equal(res.status, 422, JSON.stringify(res.json));
    res = await staff.client.patch("/api/v1/me/creator-profile", {
      slug: "staff-creator-391",
      displayNameBn: "রফিক হাসান", displayNameEn: "Rafiq Hasan",
      headlineBn: "গণিত শিক্ষক", headlineEn: "Mathematics teacher",
      bioBn: "দশ বছর ধরে গণিত পড়াই।",
      bioEn: "Teaching mathematics for years.",
      skills: [{ bn: "বীজগণিত", en: "Algebra" }],
      languages: ["bn", "en"],
    });
    assert.equal(res.status, 200, JSON.stringify(res.json));
    const profileId = res.data.data.id;
    res = await student.client.get(
      "/api/v1/creators/staff-creator-391");
    assert.equal(res.status, 404, JSON.stringify(res.json));
    res = await staff.client.post(
      "/api/v1/me/creator-profile/publish", {});
    assert.equal(res.status, 200, JSON.stringify(res.json));
    res = await student.client.get(
      "/api/v1/creators/staff-creator-391");
    assert.equal(res.status, 200, JSON.stringify(res.json));
    assert.equal(res.data.data.displayNameEn, "Rafiq Hasan");
    assert.equal(res.data.data.worksAvailable, true);
    assert.equal(res.data.data.works.length, 1);
    assert.equal(res.data.data.works[0].slug, "bangla-ebook-391");
    assert.equal(res.data.data.completedOrders, 0);
    // Steps 426-430 review store now bound: counted summary,
    // average null when no published review exists.
    assert.deepEqual(res.data.data.reviewSummary,
      { count: 0, average: null });
    assert.ok(!JSON.stringify(res.json).includes("followerCount"));
    assert.equal(res.data.portsBound.reviews, true);
    assert.equal(res.data.portsBound.verification, false);
    res = await staff.client.post(
      "/api/v1/me/creator-profile/verification",
      { level: "identity", evidenceRef: "evidence/391",
        idempotencyKey: "ver-391-a" });
    assert.equal(res.status, 201, JSON.stringify(res.json));
    const verificationId = res.data.data.id;
    res = await admin.client.post(
      `/api/v1/ops/creator-profiles/${profileId}` +
      `/verification/${verificationId}/decision`,
      { decision: "approve" });
    assert.equal(res.status, 503, JSON.stringify(res.json));
    res = await staff.client.patch("/api/v1/me/creator-profile",
      { slug: "rafiq-math-391" });
    assert.equal(res.status, 200, JSON.stringify(res.json));
    res = await student.client.get(
      "/api/v1/creators/staff-creator-391");
    assert.equal(res.status, 308, JSON.stringify(res.json));
    assert.equal(res.headers.get("location"),
      "/api/v1/creators/rafiq-math-391");
  } finally { await app.close(); }
});
