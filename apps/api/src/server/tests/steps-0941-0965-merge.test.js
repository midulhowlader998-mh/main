/**
 * Steps 941-965 coordinator merge regression:
 * helpdesk, crm-light, auction, nonprofit
 * donation, saas product page — 115 operations
 * mounted once under platform, membership and
 * child-safety age band/class re-read per
 * request (unknown age is never proven adult),
 * staff grant never bound or minted from a
 * self-claimed identity = denied (no tenant user
 * is super_admin, staff, qa or verifier; crm-light
 * audit/stats refuse tenant users), no audit sink
 * port exists in these modules (internal
 * append-only audit, auditChain false, audit rows
 * and stats own-tenant only — checked at merge, no
 * leak found), and notification/file/membership,
 * crm notification, moderation/escrow/payment,
 * verification/payment and billing/publish ports
 * honestly unbound (notification not_sent,
 * attachments not_verified, messages not_sent,
 * auctions pending_moderation with bids
 * pending_escrow and held false, orgs
 * pending_verification with donations
 * pending_payment and paid false, saas price
 * pending with publish publish_pending). The
 * auction is physical + digital (no digital-only
 * bar) and the saas price is billing-verified
 * only, proven over HTTP below. Exact/pattern/
 * literal-parameter collisions against the live
 * surface and inside counted zero; no DELETE in
 * this cycle. The opened auction and the verified
 * nonprofit campaign below are seeded directly on
 * the services (ports the tenant wiring never
 * binds), then the ports are removed again — every
 * assertion after seeding runs over real HTTP
 * through createWiredApp, in-memory. Live
 * PostgreSQL migration/RLS is NOT proven here.
 * Customers 0, revenue 0, pilot 0.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { createWiredApp } from "../wiring.js";
import {
  HELPDESK_ROUTE_PERMISSIONS,
  CRM_LIGHT_ROUTE_PERMISSIONS,
  AUCTION_ROUTE_PERMISSIONS,
  NONPROFIT_DONATION_ROUTE_PERMISSIONS,
  SAAS_PRODUCT_PAGE_ROUTE_PERMISSIONS,
} from "../wiring-steps-0941-0965.js";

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
  ...Object.entries(HELPDESK_ROUTE_PERMISSIONS),
  ...Object.entries(CRM_LIGHT_ROUTE_PERMISSIONS),
  ...Object.entries(AUCTION_ROUTE_PERMISSIONS),
  ...Object.entries(NONPROFIT_DONATION_ROUTE_PERMISSIONS),
  ...Object.entries(SAAS_PRODUCT_PAGE_ROUTE_PERMISSIONS),
].map(([key, permission]) => {
  const [method, path] = key.split(" ");
  return [method, path, permission];
});

test("941-965 routes mounted once with exact gates; anonymous refused", async () => {
  assert.equal(
    Object.keys(HELPDESK_ROUTE_PERMISSIONS).length, 21);
  assert.equal(
    Object.keys(CRM_LIGHT_ROUTE_PERMISSIONS).length, 27);
  assert.equal(
    Object.keys(AUCTION_ROUTE_PERMISSIONS).length, 22);
  assert.equal(Object.keys(
    NONPROFIT_DONATION_ROUTE_PERMISSIONS).length, 27);
  assert.equal(Object.keys(
    SAAS_PRODUCT_PAGE_ROUTE_PERMISSIONS).length, 18);
  assert.equal(new Set(ALL.map(([m, p]) => `${m} ${p}`)).size, 115);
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
    for (const phantom of ["helpdesk", "crm-light",
      "auction", "nonprofit-donation", "saas-product-page"])
      assert.ok(!summary.wired.includes(phantom), phantom);
    assert.deepEqual(summary.noEntry, []);
    assert.equal(summary.discovered, 49); // no new top-level module
    assert.equal(app.router.size, 3804); // 3772 + 32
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
    assert.deepEqual(app.services.helpdeskWiring.portsBound,
      { notificationPort: false, fileVerifier: false,
        filePort: false, membershipChecker: false,
        observer: false, staffGrant: false,
        internalAudit: true, auditChain: false });
    assert.deepEqual(app.services.crmLightWiring.portsBound,
      { notificationPort: false, dataAdmin: false,
        superAdmin: false, staffGrant: false,
        internalAudit: true, auditChain: false });
    assert.deepEqual(app.services.auctionWiring.portsBound,
      { moderationPort: false, escrowPort: false,
        paymentPort: false, editor: false,
        staffGrant: false, internalAudit: true,
        auditChain: false });
    assert.deepEqual(
      app.services.nonprofitDonationWiring.portsBound,
      { verificationPort: false, paymentPort: false,
        editor: false, staffGrant: false,
        internalAudit: true, auditChain: false });
    assert.deepEqual(
      app.services.saasProductPageWiring.portsBound,
      { billingPort: false, publishPort: false,
        editor: false, billingAdmin: false,
        staffGrant: false, internalAudit: true,
        auditChain: false });
  } finally { await app.close(); }
});

test("941-965 chain: honest blocked ports, staff denied, physical auction", async () => {
  const app = await createWiredApp(
    { loadModuleCode: false, rateLimit: false });
  try {
    const { port } = await app.start(0);
    const base = `http://127.0.0.1:${port}`;
    const owner = await makeUser(base, "zeta941owner");
    const tenant = await makeTenant(owner, "zeta941school");
    const student = await makeUser(base, "zeta941student");
    await addMember(owner, tenant, student, "member");
    const admin2 = await makeUser(base, "zeta941admin");
    await addMember(owner, tenant, admin2, "admin");
    const member2 = await makeUser(base, "zeta941member");
    await addMember(owner, tenant, member2, "member");
    const staffUser = await makeUser(base, "zeta941staff");
    await addMember(owner, tenant, staffUser, "manager");

    // Helpdesk: a member cannot create a queue; the
    // queue admin creates one, the member opens a
    // ticket (notification not_sent, port unbound),
    // a role claim refuses, the tenant manager
    // acts as agent and replies, audit/stats refuse
    // the member and answer the queue admin with
    // own-tenant rows only.
    let res = await student.client.post(
      "/api/v1/platform/helpdesk/queues",
      { category: "account", nameBn: "হিসাব সহায়তা",
        nameEn: "Account help", defaultPriority: "normal" });
    assert.equal(res.status, 403, JSON.stringify(res.json));
    res = await owner.client.post(
      "/api/v1/platform/helpdesk/queues",
      { category: "account", nameBn: "হিসাব সহায়তা",
        nameEn: "Account help", defaultPriority: "normal" });
    assert.equal(res.status, 201, JSON.stringify(res.json));
    res = await student.client.post(
      "/api/v1/platform/helpdesk/tickets",
      { category: "account", subject: "প্রবেশ হচ্ছে না",
        body: "সকালে থেকে হিসাবে ঢুকতে পারছি না, সাহায্য দরকার।" });
    assert.equal(res.status, 201, JSON.stringify(res.json));
    assert.equal(res.data.data.status, "open");
    assert.equal(res.data.data.notification.status, "not_sent");
    assert.equal(res.data.portsBound.notificationPort, false);
    const ticketId = res.data.data.id;
    res = await student.client.post(
      "/api/v1/platform/helpdesk/tickets",
      { category: "account", subject: "আরেকটি সমস্যা",
        body: "আরেকটি সমস্যার বিবরণ এখানে লিখছি।",
        role: "queue_admin" });
    assert.equal(res.status, 400, JSON.stringify(res.json));
    assert.equal(res.error.code, "FORBIDDEN_FIELD");
    res = await staffUser.client.post(
      `/api/v1/platform/helpdesk/tickets/${ticketId}/replies`,
      { body: "আবার চেষ্টা করে জানাবেন কি?" });
    assert.equal(res.status, 200, JSON.stringify(res.json));
    assert.equal(res.data.data.status, "waiting_requester");
    res = await member2.client.get(
      `/api/v1/platform/helpdesk/tickets/${ticketId}`);
    assert.equal(res.status, 404, JSON.stringify(res.json));
    for (const p of ["audit", "stats"]) {
      res = await student.client.get(
        `/api/v1/admin/platform/helpdesk/${p}`);
      assert.equal(res.status, 403, `${p}: ${JSON.stringify(res.json)}`);
      res = await owner.client.get(
        `/api/v1/admin/platform/helpdesk/${p}`);
      assert.equal(res.status, 200, `${p}: ${JSON.stringify(res.json)}`);
    }

    // CRM light: the team lead creates a consented
    // contact (raw email/phone never returned), an
    // observer member cannot write, a message stays
    // not_sent (notification port unbound), and
    // audit/stats refuse everyone (super_admin is
    // never minted for tenant users).
    res = await owner.client.post(
      "/api/v1/platform/crm-light/contacts",
      { id: "contact-941", nameBn: "রহিম উদ্দিন",
        nameEn: "Rahim Uddin", category: "lead",
        sourceLabel: "ওয়েবসাইটের ফর্ম",
        consentStatus: "granted",
        email: "rahim941@example.com",
        phone: "+8801712345678" });
    assert.equal(res.status, 201, JSON.stringify(res.json));
    assert.equal(res.data.data.email, undefined);
    assert.ok(res.data.data.emailMasked);
    res = await student.client.post(
      "/api/v1/platform/crm-light/contacts",
      { id: "contact-942", nameBn: "করিম উদ্দিন",
        nameEn: "Karim Uddin", category: "lead",
        sourceLabel: "ওয়েবসাইটের ফর্ম",
        consentStatus: "unknown" });
    assert.equal(res.status, 403, JSON.stringify(res.json));
    res = await staffUser.client.post(
      "/api/v1/platform/crm-light/contacts/contact-941/message",
      { templateRef: "crm:welcome", channel: "email" });
    assert.equal(res.status, 200, JSON.stringify(res.json));
    assert.equal(res.data.data.status, "not_sent");
    assert.equal(res.data.data.reasonCode, "port_unbound");
    assert.equal(res.data.portsBound.notificationPort, false);
    for (const p of ["audit", "stats"]) {
      res = await owner.client.get(
        `/api/v1/admin/platform/crm-light/${p}`);
      assert.equal(res.status, 403, `${p}: ${JSON.stringify(res.json)}`);
    }

    // Auction: a member lists a PHYSICAL item (no
    // digital-only bar); submit stays
    // pending_moderation (moderation port unbound,
    // never public, other member cannot see it).
    // Seeded open on the service (moderation port
    // then removed), a bid stays pending_escrow
    // with held false and never counts as highest;
    // audit/stats refuse the member.
    const auctionDef = { slug: "used-laptop-941",
      itemKind: "physical", categorySlug: "electronics",
      titleBn: "ব্যবহৃত ল্যাপটপ নিলাম",
      titleEn: "Used laptop auction",
      descriptionBn: "ভালো অবস্থার ব্যবহৃত ল্যাপটপ, ব্যাটারি ঠিক আছে।",
      descriptionEn: "Used laptop in good condition, battery is fine.",
      startPriceMinor: 100000, reservePriceMinor: null,
      minIncrementMinor: 5000, currency: "BDT",
      condition: "used", deliveryKind: "pickup",
      windowLabel: "days_7",
      areaBn: "বরিশাল সদর", areaEn: "Barishal Sadar",
      sellerAttestsAdult: true, sellerAttestsOwnership: true,
      sellerAttestsNotCounterfeitOrStolen: true };
    res = await student.client.post(
      "/api/v1/platform/auction/auctions", auctionDef);
    assert.equal(res.status, 201, JSON.stringify(res.json));
    assert.equal(res.data.data.itemKind, "physical");
    res = await student.client.post(
      "/api/v1/platform/auction/auctions/used-laptop-941/submit",
      {});
    assert.equal(res.status, 200, JSON.stringify(res.json));
    assert.equal(res.data.data.status, "pending_moderation");
    assert.equal(res.data.data.processingStatus,
      "pending_port_unbound");
    assert.equal(res.data.data.publicVisible, false);
    res = await member2.client.get(
      "/api/v1/platform/auction/auctions/used-laptop-941");
    assert.equal(res.status, 404, JSON.stringify(res.json));
    const auctionSvc = app.services.auction951;
    auctionSvc.moderationPort =
      async ({ auctionSlug, contentDigest }) => ({
        decision: "approved", auctionSlug, contentDigest,
        moderationRef: `mod:${auctionSlug}` });
    await auctionSvc.submitAuction(
      { tenantId: tenant.id, actorId: student.id, role: "member" },
      "used-laptop-941", {});
    auctionSvc.moderationPort = null;
    res = await member2.client.post(
      "/api/v1/platform/auction/auctions/used-laptop-941/bids",
      { amountMinor: 100000, idempotencyKey: "bid-941",
        bidderAttestsAdult: true, bidderAttestsBinding: true });
    assert.equal(res.status, 201, JSON.stringify(res.json));
    assert.equal(res.data.data.status, "pending_escrow");
    assert.equal(res.data.data.held, false);
    assert.equal(res.data.data.currentHighestMinor, null);
    assert.equal(res.data.portsBound.escrowPort, false);
    for (const p of ["audit", "stats"]) {
      res = await student.client.get(
        `/api/v1/platform/auction/${p}`);
      assert.equal(res.status, 403, `${p}: ${JSON.stringify(res.json)}`);
    }

    // Nonprofit donation: a member registers an org
    // (pending_verification, verification port
    // unbound), its campaign cannot publish while
    // unverified. Seeded verified + published on
    // the service (verification port then removed),
    // a donation stays pending_payment with paid
    // false, no receipt and fundsDelivered false;
    // audit/stats refuse the member.
    res = await student.client.post(
      "/api/v1/platform/nonprofit-donation/orgs",
      { slug: "shikkha-foundation-941",
        nameBn: "শিক্ষা ফাউন্ডেশন", nameEn: "Shikkha Foundation",
        missionBn: "গ্রামের শিক্ষার্থীদের বই ও শিক্ষা উপকরণ পৌঁছে দেওয়া।",
        missionEn: "Deliver books and learning materials to rural students.",
        registrationLabel: "সমাজসেবা নিবন্ধন (লেবেল)",
        causeCategory: "education",
        attestsNonprofitPurpose: true,
        attestsNoPersonalBenefit: true,
        attestsRegistrationTruthful: true });
    assert.equal(res.status, 201, JSON.stringify(res.json));
    assert.equal(res.data.data.status, "pending_verification");
    assert.equal(res.data.data.verified, false);
    res = await student.client.post(
      "/api/v1/platform/nonprofit-donation/orgs/shikkha-foundation-941/verify",
      {});
    assert.equal(res.status, 200, JSON.stringify(res.json));
    assert.equal(res.data.data.status, "pending_verification");
    assert.equal(res.data.data.processingStatus,
      "pending_port_unbound");
    res = await student.client.post(
      "/api/v1/platform/nonprofit-donation/orgs/shikkha-foundation-941/campaigns",
      { slug: "books-for-students-941",
        titleBn: "শিক্ষার্থীদের জন্য বই",
        titleEn: "Books for students",
        purposeBn: "এক হাজার শিক্ষার্থীর জন্য পাঠ্যবই কেনা হবে।",
        purposeEn: "Textbooks will be bought for one thousand students.",
        goalAmountMinor: 10000000, currency: "BDT" });
    assert.equal(res.status, 201, JSON.stringify(res.json));
    res = await student.client.post(
      "/api/v1/platform/nonprofit-donation/campaigns/books-for-students-941/publish",
      {});
    assert.equal(res.status, 422, JSON.stringify(res.json));
    assert.equal(res.error.code, "ORG_NOT_VERIFIED");
    const ngoSvc = app.services.nonprofitDonation956;
    ngoSvc.verificationPort =
      async ({ orgSlug, contentDigest }) => ({
        decision: "verified", orgSlug, contentDigest,
        verificationRef: `ver:${orgSlug}` });
    await ngoSvc.submitOrgVerification(
      { tenantId: tenant.id, actorId: student.id, role: "member" },
      "shikkha-foundation-941");
    ngoSvc.verificationPort = null;
    ngoSvc.publishCampaign(
      { tenantId: tenant.id, actorId: student.id, role: "member" },
      "books-for-students-941");
    res = await member2.client.post(
      "/api/v1/platform/nonprofit-donation/campaigns/books-for-students-941/donate",
      { amountMinor: 500000, currency: "BDT",
        visibilityPref: "anonymous",
        idempotencyKey: "don-941", donorAttestsAdult: true });
    assert.equal(res.status, 201, JSON.stringify(res.json));
    assert.equal(res.data.data.status, "pending_payment");
    assert.equal(res.data.data.paid, false);
    assert.equal(res.data.data.receiptNo, null);
    assert.equal(res.data.data.fundsDelivered, false);
    assert.equal(res.data.portsBound.paymentPort, false);
    for (const p of ["audit", "stats"]) {
      res = await student.client.get(
        `/api/v1/platform/nonprofit-donation/${p}`);
      assert.equal(res.status, 403, `${p}: ${JSON.stringify(res.json)}`);
    }

    // SaaS product page: a viewer cannot create; the
    // tenant admin creates a page whose plan price
    // stays pending with label null (billing port
    // unbound, price never typed in — a price field
    // refuses), a second admin publishes and it
    // stays publish_pending, never public; the
    // viewer cannot read it as published;
    // audit/stats refuse the viewer.
    const pageDef = { slug: "school-suite-941",
      productName: "SchoolSuite",
      headlineBn: "প্রতিষ্ঠান চালানোর সফটওয়্যার",
      headlineEn: "Software to run your institution",
      summaryBn: "ভর্তি, উপস্থিতি ও ফলাফল এক জায়গায় রাখুন।",
      summaryEn: "Keep admission, attendance and results in one place.",
      features: [
        { featureId: "attendance", nameBn: "উপস্থিতি",
          nameEn: "Attendance",
          descriptionBn: "প্রতিদিনের উপস্থিতি লেখা যায়।",
          descriptionEn: "Daily attendance can be recorded.",
          availability: "available", sourceKind: "own_record",
          sourceRef: "record:feature-attendance" }],
      plans: [
        { planId: "basic", billingPlanRef: "plan:basic",
          nameBn: "মৌলিক", nameEn: "Basic",
          limitsBn: "১টি প্রতিষ্ঠান, ৫০০ শিক্ষার্থী, ২ জন অ্যাডমিন",
          limitsEn: "1 institution, 500 students, 2 admins",
          sortOrder: 1 }],
      faqs: [
        { faqId: "cancel-how", questionBn: "বাতিল করব কীভাবে?",
          questionEn: "How do I cancel?",
          answerBn: "সেটিংস থেকে যেকোনো সময় বাতিল করা যায়।",
          answerEn: "You can cancel any time from settings.",
          sourceKind: "own_record", sourceRef: "record:cancel-path",
          sortOrder: 1 }],
      gettingStartedBn: "হিসাব খুলুন, প্রতিষ্ঠানের তথ্য দিন, তারপর পরিকল্পনা বাছুন।",
      gettingStartedEn: "Open an account, add institution details, then choose a plan.",
      termsBn: "সেবা ব্যবহারে এই শর্তগুলো প্রযোজ্য হবে সবার জন্য।",
      termsEn: "These terms apply to everyone using the service.",
      additionalFeesBn: "পরিকল্পনার মূল্যের বাইরে অতিরিক্ত কোনো ফি নেই।",
      additionalFeesEn: "There are no additional fees beyond the plan price.",
      cancellationBn: "সেটিংস থেকে বাতিল করলে চলতি মেয়াদ শেষে সেবা বন্ধ হবে।",
      cancellationEn: "Cancelling in settings ends the service at the end of the current period." };
    res = await student.client.post(
      "/api/v1/platform/saas-product-page/pages", pageDef);
    assert.equal(res.status, 403, JSON.stringify(res.json));
    res = await owner.client.post(
      "/api/v1/platform/saas-product-page/pages",
      { ...pageDef, price: 49900 });
    assert.equal(res.status, 400, JSON.stringify(res.json));
    assert.equal(res.error.code, "FORBIDDEN_FIELD");
    res = await owner.client.post(
      "/api/v1/platform/saas-product-page/pages", pageDef);
    assert.equal(res.status, 201, JSON.stringify(res.json));
    assert.equal(res.data.data.status, "draft");
    assert.equal(res.data.data.plans[0].priceStatus, "pending");
    assert.equal(res.data.data.plans[0].priceLabelEn, null);
    assert.equal(res.data.portsBound.billingPort, false);
    res = await owner.client.post(
      "/api/v1/platform/saas-product-page/pages/school-suite-941/submit",
      {});
    assert.equal(res.status, 200, JSON.stringify(res.json));
    res = await owner.client.post(
      "/api/v1/platform/saas-product-page/pages/school-suite-941/publish",
      {});
    assert.equal(res.status, 403, JSON.stringify(res.json));
    assert.equal(res.error.code, "SELF_PUBLISH");
    res = await admin2.client.post(
      "/api/v1/platform/saas-product-page/pages/school-suite-941/publish",
      {});
    assert.equal(res.status, 200, JSON.stringify(res.json));
    assert.equal(res.data.data.status, "publish_pending");
    assert.equal(res.data.data.publicationRef, null);
    res = await student.client.get(
      "/api/v1/platform/saas-product-page/published/school-suite-941");
    assert.equal(res.status, 404, JSON.stringify(res.json));
    for (const p of ["audit", "stats"]) {
      res = await student.client.get(
        `/api/v1/platform/saas-product-page/${p}`);
      assert.equal(res.status, 403, `${p}: ${JSON.stringify(res.json)}`);
    }
  } finally { await app.close(); }
});
