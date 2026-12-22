/**
 * Steps 891-915 coordinator merge regression:
 * magazine, landing page, company site, gallery,
 * CV site — 106 operations mounted once under
 * platform, membership and child-safety age band/
 * class re-read per request (unknown age is never
 * proven adult), staff grant never bound or minted
 * from a self-claimed identity = denied (no tenant
 * user is staff, super_admin, qa, verifier or CV
 * moderator; magazine/landing/company/gallery
 * refuse staff roles outright, CV audit/stats/
 * reinstate refuse everyone here), no audit sink
 * port exists in these modules (internal append-
 * only audit, auditChain false, audit rows own-
 * tenant only), and publish/entitlement,
 * publish/lead/entitlement, publish/domain/
 * storage/contact, storage/scan/variant and
 * publish/export ports honestly unbound (issues/
 * pages/sites/CVs publish_pending and never
 * public, leads not_sent with conversionRate null,
 * gallery items pending_storage/pending_scan with
 * mediaRef null, CV export_pending, claims
 * self_declared_unverified, ageVerified false).
 * Exact, parameter-pattern and literal/parameter
 * overlap collisions against the live surface and
 * inside the new surface were counted zero, so no
 * family needed a prefix. The published landing
 * page below is seeded directly on the service
 * (publish port the tenant wiring never binds),
 * then the port is removed again — every assertion
 * after seeding runs over real HTTP through
 * createWiredApp, in-memory. Live PostgreSQL
 * migration/RLS is NOT proven here. Customers 0,
 * revenue 0, pilot 0.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { createWiredApp } from "../wiring.js";
import {
  MAGAZINE_ROUTE_PERMISSIONS,
  LANDING_PAGE_ROUTE_PERMISSIONS,
  COMPANY_SITE_ROUTE_PERMISSIONS,
  GALLERY_ROUTE_PERMISSIONS,
  CV_SITE_ROUTE_PERMISSIONS,
} from "../wiring-steps-0891-0915.js";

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
  ...Object.entries(MAGAZINE_ROUTE_PERMISSIONS),
  ...Object.entries(LANDING_PAGE_ROUTE_PERMISSIONS),
  ...Object.entries(COMPANY_SITE_ROUTE_PERMISSIONS),
  ...Object.entries(GALLERY_ROUTE_PERMISSIONS),
  ...Object.entries(CV_SITE_ROUTE_PERMISSIONS),
].map(([key, permission]) => {
  const [method, path] = key.split(" ");
  return [method, path, permission];
});

test("891-915 routes mounted once with exact gates; anonymous refused", async () => {
  assert.equal(
    Object.keys(MAGAZINE_ROUTE_PERMISSIONS).length, 23);
  assert.equal(Object.keys(
    LANDING_PAGE_ROUTE_PERMISSIONS).length, 18);
  assert.equal(Object.keys(
    COMPANY_SITE_ROUTE_PERMISSIONS).length, 21);
  assert.equal(
    Object.keys(GALLERY_ROUTE_PERMISSIONS).length, 23);
  assert.equal(
    Object.keys(CV_SITE_ROUTE_PERMISSIONS).length, 21);
  assert.equal(new Set(ALL.map(([m, p]) => `${m} ${p}`)).size, 106);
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
    for (const phantom of ["magazine", "landing-page",
      "company-site", "gallery", "cv-site"])
      assert.ok(!summary.wired.includes(phantom), phantom);
    assert.deepEqual(summary.noEntry, []);
    assert.equal(summary.discovered, 49); // no new top-level module
    assert.equal(app.router.size, 3804); // +32 steps 991-1000, +86 steps 966-990, +115 steps 941-965, +120 steps 916-940, 3345 + 106
    assert.deepEqual(ALL.filter(([m]) => m === "DELETE"), [
      ["DELETE",
        "/api/v1/platform/gallery/albums/:slug/items/:itemId",
        "tenant.resource.read"],
      ["DELETE", "/api/v1/platform/cv-site/entries/:entryId",
        "tenant.resource.read"],
      ["DELETE", "/api/v1/platform/cv-site/skills/:skillId",
        "tenant.resource.read"],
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
    assert.deepEqual(app.services.magazineWiring.portsBound,
      { publishPort: false, entitlementPort: false,
        staffGrant: false, internalAudit: true,
        auditChain: false });
    assert.deepEqual(app.services.landingPageWiring.portsBound,
      { publishPort: false, leadPort: false,
        entitlementPort: false, staffGrant: false,
        internalAudit: true, auditChain: false });
    assert.deepEqual(app.services.companySiteWiring.portsBound,
      { publishPort: false, domainPort: false,
        storagePort: false, contactPort: false,
        staffGrant: false, internalAudit: true,
        auditChain: false });
    assert.deepEqual(app.services.galleryWiring.portsBound,
      { storagePort: false, scanPort: false,
        variantPort: false, staffGrant: false,
        internalAudit: true, auditChain: false });
    assert.deepEqual(app.services.cvSiteWiring.portsBound,
      { publishPort: false, exportPort: false,
        moderator: false, staffGrant: false,
        internalAudit: true, auditChain: false });
  } finally { await app.close(); }
});

test("891-915 chain: honest blocked ports, staff denied, conversionRate null", async () => {
  const app = await createWiredApp(
    { loadModuleCode: false, rateLimit: false });
  try {
    const { port } = await app.start(0);
    const base = `http://127.0.0.1:${port}`;
    const owner = await makeUser(base, "zeta891owner");
    const tenant = await makeTenant(owner, "zeta891school");
    const student = await makeUser(base, "zeta891student");
    await addMember(owner, tenant, student, "member");
    const admin2 = await makeUser(base, "zeta891admin");
    await addMember(owner, tenant, admin2, "admin");

    // Magazine: a member (reader) cannot create; the
    // tenant admin creates issue/section/article and
    // submits, self-approval refuses, a second admin
    // approves and publishes — publish stays
    // publish_pending (publish port unbound, never
    // public), the reader cannot read it, a staff
    // claim refuses, audit/stats refuse the reader.
    const issueDef = { issueKey: "issue-12", issueNumber: 12,
      titleBn: "নদীর সংখ্যা", titleEn: "The River Issue",
      subtitleBn: "নদী ও মানুষের গল্প",
      subtitleEn: "Stories of rivers and people",
      coverRef: "cover:river-12",
      coverAltBn: "নদীর ধারে নৌকার প্রচ্ছদ",
      coverAltEn: "Cover with a boat by the river" };
    let res = await student.client.post(
      "/api/v1/platform/magazine/issues", issueDef);
    assert.equal(res.status, 403, JSON.stringify(res.json));
    res = await owner.client.post(
      "/api/v1/platform/magazine/issues", issueDef);
    assert.equal(res.status, 201, JSON.stringify(res.json));
    assert.equal(res.data.portsBound.publishPort, false);
    res = await owner.client.post(
      "/api/v1/platform/magazine/issues/issue-12/sections",
      { sectionKey: "features", titleBn: "বিশেষ লেখা",
        titleEn: "Features" });
    assert.equal(res.status, 200, JSON.stringify(res.json));
    res = await owner.client.post(
      "/api/v1/platform/magazine/issues/issue-12/articles",
      { articleKey: "river-story", sectionKey: "features",
        titleBn: "নদীর গল্প", titleEn: "Story of the river",
        summaryBn: "নদীপাড়ের মানুষের জীবন",
        summaryEn: "Life of the people by the river",
        bodyBn: "নদীর ধারে বসবাস করা মানুষের প্রতিদিনের জীবনের গল্প।",
        bodyEn: "The everyday life of people living beside the river.",
        originalWork: true });
    assert.equal(res.status, 200, JSON.stringify(res.json));
    res = await owner.client.post(
      "/api/v1/platform/magazine/issues/issue-12/submit", {});
    assert.equal(res.status, 200, JSON.stringify(res.json));
    res = await owner.client.post(
      "/api/v1/platform/magazine/issues/issue-12/approve", {});
    assert.equal(res.status, 403, JSON.stringify(res.json));
    res = await admin2.client.post(
      "/api/v1/platform/magazine/issues/issue-12/approve", {});
    assert.equal(res.status, 200, JSON.stringify(res.json));
    res = await admin2.client.post(
      "/api/v1/platform/magazine/issues/issue-12/publish", {});
    assert.equal(res.status, 200, JSON.stringify(res.json));
    assert.equal(res.data.data.status, "publish_pending");
    assert.equal(res.data.data.publicationStatus,
      "pending_port_unbound");
    assert.equal(res.data.data.publicationRef, null);
    assert.equal(res.data.data.publicVisible, false);
    res = await student.client.get(
      "/api/v1/platform/magazine/issues/issue-12");
    assert.equal(res.status, 404, JSON.stringify(res.json));
    res = await owner.client.post(
      "/api/v1/platform/magazine/issues",
      { ...issueDef, issueKey: "issue-13", issueNumber: 13,
        role: "super_admin" });
    assert.equal(res.status, 400, JSON.stringify(res.json));
    assert.equal(res.error.code, "FORBIDDEN_FIELD");
    for (const p of ["audit", "stats"]) {
      res = await student.client.get(
        `/api/v1/platform/magazine/${p}`);
      assert.equal(res.status, 403, `${p}: ${JSON.stringify(res.json)}`);
    }

    // Landing page: a viewer cannot create; the
    // tenant admin creates and submits, self-publish
    // refuses, a second admin's publish stays
    // publish_pending, the viewer cannot read it as
    // published, the report conversionRate stays
    // null. On a seeded published page a consented
    // lead stays not_sent (lead port unbound).
    const pageDef = { slug: "course-offer",
      titleBn: "কোর্সের প্রস্তাব", titleEn: "Course offer",
      offerBn: "অনলাইন কোর্সে ভর্তির তথ্য জানুন।",
      offerEn: "Learn about enrolling in the online course.",
      audienceClass: "general", accessClass: "public",
      leadCollection: true,
      leadPurposeBn: "ভর্তির তথ্য পাঠাতে আপনার যোগাযোগ ব্যবহার হবে।",
      leadPurposeEn: "Your contact will be used to send enrolment details.",
      ctaKind: "lead_form",
      claims: [{ claimId: "claim-1",
        textBn: "কোর্সটি অনলাইনে চলে।",
        textEn: "The course runs online.",
        sourceKind: "own_record", sourceRef: "record:course-1" }],
      variants: [
        { variantId: "variant-a", headlineBn: "অনলাইনে শিখুন",
          headlineEn: "Learn online", messageBn: "ঘরে বসে ক্লাস করুন।",
          messageEn: "Join classes from home.",
          ctaLabelBn: "তথ্য জানুন", ctaLabelEn: "Get details" }] };
    res = await student.client.post(
      "/api/v1/platform/landing-page/pages", pageDef);
    assert.equal(res.status, 403, JSON.stringify(res.json));
    res = await owner.client.post(
      "/api/v1/platform/landing-page/pages", pageDef);
    assert.equal(res.status, 201, JSON.stringify(res.json));
    assert.equal(res.data.portsBound.leadPort, false);
    res = await owner.client.post(
      "/api/v1/platform/landing-page/pages/course-offer/submit", {});
    assert.equal(res.status, 200, JSON.stringify(res.json));
    res = await owner.client.post(
      "/api/v1/platform/landing-page/pages/course-offer/publish", {});
    assert.equal(res.status, 403, JSON.stringify(res.json));
    res = await admin2.client.post(
      "/api/v1/platform/landing-page/pages/course-offer/publish", {});
    assert.equal(res.status, 200, JSON.stringify(res.json));
    assert.equal(res.data.data.status, "publish_pending");
    assert.equal(res.data.data.publicationRef, null);
    res = await student.client.get(
      "/api/v1/platform/landing-page/published/course-offer");
    assert.equal(res.status, 404, JSON.stringify(res.json));
    res = await owner.client.get(
      "/api/v1/platform/landing-page/pages/course-offer/report");
    assert.equal(res.status, 200, JSON.stringify(res.json));
    assert.equal(res.data.data.conversionRate, null);
    const landingSvc = app.services.landingPage896;
    landingSvc.publishPort = async ({ slug, version, contentHash }) => ({
      published: true, slug, version, contentHash,
      publicationRef: `pub:${slug}:${version}` });
    const seedEditor = { tenantId: tenant.id,
      actorId: owner.id, role: "editor" };
    landingSvc.createPage(seedEditor,
      { ...pageDef, slug: "seeded-offer" });
    landingSvc.submitPage(seedEditor, "seeded-offer", {});
    await landingSvc.publishPage(
      { tenantId: tenant.id, actorId: admin2.id,
        role: "tenant_admin" }, "seeded-offer", {});
    landingSvc.publishPort = null;
    res = await student.client.post(
      "/api/v1/platform/landing-page/pages/seeded-offer/leads",
      { leadId: "lead-891", variantId: "variant-a",
        name: "আগ্রহী ব্যক্তি",
        contactEmail: "person@example.com", consent: true });
    assert.equal(res.status, 201, JSON.stringify(res.json));
    assert.equal(res.data.data.deliveryStatus, "not_sent");
    for (const p of ["audit", "stats"]) {
      res = await student.client.get(
        `/api/v1/platform/landing-page/${p}`);
      assert.equal(res.status, 403, `${p}: ${JSON.stringify(res.json)}`);
    }

    // Company site: a viewer cannot create; the
    // tenant admin creates site + service, submits
    // and publishes — publish stays publish_pending
    // (storage/domain/publish ports unbound, never
    // public), the public page is absent, audit/
    // stats refuse the viewer.
    const siteDef = { slug: "acme-digital",
      displayNameBn: "অ্যাকমি ডিজিটাল",
      displayNameEn: "Acme Digital",
      taglineBn: "ডিজিটাল সেবা সহজভাবে",
      taglineEn: "Digital services, simply",
      aboutBn: "আমরা ডিজিটাল সেবা দিই।",
      aboutEn: "We provide digital services.",
      foundedYear: 2020, logoFileId: "media:logo-1",
      logoSizeBytes: 2048 };
    res = await student.client.post(
      "/api/v1/platform/company-site/sites", siteDef);
    assert.equal(res.status, 403, JSON.stringify(res.json));
    res = await owner.client.post(
      "/api/v1/platform/company-site/sites", siteDef);
    assert.equal(res.status, 201, JSON.stringify(res.json));
    assert.equal(res.data.portsBound.publishPort, false);
    res = await owner.client.post(
      "/api/v1/platform/company-site/sites/acme-digital/services",
      { serviceId: "web-care", titleBn: "ওয়েব যত্ন",
        titleEn: "Web care", summaryBn: "সাইটের নিয়মিত যত্ন",
        summaryEn: "Regular site care",
        bodyBn: "আমরা সাইট হালনাগাদ রাখি।",
        bodyEn: "We keep sites updated.", sortOrder: 1,
        visibility: "public" });
    assert.equal(res.status, 200, JSON.stringify(res.json));
    res = await owner.client.post(
      "/api/v1/platform/company-site/sites/acme-digital/submit", {});
    assert.equal(res.status, 200, JSON.stringify(res.json));
    res = await owner.client.post(
      "/api/v1/platform/company-site/sites/acme-digital/publish", {});
    assert.equal(res.status, 200, JSON.stringify(res.json));
    assert.equal(res.data.data.status, "publish_pending");
    assert.equal(res.data.data.publicationRef, null);
    res = await student.client.get(
      "/api/v1/platform/company-site/public/company/acme-digital");
    assert.equal(res.status, 404, JSON.stringify(res.json));
    for (const p of ["audit", "stats"]) {
      res = await student.client.get(
        `/api/v1/platform/company-site/${p}`);
      assert.equal(res.status, 403, `${p}: ${JSON.stringify(res.json)}`);
    }

    // Gallery: a member creates an album and adds a
    // photo — the item stays pending_storage with
    // mediaRef null (storage/scan/variant ports
    // unbound, no fake image), publishing the empty
    // album refuses, DELETE withdraws the item,
    // audit/stats refuse the member.
    res = await student.client.post(
      "/api/v1/platform/gallery/albums",
      { slug: "science-fair", titleBn: "বিজ্ঞান মেলার ছবি",
        titleEn: "Science fair photos",
        intendedVisibility: "public" });
    assert.equal(res.status, 201, JSON.stringify(res.json));
    assert.equal(res.data.portsBound.storagePort, false);
    res = await student.client.post(
      "/api/v1/platform/gallery/albums/science-fair/items",
      { fileName: "fair-1.jpg", mimeType: "image/jpeg",
        byteSize: 120000, width: 1600, height: 1200,
        contentDigest: "a".repeat(64),
        captionBn: "বিজ্ঞান মেলায় শিক্ষার্থীদের প্রকল্প",
        captionEn: "Student projects at the science fair",
        altTextBn: "টেবিলে সাজানো বিজ্ঞান প্রকল্প",
        altTextEn: "Science projects arranged on a table",
        creditText: "ছবি: বিদ্যালয় গণমাধ্যম দল",
        licenseNote: "বিদ্যালয়ের নিজস্ব ছবি, কৃতিত্বসহ ব্যবহারযোগ্য",
        rightsBasis: "own_work", rightsAttested: true,
        depictsChild: false });
    assert.equal(res.status, 201, JSON.stringify(res.json));
    assert.equal(res.data.data.status, "pending_storage");
    assert.equal(res.data.data.mediaRef, null);
    const itemId = res.data.data.itemId;
    res = await student.client.post(
      "/api/v1/platform/gallery/albums/science-fair/publish", {});
    assert.equal(res.status, 422, JSON.stringify(res.json));
    assert.equal(res.error.code, "EMPTY_ALBUM");
    res = await owner.client.get("/api/v1/platform/gallery/stats");
    assert.equal(res.status, 200, JSON.stringify(res.json));
    assert.equal(res.data.data.pendingItems, 1);
    assert.equal(res.data.data.readyItems, 0);
    res = await student.client.delete(
      `/api/v1/platform/gallery/albums/science-fair/items/${itemId}`,
      { body: { reason: "ভুল ছবি উঠেছিল" } });
    assert.equal(res.status, 200, JSON.stringify(res.json));
    for (const p of ["audit", "stats"]) {
      res = await student.client.get(
        `/api/v1/platform/gallery/${p}`);
      assert.equal(res.status, 403, `${p}: ${JSON.stringify(res.json)}`);
    }

    // CV site: every member is cv_owner of their own
    // CV only; profile/entry/skill save, publish
    // stays publish_pending (publish port unbound,
    // never public), export refuses unpublished,
    // claims stay self_declared_unverified and
    // ageVerified false, moderator audit/stats/
    // reinstate refuse everyone (moderator never
    // minted), DELETE removes entry and skill.
    res = await student.client.put("/api/v1/platform/cv-site/profile",
      { slug: "rahim-uddin", headlineBn: "ওয়েব ডেভেলপার",
        headlineEn: "Web developer",
        summaryBn: "পাঁচ বছর ধরে ওয়েব অ্যাপ বানাই।",
        summaryEn: "I have built web apps for five years.",
        visibility: "public", adultDeclared: true });
    assert.equal(res.status, 200, JSON.stringify(res.json));
    assert.equal(res.data.data.claimStatus,
      "self_declared_unverified");
    assert.equal(res.data.data.ageVerified, false);
    assert.equal(res.data.portsBound.moderator, false);
    res = await student.client.post("/api/v1/platform/cv-site/entries",
      { entryId: "job-1", entryKind: "experience",
        titleBn: "সফটওয়্যার প্রকৌশলী",
        titleEn: "Software engineer",
        organizationBn: "উদাহরণ লিমিটেড",
        organizationEn: "Example Ltd",
        startLabel: "2021", endLabel: "present",
        descriptionBn: "ওয়েব অ্যাপ তৈরি ও রক্ষণাবেক্ষণ।",
        descriptionEn: "Built and maintained web apps.",
        sortOrder: 1 });
    assert.equal(res.status, 201, JSON.stringify(res.json));
    res = await student.client.post("/api/v1/platform/cv-site/skills",
      { skillId: "js", skillNameBn: "জাভাস্ক্রিপ্ট",
        skillNameEn: "JavaScript", levelLabel: "advanced",
        evidenceUrl: "https://example.com/work" });
    assert.equal(res.status, 201, JSON.stringify(res.json));
    res = await student.client.post(
      "/api/v1/platform/cv-site/publish", {});
    assert.equal(res.status, 200, JSON.stringify(res.json));
    assert.equal(res.data.data.status, "publish_pending");
    assert.equal(res.data.data.publicVisible, false);
    res = await owner.client.get(
      "/api/v1/platform/cv-site/public/rahim-uddin");
    assert.equal(res.status, 404, JSON.stringify(res.json));
    res = await student.client.post(
      "/api/v1/platform/cv-site/export", { format: "pdf" });
    assert.equal(res.status, 409, JSON.stringify(res.json));
    assert.equal(res.error.code, "EXPORT_NOT_PUBLISHED");
    for (const p of ["audit", "stats"]) {
      res = await owner.client.get(
        `/api/v1/platform/cv-site/${p}`);
      assert.equal(res.status, 403, `${p}: ${JSON.stringify(res.json)}`);
    }
    res = await owner.client.post(
      "/api/v1/platform/cv-site/reinstate/rahim-uddin", {});
    assert.equal(res.status, 403, JSON.stringify(res.json));
    res = await student.client.delete(
      "/api/v1/platform/cv-site/entries/job-1");
    assert.equal(res.status, 200, JSON.stringify(res.json));
    res = await student.client.delete(
      "/api/v1/platform/cv-site/skills/js");
    assert.equal(res.status, 200, JSON.stringify(res.json));
  } finally { await app.close(); }
});
