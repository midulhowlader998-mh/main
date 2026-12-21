import { randomUUID } from "node:crypto";
import { fail } from "../errors.js";
import { validateContextDeclaration } from "./contexts.js";
import { assertStoragePort } from "./storage.js";

// ধাপ 81–85 ফাইল আপলোড স্তর। বিদ্যমান FilesService (মেটাডেটা/কোটা/স্ক্যান
// অবস্থা) ও হোস্টের storage adapter-এর উপর বসে; দুটোরই ভিতরের নিয়ম
// এখানে বদলানো হয় না (ফাইল যাচাই 86–90 সমান্তরাল বিষয় — এখানে শুধু
// interface: সম্পূর্ণ আপলোড "যাচাই বাকি" থাকে, usable কেবল তখনই যখন
// FilesService-এর view downloadable বলে, অর্থাৎ যাচাই ছাড় দিয়েছে)।
//
// সৎ অবস্থা: storage না থাকলে start-ই 503 STORAGE_NOT_CONFIGURED এবং
// কোনো নথি তৈরি হয় না। অর্ধেক আপলোড কখনো usable নয়; বাতিল/মেয়াদ/
// ব্যর্থতায় storage-এর অর্ধেক বাইট মুছে ফেলার চেষ্টা হয় এবং নথি
// expired/rejected থাকে — নথি ও বাইটের অসঙ্গতি লুকানো হয় না।
export const UPLOAD_STATES = Object.freeze(
  ["uploading", "completed_pending_verification", "cancelled", "failed", "expired"]);

