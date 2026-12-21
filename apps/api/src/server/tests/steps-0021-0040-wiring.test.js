/**
 * Steps 21-25 / 31-35 / 36-40 shared wiring, real HTTP end to end:
 * password recovery through the hardening layer, permission-matrix
 * routes + platform gate on the old matrix read + cache-backed
 * dotted gates, and atomic tenant creation with the required
 * idempotency key. In-memory mode (repository adapters); live
 * PostgreSQL and a real mail provider are NOT proven here — the
 * mailer is a capturing fake injected through identityDeps.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { createWiredApp } from "../wiring.js";
import { strictRateLimitBucket } from "../rate-limit.js";

async function withWired(options, fn) {
  const app = await createWiredApp({
    loadModuleCode: false, rateLimit: false, ...options,
  });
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
  async req(method, path, { body, headers = {} } = {}) {
    const h = { ...headers };
    if (this.cookies.size) {
      h.cookie = [...this.cookies].map(([k, v]) => `${k}=${v}`).join("; ");
    }
    if (!["GET", "HEAD"].includes(method)) {
      const token = [...this.cookies].find(([k]) => k.endsWith("csrf"))?.[1];
      if (token) h["x-csrf-token"] = token;
    }
    if (body !== undefined) h["content-type"] = "application/json";
    const res = await fetch(`${this.base}${path}`, {
      method, headers: h,
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    for (const setCookie of res.headers.getSetCookie()) {
      const [pair] = setCookie.split(";");
      const eq = pair.indexOf("=");
      const name = pair.slice(0, eq).trim();
      const value = pair.slice(eq + 1).trim();
      if (value === "" || /max-age=0/i.test(setCookie)) {
        this.cookies.delete(name);
      } else this.cookies.set(name, value);
    }
    const json = await res.json().catch(() => null);
    return {
      status: res.status, json, data: json?.data, error: json?.error,
      headers: res.headers,
    };
  }
  get(p, opts) { return this.req("GET", p, opts); }
  post(p, body = {}, opts) { return this.req("POST", p, { body, ...opts }); }
}

const PASSWORD = "correct-horse-9";
async function makeUser(base, handle, { login = true } = {}) {
  const client = new Client(base);
  const registered = await client.post("/api/v1/auth/register", {
    email: `${handle}@example.com`, handle, displayName: handle,
    password: PASSWORD, dateOfBirth: "1995-06-15",
    termsAccepted: true, termsVersion: "v1",
  });
  assert.equal(registered.status, 202, JSON.stringify(registered.json));
  if (!login) return { client };
  const logged = await client.post("/api/v1/auth/login", {
    email: `${handle}@example.com`, password: PASSWORD,
  });
  assert.equal(logged.status, 200, JSON.stringify(logged.json));
  return { client, accountId: logged.data.accountId };
}
async function makeTenant(client, slug) {
  const created = await client.post("/api/v1/tenants", {
    slug, kind: "school", displayName: slug,
    idempotencyKey: `tenant-create-${slug}`,
  });
  assert.equal(created.status, 201, JSON.stringify(created.json));
  return created.data;
}

test("recovery: uniform 202, guard suppression, reuse refused, consume kills sessions", async () => {
  const sent = [];
  const mailer = {
    sendVerificationEmail: async (email, token) =>
      sent.push(["verify", email, token]),
    sendRecoveryEmail: async (email, token) =>
      sent.push(["recovery", email, token]),
    sendExistingAccountEmail: async (email) =>
      sent.push(["existing", email, null]),
    sendPasswordChangedNotice: async (email) =>
      sent.push(["changed", email, null]),
  };
  await withWired({ identityDeps: { mailer } }, async (app, base) => {
    const user = await makeUser(base, "rec_a");
    await app.services.identity.drainMailQueue();
    sent.length = 0;
    const anon = new Client(base);

    // Unknown and malformed addresses answer identically to a real one.
    const real = await anon.post("/api/v1/auth/recovery",
      { email: "rec_a@example.com" });
    const unknown = await anon.post("/api/v1/auth/recovery",
      { email: "nobody_here@example.com" });
    const malformed = await anon.post("/api/v1/auth/recovery",
      { email: "not-an-email" });
    for (const res of [real, unknown, malformed]) {
      assert.equal(res.status, 202, JSON.stringify(res.json));
      assert.deepEqual(res.data, { accepted: true, delivery: "accepted" });
    }
    await app.services.identity.drainMailQueue();
    const recoveryMails = sent.filter(([kind]) => kind === "recovery");
    assert.equal(recoveryMails.length, 1, "only the real account is mailed");
    const token = recoveryMails[0][2];
    assert.ok(typeof token === "string" && token.length > 10);

    // Immediate repeat is guard-suppressed: same answer, no second
    // mail, and the first link is not invalidated by the repeat.
    const repeat = await anon.post("/api/v1/auth/recovery",
      { email: "rec_a@example.com" });
    assert.equal(repeat.status, 202);
    assert.deepEqual(repeat.data, real.data);
    await app.services.identity.drainMailQueue();
    assert.equal(sent.filter(([k]) => k === "recovery").length, 1);

    // Reused (current) password refused, token unspent.
    const reused = await anon.post("/api/v1/auth/recovery/consume",
      { token, newPassword: PASSWORD });
    assert.equal(reused.status, 400, JSON.stringify(reused.json));
    assert.equal(reused.error.code, "VALIDATION_ERROR");

    // Consume for real: sessions revoked, notice accepted, cookies clear.
    const consumed = await user.client.post(
      "/api/v1/auth/recovery/consume",
      { token, newPassword: "brand-new-password-7" });
    assert.equal(consumed.status, 200, JSON.stringify(consumed.json));
    assert.equal(consumed.data.accountId, user.accountId);
    assert.ok(consumed.data.revokedSessionCount >= 1);
    assert.equal(consumed.data.notice, "accepted");
    assert.equal(sent.filter(([k]) => k === "changed").length, 1);
    const meAfter = await user.client.get("/api/v1/auth/me");
    assert.equal(meAfter.status, 401, "old session is dead");

    // Token is single-use; old password dead, new password works.
    const second = await anon.post("/api/v1/auth/recovery/consume",
      { token, newPassword: "another-password-8" });
    assert.equal(second.status, 400);
    assert.equal(second.error.code, "RECOVERY_INVALID");
    assert.equal((await anon.post("/api/v1/auth/login",
      { email: "rec_a@example.com", password: PASSWORD })).status, 401);
    assert.equal((await anon.post("/api/v1/auth/login",
      { email: "rec_a@example.com", password: "brand-new-password-7" }))
      .status, 200);
  });
});

test("recovery without a mailer honestly reports not_configured", async () => {
  await withWired({}, async (_app, base) => {
    const anon = new Client(base);
    const res = await anon.post("/api/v1/auth/recovery",
      { email: "someone@example.com" });
    assert.equal(res.status, 202);
    assert.deepEqual(res.data,
      { accepted: true, delivery: "not_configured" });
    const bad = await anon.post("/api/v1/auth/recovery/consume",
      { token: "bogus-token-value", newPassword: "brand-new-password-7" });
    assert.equal(bad.status, 400);
    assert.equal(bad.error.code, "RECOVERY_INVALID");
  });
});

test("permission matrix: gates, grid, export, cell edit, cache-backed dotted gate", async () => {
  await withWired({}, async (app, base) => {
    const anon = new Client(base);
    assert.equal(
      (await anon.get("/api/v1/rbac/permission-matrix")).status, 401);

    const owner = await makeUser(base, "mx_owner");
    const tenant = await makeTenant(owner.client, "mx-school");
    const member = await makeUser(base, "mx_member");
    const invited = await owner.client.post(
      `/api/v1/tenants/${tenant.id}/members`,
      { accountId: member.accountId, role: "viewer" });
    assert.equal(invited.status, 202, JSON.stringify(invited.json));
    assert.equal((await member.client.post(
      `/api/v1/tenants/invites/${invited.data.id}/accept`, {})).status, 201);
    assert.equal((await member.client.post("/api/v1/tenants/context",
      { tenantId: tenant.id })).status, 200);

    // Old platform-matrix leak closed; tenant grid is owner-readable.
    const platformOld = await owner.client.get("/api/v1/rbac/matrix");
    assert.equal(platformOld.status, 403, JSON.stringify(platformOld.json));
    assert.equal(platformOld.error.code, "PERMISSION_DENIED");
    assert.equal((await owner.client.get(
      "/api/v1/rbac/permission-matrix?scope=platform")).status, 403);

    const grid = await owner.client.get("/api/v1/rbac/permission-matrix");
    assert.equal(grid.status, 200, JSON.stringify(grid.json));
    assert.equal(grid.data.format, "permission-matrix/v1");
    assert.equal(grid.data.scope, "tenant");
    assert.equal(grid.data.tenantId, tenant.id);
    assert.match(grid.data.etag, /^sha256:[0-9a-f]{64}$/);
    assert.ok(grid.data.counts.permissions > 0);
    assert.ok(!JSON.stringify(grid.data).includes("createdBy"),
      "grid carries no creator/assignment fields");

    const exported = await owner.client.get(
      "/api/v1/rbac/permission-matrix/export");
    assert.equal(exported.status, 200);
    assert.equal(exported.data.exportFormat, "permission-matrix-export/v1");
    assert.equal(exported.data.etag, grid.data.etag);

    // Cross-tenant grid denied.
    const outsider = await makeUser(base, "mx_outsider");
    await makeTenant(outsider.client, "mx-other");
    assert.equal((await outsider.client.get(
      `/api/v1/rbac/permission-matrix?tenantId=${tenant.id}`)).status, 403);

    // Custom role + assignment; member lacks tenant.rbac.read.
    const role = await owner.client.post("/api/v1/rbac/custom-roles", {
      code: "publisher", name: "Publisher",
      permissions: ["tenant.resource.read"],
    });
    assert.equal(role.status, 201, JSON.stringify(role.json));
    const assigned = await owner.client.post("/api/v1/rbac/assignments", {
      userId: member.accountId, roleCode: "publisher",
      tenantId: tenant.id,
    });
    assert.equal(assigned.status, 201, JSON.stringify(assigned.json));
    assert.equal(
      (await member.client.get("/api/v1/rbac/custom-roles")).status, 403);

    const cellBefore = await owner.client.get(
      "/api/v1/rbac/permission-matrix/cell" +
      "?roleCode=publisher&permission=tenant.rbac.read");
    assert.equal(cellBefore.status, 200, JSON.stringify(cellBefore.json));
    assert.equal(cellBefore.data.granted, false);

    // System roles immutable through cells.
    const systemEdit = await owner.client.post(
      "/api/v1/rbac/permission-matrix/cells", {
        roleCode: "tenant_owner", permission: "tenant.rbac.read",
        action: "revoke", reason: "wiring test",
      });
    assert.equal(systemEdit.status, 403, JSON.stringify(systemEdit.json));
    assert.equal(systemEdit.error.code, "SYSTEM_ROLE_IMMUTABLE");

    // Grant the cell: version bumps, member's dotted gate opens.
    const grant = await owner.client.post(
      "/api/v1/rbac/permission-matrix/cells", {
        roleCode: "publisher", permission: "tenant.rbac.read",
        action: "grant", reason: "wiring test grant",
        expectedVersion: cellBefore.data.version,
      });
    assert.equal(grant.status, 200, JSON.stringify(grant.json));
    assert.equal(grant.data.changed, true);
    assert.equal(grant.data.version, cellBefore.data.version + 1);
    assert.equal(
      (await member.client.get("/api/v1/rbac/custom-roles")).status, 200,
      "grant visible through cache-backed checker");

    // Revoke: denied again immediately, no stale cache.
    const revoke = await owner.client.post(
      "/api/v1/rbac/permission-matrix/cells", {
        roleCode: "publisher", permission: "tenant.rbac.read",
        action: "revoke", reason: "wiring test revoke",
      });
    assert.equal(revoke.status, 200, JSON.stringify(revoke.json));
    assert.equal(revoke.data.changed, true);
    assert.equal(
      (await member.client.get("/api/v1/rbac/custom-roles")).status, 403,
      "revoke effective immediately");

    // Platform grid opens only with platform.rbac.read (super admin).
    const ops = await makeUser(base, "mx_person");
    app.services.rbac.bootstrapPlatformSuperAdmin(ops.accountId,
      { by: "host", reason: "wiring test" });
    assert.equal((await ops.client.get("/api/v1/rbac/matrix")).status, 200);
    const platformGrid = await ops.client.get(
      "/api/v1/rbac/permission-matrix?scope=platform");
    assert.equal(platformGrid.status, 200);
    assert.equal(platformGrid.data.scope, "platform");
    assert.equal(platformGrid.data.tenantId, null);
  });
});

test("tenant creation: key required, atomic create, replay, conflict, status, slug-check", async () => {
  await withWired({}, async (_app, base) => {
    const owner = await makeUser(base, "tc_owner");

    const missing = await owner.client.post("/api/v1/tenants", {
      slug: "tc-school", kind: "school", displayName: "TC School",
    });
    assert.equal(missing.status, 400, JSON.stringify(missing.json));
    assert.equal(missing.error.code, "VALIDATION_ERROR");

    const mass = await owner.client.post("/api/v1/tenants", {
      slug: "tc-school", kind: "school", displayName: "TC School",
      idempotencyKey: "tenant-create-tc-school",
      ownerAccountId: "someone-else",
    });
    assert.equal(mass.status, 400);
    assert.equal(mass.error.code, "VALIDATION_ERROR");

    const created = await owner.client.post("/api/v1/tenants", {
      slug: "tc-school", kind: "school", displayName: "TC School",
    }, { headers: { "idempotency-key": "tenant-create-tc-school" } });
    assert.equal(created.status, 201, JSON.stringify(created.json));
    assert.equal(created.data.slug, "tc-school");
    assert.equal(created.data.status, "draft");
    assert.equal(created.data.tenantId, created.data.id);
    assert.equal(created.data.ownerRole, "owner");
    assert.equal(created.data.replayed, false);
    assert.ok(created.data.seed?.roles?.length > 0);
    assert.equal(created.data.memberCount, 1);
    assert.ok(created.data.maxMembers >= 1);

    // Session bound + RBAC mirror from the fresh creation.
    const effective = await owner.client.get(
      "/api/v1/rbac/me/effective?scope=tenant");
    assert.equal(effective.status, 200, JSON.stringify(effective.json));
    assert.equal(effective.data.tenantId, created.data.id);
    const assignments = await owner.client.get(
      "/api/v1/rbac/assignments?scope=tenant");
    assert.equal(assignments.data.assignments.length, 1);
    assert.equal(assignments.data.assignments[0].roleCode, "tenant_owner");

    // Replay: same key + same data, 200, same tenant, no duplicate.
    const replay = await owner.client.post("/api/v1/tenants", {
      slug: "tc-school", kind: "school", displayName: "TC School",
      idempotencyKey: "tenant-create-tc-school",
    });
    assert.equal(replay.status, 200, JSON.stringify(replay.json));
    assert.equal(replay.data.replayed, true);
    assert.equal(replay.data.id, created.data.id);
    assert.equal(replay.data.auditHookDelivered, null);

    // Same key, different data: conflict.
    const conflict = await owner.client.post("/api/v1/tenants", {
      slug: "tc-other", kind: "school", displayName: "Other",
      idempotencyKey: "tenant-create-tc-school",
    });
    assert.equal(conflict.status, 409, JSON.stringify(conflict.json));
    assert.equal(conflict.error.code, "IDEMPOTENCY_CONFLICT");

    // Creation status: own record only.
    const status = await owner.client.get(
      "/api/v1/tenants/creation/tenant-create-tc-school");
    assert.equal(status.status, 200, JSON.stringify(status.json));
    assert.equal(status.data.status, "completed");
    assert.equal(status.data.tenantId, created.data.id);
    const stranger = await makeUser(base, "tc_stranger");
    const foreign = await stranger.client.get(
      "/api/v1/tenants/creation/tenant-create-tc-school");
    assert.equal(foreign.status, 404);
    assert.equal(foreign.error.code, "CREATION_NOT_FOUND");

    // Slug check: taken vs free; strict IP bucket covers the route.
    const taken = await owner.client.get(
      "/api/v1/tenants/slug-check/tc-school");
    assert.equal(taken.status, 200, JSON.stringify(taken.json));
    assert.deepEqual(taken.data, { slug: "tc-school", available: false });
    const free = await owner.client.get(
      "/api/v1/tenants/slug-check/tc-free-school");
    assert.deepEqual(free.data,
      { slug: "tc-free-school", available: true });
    assert.equal(
      strictRateLimitBucket("GET", "/api/v1/tenants/slug-check/abc")
        ?.bucket,
      "slug");
  });
});
