import { randomUUID, createHash } from "node:crypto";
import { fail } from "./errors.js";
import { validateUploadDeclaration, sniffHeader, safeDownloadName, TEXT_EXTENSIONS, VISIBILITIES, GLOBAL_MAX_BYTES } from "./validation.js";
import { Quota } from "./quota.js";
import { KillSwitch } from "./kill-switch.js";
import { SignedLinks } from "./signed-links.js";
import { Store } from "./store.js";

export const FILE_STATUSES = Object.freeze(
  ["pending_upload", "uploaded", "available", "quarantined", "rejected", "expired", "deleted"]);
export const SCAN_STATUSES = Object.freeze(["pending", "clean", "infected", "error"]);
export const SCAN_RESULTS = Object.freeze(["clean", "infected", "error"]);

// Upload metadata + lifecycle only: this module never stores or streams file
// bytes. The host owns object storage (storageKey below), the multipart/PUT
// transfer, and the antivirus scanner. Scan state is honest by construction:
// every file starts scanStatus="pending" and only a host-verified scanner
// callback (recordScanResult with signatureVerified) can move it to "clean".
// With no scanner wired, files stay pending and — by default
// (requireScanClean) — cannot be downloaded or linked. Nothing here ever
// reports a file clean, stored, or deleted-bytes that it did not prove.
export class FilesService {
  constructor({ store = new Store(), quota = new Quota(), killSwitch = new KillSwitch(),
                signingSecret, signedLinks = null, now = () => Date.now(),
                idGen = () => randomUUID(), requireScanClean = true,
                scannerConfigured = false, uploadTtlSeconds = 3600,
                maxFileBytes = GLOBAL_MAX_BYTES, defaultLinkTtlSeconds = 3600 } = {}) {
    this.store = store; this.quota = quota; this.killSwitch = killSwitch;
    this.links = signedLinks ?? new SignedLinks({ secret: signingSecret, now, idGen });
    this.now = now; this.idGen = idGen;
    this.requireScanClean = requireScanClean;
    this.scannerConfigured = Boolean(scannerConfigured);
    this.uploadTtlSeconds = uploadTtlSeconds;
    this.maxFileBytes = maxFileBytes;
    this.defaultLinkTtlSeconds = defaultLinkTtlSeconds;
  }
  #iso(ms = this.now()) { return new Date(ms).toISOString(); }
  #audit(actor, action, file, detail = {}) {
    this.store.log({ at: this.#iso(), actor: actor ?? null, action,
                     tenantId: file?.tenantId ?? null, fileId: file?.id ?? null, detail });
  }
  #requireActor(tenantId, actorId) {
    if (!tenantId || typeof tenantId !== "string") fail("TENANT_REQUIRED", "tenantId is required");
    if (!actorId || typeof actorId !== "string") fail("ACTOR_REQUIRED", "actorId is required");
  }
  // Tenant isolation: a file in another tenant is indistinguishable from a
  // missing file (NOT_FOUND), so existence never leaks across tenants. Within
  // a tenant, "private" files are owner-only unless the host asserts admin.
  #visible(tenantId, actorId, fileId, { isAdmin = false } = {}) {
    const f = this.store.get(fileId);
    if (!f || f.tenantId !== tenantId || f.status === "deleted")
      fail("FILE_NOT_FOUND", "file not found", { statusCode: 404 });
    if (f.visibility === "private" && f.ownerId !== actorId && !isAdmin)
      fail("FILE_NOT_FOUND", "file not found", { statusCode: 404 });
    return f;
  }
  // Writes are owner-or-admin regardless of visibility: "tenant" visibility
  // grants same-tenant READ only, never complete/abort/delete/link control
  // over another member's file. isAdmin must be derived by the host from the
  // session/RBAC, never from the request body.
  #writable(tenantId, actorId, fileId, { isAdmin = false } = {}) {
    const f = this.#visible(tenantId, actorId, fileId, { isAdmin });
    if (f.ownerId !== actorId && !isAdmin)
      fail("FILE_FORBIDDEN", "only the file owner or a tenant admin can do this",
           { statusCode: 403 });
    return f;
  }
  #view(f) {
    const { storageKey, declarationHash, ...pub } = f;
    return { ...pub, downloadable: this.#downloadable(f),
             downloadBlockedReason: this.#downloadable(f) ? null : this.#blockedReason(f) };
  }
  #downloadable(f) {
    if (f.status === "available" && f.scanStatus === "clean") return true;
    if (f.status === "uploaded" && !this.requireScanClean && f.scanStatus !== "infected") return true;
    return false;
  }
  #blockedReason(f) {
    if (f.status === "pending_upload") return "upload not completed";
    if (f.status === "quarantined" || f.scanStatus === "infected") return "quarantined: scanner reported infected";
    if (f.status === "rejected") return "upload rejected during completion checks";
    if (f.status === "expired") return "upload session expired";
    if (f.scanStatus === "pending")
      return this.scannerConfigured ? "virus scan pending" : "virus scan pending (no scanner configured)";
    if (f.scanStatus === "error") return "virus scan errored; awaiting rescan";
    return `not downloadable in status ${f.status}`;
  }

  initiateUpload({ tenantId, ownerId, filename, contentType, sizeBytes, sha256 = null,
                   visibility = "private", idempotencyKey = null } = {}) {
    this.killSwitch.assertEnabled("uploads");
    this.#requireActor(tenantId, ownerId);
    if (!VISIBILITIES.includes(visibility))
      fail("VISIBILITY_INVALID", `visibility must be one of ${VISIBILITIES.join(", ")}`);
    const decl = validateUploadDeclaration({ filename, contentType, sizeBytes, sha256 },
                                           { maxFileBytes: this.maxFileBytes });
    const declarationHash = createHash("sha256")
      .update(JSON.stringify([ownerId, decl.filename, decl.contentType, decl.sizeBytes, decl.sha256, visibility]))
      .digest("hex");
    // SEC-17: scope is tenant + owner + operation + key. Another member
    // of the same tenant reusing the key gets their own upload — never
    // this owner's file replay, never a conflict oracle. JSON-encoded
    // so no component can forge another scope with separators.
    const idempotencyScope = idempotencyKey
      ? JSON.stringify([tenantId, `account:${ownerId}`, "upload.initiate", idempotencyKey])
      : null;
    if (idempotencyScope) {
      const priorId = this.store.idempotency.get(idempotencyScope);
      if (priorId) {
        const prior = this.store.get(priorId);
        // Ownership re-checked before replay, defence in depth.
        if (prior && prior.ownerId === ownerId && prior.tenantId === tenantId) {
          if (prior.declarationHash !== declarationHash)
            fail("IDEMPOTENCY_CONFLICT", "idempotencyKey already used with a different upload declaration", { statusCode: 409 });
          if (prior.status !== "deleted") return { file: this.#view(prior), deduplicated: true };
        }
      }
    }
    const res = this.quota.reserve(tenantId, decl.sizeBytes);
    if (!res.ok)
      fail("QUOTA_EXCEEDED", `tenant quota exceeded (${res.exceeded})`,
           { statusCode: 413, details: { exceeded: res.exceeded, usage: res.usage } });
    const id = this.idGen();
    const file = {
      id, tenantId, ownerId, visibility,
      filename: decl.filename, extension: decl.extension, contentType: decl.contentType,
      category: decl.category, sizeBytes: decl.sizeBytes, sha256: decl.sha256,
      // Opaque, tenant-scoped key: the user filename never becomes a path.
      storageKey: `${tenantId}/${id}.${decl.extension}`,
      status: "pending_upload",
      scanStatus: "pending", scanner: null, scannedAt: null, scanDetail: null,
      declarationHash,
      uploadExpiresAt: this.#iso(this.now() + this.uploadTtlSeconds * 1000),
      createdAt: this.#iso(), updatedAt: this.#iso(), completedAt: null,
    };
    this.store.put(file);
    if (idempotencyScope) this.store.idempotency.set(idempotencyScope, id);
    this.#audit(ownerId, "upload.initiated", file, { sizeBytes: decl.sizeBytes, extension: decl.extension });
    // storageKey is returned to the host caller only (to receive the bytes);
    // it is stripped from every read view.
    return { file: this.#view(file), storageKey: file.storageKey,
             uploadExpiresAt: file.uploadExpiresAt, deduplicated: false };
  }

  /** Idempotent replay of an already-completed upload, or null when
   * completion has not happened yet. Owner/admin only (same write
   * gate as completeUpload). Lets a retry answer the same success
   * instead of a confusing not-configured/not-pending error, with
   * or without a scanner/transfer port behind it. */
  completedUploadReplay({ tenantId, actorId, fileId, isAdmin = false } = {}) {
    this.#requireActor(tenantId, actorId);
    const f = this.#writable(tenantId, actorId, fileId, { isAdmin });
    if (!["uploaded", "available", "quarantined"].includes(f.status))
      return null;
    return { file: this.#view(f), deduplicated: true };
  }

  completeUpload({ tenantId, actorId, fileId, actualSizeBytes, actualSha256 = null, headerBytes = null, isAdmin = false } = {}) {
    this.killSwitch.assertEnabled("uploads");
    this.#requireActor(tenantId, actorId);
    const f = this.#writable(tenantId, actorId, fileId, { isAdmin });
    if (["uploaded", "available", "quarantined"].includes(f.status)) {
      // Retry of a completion that already landed: same answer,
      // nothing re-counted — unless the retry claims different
      // bytes, which is a conflict, never a silent overwrite.
      if ((actualSizeBytes != null && actualSizeBytes !== f.sizeBytes)
          || (actualSha256 && f.sha256
              && actualSha256.toLowerCase() !== f.sha256))
        fail("UPLOAD_NOT_PENDING",
          `upload already completed as ${f.status} with different declared bytes`,
          { statusCode: 409 });
      return { file: this.#view(f), deduplicated: true };
    }
    if (f.status !== "pending_upload")
      fail("UPLOAD_NOT_PENDING", `upload is ${f.status}, not pending_upload`, { statusCode: 409 });
    if (this.now() > Date.parse(f.uploadExpiresAt)) {
      this.#expire(f);
      fail("UPLOAD_EXPIRED", "upload session expired; initiate a new upload", { statusCode: 410 });
    }
    const reject = (code, msg) => {
      f.status = "rejected"; f.updatedAt = this.#iso(); this.store.put(f);
      this.quota.releaseReservation(tenantId, f.sizeBytes);
      this.#audit(actorId, "upload.rejected", f, { code });
      fail(code, msg, { statusCode: 422, fileId: f.id });
    };
    if (!Number.isInteger(actualSizeBytes) || actualSizeBytes !== f.sizeBytes)
      reject("SIZE_MISMATCH", `declared ${f.sizeBytes} bytes but host received ${actualSizeBytes}`);
    if (f.sha256 && actualSha256 && actualSha256.toLowerCase() !== f.sha256)
      reject("CHECKSUM_MISMATCH", "sha256 of received bytes does not match the declared checksum");
    if (actualSha256 && !/^[a-f0-9]{64}$/i.test(actualSha256))
      reject("CHECKSUM_INVALID", "actualSha256 must be 64 hex characters");
    const sniff = sniffHeader(f.extension, headerBytes);
    if (!sniff.checked && !TEXT_EXTENSIONS.has(f.extension))
      reject("HEADER_REQUIRED", "host must supply headerBytes so the real file type can be verified");
    if (sniff.checked && !sniff.ok)
      reject("MAGIC_MISMATCH", `file header does not match declared .${f.extension} type`);
    f.status = "uploaded"; // bytes received; scan still honestly "pending"
    f.sha256 = f.sha256 ?? (actualSha256 ? actualSha256.toLowerCase() : null);
    f.completedAt = this.#iso(); f.updatedAt = this.#iso();
    this.store.put(f);
    this.quota.commit(tenantId, f.sizeBytes);
    this.#audit(actorId, "upload.completed", f, { scanStatus: f.scanStatus });
    return { file: this.#view(f) };
  }

  abortUpload({ tenantId, actorId, fileId, isAdmin = false } = {}) {
    this.#requireActor(tenantId, actorId);
    const f = this.#writable(tenantId, actorId, fileId, { isAdmin });
    if (f.status !== "pending_upload")
      fail("UPLOAD_NOT_PENDING", `only a pending upload can be aborted (status is ${f.status})`, { statusCode: 409 });
    f.status = "expired"; f.updatedAt = this.#iso(); this.store.put(f);
    this.quota.releaseReservation(tenantId, f.sizeBytes);
    this.#audit(actorId, "upload.aborted", f);
    return { file: this.#view(f) };
  }
  #expire(f) {
    f.status = "expired"; f.updatedAt = this.#iso(); this.store.put(f);
    this.quota.releaseReservation(f.tenantId, f.sizeBytes);
    this.#audit(null, "upload.expired", f);
  }
  /** Expire stale pending uploads and release their quota reservations. */
  sweepExpiredUploads() {
    let expired = 0;
    for (const f of this.store.all())
      if (f.status === "pending_upload" && this.now() > Date.parse(f.uploadExpiresAt)) { this.#expire(f); expired++; }
    return { expired };
  }

  /** Scanner callback. The host MUST verify the scanner's webhook signature /
   *  mTLS first and pass signatureVerified:true — an unverified "clean" is
   *  refused, so a forged callback cannot launder an infected file. */
  recordScanResult({ tenantId, fileId, scanner, result, detail = null, signatureVerified = false } = {}) {
    if (signatureVerified !== true)
      fail("SCAN_UNVERIFIED", "scan result refused: host has not verified the scanner callback signature", { statusCode: 403 });
    if (!scanner || typeof scanner !== "string") fail("SCANNER_REQUIRED", "scanner name is required");
    if (!SCAN_RESULTS.includes(result)) fail("SCAN_RESULT_INVALID", `result must be one of ${SCAN_RESULTS.join(", ")}`);
    const f = this.store.get(fileId);
    if (!f || (tenantId && f.tenantId !== tenantId) || f.status === "deleted")
      fail("FILE_NOT_FOUND", "file not found", { statusCode: 404 });
    if (f.status !== "uploaded" && f.status !== "available" && f.status !== "quarantined")
      fail("SCAN_NOT_APPLICABLE", `cannot record a scan for a file in status ${f.status}`, { statusCode: 409 });
    if (f.scanStatus === "clean" && result === "clean") return { file: this.#view(f), deduplicated: true };
    // Steps 86-90 (coordinator merge): an infected verdict is terminal
    // for this file record. A later clean/error from another scanner
    // must not launder it back to available/uploaded (scanner-shopping);
    // a corrected file is a new upload. Re-reporting infected dedupes.
    if (f.scanStatus === "infected" || f.status === "quarantined") {
      if (result === "infected") return { file: this.#view(f), deduplicated: true };
      fail("SCAN_RESULT_TERMINAL",
        "file is quarantined by an infected verdict; a later scan result cannot clear it — upload a corrected file",
        { statusCode: 409 });
    }
    f.scanStatus = result; f.scanner = scanner; f.scannedAt = this.#iso();
    f.scanDetail = detail ? String(detail).slice(0, 500) : null;
    f.updatedAt = this.#iso();
    if (result === "clean") f.status = "available";
    if (result === "infected") {
      f.status = "quarantined";
      this.links.revokeAllForFile(f.id); // live links die with the verdict
    }
    if (result === "error" && f.status !== "quarantined") f.status = "uploaded"; // awaits rescan, still blocked
    this.store.put(f);
    this.#audit(scanner, `scan.${result}`, f, { detail: f.scanDetail });
    return { file: this.#view(f), deduplicated: false };
  }
  scanState() {
    const pending = this.store.all().filter((f) => f.status === "uploaded" && f.scanStatus === "pending").length;
    const errored = this.store.all().filter((f) => f.scanStatus === "error" && f.status === "uploaded").length;
    return { scannerConfigured: this.scannerConfigured, requireScanClean: this.requireScanClean,
             pendingScanCount: pending, scanErrorCount: errored };
  }

  getFile({ tenantId, actorId, fileId, isAdmin = false } = {}) {
    this.#requireActor(tenantId, actorId);
    return { file: this.#view(this.#visible(tenantId, actorId, fileId, { isAdmin })) };
  }
  listFiles({ tenantId, actorId, isAdmin = false, status = null, ownerId = null,
              search = null, limit = 50, cursor = null } = {}) {
    this.#requireActor(tenantId, actorId);
    if (!Number.isInteger(limit) || limit < 1 || limit > 200) fail("LIMIT_INVALID", "limit must be 1-200");
    let rows = this.store.all().filter((f) => f.tenantId === tenantId && f.status !== "deleted" &&
      (f.visibility === "tenant" || f.ownerId === actorId || isAdmin));
    if (status) rows = rows.filter((f) => f.status === status);
    if (ownerId) rows = rows.filter((f) => f.ownerId === ownerId);
    if (search) rows = rows.filter((f) => f.filename.toLowerCase().includes(String(search).toLowerCase()));
    rows.sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id));
    if (cursor) {
      const idx = rows.findIndex((f) => f.id === cursor);
      if (idx === -1) fail("CURSOR_INVALID", "cursor does not match any file in this listing");
      rows = rows.slice(idx + 1);
    }
    const page = rows.slice(0, limit);
    return { files: page.map((f) => this.#view(f)),
             nextCursor: rows.length > limit ? page.at(-1).id : null, total: rows.length };
  }

  issueSignedLink({ tenantId, actorId, fileId, purpose = "download",
                    ttlSeconds = this.defaultLinkTtlSeconds, maxDownloads = undefined, isAdmin = false } = {}) {
    this.killSwitch.assertEnabled("signedLinks");
    this.killSwitch.assertEnabled("downloads");
    this.#requireActor(tenantId, actorId);
    const f = this.#writable(tenantId, actorId, fileId, { isAdmin });
    if (!this.#downloadable(f))
      fail("FILE_NOT_DOWNLOADABLE", this.#blockedReason(f), { statusCode: 409 });
    const link = this.links.issue({ fileId: f.id, tenantId, purpose, ttlSeconds, maxDownloads });
    this.#audit(actorId, "link.issued", f, { jti: link.jti, purpose, expiresAt: link.expiresAt });
    // SEC-32: no token in a URL (logs/history/referrer). The token
    // travels in the response body; redeemPath is where the client
    // POSTs it back.
    return { ...link, redeemPath: "/api/v1/files/links/redeem" };
  }
  /** Peek (steps 86-90): verify signature/expiry/revocation/purpose and
   *  resolve the file record WITHOUT consuming a download, so the host
   *  can run the verification download-gate against the record's own
   *  tenant/owner/hash before redeeming. A gate failure therefore never
   *  burns a download. Returns the public file view (no storageKey). */
  peekSignedLink(token, { purpose = null } = {}) {
    this.killSwitch.assertEnabled("downloads");
    const payload = this.links.verify(token);
    if (purpose && payload.purpose !== purpose)
      fail("LINK_PURPOSE_MISMATCH", `link is for ${payload.purpose}, not ${purpose}`, { statusCode: 403 });
    const f = this.store.get(payload.fileId);
    if (!f || f.tenantId !== payload.tenantId || f.status === "deleted")
      fail("FILE_NOT_FOUND", "file not found", { statusCode: 404 });
    return { file: this.#view(f), purpose: payload.purpose, jti: payload.jti };
  }
  /** Redeem: signature, expiry, revocation, tenant binding, live file state
   *  (quarantine/delete/scan) and kill-switch are ALL re-checked now. Returns
   *  storageKey to the host only, which streams the bytes. */
  redeemSignedLink(token, { purpose = null } = {}) {
    this.killSwitch.assertEnabled("downloads");
    const payload = this.links.verify(token);
    if (purpose && payload.purpose !== purpose)
      fail("LINK_PURPOSE_MISMATCH", `link is for ${payload.purpose}, not ${purpose}`, { statusCode: 403 });
    const f = this.store.get(payload.fileId);
    if (!f || f.tenantId !== payload.tenantId || f.status === "deleted")
      fail("FILE_NOT_FOUND", "file not found", { statusCode: 404 });
    if (!this.#downloadable(f))
      fail("FILE_NOT_DOWNLOADABLE", this.#blockedReason(f), { statusCode: 409 });
    const use = this.links.consume(payload);
    this.#audit(null, "link.redeemed", f, { jti: payload.jti, ...use });
    const name = safeDownloadName(f.filename);
    return { file: this.#view(f), storageKey: f.storageKey, purpose: payload.purpose,
             contentType: f.contentType, sizeBytes: f.sizeBytes,
             contentDisposition: `attachment; filename="${name.ascii}"; filename*=UTF-8''${encodeURIComponent(name.utf8)}`,
             ...use };
  }
  revokeSignedLink({ tenantId, actorId, fileId, jti, isAdmin = false } = {}) {
    this.#requireActor(tenantId, actorId);
    const f = this.#writable(tenantId, actorId, fileId, { isAdmin });
    const out = this.links.revoke(jti);
    this.#audit(actorId, "link.revoked", f, { jti });
    return out;
  }

  deleteFile({ tenantId, actorId, fileId, isAdmin = false } = {}) {
    this.#requireActor(tenantId, actorId);
    const f = this.#writable(tenantId, actorId, fileId, { isAdmin });
    const prevStatus = f.status;
    const storageKey = f.storageKey;
    f.status = "deleted"; f.updatedAt = this.#iso(); this.store.put(f); // tombstone blocks links
    if (prevStatus === "pending_upload") this.quota.releaseReservation(tenantId, f.sizeBytes);
    else if (!["rejected", "expired"].includes(prevStatus)) this.quota.releaseStored(tenantId, f.sizeBytes);
    const { revokedCount } = this.links.revokeAllForFile(f.id);
    this.#audit(actorId, "file.deleted", f, { revokedLinks: revokedCount });
    // Honest: metadata is deleted here; byte deletion is the host's job.
    return { fileId: f.id, deleted: true, storageKey, bytesDeletion: "host_required", revokedLinks: revokedCount };
  }
  quotaUsage(tenantId) {
    if (!tenantId) fail("TENANT_REQUIRED", "tenantId is required");
    return this.quota.usageFor(tenantId);
  }
  setQuotaLimits(tenantId, limits) { return this.quota.setLimits(tenantId, limits); }
  auditLog() { return structuredClone(this.store.audit); }
}
