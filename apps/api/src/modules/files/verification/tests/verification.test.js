import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { FileVerificationService, inspectBytes, sha256Hex,
         createVerificationRoutes, verificationBadge } from "../index.js";

const enc = (s) => new TextEncoder().encode(s);
const PNG = Uint8Array.from([0x89,0x50,0x4e,0x47,0x0d,0x0a,0x1a,0x0a,
  0,0,0,13,...enc("IHDR"),0,0,0,1,0,0,0,1,8,6,0,0,0,0,0,0,0,
  0,0,0,0,...enc("IEND"),0xae,0x42,0x60,0x82]);
const PDF = enc("%PDF-1.7\n1 0 obj<<>>endobj\n%%EOF\n");

function makeZip(entries) {
  const locals = [], centrals = [];
  let offset = 0;
  for (const e of entries) {
    const name = enc(e.name), data = e.data ?? enc("x");
    const local = new DataView(new ArrayBuffer(30));
    local.setUint32(0, 0x04034b50, true); local.setUint16(8, 0, true);
    local.setUint32(18, data.length, true); local.setUint32(22, e.uncomp ?? data.length, true);
    local.setUint16(26, name.length, true);
    locals.push(new Uint8Array(local.buffer), name, data);
    const central = new DataView(new ArrayBuffer(46));
    central.setUint32(0, 0x02014b50, true);
    central.setUint16(8, e.flags ?? 0, true);
    central.setUint32(20, data.length, true); central.setUint32(24, e.uncomp ?? data.length, true);
    central.setUint16(28, name.length, true); central.setUint32(42, offset, true);
    centrals.push(new Uint8Array(central.buffer), name);
    offset += 30 + name.length + data.length;
  }
  const cdSize = centrals.reduce((n, c) => n + c.length, 0);
  const eocd = new DataView(new ArrayBuffer(22));
  eocd.setUint32(0, 0x06054b50, true);
  eocd.setUint16(8, entries.length, true); eocd.setUint16(10, entries.length, true);
  eocd.setUint32(12, cdSize, true); eocd.setUint32(16, offset, true);
  const parts = [...locals, ...centrals, new Uint8Array(eocd.buffer)];
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let p = 0; for (const part of parts) { out.set(part, p); p += part.length; }
  return out;
}
const DOCX = makeZip([{ name: "[Content_Types].xml" }, { name: "word/document.xml" }]);

const cleanScanner = { scan: async ({ sha256 }) =>
  ({ verdict: "clean", scanner: "test-av", scannedSha256: sha256, signatureVerified: true }) };
function svc(opts = {}) {
  let clock = Date.parse("2026-12-21T00:00:00Z"); let seq = 0;
  const s = new FileVerificationService({ now: () => clock, idGen: () => `job-${++seq}`, ...opts });
  return { s, advance: (ms) => { clock += ms; } };
}
const enq = (s, over = {}) => s.enqueue({ tenantId: "t1", ownerId: "u1", fileId: "f1",
  filename: "a.png", declaredExtension: "png", bytes: PNG, ...over });
const status = (s, over = {}) => s.getStatus({ tenantId: "t1", actorId: "u1", fileId: "f1", ...over });

