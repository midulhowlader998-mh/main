/**
 * Steps 916-940 coordinator merge regression:
 * job board, directory, classified, review
 * compare, wiki docs — 120 operations mounted
 * once under platform, membership and
 * child-safety age band/class re-read per
 * request (unknown age is never proven adult),
 * staff grant never bound or minted from a
 * self-claimed identity = denied (no tenant user
 * is moderator, super_admin, qa or verifier;
 * job-board and directory review queues and
 * directory audit/stats refuse tenant users), no
 * audit sink port exists in these modules
 * (internal append-only audit, auditChain false,
 * audit rows and stats own-tenant only — the
 * job-board moderator leak was fixed at merge),
 * and verification/publish/application/cv,
 * directory verification, moderation/payment,
 * purchase/moderation/entitlement and wiki
 * publish ports honestly unbound (employers
 * pending, postings publish_pending with
 * application notification not_sent, listings
 * unverified, ads pending_moderation with
 * featured pending_payment and paid false,
 * review proof unverified and approved reviews
 * moderation_pending, wiki pages publish_pending).
 * Midul's correction is proven over HTTP: a
 * physical business/shop lists in the directory
 * with no website, alongside digital services.
 * Exact/pattern/literal-parameter collisions
 * against the live surface counted zero; inside
 * exact/pattern zero, literal/parameter exactly
 * two (job-board mine paths, literal-first); no
 * DELETE in this cycle. The published job
 * posting, directory listing and classified ad
 * below are seeded directly on the services
 * (ports the tenant wiring never binds), then
 * the ports are removed again — every assertion
 * after seeding runs over real HTTP through
 * createWiredApp, in-memory. Live PostgreSQL
 * migration/RLS is NOT proven here. Customers 0,
 * revenue 0, pilot 0.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { createWiredApp } from "../wiring.js";
import {
  JOB_BOARD_ROUTE_PERMISSIONS,
  DIRECTORY_ROUTE_PERMISSIONS,
  CLASSIFIED_ROUTE_PERMISSIONS,
  REVIEW_COMPARE_ROUTE_PERMISSIONS,
  WIKI_DOCS_ROUTE_PERMISSIONS,
} from "../wiring-steps-0916-0940.js";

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
  ...Object.entries(JOB_BOARD_ROUTE_PERMISSIONS),
  ...Object.entries(DIRECTORY_ROUTE_PERMISSIONS),
  ...Object.entries(CLASSIFIED_ROUTE_PERMISSIONS),
  ...Object.entries(REVIEW_COMPARE_ROUTE_PERMISSIONS),
  ...Object.entries(WIKI_DOCS_ROUTE_PERMISSIONS),
].map(([key, permission]) => {
  const [method, path] = key.split(" ");
  return [method, path, permission];
});

test("916-940 routes mounted once with exact gates; anonymous refused", async () => {
  assert.equal(
    Object.keys(JOB_BOARD_ROUTE_PERMISSIONS).length, 28);
  assert.equal(
    Object.keys(DIRECTORY_ROUTE_PERMISSIONS).length, 21);
  assert.equal(
    Object.keys(CLASSIFIED_ROUTE_PERMISSIONS).length, 20);
  assert.equal(Object.keys(
    REVIEW_COMPARE_ROUTE_PERMISSIONS).length, 26);
  assert.equal(
    Object.keys(WIKI_DOCS_ROUTE_PERMISSIONS).length, 25);
  assert.equal(new Set(ALL.map(([m, p]) => `${m} ${p}`)).size, 120);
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
    for (const phantom of ["job-board", "directory",
      "classified", "review-compare", "wiki-docs"])
      assert.ok(!summary.wired.includes(phantom), phantom);
    assert.deepEqual(summary.noEntry, []);
    assert.equal(summary.discovered, 49); // no new top-level module
    assert.equal(app.router.size, 3804); // +32 steps 991-1000, +86 steps 966-990, +115 steps 941-965, 3451 + 120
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
    assert.deepEqual(app.services.jobBoardWiring.portsBound,
      { verificationPort: false, publishPort: false,
        applicationPort: false, cvPort: false,
        moderator: false, staffGrant: false,
        internalAudit: true, auditChain: false });
    assert.deepEqual(app.services.platformDirectoryWiring.portsBound,
      { verificationPort: false, moderator: false,
        superAdmin: false, staffGrant: false,
        internalAudit: true, auditChain: false });
    assert.deepEqual(app.services.classifiedWiring.portsBound,
      { moderationPort: false, paymentPort: false,
        staffGrant: false, internalAudit: true,
        auditChain: false });
    assert.deepEqual(app.services.reviewCompareWiring.portsBound,
      { purchaseVerificationPort: false,
        moderationPort: false, entitlementPort: false,
        staffGrant: false, internalAudit: true,
        auditChain: false });
    assert.deepEqual(app.services.wikiDocsWiring.portsBound,
      { publishPort: false, staffGrant: false,
        internalAudit: true, auditChain: false });
  } finally { await app.close(); }
});

test("916-940 chain: physical shop lists, honest blocked ports, staff denied", async () => {
  const app = await createWiredApp(
    { loadModuleCode: false, rateLimit: false });
  try {
    const { port } = await app.start(0);
    const base = `http://127.0.0.1:${port}`;
    const owner = await makeUser(base, "zeta916owner");
    const tenant = await makeTenant(owner, "zeta916school");
    const student = await makeUser(base, "zeta916student");
    await addMember(owner, tenant, student, "member");
    const admin2 = await makeUser(base, "zeta916admin");
    await addMember(owner, tenant, admin2, "admin");
    const member2 = await makeUser(base, "zeta916member");
    await addMember(owner, tenant, member2, "member");

    // Job board: an applicant cannot submit employer
    // verification; the employer submits and stays
    // pending (verification port unbound, moderator
    // never minted so review refuses everyone), an
    // unverified employer cannot post, a staff claim
    // refuses, audit/stats refuse the applicant. On
    // a seeded published posting (service-seeded,
    // ports then removed) an application stays
    // not_sent with the cv withheld.
    let res = await student.client.post(
      "/api/v1/platform/job-board/employer-verification",
      { employerNameBn: "জেটা লিমিটেড",
        employerNameEn: "Zeta Ltd",
        documentFileId: "doc:trade-916" });
    assert.equal(res.status, 403, JSON.stringify(res.json));
    res = await owner.client.post(
      "/api/v1/platform/job-board/employer-verification",
      { employerNameBn: "জেটা লিমিটেড",
        employerNameEn: "Zeta Ltd",
        documentFileId: "doc:trade-916" });
    assert.equal(res.status, 201, JSON.stringify(res.json));
    assert.equal(res.data.data.status, "pending");
    assert.equal(res.data.portsBound.verificationPort, false);
    res = await owner.client.post(
      "/api/v1/platform/job-board/verification-review",
      { employerTenantId: tenant.id, decision: "approve",
        reason: "নথি দেখেছি" });
    assert.equal(res.status, 403, JSON.stringify(res.json));
    const postingDef = { titleBn: "ওয়েব ডেভেলপার",
      titleEn: "Web developer",
      descriptionBn: "দূর থেকে ওয়েবসাইট বানানো ও যত্নের কাজ।",
      descriptionEn: "Remote website building and care work.",
      skillTags: ["javascript", "css"],
      locationLabelBn: "দূরবর্তী", locationLabelEn: "Remote",
      closesLabelBn: "পদ পূরণ হলেই বন্ধ",
      closesLabelEn: "Closes when filled",
      employmentType: "full_time", workMode: "remote",
      minimumAgeYears: 18, idempotencyKey: "post-916" };
    res = await owner.client.post(
      "/api/v1/platform/job-board/postings", postingDef);
    assert.equal(res.status, 422, JSON.stringify(res.json));
    assert.equal(res.error.code, "EMPLOYER_NOT_VERIFIED");
    res = await owner.client.post(
      "/api/v1/platform/job-board/postings",
      { ...postingDef, role: "moderator" });
    assert.equal(res.status, 400, JSON.stringify(res.json));
    assert.equal(res.error.code, "FORBIDDEN_FIELD");
    res = await student.client.get(
      "/api/v1/platform/job-board/public/postings");
    assert.equal(res.status, 200, JSON.stringify(res.json));
    assert.equal(res.data.data.total, 0);
    for (const p of ["audit", "stats"]) {
      res = await student.client.get(
        `/api/v1/platform/job-board/${p}`);
      assert.equal(res.status, 403, `${p}: ${JSON.stringify(res.json)}`);
    }
    const jobSvc = app.services.jobBoard916;
    jobSvc.verificationPort = async ({ tenantId, documentFileId }) => ({
      verified: true, tenantId, documentFileId,
      verificationRef: `ver:${tenantId}` });
    jobSvc.publishPort = async ({ postingId, revision, contentHash }) => ({
      published: true, postingId, revision, contentHash,
      publicationRef: `pub:${postingId}:${revision}` });
    const seedEmployer = { tenantId: tenant.id,
      actorId: owner.id, role: "employer" };
    const seedModerator = { tenantId: "platform",
      actorId: "seed-mod", role: "moderator" };
    await jobSvc.reviewEmployerVerification(seedModerator,
      { employerTenantId: tenant.id, decision: "approve",
        reason: "নথি মিলেছে" });
    const seededPosting = jobSvc.createPosting(
      seedEmployer, postingDef);
    jobSvc.submitPosting(seedEmployer,
      seededPosting.postingId, {});
    jobSvc.reviewPosting(seedModerator,
      seededPosting.postingId,
      { decision: "approve", reason: "ঠিক আছে" });
    await jobSvc.publishPosting(seedEmployer,
      seededPosting.postingId, {});
    jobSvc.verificationPort = null;
    jobSvc.publishPort = null;
    res = await student.client.post(
      `/api/v1/platform/job-board/postings/${seededPosting.postingId}/applications`,
      { coverNote: "আমি তিন বছর ওয়েবের কাজ করেছি, আগ্রহী।",
        cvProfileId: "cv:zeta-student",
        adultDeclaration: true, idempotencyKey: "apply-916" });
    assert.equal(res.status, 201, JSON.stringify(res.json));
    assert.equal(res.data.data.notificationStatus, "not_sent");
    assert.equal(res.data.data.cvCheckStatus,
      "pending_port_unbound");
    assert.equal(res.data.data.ageVerified, false);

    // Directory: the category admin creates a
    // category; a member cannot. The member lists a
    // physical business/shop with NO website
    // (Midul's correction — no digital-only bar):
    // pending and unverified, invisible in search,
    // review refuses everyone (moderator never
    // minted), audit/stats refuse everyone
    // (super-admin never minted). Seeded published
    // on the service, search finds the shop by kind
    // and verification stays unverified.
    res = await owner.client.post(
      "/api/v1/platform/directory/categories",
      { slug: "local-business", nameBn: "স্থানীয় ব্যবসা",
        nameEn: "Local business", sortOrder: 1 });
    assert.equal(res.status, 201, JSON.stringify(res.json));
    res = await student.client.post(
      "/api/v1/platform/directory/categories",
      { slug: "member-cat", nameBn: "সদস্যের শ্রেণি",
        nameEn: "Member category", sortOrder: 2 });
    assert.equal(res.status, 403, JSON.stringify(res.json));
    res = await student.client.post(
      "/api/v1/platform/directory/listings",
      { slug: "rahim-store", categorySlug: "local-business",
        kind: "physical_business",
        titleBn: "রহিম স্টোর", titleEn: "Rahim Store",
        summaryBn: "ওয়ার্ড বাজারে নিত্যপণ্যের শারীরিক দোকান।",
        summaryEn: "A physical grocery shop in the ward bazaar.",
        websiteUrl: null, publicConsent: true });
    assert.equal(res.status, 201, JSON.stringify(res.json));
    assert.equal(res.data.data.kind, "physical_business");
    assert.equal(res.data.data.websiteUrl, null);
    assert.equal(res.data.data.status, "pending");
    assert.equal(res.data.data.verificationLevel, "unverified");
    assert.equal(res.data.portsBound.verificationPort, false);
    res = await owner.client.post(
      "/api/v1/platform/directory/listings/rahim-store/review",
      { decision: "approve", reason: "তথ্য মিলেছে" });
    assert.equal(res.status, 403, JSON.stringify(res.json));
    res = await member2.client.get(
      "/api/v1/platform/directory/search?kind=physical_business");
    assert.equal(res.status, 200, JSON.stringify(res.json));
    assert.equal(res.data.data.resultCount, 0);
    for (const p of ["audit", "stats"]) {
      res = await owner.client.get(
        `/api/v1/admin/platform/directory/${p}`);
      assert.equal(res.status, 403, `${p}: ${JSON.stringify(res.json)}`);
    }
    const dirSvc = app.services.platformDirectory921;
    dirSvc.reviewListing(
      { tenantId: tenant.id, actorId: "seed-mod",
        role: "moderator" },
      "rahim-store", { decision: "approve", reason: "তথ্য মিলেছে" });
    res = await member2.client.get(
      "/api/v1/platform/directory/search?kind=physical_business");
    assert.equal(res.status, 200, JSON.stringify(res.json));
    assert.equal(res.data.data.resultCount, 1);
    assert.equal(res.data.data.results[0].websiteUrl, null);
    res = await student.client.post(
      "/api/v1/platform/directory/listings/rahim-store/verify", {});
    assert.equal(res.status, 200, JSON.stringify(res.json));
    assert.equal(res.data.data.verificationLevel, "unverified");
    assert.equal(res.data.data.verificationReason, "port_unbound");

    // Classified: a member's physical ad submits to
    // pending_moderation (moderation port unbound,
    // never public, buyer cannot see it). Seeded
    // published on the service, featured stays
    // pending_payment with paid false (payment port
    // unbound), audit/stats refuse the member.
    const adDef = { slug: "used-laptop-916",
      listingKind: "physical", categorySlug: "electronics",
      titleBn: "ব্যবহৃত ল্যাপটপ বিক্রি",
      titleEn: "Used laptop for sale",
      descriptionBn: "ভালো অবস্থার ব্যবহৃত ল্যাপটপ, ব্যাটারি ঠিক আছে।",
      descriptionEn: "Used laptop in good condition, battery is fine.",
      priceKind: "negotiable", amountMinor: 3500000,
      currency: "BDT", condition: "used",
      deliveryKind: "pickup", windowLabel: "days_14",
      areaBn: "বরিশাল সদর", areaEn: "Barishal Sadar",
      sellerAttestsAdult: true, sellerAttestsOwnership: true,
      sellerAttestsNotCounterfeitOrStolen: true };
    res = await student.client.post(
      "/api/v1/platform/classified/ads", adDef);
    assert.equal(res.status, 201, JSON.stringify(res.json));
    res = await student.client.post(
      "/api/v1/platform/classified/ads/used-laptop-916/submit", {});
    assert.equal(res.status, 200, JSON.stringify(res.json));
    assert.equal(res.data.data.status, "pending_moderation");
    assert.equal(res.data.data.processingStatus,
      "pending_port_unbound");
    assert.equal(res.data.data.published, false);
    res = await member2.client.get(
      "/api/v1/platform/classified/ads/used-laptop-916");
    assert.equal(res.status, 404, JSON.stringify(res.json));
    const adSvc = app.services.classified926;
    adSvc.moderationPort = async ({ adSlug, contentDigest }) => ({
      decision: "approved", adSlug, contentDigest,
      moderationRef: `mod:${adSlug}` });
    await adSvc.submitAd(
      { tenantId: tenant.id, actorId: student.id, role: "member" },
      "used-laptop-916", {});
    adSvc.moderationPort = null;
    res = await student.client.post(
      "/api/v1/platform/classified/ads/used-laptop-916/feature",
      { tier: "days_7", idempotencyKey: "feature-916" });
    assert.equal(res.status, 200, JSON.stringify(res.json));
    assert.equal(res.data.data.featuredStatus, "pending_payment");
    assert.equal(res.data.data.paid, false);
    for (const p of ["audit", "stats"]) {
      res = await student.client.get(
        `/api/v1/platform/classified/${p}`);
      assert.equal(res.status, 403, `${p}: ${JSON.stringify(res.json)}`);
    }

    // Review compare: the tenant admin lists a
    // physical product; a member's purchase-proof
    // review stays unverified (purchase port
    // unbound); a second admin approves (seller and
    // author cannot self-moderate) and the review
    // stays moderation_pending and invisible
    // (moderation port unbound); audit/stats refuse
    // the member.
    res = await owner.client.post(
      "/api/v1/platform/review-compare/items",
      { itemId: "laptop-model-a", titleBn: "ল্যাপটপ মডেল ক",
        titleEn: "Laptop model A", category: "electronics",
        summaryBn: "শারীরিক ল্যাপটপ, চৌদ্দ ইঞ্চি পর্দা।",
        summaryEn: "A physical laptop with a fourteen inch screen.",
        features: [{ key: "screen", valueBn: "১৪ ইঞ্চি",
          valueEn: "14 inch" }] });
    assert.equal(res.status, 201, JSON.stringify(res.json));
    assert.equal(res.data.data.ratingSummary.averageRating, null);
    res = await student.client.post(
      "/api/v1/platform/review-compare/reviews",
      { itemId: "laptop-model-a", rating: 5,
        body: "ব্যাটারি সারাদিন চলে, পর্দাও পরিষ্কার।",
        incentivized: false, proofKind: "purchase",
        proofRef: "order:916" });
    assert.equal(res.status, 201, JSON.stringify(res.json));
    assert.equal(res.data.data.proofStatus, "unverified");
    assert.equal(res.data.data.status, "pending_moderation");
    const reviewId = res.data.data.reviewId;
    res = await owner.client.post(
      `/api/v1/platform/review-compare/reviews/${reviewId}/approve`,
      {});
    assert.equal(res.status, 403, JSON.stringify(res.json));
    assert.equal(res.error.code, "SELF_MODERATION");
    res = await admin2.client.post(
      `/api/v1/platform/review-compare/reviews/${reviewId}/approve`,
      {});
    assert.equal(res.status, 200, JSON.stringify(res.json));
    assert.equal(res.data.data.status, "moderation_pending");
    assert.equal(res.data.data.visible, false);
    res = await member2.client.get(
      "/api/v1/platform/review-compare/items/laptop-model-a/reviews");
    assert.equal(res.status, 200, JSON.stringify(res.json));
    assert.equal(res.data.data.reviews.length, 0);
    for (const p of ["audit", "stats"]) {
      res = await student.client.get(
        `/api/v1/platform/review-compare/${p}`);
      assert.equal(res.status, 403, `${p}: ${JSON.stringify(res.json)}`);
    }

    // Wiki docs: a member cannot create a space; the
    // tenant admin creates space and page, a member
    // proposal is approved into revision 2, publish
    // stays publish_pending (publish port unbound,
    // never public, member reading still works),
    // audit/stats refuse the member.
    res = await student.client.post(
      "/api/v1/platform/wiki-docs/spaces",
      { slug: "teacher-guide", titleBn: "শিক্ষক নির্দেশিকা",
        titleEn: "Teacher guide", visibility: "public",
        editPolicy: "editors" });
    assert.equal(res.status, 403, JSON.stringify(res.json));
    res = await owner.client.post(
      "/api/v1/platform/wiki-docs/spaces",
      { slug: "teacher-guide", titleBn: "শিক্ষক নির্দেশিকা",
        titleEn: "Teacher guide", visibility: "public",
        editPolicy: "editors" });
    assert.equal(res.status, 201, JSON.stringify(res.json));
    res = await owner.client.post(
      "/api/v1/platform/wiki-docs/spaces/teacher-guide/pages",
      { slug: "lesson-plan", titleBn: "পাঠ পরিকল্পনা",
        titleEn: "Lesson plan",
        bodyBn: "প্রতিটি পাঠের আগে উদ্দেশ্য ও উপকরণ ঠিক করে নিন।",
        bodyEn: "Decide the objective and materials before each lesson.",
        originalWork: true });
    assert.equal(res.status, 201, JSON.stringify(res.json));
    res = await student.client.post(
      "/api/v1/platform/wiki-docs/spaces/teacher-guide/pages/lesson-plan/proposals",
      { bodyBn: "প্রতিটি পাঠের আগে উদ্দেশ্য, উপকরণ ও মূল্যায়ন ঠিক করুন।",
        bodyEn: "Decide objective, materials and assessment first.",
        changeNote: "মূল্যায়ন যোগ", originalWork: true });
    assert.equal(res.status, 201, JSON.stringify(res.json));
    const proposalId = res.data.data.proposalId;
    res = await owner.client.post(
      `/api/v1/platform/wiki-docs/spaces/teacher-guide/pages/lesson-plan/proposals/${proposalId}/approve`,
      {});
    assert.equal(res.status, 200, JSON.stringify(res.json));
    res = await owner.client.post(
      "/api/v1/platform/wiki-docs/spaces/teacher-guide/pages/lesson-plan/publish",
      {});
    assert.equal(res.status, 200, JSON.stringify(res.json));
    assert.equal(res.data.data.status, "publish_pending");
    assert.equal(res.data.data.publicationRef, null);
    assert.equal(res.data.data.publicVisible, false);
    res = await student.client.get(
      "/api/v1/platform/wiki-docs/spaces/teacher-guide/pages/lesson-plan");
    assert.equal(res.status, 200, JSON.stringify(res.json));
    assert.equal(res.data.data.currentRevisionNo, 2);
    for (const p of ["audit", "stats"]) {
      res = await student.client.get(
        `/api/v1/platform/wiki-docs/${p}`);
      assert.equal(res.status, 403, `${p}: ${JSON.stringify(res.json)}`);
    }
  } finally { await app.close(); }
});
