/**
 * Steps 416-440 coordinator merge regression: earning
 * ledger, creator payout, review, freelance work, proposal
 * — 100 operations mounted once under earning/creator/
 * freelance, membership-derived roles with real teacher
 * proof, age claims from the child-safety store, audits
 * bound to the tenant chain, proposal jobPort bound to the
 * freelance-work store, freelance proposal stats counted
 * through the proposal service, creator-profile review
 * summary counted from published review rows, and payout
 * KYC/ledger/provider, review purchase-verification/
 * reputation, freelance payment-verification/escrow/
 * completion/consent and proposal escrow/reputation/
 * portfolio ports honestly unbound (honest 503, balance
 * null-unknown, aggregate average null — never fake
 * success, a paid payout, an escrow hold or an invented
 * rating). Earning internal posting/ops and review
 * purchase-refunded/moderation refuse every tenant user.
 * Real HTTP over createWiredApp, in-memory; live PostgreSQL
 * migration/RLS is NOT proven here. Customers 0, revenue
 * 0, pilot 0.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { createWiredApp } from "../wiring.js";
import {
  EARNING_LEDGER_ROUTE_PERMISSIONS,
  CREATOR_PAYOUT_ROUTE_PERMISSIONS,
  REVIEW_ROUTE_PERMISSIONS,
  FREELANCE_WORK_ROUTE_PERMISSIONS,
  PROPOSAL_ROUTE_PERMISSIONS,
} from "../wiring-steps-0416-0440.js";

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
  put(p, b = {}, o) { return this.req("PUT", p, { body: b, ...o }); }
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
  ...Object.entries(EARNING_LEDGER_ROUTE_PERMISSIONS),
  ...Object.entries(CREATOR_PAYOUT_ROUTE_PERMISSIONS),
  ...Object.entries(REVIEW_ROUTE_PERMISSIONS),
  ...Object.entries(FREELANCE_WORK_ROUTE_PERMISSIONS),
  ...Object.entries(PROPOSAL_ROUTE_PERMISSIONS),
].map(([key, permission]) => {
  const [method, path] = key.split(" ");
  return [method, path, permission];
});

test("416-440 routes mounted once with exact gates; anonymous refused", async () => {
  assert.equal(
    Object.keys(EARNING_LEDGER_ROUTE_PERMISSIONS).length, 18);
  assert.equal(
    Object.keys(CREATOR_PAYOUT_ROUTE_PERMISSIONS).length, 21);
  assert.equal(Object.keys(REVIEW_ROUTE_PERMISSIONS).length, 24);
  assert.equal(
    Object.keys(FREELANCE_WORK_ROUTE_PERMISSIONS).length, 24);
  assert.equal(Object.keys(PROPOSAL_ROUTE_PERMISSIONS).length, 13);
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
    for (const name of ["earning", "creator", "freelance"])
      assert.ok(summary.wired.includes(name), name);
    for (const phantom of ["earning-ledger", "creator-payout",
      "review", "reviews", "freelance-work", "proposal",
      "proposals", "jobs-board"])
      assert.ok(!summary.wired.includes(phantom), phantom);
    assert.deepEqual(summary.noEntry, []);
    assert.equal(summary.discovered, 49); // no new top-level module
    assert.equal(app.router.size, 3804); // +32 steps 991-1000, +86 steps 966-990, +115 steps 941-965, +120 steps 916-940, +106 steps 891-915, +94 steps 866-890, +98 steps 841-865, +96 steps 816-840, +93 steps 791-815, +69 steps 766-790, +86 steps 741-765, +93 steps 716-740, +104 steps 691-715, +76 steps 666-690, +93 steps 641-665, +69 steps 616-640, +81 steps 591-615, +90 steps 566-590, +97 steps 541-565, +89 steps 516-540, +77 steps 491-515, +87 steps 466-490, +96 steps 441-465, 1657 + 100
    const deletes = ALL.filter(([m]) => m === "DELETE")
      .map(([, p]) => p).sort();
    assert.deepEqual(deletes, [
      "/api/v1/reviews/:id",
      "/api/v1/reviews/:id/helpful",
      "/api/v1/reviews/:id/respond",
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
    // The jobs board literal is not shadowed by
    // GET /api/v1/jobs/:id (freelance work registers after
    // the marketplace modules).
    const board = await anon.get("/api/v1/jobs/board");
    assert.notEqual(board.status, 401, JSON.stringify(board.json));
    assert.deepEqual(app.services.earningLedgerWiring.portsBound,
      { audit: true, userPosting: false, opsSurface: false });
    assert.deepEqual(app.services.creatorPayoutWiring.portsBound,
      { audit: true, identity: false, ledger: false,
        provider: false, notifier: false });
    assert.deepEqual(app.services.reviewWiring.portsBound,
      { audit: true, purchasePort: false,
        reputationPort: false, moderatorGrant: false });
    assert.deepEqual(app.services.freelanceWorkWiring.portsBound,
      { audit: true, paymentVerification: false, escrow: false,
        completion: false, proposalStats: true,
        proposerConsent: false });
    assert.deepEqual(app.services.proposalWiring.portsBound,
      { jobPort: true, escrowPort: false,
        reputationPort: false, portfolioPort: false,
        internalAudit: true, auditChain: false });
  } finally { await app.close(); }
});

test("416-440 chain: honest blocked money, real counted rows", async () => {
  const app = await createWiredApp(
    { loadModuleCode: false, rateLimit: false });
  try {
    const { port } = await app.start(0);
    const base = `http://127.0.0.1:${port}`;
    const owner = await makeUser(base, "zeta416owner");
    const tenant = await makeTenant(owner, "zeta416school");
    const admin = await makeUser(base, "zeta416admin");
    await addMember(owner, tenant, admin, "admin");
    const staff = await makeUser(base, "zeta416staff");
    await addMember(owner, tenant, staff, "manager");
    const student = await makeUser(base, "zeta416student");
    await addMember(owner, tenant, student, "member");

    // Earning ledger: own summary is a counted empty ledger;
    // internal posting and ops surfaces refuse every tenant
    // user (owner included), so money is never user-posted.
    let res = await staff.client.get("/api/v1/me/earnings");
    assert.equal(res.status, 200, JSON.stringify(res.json));
    assert.equal(res.data.data.creatorId, staff.id);
    assert.equal(res.data.data.entryCount, 0);
    assert.equal(res.data.data.availableMinor, 0);
    assert.equal(res.data.data.payoutEligibleMinor, 0);
    assert.equal(res.data.portsBound.userPosting, false);
    res = await owner.client.post("/api/v1/internal/earnings/sales", {
      creatorId: staff.id, grossMinor: 100000, currency: "BDT",
      feeBps: 1000, policyVersion: "p1", sourceType: "order",
      sourceId: "o1", sourceEventId: "e1",
    });
    assert.equal(res.status, 403, JSON.stringify(res.json));
    res = await owner.client.get(
      `/api/v1/ops/earnings/summary?creatorId=${staff.id}`);
    assert.equal(res.status, 403, JSON.stringify(res.json));
    res = await admin.client.post("/api/v1/ops/earnings/adjustments", {
      creatorId: staff.id, currency: "BDT", amountMinor: 5000,
      direction: "credit", reasonCode: "goodwill",
      reason: "test", sourceType: "manual", sourceId: "a1",
      policyVersion: "p1",
    });
    assert.equal(res.status, 403, JSON.stringify(res.json));
    res = await staff.client.get("/api/v1/me/earnings");
    assert.equal(res.data.data.entryCount, 0);

    // Creator payout: raw destination refused loudly, valid
    // token still blocked by unbound KYC (honest 503),
    // balance null-unknown, request blocked, ops queue is
    // institution_admin/owner only, nothing marked paid.
    res = await staff.client.post("/api/v1/me/payout-methods", {
      kind: "mobile_wallet", destinationRef: "tok_provider_1",
      last4: "1234", accountNumber: "12345678901",
    });
    assert.equal(res.status, 422, JSON.stringify(res.json));
    assert.equal(res.error.code, "RAW_DESTINATION_FORBIDDEN");
    res = await staff.client.post("/api/v1/me/payout-methods", {
      kind: "mobile_wallet", destinationRef: "tok_provider_1",
      last4: "1234", idempotencyKey: "method-416-a",
    });
    assert.equal(res.status, 503, JSON.stringify(res.json));
    assert.equal(res.error.code, "KYC_UNAVAILABLE");
    res = await staff.client.get("/api/v1/me/payout-balance");
    assert.equal(res.status, 200, JSON.stringify(res.json));
    assert.equal(res.data.data.available, false);
    assert.equal(res.data.data.eligibleMinor, null);
    assert.equal(res.data.data.providerBound, false);
    assert.equal(res.data.portsBound.provider, false);
    assert.equal(res.data.portsBound.identity, false);
    res = await staff.client.post("/api/v1/me/payouts", {
      methodId: "method-x", amountMinor: 50000, currency: "BDT",
      idempotencyKey: "payout-416-a", paid: true,
    });
    assert.equal(res.status, 422, JSON.stringify(res.json));
    res = await staff.client.post("/api/v1/me/payouts", {
      methodId: "method-x", amountMinor: 50000, currency: "BDT",
      idempotencyKey: "payout-416-a",
    });
    assert.equal(res.status, 503, JSON.stringify(res.json));
    assert.equal(res.error.code, "KYC_UNAVAILABLE");
    res = await staff.client.get("/api/v1/me/payouts");
    assert.deepEqual(res.data.data, []);
    // Screen literal is not captured as a payout id.
    res = await staff.client.get("/api/v1/me/payouts/screen");
    assert.equal(res.status, 200, JSON.stringify(res.json));
    res = await admin.client.get("/api/v1/ops/payouts");
    assert.equal(res.status, 200, JSON.stringify(res.json));
    assert.deepEqual(res.data.data, []);
    res = await student.client.get("/api/v1/ops/payouts");
    assert.equal(res.status, 403, JSON.stringify(res.json));

    // Review: purchase verification unbound (honest 503),
    // aggregate counted 0 / average null, moderation and
    // purchase-refunded refuse tenant users.
    res = await student.client.post("/api/v1/reviews", {
      productId: "prod-416", purchaseRef: "orders/abc-416",
      rating: 5, body: "ভালো পণ্য", locale: "bn",
      averageRating: 5,
    });
    assert.equal(res.status, 422, JSON.stringify(res.json));
    res = await student.client.post("/api/v1/reviews", {
      productId: "prod-416", purchaseRef: "orders/abc-416",
      rating: 5, body: "ভালো পণ্য", locale: "bn",
    });
    assert.equal(res.status, 503, JSON.stringify(res.json));
    assert.equal(res.error.code, "PURCHASE_VERIFICATION_UNAVAILABLE");
    res = await student.client.get("/api/v1/products/prod-416/reviews");
    assert.equal(res.status, 200, JSON.stringify(res.json));
    assert.equal(res.data.data.aggregate.count, 0);
    assert.equal(res.data.data.aggregate.average, null);
    assert.deepEqual(res.data.data.reviews, []);
    assert.equal(res.data.portsBound.purchasePort, false);
    res = await student.client.get("/api/v1/reviews/mine");
    assert.deepEqual(res.data.data, []);
    res = await admin.client.get("/api/v1/reviews/moderation-queue");
    assert.equal(res.status, 403, JSON.stringify(res.json));
    res = await admin.client.post("/api/v1/reviews/purchase-refunded",
      { purchaseId: "purchase-416" });
    assert.equal(res.status, 403, JSON.stringify(res.json));

    // Freelance work: draft created (audit chain append
    // succeeds), publish honestly blocked (no recorded adult
    // verification; payment verification also unbound), job
    // stays draft and invisible to other members, escrow
    // never claimed funded.
    res = await staff.client.post("/api/v1/jobs", {
      titleBn: "লোগো নকশা দরকার", titleEn: "Logo design needed",
      descriptionBn: "আমাদের ডিজিটাল দোকানের জন্য লোগো বানাতে হবে।",
      descriptionEn: "Design a logo for our digital shop.",
      deliveryCriteriaBn: "SVG ও PNG ফাইল, দুইবার সংশোধন।",
      deliveryCriteriaEn: "SVG and PNG files, two revisions.",
      category: "logo-and-branding",
      skills: ["logo-design", "illustrator"],
      languages: ["bn", "en"], budgetType: "fixed",
      budgetMinor: 500000, currency: "BDT",
      milestones: [
        { titleBn: "খসড়া", titleEn: "Draft",
          criteriaBn: "তিনটি ধারণা", criteriaEn: "Three concepts",
          amountMinor: 200000 },
        { titleBn: "চূড়ান্ত", titleEn: "Final",
          criteriaBn: "চূড়ান্ত ফাইল", criteriaEn: "Final files",
          amountMinor: 300000 },
      ],
      proposalDeadline: "2027-01-10T00:00:00.000Z",
      deliveryDeadline: "2027-01-20T00:00:00.000Z",
      escrowFunded: true,
    });
    assert.equal(res.status, 422, JSON.stringify(res.json));
    res = await staff.client.post("/api/v1/jobs", {
      titleBn: "লোগো নকশা দরকার", titleEn: "Logo design needed",
      descriptionBn: "আমাদের ডিজিটাল দোকানের জন্য লোগো বানাতে হবে।",
      descriptionEn: "Design a logo for our digital shop.",
      deliveryCriteriaBn: "SVG ও PNG ফাইল, দুইবার সংশোধন।",
      deliveryCriteriaEn: "SVG and PNG files, two revisions.",
      category: "logo-and-branding",
      skills: ["logo-design", "illustrator"],
      languages: ["bn", "en"], budgetType: "fixed",
      budgetMinor: 500000, currency: "BDT",
      milestones: [
        { titleBn: "খসড়া", titleEn: "Draft",
          criteriaBn: "তিনটি ধারণা", criteriaEn: "Three concepts",
          amountMinor: 200000 },
        { titleBn: "চূড়ান্ত", titleEn: "Final",
          criteriaBn: "চূড়ান্ত ফাইল", criteriaEn: "Final files",
          amountMinor: 300000 },
      ],
      proposalDeadline: "2027-01-10T00:00:00.000Z",
      deliveryDeadline: "2027-01-20T00:00:00.000Z",
      idempotencyKey: "job-416-a",
    });
    assert.equal(res.status, 201, JSON.stringify(res.json));
    const jobId = res.data.id;
    assert.equal(res.data.status, "draft");
    assert.equal(res.data.paymentVerified, false);
    assert.equal(res.data.escrow.fundingStatus,
      "pending_not_connected");
    assert.equal(res.data.portsBound.escrow, false);
    assert.equal(res.data.portsBound.proposalStats, true);
    res = await staff.client.post(`/api/v1/jobs/${jobId}/publish`, {});
    assert.equal(res.status, 403, JSON.stringify(res.json));
    assert.equal(res.error.code, "ADULT_VERIFICATION_REQUIRED");
    res = await staff.client.get(`/api/v1/jobs/${jobId}`);
    assert.equal(res.data.status, "draft");
    res = await student.client.get(`/api/v1/jobs/${jobId}`);
    assert.equal(res.status, 404, JSON.stringify(res.json));
    res = await student.client.get("/api/v1/jobs");
    assert.equal(res.status, 200, JSON.stringify(res.json));
    assert.equal(res.data.total, 0);
    res = await staff.client.get("/api/v1/jobs/mine");
    assert.equal(res.data.total, 1);
    // Owner moderates others' jobs only; own job refused.
    res = await staff.client.post(`/api/v1/jobs/${jobId}/hold`,
      { reasonCode: "review", reason: "check" });
    assert.equal(res.status, 403, JSON.stringify(res.json));

    // Proposal: jobPort reads the real freelance-work store,
    // so a draft job is honestly not open; write screen
    // works; unknown proposal is NOT_FOUND; escrow unbound.
    res = await student.client.post(
      `/api/v1/jobs/${jobId}/proposals`, {
        coverBn: "আমি এই কাজটি করতে পারব।",
        totalMinor: 450000, currency: "BDT",
        milestones: [
          { titleBn: "খসড়া", amountMinor: 200000 },
          { titleBn: "চূড়ান্ত", amountMinor: 250000 },
        ],
        deliveryDays: 7, revisions: 2,
        idempotencyKey: "proposal-416-a",
      });
    assert.equal(res.status, 409, JSON.stringify(res.json));
    assert.equal(res.error.code, "JOB_NOT_OPEN");
    res = await student.client.get("/api/v1/proposals/write-screen");
    assert.equal(res.status, 200, JSON.stringify(res.json));
    assert.equal(res.data.data.screen, "proposal_write");
    assert.equal(res.data.portsBound.jobPort, true);
    assert.equal(res.data.portsBound.escrowPort, false);
    res = await student.client.get("/api/v1/proposals/nope-416");
    assert.equal(res.status, 404, JSON.stringify(res.json));
    res = await staff.client.post("/api/v1/proposals/nope-416/accept",
      { consent: true });
    assert.equal(res.status, 404, JSON.stringify(res.json));
  } finally { await app.close(); }
});
