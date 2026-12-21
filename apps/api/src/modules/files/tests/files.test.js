import { test } from "node:test";
import assert from "node:assert/strict";
import { FilesService, validateUploadDeclaration, parseFilename, sniffHeader,
         SignedLinks, Quota, KillSwitch } from "../index.js";

const SECRET = "test-signing-secret-at-least-32-chars!!";
const PNG = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0]);
const PDF = new TextEncoder().encode("%PDF-1.7\n");
let seq = 0;
function svc(opts = {}) {
  let clock = Date.parse("2026-12-20T00:00:00Z");
  const s = new FilesService({ signingSecret: SECRET, now: () => clock,
    idGen: () => `id-${++seq}`, scannerConfigured: true, ...opts });
  return { s, advance: (sec) => { clock += sec * 1000; } };
}
const decl = (over = {}) => ({ tenantId: "t1", ownerId: "u1", filename: "photo.png",
  contentType: "image/png", sizeBytes: 1000, ...over });
function uploaded(s, over = {}) {
  const { file } = s.initiateUpload(decl(over));
  s.completeUpload({ tenantId: "t1", actorId: "u1", fileId: file.id,
                     actualSizeBytes: over.sizeBytes ?? 1000, headerBytes: PNG });
  return file.id;
}
function available(s, over = {}) {
  const id = uploaded(s, over);
  s.recordScanResult({ tenantId: "t1", fileId: id, scanner: "clamav", result: "clean", signatureVerified: true });
  return id;
}
const code = (fn) => { try { fn(); } catch (e) { return e.code; } return null; };

// --- type/size validation -------------------------------------------------
test("allowlisted declaration passes; mime params/case normalized", () => {
  const d = validateUploadDeclaration({ filename: "A.PDF", contentType: "Application/PDF; charset=binary", sizeBytes: 10 });
  assert.equal(d.contentType, "application/pdf"); assert.equal(d.extension, "pdf");
});
test("blocked, unknown, double-extension, traversal, dotfile names rejected", () => {
  for (const [name, want] of [["x.exe", "EXTENSION_BLOCKED"], ["x.html", "EXTENSION_BLOCKED"],
      ["x.svg", "EXTENSION_BLOCKED"], ["x.unknownext", "EXTENSION_NOT_ALLOWED"],
      ["report.exe.pdf", "EXTENSION_BLOCKED"], ["report.pdf.exe", "EXTENSION_BLOCKED"],
      ["../etc/passwd.png", "FILENAME_INVALID"], ["a/b.png", "FILENAME_INVALID"],
      [".hidden.png", "FILENAME_INVALID"], ["noext", "EXTENSION_MISSING"],
      ["trailing.png ", "FILENAME_INVALID"], ["trailing.png.", "FILENAME_INVALID"]])
    assert.equal(code(() => parseFilename(name)), want, name);
});
test("mime mismatch, empty, oversize (per-type and global) rejected", () => {
  assert.equal(code(() => validateUploadDeclaration({ filename: "a.png", contentType: "application/pdf", sizeBytes: 1 })), "CONTENT_TYPE_MISMATCH");
  assert.equal(code(() => validateUploadDeclaration({ filename: "a.png", contentType: "image/png", sizeBytes: 0 })), "SIZE_INVALID");
  assert.equal(code(() => validateUploadDeclaration({ filename: "a.png", contentType: "image/png", sizeBytes: 11 * 1024 * 1024 })), "SIZE_EXCEEDED");
  assert.equal(code(() => validateUploadDeclaration({ filename: "a.zip", contentType: "application/zip", sizeBytes: 101 * 1024 * 1024 })), "SIZE_EXCEEDED");
  assert.equal(code(() => validateUploadDeclaration({ filename: "a.png", contentType: "image/png", sizeBytes: 1, sha256: "zz" })), "CHECKSUM_INVALID");
});
test("magic sniffing: real headers pass, disguised files fail", () => {
  assert.equal(sniffHeader("png", PNG).ok, true);
  assert.equal(sniffHeader("png", PDF).ok, false);
  assert.equal(sniffHeader("pdf", PDF).ok, true);
  assert.equal(sniffHeader("txt", Uint8Array.from([65, 0, 66])).ok, false);
  assert.equal(sniffHeader("txt", new TextEncoder().encode("hello")).ok, true);
});