export class UploadService {
  constructor({ files, storage = null, now = () => Date.now(),
                idGen = () => randomUUID(), maxActivePerOwner = 5,
                sessionTtlSeconds = 3600, maxChunkBytes = 8 * 1024 * 1024 } = {}) {
    if (!files) fail("FILES_PORT_REQUIRED", "a FilesService port is required", { statusCode: 500 });
    this.files = files;
    this.storage = assertStoragePort(storage);
    this.now = now; this.idGen = idGen;
    this.maxActivePerOwner = maxActivePerOwner;
    this.sessionTtlSeconds = sessionTtlSeconds;
    this.maxChunkBytes = maxChunkBytes;
    this.sessions = new Map();   // uploadId -> session (storageKey internal only)
    this.byIdempotency = new Map();
    this.audit = [];
  }
  #iso(ms = this.now()) { return new Date(ms).toISOString(); }
  #log(actorId, action, s, detail = {}) {
    this.audit.push({ at: this.#iso(), actorId: actorId ?? null, action,
      tenantId: s?.tenantId ?? null, uploadId: s?.id ?? null, fileId: s?.fileId ?? null, detail });
  }
  storageStatus() { return this.storage.status(); }
  #requireActor(tenantId, actorId) {
    if (!tenantId || typeof tenantId !== "string") fail("TENANT_REQUIRED", "tenantId is required", { statusCode: 401 });
    if (!actorId || typeof actorId !== "string") fail("ACTOR_REQUIRED", "actorId is required", { statusCode: 401 });
  }
  // Owner-only, tenant-scoped: another tenant's or owner's upload is
  // indistinguishable from a missing one (no existence leak). Admins do
  // not write into someone else's upload session.
  #owned(tenantId, actorId, uploadId) {
    const s = this.sessions.get(uploadId);
    if (!s || s.tenantId !== tenantId || s.ownerId !== actorId)
      fail("UPLOAD_NOT_FOUND", "upload not found", { statusCode: 404 });
    return s;
  }
  #view(s) {
    let file = null;
    try { file = this.files.getFile({ tenantId: s.tenantId, actorId: s.ownerId, fileId: s.fileId }).file; }
    catch { file = null; }
    const usable = s.state === "completed_pending_verification" && file?.downloadable === true;
    return {
      uploadId: s.id, fileId: s.fileId, context: s.context, filename: s.filename,
      contentType: s.contentType, sizeBytes: s.sizeBytes,
      bytesReceived: s.bytesReceived,
      remainingBytes: s.sizeBytes - s.bytesReceived,
      progressPercent: s.sizeBytes === 0 ? 0
        : Math.min(100, Math.floor((s.bytesReceived / s.sizeBytes) * 100)),
      state: s.state,
      // Verification (86–90) owns the release decision; until it releases,
      // a completed upload is explicitly not usable.
      verification: file ? { fileStatus: file.status, scanStatus: file.scanStatus } : null,
      usable,
      usableBlockedReason: usable ? null
        : s.state === "uploading" ? "upload not completed"
        : s.state === "completed_pending_verification"
          ? (file?.downloadBlockedReason ?? "verification pending")
          : `upload is ${s.state}`,
      errorCode: s.errorCode, createdAt: s.createdAt, expiresAt: s.expiresAt,
      completedAt: s.completedAt,
    };
  }
  async #discard(s, state, errorCode = null) {
    s.state = state; s.errorCode = errorCode;
    try { await this.storage.abort(s.storageKey); } catch { /* surfaced via state */ }
    try {
      const f = this.files.getFile({ tenantId: s.tenantId, actorId: s.ownerId, fileId: s.fileId }).file;
      if (f.status === "pending_upload")
        await this.files.abortUpload({ tenantId: s.tenantId, actorId: s.ownerId, fileId: s.fileId });
    } catch { /* record already terminal */ }
  }
  #checkExpiry(s) {
    if (s.state === "uploading" && this.now() > Date.parse(s.expiresAt)) return true;
    return false;
  }

  async start({ tenantId, ownerId, context, filename, contentType, sizeBytes,
                sha256 = null, visibility = "private", idempotencyKey = null } = {}) {
    this.#requireActor(tenantId, ownerId);
    const decl = validateContextDeclaration({ context, filename, sizeBytes, visibility });
    const idemScope = idempotencyKey
      ? JSON.stringify([tenantId, ownerId, "upload.start", idempotencyKey]) : null;
    if (idemScope && this.byIdempotency.has(idemScope)) {
      const prior = this.sessions.get(this.byIdempotency.get(idemScope));
      if (prior && prior.tenantId === tenantId && prior.ownerId === ownerId) {
        if (prior.context !== context || prior.filename !== decl.filename ||
            prior.sizeBytes !== sizeBytes)
          fail("IDEMPOTENCY_CONFLICT",
            "idempotencyKey already used with a different upload declaration", { statusCode: 409 });
        return { upload: this.#view(prior), deduplicated: true };
      }
    }
    // Honest blocked storage: refuse BEFORE creating any record.
    const st = this.storage.status();
    if (!st.configured)
      fail("STORAGE_NOT_CONFIGURED",
        `uploads are blocked: ${st.reason ?? "object storage is not configured"}`,
        { statusCode: 503, details: { storage: st } });
    const active = [...this.sessions.values()]
      .filter((s) => s.tenantId === tenantId && s.ownerId === ownerId && s.state === "uploading").length
      + (this.pendingStarts?.get(`${tenantId}\0${ownerId}`) ?? 0);
    if (active >= this.maxActivePerOwner)
      fail("TOO_MANY_ACTIVE_UPLOADS",
        `at most ${this.maxActivePerOwner} uploads may run at once; finish or cancel one first`,
        { statusCode: 429, details: { active, limit: this.maxActivePerOwner } });
    // Reserve the active slot synchronously BEFORE awaiting the files
    // port (write-through persistence makes it async): parallel starts
    // must not all pass the cap check while initiateUpload is in flight.
    this.pendingStarts ??= new Map();
    const pendingKey = `${tenantId}\0${ownerId}`;
    this.pendingStarts.set(pendingKey, (this.pendingStarts.get(pendingKey) ?? 0) + 1);
    let initiated;
    try {
      initiated = await this.files.initiateUpload(
        { tenantId, ownerId, filename: decl.filename, contentType, sizeBytes, sha256,
          visibility, idempotencyKey });
    } finally {
      const left = (this.pendingStarts.get(pendingKey) ?? 1) - 1;
      if (left > 0) this.pendingStarts.set(pendingKey, left);
      else this.pendingStarts.delete(pendingKey);
    }
    const { file, storageKey, deduplicated } = initiated;
    if (deduplicated) {
      const existing = [...this.sessions.values()].find((s) => s.fileId === file.id);
      if (existing) return { upload: this.#view(existing), deduplicated: true };
      // Record exists but its session is gone (restart): say so honestly
      // instead of pretending bytes can still arrive.
      fail("UPLOAD_SESSION_LOST",
        "the upload record exists but its session is gone; start a new upload",
        { statusCode: 409, fileId: file.id });
    }
    const s = {
      id: this.idGen(), fileId: file.id, tenantId, ownerId, context,
      filename: decl.filename, contentType: file.contentType, sizeBytes,
      bytesReceived: 0, state: "uploading", storageKey, errorCode: null,
      createdAt: this.#iso(), completedAt: null,
      expiresAt: this.#iso(this.now() + this.sessionTtlSeconds * 1000),
    };
    // Reserve the slot synchronously BEFORE awaiting storage, so parallel
    // starts cannot all pass the active-cap / idempotency checks at once.
    this.sessions.set(s.id, s);
    if (idemScope) this.byIdempotency.set(idemScope, s.id);
    try {
      await this.storage.begin({ storageKey, declaredSizeBytes: sizeBytes, contentType: file.contentType });
    } catch (e) {
      // No half-state: roll the record and reservation back, report truth.
      this.sessions.delete(s.id);
      if (idemScope) this.byIdempotency.delete(idemScope);
      try { await this.files.abortUpload({ tenantId, actorId: ownerId, fileId: file.id }); } catch {}
      this.#log(ownerId, "upload.storage_begin_failed", s, { code: e.code ?? "STORAGE_ERROR" });
      fail(e.code ?? "STORAGE_WRITE_FAILED", e.message ?? "storage refused the upload",
        { statusCode: e.statusCode ?? 503 });
    }
    this.#log(ownerId, "upload.started", s, { context, sizeBytes });
    return { upload: this.#view(s), deduplicated: false };
  }

  async writeChunk({ tenantId, actorId, uploadId, chunk } = {}) {
    this.#requireActor(tenantId, actorId);
    const s = this.#owned(tenantId, actorId, uploadId);
    if (s.state !== "uploading")
      fail("UPLOAD_NOT_ACTIVE", `upload is ${s.state}; chunks are no longer accepted`,
        { statusCode: 409 });
    if (this.#checkExpiry(s)) {
      await this.#discard(s, "expired", "UPLOAD_EXPIRED");
      this.#log(actorId, "upload.expired", s);
      fail("UPLOAD_EXPIRED", "upload session expired; start a new upload", { statusCode: 410 });
    }
    if (!(chunk instanceof Uint8Array) || chunk.length === 0)
      fail("CHUNK_INVALID", "chunk must be non-empty bytes", { statusCode: 422 });
    if (chunk.length > this.maxChunkBytes)
      fail("CHUNK_TOO_LARGE", `chunk is ${chunk.length} bytes; limit is ${this.maxChunkBytes}`,
        { statusCode: 413, details: { limitBytes: this.maxChunkBytes } });
    if (s.bytesReceived + chunk.length > s.sizeBytes) {
      // Size-limit bypass / duplicate-chunk retry: refuse THIS chunk and
      // store nothing extra. The session survives (a network retry must
      // not kill a valid upload); excess bytes can never be stored,
      // truncated-and-called-success, or counted in progress.
      this.#log(actorId, "upload.size_bypass_blocked", s,
        { declared: s.sizeBytes, attempted: s.bytesReceived + chunk.length });
      fail("CHUNK_EXCEEDS_DECLARED",
        "chunk would exceed the declared size; nothing was stored for this chunk",
        { statusCode: 413, details: { bytesReceived: s.bytesReceived, sizeBytes: s.sizeBytes } });
    }
    // Reserve synchronously: a parallel chunk sees these bytes as taken,
    // so two full-size chunks cannot both pass and kill a valid upload.
    s.bytesReceived += chunk.length;
    try {
      await this.storage.write(s.storageKey, chunk);
    } catch (e) {
      await this.#discard(s, "failed", e.code ?? "STORAGE_WRITE_FAILED");
      this.#log(actorId, "upload.storage_write_failed", s, { code: e.code ?? null });
      fail(e.code ?? "STORAGE_WRITE_FAILED", e.message ?? "storage write failed",
        { statusCode: e.statusCode ?? 503 });
    }
    return { upload: this.#view(s) };
  }

  async complete({ tenantId, actorId, uploadId } = {}) {
    this.#requireActor(tenantId, actorId);
    const s = this.#owned(tenantId, actorId, uploadId);
    if (s.state === "completed_pending_verification")
      return { upload: this.#view(s), deduplicated: true };
    if (s.state !== "uploading")
      fail("UPLOAD_NOT_ACTIVE", `upload is ${s.state}; it cannot be completed`, { statusCode: 409 });
    if (this.#checkExpiry(s)) {
      await this.#discard(s, "expired", "UPLOAD_EXPIRED");
      fail("UPLOAD_EXPIRED", "upload session expired; start a new upload", { statusCode: 410 });
    }
    if (s.completing)
      fail("UPLOAD_COMPLETING", "completion is already in progress", { statusCode: 409 });
    if (s.bytesReceived !== s.sizeBytes)
      fail("UPLOAD_INCOMPLETE",
        `received ${s.bytesReceived} of ${s.sizeBytes} bytes; send the rest or cancel`,
        { statusCode: 409, details: { bytesReceived: s.bytesReceived, sizeBytes: s.sizeBytes } });
    s.completing = true;
    let stat;
    try { stat = await this.storage.finalize(s.storageKey); }
    catch (e) {
      await this.#discard(s, "failed", e.code ?? "STORAGE_FINALIZE_FAILED");
      fail(e.code ?? "STORAGE_FINALIZE_FAILED", e.message ?? "storage finalize failed",
        { statusCode: e.statusCode ?? 503 });
    }
    try {
      // Completion is proven by the stored bytes' own size/checksum/header,
      // re-checked by FilesService (magic bytes, declared checksum).
      await this.files.completeUpload({ tenantId, actorId, fileId: s.fileId,
        actualSizeBytes: stat.sizeBytes, actualSha256: stat.sha256,
        headerBytes: stat.headerBytes });
    } catch (e) {
      s.completing = false;
      s.state = "failed"; s.errorCode = e.code ?? "COMPLETION_REJECTED";
      try { await this.storage.remove(s.storageKey); } catch {}
      this.#log(actorId, "upload.completion_rejected", s, { code: s.errorCode });
      throw e;
    }
    s.completing = false;
    s.state = "completed_pending_verification"; s.completedAt = this.#iso();
    this.#log(actorId, "upload.completed_pending_verification", s, { sizeBytes: s.sizeBytes });
    return { upload: this.#view(s), deduplicated: false };
  }

  async cancel({ tenantId, actorId, uploadId } = {}) {
    this.#requireActor(tenantId, actorId);
    const s = this.#owned(tenantId, actorId, uploadId);
    if (s.state === "cancelled") return { upload: this.#view(s), deduplicated: true };
    if (s.state !== "uploading")
      fail("UPLOAD_NOT_ACTIVE", `upload is ${s.state}; it cannot be cancelled`, { statusCode: 409 });
    await this.#discard(s, "cancelled");
    this.#log(actorId, "upload.cancelled", s, { bytesReceived: s.bytesReceived });
    return { upload: this.#view(s), deduplicated: false };
  }

  get({ tenantId, actorId, uploadId } = {}) {
    this.#requireActor(tenantId, actorId);
    return { upload: this.#view(this.#owned(tenantId, actorId, uploadId)) };
  }
  listMine({ tenantId, actorId, state = null } = {}) {
    this.#requireActor(tenantId, actorId);
    if (state !== null && !UPLOAD_STATES.includes(state))
      fail("UPLOAD_STATE_INVALID", `state must be one of ${UPLOAD_STATES.join(", ")}`, { statusCode: 422 });
    const uploads = [...this.sessions.values()]
      .filter((s) => s.tenantId === tenantId && s.ownerId === actorId &&
                     (state === null || s.state === state))
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
      .map((s) => this.#view(s));
    return { uploads, count: uploads.length };
  }
  async sweepExpired() {
    let expired = 0;
    for (const s of this.sessions.values())
      if (this.#checkExpiry(s)) { await this.#discard(s, "expired", "UPLOAD_EXPIRED"); expired++; }
    return { expired };
  }
  auditLog() { return structuredClone(this.audit); }
}