// --- inspect: signature decides, declared type never trusted ---
test("valid png/pdf/docx/text pass inspection (defer to scanner, not cleared)", () => {
  assert.equal(inspectBytes(PNG, "png").ok, true);
  assert.equal(inspectBytes(PDF, "pdf").ok, true);
  assert.equal(inspectBytes(DOCX, "docx").ok, true);
  assert.equal(inspectBytes(enc("হ্যালো\n"), "txt").ok, true);
  assert.equal(inspectBytes(enc('{"a":1}'), "json").ok, true);
});
test("renamed types blocked: exe as png, png as pdf, bare zip as docx, binary as txt", () => {
  assert.equal(inspectBytes(enc("MZ...."), "png").reason, "active_content");
  assert.equal(inspectBytes(PNG, "pdf").reason, "type_mismatch");
  assert.equal(inspectBytes(makeZip([{ name: "a.txt" }]), "docx").reason, "type_mismatch");
  assert.equal(inspectBytes(PNG, "txt").reason, "type_mismatch");
  assert.equal(inspectBytes(enc("<html><script>1</script>"), "txt").reason, "active_content");
  assert.equal(inspectBytes(enc("<svg onload=alert(1)>"), "png").reason, "active_content");
});
test("edge: empty, corrupt, trailing polyglot, pdf active, script text, bad json", () => {
  assert.equal(inspectBytes(new Uint8Array(0), "png").reason, "empty_file");
  assert.equal(inspectBytes(PNG.subarray(0, 20), "png").reason, "corrupt_file");
  assert.equal(inspectBytes(Uint8Array.from([...PNG, ...enc("<script>1</script>")]), "png").ok, false);
  assert.equal(inspectBytes(enc("%PDF-1.7 /OpenAction %%EOF"), "pdf").reason, "active_content");
  assert.equal(inspectBytes(enc("%PDF-1.7 no eof"), "pdf").reason, "corrupt_file");
  assert.equal(inspectBytes(enc("hi <script>alert(1)</script>"), "txt").reason, "active_content");
  assert.equal(inspectBytes(enc("{nope"), "json").reason, "corrupt_file");
  assert.equal(inspectBytes(enc("a\0b"), "txt").reason, "corrupt_file");
});
test("zip guards: dangerous entry, macro, traversal, encrypted, nested, bomb ratio", () => {
  assert.equal(inspectBytes(makeZip([{ name: "evil.exe" }]), "zip").reason, "dangerous_archive_entry");
  assert.equal(inspectBytes(makeZip([{ name: "[Content_Types].xml" }, { name: "word/document.xml" },
    { name: "word/vbaProject.bin" }]), "docx").reason, "macro_content");
  assert.equal(inspectBytes(makeZip([{ name: "../evil.txt" }]), "zip").reason, "unsafe_archive_path");
  assert.equal(inspectBytes(makeZip([{ name: "a.txt", flags: 1 }]), "zip").reason, "encrypted_archive");
  assert.equal(inspectBytes(makeZip([{ name: "inner.zip" }]), "zip").reason, "nested_archive");
  assert.equal(inspectBytes(makeZip([{ name: "big.txt", uncomp: 200 * 1024 * 1024 }]), "zip").reason, "archive_bomb_suspect");
});
test("EICAR test signature blocked", () => {
  const eicar = enc("X5O!P%@AP[4\\PZX54(P^)7CC)7}$EICAR-STANDARD-ANTIVIRUS-TEST-FILE!$H+H*");
  assert.equal(inspectBytes(eicar, "txt").reason, "test_signature_detected");
});