// --- lifecycle + honest scan state ----------------------------------------
test("upload starts scan pending; no link/download until verified clean", () => {
  const { s } = svc();
  const { file, storageKey } = s.initiateUpload(decl());
  assert.equal(file.status, "pending_upload"); assert.equal(file.scanStatus, "pending");
  assert.equal(file.storageKey, undefined); // never in read views
  assert.match(storageKey, /^t1\/id-\d+\.png$/); // opaque, no user filename
  s.completeUpload({ tenantId: "t1", actorId: "u1", fileId: file.id, actualSizeBytes: 1000, headerBytes: PNG });
  const got = s.getFile({ tenantId: "t1", actorId: "u1", fileId: file.id }).file;
  assert.equal(got.status, "uploaded"); assert.equal(got.scanStatus, "pending");
  assert.equal(got.downloadable, false); assert.match(got.downloadBlockedReason, /scan pending/);
  assert.equal(code(() => s.issueSignedLink({ tenantId: "t1", actorId: "u1", fileId: file.id })), "FILE_NOT_DOWNLOADABLE");
  // Unverified "clean" is refused — forged callbacks cannot launder files.
  assert.equal(code(() => s.recordScanResult({ tenantId: "t1", fileId: file.id, scanner: "x", result: "clean" })), "SCAN_UNVERIFIED");
  s.recordScanResult({ tenantId: "t1", fileId: file.id, scanner: "clamav", result: "clean", signatureVerified: true });
  const clean = s.getFile({ tenantId: "t1", actorId: "u1", fileId: file.id }).file;
  assert.equal(clean.status, "available"); assert.equal(clean.scanner, "clamav"); assert.ok(clean.scannedAt);
});
test("no scanner configured: stays pending forever, state says so honestly", () => {
  const { s } = svc({ scannerConfigured: false });
  const id = uploaded(s);
  assert.deepEqual(s.scanState(), { scannerConfigured: false, requireScanClean: true, pendingScanCount: 1, scanErrorCount: 0 });
  assert.match(s.getFile({ tenantId: "t1", actorId: "u1", fileId: id }).file.downloadBlockedReason, /no scanner configured/);
});
test("infected -> quarantined, live links revoked; scan error stays blocked, rescan can clean", () => {
  const { s } = svc();
  const id = available(s);
  const { token } = s.issueSignedLink({ tenantId: "t1", actorId: "u1", fileId: id });
  s.recordScanResult({ tenantId: "t1", fileId: id, scanner: "clamav", result: "infected", detail: "Eicar", signatureVerified: true });
  assert.equal(s.getFile({ tenantId: "t1", actorId: "u1", fileId: id }).file.status, "quarantined");
  assert.ok(["LINK_REVOKED", "FILE_NOT_DOWNLOADABLE"].includes(code(() => s.redeemSignedLink(token))));
  const id2 = uploaded(s, { filename: "b.png" });
  s.recordScanResult({ tenantId: "t1", fileId: id2, scanner: "clamav", result: "error", signatureVerified: true });
  assert.equal(s.getFile({ tenantId: "t1", actorId: "u1", fileId: id2 }).file.downloadable, false);
  s.recordScanResult({ tenantId: "t1", fileId: id2, scanner: "clamav", result: "clean", signatureVerified: true });
  assert.equal(s.getFile({ tenantId: "t1", actorId: "u1", fileId: id2 }).file.status, "available");
  // Steps 86-90: infected is terminal — a second scanner's clean/error
  // cannot launder the quarantined file back; re-reporting infected dedupes.
  assert.equal(code(() => s.recordScanResult({ tenantId: "t1", fileId: id, scanner: "other", result: "clean", signatureVerified: true })), "SCAN_RESULT_TERMINAL");
  assert.equal(code(() => s.recordScanResult({ tenantId: "t1", fileId: id, scanner: "other", result: "error", signatureVerified: true })), "SCAN_RESULT_TERMINAL");
  assert.equal(s.recordScanResult({ tenantId: "t1", fileId: id, scanner: "other", result: "infected", signatureVerified: true }).deduplicated, true);
  assert.equal(s.getFile({ tenantId: "t1", actorId: "u1", fileId: id }).file.status, "quarantined");
});
test("completion checks: size/checksum/magic mismatch reject + release quota", () => {
  const { s } = svc();
  const a = s.initiateUpload(decl()).file;
  assert.equal(code(() => s.completeUpload({ tenantId: "t1", actorId: "u1", fileId: a.id, actualSizeBytes: 999, headerBytes: PNG })), "SIZE_MISMATCH");
  const b = s.initiateUpload(decl({ filename: "b.png", sha256: "a".repeat(64) })).file;
  assert.equal(code(() => s.completeUpload({ tenantId: "t1", actorId: "u1", fileId: b.id, actualSizeBytes: 1000, actualSha256: "b".repeat(64), headerBytes: PNG })), "CHECKSUM_MISMATCH");
  const c = s.initiateUpload(decl({ filename: "c.png" })).file;
  assert.equal(code(() => s.completeUpload({ tenantId: "t1", actorId: "u1", fileId: c.id, actualSizeBytes: 1000, headerBytes: PDF })), "MAGIC_MISMATCH");
  const d = s.initiateUpload(decl({ filename: "d.png" })).file;
  assert.equal(code(() => s.completeUpload({ tenantId: "t1", actorId: "u1", fileId: d.id, actualSizeBytes: 1000 })), "HEADER_REQUIRED");
  const u = s.quotaUsage("t1");
  assert.equal(u.usedBytes, 0); assert.equal(u.fileCount, 0); assert.equal(u.pendingCount, 0);
});
test("upload session expiry + sweep release reservations", () => {
  const { s, advance } = svc({ uploadTtlSeconds: 60 });
  const a = s.initiateUpload(decl()).file;
  s.initiateUpload(decl({ filename: "b.png" }));
  advance(61);
  assert.equal(code(() => s.completeUpload({ tenantId: "t1", actorId: "u1", fileId: a.id, actualSizeBytes: 1000, headerBytes: PNG })), "UPLOAD_EXPIRED");
  assert.equal(s.sweepExpiredUploads().expired, 1);
  assert.equal(s.quotaUsage("t1").usedBytes, 0);
});

