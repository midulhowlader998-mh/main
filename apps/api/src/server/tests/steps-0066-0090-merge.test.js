/**
 * Steps 66-90 coordinator merge regression: audit viewer/actorRole +
 * coverage, notifications cursor/read-all/open, mail honest-state
 * routes, context-bound upload sessions (storage-blocked honest 503)
 * and file verification with the download gate + recordScanResult
 * laundering closed. Real HTTP over createWiredApp, in-memory;
 * live PostgreSQL, real mail/push/storage/scanner providers are NOT
 * proven here (blocked, honestly — fakes only where a host port is
 * the documented seam).
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createWiredApp } from "../wiring.js";
import { InMemoryStorage } from "../../modules/files/upload/index.js";

const PW = "correct-horse-9";
const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8Xw8AAwMCAO+ip1sAAAAASUVORK5CYII=",
  "base64");

class Client {
  constructor(base) { this.base = base; this.cookies = new Map(); }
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
    for (const sc of res.headers.getSetCookie()) {
      const [pair] = sc.split(";");
      const eq = pair.indexOf("=");
      const name = pair.slice(0, eq).trim();
      const value = pair.slice(eq + 1).trim();
      if (value === "" || /max-age=0/i.test(sc)) this.cookies.delete(name);
      else this.cookies.set(name, value);
    }
    const json = await res.json().catch(() => null);
    return { status: res.status, json, data: json?.data, error: json?.error };
  }
  get(p, o) { return this.req("GET", p, o); }
  post(p, b = {}, o) { return this.req("POST", p, { body: b, ...o }); }
}

async function makeUser(base, handle) {
  const client = new Client(base);
  const reg = await client.post("/api/v1/auth/register", {
    email: `${handle}@example.com`, handle, displayName: handle,
    password: PW, termsAccepted: true, termsVersion: "v1",
    dateOfBirth: "2000-01-15",
  });
  assert.equal(reg.status, 202, JSON.stringify(reg.json));
  const login = await client.post("/api/v1/auth/login", {
    email: `${handle}@example.com`, password: PW,
  });
  assert.equal(login.status, 200, JSON.stringify(login.json));
  return { client, id: login.data.accountId };
}

async function makeGroup(base, slug) {
  const owner = await makeUser(base, `${slug}_owner`);
  const created = await owner.client.post("/api/v1/tenants", {
    slug, kind: "school", displayName: slug,
    idempotencyKey: `tenant-create-${slug}`,
  });
  assert.equal(created.status, 201, JSON.stringify(created.json));
  const tenant = created.data;
  const out = { owner, tenant };
  for (const [key, role] of [["manager", "manager"], ["member", "member"]]) {
    out[key] = await makeUser(base, `${slug}_${key}`);
    const invited = await owner.client.post(
      `/api/v1/tenants/${tenant.id}/members`,
      { accountId: out[key].id, role });
    assert.equal(invited.status, 202, JSON.stringify(invited.json));
    const accepted = await out[key].client.post(
      `/api/v1/tenants/invites/${invited.data.id}/accept`, {});
    assert.equal(accepted.status, 201, JSON.stringify(accepted.json));
    const ctx = await out[key].client.post(
      "/api/v1/tenants/context", { tenantId: tenant.id });
    assert.equal(ctx.status, 200, JSON.stringify(ctx.json));
  }
  return out;
}

async function withApp(options, fn) {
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

function readableStorage() {
  const storage = new InMemoryStorage();
  storage.read = async (key) => {
    const o = storage.objects.get(key);
    return o ? Buffer.concat(o.chunks) : null;
  };
  return storage;
}

test("steps 66-80 merge: audit coverage/viewer, inbox cursor/read-all/open, mail honest state",
  async () => {
    await withApp({}, async (app, base) => {
      const { owner, manager, member, tenant } =
        await makeGroup(base, "merge6690a");
      const ops = await makeUser(base, "merge6690_person");
      app.services.rbac.bootstrapPlatformSuperAdmin(
        ops.id, { reason: "merge regression bootstrap" });

      // ---- audit (66-70) ----
      await app.services.audit.append({
        tenantId: tenant.id, actorId: owner.id, actorType: "user",
        action: "tenant.created", resourceType: "tenant",
        resourceId: tenant.id, outcome: "success",
        idempotencyKey: "merge-6690-1",
      });
      const entries = await manager.client.get("/api/v1/audit/entries");
      assert.equal(entries.status, 200, JSON.stringify(entries.json));
      assert.ok(entries.data.presentation, "bn/en presentation present");
      assert.equal((await member.client.get("/api/v1/audit/entries")).status, 403);
      assert.equal((await manager.client.post("/api/v1/audit/export", {})).status, 403);
      const coverage = await owner.client.get("/api/v1/audit/coverage");
      assert.equal(coverage.status, 200, JSON.stringify(coverage.json));
      assert.equal(coverage.data.coverage.totalMandatory, 26);
      assert.ok(coverage.data.coverage.missing.length > 0,
        "missing mandatory events are counted, not hidden");
      // No HTTP append route exists.
      assert.ok([404, 405].includes(
        (await owner.client.post("/api/v1/audit/entries", {})).status));
      // Legal hold actorRole: manager denied at the gate, owner works.
      assert.equal((await manager.client.post("/api/v1/audit/legal-hold",
        { reason: "merge hold" })).status, 403);
      assert.equal((await owner.client.post("/api/v1/audit/legal-hold",
        { reason: "merge hold" })).status, 200);
      assert.equal((await owner.client.post(
        "/api/v1/audit/legal-hold/release",
        { reason: "merge release" })).status, 200);
      // Platform kill-switch works with NO tenant context bound.
      const ksOff = await ops.client.post("/api/v1/audit/kill-switch",
        { flag: "append", value: false, reason: "merge incident" });
      assert.equal(ksOff.status, 200, JSON.stringify(ksOff.json));
      const ksOn = await ops.client.post("/api/v1/audit/kill-switch",
        { flag: "append", value: true });
      assert.equal(ksOn.status, 200, JSON.stringify(ksOn.json));

      // ---- notifications (71-75) ----
      // Clear the tenant-invite notification from group setup first.
      await member.client.post("/api/v1/notifications/inbox/read-all", {});
      for (const n of [1, 2]) {
        const enq = await manager.client.post("/api/v1/notifications", {
          userId: member.id, templateId: "welcome",
          vars: { name: "Member" },
          action: { type: "course", id: `c${n}`, path: `/courses/c${n}` },
          idempotencyKey: `merge-6690-n${n}`,
        });
        assert.equal(enq.status, 201, JSON.stringify(enq.json));
      }
      // External/forged action paths are refused by the service.
      const forged = await manager.client.post("/api/v1/notifications", {
        userId: member.id, templateId: "welcome", vars: { name: "M" },
        action: { type: "x", path: "//evil.example/x" },
      });
      assert.equal(forged.status, 400);
      const page1 = await member.client.get(
        "/api/v1/notifications/inbox?limit=1");
      assert.equal(page1.status, 200, JSON.stringify(page1.json));
      assert.equal(page1.data.items.length, 1);
      assert.equal(page1.data.unreadCount, 2);
      assert.ok(page1.data.nextCursor, "cursor for page 2");
      assert.equal(page1.data.push.status, "no_provider");
      const page2 = await member.client.get(
        `/api/v1/notifications/inbox?limit=1&cursor=${
          encodeURIComponent(page1.data.nextCursor)}`);
      assert.equal(page2.data.items.length, 1);
      assert.notEqual(page2.data.items[0].notificationId,
        page1.data.items[0].notificationId);
      assert.equal((await member.client.get(
        "/api/v1/notifications/inbox?limit=0")).status, 400);
      assert.equal((await member.client.get(
        "/api/v1/notifications/inbox?cursor=forged")).status, 400);
      // Open marks read and returns the internal action.
      const target = page1.data.items[0];
      const opened = await member.client.post(
        `/api/v1/notifications/inbox/${target.notificationId}/open`, {});
      assert.equal(opened.status, 200, JSON.stringify(opened.json));
      assert.equal(opened.data.item.action.path, target.action.path);
      assert.equal(opened.data.unreadCount, 1);
      // Read-all is idempotent.
      const readAll = await member.client.post(
        "/api/v1/notifications/inbox/read-all", {});
      assert.equal(readAll.data.marked, 1);
      assert.equal(readAll.data.unreadCount, 0);
      const readAll2 = await member.client.post(
        "/api/v1/notifications/inbox/read-all", {});
      assert.equal(readAll2.data.marked, 0);
      assert.equal(readAll2.data.unreadCount, 0);
      // Process-queue summary carries the suppressed count.
      const pq = await ops.client.post(
        "/api/v1/notifications/process-queue", { limit: 10 });
      assert.equal(pq.status, 200, JSON.stringify(pq.json));
      assert.equal(typeof pq.data.summary.suppressed, "number");

      // ---- mail honest state (76-80) ----
      // Host-enqueue one email with no provider: honestly no_provider.
      await app.services.notifications.enqueue({
        tenantId: tenant.id, userId: member.id, templateId: "otp_code",
        vars: { name: "Member", code: "482913", minutes: 10 }, channels: ["email"],
        destinations: { email: "member@example.com" },
        dedupeKey: "merge-6690-mail-1",
      });
      await app.services.notifications.processQueue({ limit: 100 });
      assert.equal((await member.client.get("/api/v1/mail/status")).status, 403);
      const tenantStatus = await manager.client.get("/api/v1/mail/status");
      assert.equal(tenantStatus.status, 200, JSON.stringify(tenantStatus.json));
      assert.equal(tenantStatus.data.scope, "tenant");
      assert.equal(tenantStatus.data.provider.state, "not_configured");
      assert.equal(tenantStatus.data.summary.byStatus.no_provider, 1);
      assert.equal(tenantStatus.data.summary.byStatus.sent, 0);
      const outbox = await manager.client.get("/api/v1/mail/outbox");
      assert.equal(outbox.status, 200, JSON.stringify(outbox.json));
      assert.equal(outbox.data.total, 1);
      assert.ok(!JSON.stringify(outbox.data).includes("482913"),
        "OTP code never leaves in the outbox view");
      assert.ok(!JSON.stringify(outbox.data).includes("member@example.com"),
        "full recipient address is masked");
      const opsStatus = await ops.client.get("/api/v1/mail/status");
      assert.equal(opsStatus.data.scope, "platform");
      // Requeue without a provider: honest 503, mail stays no_provider.
      const requeue = await ops.client.post(
        "/api/v1/mail/requeue-no-provider", {});
      assert.equal(requeue.status, 503);
      assert.equal(requeue.error.code, "NO_PROVIDER");
      assert.equal((await manager.client.post(
        "/api/v1/mail/requeue-no-provider", {})).status, 403);
      const recover = await ops.client.post("/api/v1/mail/recover-stuck", {});
      assert.equal(recover.status, 200, JSON.stringify(recover.json));
      assert.equal(recover.data.sent, 0);
    });
  });

test("steps 81-90 merge: storage-blocked upload, scanner-blocked verification, gate + laundering",
  async () => {
    // No storage adapter: start is an honest 503 and creates nothing.
    await withApp({}, async (app, base) => {
      const { member } = await makeGroup(base, "merge8190a");
      const blocked = await member.client.post("/api/v1/files/uploads", {
        context: "attachment", filename: "photo.png",
        contentType: "image/png", sizeBytes: PNG.length,
      });
      assert.equal(blocked.status, 503);
      assert.equal(blocked.error.code, "STORAGE_NOT_CONFIGURED");
      assert.equal((await member.client.get(
        "/api/v1/files/uploads")).data.count, 0);
      assert.equal((await member.client.get("/api/v1/files")).data.total, 0);
    });

    // Storage present, NO scanner: verification unavailable, gate shut.
    await withApp({
      filesDeps: {
        signingSecret: "test-signing-secret-at-least-32-chars!!",
        storageAdapter: readableStorage(),
        deliverBytes: async () => ({ deliveryRef: "x" }),
      },
    }, async (app, base) => {
      const { member } = await makeGroup(base, "merge8190b");
      const started = await member.client.post("/api/v1/files/uploads", {
        context: "attachment", filename: "photo.png",
        contentType: "image/png", sizeBytes: PNG.length,
      });
      assert.equal(started.status, 201, JSON.stringify(started.json));
      const { uploadId, fileId } = started.data.upload;
      await member.client.post(`/api/v1/files/uploads/${uploadId}/chunks`,
        { chunkBase64: PNG.toString("base64") });
      const completed = await member.client.post(
        `/api/v1/files/uploads/${uploadId}/complete`, {});
      assert.equal(completed.status, 200, JSON.stringify(completed.json));
      assert.equal(completed.data.verification.status, "unavailable");
      assert.equal(completed.data.verification.reason,
        "scanner_not_configured");
      assert.equal(completed.data.verification.canDownload, false);
      const sha = createHash("sha256").update(PNG).digest("hex");
      assert.equal((await member.client.get(
        `/api/v1/files/${fileId}/verification/download-gate?sha256=${sha}`,
      )).status, 403);
      assert.equal((await member.client.post(
        `/api/v1/files/${fileId}/links`, {})).status, 403);
    });

    // Storage + clean scanner: cleared, link + redeem work; infected
    // verdict then terminal (clean callback cannot launder).
    await withApp({
      filesDeps: {
        signingSecret: "test-signing-secret-at-least-32-chars!!",
        storageAdapter: readableStorage(),
        verificationScanner: {
          name: "clamav-test",
          scan: async ({ sha256 }) => ({
            verdict: "clean", scanner: "clamav-test",
            scannedSha256: sha256, signatureVerified: true,
          }),
        },
        verifyScannerSignature: async ({ headers }) =>
          headers["x-scanner-sig"] === "good-sig",
        deliverBytes: async () => ({ deliveryRef: "host-1" }),
        // Legacy drain path: host confirms bytes + returns them.
        confirmUploadReceived: async () => ({
          actualSizeBytes: PNG.length,
          actualSha256: createHash("sha256").update(PNG).digest("hex"),
          headerBytes: PNG.subarray(0, 16), bytes: PNG,
        }),
      },
    }, async (app, base) => {
      const { member, tenant } = await makeGroup(base, "merge8190c");
      const started = await member.client.post("/api/v1/files/uploads", {
        context: "attachment", filename: "photo.png",
        contentType: "image/png", sizeBytes: PNG.length,
      });
      const { uploadId, fileId } = started.data.upload;
      await member.client.post(`/api/v1/files/uploads/${uploadId}/chunks`,
        { chunkBase64: PNG.toString("base64") });
      const completed = await member.client.post(
        `/api/v1/files/uploads/${uploadId}/complete`, {});
      assert.equal(completed.data.verification.status, "cleared");
      const link = await member.client.post(
        `/api/v1/files/${fileId}/links`, {});
      assert.equal(link.status, 201, JSON.stringify(link.json));
      const anon = new Client(base);
      const redeemed = await anon.post("/api/v1/files/links/redeem",
        { token: link.data.token });
      assert.equal(redeemed.status, 200, JSON.stringify(redeemed.json));
      // Infected verdict quarantines; clean callback cannot launder.
      const infected = await anon.post("/api/v1/files/scan-callback", {
        tenantId: tenant.id, fileId, scanner: "clamav",
        result: "infected",
      }, { headers: { "x-scanner-sig": "good-sig" } });
      assert.equal(infected.data.file.status, "quarantined");
      const launder = await anon.post("/api/v1/files/scan-callback", {
        tenantId: tenant.id, fileId, scanner: "other", result: "clean",
      }, { headers: { "x-scanner-sig": "good-sig" } });
      assert.equal(launder.status, 409);
      assert.equal(launder.error.code, "SCAN_RESULT_TERMINAL");

      // Legacy complete (host-confirmed bytes) also enqueues + clears.
      const seeded = app.services.files.initiateUpload({
        tenantId: tenant.id, ownerId: member.id, filename: "legacy.png",
        contentType: "image/png", sizeBytes: PNG.length,
      });
      const legacy = await member.client.post(
        `/api/v1/files/${seeded.file.id}/complete`, {});
      assert.equal(legacy.status, 200, JSON.stringify(legacy.json));
      assert.equal(legacy.data.verification.status, "cleared");
      assert.equal((await member.client.post(
        `/api/v1/files/${seeded.file.id}/links`, {})).status, 201);
    });

    // Infected scanner verdict: blocked + quarantined, no link.
    await withApp({
      filesDeps: {
        signingSecret: "test-signing-secret-at-least-32-chars!!",
        storageAdapter: readableStorage(),
        verificationScanner: {
          name: "clamav-test",
          scan: async ({ sha256 }) => ({
            verdict: "infected", scanner: "clamav-test",
            scannedSha256: sha256, signatureVerified: true,
          }),
        },
        deliverBytes: async () => ({ deliveryRef: "x" }),
      },
    }, async (app, base) => {
      const { member } = await makeGroup(base, "merge8190d");
      const started = await member.client.post("/api/v1/files/uploads", {
        context: "attachment", filename: "photo.png",
        contentType: "image/png", sizeBytes: PNG.length,
      });
      const { uploadId, fileId } = started.data.upload;
      await member.client.post(`/api/v1/files/uploads/${uploadId}/chunks`,
        { chunkBase64: PNG.toString("base64") });
      const completed = await member.client.post(
        `/api/v1/files/uploads/${uploadId}/complete`, {});
      assert.equal(completed.data.verification.status, "blocked");
      assert.equal(completed.data.verification.reason, "infected");
      const view = (await member.client.get(`/api/v1/files/${fileId}`)).data.file;
      assert.equal(view.status, "quarantined");
      assert.equal(view.downloadable, false);
      assert.equal((await member.client.post(
        `/api/v1/files/${fileId}/links`, {})).status, 403);
      // Terminal block cannot be revalidated away.
      assert.equal((await member.client.post(
        `/api/v1/files/${fileId}/verification/revalidate`, {})).status, 409);
    });
  });
