/**
 * Steps 86-90 file-verification wiring: session actor is truth,
 * cross-tenant/private answers 404, no scanner => unavailable and
 * the download gate answers 403 (fail-closed), cleared only via a
 * named host-verified scanner verdict bound to the current hash.
 * Real FileVerificationService behind the handlers (no fake
 * success). Mounting in infra-wiring/wiring, the real AV scanner
 * and live PostgreSQL are the coordinator's steps and are NOT
 * claimed here.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { sha256Hex } from "../../modules/files/verification/index.js";
import {
  createFileVerificationWiring, sanitizeVerificationBody,
  verificationWiringHttpError, VERIFICATION_ROUTE_PERMISSIONS,
} from "../wiring-steps-0086-0090.js";

const enc = (s) => new TextEncoder().encode(s);
const PNG = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
  0, 0, 0, 13, ...enc("IHDR"), 0, 0, 0, 1, 0, 0, 0, 1, 8, 6, 0, 0, 0, 0, 0, 0, 0,
  0, 0, 0, 0, ...enc("IEND"), 0xae, 0x42, 0x60, 0x82]);
const PNG_SHA = sha256Hex(PNG);
const cleanScanner = { scan: async ({ sha256 }) =>
  ({ verdict: "clean", scanner: "test-av", scannedSha256: sha256,
     signatureVerified: true, detail: "threat-name-must-not-leak" }) };

function setup(deps = {}) {
  let clock = Date.parse("2026-12-21T00:00:00Z");
  let seq = 0;
  const wiring = createFileVerificationWiring({
    now: () => clock, idGen: () => `job-${++seq}`, ...deps,
  });
  const route = (method, path) => {
    const found = wiring.routes.find(
      (r) => r.method === method && r.path === path);
    assert.ok(found, `route ${method} ${path} exists`);
    return found;
  };
  const call = (method, path, ctx) => route(method, path).handler(
    { params: { id: "f1" }, query: {}, body: {}, ...ctx });
  const owner = { accountId: "u1", tenantId: "t1" };
  const enqueue = (over = {}) => wiring.enqueueUpload({
    tenantId: "t1", ownerId: "u1", fileId: "f1", filename: "a.png",
    declaredExtension: "png", bytes: PNG, ...over,
  });
  return { wiring, route, call, owner, enqueue,
    advance: (ms) => { clock += ms; } };
}
const STATUS = "/api/v1/files/:id/verification";
const REVALIDATE = "/api/v1/files/:id/verification/revalidate";
const GATE = "/api/v1/files/:id/verification/download-gate";

test("route table: 3 unique routes, exact permissions, boot guards", () => {
  const { wiring } = setup();
  assert.equal(wiring.routes.length, 3);
  assert.deepEqual(
    wiring.routes.map((r) => [r.method, r.path, r.permission]),
    [
      ["GET", STATUS, "tenant.resource.read"],
      ["POST", REVALIDATE, "tenant.resource.update"],
      ["GET", GATE, "tenant.resource.read"],
    ]);
  assert.deepEqual({ ...VERIFICATION_ROUTE_PERMISSIONS }, {
    [`GET ${STATUS}`]: "tenant.resource.read",
    [`POST ${REVALIDATE}`]: "tenant.resource.update",
    [`GET ${GATE}`]: "tenant.resource.read",
  });
  assert.ok(wiring.routes.every((r) => typeof r.handler === "function"));
  assert.equal(wiring.scannerConfigured, false);
  assert.equal(setup({ scanner: cleanScanner }).wiring.scannerConfigured, true);
  // Half-configured host fails at boot, never silently degrades.
  assert.throws(() => createFileVerificationWiring({ scanner: {} }), TypeError);
  assert.throws(() => createFileVerificationWiring({ service: {} }), TypeError);
  assert.throws(
    () => createFileVerificationWiring({ service: wiring.service, scanner: {} }),
    TypeError);
});

test("no scanner: queued -> unavailable, gate route + helper 403", async () => {
  const { wiring, call, owner, enqueue } = setup();
  const enq = enqueue();
  assert.equal(enq.verification.status, "queued");
  assert.equal(enq.verification.canDownload, false);
  // Gate while queued: 403, not a fake pass.
  await assert.rejects(
    call("GET", GATE, { ...owner, query: { sha256: PNG_SHA } }),
    (err) => err.status === 403 && err.code === "FILE_NOT_VERIFIED" &&
      err.details.status === "queued");
  assert.equal(await wiring.processPending(), 1);
  const res = await call("GET", STATUS, owner);
  assert.equal(res.status, 200);
  assert.equal(res.body.verification.status, "unavailable");
  assert.equal(res.body.verification.reason, "scanner_not_configured");
  assert.equal(res.body.verification.canDownload, false);
  assert.equal(res.body.verification.canRevalidate, true);
  assert.match(res.body.verification.messages.bn, /আটকানো/);
  assert.match(res.body.verification.messages.en, /blocked/);
  // Scanner absent => download stays blocked on both gate forms.
  await assert.rejects(
    call("GET", GATE, { ...owner, query: { sha256: PNG_SHA } }),
    (err) => err.status === 403 && err.code === "FILE_NOT_VERIFIED" &&
      err.details.status === "unavailable");
  assert.throws(
    () => wiring.assertDownloadAllowed({
      tenantId: "t1", actorId: "u1", fileId: "f1", currentSha256: PNG_SHA }),
    (err) => err.status === 403 && err.code === "FILE_NOT_VERIFIED");
  await assert.rejects(
    wiring.assertDownloadAllowedForCtx(owner, "f1",
      { currentSha256: PNG_SHA }),
    (err) => err.status === 403);
});

test("clean scanner: cleared, gate passes, no scanner detail leaks", async () => {
  const { wiring, call, owner, enqueue } = setup({ scanner: cleanScanner });
  enqueue();
  assert.equal(await wiring.processPending(), 1);
  const res = await call("GET", STATUS, { ...owner, query: { locale: "en" } });
  assert.equal(res.body.verification.status, "cleared");
  assert.equal(res.body.verification.canDownload, true);
  const json = JSON.stringify(res.body);
  for (const leak of ["threat-name-must-not-leak", "test-av", "storageKey",
    "scanDetail", '"scanner"', '"bytes"'])
    assert.ok(!json.includes(leak), `no leak of ${leak}`);
  const gate = await call("GET", GATE,
    { ...owner, query: { sha256: PNG_SHA } });
  assert.equal(gate.status, 200);
  assert.deepEqual(gate.body, { fileId: "f1", sha256: PNG_SHA, cleared: true });
  assert.deepEqual(
    wiring.assertDownloadAllowed({ tenantId: "t1", actorId: "u1",
      fileId: "f1", currentSha256: PNG_SHA }),
    { fileId: "f1", sha256: PNG_SHA, cleared: true });
  assert.deepEqual(
    await wiring.assertDownloadAllowedForCtx(owner, "f1",
      { currentSha256: PNG_SHA }),
    { fileId: "f1", sha256: PNG_SHA, cleared: true });
});

test("session actor is truth: spoofs ignored, cross-tenant 404", async () => {
  const { wiring, call, owner, enqueue } = setup({ scanner: cleanScanner });
  enqueue();
  await wiring.processPending();
  // Other tenant: same 404 as missing, on status, gate and helper —
  // even with body/query claiming to be the owner/admin.
  const stranger = { accountId: "u9", tenantId: "t2",
    body: { actorId: "u1", tenantId: "t1", ownerId: "u1", isAdmin: true,
      role: "ops" },
    query: { actorId: "u1", tenantId: "t1", sha256: PNG_SHA } };
  await assert.rejects(call("GET", STATUS, stranger),
    (err) => err.status === 404 && err.code === "FILE_NOT_FOUND");
  await assert.rejects(call("GET", GATE, stranger),
    (err) => err.status === 404);
  await assert.rejects(call("POST", REVALIDATE, stranger),
    (err) => err.status === 404);
  assert.throws(
    () => wiring.assertDownloadAllowed({ tenantId: "t2", actorId: "u1",
      fileId: "f1", currentSha256: PNG_SHA }),
    (err) => err.status === 404);
  // Private non-owner in the same tenant: also 404, no existence leak.
  const peer = { accountId: "u2", tenantId: "t1",
    query: { sha256: PNG_SHA } };
  await assert.rejects(call("GET", STATUS, peer),
    (err) => err.status === 404);
  await assert.rejects(call("GET", GATE, peer),
    (err) => err.status === 404);
  // Missing file for the owner looks identical.
  await assert.rejects(
    call("GET", STATUS, { ...owner, params: { id: "nope" } }),
    (err) => err.status === 404 && err.code === "FILE_NOT_FOUND");
  // No session / no bound tenant: 401 before anything else.
  await assert.rejects(call("GET", STATUS, {}),
    (err) => err.status === 401 && err.code === "UNAUTHENTICATED");
  await assert.rejects(call("GET", STATUS, { accountId: "u1" }),
    (err) => err.status === 401);
  await assert.rejects(call("GET", STATUS, { tenantId: "t1" }),
    (err) => err.status === 401);
  // Bad locale is an honest 400.
  await assert.rejects(
    call("GET", STATUS, { ...owner, query: { locale: "fr" } }),
    (err) => err.status === 400 && err.code === "INVALID_QUERY");
});

test("gate hash binding: missing/malformed refused, changed bytes 403", async () => {
  const { wiring, call, owner, enqueue } = setup({ scanner: cleanScanner });
  enqueue();
  await wiring.processPending();
  // Route: sha256 is required and must be 64 hex.
  for (const query of [{}, { sha256: "abc" }, { sha256: PNG_SHA.toUpperCase() }])
    await assert.rejects(call("GET", GATE, { ...owner, query }),
      (err) => err.status === 400 && err.code === "INVALID_QUERY");
  // Helper: missing/malformed current hash fails closed with 403.
  for (const currentSha256 of [undefined, null, "abc"])
    assert.throws(
      () => wiring.assertDownloadAllowed({ tenantId: "t1", actorId: "u1",
        fileId: "f1", currentSha256 }),
      (err) => err.status === 403 && err.code === "FILE_NOT_VERIFIED" &&
        err.details.reason === "current_hash_required");
  assert.throws(
    () => wiring.assertDownloadAllowed({ fileId: "f1",
      currentSha256: PNG_SHA }),
    (err) => err.status === 403 &&
      err.details.reason === "gate_input_missing");
  // Client-supplied wrong sha on the route: 403 only, the cleared
  // record is NOT destroyed (steps 66-90 wiring QA P2-1).
  const otherSha = sha256Hex(enc("different bytes"));
  await assert.rejects(
    call("GET", GATE, { ...owner, query: { sha256: otherSha } }),
    (err) => err.status === 403 && err.details.status === "cleared" &&
      err.details.reason === "hash_mismatch");
  let res = await call("GET", STATUS, owner);
  assert.equal(res.body.verification.status, "cleared");
  assert.equal(res.body.verification.canDownload, true);
  // Host-observed changed bytes (helper, server-record hash): old
  // clearance is void and the record is marked content_changed.
  assert.throws(
    () => wiring.assertDownloadAllowed({ tenantId: "t1", actorId: "u1",
      fileId: "f1", currentSha256: otherSha }),
    (err) => err.status === 403 && err.details.status === "unavailable" &&
      err.details.reason === "content_changed");
  res = await call("GET", STATUS, owner);
  assert.equal(res.body.verification.status, "unavailable");
  assert.equal(res.body.verification.canDownload, false);
});

test("revalidate: owner-only, scanner arrives -> cleared; terminal 409", async () => {
  const { wiring, call, owner, enqueue, advance } = setup();
  enqueue();
  await wiring.processPending(); // unavailable: no scanner
  // Tenant-visible peer may see status but cannot revalidate.
  const peer = { accountId: "u2", tenantId: "t1" };
  enqueue({ fileId: "f2", visibility: "tenant" });
  await wiring.processPending();
  await assert.rejects(
    call("POST", REVALIDATE, { ...peer, params: { id: "f2" } }),
    (err) => err.status === 403 && err.code === "FILE_FORBIDDEN");
  // Owner revalidates: 202, back to queued; immediate repeat dedupes.
  const again = await call("POST", REVALIDATE, owner);
  assert.equal(again.status, 202);
  assert.equal(again.body.deduplicated, false);
  assert.equal(again.body.verification.status, "queued");
  const dup = await call("POST", REVALIDATE, owner);
  assert.equal(dup.status, 200);
  assert.equal(dup.body.deduplicated, true);
  // Scanner configured later: processing now clears for real.
  wiring.service.setScanner(cleanScanner);
  await wiring.processPending();
  const res = await call("GET", STATUS, owner);
  assert.equal(res.body.verification.status, "cleared");
  // Cleared refuses revalidation; terminal blocked refuses too
  // (no verdict laundering by asking again).
  await assert.rejects(call("POST", REVALIDATE, owner),
    (err) => err.status === 409 && err.code === "REVALIDATION_NOT_ALLOWED");
  enqueue({ fileId: "f3", filename: "evil.png",
    bytes: enc("MZ....<script>1</script>") });
  await wiring.processPending();
  const blocked = await call("GET", STATUS,
    { ...owner, params: { id: "f3" } });
  assert.equal(blocked.body.verification.status, "blocked");
  assert.equal(blocked.body.verification.canDownload, false);
  await assert.rejects(
    call("POST", REVALIDATE, { ...owner, params: { id: "f3" } }),
    (err) => err.status === 409 && err.code === "REVALIDATION_NOT_ALLOWED");
  await assert.rejects(
    call("GET", GATE, { ...owner, params: { id: "f3" },
      query: { sha256: sha256Hex(enc("MZ....<script>1</script>")) } }),
    (err) => err.status === 403 && err.details.status === "blocked");
  advance(61_000); // cooldown plumbing stays the module's; no throw here
});

test("admin + membership deps: fail-closed without, honored with", async () => {
  const plain = setup({ scanner: cleanScanner });
  plain.enqueue();
  await plain.wiring.processPending();
  // No isAdmin dep: a tenant admin claim in ctx/body buys nothing.
  await assert.rejects(
    plain.call("GET", STATUS,
      { accountId: "boss", tenantId: "t1", tenantRole: "owner",
        body: { isAdmin: true, role: "admin" } }),
    (err) => err.status === 404);
  const admin = setup({ scanner: cleanScanner,
    isAdmin: (ctx) => ctx.accountId === "boss" });
  admin.enqueue();
  await admin.wiring.processPending();
  const seen = await admin.call("GET", STATUS,
    { accountId: "boss", tenantId: "t1" });
  assert.equal(seen.status, 200);
  assert.equal(seen.body.verification.status, "cleared");
  // Membership re-read: non-member 403 before the module is touched,
  // member passes; gate ctx form enforces it too.
  const guarded = setup({ scanner: cleanScanner,
    membershipRole: async (_tenantId, accountId) =>
      accountId === "u1" ? "member" : null });
  guarded.enqueue();
  await guarded.wiring.processPending();
  await assert.rejects(
    guarded.call("GET", STATUS, { accountId: "outsider", tenantId: "t1" }),
    (err) => err.status === 403 && err.code === "PERMISSION_DENIED");
  await assert.rejects(
    guarded.wiring.assertDownloadAllowedForCtx(
      { accountId: "outsider", tenantId: "t1" }, "f1",
      { currentSha256: PNG_SHA }),
    (err) => err.status === 403 && err.code === "PERMISSION_DENIED");
  const ok = await guarded.call("GET", STATUS, guarded.owner);
  assert.equal(ok.status, 200);
});

test("helpers: sanitize + error translation units", () => {
  assert.deepEqual(
    sanitizeVerificationBody({ verification: { status: "blocked",
      storageKey: "k", scanDetail: "d", nested: [{ scanner: "s", keep: 1 }] } }),
    { verification: { status: "blocked", nested: [{ keep: 1 }] } });
  const err = new Error("file not verified");
  err.code = "FILE_NOT_VERIFIED";
  err.statusCode = 403;
  err.details = { status: "unavailable", reason: "scanner_not_configured",
    storageKey: "must-not-leak", threat: "must-not-leak" };
  const http = verificationWiringHttpError(err);
  assert.equal(http.status, 403);
  assert.equal(http.code, "FILE_NOT_VERIFIED");
  assert.deepEqual(http.details,
    { status: "unavailable", reason: "scanner_not_configured" });
  assert.match(http.messageBn, /যাচাই/);
  // Unknown errors pass through untouched (app layer collapses to 500).
  const boom = new Error("boom");
  assert.equal(verificationWiringHttpError(boom), boom);
});
