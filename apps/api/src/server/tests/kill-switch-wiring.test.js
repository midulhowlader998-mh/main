/**
 * Wave 22 Dev5: kill-switch platform toggles for the five modules
 * that had none (ai, community, developer, earning, tenant), end to
 * end over real HTTP. Each toggle is ops-gated
 * (platform.kill_switch.toggle / platform.audit.read), a non-ops
 * session gets 403, disabling needs a reason, the gated mutation
 * answers 503 MODULE_DISABLED, reads stay up, and reviving restores.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { createWiredApp } from "../wiring.js";

async function withWired(fn) {
  const app = await createWiredApp({ loadModuleCode: false, rateLimit: false });
  const { port } = await app.start(0);
  try {
    return await fn(app, `http://127.0.0.1:${port}`);
  } finally {
    await app.close();
  }
}

class Client {
  constructor(base) { this.base = base; this.cookies = new Map(); }
  async req(method, path, body) {
    const h = {};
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
      if (value === "" || /max-age=0/i.test(setCookie)) this.cookies.delete(name);
      else this.cookies.set(name, value);
    }
    const json = await res.json().catch(() => null);
    return { status: res.status, json, data: json?.data, error: json?.error };
  }
  get(p) { return this.req("GET", p); }
  post(p, body = {}) { return this.req("POST", p, body); }
}

const PASSWORD = "correct-horse-9";
async function makeUser(base, handle) {
  const client = new Client(base);
  const registered = await client.post("/api/v1/auth/register", {
    email: `${handle}@example.com`, handle, displayName: handle,
    password: PASSWORD, dateOfBirth: "1995-01-01",
    termsAccepted: true, termsVersion: "v1",
  });
  assert.equal(registered.status, 202, JSON.stringify(registered.json));
  const login = await client.post("/api/v1/auth/login", {
    email: `${handle}@example.com`, password: PASSWORD,
  });
  assert.equal(login.status, 200, JSON.stringify(login.json));
  return { client, accountId: login.data.accountId };
}

const TOGGLES = [
  "/api/v1/ai/kill-switch",
  "/api/v1/community/kill-switch",
  "/api/v1/developer/kill-switch",
  "/api/v1/earning/kill-switch",
  "/api/v1/tenants/kill-switch",
];

test("five new kill-switch toggles: ops-only, reason required, snapshot readable", async () => {
  await withWired(async (app, base) => {
    const member = await makeUser(base, "ks_member");
    const ops = await makeUser(base, "ks_person");
    app.services.rbac.bootstrapPlatformSuperAdmin(ops.accountId,
      { by: "host", reason: "kill-switch wiring test operator" });

    for (const path of TOGGLES) {
      assert.equal((await member.client.get(path)).status, 403,
        `${path} GET is audit-gated`);
      assert.equal((await member.client.post(path,
        { flag: "module", enabled: false, reason: "nope" })).status, 403,
        `${path} POST is toggle-gated`);
      const snap = await ops.client.get(path);
      assert.equal(snap.status, 200, `${path} snapshot: ${JSON.stringify(snap.json)}`);
      assert.equal(snap.data.flags.module, true, `${path} starts enabled`);
      assert.equal((await ops.client.post(path,
        { flag: "module", enabled: false })).status, 400,
        `${path} disabling requires a reason`);
      assert.equal((await ops.client.post(path,
        { flag: "nope", enabled: false, reason: "x" })).status, 400,
        `${path} unknown flag refused`);
      assert.equal((await ops.client.post(path,
        { flag: "module", enabled: "false", reason: "x" })).status, 400,
        `${path} enabled must be a boolean`);
    }
  });
});

test("tenant creation freeze: 503 while off, reads/context stay up, revive restores", async () => {
  await withWired(async (app, base) => {
    const owner = await makeUser(base, "ks_owner");
    const ops = await makeUser(base, "ks_ops2");
    app.services.rbac.bootstrapPlatformSuperAdmin(ops.accountId,
      { by: "host", reason: "kill-switch wiring test operator" });
    const created = await owner.client.post("/api/v1/tenants",
      { slug: "ks-school", kind: "school", displayName: "KS School", idempotencyKey: "tenant-create-ks-school" });
    assert.equal(created.status, 201, JSON.stringify(created.json));

    assert.equal((await ops.client.post("/api/v1/tenants/kill-switch",
      { flag: "creation", enabled: false, reason: "slug squatting" })).status, 200);
    const blocked = await owner.client.post("/api/v1/tenants",
      { slug: "ks-other", kind: "school", displayName: "Other", idempotencyKey: "tenant-create-ks-other" });
    assert.equal(blocked.status, 503, JSON.stringify(blocked.json));
    assert.equal(blocked.error.code, "MODULE_DISABLED");
    // Existing tenant still reachable; context switch still works.
    assert.equal((await owner.client.get(
      `/api/v1/tenants/${created.data.id}`)).status, 200);
    assert.equal((await owner.client.post("/api/v1/tenants/context",
      { tenantId: created.data.id })).status, 200);

    assert.equal((await ops.client.post("/api/v1/tenants/kill-switch",
      { flag: "creation", enabled: true })).status, 200);
    assert.equal((await owner.client.post("/api/v1/tenants",
      { slug: "ks-other", kind: "school", displayName: "Other", idempotencyKey: "tenant-create-ks-other" })).status, 201);
  });
});

test("ai/community/developer/earning mutations answer 503 while killed", async () => {
  await withWired(async (app, base) => {
    const user = await makeUser(base, "ks_user");
    const ops = await makeUser(base, "ks_ops3");
    app.services.rbac.bootstrapPlatformSuperAdmin(ops.accountId,
      { by: "host", reason: "kill-switch wiring test operator" });
    const kill = async (path, flag) => {
      assert.equal((await ops.client.post(path,
        { flag, enabled: false, reason: "incident" })).status, 200, path);
    };

    await kill("/api/v1/ai/kill-switch", "completions");
    const ai = await user.client.post("/api/v1/ai/complete",
      { task: "chat", prompt: "hello" });
    assert.equal(ai.status, 503, JSON.stringify(ai.json));
    assert.equal(ai.error.code, "MODULE_DISABLED");
    const status = await user.client.get("/api/v1/ai/status");
    assert.equal(status.status, 200, "ai status read stays up");
    assert.equal(status.data.killSwitch.completions, false);

    await kill("/api/v1/community/kill-switch", "groupCreation");
    const group = await user.client.post("/api/v1/community/groups",
      { name: "Blocked Group" });
    assert.equal(group.status, 503, JSON.stringify(group.json));
    assert.equal(group.error.code, "MODULE_DISABLED");
    assert.equal((await user.client.get("/api/v1/community/groups")).status, 200,
      "community reads stay up");

    await kill("/api/v1/developer/kill-switch", "registration");
    const dev = await user.client.post("/api/v1/developer/register",
      { name: "Blocked Dev" });
    assert.equal(dev.status, 503, JSON.stringify(dev.json));
    assert.equal((await user.client.get("/api/v1/developer/listings")).status, 200,
      "developer reads stay up");

    await kill("/api/v1/earning/kill-switch", "listings");
    const listing = await user.client.post("/api/v1/earning/listings", {
      title: "Blocked Course", description: "A complete blocked course.",
      category: "course", priceMinor: 1000, currency: "BDT",
    });
    assert.equal(listing.status, 503, JSON.stringify(listing.json));
    assert.equal(listing.error.code, "MODULE_DISABLED");
    assert.equal((await user.client.get("/api/v1/earning/listings")).status, 200,
      "earning reads stay up");
  });
});
