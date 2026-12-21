/**
 * Wave 11 Dev5: learning + courses + books wired end to end over real
 * HTTP — session auth, tenant context, dotted permission gates,
 * membership-derived learning roles, ownership, paid gates, and
 * body-spoofing attempts (actorId/isAdmin/tenantId/roles in the body
 * must never grant anything).
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { createWiredApp } from "../wiring.js";
import {
  LEARNING_ROUTE_PERMISSIONS, TENANT_ROLE_TO_LEARNING_ROLES,
} from "../content-wiring.js";
import { LEARNING_ROUTES } from "../../modules/learning/index.ts";
import { createCoursesRoutes } from "../../modules/courses/index.js";
import { createBooksRoutes } from "../../modules/books/index.js";
import { PERMISSION_BY_CODE } from "../../modules/rbac/catalog.js";
import { isValidPermission } from "../permissions.js";

async function withWired(options, fn) {
  const app = await createWiredApp({ loadModuleCode: false, rateLimit: false, ...options });
  const { port } = await app.start(0);
  try {
    return await fn(app, `http://127.0.0.1:${port}`);
  } finally {
    await app.close();
  }
}

class Client {
  constructor(base) {
    this.base = base;
    this.cookies = new Map();
  }
  async req(method, path, { body, csrf = true, headers = {} } = {}) {
    const h = { ...headers };
    if (this.cookies.size) {
      h.cookie = [...this.cookies].map(([k, v]) => `${k}=${v}`).join("; ");
    }
    if (csrf && !["GET", "HEAD"].includes(method)) {
      const token = [...this.cookies].find(([k]) => k.endsWith("csrf"))?.[1];
      if (token) h["x-csrf-token"] = token;
    }
    if (body !== undefined) h["content-type"] = "application/json";
    const res = await fetch(`${this.base}${path}`, {
      method, headers: h, body: body === undefined ? undefined : JSON.stringify(body),
    });
    for (const setCookie of res.headers.getSetCookie()) {
      const [pair] = setCookie.split(";");
      const eq = pair.indexOf("=");
      const name = pair.slice(0, eq).trim();
      const value = pair.slice(eq + 1).trim();
      if (value === "" || /max-age=0/i.test(setCookie)) this.cookies.delete(name);
      else this.cookies.set(name, value);
    }
    const json = await res.json().catch(() => null);
    return { status: res.status, json, data: json?.data, error: json?.error, headers: res.headers };
  }
  get(p, opts) { return this.req("GET", p, opts); }
  post(p, body = {}, opts) { return this.req("POST", p, { body, ...opts }); }
  patch(p, body = {}, opts) { return this.req("PATCH", p, { body, ...opts }); }
  delete(p, opts) { return this.req("DELETE", p, opts); }
}

const PASSWORD = "correct-horse-9";
async function makeUser(base, handle) {
  const client = new Client(base);
  const registered = await client.post("/api/v1/auth/register", {
    email: `${handle}@example.com`, handle, displayName: handle,
    password: PASSWORD, dateOfBirth: "2000-01-15",
    termsAccepted: true, termsVersion: "v1",
  });
  assert.equal(registered.status, 202, JSON.stringify(registered.json));
  const login = await client.post("/api/v1/auth/login", {
    email: `${handle}@example.com`, password: PASSWORD,
  });
  assert.equal(login.status, 200, JSON.stringify(login.json));
  return { client, accountId: login.data.accountId };
}
async function makeTenant(client, slug) {
  const created = await client.post("/api/v1/tenants", {
    slug, kind: "school", displayName: slug,
    idempotencyKey: `tenant-create-${slug}`,
  });
  assert.equal(created.status, 201, JSON.stringify(created.json));
  return created.data;
}
async function addMember(owner, tenant, user, role) {
  // Membership is invite + accept: the invited account accepts itself.
  const invited = await owner.client.post(`/api/v1/tenants/${tenant.id}/members`,
    { accountId: user.accountId, role });
  assert.equal(invited.status, 202, JSON.stringify(invited.json));
  assert.equal(invited.data.status, "pending");
  const accepted = await user.client.post(
    `/api/v1/tenants/invites/${invited.data.id}/accept`, {});
  assert.equal(accepted.status, 201, JSON.stringify(accepted.json));
  const ctx = await user.client.post("/api/v1/tenants/context", { tenantId: tenant.id });
  assert.equal(ctx.status, 200, JSON.stringify(ctx.json));
}

test("route tables: every route permission is valid and catalog-backed", () => {
  for (const route of LEARNING_ROUTES) {
    const key = `${route.method} ${route.pattern}`;
    const permission = LEARNING_ROUTE_PERMISSIONS[key];
    assert.ok(permission, `${key} mapped`);
    assert.ok(isValidPermission(permission), `${key} -> ${permission}`);
    if (permission.includes(".")) {
      assert.ok(PERMISSION_BY_CODE.has(permission),
        `${permission} exists in the RBAC catalog (not unknown_permission)`);
    }
    assert.equal(permission === "public", route.permission === null,
      `${key}: public only where the module declares public`);
  }
  assert.deepEqual(Object.keys(TENANT_ROLE_TO_LEARNING_ROLES).sort(),
    ["admin", "manager", "member", "owner", "viewer"]);
  const tables = [
    ...createCoursesRoutes({}),
    ...createBooksRoutes({}),
  ];
  assert.ok(tables.length >= 45, `courses+books routes: ${tables.length}`);
  for (const route of tables) {
    assert.ok(route.path.startsWith("/api/v1/"), route.path);
    assert.ok(isValidPermission(route.permission), `${route.path} -> ${route.permission}`);
    if (route.permission.includes(".")) {
      assert.ok(PERMISSION_BY_CODE.has(route.permission),
        `${route.permission} exists in the RBAC catalog`);
    }
  }
});

test("learning: tenant gates + membership roles end to end", async () => {
  await withWired({}, async (_app, base) => {
    const anon = new Client(base);
    assert.equal((await anon.get("/api/v1/learning/health")).status, 200);
    assert.equal((await anon.get("/api/v1/learning/courses")).status, 401);

    const owner = await makeUser(base, "learn_owner");
    const member = await makeUser(base, "learn_member");
    const viewer = await makeUser(base, "learn_viewer");
    const outsider = await makeUser(base, "learn_outsider");
    const tenant = await makeTenant(owner.client, "learn-school");
    await addMember(owner, tenant, member, "member");
    await addMember(owner, tenant, viewer, "viewer");

    // No tenant context: tenant.* gate denies before anything leaks.
    const noCtx = await outsider.client.get("/api/v1/learning/courses");
    assert.equal(noCtx.status, 403);
    assert.equal(noCtx.error.details.reason, "tenant_required");

    // Owner (institution_admin+teacher) authors and publishes.
    const created = await owner.client.post("/api/v1/learning/courses", {
      slug: "spoken-english", titleBn: "কথা বলা ইংরেজি", titleEn: "Spoken English",
      tenantId: "spoofed-tenant", roles: ["ops"],
    });
    assert.equal(created.status, 201, JSON.stringify(created.json));
    assert.equal(created.data.tenantId, tenant.id, "body tenantId ignored");
    const courseId = created.data.id;
    const lesson = await owner.client.post(`/api/v1/learning/courses/${courseId}/lessons`, {
      slug: "intro", titleBn: "শুরু", titleEn: "Intro", kind: "video",
      freePreview: true, contentRef: "file-1",
    });
    assert.equal(lesson.status, 201, JSON.stringify(lesson.json));
    for (const to of ["in_review", "published"]) {
      const moved = await owner.client.post(
        `/api/v1/learning/courses/${courseId}/transition`, { to });
      assert.equal(moved.status, 200, JSON.stringify(moved.json));
    }

    // Member = learner: can read/enrol/complete/certify, cannot author
    // (even spoofing roles/tenant in the body).
    const list = await member.client.get("/api/v1/learning/courses");
    assert.equal(list.status, 200);
    assert.ok(JSON.stringify(list.data).includes(courseId));
    const authorAttempt = await member.client.post("/api/v1/learning/courses", {
      slug: "member-course", titleBn: "ক", titleEn: "C", roles: ["teacher"],
    });
    assert.equal(authorAttempt.status, 403, "learner role cannot create courses");
    const publishAttempt = await member.client.post(
      `/api/v1/learning/courses/${courseId}/transition`, { to: "archived" });
    assert.equal(publishAttempt.status, 403, "member lacks tenant.resource.publish");

    const enrolled = await member.client.post(`/api/v1/learning/courses/${courseId}/enroll`, {});
    assert.equal(enrolled.status, 201, JSON.stringify(enrolled.json));
    const enrollmentId = enrolled.data.id;
    const completed = await member.client.post(
      `/api/v1/learning/enrollments/${enrollmentId}/lessons/${lesson.data.id}/complete`, {});
    assert.equal(completed.status, 200, JSON.stringify(completed.json));
    const cert = await member.client.post(
      `/api/v1/learning/enrollments/${enrollmentId}/certificate`, {});
    assert.equal(cert.status, 201, JSON.stringify(cert.json));
    const serial = cert.data.certificate.serial;
    const verifyCode = cert.data.verifyCode;
    const verified = await anon.post("/api/v1/learning/certificates/verify",
      { serial, verifyCode });
    assert.equal(verified.status, 200);
    assert.equal(verified.data.valid, true, "public certificate verification");
    const badVerify = await anon.post("/api/v1/learning/certificates/verify",
      { serial, verifyCode: "wrong" });
    assert.equal(badVerify.data.valid, false);

    // Viewer = guardian: read-only. Enrol and SRS writes deny.
    assert.equal((await viewer.client.get("/api/v1/learning/courses")).status, 200);
    assert.equal((await viewer.client.post(
      `/api/v1/learning/courses/${courseId}/enroll`, {})).status, 403);
    assert.equal((await viewer.client.post("/api/v1/learning/srs-cards",
      { front: "a", back: "b" })).status, 403);

    // Cross-tenant: another tenant's owner, bound there, sees nothing.
    const other = await makeUser(base, "learn_other");
    await makeTenant(other.client, "other-school");
    const cross = await other.client.get(`/api/v1/learning/courses/${courseId}`);
    assert.equal(cross.status, 404, "cross-tenant course is indistinguishable from missing");

    // Demotion applies immediately: member -> viewer loses learner.
    assert.equal((await owner.client.patch(
      `/api/v1/tenants/${tenant.id}/members/${member.accountId}/role`,
      { role: "viewer" })).status, 200);
    assert.equal((await member.client.post("/api/v1/learning/srs-cards",
      { front: "a", back: "b" })).status, 403, "roles re-read per request");
  });
});

test("courses: public catalog, ownership, free flow, paid gate stays shut", async () => {
  await withWired({}, async (app, base) => {
    const anon = new Client(base);
    const instructor = await makeUser(base, "course_teacher");
    const learner = await makeUser(base, "course_learner");

    const draft = await instructor.client.post("/api/v1/courses", {
      slug: "free-english", title: "Free English", priceMinor: 0,
      actorId: learner.accountId, isAdmin: true,
    });
    assert.equal(draft.status, 201, JSON.stringify(draft.json));
    assert.equal(draft.data.instructorId, instructor.accountId, "body actorId ignored");
    assert.equal(draft.data.status, "draft");
    // Draft does not leak: public list/by-slug and other users get nothing.
    assert.deepEqual((await anon.get("/api/v1/courses")).data.courses, []);
    assert.equal((await anon.get("/api/v1/courses/by-slug/free-english")).status, 404);
    assert.equal((await learner.client.get(`/api/v1/courses/${draft.data.id}`)).status, 404);
    // Non-owner cannot edit, even claiming isAdmin in the body.
    assert.equal((await learner.client.patch(`/api/v1/courses/${draft.data.id}`,
      { title: "Hijack", isAdmin: true })).status, 403);

    const lesson = await instructor.client.post(`/api/v1/courses/${draft.data.id}/lessons`, {
      title: "Intro", position: 1, type: "text", contentRef: "text-1",
    });
    assert.equal(lesson.status, 201, JSON.stringify(lesson.json));
    assert.equal((await instructor.client.post(
      `/api/v1/courses/lessons/${lesson.data.id}/publish`, {})).status, 200);
    assert.equal((await instructor.client.post(
      `/api/v1/courses/${draft.data.id}/publish`, {})).status, 200);
    const catalog = await anon.get("/api/v1/courses");
    assert.equal(catalog.data.courses.length, 1, "published course is public");
    assert.equal((await anon.get("/api/v1/courses/by-slug/free-english")).status, 200);

    // Free enrolment -> content -> progress -> certificate -> verify.
    const enrolment = await learner.client.post(`/api/v1/courses/${draft.data.id}/enrol`,
      { learnerId: instructor.accountId });
    assert.equal(enrolment.status, 201, JSON.stringify(enrolment.json));
    assert.equal(enrolment.data.learnerId, learner.accountId, "body learnerId ignored");
    assert.equal(enrolment.data.status, "active");
    const content = await learner.client.get(`/api/v1/courses/lessons/${lesson.data.id}/content`);
    assert.equal(content.status, 200);
    assert.equal(content.data.contentRef, "text-1");
    const done = await learner.client.post(
      `/api/v1/courses/enrolments/${enrolment.data.id}/lessons/${lesson.data.id}/complete`,
      { acknowledged: true });
    assert.equal(done.status, 200, JSON.stringify(done.json));
    const cert = await learner.client.post(
      `/api/v1/courses/enrolments/${enrolment.data.id}/certificate`, {});
    assert.equal(cert.status, 201, JSON.stringify(cert.json));
    assert.ok(cert.data.code, "certificate code shown once at issue");
    const verified = await anon.post("/api/v1/courses/certificates/verify",
      { code: cert.data.code });
    assert.equal(verified.data.valid, true);

    // Enrolment privacy: a third user cannot see it or its progress.
    const stranger = await makeUser(base, "course_stranger");
    assert.equal((await stranger.client.get(
      `/api/v1/courses/enrolments/${enrolment.data.id}`)).status, 404);
    assert.equal((await stranger.client.get(
      `/api/v1/courses/enrolments/${enrolment.data.id}/progress`)).status, 404);
    assert.deepEqual((await stranger.client.get("/api/v1/courses/my-enrolments"))
      .data.enrolments, []);

    // Paid course: enrolment is pending, content locked, and with no
    // payment verifier wired confirm-payment grants nothing.
    const paid = await instructor.client.post("/api/v1/courses", {
      slug: "paid-english", title: "Paid English", priceMinor: 50000, currency: "BDT",
    });
    const paidLesson = await instructor.client.post(`/api/v1/courses/${paid.data.id}/lessons`, {
      title: "Paid intro", position: 1, type: "text", contentRef: "secret-1",
    });
    await instructor.client.post(`/api/v1/courses/lessons/${paidLesson.data.id}/publish`, {});
    await instructor.client.post(`/api/v1/courses/${paid.data.id}/publish`, {});
    const pending = await learner.client.post(`/api/v1/courses/${paid.data.id}/enrol`, {});
    assert.equal(pending.data.status, "pending_payment");
    const locked = await learner.client.get(
      `/api/v1/courses/lessons/${paidLesson.data.id}/content`);
    assert.equal(locked.status, 402);
    assert.equal(locked.error.code, "PAYMENT_REQUIRED");
    const confirm = await learner.client.post(
      `/api/v1/courses/enrolments/${pending.data.id}/confirm-payment`,
      { paymentId: "pay_fake_1" });
    assert.equal(confirm.status, 503);
    assert.equal(confirm.error.code, "PAYMENT_VERIFIER_NOT_CONFIGURED");
    assert.equal((await learner.client.get(
      `/api/v1/courses/enrolments/${pending.data.id}`)).data.status, "pending_payment",
      "unverified payment grants nothing");

    // Revenue summary is platform-gated.
    assert.equal((await learner.client.get("/api/v1/courses/admin/summary")).status, 403);
    app.services.rbac.bootstrapPlatformSuperAdmin(learner.accountId,
      { by: "host", reason: "test platform operator" });
    const summary = await learner.client.get("/api/v1/courses/admin/summary");
    assert.equal(summary.status, 200);
    assert.equal(summary.data.source, "recorded_enrolments_only");
  });
});

test("books: public catalog, paid gate, platform-only entitlement, tenant books", async () => {
  await withWired({}, async (app, base) => {
    const anon = new Client(base);
    const author = await makeUser(base, "book_author");
    const reader = await makeUser(base, "book_reader");

    const created = await author.client.post("/api/v1/books", {
      title: "Paid Book", author: "Author", priceMinor: 20000, currency: "BDT",
      status: "published", previewChapters: 1, ownerId: reader.accountId,
      chapters: [
        { title: "One", body: "preview body" },
        { title: "Two", body: "locked body" },
      ],
    });
    assert.equal(created.status, 201, JSON.stringify(created.json));
    const bookId = created.data.id;
    assert.equal(created.data.toc.length, 2);
    assert.equal(created.data.toc[1].locked, false, "owner reads own book");
    const readerView = await reader.client.get(`/api/v1/books/${bookId}`);
    assert.equal(readerView.data.toc[0].locked, false, "preview chapter open");
    assert.equal(readerView.data.toc[1].locked, true, "paid chapter locked for reader");
    assert.ok(!JSON.stringify(created.data).includes("locked body"),
      "metadata/TOC never contain chapter bodies");
    const [ch1, ch2] = created.data.toc.map((c) => c.id);

    const catalog = await anon.get("/api/v1/books");
    assert.equal(catalog.status, 200);
    assert.equal(catalog.data.total, 1);
    assert.ok(!JSON.stringify(catalog.data).includes("preview body"));

    // Preview reads, locked chapter is 402 — a body "paid" flag changes nothing.
    const preview = await reader.client.get(`/api/v1/books/${bookId}/chapters/${ch1}`);
    assert.equal(preview.status, 200);
    assert.equal(preview.data.body, "preview body");
    const locked = await reader.client.get(`/api/v1/books/${bookId}/chapters/${ch2}`);
    assert.equal(locked.status, 402);
    assert.equal(locked.error.code, "PAYMENT_REQUIRED");

    // No self-grant: entitlement grant is platform-gated.
    const selfGrant = await reader.client.post("/api/v1/books/entitlements", {
      userId: reader.accountId, bookId, source: "admin_grant",
    });
    assert.equal(selfGrant.status, 403);
    assert.equal((await reader.client.get(`/api/v1/books/${bookId}/chapters/${ch2}`)).status, 402);

    // Platform operator grants; reader reads, tracks progress/shelf.
    app.services.rbac.bootstrapPlatformSuperAdmin(author.accountId,
      { by: "host", reason: "test platform operator" });
    const grant = await author.client.post("/api/v1/books/entitlements", {
      userId: reader.accountId, bookId, source: "purchase", sourceRef: "order-1",
    });
    assert.equal(grant.status, 201, JSON.stringify(grant.json));
    const full = await reader.client.get(`/api/v1/books/${bookId}/chapters/${ch2}`);
    assert.equal(full.status, 200);
    assert.equal(full.data.body, "locked body");
    assert.equal((await reader.client.post(`/api/v1/books/${bookId}/progress`,
      { chapterId: ch2, positionChars: 11, readingSecondsDelta: 60 })).status, 200);
    assert.equal((await reader.client.post(`/api/v1/books/${bookId}/library`, {})).status, 200);
    const library = await reader.client.get("/api/v1/books/library");
    assert.equal(library.data.library.length, 1);
    assert.equal(library.data.library[0].entitled, true);
    assert.equal((await reader.client.get("/api/v1/books/my-entitlements"))
      .data.entitlements.length, 1);

    // Revoke (refund path) locks it again.
    assert.equal((await author.client.delete(
      `/api/v1/books/entitlements/${grant.data.id}`, { body: { reason: "refund" } })).status, 200);
    assert.equal((await reader.client.get(`/api/v1/books/${bookId}/chapters/${ch2}`)).status, 402);

    // Tenant book: tenantId forced from session context, invisible outside.
    const tenant = await makeTenant(author.client, "book-school");
    const tenantBook = await author.client.post("/api/v1/books", {
      title: "Tenant Book", author: "Author", status: "published",
      visibility: "tenant", tenantId: "spoofed",
      chapters: [{ title: "One", body: "tenant body" }],
    });
    assert.equal(tenantBook.status, 201, JSON.stringify(tenantBook.json));
    assert.equal(tenantBook.data.tenantId, tenant.id, "body tenantId ignored");
    assert.equal((await reader.client.get(`/api/v1/books/${tenantBook.data.id}`)).status, 404,
      "tenant book invisible to non-members");
    await addMember(author, tenant, reader, "viewer");
    assert.equal((await reader.client.get(`/api/v1/books/${tenantBook.data.id}`)).status, 200,
      "member with bound context can see it");

    // Without a bound tenant, visibility=tenant cannot be faked by naming one.
    const orphan = await makeUser(base, "book_orphan");
    const fake = await orphan.client.post("/api/v1/books", {
      title: "Fake Tenant Book", author: "X", status: "published",
      visibility: "tenant", tenantId: tenant.id,
    });
    assert.equal(fake.status, 400);
  });
});
