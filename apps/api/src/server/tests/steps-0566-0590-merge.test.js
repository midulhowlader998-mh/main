/**
 * Steps 566-590 coordinator merge regression: CLI,
 * submission, review queue, directory, versioning —
 * 90 operations mounted once under developer,
 * membership and child-safety age band re-read per
 * request (unknown age is never proven adult), staff
 * grant absent = denied (no tenant user is a reviewer,
 * security operator, directory manager or super admin;
 * the review-queue reviewer grant port stays unbound,
 * directory sync is admin-only, the submission
 * copy-hold release is staff-only, and versioning
 * approval is not-own and staff-only), no audit sink
 * port exists in these modules (internal append-only
 * audit, auditChain false), and submit/preview/
 * package/notification/entitlement/install/signing/
 * registry ports honestly unbound (honest 503
 * PORT_UNBOUND / PACKAGE_PORT_UNBOUND, notification
 * not_sent, entitlement pending, install unavailable,
 * published versions unsigned — never fake upload,
 * submission, notice, ownership or signature). No
 * route collided with a live surface (exact and
 * parameter-pattern overlap counted zero); one
 * internal collision (submission vs review-queue
 * withdraw) was resolved by prefixing the review-
 * queue feedback family under developer/review-queue/
 * submissions. Real HTTP over createWiredApp,
 * in-memory; live PostgreSQL migration/RLS is NOT
 * proven here. Customers 0, revenue 0, pilot 0.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { createWiredApp } from "../wiring.js";
import {
  CLI_ROUTE_PERMISSIONS,
  SUBMISSION_ROUTE_PERMISSIONS,
  REVIEW_QUEUE_ROUTE_PERMISSIONS,
  DIRECTORY_ROUTE_PERMISSIONS,
  VERSIONING_ROUTE_PERMISSIONS,
} from "../wiring-steps-0566-0590.js";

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
  ...Object.entries(CLI_ROUTE_PERMISSIONS),
  ...Object.entries(SUBMISSION_ROUTE_PERMISSIONS),
  ...Object.entries(REVIEW_QUEUE_ROUTE_PERMISSIONS),
  ...Object.entries(DIRECTORY_ROUTE_PERMISSIONS),
  ...Object.entries(VERSIONING_ROUTE_PERMISSIONS),
].map(([key, permission]) => {
  const [method, path] = key.split(" ");
  return [method, path, permission];
});

test("566-590 routes mounted once with exact gates; anonymous refused", async () => {
  assert.equal(Object.keys(CLI_ROUTE_PERMISSIONS).length, 22);
  assert.equal(
    Object.keys(SUBMISSION_ROUTE_PERMISSIONS).length, 15);
  assert.equal(
    Object.keys(REVIEW_QUEUE_ROUTE_PERMISSIONS).length, 19);
  assert.equal(
    Object.keys(DIRECTORY_ROUTE_PERMISSIONS).length, 17);
  assert.equal(
    Object.keys(VERSIONING_ROUTE_PERMISSIONS).length, 17);
  // The one internal collision is resolved by prefix:
  // submission keeps the canonical withdraw path, the
  // review-queue feedback family sits under review-queue.
  assert.ok("POST /api/v1/developer/submissions/:id/withdraw"
    in SUBMISSION_ROUTE_PERMISSIONS);
  assert.ok(("POST /api/v1/developer/review-queue/" +
    "submissions/:id/withdraw") in REVIEW_QUEUE_ROUTE_PERMISSIONS);
  assert.equal(new Set(ALL.map(([m, p]) => `${m} ${p}`)).size, 90);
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
    assert.ok(summary.wired.includes("developer"), "developer");
    for (const phantom of ["cli", "submission",
      "review-queue", "directory", "versioning"])
      assert.ok(!summary.wired.includes(phantom), phantom);
    assert.deepEqual(summary.noEntry, []);
    assert.equal(summary.discovered, 49); // no new top-level module
    assert.equal(app.router.size, 3804); // +32 steps 991-1000, +86 steps 966-990, +115 steps 941-965, +120 steps 916-940, +106 steps 891-915, +94 steps 866-890, +98 steps 841-865, +96 steps 816-840, +93 steps 791-815, +69 steps 766-790, +86 steps 741-765, +93 steps 716-740, +104 steps 691-715, +76 steps 666-690, +93 steps 641-665, +69 steps 616-640, +81 steps 591-615, 2203 + 90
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
    assert.deepEqual(app.services.cliWiring.portsBound,
      { submissionPort: false, previewProvider: false,
        reviewerGrant: false, superAdmin: false,
        internalAudit: true, auditChain: false });
    assert.deepEqual(app.services.submissionWiring.portsBound,
      { packagePort: false, reviewerGrant: false,
        securityOperator: false, superAdmin: false,
        internalAudit: true, auditChain: false });
    assert.deepEqual(app.services.reviewQueueWiring.portsBound,
      { reviewerGrantVerifier: false,
        notificationPort: false, reviewerGrant: false,
        superAdmin: false, internalAudit: true,
        auditChain: false });
    assert.deepEqual(app.services.directoryWiring.portsBound,
      { entitlementChecker: false, installVerifier: false,
        directoryManager: false, superAdmin: false,
        internalAudit: true, auditChain: false });
    assert.deepEqual(app.services.versioningWiring.portsBound,
      { signingPort: false, registryPort: false,
        reviewerGrant: false, superAdmin: false,
        internalAudit: true, auditChain: false });
  } finally { await app.close(); }
});

test("566-590 chain: honest blocked ports, staff denied, no self-approval", async () => {
  const app = await createWiredApp(
    { loadModuleCode: false, rateLimit: false });
  try {
    const { port } = await app.start(0);
    const base = `http://127.0.0.1:${port}`;
    const owner = await makeUser(base, "zeta566owner");
    const tenant = await makeTenant(owner, "zeta566school");
    const student = await makeUser(base, "zeta566student");
    await addMember(owner, tenant, student, "member");

    // CLI: command registry counted, key raw shown once
    // and never listed, whoami verifies it, project and
    // package build locally, preview and submission stay
    // honest PORT_UNBOUND, audit refuses the developer,
    // and a member cannot create keys.
    let res = await owner.client.get(
      "/api/v1/developer/cli/commands");
    assert.equal(res.status, 200, JSON.stringify(res.json));
    assert.equal(res.data.data.total, 18);
    assert.equal(res.data.portsBound.submissionPort, false);
    res = await owner.client.post("/api/v1/developer/cli/keys", {
      name: "আমার যন্ত্র",
      scopes: ["identity.read", "project.read", "project.write",
        "submission.create", "submission.read",
        "submission.withdraw", "session.read", "session.revoke",
        "config.read", "config.write"],
    });
    assert.equal(res.status, 201, JSON.stringify(res.json));
    const rawKey = res.data.data.rawKey;
    assert.ok(rawKey.startsWith("main_cli_"));
    res = await owner.client.get("/api/v1/developer/cli/keys");
    assert.equal(res.status, 200, JSON.stringify(res.json));
    assert.equal(res.data.data.total, 1);
    assert.ok(!JSON.stringify(res.json).includes(rawKey));
    const bearer = { headers: { authorization: `Bearer ${rawKey}` } };
    res = await owner.client.get(
      "/api/v1/developer/cli/whoami", bearer);
    assert.equal(res.status, 200, JSON.stringify(res.json));
    res = await owner.client.post("/api/v1/developer/cli/run", {
      command: "project.init",
      args: { name: "amar-theme-566", type: "theme",
        titleBn: "আমার থিম", titleEn: "My Theme" },
    }, bearer);
    assert.equal(res.status, 200, JSON.stringify(res.json));
    assert.equal(res.data.exitCode, 0);
    const projectId = res.data.data.projectId;
    res = await owner.client.post("/api/v1/developer/cli/run", {
      command: "package.build",
      args: { projectId, files: [
        { path: "manifest.json", size: 120,
          sha256: "a".repeat(64) },
        { path: "templates/home.html", size: 200,
          sha256: "b".repeat(64) },
      ] },
    }, bearer);
    assert.equal(res.status, 200, JSON.stringify(res.json));
    assert.equal(res.data.exitCode, 0);
    const packageId = res.data.data.packageId;
    res = await owner.client.post("/api/v1/developer/cli/run", {
      command: "project.preview", args: { projectId },
    }, bearer);
    assert.equal(res.status, 503, JSON.stringify(res.json));
    assert.equal(res.data.code, "PORT_UNBOUND");
    res = await owner.client.post(
      "/api/v1/developer/cli/submissions", { packageId }, bearer);
    assert.equal(res.status, 503, JSON.stringify(res.json));
    assert.equal(res.error.code, "PORT_UNBOUND");
    res = await owner.client.get("/api/v1/admin/developer/cli/audit");
    assert.equal(res.status, 403, JSON.stringify(res.json));
    res = await student.client.post("/api/v1/developer/cli/keys", {
      name: "x", scopes: ["identity.read"],
    });
    assert.equal(res.status, 403, JSON.stringify(res.json));

    // Submission: draft created, package attach honest
    // PACKAGE_PORT_UNBOUND (nothing uploaded), submit
    // without package/assets stops at automated checks,
    // reviewer list and copy-hold release refuse the
    // owner (staff-only), body role claims rejected,
    // and a member has no developer role.
    const manifest = {
      kind: "plugin", slug: "hello-block-566", version: "1.0.0",
      nameBn: "হ্যালো ব্লক", nameEn: "Hello block",
      descriptionBn: "পৃষ্ঠায় একটি সহজ ব্লক দেখানোর প্লাগইন।",
      category: "utility", visibility: "public",
      pricing: { model: "free" },
      originalWorkAttestation: true,
      sourceDeclaration: "নিজের লেখা ঘোষণামূলক প্লাগইন, অন্যের কাজ নয়।",
      capabilities: ["ui.block.render"],
      entryPoints: [{ name: "hello.render", surface: "block" }],
      tags: ["block"],
    };
    res = await owner.client.post("/api/v1/developer/submissions",
      { manifest, role: "reviewer" });
    assert.equal(res.status, 400, JSON.stringify(res.json));
    assert.equal(res.error.code, "FORBIDDEN_FIELD");
    res = await owner.client.post("/api/v1/developer/submissions",
      { manifest });
    assert.equal(res.status, 201, JSON.stringify(res.json));
    assert.equal(res.data.data.state, "draft");
    assert.equal(res.data.portsBound.packagePort, false);
    const submissionId = res.data.data.id;
    res = await owner.client.post(
      `/api/v1/developer/submissions/${submissionId}/package`, {
        package: { fileName: "hello-block.zip", sizeBytes: 2048,
          sha256: "a".repeat(64), files: [
            { path: "manifest.json", sizeBytes: 512,
              sha256: "b".repeat(64) },
          ] },
      });
    assert.equal(res.status, 503, JSON.stringify(res.json));
    assert.equal(res.error.code, "PACKAGE_PORT_UNBOUND");
    res = await owner.client.post(
      `/api/v1/developer/submissions/${submissionId}/submit`, {});
    assert.equal(res.status, 422, JSON.stringify(res.json));
    assert.equal(res.error.code, "CHECK_FAILED");
    res = await owner.client.get("/api/v1/developer/submissions");
    assert.equal(res.status, 200, JSON.stringify(res.json));
    assert.equal(res.data.data.total, 1);
    res = await owner.client.get("/api/v1/reviewer/submissions");
    assert.equal(res.status, 403, JSON.stringify(res.json));
    res = await owner.client.post(
      `/api/v1/developer/submissions/${submissionId}/clear-hold`,
      { reason: "আমার নিজের কাজ, ছেড়ে দিন" });
    assert.equal(res.status, 403, JSON.stringify(res.json));
    res = await owner.client.get("/api/v1/admin/submissions/stats");
    assert.equal(res.status, 403, JSON.stringify(res.json));
    res = await student.client.post(
      "/api/v1/developer/submissions", { manifest });
    assert.equal(res.status, 403, JSON.stringify(res.json));

    // Review queue: developer enqueues and reads own
    // feedback through the prefixed family, the admin
    // queue/claim/stats refuse the developer (reviewer
    // grant port unbound, no staff role minted), a
    // member cannot enqueue, and withdraw works.
    res = await owner.client.post("/api/v1/developer/review-queue", {
      kind: "theme", submissionRef: "sobuj-campus-566",
      versionRef: "1.0.0", titleBn: "সবুজ ক্যাম্পাস",
      titleEn: "Green Campus",
      automatedCheck: { result: "passed",
        reportRef: "auto-check-566" },
    });
    assert.equal(res.status, 201, JSON.stringify(res.json));
    assert.equal(res.data.data.state, "queued");
    assert.equal(res.data.portsBound.reviewerGrantVerifier, false);
    assert.equal(res.data.portsBound.notificationPort, false);
    const itemId = res.data.data.id;
    res = await owner.client.get(
      "/api/v1/developer/review-queue/mine");
    assert.equal(res.status, 200, JSON.stringify(res.json));
    assert.equal(res.data.data.total, 1);
    res = await owner.client.get(
      `/api/v1/developer/review-queue/submissions/${itemId}/feedback`);
    assert.equal(res.status, 200, JSON.stringify(res.json));
    assert.equal(res.data.data.state, "queued");
    res = await owner.client.get("/api/v1/admin/review-queue");
    assert.equal(res.status, 403, JSON.stringify(res.json));
    res = await owner.client.post(
      `/api/v1/admin/review-queue/${itemId}/claim`,
      { coiDeclaration: "none" });
    assert.equal(res.status, 403, JSON.stringify(res.json));
    res = await owner.client.get("/api/v1/admin/review-queue/stats");
    assert.equal(res.status, 403, JSON.stringify(res.json));
    res = await student.client.post(
      "/api/v1/developer/review-queue", {
        kind: "theme", submissionRef: "sobuj-campus-566",
        versionRef: "1.0.0", titleBn: "সবুজ ক্যাম্পাস",
        automatedCheck: { result: "passed",
          reportRef: "auto-check-566" },
      });
    assert.equal(res.status, 403, JSON.stringify(res.json));
    res = await owner.client.post(
      `/api/v1/developer/review-queue/submissions/${itemId}/withdraw`,
      {});
    assert.equal(res.status, 200, JSON.stringify(res.json));
    assert.equal(res.data.data.state, "withdrawn");

    // Directory: counted-empty catalogue for owner and
    // member, sync admin-only and denied to both,
    // private list is the developer's, unknown slug is
    // an honest not-found, and entitlement/install
    // ports stay unbound (pending/unavailable, never
    // fake owned or counts).
    res = await owner.client.get("/api/v1/developer/directory");
    assert.equal(res.status, 200, JSON.stringify(res.json));
    assert.equal(res.data.data.total, 0);
    assert.equal(res.data.portsBound.entitlementChecker, false);
    assert.equal(res.data.portsBound.installVerifier, false);
    res = await student.client.get("/api/v1/developer/directory");
    assert.equal(res.status, 200, JSON.stringify(res.json));
    assert.equal(res.data.data.total, 0);
    const listing = {
      slug: "green-school-theme-566", kind: "theme",
      titleBn: "সবুজ স্কুল থিম", titleEn: "Green School Theme",
      summaryBn: "স্কুলের জন্য থিম", summaryEn: "A theme for schools",
      categories: ["education"], tags: ["school"],
      visibility: "public", reviewState: "approved",
      publishState: "published", approvalRef: "review-566",
      version: "1.0.0", compatibility: { platformMin: "1.0.0" },
      price: { type: "free" },
      developer: { slug: "rahim-dev", displayName: "Rahim" },
    };
    res = await owner.client.post(
      "/api/v1/admin/developer/directory/sync", listing);
    assert.equal(res.status, 403, JSON.stringify(res.json));
    res = await student.client.post(
      "/api/v1/admin/developer/directory/sync", listing);
    assert.equal(res.status, 403, JSON.stringify(res.json));
    res = await owner.client.get(
      "/api/v1/developer/directory/private");
    assert.equal(res.status, 200, JSON.stringify(res.json));
    assert.equal(res.data.data.total, 0);
    res = await student.client.get(
      "/api/v1/developer/directory/private");
    assert.equal(res.status, 403, JSON.stringify(res.json));
    res = await owner.client.get(
      "/api/v1/developer/directory/green-school-theme-566");
    assert.equal(res.status, 404, JSON.stringify(res.json));
    res = await owner.client.get(
      "/api/v1/admin/developer/directory/stats");
    assert.equal(res.status, 403, JSON.stringify(res.json));

    // Versioning: artifact and draft created honestly
    // unsigned, approval refuses the owner (not-own,
    // staff-only), publish of an unapproved draft is
    // refused, unknown-artifact update check is honest
    // PORT_UNBOUND, installation of an unpublished
    // version is refused, audit/stats refuse the
    // developer, and a member has no developer role.
    res = await owner.client.post(
      "/api/v1/developer/versioning/artifacts", {
        artifactId: "my-plugin-566", kind: "plugin",
        name: "আমার প্লাগইন",
      });
    assert.equal(res.status, 201, JSON.stringify(res.json));
    assert.equal(res.data.portsBound.signingPort, false);
    assert.equal(res.data.portsBound.registryPort, false);
    res = await owner.client.post(
      "/api/v1/developer/versioning/artifacts/my-plugin-566/versions",
      { version: "1.0.0", changelogBn: "নতুন সুবিধা",
        changelogEn: "New feature",
        capabilities: ["content.read"] });
    assert.equal(res.status, 201, JSON.stringify(res.json));
    assert.equal(res.data.data.state, "draft");
    assert.equal(res.data.data.signatureState, "unsigned");
    res = await owner.client.post(
      "/api/v1/developer/versioning/artifacts/my-plugin-566/" +
      "versions/1.0.0/approve",
      { capabilityReviewConfirmed: true });
    assert.equal(res.status, 403, JSON.stringify(res.json));
    res = await owner.client.post(
      "/api/v1/developer/versioning/artifacts/my-plugin-566/" +
      "versions/1.0.0/publish", {});
    assert.equal(res.status, 409, JSON.stringify(res.json));
    assert.equal(res.error.code, "INVALID_STATE");
    res = await owner.client.get(
      "/api/v1/developer/versioning/artifacts/other-566/" +
      "update-check?current=1.0.0");
    assert.equal(res.status, 503, JSON.stringify(res.json));
    assert.equal(res.error.code, "PORT_UNBOUND");
    res = await owner.client.get(
      "/api/v1/developer/versioning/artifacts/my-plugin-566/" +
      "update-check?current=1.0.0");
    assert.equal(res.status, 200, JSON.stringify(res.json));
    assert.equal(res.data.data.latestPublished, null);
    assert.equal(res.data.data.updateAvailable, false);
    res = await owner.client.post(
      "/api/v1/developer/versioning/installations", {
        siteId: "site-566", artifactId: "my-plugin-566",
        version: "1.0.0",
      });
    assert.equal(res.status, 409, JSON.stringify(res.json));
    assert.equal(res.error.code, "INVALID_STATE");
    res = await owner.client.get(
      "/api/v1/admin/developer/versioning/audit");
    assert.equal(res.status, 403, JSON.stringify(res.json));
    res = await student.client.get(
      "/api/v1/developer/versioning/artifacts");
    assert.equal(res.status, 403, JSON.stringify(res.json));
  } finally { await app.close(); }
});
