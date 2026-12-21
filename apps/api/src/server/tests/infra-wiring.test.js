/**
 * Wave 13 Dev3: files + audit + domains + language wired end to end
 * over real HTTP — session auth, tenant context, dotted gates
 * (catalog-backed), membership-derived roles, cross-tenant 404s,
 * body-spoofing (actorId/ownerId/isAdmin/tenantId/role never read),
 * and honest host-port defaults (no byte transfer / scanner / DNS /
 * SSL provider configured = 503 or pending, never fake success).
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { createWiredApp } from "../wiring.js";
import { INFRA_ROUTE_PERMISSIONS } from "../infra-wiring.js";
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
  // Real Host header via node:http (fetch forbids overriding it);
  // slug routes are host-bound since steps 41-45.
  async hostReq(method, path, { body, host = "example.com" } = {}) {
    const { request } = await import("node:http");
    const { port } = new URL(this.base);
    const h = { host };
    if (this.cookies.size) {
      h.cookie = [...this.cookies].map(([k, v]) => `${k}=${v}`).join("; ");
    }
    const token = [...this.cookies].find(([k]) => k.endsWith("csrf"))?.[1];
    if (token && method !== "GET") h["x-csrf-token"] = token;
    let payload;
    if (body !== undefined) {
      h["content-type"] = "application/json";
      payload = JSON.stringify(body);
    }
    return new Promise((resolve, reject) => {
      const r = request(
        { host: "127.0.0.1", port, path, method, headers: h }, (res) => {
          let buf = "";
          res.on("data", (c) => { buf += c; });
          res.on("end", () => {
            for (const sc of res.headers["set-cookie"] ?? []) {
              const [pair] = sc.split(";");
              const eq = pair.indexOf("=");
              const name = pair.slice(0, eq).trim();
              const value = pair.slice(eq + 1).trim();
              if (value === "" || /max-age=0/i.test(sc)) {
                this.cookies.delete(name);
              } else this.cookies.set(name, value);
            }
            const json = buf ? JSON.parse(buf) : null;
            resolve({ status: res.statusCode, json,
              data: json?.data, error: json?.error });
          });
        });
      r.on("error", reject);
      if (payload) r.write(payload);
      r.end();
    });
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
  const invited = await owner.client.post(`/api/v1/tenants/${tenant.id}/members`,
    { accountId: user.accountId, role });
  assert.equal(invited.status, 202, JSON.stringify(invited.json));
  const accepted = await user.client.post(
    `/api/v1/tenants/invites/${invited.data.id}/accept`, {});
  assert.equal(accepted.status, 201, JSON.stringify(accepted.json));
  const ctx = await user.client.post("/api/v1/tenants/context", { tenantId: tenant.id });
  assert.equal(ctx.status, 200, JSON.stringify(ctx.json));
}
async function makeGroup(base, slug) {
  const owner = await makeUser(base, `${slug}_owner`);
  const tenant = await makeTenant(owner.client, slug);
  const out = { owner, tenant };
  // Handle suffix differs from the role for admin: "<slug>_admin"
  // is a reserved name now (steps 46-50 gate), "<slug>_lead" is not.
  for (const [key, role, suffix] of [["admin", "admin", "lead"],
    ["manager", "manager"], ["member", "member"],
    ["member2", "member"], ["viewer", "viewer"]]) {
    out[key] = await makeUser(base, `${slug}_${suffix ?? key}`);
    await addMember(owner, tenant, out[key], role);
  }
  return out;
}
async function makeOps(app, base, handle) {
  const ops = await makeUser(base, handle);
  app.services.rbac.bootstrapPlatformSuperAdmin(ops.accountId,
    { by: "host", reason: "infra wiring test operator" });
  return ops;
}
const today = () => new Date().toISOString().slice(0, 10);

test("route table: 86 infra routes, catalog-backed, modules wired", async () => {
  const entries = Object.entries(INFRA_ROUTE_PERMISSIONS);
  assert.equal(entries.length, 86); // files 27 (17 + upload 7 + verification 3) + audit 11 + domains 24 + language 24
  for (const [key, permission] of entries) {
    assert.ok(isValidPermission(permission), `${key} -> ${permission}`);
    if (permission.includes(".") && !permission.startsWith("public")) {
      assert.ok(PERMISSION_BY_CODE.has(permission),
        `${permission} exists in the RBAC catalog`);
    }
  }
  await withWired({}, async (_app, base) => {
    const anon = new Client(base);
    const modules = await anon.get("/health/modules?limit=100");
    for (const name of ["files", "audit", "domains", "language"]) {
      assert.equal(modules.data.modules.find((m) => m.name === name)?.wired, true, `${name} wired`);
    }
    assert.equal((await anon.get("/api/v1/files")).status, 401);
    assert.equal((await anon.get("/api/v1/audit/entries")).status, 401);
    assert.equal((await anon.get("/api/v1/domains/slug/check?slug=abc-school")).status, 401);
    assert.equal((await anon.get("/api/v1/language/health")).status, 200);
    // Spoofable identity headers grant nothing.
    const spoof = await anon.get("/api/v1/files", {
      headers: { "x-user-id": "u1", "x-tenant-id": "t1", "x-is-admin": "true" },
    });
    assert.equal(spoof.status, 401);
  });
  await assert.rejects(
    () => createWiredApp({ loadModuleCode: false, persistent: true }),
    /filesDeps\.service/);
});

test("files honest defaults: no storage/scanner/delivery = 503, nothing faked", async () => {
  await withWired({}, async (app, base) => {
    const { owner, member, member2, viewer, tenant } = await makeGroup(base, "infra1");
    const ops = await makeOps(app, base, "infra1_person");

    // Steps 81-85: upload start is context-bound and storage-honest.
    // No context = 422; with a context but no storage adapter the
    // start is 503 and NO record/session is created (never a pending
    // record with nothing behind it). Body spoofs are never read.
    const noContext = await member.client.post("/api/v1/files/uploads", {
      filename: "photo.png", contentType: "image/png", sizeBytes: 1000,
    });
    assert.equal(noContext.status, 422);
    const blocked = await member.client.post("/api/v1/files/uploads", {
      context: "attachment", filename: "photo.png",
      contentType: "image/png", sizeBytes: 1000, visibility: "tenant",
      tenantId: "victim", ownerId: "victim", isAdmin: true,
    });
    assert.equal(blocked.status, 503, JSON.stringify(blocked.json));
    assert.equal(blocked.error.code, "STORAGE_NOT_CONFIGURED");
    assert.equal((await member.client.get("/api/v1/files/uploads")).data.count, 0);
    assert.equal((await member.client.get("/api/v1/files")).data.total, 0);
    const storageStatus = await member.client.get(
      "/api/v1/files/uploads/storage-status");
    assert.equal(storageStatus.data.storage.configured, false);
    const contexts = await member.client.get("/api/v1/files/uploads/contexts");
    assert.ok(contexts.data.contexts.some((c) => c.context === "document"));
    // Viewer is read-only; blocked types rejected by context policy.
    assert.equal((await viewer.client.post("/api/v1/files/uploads", {
      context: "attachment", filename: "a.png",
      contentType: "image/png", sizeBytes: 10,
    })).status, 403);
    assert.equal((await viewer.client.get("/api/v1/files")).status, 200);
    const exe = await member.client.post("/api/v1/files/uploads", {
      context: "document", filename: "evil.exe",
      contentType: "application/octet-stream", sizeBytes: 10,
    });
    assert.equal(exe.status, 422);

    // A host-seeded pending record (legacy drain path): completion
    // without a host byte-transfer port is an honest 503, the scanner
    // callback without a verifier is 503 and never recorded clean,
    // and redeem without byte delivery is 503 before consuming.
    const seeded = app.services.files.initiateUpload({
      tenantId: tenant.id, ownerId: member.accountId,
      filename: "photo.png", contentType: "image/png", sizeBytes: 1000,
    });
    const fileId = seeded.file.id;
    const complete = await member.client.post(`/api/v1/files/${fileId}/complete`,
      { actualSizeBytes: 1000 });
    assert.equal(complete.status, 503);
    assert.equal(complete.error.code, "UPLOAD_TRANSFER_NOT_CONFIGURED");
    const scan = await new Client(base).post("/api/v1/files/scan-callback", {
      tenantId: tenant.id, fileId, scanner: "clamav", result: "clean",
    });
    assert.equal(scan.status, 503);
    assert.equal(scan.error.code, "SCANNER_NOT_CONFIGURED");
    const redeem = await new Client(base).post("/api/v1/files/links/redeem",
      { token: "v1.x.y" });
    assert.equal(redeem.status, 503);
    assert.equal(redeem.error.code, "BYTE_DELIVERY_NOT_CONFIGURED");
    // Verification status for a never-enqueued file: honest 404, and
    // no link can be issued for it (gate + scan pending).
    assert.equal((await member.client.get(
      `/api/v1/files/${fileId}/verification`)).status, 404);
    assert.equal((await member.client.post(
      `/api/v1/files/${fileId}/links`, {})).status, 403);

    // Private file: other member 404 (no leak), tenant owner ok.
    assert.equal((await member2.client.get(`/api/v1/files/${fileId}`)).status, 404);
    assert.equal((await owner.client.get(`/api/v1/files/${fileId}`)).status, 200);

    const quota = await member.client.get("/api/v1/files/quota");
    assert.equal(quota.data.pendingCount, 1);
    assert.equal((await member.client.patch("/api/v1/files/quota",
      { maxFiles: 5 })).status, 403);
    const patched = await owner.client.patch("/api/v1/files/quota", { maxFiles: 500 });
    assert.equal(patched.status, 200);
    assert.equal(patched.data.limits.maxFiles, 500);

    // Scan-state is platform-only and honest about blocked providers.
    assert.equal((await owner.client.get("/api/v1/files/scan-state")).status, 403);
    const state = await ops.client.get("/api/v1/files/scan-state");
    assert.equal(state.data.scannerConfigured, false);
    assert.equal(state.data.verificationScannerConfigured, false);
    assert.equal(state.data.uploadStorage.configured, false);
    assert.equal(state.data.signingSecretSource, "ephemeral-process");

    const aborted = await member.client.post(`/api/v1/files/${fileId}/abort`, {});
    assert.equal(aborted.data.file.status, "expired");
    const deleted = await member.client.delete(`/api/v1/files/${fileId}`);
    assert.equal(deleted.data.deleted, true);
    assert.equal(deleted.data.bytesDeletion, "host_required");
    assert.ok(!JSON.stringify(deleted.data).includes("storageKey"));
  });
});

test("files full flow with host ports: upload -> verification -> link -> redeem -> quarantine", async () => {
  const delivered = [];
  const deletedKeys = [];
  const PNG = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8Xw8AAwMCAO+ip1sAAAAASUVORK5CYII=",
    "base64");
  const { InMemoryStorage } = await import(
    "../../modules/files/upload/index.js");
  const storage = new InMemoryStorage();
  storage.read = async (key) => {
    const o = storage.objects.get(key);
    return o ? Buffer.concat(o.chunks) : null;
  };
  await withWired({
    filesDeps: {
      signingSecret: "test-signing-secret-at-least-32-chars!!",
      storageAdapter: storage,
      verificationScanner: {
        name: "clamav-test",
        scan: async ({ sha256 }) => ({
          verdict: "clean", scanner: "clamav-test",
          scannedSha256: sha256, signatureVerified: true,
        }),
      },
      verifyScannerSignature: async ({ headers }) =>
        headers["x-scanner-sig"] === "good-sig",
      deliverBytes: async (args) => {
        delivered.push(args);
        return { deliveryRef: "host-stream-1" };
      },
      deleteBytes: async (key) => { deletedKeys.push(key); return true; },
    },
  }, async (app, base) => {
    const { owner, member, tenant } = await makeGroup(base, "infra2");
    const other = await makeUser(base, "infra2_other");
    const otherTenant = await makeTenant(other.client, "infra2other");
    const ops = await makeOps(app, base, "infra2_person");

    // Kill-switch: uploads off fails loudly, reads stay.
    await ops.client.post("/api/v1/files/kill-switch",
      { flag: "uploads", value: false, reason: "incident" });
    const ksBlocked = await member.client.post("/api/v1/files/uploads", {
      context: "attachment", filename: "b.png",
      contentType: "image/png", sizeBytes: PNG.length,
    });
    assert.equal(ksBlocked.status, 503);
    assert.equal(ksBlocked.error.code, "MODULE_DISABLED");
    assert.equal((await member.client.get("/api/v1/files")).status, 200);
    await ops.client.post("/api/v1/files/kill-switch",
      { flag: "uploads", value: true });

    const started = await member.client.post("/api/v1/files/uploads", {
      context: "attachment", filename: "photo.png",
      contentType: "image/png", sizeBytes: PNG.length,
      visibility: "tenant",
    });
    assert.equal(started.status, 201, JSON.stringify(started.json));
    const uploadId = started.data.upload.uploadId;
    const fileId = started.data.upload.fileId;
    assert.equal(started.data.upload.state, "uploading");
    assert.ok(!JSON.stringify(started.data).includes("storageKey"));
    // No link before verification clears.
    assert.equal((await member.client.post(
      `/api/v1/files/${fileId}/links`, {})).status, 403);

    const chunk = await member.client.post(
      `/api/v1/files/uploads/${uploadId}/chunks`,
      { chunkBase64: PNG.toString("base64") });
    assert.equal(chunk.status, 200, JSON.stringify(chunk.json));
    assert.equal(chunk.data.upload.progressPercent, 100);
    const completed = await member.client.post(
      `/api/v1/files/uploads/${uploadId}/complete`, {});
    assert.equal(completed.status, 200, JSON.stringify(completed.json));
    assert.equal(completed.data.upload.state,
      "completed_pending_verification");
    // Verification ran on the actual stored bytes and cleared; the
    // verdict was mirrored into the files record.
    assert.equal(completed.data.verification.status, "cleared");
    assert.equal(completed.data.verification.filesScanSync, "clean");
    const fileView = (await member.client.get(`/api/v1/files/${fileId}`)).data.file;
    assert.equal(fileView.status, "available");
    assert.equal(fileView.scanStatus, "clean");
    assert.equal(fileView.downloadable, true);
    // Cross-tenant read is 404 even for that tenant's owner.
    assert.equal((await other.client.get(`/api/v1/files/${fileId}`)).status, 404);
    assert.ok(otherTenant.id !== tenant.id);
    // Verification status + download gate agree.
    const vStatus = await member.client.get(
      `/api/v1/files/${fileId}/verification`);
    assert.equal(vStatus.data.verification.status, "cleared");
    const gate = await member.client.get(
      `/api/v1/files/${fileId}/verification/download-gate?sha256=${fileView.sha256}`);
    assert.equal(gate.status, 200, JSON.stringify(gate.json));
    assert.equal(gate.data.cleared, true);

    const anon = new Client(base);
    const badSig = await anon.post("/api/v1/files/scan-callback", {
      tenantId: tenant.id, fileId, scanner: "clamav", result: "clean",
    }, { headers: { "x-scanner-sig": "forged" } });
    assert.equal(badSig.status, 403);
    assert.equal(badSig.error.code, "SCAN_UNVERIFIED");

    const link = await member.client.post(`/api/v1/files/${fileId}/links`,
      { purpose: "download", maxDownloads: 5 });
    assert.equal(link.status, 201, JSON.stringify(link.json));
    assert.ok(link.data.token.startsWith("v1."));
    assert.equal(link.data.redeemPath, "/api/v1/files/links/redeem");
    assert.ok(!("url" in link.data), "token must not travel in a URL field");

    const redeemed = await anon.post("/api/v1/files/links/redeem",
      { token: link.data.token, purpose: "download" });
    assert.equal(redeemed.status, 200, JSON.stringify(redeemed.json));
    assert.equal(redeemed.data.delivery.deliveryRef, "host-stream-1");
    assert.equal(redeemed.data.downloadsUsed, 1);
    assert.ok(!JSON.stringify(redeemed.data).includes("storageKey"));
    assert.equal(delivered.length, 1);
    assert.match(delivered[0].storageKey, new RegExp(`^${tenant.id}/`));

    // Revoked link dies; a fresh link dies too once quarantined, and
    // a later clean callback cannot launder the infected verdict.
    await member.client.delete(`/api/v1/files/${fileId}/links/${link.data.jti}`);
    assert.equal((await anon.post("/api/v1/files/links/redeem",
      { token: link.data.token })).status, 403);
    const link2 = await member.client.post(`/api/v1/files/${fileId}/links`, {});
    const infected = await anon.post("/api/v1/files/scan-callback", {
      tenantId: tenant.id, fileId, scanner: "clamav", result: "infected",
      detail: "Eicar",
    }, { headers: { "x-scanner-sig": "good-sig" } });
    assert.equal(infected.data.file.status, "quarantined");
    assert.equal((await anon.post("/api/v1/files/links/redeem",
      { token: link2.data.token })).status, 403);
    const launder = await anon.post("/api/v1/files/scan-callback", {
      tenantId: tenant.id, fileId, scanner: "other", result: "clean",
    }, { headers: { "x-scanner-sig": "good-sig" } });
    assert.equal(launder.status, 409);
    assert.equal(launder.error.code, "SCAN_RESULT_TERMINAL");
    assert.equal((await owner.client.get(`/api/v1/files/${fileId}`))
      .data.file.downloadable, false);

    const deleted = await member.client.delete(`/api/v1/files/${fileId}`);
    assert.equal(deleted.data.bytesDeletion, "confirmed");
    assert.equal(deletedKeys.length, 1);
  });
});

test("audit: tenant-bound reads/export, no HTTP append, owner-only hold/retention", async () => {
  await withWired({}, async (app, base) => {
    const { owner, admin, manager, member, tenant } = await makeGroup(base, "infra3");
    const other = await makeUser(base, "infra3_other");
    const otherTenant = await makeTenant(other.client, "infra3other");

    // Host-side appends (the only way entries are created).
    app.services.audit.append({
      tenantId: tenant.id, actorId: owner.accountId, actorType: "user",
      action: "tenant.settings_changed", resourceType: "tenant",
      resourceId: tenant.id, outcome: "success",
      metadata: { contact: "someone@example.com" },
    });
    app.services.audit.append({
      tenantId: otherTenant.id, actorId: other.accountId, actorType: "user",
      action: "tenant.settings_changed", resourceType: "tenant",
      resourceId: otherTenant.id, outcome: "success",
    });

    // Member/viewer cannot read the audit log; manager can, export cannot.
    assert.equal((await member.client.get("/api/v1/audit/entries")).status, 403);
    const entries = await manager.client.get("/api/v1/audit/entries");
    assert.equal(entries.status, 200);
    assert.equal(entries.data.totalMatching, 1);
    assert.ok(!JSON.stringify(entries.data).includes("someone@example.com"),
      "PII redacted before storage");
    assert.equal((await manager.client.post("/api/v1/audit/export", {})).status, 403);
    // Other tenant sees only its own chain.
    const otherEntries = await other.client.get("/api/v1/audit/entries");
    assert.equal(otherEntries.data.totalMatching, 1);
    assert.equal(otherEntries.data.entries[0].tenantId, otherTenant.id);
    // No append route exists.
    assert.equal((await owner.client.post("/api/v1/audit/entries",
      { action: "forged.entry" })).status, 405);

    const head = await owner.client.get("/api/v1/audit/head");
    assert.equal(head.data.seq, 1);
    const verify = await owner.client.get(
      `/api/v1/audit/verify?expectedCount=1&expectedHeadHash=${head.data.hash}`);
    assert.equal(verify.data.valid, true, JSON.stringify(verify.data));
    assert.equal((await owner.client.get("/api/v1/audit/entries/99")).status, 404);
    const exported = await owner.client.post("/api/v1/audit/export",
      { format: "json" });
    assert.equal(exported.status, 200);
    assert.equal(exported.data.count, 1);
    assert.equal(exported.data.truncated, false);
    assert.equal(exported.data.chainVerifiable, true);

    // Legal hold + retention: owner only (admin lacks tenant.data.delete).
    assert.equal((await admin.client.post("/api/v1/audit/legal-hold",
      { reason: "case" })).status, 403);
    const hold = await owner.client.post("/api/v1/audit/legal-hold",
      { reason: "investigation" });
    assert.equal(hold.status, 200);
    const purge = await owner.client.post("/api/v1/audit/retention",
      { reason: "cleanup", retentionDays: 30 });
    assert.equal(purge.status, 409);
    assert.equal(purge.error.code, "LEGAL_HOLD");
    await owner.client.post("/api/v1/audit/legal-hold/release",
      { reason: "done" });
    const dry = await owner.client.post("/api/v1/audit/retention",
      { reason: "cleanup", retentionDays: 30, dryRun: true });
    assert.equal(dry.status, 200);
    assert.equal(dry.data.eligible, 0);
    assert.equal(dry.data.purged, 0);
  });
});

test("domains honest defaults: slug lifecycle, pending_dns, ops gates", async () => {
  await withWired(
    { tenantDeps: { config: { rootDomain: "example.com" } } },
    async (app, base) => {
      const { owner, member, tenant } = await makeGroup(base, "infra4");
      const ops = await makeOps(app, base, "infra4_person");
      const other = await makeUser(base, "infra4_other");
      await makeTenant(other.client, "infra4other");

      // Slug routes are host-bound (steps 41-45): root Host only.
      assert.equal((await member.client.hostReq("GET",
        "/api/v1/domains/slug/check?slug=green-school")).data.status, "available");
      assert.equal((await member.client.hostReq("GET",
        "/api/v1/domains/slug/check?slug=admin")).data.status, "reserved");
      assert.equal((await member.client.hostReq("GET",
        "/api/v1/domains/slug/check?slug=Bad_Slug")).data.status, "invalid");
      const suggestions = await member.client.hostReq("GET",
        "/api/v1/domains/slug/suggestions?base=green");
      assert.ok(suggestions.data.suggestions.length > 0);

      // Member cannot claim; owner can. Body tenantId is rejected
      // outright now (never read), idempotencyKey is required.
      assert.equal((await member.client.hostReq("POST", "/api/v1/domains/slug",
        { body: { slug: "green-school",
          idempotencyKey: "claim-member-green-1" } })).status, 403);
      assert.equal((await owner.client.hostReq("POST", "/api/v1/domains/slug",
        { body: { slug: "green-school", tenantId: "victim",
          idempotencyKey: "claim-owner-green-1" } })).status, 400);
      const claimed = await owner.client.hostReq("POST", "/api/v1/domains/slug",
        { body: { slug: "green-school",
          idempotencyKey: "claim-owner-green-2" } });
      assert.equal(claimed.status, 201, JSON.stringify(claimed.json));
      assert.equal(claimed.data.tenantId, tenant.id);
      assert.equal(claimed.data.fqdn, "green-school.example.com");
      assert.equal(claimed.data.dnsState, "wildcard_dns_unproven");
      assert.equal(claimed.data.servableViaDns, false);
      assert.equal((await other.client.hostReq("POST", "/api/v1/domains/slug",
        { body: { slug: "green-school",
          idempotencyKey: "claim-other-green-1" } })).status, 409);
      const resolved = await member.client.get(
        "/api/v1/domains/resolve?host=green-school.example.com");
      assert.equal(resolved.data.kind, "tenant");
      assert.equal(resolved.data.servable, true);
      assert.equal((await member.client.get(
        "/api/v1/domains/resolve?host=student.example.com")).data.kind, "system");
      assert.equal((await member.client.get(
        "/api/v1/domains/resolve?host=unknown-slug-xyz.example.com")).data.kind, "not_found");

      // Custom domain: pending_dns, TXT shown once, verify honest.
      const added = await owner.client.post("/api/v1/domains/custom",
        { domain: "school.green.example.org" });
      assert.equal(added.status, 201, JSON.stringify(added.json));
      assert.equal(added.data.status, "pending_dns");
      assert.equal(added.data.servable, false);
      assert.ok(added.data.txtRecord.value.startsWith("main-verify="));
      const listed = await owner.client.get("/api/v1/domains/custom");
      assert.equal(listed.data.domains[0].txtRecordValue, null);
      const verified = await owner.client.post(
        "/api/v1/domains/custom/school.green.example.org/verify", {});
      assert.equal(verified.status, 200);
      assert.equal(verified.data.outcome, "dns_resolver_not_configured");
      assert.equal(verified.data.domain.status, "pending_dns");
      assert.equal((await owner.client.post(
        "/api/v1/domains/custom/school.green.example.org/ssl", {})).status, 422);
      // Routing confirmation is ops-only, and still needs verified DNS.
      assert.equal((await owner.client.post(
        "/api/v1/domains/custom/school.green.example.org/routing",
        { evidence: "cname observed" })).status, 403);
      assert.equal((await ops.client.post(
        "/api/v1/domains/custom/school.green.example.org/routing",
        { evidence: "cname observed" })).status, 422);
      const reissued = await owner.client.post(
        "/api/v1/domains/custom/school.green.example.org/reissue", {});
      assert.notEqual(reissued.data.txtRecord.value, added.data.txtRecord.value);
      const removed = await owner.client.delete(
        "/api/v1/domains/custom/school.green.example.org",
        { body: { reason: "changed mind" } });
      assert.equal(removed.data.status, "removed");

      // Rename releases the old slug into the reuse ban.
      const renamed = await owner.client.hostReq("PATCH", "/api/v1/domains/slug",
        { body: { newSlug: "green-college",
          idempotencyKey: "rename-green-college-1" } });
      assert.equal(renamed.data.slug, "green-college");
      assert.equal(renamed.data.previousSlug, "green-school");
      assert.equal((await member.client.get(
        "/api/v1/domains/resolve?host=green-school.example.com")).data.kind, "gone");
      assert.equal((await other.client.hostReq("POST", "/api/v1/domains/slug",
        { body: { slug: "green-school",
          idempotencyKey: "claim-other-green-2" } })).status, 409);

      // Ops: reserved names + slug ban.
      assert.equal((await owner.client.post("/api/v1/domains/reserved",
        { name: "greenbrand", reason: "brand" })).status, 403);
      const reserved = await ops.client.post("/api/v1/domains/reserved",
        { name: "greenbrand", reason: "brand protection" });
      assert.equal(reserved.status, 201);
      // The old domains reserved route forwards into the joint
      // reserved-names list (steps 46-50 merge), so the same name
      // added through the joint route is now a duplicate; owner
      // still cannot use either route.
      assert.equal((await owner.client.post(
        "/api/v1/reserved-names/dynamic",
        { name: "greenbrand", category: "authority", contexts: [],
          reason: "brand protection" })).status, 403);
      const jointDuplicate = await ops.client.post(
        "/api/v1/reserved-names/dynamic",
        { name: "greenbrand", category: "authority", contexts: [],
          reason: "brand protection" });
      assert.equal(jointDuplicate.status, 200);
      assert.equal(jointDuplicate.data.duplicate, true);
      assert.equal((await member.client.hostReq("GET",
        "/api/v1/domains/slug/check?slug=greenbrand")).data.status, "reserved");
      const banned = await ops.client.post("/api/v1/domains/slug/ban",
        { slug: "green-college", reason: "impersonation" });
      assert.equal(banned.status, 200);
      assert.equal((await member.client.get(
        "/api/v1/domains/resolve?host=green-college.example.com")).data.kind, "gone");
      await ops.client.post("/api/v1/domains/slug/ban/lift",
        { slug: "green-college", reason: "appeal accepted" });
      // Release after lift: tenant no longer holds it.
      assert.equal((await owner.client.hostReq("GET", "/api/v1/domains/slug"))
        .data.current, null);
    });
});

test("domains with DNS+SSL providers: verified -> ssl active -> routing -> servable", async () => {
  let txtValue = null;
  await withWired({
    tenantDeps: { config: { rootDomain: "example.com" } },
    domainsDeps: {
      verifyCooldownMs: 0,
      dnsResolver: async () => (txtValue ? [[txtValue]] : []),
      sslProvider: async () => ({
        status: "active",
        expiresAt: new Date(Date.now() + 90 * 86_400_000).toISOString(),
        issuer: "Test CA",
      }),
    },
  }, async (app, base) => {
    const { owner, tenant } = await makeGroup(base, "infra5");
    const ops = await makeOps(app, base, "infra5_person");
    const added = await owner.client.post("/api/v1/domains/custom",
      { domain: "www.green.example.org" });
    txtValue = added.data.txtRecord.value;
    const verified = await owner.client.post(
      "/api/v1/domains/custom/www.green.example.org/verify", {});
    assert.equal(verified.data.outcome, "txt_matched");
    assert.equal(verified.data.domain.status, "verified");
    assert.equal(verified.data.domain.servable, false);
    const ssl = await owner.client.post(
      "/api/v1/domains/custom/www.green.example.org/ssl", {});
    assert.equal(ssl.data.sslStatus, "active");
    assert.equal(ssl.data.servable, false);
    assert.equal(ssl.data.notServableReason, "routing_not_confirmed");
    const routed = await ops.client.post(
      "/api/v1/domains/custom/www.green.example.org/routing",
      { evidence: "CNAME www.green.example.org -> edge.example.com observed" });
    assert.equal(routed.data.servable, true);
    const resolved = await owner.client.get(
      "/api/v1/domains/resolve?host=www.green.example.org");
    assert.equal(resolved.data.kind, "custom_domain");
    assert.equal(resolved.data.servable, true);
    assert.equal(resolved.data.tenantId, tenant.id);
  });
});

test("language: pack import, enrol, SRS, drill, progress, audit relay, kill-switch", async () => {
  await withWired({}, async (app, base) => {
    const { owner, manager, member, viewer, tenant } = await makeGroup(base, "infra6");
    const ops = await makeOps(app, base, "infra6_person");
    const other = await makeUser(base, "infra6_other");
    await makeTenant(other.client, "infra6other");

    const pack = {
      languageCode: "en", source: "infra test pack v1", publish: true,
      vocab: [
        { term: "water", meaningBn: "পানি", cefr: "A1" },
        { term: "tea", meaningBn: "চা", cefr: "A1" },
      ],
      frames: [{
        pattern: "I want {object}.", glossBn: "আমি {object} চাই।", cefr: "A1",
        slots: { object: { options: [
          { value: "water", glossBn: "পানি" }, { value: "tea", glossBn: "চা" },
        ] } },
        transforms: [{
          kind: "question", pattern: "Do I want {object}?",
          instructionBn: "প্রশ্ন করুন",
        }],
      }],
    };
    // Member cannot import (publish gate); owner can.
    assert.equal((await member.client.post("/api/v1/language/packs/import", pack))
      .status, 403);
    const imported = await owner.client.post("/api/v1/language/packs/import", pack);
    assert.equal(imported.status, 201, JSON.stringify(imported.json));
    assert.deepEqual(
      [imported.data.vocabCreated, imported.data.framesCreated], [2, 1]);
    // Member holds resource.create but is not a content admin.
    const memberVocab = await member.client.post("/api/v1/language/vocab", {
      languageCode: "en", term: "book", meaningBn: "বই", cefr: "A1",
      source: "member attempt",
    });
    assert.equal(memberVocab.status, 403);
    assert.equal(memberVocab.error.code, "ADMIN_REQUIRED");
    // Manager (teacher) authors + publishes.
    const draft = await manager.client.post("/api/v1/language/vocab", {
      languageCode: "en", term: "book", meaningBn: "বই", cefr: "A1",
      source: "manager pack",
    });
    assert.equal(draft.status, 201);
    assert.equal(draft.data.status, "draft");
    assert.equal((await viewer.client.get(
      "/api/v1/language/vocab?languageCode=en")).data.total, 2);
    await manager.client.post(`/api/v1/language/vocab/${draft.data.id}/publish`, {});
    assert.equal((await viewer.client.get(
      "/api/v1/language/vocab?languageCode=en")).data.total, 3);
    // Cross-tenant catalogue is empty.
    assert.equal((await other.client.get(
      "/api/v1/language/vocab?languageCode=en")).data.total, 0);

    // Viewer cannot enrol; member can (dedupe = 200).
    assert.equal((await viewer.client.post("/api/v1/language/enrollments",
      { languageCode: "en" })).status, 403);
    const enrolled = await member.client.post("/api/v1/language/enrollments",
      { languageCode: "en", learnerId: "victim", tenantId: "victim" });
    assert.equal(enrolled.status, 201, JSON.stringify(enrolled.json));
    assert.equal(enrolled.data.enrollment.learnerId, member.accountId);
    assert.equal(enrolled.data.enrollment.tenantId, tenant.id);
    assert.equal(enrolled.data.enrollment.sourceLanguageCode, "bn");
    assert.equal((await member.client.post("/api/v1/language/enrollments",
      { languageCode: "en" })).status, 200);

    const added = await member.client.post("/api/v1/language/cards/next",
      { languageCode: "en", today: today(), count: 2 });
    assert.equal(added.data.added, 2);
    const due = await member.client.get(
      `/api/v1/language/cards/due?languageCode=en&today=${today()}`);
    assert.equal(due.data.totalDue, 2);
    const cardId = due.data.items[0].card.id;
    const review = await member.client.post(
      `/api/v1/language/cards/${cardId}/review`,
      { grade: "good", today: today(), clientAttemptId: "infra6-review-1" });
    assert.equal(review.status, 200, JSON.stringify(review.json));
    assert.equal(review.data.correct, true);
    assert.ok(review.data.xpGranted > 0);
    const replay = await member.client.post(
      `/api/v1/language/cards/${cardId}/review`,
      { grade: "good", today: today(), clientAttemptId: "infra6-review-1" });
    assert.equal(replay.data.xpGranted, review.data.xpGranted);
    assert.equal(replay.data.totalXp, review.data.totalXp);

    const frames = await member.client.get(
      "/api/v1/language/frames?languageCode=en");
    const frameId = frames.data.items[0].id;
    const drill = await member.client.post("/api/v1/language/drills",
      { frameId, today: today() });
    assert.equal(drill.status, 201, JSON.stringify(drill.json));
    assert.ok(!("expected" in drill.data), "expected sentence stays server-side");
    const object = drill.data.prompt.slots.object.value;
    const submitted = await member.client.post(
      `/api/v1/language/drills/${drill.data.drillId}/submit`,
      { answer: `I want ${object}.`, today: today() });
    assert.equal(submitted.data.correct, true);

    const progress = await member.client.get(
      `/api/v1/language/progress?languageCode=en&today=${today()}`);
    assert.equal(progress.data.catalogue.publishedVocab, 3);
    assert.equal(progress.data.lifetime.attempts, 2);
    assert.equal(progress.data.cefrContentMastery, null);
    const attempts = await member.client.get("/api/v1/language/attempts");
    assert.equal(attempts.data.total, 2);

    // Language events were relayed into the tenant audit chain.
    const auditEntries = await owner.client.get(
      "/api/v1/audit/entries?actionPrefix=language.&limit=100");
    const actions = auditEntries.data.entries.map((e) => e.action);
    assert.ok(actions.includes("language.pack.import"), actions.join(","));
    assert.ok(actions.includes("language.enrollment.create"), actions.join(","));

    // Kill-switch: reviews off -> mutation 503, reads stay.
    assert.equal((await member.client.post("/api/v1/language/kill-switch",
      { flag: "reviews", value: false, reason: "x" })).status, 403);
    await ops.client.post("/api/v1/language/kill-switch",
      { flag: "reviews", value: false, reason: "incident" });
    const blockedReview = await member.client.post(
      `/api/v1/language/cards/${cardId}/review`,
      { grade: "easy", today: today() });
    assert.equal(blockedReview.status, 503);
    assert.equal(blockedReview.error.code, "MODULE_DISABLED");
    assert.equal((await member.client.get(
      `/api/v1/language/cards/due?languageCode=en&today=${today()}`)).status, 200);
    await ops.client.post("/api/v1/language/kill-switch",
      { flag: "reviews", value: true });

    // Audit append off: language mutation still works, event queued
    // (not dropped) and relayed after appends return.
    await ops.client.post("/api/v1/audit/kill-switch",
      { flag: "append", value: false, reason: "incident" });
    const before = (await owner.client.get(
      "/api/v1/audit/entries?actionPrefix=language.&limit=100"))
      .data.totalMatching;
    const vocab2 = await manager.client.post("/api/v1/language/vocab", {
      languageCode: "en", term: "school", meaningBn: "স্কুল", cefr: "A1",
      source: "manager pack",
    });
    assert.equal(vocab2.status, 201);
    assert.equal((await owner.client.get(
      "/api/v1/audit/entries?actionPrefix=language.&limit=100"))
      .data.totalMatching, before);
    await ops.client.post("/api/v1/audit/kill-switch",
      { flag: "append", value: true });
    await manager.client.post(`/api/v1/language/vocab/${vocab2.data.id}/publish`, {});
    const after = await owner.client.get(
      "/api/v1/audit/entries?actionPrefix=language.&limit=100");
    assert.ok(after.data.totalMatching >= before + 2,
      "queued vocab.create + vocab.published relayed");
  });
});
