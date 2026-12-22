/**
 * Steps 966-990 coordinator merge regression:
 * seo, template verification, scope gate,
 * crowdfunding legal gate, site permission — 86
 * operations mounted once under platform,
 * membership and child-safety age band/class
 * re-read per request (unknown age is never proven
 * adult), staff grant never bound or minted from a
 * self-claimed identity = denied (no tenant user
 * is super_admin, staff, qa, verifier,
 * ops_observer, moderator or policy_reviewer;
 * template/scope admin surfaces refuse tenant
 * users), no audit sink port exists in these
 * modules (internal append-only audit, auditChain
 * false, audit rows and stats own-tenant only —
 * template-verification audit/stats were unfiltered
 * and were tenant-filtered at merge with a new
 * test), and submission, scan, classifier,
 * legal/payment and ownership/delivery/revocation
 * ports honestly unbound (sitemap not_submitted,
 * validation unverified, unknown kinds fail-closed,
 * legal pending with no money-taking route at all,
 * bootstrap OWNERSHIP_UNKNOWN). The scope gate
 * follows Midul's corrected scope over real HTTP
 * below: the physical goods store (and hotel) are
 * allowed without any port, dating is blocked, and
 * no module carries a digital-only bar. Exact/
 * pattern/literal-parameter collisions against the
 * live surface and inside counted zero; one DELETE
 * (site member removal). The site below is seeded
 * by binding the ownership port directly on the
 * service, then removing it again — every
 * assertion after seeding runs over real HTTP
 * through createWiredApp, in-memory. Live
 * PostgreSQL migration/RLS is NOT proven here.
 * Customers 0, revenue 0, pilot 0.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { createWiredApp } from "../wiring.js";
import {
  SEO_ROUTE_PERMISSIONS,
  TEMPLATE_VERIFICATION_ROUTE_PERMISSIONS,
  SCOPE_GATE_ROUTE_PERMISSIONS,
  CROWDFUNDING_GATE_ROUTE_PERMISSIONS,
  SITE_PERMISSION_ROUTE_PERMISSIONS,
} from "../wiring-steps-0966-0990.js";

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
  delete(p, o) { return this.req("DELETE", p, o); }
  put(p, b = {}, o) { return this.req("PUT", p, { body: b, ...o }); }
  patch(p, b = {}, o) { return this.req("PATCH", p, { body: b, ...o }); }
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
  ...Object.entries(SEO_ROUTE_PERMISSIONS),
  ...Object.entries(TEMPLATE_VERIFICATION_ROUTE_PERMISSIONS),
  ...Object.entries(SCOPE_GATE_ROUTE_PERMISSIONS),
  ...Object.entries(CROWDFUNDING_GATE_ROUTE_PERMISSIONS),
  ...Object.entries(SITE_PERMISSION_ROUTE_PERMISSIONS),
].map(([key, permission]) => {
  const [method, path] = key.split(" ");
  return [method, path, permission];
});

test("966-990 routes mounted once with exact gates; anonymous refused", async () => {
  assert.equal(Object.keys(SEO_ROUTE_PERMISSIONS).length, 16);
  assert.equal(Object.keys(
    TEMPLATE_VERIFICATION_ROUTE_PERMISSIONS).length, 11);
  assert.equal(
    Object.keys(SCOPE_GATE_ROUTE_PERMISSIONS).length, 19);
  assert.equal(Object.keys(
    CROWDFUNDING_GATE_ROUTE_PERMISSIONS).length, 18);
  assert.equal(Object.keys(
    SITE_PERMISSION_ROUTE_PERMISSIONS).length, 22);
  assert.equal(new Set(ALL.map(([m, p]) => `${m} ${p}`)).size, 86);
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
    assert.ok(summary.wired.includes("platform"), "platform");
    for (const phantom of ["seo", "template-verification",
      "scope-gate", "crowdfunding-gate", "site-permission"])
      assert.ok(!summary.wired.includes(phantom), phantom);
    assert.deepEqual(summary.noEntry, []);
    assert.equal(summary.discovered, 49); // no new top-level module
    assert.equal(app.router.size, 3804); // 3772 + 32
    assert.equal(ALL.filter(([m]) => m === "DELETE").length, 1);

    const { port } = await app.start(0);
    const base = `http://127.0.0.1:${port}`;
    const anon = new Client(base);
    for (const [method, path] of ALL) {
      const concrete = path.replace(/:[A-Za-z]+/g, "x");
      const res = await anon.req(method, concrete,
        { body: method === "GET" ? undefined : {} });
      assert.equal(res.status, 401, `${method} ${path}: ${res.status}`);
    }
    assert.deepEqual(app.services.seoWiring.portsBound,
      { submissionPort: false, staffGrant: false,
        internalAudit: true, auditChain: false });
    assert.deepEqual(
      app.services.templateVerificationWiring.portsBound,
      { scanPort: false, opsObserver: false,
        superAdmin: false, staffGrant: false,
        internalAudit: true, auditChain: false });
    assert.deepEqual(app.services.scopeGateWiring.portsBound,
      { classifierPort: false, moderator: false,
        policyReviewer: false, superAdmin: false,
        staffGrant: false, physicalCommerceAllowed: true,
        internalAudit: true, auditChain: false });
    assert.deepEqual(
      app.services.crowdfundingGateWiring.portsBound,
      { legalVerificationPort: false, paymentPort: false,
        staffGrant: false, legalAdvice: false,
        lawfulnessClaimed: false, fundsCollected: false,
        fundsMoved: false, internalAudit: true,
        auditChain: false });
    assert.deepEqual(
      app.services.sitePermissionWiring.portsBound,
      { siteOwnershipPort: false,
        invitationDeliveryPort: false,
        sessionRevocationPort: false, staffGrant: false,
        internalAudit: true, auditChain: false });
  } finally { await app.close(); }
});

test("966-990 chain: physical store allowed, honest blocked ports, staff denied", async () => {
  const app = await createWiredApp(
    { loadModuleCode: false, rateLimit: false });
  try {
    const { port } = await app.start(0);
    const base = `http://127.0.0.1:${port}`;
    const owner = await makeUser(base, "zeta966owner");
    const tenant = await makeTenant(owner, "zeta966school");
    const student = await makeUser(base, "zeta966student");
    await addMember(owner, tenant, student, "member");
    const admin2 = await makeUser(base, "zeta966admin");
    await addMember(owner, tenant, admin2, "admin");
    const manager = await makeUser(base, "zeta966manager");
    await addMember(owner, tenant, manager, "manager");
    const member2 = await makeUser(base, "zeta966member");
    await addMember(owner, tenant, member2, "member");
    const viewer = await makeUser(base, "zeta966viewer");
    await addMember(owner, tenant, viewer, "viewer");

    // SEO: a member cannot write meta; the manager
    // (editor) writes it, the tenant admin sets the
    // origin, rebuild stays not_submitted (submission
    // port unbound, no indexing claim), audit/stats
    // refuse the member and answer the tenant admin.
    const pageDef = { urlPath: "/bn/fraction-basics",
      visibility: "public",
      titleBn: "ভগ্নাংশের মূল ধারণা", titleEn: "Fraction basics",
      descriptionBn: "ষষ্ঠ শ্রেণির জন্য ভগ্নাংশের সহজ পাঠ।",
      descriptionEn: "An easy fraction lesson for class six." };
    let res = await student.client.put(
      "/api/v1/platform/seo/pages/fraction-basics/meta", pageDef);
    assert.equal(res.status, 403, JSON.stringify(res.json));
    res = await manager.client.put(
      "/api/v1/platform/seo/pages/fraction-basics/meta", pageDef);
    assert.equal(res.status, 200, JSON.stringify(res.json));
    assert.equal(res.data.data.metaComplete, true);
    res = await owner.client.put(
      "/api/v1/platform/seo/site-origin",
      { siteOrigin: "https://school.example" });
    assert.equal(res.status, 200, JSON.stringify(res.json));
    res = await manager.client.post(
      "/api/v1/platform/seo/sitemap/rebuild", {});
    assert.equal(res.status, 200, JSON.stringify(res.json));
    assert.equal(res.data.data.entryCount, 1);
    assert.equal(res.data.data.submissionStatus, "not_submitted");
    assert.equal(res.data.data.submissionRef, null);
    assert.equal(res.data.portsBound.submissionPort, false);
    for (const p of ["audit-trail", "stats"]) {
      res = await student.client.get(`/api/v1/platform/seo/${p}`);
      assert.equal(res.status, 403, `${p}: ${JSON.stringify(res.json)}`);
      res = await owner.client.get(`/api/v1/platform/seo/${p}`);
      assert.equal(res.status, 200, `${p}: ${JSON.stringify(res.json)}`);
    }
    assert.equal(res.data.data.submissionStatus, "not_submitted");

    // Template verification: a readonly viewer cannot
    // submit; a member submits and validation stays
    // unverified (scan port unbound), another member
    // cannot read the report, and the admin surface
    // (review queue, decision, audit, stats) refuses
    // tenant users — staff is never minted here, so
    // approval cannot happen at all over HTTP.
    const HASH = "a".repeat(64);
    const submissionDef = { name: "নিজস্ব ছাঁচ",
      versionLabel: "1.0.0", packageFileId: "pkg-966",
      packageHash: HASH,
      manifest: { entryFile: "templates/home.html",
        files: [
          { path: "manifest.json", kind: "manifest",
            sizeBytes: 200, contentHash: "b".repeat(64) },
          { path: "templates/home.html", kind: "template",
            sizeBytes: 2000, contentHash: "c".repeat(64) },
          { path: "styles/main.css", kind: "style",
            sizeBytes: 900, contentHash: "d".repeat(64) }],
        capabilities: ["read_site_content"], externalHosts: [],
        mobile: { responsive: true, minTouchTargetPx: 48,
          breakpoints: [390, 1280] } },
      declaredPermissions: [{ permissionKey: "read_site_content",
        justification: "পৃষ্ঠার লেখা দেখাতে লাগবে" }],
      designOrigin: "own_original", originalDesign: true,
      assets: [], clientRequestKey: "req-966" };
    res = await viewer.client.post(
      "/api/v1/platform/template-verification/submissions",
      submissionDef);
    assert.equal(res.status, 403, JSON.stringify(res.json));
    res = await student.client.post(
      "/api/v1/platform/template-verification/submissions",
      submissionDef);
    assert.equal(res.status, 201, JSON.stringify(res.json));
    assert.equal(res.data.data.status, "submitted");
    assert.equal(res.data.data.marketplaceEligible, false);
    const submissionId = res.data.data.submissionId;
    res = await student.client.post(
      `/api/v1/platform/template-verification/submissions/${submissionId}/validate`,
      {});
    assert.equal(res.status, 200, JSON.stringify(res.json));
    assert.equal(res.data.data.status, "unverified");
    assert.equal(res.data.data.verificationState, "unverified");
    assert.equal(res.data.data.marketplaceEligible, false);
    assert.equal(res.data.portsBound.scanPort, false);
    res = await member2.client.get(
      `/api/v1/platform/template-verification/submissions/${submissionId}/report`);
    assert.equal(res.status, 404, JSON.stringify(res.json));
    res = await owner.client.get(
      "/api/v1/admin/platform/template-verification/review-queue");
    assert.equal(res.status, 403, JSON.stringify(res.json));
    res = await owner.client.post(
      `/api/v1/admin/platform/template-verification/submissions/${submissionId}/decision`,
      { decision: "approve",
        checks: { originalityChecked: true,
          licenceChecked: true, securityChecked: true,
          mobileChecked: true } });
    assert.equal(res.status, 403, JSON.stringify(res.json));
    for (const p of ["audit", "stats"]) {
      res = await owner.client.get(
        `/api/v1/admin/platform/template-verification/${p}`);
      assert.equal(res.status, 403, `${p}: ${JSON.stringify(res.json)}`);
    }

    // Scope gate (Midul's corrected scope): the
    // PHYSICAL goods store is allowed over real HTTP
    // with no classifier port bound, hotel too;
    // dating is blocked, an unknown kind stays
    // unknown and fail-closed, another member cannot
    // read the check, audit/stats refuse tenant users.
    res = await student.client.post(
      "/api/v1/platform/scope-gate/checks",
      { kindKey: "physical_goods_store",
        titleBn: "আমার কাপড়ের দোকান",
        titleEn: "My clothing store",
        descriptionBn: "শারীরিক পণ্য সারা দেশে পাঠানো হয়",
        descriptionEn: "Physical goods shipped nationwide",
        categories: ["clothing", "shoes"] });
    assert.equal(res.status, 201, JSON.stringify(res.json));
    assert.equal(res.data.data.decision, "allowed");
    assert.equal(res.data.data.creationAllowed, true);
    assert.equal(res.data.data.mappedKindKey,
      "physical_goods_store");
    assert.equal(res.data.portsBound.classifierPort, false);
    assert.equal(res.data.portsBound.physicalCommerceAllowed,
      true);
    const checkId = res.data.data.checkId;
    res = await student.client.post(
      "/api/v1/platform/scope-gate/checks",
      { kindKey: "hotel_site", titleBn: "আমার হোটেল",
        titleEn: "My hotel", categories: [] });
    assert.equal(res.status, 201, JSON.stringify(res.json));
    assert.equal(res.data.data.decision, "allowed");
    assert.equal(res.data.data.creationAllowed, true);
    res = await student.client.post(
      "/api/v1/platform/scope-gate/checks",
      { kindKey: "dating_site", titleBn: "নতুন সাইট",
        titleEn: "New site", categories: [] });
    assert.equal(res.status, 201, JSON.stringify(res.json));
    assert.equal(res.data.data.decision, "blocked");
    assert.equal(res.data.data.creationAllowed, false);
    res = await student.client.post(
      "/api/v1/platform/scope-gate/checks",
      { kindKey: "hologram_world", titleBn: "হলোগ্রাম জগৎ",
        titleEn: "Hologram world", categories: [] });
    assert.equal(res.status, 201, JSON.stringify(res.json));
    assert.equal(res.data.data.decision, "unknown");
    assert.equal(res.data.data.creationAllowed, false);
    res = await student.client.get(
      "/api/v1/platform/scope-gate/site-kinds");
    assert.equal(res.status, 200, JSON.stringify(res.json));
    assert.equal(res.data.data.physicalCommerceAllowed, true);
    assert.equal(res.data.data.allowedCount, 23);
    assert.equal(res.data.data.prohibitedCount, 4);
    res = await member2.client.get(
      `/api/v1/platform/scope-gate/checks/${checkId}`);
    assert.equal(res.status, 404, JSON.stringify(res.json));
    for (const p of ["audit", "stats"]) {
      res = await owner.client.get(
        `/api/v1/admin/platform/scope-gate/${p}`);
      assert.equal(res.status, 403, `${p}: ${JSON.stringify(res.json)}`);
    }

    // Crowdfunding legal gate: the tenant admin opens
    // a review, legal/payment checks stay pending
    // (ports unbound), the gate stays closed with
    // legalAdvice/lawfulnessClaimed false and no
    // funds collected or moved, an early open
    // decision refuses, there is NO money-taking
    // route at all (donate 404), interest takes no
    // money and is invisible to others, audit/stats
    // refuse the member.
    const reviewDef = { reviewId: "bd-review-966",
      titleBn: "বাংলাদেশে ক্রাউডফান্ডিং আইনি পর্যালোচনা",
      titleEn: "Crowdfunding legal review for Bangladesh",
      jurisdictionLabel: "Bangladesh",
      reviewerLabel: "বাইরের আইনি পর্যালোচক (লেবেল)",
      scopeBn: "অনুমতি, অর্থ ধরে রাখা ও ফেরতের শর্ত পর্যালোচনা।",
      scopeEn: "Review of permission, escrow and refund conditions.",
      escrowRulesBn: "অর্থ আলাদা হিসাবে ধরে রাখা হবে এবং শর্ত পূরণ না হলে ছাড়া হবে না।",
      escrowRulesEn: "Funds are held separately and released only when conditions are met.",
      refundRulesBn: "লক্ষ্য পূরণ না হলে পুরো অর্থ একই পথে ফেরত দেওয়া হবে, ফি কাটা হবে না।",
      refundRulesEn: "If the goal is not met, the full amount is refunded by the same path with no fee deducted.",
      feeDisclosureBn: "সব ফি ও কর আগেই প্রকাশ করা হবে।",
      feeDisclosureEn: "All fees and taxes are disclosed in advance." };
    res = await student.client.post(
      "/api/v1/platform/crowdfunding-gate/reviews", reviewDef);
    assert.equal(res.status, 403, JSON.stringify(res.json));
    res = await owner.client.post(
      "/api/v1/platform/crowdfunding-gate/reviews", reviewDef);
    assert.equal(res.status, 201, JSON.stringify(res.json));
    assert.equal(res.data.data.review.status,
      "pending_legal_verification");
    assert.equal(res.data.data.review.conclusionCode, null);
    const revision = res.data.data.review.revision;
    res = await manager.client.post(
      "/api/v1/platform/crowdfunding-gate/reviews/bd-review-966/verify",
      {});
    assert.equal(res.status, 200, JSON.stringify(res.json));
    assert.equal(res.data.data.legalVerificationStatus,
      "pending_legal_verification");
    res = await manager.client.post(
      "/api/v1/platform/crowdfunding-gate/reviews/bd-review-966/payment-readiness",
      {});
    assert.equal(res.status, 200, JSON.stringify(res.json));
    assert.equal(res.data.data.paymentReadinessStatus,
      "pending_payment_readiness");
    assert.equal(res.data.data.fundsMoved, false);
    assert.equal(res.data.portsBound.legalVerificationPort, false);
    assert.equal(res.data.portsBound.paymentPort, false);
    res = await student.client.get(
      "/api/v1/platform/crowdfunding-gate/gate");
    assert.equal(res.status, 200, JSON.stringify(res.json));
    assert.equal(res.data.data.gateOpen, false);
    assert.equal(res.data.data.legalAdvice, false);
    assert.equal(res.data.data.lawfulnessClaimed, false);
    assert.equal(res.data.data.fundsCollected, false);
    assert.equal(res.data.data.fundsMoved, false);
    assert.equal(res.data.data.crowdfundingLaunched, false);
    res = await owner.client.get(
      "/api/v1/platform/crowdfunding-gate/reviews/bd-review-966");
    assert.equal(res.status, 200, JSON.stringify(res.json));
    const currentRevision = res.data.data.review.revision;
    assert.ok(currentRevision >= revision);
    res = await admin2.client.post(
      "/api/v1/platform/crowdfunding-gate/decision",
      { reviewId: "bd-review-966", decision: "open",
        rationaleBn: "সব শর্ত পূরণ হয়েছে বলে মনে হয়।",
        rationaleEn: "All conditions seem to be met.",
        expectedRevision: currentRevision,
        idempotencyKey: "early-open-966" });
    assert.equal(res.status, 422, JSON.stringify(res.json));
    assert.equal(res.error.code, "CONDITIONS_UNMET");
    res = await student.client.post(
      "/api/v1/platform/crowdfunding-gate/donate",
      { amountMinor: 100000, currency: "BDT" });
    assert.equal(res.status, 404, JSON.stringify(res.json));
    res = await student.client.post(
      "/api/v1/platform/crowdfunding-gate/interest",
      { jurisdictionLabel: "Bangladesh", consentFlag: true,
        consentPurpose: "gate_status_only",
        attestsAdult: true });
    assert.equal(res.status, 201, JSON.stringify(res.json));
    assert.equal(res.data.data.interest.moneyTaken, false);
    assert.equal(res.data.data.interest.fundsCollected, false);
    assert.equal(res.data.data.interest.marketingConsent, false);
    const interestId = res.data.data.interest.interestId;
    res = await member2.client.get(
      `/api/v1/platform/crowdfunding-gate/interest/${interestId}`);
    assert.equal(res.status, 404, JSON.stringify(res.json));
    for (const p of ["audit", "stats"]) {
      res = await student.client.get(
        `/api/v1/platform/crowdfunding-gate/${p}`);
      assert.equal(res.status, 403, `${p}: ${JSON.stringify(res.json)}`);
      res = await owner.client.get(
        `/api/v1/platform/crowdfunding-gate/${p}`);
      assert.equal(res.status, 200, `${p}: ${JSON.stringify(res.json)}`);
    }

    // Site permission: bootstrap refuses honestly
    // (OWNERSHIP_UNKNOWN, ownership port unbound).
    // Seeded by binding the ownership port directly
    // on the service, then removing it: the owner
    // bootstraps over HTTP, invites an editor
    // (delivery unknown), cannot accept their own
    // invite, the editor accepts and can publish but
    // not delete, a non-member cannot see the private
    // site, the last owner cannot be removed, and
    // removing the editor ends their permissions.
    const siteDef = { siteId: "site-966",
      nameBn: "আমার সাইট", nameEn: "My Site",
      visibility: "private" };
    res = await owner.client.post(
      "/api/v1/platform/site-permission/sites", siteDef);
    assert.equal(res.status, 503, JSON.stringify(res.json));
    assert.equal(res.error.code, "OWNERSHIP_UNKNOWN");
    const siteSvc = app.services.sitePermission986;
    siteSvc.siteOwnershipPort = async ({ actorId }) =>
      actorId === owner.id
        ? { verified: true, ownerId: actorId,
            verificationRef: `own:${actorId}` }
        : { verified: false };
    res = await owner.client.post(
      "/api/v1/platform/site-permission/sites", siteDef);
    assert.equal(res.status, 201, JSON.stringify(res.json));
    assert.equal(res.data.data.myRole, "owner");
    siteSvc.siteOwnershipPort = null;
    res = await owner.client.post(
      "/api/v1/platform/site-permission/sites/site-966/members",
      { userId: member2.id, roleKey: "editor" });
    assert.equal(res.status, 201, JSON.stringify(res.json));
    assert.equal(res.data.data.status, "invited");
    assert.equal(res.data.data.deliveryStatus, "unknown");
    const inviteToken = res.data.data.inviteTokenOnce;
    assert.ok(inviteToken.length >= 32);
    res = await owner.client.post(
      "/api/v1/platform/site-permission/sites/site-966/invitations/accept",
      { token: inviteToken });
    assert.ok(res.status >= 400, JSON.stringify(res.json));
    assert.equal(res.error.code, "INVITE_INVALID");
    res = await member2.client.post(
      "/api/v1/platform/site-permission/sites/site-966/invitations/accept",
      { token: inviteToken });
    assert.equal(res.status, 200, JSON.stringify(res.json));
    assert.equal(res.data.data.status, "active");
    res = await member2.client.get(
      "/api/v1/platform/site-permission/sites/site-966/my-permissions");
    assert.equal(res.status, 200, JSON.stringify(res.json));
    assert.ok(res.data.data.permissions.includes("content.publish"));
    assert.ok(!res.data.data.permissions.includes("content.delete"));
    res = await student.client.get(
      "/api/v1/platform/site-permission/sites/site-966");
    assert.equal(res.status, 404, JSON.stringify(res.json));
    res = await owner.client.delete(
      `/api/v1/platform/site-permission/sites/site-966/members/${owner.id}`,
      { body: {} });
    assert.ok(res.status >= 400, JSON.stringify(res.json));
    assert.equal(res.error.code, "LAST_OWNER");
    res = await owner.client.get(
      "/api/v1/platform/site-permission/sites/site-966/stats");
    assert.equal(res.status, 200, JSON.stringify(res.json));
    assert.equal(res.data.data.memberCount, 2);
    res = await owner.client.delete(
      `/api/v1/platform/site-permission/sites/site-966/members/${member2.id}`,
      { body: {} });
    assert.equal(res.status, 200, JSON.stringify(res.json));
    assert.deepEqual(res.data.data.permissions, []);
    res = await member2.client.get(
      "/api/v1/platform/site-permission/sites/site-966/my-permissions");
    assert.equal(res.status, 404, JSON.stringify(res.json));
  } finally { await app.close(); }
});
