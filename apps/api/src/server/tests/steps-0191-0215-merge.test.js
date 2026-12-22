/**
 * Steps 191-215 coordinator merge regression: central kill switch
 * (no seeded flag, audit port unbound by default), secret
 * protection (no declared secret, no vault, values rejected),
 * identity verification (stub submit route retired, account/audit
 * bound to real identity + tenant audit chain, KYC unbound),
 * institution onboarding (subdomain bound to real tenant slugs,
 * EIIN unbound, public only after ops approval) and classes
 * (membership-derived roles, audit sink bound). Real HTTP over
 * createWiredApp, in-memory; injected fake ports prove wiring
 * only — live PostgreSQL migration/RLS, a real vault/KYC/EIIN
 * provider and tenant/DNS provisioning are NOT proven here.
 * Customers 0, revenue 0, pilot 0.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { createWiredApp } from "../wiring.js";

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
      error: json?.error, headers: res.headers };
  }
  get(p, o) { return this.req("GET", p, o); }
  post(p, b = {}, o) { return this.req("POST", p, { body: b, ...o }); }
  put(p, b = {}, o) { return this.req("PUT", p, { body: b, ...o }); }
  patch(p, b = {}, o) { return this.req("PATCH", p, { body: b, ...o }); }
}

async function makeUser(base, handle) {
  const client = new Client(base);
  const reg = await client.post("/api/v1/auth/register", {
    email: `${handle}@example.com`, handle, displayName: handle,
    password: PW, dateOfBirth: "2000-01-15", termsAccepted: true, termsVersion: "v1",
  });
  assert.equal(reg.status, 202, JSON.stringify(reg.json));
  const login = await client.post("/api/v1/auth/login", {
    email: `${handle}@example.com`, password: PW,
  });
  assert.equal(login.status, 200, JSON.stringify(login.json));
  return { client, id: login.data.accountId };
}

async function staff(app, base, prefix) {
  const admin = await makeUser(base, `${prefix}admin`);
  app.services.rbac.bootstrapPlatformSuperAdmin(admin.id,
    { reason: "steps 191-215 merge test" });
  const member = await makeUser(base, `${prefix}member`);
  const ops = await makeUser(base, `${prefix}ops`);
  app.services.rbac.assignRole(admin.id,
    { userId: ops.id, roleCode: "platform_ops", reason: "merge test" });
  const auditor = await makeUser(base, `${prefix}auditor`);
  app.services.rbac.assignRole(admin.id,
    { userId: auditor.id, roleCode: "platform_auditor",
      reason: "merge test" });
  return { admin, member, ops, auditor };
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

const ROUTES = [
  ["GET", "/api/v1/admin/flags", "platform.audit.read"],
  ["PATCH", "/api/v1/admin/flags/:key", "platform.kill_switch.toggle"],
  ["GET", "/api/v1/flags/effective", "authenticated"],
  ["GET", "/api/v1/admin/secrets/status", "platform.audit.export"],
  ["POST", "/api/v1/admin/secrets/rotate", "platform.system.configure"],
  ["POST", "/api/v1/identity/verifications", "authenticated"],
  ["GET", "/api/v1/identity/verifications/queue", "authenticated"],
  ["GET", "/api/v1/identity/verifications/:id", "authenticated"],
  ["POST", "/api/v1/identity/verifications/:id/claim", "authenticated"],
  ["POST", "/api/v1/identity/verifications/:id/decisions",
    "authenticated"],
  ["POST", "/api/v1/identity/verifications/:id/resubmit",
    "authenticated"],
  ["POST", "/api/v1/identity/verifications/:id/provider-check",
    "authenticated"],
  ["POST",
    "/api/v1/identity/verifications/:id/documents/:docId/access",
    "authenticated"],
  ["POST", "/api/v1/institutions/onboarding", "authenticated"],
  ["GET", "/api/v1/institutions/onboarding/mine", "authenticated"],
  ["GET", "/api/v1/institutions/onboarding/:id", "authenticated"],
  ["PUT", "/api/v1/institutions/onboarding/:id/steps/:step",
    "authenticated"],
  ["POST", "/api/v1/institutions/onboarding/:id/complete",
    "authenticated"],
  ["POST", "/api/v1/institutions/onboarding/:id/admin/accept",
    "authenticated"],
  ["POST", "/api/v1/institutions/onboarding/:id/transfer",
    "authenticated"],
  ["POST", "/api/v1/institutions/onboarding/:id/transfer/accept",
    "authenticated"],
  ["POST",
    "/api/v1/institutions/onboarding/:id/subdomain/change-request",
    "authenticated"],
  ["POST", "/api/v1/institutions/onboarding/:id/verify-eiin",
    "authenticated"],
  ["POST",
    "/api/v1/institutions/onboarding/:id/ops/approve-publication",
    "platform.tenant.review"],
  ["POST",
    "/api/v1/institutions/onboarding/:id/ops/approve-subdomain-change",
    "platform.tenant.review"],
  ["GET", "/api/v1/institutions/public/:subdomain", "public"],
  ["POST", "/api/v1/academic/classes", "tenant.institution.manage"],
  ["GET", "/api/v1/academic/classes", "tenant.institution.read"],
  ["GET", "/api/v1/academic/classes/:id", "tenant.institution.read"],
  ["PATCH", "/api/v1/academic/classes/:id",
    "tenant.institution.manage"],
  ["POST", "/api/v1/academic/classes/reorder",
    "tenant.institution.manage"],
  ["POST", "/api/v1/academic/classes/:id/deactivate",
    "tenant.institution.manage"],
  ["POST", "/api/v1/academic/classes/:id/reactivate",
    "tenant.institution.manage"],
  ["POST", "/api/v1/academic/classes/:id/members",
    "tenant.institution.manage"],
  ["GET", "/api/v1/academic/classes/:id/members",
    "tenant.institution.read"],
  ["POST", "/api/v1/academic/classes/:id/members/:membershipId/end",
    "tenant.institution.manage"],
  ["GET", "/api/v1/academic/classes/:id/audit",
    "tenant.institution.read"],
  ["POST", "/api/v1/academic/class-levels",
    "tenant.institution.manage"],
  ["GET", "/api/v1/academic/class-levels", "tenant.institution.read"],
];

test("191-215 routes mounted once with exact gates; anonymous refused except public", async () => {
  const app = await createWiredApp(
    { loadModuleCode: false, rateLimit: false });
  try {
    const list = app.router.list();
    for (const [method, path, permission] of ROUTES) {
      const rows = list.filter(
        (r) => r.method === method && r.path === path);
      assert.equal(rows.length, 1, `${method} ${path}`);
      assert.equal(rows[0].permission, permission, `${method} ${path}`);
    }
    const summary = app.registry.summary();
    for (const name of ["platform", "identity", "institution",
      "academic"])
      assert.ok(summary.wired.includes(name), name);
    for (const phantom of ["kill-switch", "secrets", "verification",
      "onboarding", "classes"])
      assert.ok(!summary.wired.includes(phantom), phantom);
    assert.deepEqual(summary.noEntry, []);
    assert.equal(summary.discovered, 49); // +certificate, +safety (266-290)
    // 1119 + 39 new operations - 1 retired verification stub
    // + 88 steps 216-240 operations.
    assert.equal(app.router.size, 3804); // +32 steps 991-1000, +86 steps 966-990, +115 steps 941-965, +120 steps 916-940, +106 steps 891-915, +94 steps 866-890, +98 steps 841-865, +96 steps 816-840, +93 steps 791-815, +69 steps 766-790, +86 steps 741-765, +93 steps 716-740, +104 steps 691-715, +76 steps 666-690, +93 steps 641-665, +69 steps 616-640, +81 steps 591-615, +90 steps 566-590, +97 steps 541-565, +89 steps 516-540, +77 steps 491-515, +87 steps 466-490, +96 steps 441-465, +100 steps 416-440, +88 steps 391-415, +49 steps 366-390, +22 steps 341-365, +34 steps 316-340 // +87 steps 291-315 // +84 steps 266-290
    // No hard-delete for classes (the only academic DELETE is the
    // steps 236-240 routine draft-slot removal), no flag/secret
    // creation route.
    assert.ok(!list.some((r) =>
      (r.path.includes("/academic/classes") && r.method === "DELETE") ||
      (r.path === "/api/v1/admin/flags" && r.method === "POST") ||
      r.path.includes("/admin/secrets/register")));

    const { port } = await app.start(0);
    const base = `http://127.0.0.1:${port}`;
    const anon = new Client(base);
    for (const [method, path, permission] of ROUTES) {
      const res = await anon.req(method,
        path.replace(":id", "x").replace(":key", "x")
          .replace(":docId", "x").replace(":step", "profile")
          .replace(":membershipId", "x")
          .replace(":subdomain", "no-such-school"),
        { body: method === "GET" ? undefined : {} });
      assert.equal(res.status, permission === "public" ? 404 : 401,
        `${method} ${path}: ${res.status}`);
    }
    assert.deepEqual(app.services.killSwitchWiring.portsBound,
      { audit: false });
    assert.deepEqual(app.services.secretsWiring.portsBound,
      { vault: false, consumer: false, audit: false });
    assert.deepEqual(app.services.identityVerificationWiring.portsBound,
      { account: true, audit: true, kyc: false, file: false });
    assert.deepEqual(app.services.onboardingWiring.portsBound,
      { structure: true, subdomain: true, verification: false });
    assert.deepEqual(app.services.classWiring.portsBound,
      { audit: true });
  } finally { await app.close(); }
});

test("191-200 kill switch + secrets: honest empty, role gates, audit-blocked change", async () => {
  const app = await createWiredApp(
    { loadModuleCode: false, rateLimit: false });
  try {
    const { port } = await app.start(0);
    const base = `http://127.0.0.1:${port}`;
    const { admin, member, ops, auditor } =
      await staff(app, base, "zeta191");

    let res = await admin.client.get("/api/v1/admin/flags");
    assert.equal(res.status, 200, JSON.stringify(res.json));
    assert.deepEqual(res.data.flags, []); // nothing seeded, honest
    assert.equal((await ops.client.get("/api/v1/admin/flags")).status,
      200);
    assert.equal((await auditor.client.get(
      "/api/v1/admin/flags")).status, 200);
    assert.equal((await member.client.get(
      "/api/v1/admin/flags?role=platform_admin")).status, 403);

    // Host seeds a real flag; security keys can never register.
    app.services.killSwitch191.registerFlag({
      key: "ai.tutor", category: "provider",
      label: { bn: "AI শিক্ষক", en: "AI tutor" },
      tenantExceptionsAllowed: true,
    });
    assert.throws(() => app.services.killSwitch191.registerFlag({
      key: "auth.login", label: { bn: "লগইন", en: "Login" },
    }), (e) => e.code === "SECURITY_FLAG_FORBIDDEN");
    res = await member.client.get("/api/v1/flags/effective");
    assert.equal(res.status, 200, JSON.stringify(res.json));
    assert.equal(res.data.flags.length, 1);
    assert.equal(res.data.flags[0].enabled, true);
    assert.equal(res.data.flags[0].message, null);

    // No audit port bound: change is honest 503, state unchanged.
    res = await admin.client.patch("/api/v1/admin/flags/ai.tutor", {
      enabled: false, reason: "provider outage investigation",
      expectedVersion: 1, role: "member",
    });
    assert.equal(res.status, 503, JSON.stringify(res.json));
    assert.equal(res.error.code, "AUDIT_NOT_CONFIGURED");
    res = await member.client.get("/api/v1/flags/effective");
    assert.equal(res.data.flags[0].enabled, true);
    // Member cannot toggle even with a forged role.
    assert.equal((await member.client.patch(
      "/api/v1/admin/flags/ai.tutor",
      { enabled: false, reason: "provider outage investigation",
        expectedVersion: 1 })).status, 403);

    // Secrets: auditor + admin read honest empty; ops refused.
    res = await auditor.client.get("/api/v1/admin/secrets/status");
    assert.equal(res.status, 200, JSON.stringify(res.json));
    assert.deepEqual(res.data.secrets, []);
    assert.equal(res.data.counts.declared, 0);
    assert.equal((await ops.client.get(
      "/api/v1/admin/secrets/status")).status, 403);
    // A value in the request is rejected, never accepted/logged.
    res = await admin.client.post("/api/v1/admin/secrets/rotate", {
      name: "MAIL_API_KEY", environment: "production",
      value: "should-never-be-accepted",
    });
    assert.equal(res.status, 400, JSON.stringify(res.json));
    assert.equal(res.error.code, "SECRET_VALUE_IN_REQUEST");
    assert.ok(!JSON.stringify(res.json)
      .includes("should-never-be-accepted"));
    // Undeclared secret: honest 404, no vault claim.
    res = await admin.client.post("/api/v1/admin/secrets/rotate", {
      name: "MAIL_API_KEY", environment: "production",
    });
    assert.equal(res.status, 404, JSON.stringify(res.json));
    assert.equal(res.error.code, "SECRET_NOT_DECLARED");
  } finally { await app.close(); }
});

const doc = (type, over = {}) => ({
  documentType: type, fileRef: `file-${type}-1`,
  contentType: "image/jpeg", sizeBytes: 200_000,
  checksumSha256: "a".repeat(64), uploadComplete: true,
  fileName: "scan.jpg", headerHex: "ffd8ffe0", ...over,
});
const teacherDocs = () => [doc("national_id"),
  doc("education_certificate", { fileRef: "file-cert-1",
    contentType: "application/pdf", fileName: "cert.pdf",
    headerHex: "25504446", checksumSha256: "b".repeat(64) })];

test("201-205 verification: stub retired, submit -> provider 503 -> claim -> approve", async () => {
  const app = await createWiredApp(
    { loadModuleCode: false, rateLimit: false });
  try {
    const { port } = await app.start(0);
    const base = `http://127.0.0.1:${port}`;
    const { admin, member } = await staff(app, base, "zeta201");
    const tenant = await makeTenant(member, "zeta201school");
    const student = await makeUser(base, "zeta201student");
    await addMember(member, tenant, student, "member");
    await makeTenant(admin, "zeta201ops");

    // The old stub body no longer works: documents are required.
    let res = await member.client.post(
      "/api/v1/identity/verifications",
      { level: "document", evidenceRef: "evidence-1" });
    assert.equal(res.status, 400, JSON.stringify(res.json));

    res = await member.client.post("/api/v1/identity/verifications", {
      subjectType: "teacher", subjectId: member.id,
      documents: teacherDocs(), role: "platform_admin",
      status: "approved",
    });
    assert.equal(res.status, 201, JSON.stringify(res.json));
    assert.equal(res.data.case.status, "submitted");
    assert.equal(res.data.case.kycProviderConfigured, false);
    assert.ok(!JSON.stringify(res.json).includes("file-national"));
    const caseId = res.data.case.id;

    // Student member is not a reviewer.
    assert.equal((await student.client.get(
      "/api/v1/identity/verifications/queue")).status, 403);
    // Platform admin (bound to own tenant) sees all tenants' queue.
    res = await admin.client.get("/api/v1/identity/verifications/queue");
    assert.equal(res.status, 200, JSON.stringify(res.json));
    assert.equal(res.data.queue.count, 1);
    // No KYC provider: honest 503, case unchanged.
    res = await admin.client.post(
      `/api/v1/identity/verifications/${caseId}/provider-check`, {});
    assert.equal(res.status, 503, JSON.stringify(res.json));
    assert.equal(res.error.code, "KYC_PROVIDER_NOT_CONFIGURED");
    // Document access needs a bound filePort: honest 503 default.
    res = await admin.client.get(
      `/api/v1/identity/verifications/${caseId}`);
    const docId = res.data.case.documents[0].id;
    res = await admin.client.post(
      `/api/v1/identity/verifications/${caseId}/documents/${docId}/access`,
      {});
    assert.equal(res.status, 503, JSON.stringify(res.json));
    assert.equal(res.error.code, "FILE_ACCESS_NOT_CONFIGURED");
    // Human decision approves; applicant view hides reviewer id.
    res = await admin.client.post(
      `/api/v1/identity/verifications/${caseId}/claim`,
      { expectedVersion: 1 });
    assert.equal(res.status, 200, JSON.stringify(res.json));
    res = await admin.client.post(
      `/api/v1/identity/verifications/${caseId}/decisions`,
      { decision: "approve", expectedVersion: 2 });
    assert.equal(res.status, 200, JSON.stringify(res.json));
    assert.equal(res.data.case.status, "approved");
    res = await member.client.get(
      `/api/v1/identity/verifications/${caseId}`);
    assert.equal(res.data.case.status, "approved");
    assert.equal(res.data.case.lastDecision.decidedBy, undefined);
    // Another applicant cannot see the case exists.
    assert.equal((await student.client.get(
      `/api/v1/identity/verifications/${caseId}`)).status, 404);
  } finally { await app.close(); }
});

test("206-210 onboarding: wizard, subdomain bound to tenant slugs, ops publication", async () => {
  const app = await createWiredApp(
    { loadModuleCode: false, rateLimit: false });
  try {
    const { port } = await app.start(0);
    const base = `http://127.0.0.1:${port}`;
    const { member, ops } = await staff(app, base, "zeta206");
    await makeTenant(member, "zeta206taken");

    let res = await member.client.post(
      "/api/v1/institutions/onboarding", {
        idempotencyKey: "zeta206-key-1",
        profile: { type: "school", name: "Zeta School",
          nameBn: "জেটা স্কুল", eiin: "123456",
          address: { country: "Bangladesh", district: "Barishal" },
          locale: "bn" },
        isPublic: true, status: "published",
      });
    assert.equal(res.status, 201, JSON.stringify(res.json));
    assert.equal(res.data.onboarding.isPublic, false);
    const id = res.data.onboarding.id;
    const step = (name, data) => member.client.put(
      `/api/v1/institutions/onboarding/${id}/steps/${name}`,
      { data });

    // Existing tenant slug and reserved names are refused live.
    res = await step("subdomain", { subdomain: "zeta206taken" });
    assert.equal(res.status, 409, JSON.stringify(res.json));
    assert.equal(res.error.code, "SUBDOMAIN_TAKEN");
    res = await step("subdomain", { subdomain: "admin-school" });
    assert.equal(res.status, 422, JSON.stringify(res.json));
    res = await step("subdomain", { subdomain: "zeta206school" });
    assert.equal(res.status, 200, JSON.stringify(res.json));
    res = await step("structure", { academicYear: 2027 });
    assert.equal(res.status, 200, JSON.stringify(res.json));
    assert.equal(res.data.onboarding.structure.counts.classes, 5);
    res = await step("admin", {});
    assert.equal(res.status, 200, JSON.stringify(res.json));
    res = await step("website",
      { themeId: "classic-green", childSafetyAcknowledged: true });
    assert.equal(res.status, 200, JSON.stringify(res.json));
    assert.equal(res.data.onboarding.website.pages.length, 8);
    res = await member.client.post(
      `/api/v1/institutions/onboarding/${id}/complete`, {});
    assert.equal(res.status, 200, JSON.stringify(res.json));
    assert.equal(res.data.onboarding.progress.percent, 100);
    assert.equal(res.data.onboarding.isPublic, false);
    // Completed is not public; EIIN provider unbound.
    assert.equal((await new Client(base).get(
      "/api/v1/institutions/public/zeta206school")).status, 404);
    res = await member.client.post(
      `/api/v1/institutions/onboarding/${id}/verify-eiin`, {});
    assert.equal(res.status, 503, JSON.stringify(res.json));
    assert.equal(res.error.code, "VERIFICATION_UNAVAILABLE");
    // Owner cannot approve own publication (gate), ops can.
    assert.equal((await member.client.post(
      `/api/v1/institutions/onboarding/${id}/ops/approve-publication`,
      { reason: "looks complete" })).status, 403);
    res = await ops.client.post(
      `/api/v1/institutions/onboarding/${id}/ops/approve-publication`,
      { reason: "structure and pages reviewed" });
    assert.equal(res.status, 200, JSON.stringify(res.json));
    res = await new Client(base).get(
      "/api/v1/institutions/public/zeta206school");
    assert.equal(res.status, 200, JSON.stringify(res.json));
    assert.equal(res.data.institution.verificationStatus, "unverified");
    assert.equal(res.data.institution.eiin, null);
  } finally { await app.close(); }
});

test("211-215 classes: membership roles, student visibility, deactivate guard", async () => {
  const app = await createWiredApp(
    { loadModuleCode: false, rateLimit: false });
  try {
    const { port } = await app.start(0);
    const base = `http://127.0.0.1:${port}`;
    const { member } = await staff(app, base, "zeta211");
    const tenant = await makeTenant(member, "zeta211school");
    const student = await makeUser(base, "zeta211student");
    await addMember(member, tenant, student, "member");

    let res = await member.client.post("/api/v1/academic/classes", {
      institutionId: tenant.id, institutionType: "school",
      academicYear: 2027, code: "class-6", nameBn: "ষষ্ঠ শ্রেণি",
      nameEn: "Class Six", capacity: 40, status: "inactive",
      tenantId: "other-tenant",
    });
    assert.equal(res.status, 201, JSON.stringify(res.json));
    assert.equal(res.data.data.status, "active");
    assert.equal(res.data.data.kind, "grade");
    const classId = res.data.data.id;

    // Student sees nothing before membership, own class after.
    res = await student.client.get(
      `/api/v1/academic/classes?institutionId=${tenant.id}`);
    assert.equal(res.status, 200, JSON.stringify(res.json));
    assert.equal(res.data.data.items.length, 0);
    res = await member.client.post(
      `/api/v1/academic/classes/${classId}/members`,
      { accountId: student.id, role: "student" });
    assert.equal(res.status, 201, JSON.stringify(res.json));
    res = await student.client.get(
      `/api/v1/academic/classes?institutionId=${tenant.id}`);
    assert.equal(res.data.data.items.length, 1);
    // Student cannot list members or create classes.
    assert.equal((await student.client.get(
      `/api/v1/academic/classes/${classId}/members`)).status, 403);
    assert.equal((await student.client.post("/api/v1/academic/classes",
      { institutionId: tenant.id, institutionType: "school",
        academicYear: 2027, code: "class-7", nameBn: "সপ্তম",
        nameEn: "Class Seven" })).status, 403);
    // Deactivate with active members needs acknowledgement.
    res = await member.client.post(
      `/api/v1/academic/classes/${classId}/deactivate`, {});
    assert.equal(res.status, 409, JSON.stringify(res.json));
    assert.equal(res.error.code, "CLASS_HAS_MEMBERS");
    res = await member.client.post(
      `/api/v1/academic/classes/${classId}/deactivate`,
      { acknowledgeMembers: true, reason: "year ended" });
    assert.equal(res.status, 200, JSON.stringify(res.json));
    assert.equal(res.data.data.status, "inactive");
    // Audit trail recorded through the tenant audit chain sink.
    res = await member.client.get(
      `/api/v1/academic/classes/${classId}/audit`);
    assert.equal(res.status, 200, JSON.stringify(res.json));
    assert.ok(JSON.stringify(res.data).includes("class.create"));
  } finally { await app.close(); }
});

test("191-215 fake ports prove wiring: audited toggle, KYC signal, EIIN proof", async () => {
  const auditEvents = [];
  const app = await createWiredApp({
    loadModuleCode: false, rateLimit: false,
    killSwitchDeps: {
      flags: [{ key: "ai.tutor", category: "provider",
        label: { bn: "AI শিক্ষক", en: "AI tutor" } }],
      auditPort: { record: async (e) => auditEvents.push(e) },
    },
    verificationDeps: {
      kycPort: { check: async () => ({ result: "match" }) },
    },
    onboardingDeps: {
      verificationPort: { verifyEiin: async () =>
        ({ verified: true, evidenceRef: "eiin-proof-1" }) },
    },
  });
  try {
    const { port } = await app.start(0);
    const base = `http://127.0.0.1:${port}`;
    const { admin, member } = await staff(app, base, "zeta215");
    const tenant = await makeTenant(member, "zeta215school");
    await makeTenant(admin, "zeta215ops");
    assert.ok(tenant.id);

    let res = await admin.client.patch("/api/v1/admin/flags/ai.tutor",
      { enabled: false, reason: "provider outage investigation",
        expectedVersion: 1 });
    assert.equal(res.status, 200, JSON.stringify(res.json));
    assert.equal(res.data.changed, true);
    assert.equal(auditEvents.length, 1);
    assert.equal(auditEvents[0].type, "kill_switch.change");
    res = await member.client.get("/api/v1/flags/effective");
    assert.equal(res.data.flags[0].enabled, false);
    assert.match(res.data.flags[0].message.bn, /বন্ধ/);
    assert.ok(!JSON.stringify(res.data)
      .includes("provider outage investigation"));

    // KYC signal records but never auto-approves.
    res = await member.client.post("/api/v1/identity/verifications", {
      subjectType: "teacher", subjectId: member.id,
      documents: teacherDocs(),
    });
    assert.equal(res.status, 201, JSON.stringify(res.json));
    const caseId = res.data.case.id;
    res = await admin.client.post(
      `/api/v1/identity/verifications/${caseId}/provider-check`, {});
    assert.equal(res.status, 200, JSON.stringify(res.json));
    assert.equal(res.data.case.status, "submitted");
    assert.equal(res.data.case.providerSignal.result, "match");

    // EIIN verifies only through the injected provider proof.
    res = await member.client.post(
      "/api/v1/institutions/onboarding", {
        idempotencyKey: "zeta215-key-1",
        profile: { type: "college", name: "Zeta College",
          nameBn: "জেটা কলেজ", eiin: "654321",
          address: { country: "Bangladesh", district: "Barishal" },
          locale: "bn" },
      });
    assert.equal(res.status, 201, JSON.stringify(res.json));
    const id = res.data.onboarding.id;
    res = await member.client.post(
      `/api/v1/institutions/onboarding/${id}/verify-eiin`, {});
    assert.equal(res.status, 200, JSON.stringify(res.json));
    assert.equal(res.data.onboarding.profile.eiinStatus, "verified");
  } finally { await app.close(); }
});