// --- tenant isolation / visibility -----------------------------------------
test("cross-tenant access is NOT_FOUND everywhere; private is owner-only", () => {
  const { s } = svc();
  const id = available(s);
  for (const fn of [
    () => s.getFile({ tenantId: "t2", actorId: "u9", fileId: id }),
    () => s.issueSignedLink({ tenantId: "t2", actorId: "u9", fileId: id }),
    () => s.deleteFile({ tenantId: "t2", actorId: "u9", fileId: id }),
    () => s.recordScanResult({ tenantId: "t2", fileId: id, scanner: "x", result: "infected", signatureVerified: true }),
    () => s.getFile({ tenantId: "t1", actorId: "other", fileId: id }), // private, same tenant
  ]) assert.equal(code(fn), "FILE_NOT_FOUND");
  assert.equal(s.listFiles({ tenantId: "t2", actorId: "u9" }).total, 0);
  assert.equal(s.getFile({ tenantId: "t1", actorId: "admin", fileId: id, isAdmin: true }).file.id, id);
  const shared = available(s, { filename: "s.png", visibility: "tenant" });
  assert.equal(s.getFile({ tenantId: "t1", actorId: "other", fileId: shared }).file.id, shared);
  assert.equal(code(() => s.getFile({ tenantId: "t2", actorId: "other", fileId: shared })), "FILE_NOT_FOUND");
});
test("list pagination + filters stay inside tenant/visibility", () => {
  const { s } = svc();
  for (let i = 0; i < 3; i++) available(s, { filename: `f${i}.png` });
  const p1 = s.listFiles({ tenantId: "t1", actorId: "u1", limit: 2 });
  assert.equal(p1.files.length, 2); assert.equal(p1.total, 3); assert.ok(p1.nextCursor);
  const p2 = s.listFiles({ tenantId: "t1", actorId: "u1", limit: 2, cursor: p1.nextCursor });
  assert.equal(p2.files.length, 1); assert.equal(p2.nextCursor, null);
  assert.equal(s.listFiles({ tenantId: "t1", actorId: "u1", search: "f1" }).total, 1);
});

