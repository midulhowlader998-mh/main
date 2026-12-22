/**
 * Steps 366-390 coordinator merge regression: bilingual,
 * offline draft, progress report, digital shop, product
 * catalog — 49 operations mounted once under
 * platform/learning/shop, membership-derived roles with real
 * teacher proof, guardian links verified-only, progress and
 * product audit sinks bound to the tenant chain, progress
 * sources bound to the real course-catalog/assessment/
 * mistake-notebook/class stores (every number counted from
 * recorded rows, small-group suppression kept, ops gets no
 * tenant data), digital-shop reviewer names mapped from real
 * tenant grants (no new RBAC code, self-review refused), and
 * preference durability / draft encryption / shop payment+
 * entitlement / report file export / product entitlement+
 * file delivery honestly unbound (preferenceDurable:false,
 * encryptionAtRest:false, pending_payment, 503 — never fake
 * success, a granted entitlement or an invented file link).
 * Real HTTP over createWiredApp, in-memory; live PostgreSQL
 * migration/RLS is NOT proven here. Customers 0, revenue 0,
 * pilot 0.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { createWiredApp } from "../wiring.js";
import {
  BILINGUAL_ROUTE_PERMISSIONS,
  OFFLINE_DRAFT_ROUTE_PERMISSIONS,
  PROGRESS_REPORT_ROUTE_PERMISSIONS,
  DIGITAL_SHOP_ROUTE_PERMISSIONS,
  PRODUCT_CATALOG_ROUTE_PERMISSIONS,
} from "../wiring-steps-0366-0390.js";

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
      method, headers: h,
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
      error: json?.error };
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
  ...Object.entries(BILINGUAL_ROUTE_PERMISSIONS),
  ...Object.entries(OFFLINE_DRAFT_ROUTE_PERMISSIONS),
  ...Object.entries(PROGRESS_REPORT_ROUTE_PERMISSIONS),
  ...Object.entries(DIGITAL_SHOP_ROUTE_PERMISSIONS),
  ...Object.entries(PRODUCT_CATALOG_ROUTE_PERMISSIONS),
].map(([key, permission]) => {
  const [method, path] = key.split(" ");
  return [method, path, permission];
});

test("366-390 routes mounted once with exact gates; anonymous refused", async () => {
  assert.equal(Object.keys(BILINGUAL_ROUTE_PERMISSIONS).length, 2);
  assert.equal(Object.keys(OFFLINE_DRAFT_ROUTE_PERMISSIONS).length, 3);
  assert.equal(
    Object.keys(PROGRESS_REPORT_ROUTE_PERMISSIONS).length, 3);
  assert.equal(Object.keys(DIGITAL_SHOP_ROUTE_PERMISSIONS).length, 18);
  assert.equal(
    Object.keys(PRODUCT_CATALOG_ROUTE_PERMISSIONS).length, 23);
  const app = await createWiredApp(
    { loadModuleCode: false, rateLimit: false });
  try {
    const list = app.router.list();
    for (const [method, path, permission] of ALL) {
      const rows = list.filter(
        (r) => r.method === method && r.path === path);
      assert.equal(rows.length, 1, `${method} ${path}`);
      assert.equal(rows[0].permission, permission, `${method} ${path}`);
    }
    assert.equal(
      BILINGUAL_ROUTE_PERMISSIONS["GET /api/v1/i18n/catalog/:locale"],
      "authenticated");
    assert.equal(
      BILINGUAL_ROUTE_PERMISSIONS["PUT /api/v1/users/me/locale"],
      "authenticated");
    for (const [method, path, permission] of ALL) {
      if (path.startsWith("/api/v1/sync/") ||
          path.startsWith("/api/v1/reports/") ||
          path.startsWith("/api/v1/store"))
        assert.equal(permission, "tenant.resource.read",
          `${method} ${path}`);
    }
    const summary = app.registry.summary();
    for (const name of ["platform", "learning", "shop"])
      assert.ok(summary.wired.includes(name), name);
    for (const phantom of ["bilingual", "offline-draft",
      "progress-report", "digital-shop", "product-catalog",
      "i18n", "sync", "reports", "store"])
      assert.ok(!summary.wired.includes(phantom), phantom);
    assert.deepEqual(summary.noEntry, []);
    assert.equal(summary.discovered, 49); // no new top-level module
    assert.equal(app.router.size, 3804); // +32 steps 991-1000, +86 steps 966-990, +115 steps 941-965, +120 steps 916-940, +106 steps 891-915, +94 steps 866-890, +98 steps 841-865, +96 steps 816-840, +93 steps 791-815, +69 steps 766-790, +86 steps 741-765, +93 steps 716-740, +104 steps 691-715, +76 steps 666-690, +93 steps 641-665, +69 steps 616-640, +81 steps 591-615, +90 steps 566-590, +97 steps 541-565, +89 steps 516-540, +77 steps 491-515, +87 steps 466-490, +96 steps 441-465, +100 steps 416-440, +88 steps 391-415, 1520 + 49
    const deletes = ALL.filter(([m]) => m === "DELETE")
      .map(([, p]) => p).sort();
    assert.deepEqual(deletes, [
      "/api/v1/store/products/:id/assets/:assetId",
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
    assert.deepEqual(app.services.bilingualWiring.portsBound,
      { catalog: true, preferenceStore: true,
        preferenceDurable: false, audit: false });
    assert.deepEqual(app.services.offlineDraftWiring.portsBound,
      { recordedQueue: true, encryptionAtRest: false,
        internalAudit: true, auditChain: false });
    assert.deepEqual(app.services.progressReportWiring.portsBound,
      { audit: true, progressSource: true, assessmentSource: true,
        mistakeSource: true, guardianLinks: true,
        teacherScope: true, classRoster: true,
        institutionScope: true, fileExporter: false });
    assert.deepEqual(app.services.digitalShopWiring.portsBound,
      { reviewerGrant: true, paymentPort: false,
        entitlementPort: false, internalAudit: true,
        auditChain: false });
    assert.deepEqual(app.services.productCatalogWiring.portsBound,
      { audit: true, entitlements: false, fileDelivery: false });
  } finally { await app.close(); }
});

test("366-390 chain: real rows, verified guardian, honest blocked", async () => {
  const app = await createWiredApp(
    { loadModuleCode: false, rateLimit: false });
  try {
    const { port } = await app.start(0);
    const base = `http://127.0.0.1:${port}`;
    const owner = await makeUser(base, "zeta366owner");
    const tenant = await makeTenant(owner, "zeta366school");
    const admin = await makeUser(base, "zeta366admin");
    await addMember(owner, tenant, admin, "admin");
    const student = await makeUser(base, "zeta366student");
    await addMember(owner, tenant, student, "member");
    const guardian = await makeUser(base, "zeta366guardian");
    await addMember(owner, tenant, guardian, "viewer");
    const teacher = await makeUser(base, "zeta366teacher");
    await addMember(owner, tenant, teacher, "manager");
    const staff = await makeUser(base, "zeta366staff");
    await addMember(owner, tenant, staff, "manager");

    let res = await owner.client.post("/api/v1/academic/classes", {
      institutionId: tenant.id, institutionType: "school",
      academicYear: 2027, code: "class-6", nameBn: "ষষ্ঠ শ্রেণি",
      nameEn: "Class Six", capacity: 40,
    });
    assert.equal(res.status, 201, JSON.stringify(res.json));
    const classId = res.data.data.id;
    for (const [user, role] of [[student, "student"],
      [guardian, "guardian"], [teacher, "teacher"]]) {
      res = await owner.client.post(
        `/api/v1/academic/classes/${classId}/members`,
        { accountId: user.id, role });
      assert.equal(res.status, 201, JSON.stringify(res.json));
    }

    // Bilingual: core catalog both locales, exactly one toggle,
    // own preference only (spoofed account ignored), durable
    // flag honest, invalid locale refused without echo.
    res = await student.client.get("/api/v1/i18n/catalog/bn");
    assert.equal(res.status, 200, JSON.stringify(res.json));
    assert.equal(res.data.data.count, 14);
    assert.equal(res.data.data.preference.locale, null);
    assert.equal(res.data.data.gaps, undefined); // not platform admin
    assert.equal(res.data.screen.toggleCount, 1);
    assert.equal(res.data.portsBound.preferenceDurable, false);
    res = await student.client.put("/api/v1/users/me/locale",
      { locale: "en", accountId: teacher.id, role: "platform_admin" });
    assert.equal(res.status, 200, JSON.stringify(res.json));
    assert.equal(res.data.data.preference.locale, "en");
    res = await student.client.get("/api/v1/i18n/catalog/en");
    assert.equal(res.data.data.preference.locale, "en");
    res = await teacher.client.get("/api/v1/i18n/catalog/en");
    assert.equal(res.data.data.preference.locale, null);
    res = await student.client.get("/api/v1/i18n/catalog/fr");
    assert.equal(res.status, 400, JSON.stringify(res.json));
    assert.ok(!JSON.stringify(res.json).includes('"fr"'));

    // Offline draft: recorded queue syncs, never a final
    // submission, encryption honestly off, owner-only status,
    // stale base conflicts and the owner resolves it.
    const draft = {
      clientDraftId: "draft-366-a", clientMutationId: "mut-366-a",
      kind: "answer", targetRef: "exam/1", content: "প্রথম খসড়া",
      deviceId: "phone-366", baseVersion: 0, submitted: true,
      status: "synced",
    };
    res = await student.client.post("/api/v1/sync/drafts", draft);
    assert.equal(res.status, 200, JSON.stringify(res.json));
    assert.equal(res.data.data.status, "synced");
    assert.equal(res.data.data.isFinalSubmission, false);
    assert.equal(res.data.data.encryptionAtRest, false);
    assert.equal(res.data.portsBound.auditChain, false);
    res = await teacher.client.get("/api/v1/sync/drafts/status");
    assert.equal(res.status, 200, JSON.stringify(res.json));
    assert.equal(res.data.data.totalDrafts, 0); // not the owner
    res = await student.client.post("/api/v1/sync/drafts", {
      ...draft, clientMutationId: "mut-366-b",
      content: "বদলানো খসড়া", baseVersion: 0,
    });
    assert.equal(res.status, 409, JSON.stringify(res.json));
    assert.equal(res.data.data.status, "conflict");
    const conflictId = res.data.data.conflictId;
    res = await student.client.post("/api/v1/sync/drafts/resolve",
      { conflictId, choice: "keep_mine" });
    assert.equal(res.status, 200, JSON.stringify(res.json));
    res = await student.client.get(
      "/api/v1/sync/drafts/status?includeContent=1");
    assert.equal(res.data.data.drafts[0].content, "বদলানো খসড়া");
    assert.equal(res.data.data.drafts[0].version, 2);

    // Real course + enrollment + one completed lesson, and a
    // marked written assessment: the progress sources' truth.
    res = await teacher.client.post("/api/v1/course-catalog/courses", {
      slug: "spoken-english-366", titleBn: "কথ্য ইংরেজি",
      titleEn: "Spoken English", descriptionBn: "প্রতিদিনের ইংরেজি",
      descriptionEn: "Everyday English", subject: "English",
      level: "beginner", institutionType: "coaching",
      coverRef: "files/cover-366", childSuitability: "all_ages",
      priceMinor: 0,
    });
    assert.equal(res.status, 201, JSON.stringify(res.json));
    const courseId = res.data.data.id;
    res = await teacher.client.post(
      `/api/v1/course-catalog/courses/${courseId}/modules`,
      { titleBn: "ভিত্তি", titleEn: "Basics" });
    const moduleId = res.data.data.id;
    const lessonIds = [];
    for (const [titleBn, titleEn] of [["পরিচিতি", "Intro"],
        ["অভিবাদন", "Greetings"]]) {
      res = await teacher.client.post(
        `/api/v1/course-catalog/courses/${courseId}/modules/${moduleId}/lessons`,
        { titleBn, titleEn, freePreview: true,
          contentRef: `files/${titleEn}` });
      assert.equal(res.status, 201, JSON.stringify(res.json));
      lessonIds.push(res.data.data.id);
    }
    await teacher.client.post(
      `/api/v1/course-catalog/courses/${courseId}/submit`, {});
    res = await owner.client.post(
      `/api/v1/course-catalog/courses/${courseId}/review`,
      { decision: "approve" });
    assert.equal(res.status, 200, JSON.stringify(res.json));
    res = await student.client.post(
      `/api/v1/course-catalog/courses/${courseId}/enroll`, {});
    assert.equal(res.status, 201, JSON.stringify(res.json));
    res = await student.client.post(
      `/api/v1/course-catalog/courses/${courseId}/lessons/${lessonIds[0]}/complete`,
      {});
    assert.equal(res.status, 200, JSON.stringify(res.json));

    res = await teacher.client.post("/api/v1/learning/assessments", {
      courseId, kind: "written", titleBn: "লিখিত", titleEn: "Written",
      passPercent: 50, maxAttempts: 2,
    });
    assert.equal(res.status, 201, JSON.stringify(res.json));
    const asmId = res.data.data.id;
    res = await teacher.client.post(
      `/api/v1/learning/assessments/${asmId}/questions`, {
        type: "written", promptBn: "লিখুন", promptEn: "Write",
        marks: 10, explanationBn: "কারণ", explanationEn: "Because",
        rubric: [{ labelBn: "বিষয়বস্তু", labelEn: "Content",
          maxMarks: 10 }],
      });
    const questionId = res.data.data.id;
    await teacher.client.post(
      `/api/v1/learning/assessments/${asmId}/publish`, {});
    res = await student.client.post(
      `/api/v1/learning/assessments/${asmId}/attempts`, {});
    const attemptId = res.data.data.attemptId;
    res = await student.client.post(
      `/api/v1/learning/attempts/${attemptId}/submit`,
      { answers: [{ questionId, text: "আমার উত্তর" }] });
    assert.equal(res.status, 200, JSON.stringify(res.json));
    res = await teacher.client.post(
      `/api/v1/learning/attempts/${attemptId}/mark`,
      { marks: [{ questionId, earned: 8 }] });
    assert.equal(res.status, 200, JSON.stringify(res.json));

    // Progress report: student own snapshot from recorded rows
    // (caller count/grade claims ignored), guardian refused
    // before a verified link, staff refused, export honest 503.
    res = await student.client.post("/api/v1/reports/progress", {
      subjectType: "learner", locale: "bn",
      idempotencyKey: "report-366-a", percent: 100, grade: "A+",
    });
    assert.equal(res.status, 201, JSON.stringify(res.json));
    const report = res.data.data;
    const section = (name) =>
      report.sections.find((s) => s.source === name);
    assert.equal(section("progress").lessonsTotal, 2);
    assert.equal(section("progress").lessonsCompleted, 1);
    assert.equal(section("progress").percent, 50);
    assert.equal(section("assessment").releasedCount, 1);
    assert.equal(section("assessment").totalScore, 8);
    assert.equal(section("assessment").totalMaxScore, 10);
    assert.equal(section("mistakes").status, "empty");
    assert.equal(section("mistakes").openCount, 0);
    assert.ok(!JSON.stringify(res.json).includes("A+"));
    assert.equal(res.data.portsBound.fileExporter, false);
    assert.equal(res.data.portsBound.audit, true);
    res = await guardian.client.post("/api/v1/reports/progress", {
      subjectType: "learner", learnerId: student.id,
    });
    assert.equal(res.status, 403, JSON.stringify(res.json));
    res = await staff.client.post("/api/v1/reports/progress", {
      subjectType: "learner", learnerId: student.id,
    });
    assert.equal(res.status, 403, JSON.stringify(res.json));
    res = await student.client.get(
      `/api/v1/reports/progress/${report.id}/export?format=pdf`);
    assert.equal(res.status, 503, JSON.stringify(res.json));
    assert.equal(res.error.code, "EXPORT_UNAVAILABLE");

    // Student-approved code link: guardian may now build the
    // child's report; teacher class aggregate suppresses the
    // small group (numbers null, no learner id leak).
    res = await student.client.post("/api/v1/guardian/links/invite", {
      mode: "student_code", relation: "mother",
    });
    assert.equal(res.status, 201, JSON.stringify(res.json));
    const invite = res.data.data;
    res = await guardian.client.post("/api/v1/guardian/links/accept", {
      inviteId: invite.id, code: invite.code,
    });
    assert.equal(res.status, 200, JSON.stringify(res.json));
    res = await guardian.client.post("/api/v1/reports/progress", {
      subjectType: "learner", learnerId: student.id, locale: "en",
    });
    assert.equal(res.status, 201, JSON.stringify(res.json));
    res = await teacher.client.post("/api/v1/reports/progress", {
      subjectType: "class", classId,
    });
    assert.equal(res.status, 201, JSON.stringify(res.json));
    assert.equal(res.data.data.learnerCount, null);
    for (const s of res.data.data.sections)
      assert.equal(s.status, "suppressed");
    assert.ok(!JSON.stringify(res.json).includes(student.id));
    // Snapshot immutable: finishing lesson 2 changes nothing.
    await student.client.post(
      `/api/v1/course-catalog/courses/${courseId}/lessons/${lessonIds[1]}/complete`,
      {});
    res = await student.client.get(
      `/api/v1/reports/progress/${report.id}`);
    assert.equal(res.status, 200, JSON.stringify(res.json));
    assert.equal(res.data.data.sections
      .find((s) => s.source === "progress").lessonsCompleted, 1);

    // Digital shop: member seller, manager reviewer grant from
    // tenant.content.moderate, self-review and member review
    // refused, physical fields refused, purchase intent stays
    // pending_payment with confirm honest 503.
    res = await student.client.post("/api/v1/store", {
      slug: "amar-dokan-366", nameBn: "আমার দোকান",
      nameEn: "My Shop", currency: "BDT",
    });
    assert.equal(res.status, 201, JSON.stringify(res.json));
    const storeId = res.data.data.id;
    assert.equal(res.data.data.sellerVerification, "unverified");
    res = await student.client.post("/api/v1/store/open", { storeId });
    assert.equal(res.status, 422, JSON.stringify(res.json));
    assert.equal(res.error.code, "SELLER_NOT_VERIFIED");
    res = await guardian.client.post(
      "/api/v1/store/seller-verification",
      { storeId, decision: "verified" });
    assert.equal(res.status, 403, JSON.stringify(res.json));
    res = await teacher.client.post(
      "/api/v1/store/seller-verification",
      { storeId, decision: "verified" });
    assert.equal(res.status, 200, JSON.stringify(res.json));
    res = await student.client.post("/api/v1/store/open", { storeId });
    assert.equal(res.status, 200, JSON.stringify(res.json));
    res = await student.client.post("/api/v1/store/listings", {
      storeId, kind: "course", titleBn: "বাংলা কোর্স",
      titleEn: "Bangla Course", priceMinor: 50000,
      assetRef: "private/asset-366", weightGrams: 10,
    });
    assert.equal(res.status, 400, JSON.stringify(res.json));
    assert.equal(res.error.code, "PHYSICAL_GOODS_FORBIDDEN");
    res = await student.client.post("/api/v1/store/listings", {
      storeId, kind: "course", titleBn: "বাংলা কোর্স",
      titleEn: "Bangla Course", priceMinor: 50000,
      assetRef: "private/asset-366",
    });
    assert.equal(res.status, 201, JSON.stringify(res.json));
    const listingId = res.data.data.id;
    await student.client.post(
      `/api/v1/store/listings/${listingId}/submit-review`, {});
    res = await teacher.client.post(
      `/api/v1/store/listings/${listingId}/review`,
      { decision: "approved" });
    assert.equal(res.status, 200, JSON.stringify(res.json));
    res = await student.client.post(
      `/api/v1/store/listings/${listingId}/publish`, {});
    assert.equal(res.status, 200, JSON.stringify(res.json));
    res = await guardian.client.get(
      "/api/v1/store/listings?slug=amar-dokan-366");
    assert.equal(res.status, 200, JSON.stringify(res.json));
    assert.equal(res.data.data.total, 1);
    assert.ok(!JSON.stringify(res.json).includes("private/asset-366"));
    res = await guardian.client.post("/api/v1/store/purchase-intents",
      { listingId, idempotencyKey: "intent-366-a" });
    assert.equal(res.status, 201, JSON.stringify(res.json));
    assert.equal(res.data.data.status, "pending_payment");
    assert.equal(res.data.data.amountMinor, 50000);
    const intentId = res.data.data.id;
    res = await guardian.client.post(
      `/api/v1/store/purchase-intents/${intentId}/confirm`,
      { paymentRef: "pay-366" });
    assert.equal(res.status, 503, JSON.stringify(res.json));
    assert.equal(res.error.code, "PAYMENT_PORT_UNBOUND");
    res = await guardian.client.post("/api/v1/store/purchase-intents",
      { listingId, idempotencyKey: "intent-366-a" });
    assert.equal(res.data.data.id, intentId);
    assert.equal(res.data.data.status, "pending_payment");
    assert.equal(res.data.data.entitlementId, null);
    // Teacher's own store: reviewer grant never reviews self.
    res = await teacher.client.post("/api/v1/store", {
      slug: "teacher-dokan-366", nameBn: "শিক্ষকের দোকান",
      nameEn: "Teacher Shop", currency: "BDT",
    });
    const ownStoreId = res.data.data.id;
    res = await teacher.client.post(
      "/api/v1/store/seller-verification",
      { storeId: ownStoreId, decision: "verified" });
    assert.equal(res.status, 403, JSON.stringify(res.json));
    assert.equal(res.error.code, "SELF_REVIEW_FORBIDDEN");

    // Product catalog: staff seller, buyer cannot create,
    // non-owner admin reviews, quote is the server price,
    // assetRef/sales never leak, delivery honest 503.
    res = await student.client.post("/api/v1/store/products", {
      slug: "buyer-prod-366", titleBn: "ক্রেতার পণ্য",
      titleEn: "Buyer Product", kind: "file", priceMinor: 100,
    });
    assert.equal(res.status, 403, JSON.stringify(res.json));
    res = await staff.client.post("/api/v1/store/products", {
      slug: "template-366", titleBn: "টেমপ্লেট ৩৬৬",
      titleEn: "Template 366", descriptionBn: "বিবরণ",
      descriptionEn: "Description", kind: "template",
      priceMinor: 50000, currency: "BDT",
      licenceTermsBn: "ব্যক্তিগত ব্যবহার",
      licenceTermsEn: "Personal use", audience: "all_ages",
      rightsBasis: "own_work", rightsStatement: "নিজের তৈরি",
      salesCount: 999,
    });
    assert.equal(res.status, 422, JSON.stringify(res.json));
    res = await staff.client.post("/api/v1/store/products", {
      slug: "template-366", titleBn: "টেমপ্লেট ৩৬৬",
      titleEn: "Template 366", descriptionBn: "বিবরণ",
      descriptionEn: "Description", kind: "template",
      priceMinor: 50000, currency: "BDT",
      licenceTermsBn: "ব্যক্তিগত ব্যবহার",
      licenceTermsEn: "Personal use", audience: "all_ages",
      rightsBasis: "own_work", rightsStatement: "নিজের তৈরি",
    });
    assert.equal(res.status, 201, JSON.stringify(res.json));
    const productId = res.data.data.id;
    res = await staff.client.post(
      `/api/v1/store/products/${productId}/assets`, {
        assetRef: "files/template-366", fileName: "tpl.zip",
        mimeType: "application/zip", sizeBytes: 12345,
        checksumSha256: "a".repeat(64),
      });
    assert.equal(res.status, 201, JSON.stringify(res.json));
    const assetId = res.data.data.id;
    res = await staff.client.post(
      `/api/v1/store/products/${productId}/publish`, {});
    assert.equal(res.status, 200, JSON.stringify(res.json));
    assert.equal(res.data.data.status, "in_review");
    res = await staff.client.post(
      `/api/v1/store/products/${productId}/review`,
      { decision: "approve" });
    assert.equal(res.status, 403, JSON.stringify(res.json));
    res = await admin.client.post(
      `/api/v1/store/products/${productId}/review`,
      { decision: "approve" });
    assert.equal(res.status, 200, JSON.stringify(res.json));
    assert.equal(res.data.data.status, "published");
    res = await student.client.get(
      "/api/v1/store/products/template-366");
    assert.equal(res.status, 200, JSON.stringify(res.json));
    assert.equal(res.data.data.priceMinor, 50000);
    assert.ok(!JSON.stringify(res.json).includes("files/template-366"));
    assert.ok(!JSON.stringify(res.json).includes("salesCount"));
    res = await student.client.post(
      `/api/v1/store/products/${productId}/quote`,
      { priceMinor: 1 });
    assert.equal(res.status, 200, JSON.stringify(res.json));
    assert.equal(res.data.data.priceMinor, 50000);
    res = await student.client.post(
      `/api/v1/store/products/${productId}/assets/${assetId}/delivery`,
      {});
    assert.equal(res.status, 503, JSON.stringify(res.json));
    assert.ok(["ENTITLEMENT_UNAVAILABLE", "FILE_DELIVERY_BLOCKED",
      "NO_ACCESS"].includes(res.error.code),
      JSON.stringify(res.json));
  } finally { await app.close(); }
});