// --- service flow ---
test("no scanner: honestly unavailable/blocked, never cleared, gate throws", async () => {
  const { s } = svc(); enq(s);
  assert.equal(status(s).status, "queued");
  assert.throws(() => s.assertUsable({ tenantId: "t1", actorId: "u1", fileId: "f1" }),
    (e) => e.code === "FILE_NOT_VERIFIED");
  await s.processAll();
  const v = status(s);
  assert.equal(v.status, "unavailable"); assert.equal(v.reason, "scanner_not_configured");
  assert.equal(v.canDownload, false); assert.equal(v.canRevalidate, true);
  assert.match(v.messages.bn, /আটকানো/); assert.match(v.messages.en, /blocked/);
});
test("scanner appears + revalidate => cleared, gate passes, hash bound", async () => {
  const { s } = svc(); enq(s); await s.processAll();
  s.setScanner(cleanScanner);
  s.revalidate({ tenantId: "t1", actorId: "u1", fileId: "f1" });
  await s.processAll();
  assert.equal(status(s).status, "cleared");
  assert.deepEqual(s.assertUsable({ tenantId: "t1", actorId: "u1", fileId: "f1",
    currentSha256: sha256Hex(PNG) }), { fileId: "f1", sha256: sha256Hex(PNG), cleared: true });
});
test("infected is terminal: same bytes cannot be revalidated or laundered", async () => {
  const { s } = svc({ scanner: { scan: async ({ sha256 }) =>
    ({ verdict: "infected", scanner: "av", scannedSha256: sha256, signatureVerified: true,
       detail: "Trojan.XYZ secret detail" }) } });
  enq(s); await s.processAll();
  const v = status(s);
  assert.equal(v.status, "blocked"); assert.equal(v.reason, "infected");
  assert.ok(!JSON.stringify(v).includes("Trojan")); // no threat detail leak
  assert.throws(() => s.revalidate({ tenantId: "t1", actorId: "u1", fileId: "f1" }),
    (e) => e.code === "REVALIDATION_NOT_ALLOWED");
  assert.equal(enq(s).deduplicated, true); // same hash: still blocked
  assert.equal(status(s).status, "blocked");
});
test("unverified / hash-mismatch / error / timeout verdicts never clear", async () => {
  for (const scanner of [
    { scan: async ({ sha256 }) => ({ verdict: "clean", scanner: "av", scannedSha256: sha256, signatureVerified: false }) },
    { scan: async () => ({ verdict: "clean", scanner: "av", scannedSha256: "0".repeat(64), signatureVerified: true }) },
    { scan: async () => { throw new Error("down"); } },
  ]) {
    const { s, advance } = svc({ scanner, maxAttempts: 1 });
    enq(s); await s.processAll(); advance(120_000); await s.processAll();
    assert.notEqual(status(s).status, "cleared");
    assert.equal(status(s).canDownload, false);
  }
  const { s } = svc({ scanner: { scan: () => new Promise(() => {}) }, scanTimeoutMs: 20, maxAttempts: 1 });
  enq(s); await s.processAll();
  assert.equal(status(s).status, "unavailable");
});
test("scanner error auto-retries with backoff, then unavailable; manual revalidate recovers", async () => {
  let calls = 0;
  const { s, advance } = svc({ maxAttempts: 2, scanner: { scan: async ({ sha256 }) => {
    calls++; if (calls < 3) throw new Error("down");
    return { verdict: "clean", scanner: "av", scannedSha256: sha256, signatureVerified: true }; } } });
  enq(s); await s.processAll();
  assert.equal(status(s).status, "queued"); // retry scheduled, still blocked
  assert.equal(status(s).canDownload, false);
  advance(31_000); await s.processAll();
  assert.equal(status(s).status, "unavailable");
  advance(61_000);
  s.revalidate({ tenantId: "t1", actorId: "u1", fileId: "f1" });
  await s.processAll();
  assert.equal(status(s).status, "cleared");
});
test("changed bytes void clearance; gate with new hash blocks", async () => {
  const { s } = svc({ scanner: cleanScanner }); enq(s); await s.processAll();
  assert.equal(status(s).status, "cleared");
  assert.throws(() => s.assertUsable({ tenantId: "t1", actorId: "u1", fileId: "f1",
    currentSha256: sha256Hex(PDF), hostObservedHash: true }),
    (e) => e.code === "FILE_NOT_VERIFIED");
  assert.equal(status(s).status, "unavailable"); // blocked until real bytes re-enqueued
  assert.equal(status(s).canDownload, false);
  assert.throws(() => s.revalidate({ tenantId: "t1", actorId: "u1", fileId: "f1" }),
    (e) => e.code === "CONTENT_BYTES_REQUIRED");
  enq(s, { filename: "a.pdf", declaredExtension: "pdf", bytes: PDF });
  await s.processAll();
  assert.equal(status(s).status, "cleared");
  assert.equal(status(s).sha256, sha256Hex(PDF));
});
test("tenant/owner isolation: cross-tenant and private non-owner look missing", async () => {
  const { s } = svc({ scanner: cleanScanner }); enq(s); await s.processAll();
  assert.throws(() => status(s, { tenantId: "t2" }), (e) => e.code === "FILE_NOT_FOUND");
  assert.throws(() => status(s, { actorId: "u2" }), (e) => e.code === "FILE_NOT_FOUND");
  assert.equal(status(s, { actorId: "u2", isAdmin: true }).status, "cleared");
  assert.throws(() => enq(s, { tenantId: "t2" }), (e) => e.code === "FILE_NOT_FOUND");
});
test("revalidate cooldown + owner-only", async () => {
  const { s, advance } = svc(); enq(s); await s.processAll();
  assert.throws(() => s.revalidate({ tenantId: "t1", actorId: "u2", fileId: "f1" }),
    (e) => e.code === "FILE_NOT_FOUND");
  s.revalidate({ tenantId: "t1", actorId: "u1", fileId: "f1" }); await s.processAll();
  assert.throws(() => s.revalidate({ tenantId: "t1", actorId: "u1", fileId: "f1" }),
    (e) => e.code === "REVALIDATION_COOLDOWN");
  advance(61_000);
  assert.equal(s.revalidate({ tenantId: "t1", actorId: "u1", fileId: "f1" }).deduplicated, false);
});
test("ops inspect requires ops role and holds detail; user view does not", async () => {
  const { s } = svc({ scanner: cleanScanner }); enq(s); await s.processAll();
  assert.throws(() => s.opsInspect({ fileId: "f1", role: "user" }), (e) => e.code === "FILE_FORBIDDEN");
  assert.equal(s.opsInspect({ fileId: "f1", role: "ops" }).scanner, "test-av");
  assert.ok(!("scanDetail" in status(s)) && !("bytes" in status(s)));
});