// --- quota ------------------------------------------------------------------
test("quota: reservation counts pending, commit moves to stored, caps enforced", () => {
  const { s } = svc();
  s.setQuotaLimits("t1", { maxStorageBytes: 2500, maxFiles: 10, maxPendingUploads: 1 });
  const a = s.initiateUpload(decl()).file; // reserves 1000
  assert.equal(s.quotaUsage("t1").reservedBytes, 1000);
  assert.equal(code(() => s.initiateUpload(decl({ filename: "b.png" }))), "QUOTA_EXCEEDED"); // pending cap
  s.completeUpload({ tenantId: "t1", actorId: "u1", fileId: a.id, actualSizeBytes: 1000, headerBytes: PNG });
  let u = s.quotaUsage("t1");
  assert.equal(u.storedBytes, 1000); assert.equal(u.reservedBytes, 0);
  s.initiateUpload(decl({ filename: "b.png" })); // 2000/2500 ok
  assert.equal(code(() => s.initiateUpload(decl({ filename: "c.png", sizeBytes: 600 }))), "QUOTA_EXCEEDED");
  const q = new Quota({ defaults: { maxFiles: 1 } });
  assert.equal(q.reserve("x", 1).ok, true);
  assert.equal(q.reserve("x", 1).exceeded, "files");
});
test("idempotent initiate does not double-reserve; conflicting reuse fails", () => {
  const { s } = svc();
  const a = s.initiateUpload(decl({ idempotencyKey: "k1" }));
  const b = s.initiateUpload(decl({ idempotencyKey: "k1" }));
  assert.equal(a.file.id, b.file.id); assert.equal(b.deduplicated, true);
  assert.equal(s.quotaUsage("t1").reservedBytes, 1000);
  assert.equal(code(() => s.initiateUpload(decl({ idempotencyKey: "k1", sizeBytes: 2000 }))), "IDEMPOTENCY_CONFLICT");
  // Same key in another tenant is independent.
  assert.ok(s.initiateUpload({ ...decl(), tenantId: "t2", idempotencyKey: "k1" }).file.id !== a.file.id);
});

