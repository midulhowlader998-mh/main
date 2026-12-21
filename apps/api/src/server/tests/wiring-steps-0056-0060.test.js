/**
 * Steps 56-60 avatar wiring tests. Providers are the avatars module's
 * test doubles (structurally valid containers, not real decoding /
 * storage / scanning) — they prove the wiring logic only. With no
 * providers injected, which is the live reality today, uploads must
 * answer blocked_* with 503 and publish nothing.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  AVATAR_BODY_LIMIT_BYTES, AVATAR_ROUTE_PERMISSIONS,
  createAvatarWiring, pickAvatarVariantUrl,
} from "../wiring-steps-0056-0060.js";
import {
  FakeStorage, cleanScanner, fakeProcessor, png,
} from "../../modules/avatars/tests/helpers.ts";

const b64 = (bytes) => Buffer.from(bytes).toString("base64");
const photo = (w = 200, h = 200) => b64(png(w, h));
let seq = 0;
const key = () => `wiring-key-${++seq}`;
const BASE = "https://cdn.example.com/avatars";

function fullWiring(extra = {}) {
  return createAvatarWiring({
    storage: new FakeStorage(), processor: fakeProcessor,
    scanner: cleanScanner, publicBaseUrl: BASE, ...extra,
  });
}
const route = (wiring, method, path) =>
  wiring.routes.find((r) => r.method === method && r.path === path);
const post = (wiring, ctx) =>
  route(wiring, "POST", "/api/v1/profile/avatar").handler(ctx);
const upload = (wiring, accountId = "acct-1", body = {}) =>
  post(wiring, { accountId, params: {}, headers: {},
                 body: { imageBase64: photo(), idempotencyKey: key(),
                         ...body } });

async function expectHttpError(promise, status, code) {
  try {
    await promise;
  } catch (err) {
    assert.equal(err.status, status, `expected HTTP ${status}`);
    assert.equal(err.code, code);
    assert.equal(typeof err.messageBn, "string");
    assert.ok(err.messageBn.length > 0);
    return err;
  }
  assert.fail(`expected ${status} ${code}`);
}

test("routes: exactly the four design routes with their gates", () => {
  const { routes } = createAvatarWiring();
  assert.equal(routes.length, 4);
  for (const r of routes) {
    assert.equal(r.permission,
                 AVATAR_ROUTE_PERMISSIONS[`${r.method} ${r.path}`]);
    assert.equal(typeof r.handler, "function");
  }
  assert.deepEqual(routes.map((r) => `${r.method} ${r.path}`).sort(), [
    "DELETE /api/v1/profile/avatar",
    "GET /api/v1/accounts/:id/avatar",
    "GET /api/v1/profile/avatar",
    "POST /api/v1/profile/avatar",
  ]);
});

test("no providers: honest blocked_scan_pending 503, nothing published", async () => {
  const wiring = createAvatarWiring();
  const res = await upload(wiring);
  assert.equal(res.status, 503);
  assert.equal(res.body.status, "blocked_scan_pending");
  assert.equal(res.body.published, false);
  assert.equal(res.body.avatar, null);
  assert.equal(res.body.avatarUrl, null);
  assert.equal(res.body.avatarUrlSync.synced, false);
  assert.ok(res.body.messageBn.length > 0);
  assert.ok(res.body.messageEn.length > 0);
  assert.equal(await wiring.avatarPort.avatarFor("acct-1"), null);
  const status = wiring.status();
  assert.equal(status.providersReady, false);
  assert.deepEqual(status.blockedReasons, [
    "blocked_scan_pending", "blocked_processor_unconfigured",
    "blocked_storage_unconfigured",
  ]);
  assert.equal(status.storeMode, "memory-reference-not-persistent");
});

test("each missing provider blocks in turn, never fake-publishes", async () => {
  const scannerOnly = createAvatarWiring({ scanner: cleanScanner });
  const r1 = await upload(scannerOnly);
  assert.equal(r1.status, 503);
  assert.equal(r1.body.status, "blocked_processor_unconfigured");

  const noStorage = createAvatarWiring(
    { scanner: cleanScanner, processor: fakeProcessor });
  const r2 = await upload(noStorage);
  assert.equal(r2.status, 503);
  assert.equal(r2.body.status, "blocked_storage_unconfigured");
  assert.equal(r2.body.published, false);
});

test("all providers: publish, variant URLs, avatarUrl port binds 256", async () => {
  const wiring = fullWiring();
  const res = await upload(wiring);
  assert.equal(res.status, 201);
  assert.equal(res.body.published, true);
  assert.equal(res.body.scanStatus, "clean");
  assert.deepEqual(res.body.avatar.variants.map((v) => v.size),
                   [96, 256, 512]);
  assert.equal(res.body.avatarUrl,
               `${BASE}/${res.body.assetId}/256`);
  assert.equal(wiring.avatarUrlFor("acct-1"), res.body.avatarUrl);
  assert.deepEqual(await wiring.avatarPort.avatarFor("acct-1"),
                   { url: res.body.avatarUrl });
  assert.ok(!JSON.stringify(res.body).includes("storageKey"));
  // Storage keys look like avatars/<assetId>/256.png; public URLs
  // (.../avatars/<assetId>/256) carry no file extension.
  assert.ok(!/avatars\/[^"]+\.(png|jpg|webp)/.test(JSON.stringify(res.body)));
  assert.equal(wiring.status().providersReady, true);
  assert.deepEqual(wiring.status().blockedReasons, []);
});

test("blocked/failed attempts keep the previous photo current", async () => {
  const storage = new FakeStorage();
  const infected = { async scan() {
    return { verdict: "infected", scannerName: "test-scanner",
             signatureVerified: true };
  } };
  let scanner = cleanScanner;
  const wiring = createAvatarWiring({
    storage, processor: fakeProcessor,
    scanner: { scan: (...a) => scanner.scan(...a) },
    publicBaseUrl: BASE,
  });
  const first = await upload(wiring);
  assert.equal(first.status, 201);

  scanner = infected;
  const rejected = await post(wiring, { accountId: "acct-1", params: {},
    headers: {}, body: { imageBase64: photo(220, 220),
                         idempotencyKey: key() } });
  assert.equal(rejected.status, 422);
  assert.equal(rejected.body.status, "rejected_infected");
  assert.equal(rejected.body.avatar.assetId, first.body.assetId);
  assert.equal(rejected.body.avatarUrl, first.body.avatarUrl);

  scanner = cleanScanner;
  storage.failPutAt = 3; // first publish used puts 0-2
  const failed = await post(wiring, { accountId: "acct-1", params: {},
    headers: {}, body: { imageBase64: photo(240, 240),
                         idempotencyKey: key() } });
  assert.equal(failed.status, 502);
  assert.equal(failed.body.status, "failed_storage");
  assert.equal(wiring.avatarUrlFor("acct-1"), first.body.avatarUrl);
});

test("actor only from session; body owner/url fields rejected 422", async () => {
  const wiring = fullWiring();
  for (const field of ["accountId", "ownerId", "status", "avatarUrl",
                       "storageKey"]) {
    await expectHttpError(
      upload(wiring, "acct-1", { [field]: "victim" }),
      422, "VALIDATION_ERROR");
  }
  assert.equal(wiring.avatarUrlFor("acct-1"), null);
  assert.equal(wiring.avatarUrlFor("victim"), null);
});

test("unauthenticated profile routes answer 401 HttpError, not 500", async () => {
  const wiring = fullWiring();
  await expectHttpError(
    post(wiring, { params: {}, headers: {},
                   body: { imageBase64: photo(), idempotencyKey: key() } }),
    401, "AVATAR_ACCESS_DENIED");
  await expectHttpError(
    route(wiring, "DELETE", "/api/v1/profile/avatar")
      .handler({ params: {}, headers: {} }),
    401, "AVATAR_ACCESS_DENIED");
  await expectHttpError(
    route(wiring, "GET", "/api/v1/profile/avatar")
      .handler({ params: {}, headers: {} }),
    401, "AVATAR_ACCESS_DENIED");
});

test("Idempotency-Key header: replay, conflict, header/body mismatch", async () => {
  const wiring = fullWiring();
  const k = key();
  const first = await post(wiring, { accountId: "acct-1", params: {},
    headers: { "idempotency-key": k }, body: { imageBase64: photo() } });
  assert.equal(first.status, 201);
  const replay = await post(wiring, { accountId: "acct-1", params: {},
    headers: { "idempotency-key": k }, body: { imageBase64: photo() } });
  assert.equal(replay.status, 200);
  assert.equal(replay.body.replayed, true);
  assert.equal(replay.body.assetId, first.body.assetId);
  await expectHttpError(
    post(wiring, { accountId: "acct-1", params: {},
      headers: { "idempotency-key": k },
      body: { imageBase64: photo(201, 200) } }),
    409, "IDEMPOTENCY_CONFLICT");
  await expectHttpError(
    post(wiring, { accountId: "acct-1", params: {},
      headers: { "idempotency-key": key() },
      body: { imageBase64: photo(), idempotencyKey: key() } }),
    422, "VALIDATION_ERROR");
  // Another account with the same key gets its own asset, no replay leak.
  const other = await post(wiring, { accountId: "acct-2", params: {},
    headers: { "idempotency-key": k }, body: { imageBase64: photo() } });
  assert.equal(other.status, 201);
  assert.notEqual(other.body.assetId, first.body.assetId);
});

test("body size cap fires before decode and consumes no rate attempt", async () => {
  const wiring = fullWiring();
  const rawBody = "x".repeat(AVATAR_BODY_LIMIT_BYTES + 1);
  await expectHttpError(
    post(wiring, { accountId: "acct-1", params: {}, headers: {},
                   rawBody, body: { imageBase64: photo(),
                                    idempotencyKey: key() } }),
    413, "PAYLOAD_TOO_LARGE");
  assert.equal(
    wiring.service.store().attemptCount("acct-1", Date.now(), 3_600_000), 0);
  assert.equal(wiring.bodyLimitBytes, AVATAR_BODY_LIMIT_BYTES);
  assert.ok(AVATAR_BODY_LIMIT_BYTES > 1_000_000,
            "coordinator must raise the app default body limit");
});

test("invalid image and declared-type mismatch are 422, nothing stored", async () => {
  const storage = new FakeStorage();
  const wiring = createAvatarWiring({
    storage, processor: fakeProcessor, scanner: cleanScanner,
    publicBaseUrl: BASE,
  });
  await expectHttpError(
    upload(wiring, "acct-1",
           { imageBase64: b64(new TextEncoder().encode("not an image")) }),
    422, "IMAGE_FORMAT_UNSUPPORTED");
  await expectHttpError(
    upload(wiring, "acct-1", { contentType: "image/jpeg" }),
    422, "IMAGE_TYPE_MISMATCH");
  assert.equal(storage.map.size, 0);
  assert.equal(wiring.avatarUrlFor("acct-1"), null);
});

test("delete returns to initials; second delete is honest deleted:false", async () => {
  const synced = [];
  const wiring = fullWiring({
    displayNameFor: () => "মিদুল হাওলাদার",
    syncAvatarUrl: async (accountId, url) => { synced.push([accountId, url]); },
  });
  const published = await upload(wiring);
  assert.equal(published.body.avatarUrlSync.synced, true);
  const del = route(wiring, "DELETE", "/api/v1/profile/avatar");
  const deleted = await del.handler(
    { accountId: "acct-1", params: {}, headers: {} });
  assert.equal(deleted.status, 200);
  assert.equal(deleted.body.deleted, true);
  assert.equal(deleted.body.avatarUrl, null);
  assert.equal(deleted.body.avatarUrlSync.synced, true);
  assert.equal(await wiring.avatarPort.avatarFor("acct-1"), null);
  assert.deepEqual(synced, [["acct-1", published.body.avatarUrl],
                            ["acct-1", null]]);
  const again = await del.handler(
    { accountId: "acct-1", params: {}, headers: {} });
  assert.equal(again.body.deleted, false);
  const view = await route(wiring, "GET", "/api/v1/profile/avatar")
    .handler({ accountId: "acct-1", params: {}, headers: {} });
  assert.equal(view.body.avatar, null);
  assert.equal(view.body.initials, "মিহা");
});

test("public avatar read: published visible, unknown empty, bad id 404", async () => {
  const wiring = fullWiring();
  await upload(wiring);
  const pub = route(wiring, "GET", "/api/v1/accounts/:id/avatar");
  const seen = await pub.handler({ params: { id: "acct-1" }, headers: {} });
  assert.equal(seen.status, 200);
  assert.ok(seen.body.avatarUrl.startsWith(`${BASE}/`));
  const unknown = await pub.handler({ params: { id: "nobody" }, headers: {} });
  assert.equal(unknown.status, 200);
  assert.equal(unknown.body.avatar, null);
  assert.equal(unknown.body.avatarUrl, null);
  await expectHttpError(
    pub.handler({ params: { id: "" }, headers: {} }), 404, "NOT_FOUND");
});

test("GET profile policy tells the same truth as the server", async () => {
  const wiring = createAvatarWiring();
  const view = await route(wiring, "GET", "/api/v1/profile/avatar")
    .handler({ accountId: "acct-1", params: {}, headers: {} });
  assert.equal(view.status, 200);
  assert.equal(view.body.policy.accept, "image/jpeg,image/png,image/webp");
  assert.equal(view.body.policy.maxBytes, 5 * 1024 * 1024);
  assert.equal(view.body.policy.storageConfigured, false);
  assert.equal(view.body.policy.processorConfigured, false);
  assert.equal(view.body.policy.scannerConfigured, false);
  assert.equal(view.body.policy.requireScanClean, true);
});

test("no publicBaseUrl: publish has null URLs, sync never guesses", async () => {
  let syncCalls = 0;
  const wiring = createAvatarWiring({
    storage: new FakeStorage(), processor: fakeProcessor,
    scanner: cleanScanner,
    syncAvatarUrl: async () => { syncCalls++; },
  });
  const res = await upload(wiring);
  assert.equal(res.status, 201);
  assert.equal(res.body.published, true);
  assert.ok(res.body.avatar.variants.every((v) => v.url === null));
  assert.equal(res.body.avatarUrl, null);
  assert.equal(res.body.avatarUrlSync.synced, false);
  assert.equal(res.body.avatarUrlSync.reason,
               "public_base_url_unconfigured");
  assert.equal(syncCalls, 0);
  assert.equal(await wiring.avatarPort.avatarFor("acct-1"), null);
});

test("sync failure is reported, photo truth and port still stand", async () => {
  const wiring = fullWiring({
    syncAvatarUrl: async () => { throw new Error("identity down"); },
  });
  const res = await upload(wiring);
  assert.equal(res.status, 201);
  assert.equal(res.body.published, true);
  assert.deepEqual(res.body.avatarUrlSync,
                   { synced: false, reason: "sync_failed" });
  assert.deepEqual(await wiring.avatarPort.avatarFor("acct-1"),
                   { url: res.body.avatarUrl });
});

test("malformed providers and identity-hostile base fail at construction", () => {
  assert.throws(() => createAvatarWiring({ storage: {} }), TypeError);
  assert.throws(() => createAvatarWiring({ storage: { put() {} } }),
                TypeError);
  assert.throws(() => createAvatarWiring({ processor: { process: "x" } }),
                TypeError);
  assert.throws(() => createAvatarWiring({ scanner: 42 }), TypeError);
  for (const bad of ["http://cdn.example.com/avatars",
                     "https://localhost/avatars",
                     "https://127.0.0.1/avatars",
                     "https://user:pass@cdn.example.com/avatars",
                     "https://cdn.example.com/avatars?x=1",
                     "https://cdn.example.com/avatars#frag"]) {
    assert.throws(() => createAvatarWiring({ publicBaseUrl: bad }),
                  TypeError, bad);
  }
  assert.throws(() => createAvatarWiring({ preferredVariantSize: 128 }),
                TypeError);
});

test("explicit scan waiver publishes but scanStatus stays pending", async () => {
  const wiring = createAvatarWiring({
    storage: new FakeStorage(), processor: fakeProcessor,
    publicBaseUrl: BASE, requireScanClean: false,
  });
  const res = await upload(wiring);
  assert.equal(res.status, 201);
  assert.equal(res.body.published, true);
  assert.equal(res.body.scanStatus, "pending"); // never reported clean
  assert.equal(wiring.status().requireScanClean, false);
  // Anything but the literal false keeps the requirement.
  assert.equal(createAvatarWiring({ requireScanClean: "no" })
    .status().requireScanClean, true);
});

test("avatarPort: bad id is null, preferred size is honoured", async () => {
  const wiring = fullWiring({ preferredVariantSize: 512 });
  assert.equal(await wiring.avatarPort.avatarFor(""), null);
  assert.equal(await wiring.avatarPort.avatarFor(null), null);
  const res = await upload(wiring);
  assert.ok(res.body.avatarUrl.endsWith("/512"));
  assert.equal(pickAvatarVariantUrl(null), null);
  assert.equal(pickAvatarVariantUrl({ variants: [
    { size: 96, url: "http://insecure.example.com/a/96" },
  ] }), null);
});

test("displayNameFor failure keeps reads up with initials null", async () => {
  const wiring = createAvatarWiring({
    displayNameFor: async () => { throw new Error("identity down"); },
  });
  const view = await route(wiring, "GET", "/api/v1/profile/avatar")
    .handler({ accountId: "acct-1", params: {}, headers: {} });
  assert.equal(view.status, 200);
  assert.equal(view.body.initials, null);
  assert.equal(view.body.avatar, null);
});