// --- routes + screen (step 88) ---
test("routes: actor from session not body; gate 403 while pending, 200 cleared", async () => {
  const { s } = svc({ scanner: cleanScanner }); enq(s);
  const handle = createVerificationRoutes(s);
  const actor = { tenantId: "t1", accountId: "u1", role: "user" };
  let r = await handle({ method: "GET", path: "/files/f1/verification/download-gate", actor });
  assert.equal(r.status, 403);
  r = await handle({ method: "GET", path: "/files/f1/verification", actor: { ...actor, accountId: "u2" },
                     body: { actorId: "u1", tenantId: "t1" } });
  assert.equal(r.status, 404); // body cannot impersonate owner
  await s.processAll();
  r = await handle({ method: "GET", path: "/files/f1/verification?x=1", actor, query: { locale: "en" } });
  assert.equal(r.status, 200); assert.equal(r.body.verification.status, "cleared");
  r = await handle({ method: "GET", path: "/files/f1/verification/download-gate", actor });
  assert.equal(r.status, 200); assert.ok(!JSON.stringify(r.body).includes("storage"));
  r = await handle({ method: "GET", path: "/files/f1/verification" });
  assert.equal(r.status, 401);
});
test("badge: bn/en three states + unknown honest blocked", () => {
  assert.equal(verificationBadge({ status: "queued" }).state, "in_progress");
  assert.equal(verificationBadge({ status: "cleared" }).canDownload, true);
  assert.equal(verificationBadge({ status: "unavailable" }).state, "blocked");
  const unknown = verificationBadge(null);
  assert.equal(unknown.state, "unknown"); assert.equal(unknown.canDownload, false);
  assert.match(unknown.labels.bn, /অজানা/);
  assert.equal(verificationBadge({ status: "unavailable" }).minTouchTargetPx, 44);
});
test("migration enforces cleared-requires-scanner+hash and RLS", () => {
  const sql = readFileSync(new URL("../migrations/0001_file_verification.sql", import.meta.url), "utf8");
  assert.match(sql, /scanned_sha256 = sha256/);
  assert.match(sql, /FORCE ROW LEVEL SECURITY/);
  assert.match(sql, /UNIQUE \(tenant_id, file_id, sha256\)/);
  const down = readFileSync(new URL("../migrations/0001_file_verification.down.sql", import.meta.url), "utf8");
  assert.match(down, /DROP TABLE/);
});

// Regression (steps 66-90 wiring QA P2-1): a client-supplied wrong
// sha on the download-gate must refuse that call only — it must not
// destroy a cleared record or its retained bytes.
test("untrusted wrong sha: 403 only, cleared record untouched", async () => {
  const { s } = svc({ scanner: cleanScanner }); enq(s); await s.processAll();
  assert.equal(status(s).status, "cleared");
  const handle = createVerificationRoutes(s);
  const actor = { tenantId: "t1", accountId: "u1", role: "user" };
  const wrong = "0".repeat(64);
  let r = await handle({ method: "GET",
    path: "/files/f1/verification/download-gate", actor,
    query: { sha256: wrong } });
  assert.equal(r.status, 403);
  assert.equal(r.body.error.code, "FILE_NOT_VERIFIED");
  // Record unchanged: still cleared, still downloadable, no
  // content_changed marking from an untrusted hash.
  const v = status(s);
  assert.equal(v.status, "cleared");
  assert.equal(v.reason, null);
  assert.equal(v.canDownload, true);
  // Correct sha still passes the gate afterwards.
  r = await handle({ method: "GET",
    path: "/files/f1/verification/download-gate", actor,
    query: { sha256: sha256Hex(PNG) } });
  assert.equal(r.status, 200);
  // Service-level default is also non-mutating.
  assert.throws(() => s.assertUsable({ tenantId: "t1", actorId: "u1",
    fileId: "f1", currentSha256: wrong }),
    (e) => e.code === "FILE_NOT_VERIFIED"
      && e.details.reason === "hash_mismatch");
  assert.equal(status(s).status, "cleared");
});