// --- signed links ------------------------------------------------------------
test("signed link redeem: happy path, expiry, tamper, purpose, limit, revoke", () => {
  const { s, advance } = svc();
  const id = available(s);
  const link = s.issueSignedLink({ tenantId: "t1", actorId: "u1", fileId: id, ttlSeconds: 600, maxDownloads: 2 });
  const r = s.redeemSignedLink(link.token);
  assert.equal(r.file.id, id); assert.match(r.storageKey, /^t1\//);
  assert.match(r.contentDisposition, /attachment; filename="photo\.png"/);
  assert.equal(r.downloadsRemaining, 1);
  s.redeemSignedLink(link.token);
  assert.equal(code(() => s.redeemSignedLink(link.token)), "LINK_DOWNLOAD_LIMIT");
  const l2 = s.issueSignedLink({ tenantId: "t1", actorId: "u1", fileId: id, ttlSeconds: 60 });
  advance(61);
  assert.equal(code(() => s.redeemSignedLink(l2.token)), "LINK_EXPIRED");
  const l3 = s.issueSignedLink({ tenantId: "t1", actorId: "u1", fileId: id, purpose: "preview" });
  assert.equal(code(() => s.redeemSignedLink(l3.token, { purpose: "download" })), "LINK_PURPOSE_MISMATCH");
  const tampered = l3.token.slice(0, -2) + (l3.token.endsWith("AA") ? "BB" : "AA");
  assert.equal(code(() => s.redeemSignedLink(tampered)), "LINK_INVALID");
  s.revokeSignedLink({ tenantId: "t1", actorId: "u1", fileId: id, jti: l3.jti });
  assert.equal(code(() => s.redeemSignedLink(l3.token)), "LINK_REVOKED");
  assert.equal(code(() => s.issueSignedLink({ tenantId: "t1", actorId: "u1", fileId: id, ttlSeconds: 10 })), "LINK_TTL_INVALID");
  assert.equal(code(() => new SignedLinks({ secret: "short" })), "SIGNING_SECRET_WEAK");
});
test("delete tombstones file, revokes links, releases quota, honest byte state", () => {
  const { s } = svc();
  const id = available(s);
  const { token } = s.issueSignedLink({ tenantId: "t1", actorId: "u1", fileId: id });
  const out = s.deleteFile({ tenantId: "t1", actorId: "u1", fileId: id });
  assert.equal(out.bytesDeletion, "host_required"); assert.ok(out.storageKey);
  assert.equal(code(() => s.redeemSignedLink(token)), "LINK_REVOKED");
  assert.equal(code(() => s.getFile({ tenantId: "t1", actorId: "u1", fileId: id })), "FILE_NOT_FOUND");
  assert.equal(s.quotaUsage("t1").usedBytes, 0);
});

// --- kill-switch --------------------------------------------------------------
test("kill-switch blocks uploads/downloads/links loudly; reads stay up; audited", () => {
  const ks = new KillSwitch();
  const { s } = svc({ killSwitch: ks });
  const id = available(s);
  const { token } = s.issueSignedLink({ tenantId: "t1", actorId: "u1", fileId: id });
  assert.equal(code(() => ks.set("uploads", false, {})), "ACTOR_REQUIRED");
  assert.equal(code(() => ks.set("uploads", false, { by: "ops" })), "REASON_REQUIRED");
  ks.set("uploads", false, { by: "ops", reason: "incident" });
  assert.equal(code(() => s.initiateUpload(decl({ filename: "z.png" }))), "MODULE_DISABLED");
  assert.equal(s.getFile({ tenantId: "t1", actorId: "u1", fileId: id }).file.id, id); // read ok
  ks.set("downloads", false, { by: "ops", reason: "incident" });
  assert.equal(code(() => s.redeemSignedLink(token)), "MODULE_DISABLED");
  assert.equal(code(() => s.issueSignedLink({ tenantId: "t1", actorId: "u1", fileId: id })), "MODULE_DISABLED");
  ks.set("module", false, { by: "ops", reason: "incident" });
  assert.equal(ks.isEnabled("uploads"), false);
  assert.equal(ks.snapshot().history.length, 3);
  assert.ok(s.auditLog().some((e) => e.action === "link.issued"));
});
test("requireScanClean=false still reports pending honestly but allows download", () => {
  const { s } = svc({ requireScanClean: false, scannerConfigured: false });
  const id = uploaded(s);
  const f = s.getFile({ tenantId: "t1", actorId: "u1", fileId: id }).file;
  assert.equal(f.scanStatus, "pending"); assert.equal(f.downloadable, true);
});

test("tenant-visible file: same-tenant non-owner can read, never write (SEC-07)", () => {
  const { s } = svc();
  const id = available(s, { filename: "shared.png", visibility: "tenant" });
  const other = { tenantId: "t1", actorId: "other", fileId: id };
  assert.equal(s.getFile(other).file.id, id); // read still allowed
  assert.equal(code(() => s.deleteFile(other)), "FILE_FORBIDDEN");
  assert.equal(code(() => s.issueSignedLink(other)), "FILE_FORBIDDEN");
  const link = s.issueSignedLink({ tenantId: "t1", actorId: "u1", fileId: id });
  assert.equal(code(() => s.revokeSignedLink({ ...other, jti: link.jti })), "FILE_FORBIDDEN");
  assert.equal(s.getFile({ tenantId: "t1", actorId: "u1", fileId: id }).file.status, "available");
  // Pending tenant-visible upload: non-owner cannot complete or abort it.
  const { file } = s.initiateUpload(decl({ filename: "p.png", visibility: "tenant" }));
  assert.equal(code(() => s.completeUpload({ tenantId: "t1", actorId: "other",
    fileId: file.id, actualSizeBytes: 1000, headerBytes: PNG })), "FILE_FORBIDDEN");
  assert.equal(code(() => s.abortUpload({ tenantId: "t1", actorId: "other",
    fileId: file.id })), "FILE_FORBIDDEN");
  // Owner and host-asserted admin still can.
  assert.equal(s.abortUpload({ tenantId: "t1", actorId: "admin", fileId: file.id,
    isAdmin: true }).file.status, "expired");
  assert.equal(s.deleteFile({ tenantId: "t1", actorId: "admin", fileId: id,
    isAdmin: true }).deleted, true);
});

test("SEC-17: upload idempotency is owner-scoped, no cross-owner replay/oracle", () => {
  const { s } = svc();
  const mine = s.initiateUpload(decl({ idempotencyKey: "sec17-shared-key" }));
  assert.equal(mine.deduplicated, false);
  // Same tenant/key/declaration, different owner: own file, not a replay.
  const theirs = s.initiateUpload(decl({ ownerId: "u2", idempotencyKey: "sec17-shared-key" }));
  assert.equal(theirs.deduplicated, false);
  assert.notEqual(theirs.file.id, mine.file.id);
  assert.equal(theirs.file.ownerId, "u2");
  // Same key, different declaration, different owner: no conflict oracle.
  const theirs2 = s.initiateUpload(decl({
    ownerId: "u3", filename: "other.png", sizeBytes: 2000, idempotencyKey: "sec17-shared-key",
  }));
  assert.equal(theirs2.file.ownerId, "u3");
  // Same owner replay dedupes; different declaration still conflicts.
  const replay = s.initiateUpload(decl({ idempotencyKey: "sec17-shared-key" }));
  assert.equal(replay.deduplicated, true);
  assert.equal(replay.file.id, mine.file.id);
  assert.equal(
    code(() => s.initiateUpload(decl({ sizeBytes: 3000, idempotencyKey: "sec17-shared-key" }))),
    "IDEMPOTENCY_CONFLICT",
  );
});

// Regression (steps 66-90 wiring QA P3): double-complete is
// idempotent in every configuration (scanner or not) — the retry
// gets the same success, quota is not double-counted, and a retry
// claiming different bytes conflicts instead of overwriting.
test("double-complete idempotent without scanner; replay + conflict rules", () => {
  const { s } = svc({ scannerConfigured: false });
  const id = uploaded(s);
  const again = s.completeUpload({ tenantId: "t1", actorId: "u1",
    fileId: id, actualSizeBytes: 1000, headerBytes: PNG });
  assert.equal(again.deduplicated, true);
  assert.equal(again.file.status, "uploaded");
  assert.equal(again.file.scanStatus, "pending"); // honest, not cleared
  const replay = s.completedUploadReplay(
    { tenantId: "t1", actorId: "u1", fileId: id });
  assert.equal(replay.deduplicated, true);
  assert.equal(replay.file.id, id);
  assert.equal(code(() => s.completeUpload({ tenantId: "t1",
    actorId: "u1", fileId: id, actualSizeBytes: 999,
    headerBytes: PNG })), "UPLOAD_NOT_PENDING");
  // Pending upload has no replay; non-owner gets no replay either.
  const pending = s.initiateUpload(decl({ filename: "p.png" })).file;
  assert.equal(s.completedUploadReplay(
    { tenantId: "t1", actorId: "u1", fileId: pending.id }), null);
  assert.equal(code(() => s.completedUploadReplay(
    { tenantId: "t1", actorId: "u2", fileId: id })), "FILE_NOT_FOUND");
});
