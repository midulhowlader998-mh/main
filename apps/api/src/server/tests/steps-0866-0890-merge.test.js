/**
 * Steps 866-890 coordinator merge regression: page
 * builder, form builder, template library, blog,
 * news — 94 operations mounted once under platform,
 * membership and child-safety age band/class re-read
 * per request (unknown age is never proven adult),
 * staff grant never bound or minted from a
 * self-claimed identity = denied (no tenant user is
 * a super_admin or ops_observer; form-builder audit/
 * stats and template-library review/suspend/
 * reinstate/review-queue/audit/stats all refuse
 * tenant users, page/blog/news refuse staff roles
 * outright), no audit sink port exists in these
 * modules (internal append-only audit, auditChain
 * false), and publish/storage/entitlement,
 * submission-store/notification/file-validation,
 * entitlement/storage/asset-verify/apply, publish/
 * moderation/entitlement and news publish ports
 * honestly unbound (pages/posts/articles
 * publish_pending and never public, submissions
 * pending with notification not_sent, installs
 * pending_entitlement/pending_storage, human-
 * approved comments moderation_pending and
 * invisible, news readerCount null not_measured).
 * Exact, parameter-pattern and literal/parameter
 * overlap collisions against the live surface and
 * inside the new surface were counted zero, so no
 * family needed a prefix. The published blog post
 * and templates below are seeded directly on the
 * service (staff review / publish port that the
 * tenant wiring never binds), then the ports are
 * removed again — every assertion after seeding
 * runs over real HTTP through createWiredApp,
 * in-memory. Live PostgreSQL migration/RLS is NOT
 * proven here. Customers 0, revenue 0, pilot 0.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { createWiredApp } from "../wiring.js";
import {
  PAGE_BUILDER_ROUTE_PERMISSIONS,
  FORM_BUILDER_ROUTE_PERMISSIONS,
  TEMPLATE_LIBRARY_ROUTE_PERMISSIONS,
  BLOG_ROUTE_PERMISSIONS,
  NEWS_ROUTE_PERMISSIONS,
} from "../wiring-steps-0866-0890.js";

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
  ...Object.entries(PAGE_BUILDER_ROUTE_PERMISSIONS),
  ...Object.entries(FORM_BUILDER_ROUTE_PERMISSIONS),
  ...Object.entries(TEMPLATE_LIBRARY_ROUTE_PERMISSIONS),
  ...Object.entries(BLOG_ROUTE_PERMISSIONS),
  ...Object.entries(NEWS_ROUTE_PERMISSIONS),
].map(([key, permission]) => {
  const [method, path] = key.split(" ");
  return [method, path, permission];
});

test("866-890 routes mounted once with exact gates; anonymous refused", async () => {
  assert.equal(
    Object.keys(PAGE_BUILDER_ROUTE_PERMISSIONS).length, 15);
  assert.equal(
    Object.keys(FORM_BUILDER_ROUTE_PERMISSIONS).length, 14);
  assert.equal(Object.keys(
    TEMPLATE_LIBRARY_ROUTE_PERMISSIONS).length, 21);
  assert.equal(
    Object.keys(BLOG_ROUTE_PERMISSIONS).length, 25);
  assert.equal(
    Object.keys(NEWS_ROUTE_PERMISSIONS).length, 19);
  assert.equal(new Set(ALL.map(([m, p]) => `${m} ${p}`)).size, 94);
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
    for (const phantom of ["page-builder", "form-builder",
      "template-library", "blog", "news"])
      assert.ok(!summary.wired.includes(phantom), phantom);
    assert.deepEqual(summary.noEntry, []);
    assert.equal(summary.discovered, 49); // no new top-level module
    assert.equal(app.router.size, 3804); // +32 steps 991-1000, +86 steps 966-990, +115 steps 941-965, +120 steps 916-940, +106 steps 891-915, 3251 + 94
    assert.deepEqual(ALL.filter(([m]) => m === "DELETE"), [
      ["DELETE",
        "/api/v1/platform/template-library/installations/:installationId",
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
    assert.deepEqual(app.services.pageBuilderWiring.portsBound,
      { publishPort: false, storagePort: false,
        entitlementPort: false, staffGrant: false,
        internalAudit: true, auditChain: false });
    assert.deepEqual(app.services.formBuilderWiring.portsBound,
      { submissionStorePort: false,
        notificationPort: false,
        fileValidationPort: false, superAdmin: false,
        staffGrant: false, internalAudit: true,
        auditChain: false });
    assert.deepEqual(
      app.services.templateLibraryWiring.portsBound,
      { entitlementPort: false, storagePort: false,
        assetVerifyPort: false, applyPort: false,
        opsObserver: false, superAdmin: false,
        staffGrant: false, internalAudit: true,
        auditChain: false });
    assert.deepEqual(app.services.blogWiring.portsBound,
      { publishPort: false, moderationPort: false,
        entitlementPort: false, staffGrant: false,
        internalAudit: true, auditChain: false });
    assert.deepEqual(app.services.newsWiring.portsBound,
      { publishPort: false, staffGrant: false,
        internalAudit: true, auditChain: false });
  } finally { await app.close(); }
});

test("866-890 chain: honest blocked ports, staff denied, readerCount null", async () => {
  const app = await createWiredApp(
    { loadModuleCode: false, rateLimit: false });
  try {
    const { port } = await app.start(0);
    const base = `http://127.0.0.1:${port}`;
    const owner = await makeUser(base, "zeta866owner");
    const tenant = await makeTenant(owner, "zeta866school");
    const student = await makeUser(base, "zeta866student");
    await addMember(owner, tenant, student, "member");
    const admin2 = await makeUser(base, "zeta866admin");
    await addMember(owner, tenant, admin2, "admin");

    // Page builder: a viewer (member) cannot create;
    // the tenant admin creates, saves blocks and
    // submits; self-publish refuses, a second admin's
    // publish stays publish_pending (publish port
    // unbound, never public), the viewer cannot read
    // it as published, a staff claim refuses, audit/
    // stats refuse the viewer.
    const pageDef = { slug: "about-us",
      titleBn: "আমাদের কথা", titleEn: "About us",
      audienceClass: "general", accessClass: "public" };
    let res = await student.client.post(
      "/api/v1/platform/page-builder/pages", pageDef);
    assert.equal(res.status, 403, JSON.stringify(res.json));
    res = await owner.client.post(
      "/api/v1/platform/page-builder/pages", pageDef);
    assert.equal(res.status, 201, JSON.stringify(res.json));
    assert.equal(res.data.data.status, "draft");
    assert.equal(res.data.portsBound.publishPort, false);
    res = await owner.client.put(
      "/api/v1/platform/page-builder/pages/about-us/blocks",
      { blocks: [
        { blockId: "head-1", type: "heading", level: 1,
          textBn: "আমাদের কথা", textEn: "About us" },
        { blockId: "para-1", type: "paragraph",
          textBn: "আমরা একটি শিক্ষা প্রতিষ্ঠান।",
          textEn: "We are an education institution." }] });
    assert.equal(res.status, 200, JSON.stringify(res.json));
    res = await owner.client.post(
      "/api/v1/platform/page-builder/pages/about-us/submit", {});
    assert.equal(res.status, 200, JSON.stringify(res.json));
    res = await owner.client.post(
      "/api/v1/platform/page-builder/pages/about-us/publish", {});
    assert.equal(res.status, 403, JSON.stringify(res.json));
    res = await admin2.client.post(
      "/api/v1/platform/page-builder/pages/about-us/publish", {});
    assert.equal(res.status, 200, JSON.stringify(res.json));
    assert.equal(res.data.data.status, "publish_pending");
    assert.equal(res.data.data.publicationStatus,
      "pending_port_unbound");
    assert.equal(res.data.data.publicationRef, null);
    res = await student.client.get(
      "/api/v1/platform/page-builder/published/about-us");
    assert.equal(res.status, 404, JSON.stringify(res.json));
    res = await owner.client.post(
      "/api/v1/platform/page-builder/pages",
      { ...pageDef, slug: "claim-page", role: "super_admin" });
    assert.equal(res.status, 400, JSON.stringify(res.json));
    assert.equal(res.error.code, "FORBIDDEN_FIELD");
    for (const p of ["audit", "stats"]) {
      res = await student.client.get(
        `/api/v1/platform/page-builder/${p}`);
      assert.equal(res.status, 403, `${p}: ${JSON.stringify(res.json)}`);
    }

    // Form builder: a member cannot create; the
    // tenant admin creates and publishes a form and
    // submits to it — submission stays pending and
    // notification not_sent (store/notification ports
    // unbound, never stored/sent claims); the member
    // cannot read submissions; audit/stats refuse
    // (no super-admin grant).
    const formDef = { slug: "admission-interest",
      titleBn: "ভর্তির আগ্রহ", titleEn: "Admission interest",
      successMessageBn: "ধন্যবাদ, জমা পেয়েছি।",
      successMessageEn: "Thank you, received.",
      notifyEmail: "office@example.com",
      fields: [
        { fieldKey: "full_name", type: "text", required: true,
          labelBn: "পুরো নাম", labelEn: "Full name",
          validation: { minLength: 2, maxLength: 80 } },
        { fieldKey: "has_question", type: "boolean",
          required: true, labelBn: "প্রশ্ন আছে কি",
          labelEn: "Has a question" }] };
    res = await student.client.post(
      "/api/v1/platform/form-builder/forms", formDef);
    assert.equal(res.status, 403, JSON.stringify(res.json));
    res = await owner.client.post(
      "/api/v1/platform/form-builder/forms", formDef);
    assert.equal(res.status, 201, JSON.stringify(res.json));
    assert.equal(res.data.portsBound.submissionStorePort, false);
    res = await owner.client.post(
      "/api/v1/platform/form-builder/forms/admission-interest/publish",
      {});
    assert.equal(res.status, 200, JSON.stringify(res.json));
    assert.equal(res.data.data.status, "published");
    res = await owner.client.post(
      "/api/v1/platform/form-builder/forms/admission-interest/submissions",
      { values: { full_name: "রহিম উদ্দিন",
          has_question: false },
        idempotencyKey: "submit-866-1" });
    assert.equal(res.status, 201, JSON.stringify(res.json));
    assert.equal(res.data.data.status, "pending");
    assert.equal(res.data.data.notificationStatus, "not_sent");
    assert.equal(res.data.data.submissionPortBound, false);
    res = await student.client.get(
      "/api/v1/platform/form-builder/forms/admission-interest/submissions");
    assert.equal(res.status, 403, JSON.stringify(res.json));
    for (const p of ["audit", "stats"]) {
      res = await owner.client.get(
        `/api/v1/admin/platform/form-builder/${p}`);
      assert.equal(res.status, 403, `${p}: ${JSON.stringify(res.json)}`);
    }

    // Template library: a member creates and submits
    // a template; review, review-queue, audit and
    // stats refuse tenant users (no ops-observer/
    // super-admin grant), so nothing publishes from
    // the tenant surface. Two already-published
    // templates are seeded on the service (staff
    // review the tenant wiring never binds), then
    // asset-verify is removed again: installing the
    // paid one stays pending_entitlement, installing
    // the free one with assets stays pending_storage,
    // DELETE revokes honestly.
    const tplPayload = (over = {}) => ({
      name: "বিদ্যালয়ের মূল পৃষ্ঠা", category: "school-home",
      siteTypes: ["school"], priceTier: "free",
      licenceType: "own_original", originalWork: true,
      blocks: [
        { slotKey: "hero", type: "hero",
          sampleHeading: "নমুনা বিদ্যালয়",
          sampleBody: "নমুনা পরিচিতি", assetKey: "hero_img" },
        { slotKey: "about", type: "text",
          sampleHeading: "আমাদের সম্পর্কে",
          sampleBody: "নমুনা লেখা" }],
      assets: [{ assetKey: "hero_img", kind: "image",
        licence: "own_original", altText: "বিদ্যালয় ভবন",
        contentHash: "a".repeat(64) }],
      ...over });
    res = await student.client.post(
      "/api/v1/platform/template-library/templates", tplPayload());
    assert.equal(res.status, 201, JSON.stringify(res.json));
    const draftTplId = res.data.data.templateId;
    assert.equal(res.data.portsBound.entitlementPort, false);
    res = await student.client.post(
      `/api/v1/platform/template-library/templates/${draftTplId}/versions/1/submit`,
      {});
    assert.equal(res.status, 200, JSON.stringify(res.json));
    res = await owner.client.post(
      `/api/v1/admin/platform/template-library/templates/${draftTplId}/versions/1/review`,
      { decision: "approve",
        checks: { originalityChecked: true,
          licenceChecked: true, assetSafetyChecked: true } });
    assert.equal(res.status, 403, JSON.stringify(res.json));
    for (const p of ["review-queue", "audit", "stats"]) {
      res = await owner.client.get(
        `/api/v1/admin/platform/template-library/${p}`);
      assert.equal(res.status, 403, `${p}: ${JSON.stringify(res.json)}`);
    }
    const tplSvc = app.services.templateLibrary876;
    tplSvc.assetVerifyPort = async ({ assets }) => ({
      results: assets.map((a) => ({ assetKey: a.assetKey,
        verified: true })) });
    const seedCreator = { tenantId: tenant.id,
      actorId: owner.id, role: "member" };
    const seedOps = { tenantId: "platform-1",
      actorId: "ops-seed", role: "ops_observer",
      staffGrant: true };
    const seedChecks = { originalityChecked: true,
      licenceChecked: true, assetSafetyChecked: true };
    const paidTpl = tplSvc.createTemplate(seedCreator,
      tplPayload({ name: "পেইড ছাঁচ", priceTier: "paid" }));
    tplSvc.submitVersion(seedCreator, paidTpl.templateId, 1);
    await tplSvc.reviewVersion(seedOps, paidTpl.templateId, 1,
      { decision: "approve", checks: seedChecks });
    const freeTpl = tplSvc.createTemplate(seedCreator,
      tplPayload({ name: "মুক্ত ছাঁচ" }));
    tplSvc.submitVersion(seedCreator, freeTpl.templateId, 1);
    await tplSvc.reviewVersion(seedOps, freeTpl.templateId, 1,
      { decision: "approve", checks: seedChecks });
    tplSvc.assetVerifyPort = null;
    res = await owner.client.post(
      `/api/v1/platform/template-library/templates/${paidTpl.templateId}/install`,
      { siteId: "site-866", clientRequestKey: "req-paid-866" });
    assert.equal(res.status, 202, JSON.stringify(res.json));
    assert.equal(res.data.data.status, "pending_entitlement");
    res = await owner.client.post(
      `/api/v1/platform/template-library/templates/${freeTpl.templateId}/install`,
      { siteId: "site-866", clientRequestKey: "req-free-866" });
    assert.equal(res.status, 202, JSON.stringify(res.json));
    assert.equal(res.data.data.status, "pending_storage");
    const freeInstId = res.data.data.installationId;
    res = await owner.client.delete(
      `/api/v1/platform/template-library/installations/${freeInstId}`);
    assert.equal(res.status, 200, JSON.stringify(res.json));
    assert.equal(res.data.data.status, "revoked");

    // Blog: a member cannot create a post; the tenant
    // admin (author profile seeded with the published
    // post below) creates and submits a post,
    // self-publish refuses, a second admin's publish
    // stays publish_pending, the member cannot read
    // it. On the seeded published post a member
    // comment approved by the admin stays
    // moderation_pending and invisible (moderation
    // port unbound); audit/stats refuse the member.
    const blogSvc = app.services.blog881;
    blogSvc.publishPort = async ({ slug, contentHash }) => ({
      published: true, slug, contentHash,
      publicationRef: `pub:${slug}` });
    const seedAuthor = { tenantId: tenant.id,
      actorId: owner.id, role: "tenant_admin" };
    blogSvc.createAuthorProfile(seedAuthor, {
      displayNameBn: "লেখক এক", displayNameEn: "Author One" });
    await blogSvc.createPost(seedAuthor, {
      slug: "seeded-post", titleBn: "বীজ লেখা",
      titleEn: "Seeded post",
      bodyBn: "প্রকাশিত বীজ লেখার মূল অংশ।",
      bodyEn: "Body of the seeded published post.",
      categoryKeys: ["math"], tagKeys: ["class-six"],
      originalWork: true });
    await blogSvc.submitPost(seedAuthor, "seeded-post", {});
    await blogSvc.publishPost(
      { tenantId: tenant.id, actorId: admin2.id,
        role: "editor" }, "seeded-post", {});
    blogSvc.publishPort = null;
    const postDef = { slug: "fraction-basics",
      titleBn: "ভগ্নাংশের মূল ধারণা",
      titleEn: "Fraction basics",
      bodyBn: "ভগ্নাংশ মানে একটি পুরো জিনিসের সমান অংশ।",
      bodyEn: "A fraction is an equal part of a whole.",
      categoryKeys: ["math"], tagKeys: ["class-six"],
      originalWork: true };
    res = await student.client.post(
      "/api/v1/platform/blog/posts", postDef);
    assert.equal(res.status, 403, JSON.stringify(res.json));
    res = await owner.client.post(
      "/api/v1/platform/blog/posts", postDef);
    assert.equal(res.status, 201, JSON.stringify(res.json));
    assert.equal(res.data.portsBound.publishPort, false);
    res = await owner.client.post(
      "/api/v1/platform/blog/posts/fraction-basics/submit", {});
    assert.equal(res.status, 200, JSON.stringify(res.json));
    res = await owner.client.post(
      "/api/v1/platform/blog/posts/fraction-basics/publish", {});
    assert.equal(res.status, 403, JSON.stringify(res.json));
    res = await admin2.client.post(
      "/api/v1/platform/blog/posts/fraction-basics/publish", {});
    assert.equal(res.status, 200, JSON.stringify(res.json));
    assert.equal(res.data.data.status, "publish_pending");
    assert.equal(res.data.data.publicationRef, null);
    assert.equal(res.data.data.publicVisible, false);
    res = await student.client.get(
      "/api/v1/platform/blog/posts/fraction-basics");
    assert.equal(res.status, 404, JSON.stringify(res.json));
    res = await student.client.post(
      "/api/v1/platform/blog/posts/seeded-post/comments",
      { body: "ভালো লেগেছে।" });
    assert.equal(res.status, 201, JSON.stringify(res.json));
    const commentId = res.data.data.commentId;
    assert.equal(res.data.data.status, "pending_moderation");
    res = await owner.client.post(
      `/api/v1/platform/blog/posts/seeded-post/comments/${commentId}/approve`,
      {});
    assert.equal(res.status, 200, JSON.stringify(res.json));
    assert.equal(res.data.data.status, "moderation_pending");
    assert.equal(res.data.data.moderationRef, null);
    assert.equal(res.data.data.visible, false);
    for (const p of ["audit", "stats"]) {
      res = await student.client.get(
        `/api/v1/platform/blog/${p}`);
      assert.equal(res.status, 403, `${p}: ${JSON.stringify(res.json)}`);
    }

    // News: a member cannot create a section; the
    // tenant admin creates section + article and
    // submits, a second admin verifies both sources,
    // approves and publishes — publish stays
    // publish_pending (publish port unbound, never
    // public), the member cannot read it, readerCount
    // stays null, audit/stats refuse the member.
    res = await student.client.post(
      "/api/v1/platform/news/sections",
      { sectionKey: "national", titleBn: "জাতীয়",
        titleEn: "National",
        descriptionBn: "জাতীয় পর্যায়ের খবর",
        descriptionEn: "National news" });
    assert.equal(res.status, 403, JSON.stringify(res.json));
    res = await owner.client.post(
      "/api/v1/platform/news/sections",
      { sectionKey: "national", titleBn: "জাতীয়",
        titleEn: "National",
        descriptionBn: "জাতীয় পর্যায়ের খবর",
        descriptionEn: "National news" });
    assert.equal(res.status, 201, JSON.stringify(res.json));
    assert.equal(res.data.portsBound.publishPort, false);
    res = await owner.client.post(
      "/api/v1/platform/news/articles",
      { articleKey: "bridge-open", sectionKey: "national",
        headlineBn: "নতুন সেতু খুলল",
        headlineEn: "New bridge opens",
        summaryBn: "সেতুটি আজ খুলে দেওয়া হয়েছে",
        summaryEn: "The bridge opened today",
        bodyBn: "নতুন সেতুটি আজ যান চলাচলের জন্য খুলে দেওয়া হয়েছে।",
        bodyEn: "The new bridge opened to traffic today.",
        sources: [
          { sourceKey: "doc-one", kind: "primary_document",
            labelBn: "সরকারি নথি", labelEn: "Official document",
            reference: "doc:gazette-12" },
          { sourceKey: "eye-one", kind: "eyewitness",
            labelBn: "প্রত্যক্ষদর্শী", labelEn: "Eyewitness",
            reference: "interview:field-3" }] });
    assert.equal(res.status, 201, JSON.stringify(res.json));
    assert.equal(res.data.data.readerCount, null);
    res = await owner.client.post(
      "/api/v1/platform/news/articles/bridge-open/submit", {});
    assert.equal(res.status, 200, JSON.stringify(res.json));
    for (const sourceKey of ["doc-one", "eye-one"]) {
      res = await admin2.client.post(
        "/api/v1/platform/news/articles/bridge-open/verify-source",
        { sourceKey, outcome: "verified" });
      assert.equal(res.status, 200, JSON.stringify(res.json));
    }
    res = await admin2.client.post(
      "/api/v1/platform/news/articles/bridge-open/approve", {});
    assert.equal(res.status, 200, JSON.stringify(res.json));
    res = await admin2.client.post(
      "/api/v1/platform/news/articles/bridge-open/publish", {});
    assert.equal(res.status, 200, JSON.stringify(res.json));
    assert.equal(res.data.data.status, "publish_pending");
    assert.equal(res.data.data.publicationRef, null);
    assert.equal(res.data.data.publicVisible, false);
    assert.equal(res.data.data.readerCount, null);
    res = await student.client.get(
      "/api/v1/platform/news/articles/bridge-open");
    assert.equal(res.status, 404, JSON.stringify(res.json));
    res = await owner.client.get("/api/v1/platform/news/stats");
    assert.equal(res.status, 200, JSON.stringify(res.json));
    assert.equal(res.data.data.readerCount, null);
    assert.equal(res.data.data.readerCountStatus, "not_measured");
    res = await student.client.get("/api/v1/platform/news/audit");
    assert.equal(res.status, 403, JSON.stringify(res.json));
  } finally { await app.close(); }
});
