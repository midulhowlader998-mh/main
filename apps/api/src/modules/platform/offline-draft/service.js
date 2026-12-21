// Offline drafts (steps 371-375): DraftStore (device side) and the
// server SyncEngine. Honesty rules enforced here, not on screen:
//  - Every sync attempt is recorded in the queue FIRST; the receipt
//    reports the recorded outcome (queued / retryable_failed /
//    conflict / synced / failed). Queued is never "saved", and a
//    synced draft is never a final submission (isFinalSubmission is
//    always false; submission is a separate step outside this module).
//  - A stale base version never overwrites a newer server version:
//    it becomes a recorded conflict holding BOTH contents until the
//    owner chooses. Nothing is silently deleted.
//  - Replaying the same clientMutationId is idempotent; reusing it
//    with different content is rejected as tampering.
//  - Drafts are owner-only inside a tenant: another user, another
//    tenant, or an admin reading someone else's draft gets the same
//    NOT_FOUND as a draft that does not exist.
//  - Encryption at rest is claimed only when a key is configured:
//    with a 32-byte key, content is stored AES-256-GCM ciphertext
//    only; without one, encryptionAtRest is reported false.
// Ordering uses a monotonic sequence, never wall-clock claims.
import { createCipheriv, createDecipheriv, createHash, randomBytes, randomUUID } from "node:crypto";

export class OfflineDraftError extends Error {
  constructor(code, details) {
    super(code);
    this.name = "OfflineDraftError";
    this.code = code;
    if (details) this.details = details;
  }
}
const fail = (code, details) => { throw new OfflineDraftError(code, details); };

export const DRAFT_KINDS = Object.freeze(["answer", "comment", "post", "message", "note"]);
export const DRAFT_ROLES = Object.freeze(
  ["student", "teacher", "guardian", "creator", "institution_admin", "platform_admin"]);
export const QUEUE_STATUSES = Object.freeze(
  ["queued", "retryable_failed", "synced", "conflict", "failed"]);
export const RESOLVE_CHOICES = Object.freeze(
  ["keep_mine", "keep_server", "keep_both", "merged"]);
export const MAX_CONTENT_BYTES = 100_000;

const ID_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{2,127}$/;
const TARGET_RE = /^[A-Za-z0-9][A-Za-z0-9/_-]{0,127}$/;
const HASH_RE = /^[0-9a-f]{64}$/;

export const contentHash = (content) =>
  createHash("sha256").update(content, "utf8").digest("hex");

function parseKey(key) {
  if (key == null) return null;
  let buf = null;
  if (Buffer.isBuffer(key)) buf = key;
  else if (typeof key === "string" && /^[0-9a-fA-F]{64}$/.test(key))
    buf = Buffer.from(key, "hex");
  else if (typeof key === "string") {
    try { buf = Buffer.from(key, "base64"); } catch { buf = null; }
  }
  if (!buf || buf.length !== 32) fail("VALIDATION_FAILED", { field: "encryptionKey" });
  return buf;
}
function seal(key, content) {
  if (!key) return { mode: "plain", data: content };
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  const data = Buffer.concat([cipher.update(content, "utf8"), cipher.final()]);
  return { mode: "aes-256-gcm", iv: iv.toString("base64"),
    tag: cipher.getAuthTag().toString("base64"), data: data.toString("base64") };
}
function unseal(key, sealed) {
  if (sealed.mode === "plain") return sealed.data;
  if (!key) fail("VALIDATION_FAILED", { field: "encryptionKey" });
  const decipher = createDecipheriv("aes-256-gcm", key, Buffer.from(sealed.iv, "base64"));
  decipher.setAuthTag(Buffer.from(sealed.tag, "base64"));
  return Buffer.concat(
    [decipher.update(Buffer.from(sealed.data, "base64")), decipher.final()]).toString("utf8");
}

function checkActor(actor) {
  if (!actor?.accountId || !actor?.tenantId) fail("UNAUTHENTICATED");
  if (!ID_RE.test(String(actor.accountId)) || !ID_RE.test(String(actor.tenantId)))
    fail("UNAUTHENTICATED");
  if (!DRAFT_ROLES.includes(actor.role)) fail("FORBIDDEN");
  return { accountId: String(actor.accountId), tenantId: String(actor.tenantId), role: actor.role };
}
function checkContent(content) {
  if (typeof content !== "string") fail("VALIDATION_FAILED", { field: "content" });
  if (Buffer.byteLength(content, "utf8") > MAX_CONTENT_BYTES)
    fail("VALIDATION_FAILED", { field: "content", reason: "too_large" });
  return content;
}
function checkDraftInput(input = {}) {
  const { clientDraftId, kind, targetRef = null, content, deviceId } = input;
  if (!ID_RE.test(String(clientDraftId ?? "")))
    fail("VALIDATION_FAILED", { field: "clientDraftId" });
  if (!DRAFT_KINDS.includes(kind)) fail("VALIDATION_FAILED", { field: "kind" });
  if (targetRef !== null &&
      (!TARGET_RE.test(String(targetRef)) || String(targetRef).includes("..")))
    fail("VALIDATION_FAILED", { field: "targetRef" });
  if (!ID_RE.test(String(deviceId ?? ""))) fail("VALIDATION_FAILED", { field: "deviceId" });
  checkContent(content);
  return { clientDraftId: String(clientDraftId), kind,
    targetRef: targetRef === null ? null : String(targetRef),
    content, deviceId: String(deviceId) };
}

// ---------------------------------------------------------------------
// DraftStore: the device side. Records are scoped by tenant+owner, so
// another user signing in on the same device sees none of them. A
// full store rejects the new save and preserves every existing draft
// (no silent eviction). Local status only becomes "synced" from a
// server receipt that actually says synced.
// ---------------------------------------------------------------------
export function createDraftStore({ backing = new Map(), maxBytes = 2_000_000,
  maxDrafts = 200, encryptionKey = null } = {}) {
  const key = parseKey(encryptionKey);
  const scopeOf = (tenantId, ownerId) => `${tenantId}|${ownerId}`;
  const keyOf = (tenantId, ownerId, clientDraftId) =>
    `${scopeOf(tenantId, ownerId)}|${clientDraftId}`;

  function ownerDrafts(tenantId, ownerId) {
    const prefix = `${scopeOf(tenantId, ownerId)}|`;
    return [...backing.entries()].filter(([k]) => k.startsWith(prefix)).map(([, v]) => v);
  }
  function view(rec, includeContent = true) {
    return { clientDraftId: rec.clientDraftId, kind: rec.kind, targetRef: rec.targetRef,
      ...(includeContent ? { content: unseal(key, rec.sealed) } : {}),
      contentHash: rec.contentHash, baseVersion: rec.baseVersion,
      localStatus: rec.localStatus, serverVersion: rec.serverVersion,
      conflictId: rec.conflictId, encryptionAtRest: Boolean(key),
      isFinalSubmission: false };
  }
  return {
    encryptionAtRest: Boolean(key),
    saveLocal(actor, input = {}) {
      const who = checkActor(actor);
      const draft = checkDraftInput(input);
      const baseVersion = input.baseVersion ?? 0;
      if (!Number.isInteger(baseVersion) || baseVersion < 0)
        fail("VALIDATION_FAILED", { field: "baseVersion" });
      const k = keyOf(who.tenantId, who.accountId, draft.clientDraftId);
      const existing = backing.get(k);
      if (existing && (existing.kind !== draft.kind || existing.targetRef !== draft.targetRef))
        fail("VALIDATION_FAILED", { field: "clientDraftId", reason: "identity_mismatch" });
      const bytes = Buffer.byteLength(draft.content, "utf8");
      const mine = ownerDrafts(who.tenantId, who.accountId);
      const usedByOthers = mine.filter((r) => r.clientDraftId !== draft.clientDraftId)
        .reduce((sum, r) => sum + r.contentBytes, 0);
      if ((!existing && mine.length >= maxDrafts) || usedByOthers + bytes > maxBytes)
        fail("STORAGE_FULL", { preservedDrafts: mine.length });
      const rec = { tenantId: who.tenantId, ownerId: who.accountId, ...draft,
        content: undefined, sealed: seal(key, draft.content),
        contentHash: contentHash(draft.content), contentBytes: bytes,
        baseVersion, localStatus: "local_only",
        serverVersion: existing?.serverVersion ?? null, conflictId: null };
      delete rec.content;
      backing.set(k, rec);
      return view(rec);
    },
    listLocal(actor) {
      const who = checkActor(actor);
      return ownerDrafts(who.tenantId, who.accountId).map((r) => view(r, false));
    },
    getLocal(actor, clientDraftId) {
      const who = checkActor(actor);
      const rec = backing.get(keyOf(who.tenantId, who.accountId, String(clientDraftId)));
      if (!rec) fail("NOT_FOUND");
      return view(rec);
    },
    removeLocal(actor, clientDraftId) {
      const who = checkActor(actor);
      const k = keyOf(who.tenantId, who.accountId, String(clientDraftId));
      if (!backing.delete(k)) fail("NOT_FOUND");
      return { removed: true, clientDraftId: String(clientDraftId) };
    },
    // Only a real server receipt may move local status; a queued or
    // failed receipt keeps the draft honestly unsynced on the device.
    markSyncOutcome(actor, clientDraftId, receipt = {}) {
      const who = checkActor(actor);
      const rec = backing.get(keyOf(who.tenantId, who.accountId, String(clientDraftId)));
      if (!rec) fail("NOT_FOUND");
      if (!QUEUE_STATUSES.includes(receipt.status))
        fail("VALIDATION_FAILED", { field: "receipt.status" });
      if (receipt.status === "synced") {
        rec.localStatus = "synced";
        rec.serverVersion = receipt.serverVersion ?? rec.serverVersion;
        rec.baseVersion = rec.serverVersion ?? rec.baseVersion;
        rec.conflictId = null;
      } else if (receipt.status === "conflict") {
        rec.localStatus = "conflict";
        rec.conflictId = receipt.conflictId ?? null;
      } else {
        rec.localStatus = receipt.status; // queued / retryable_failed / failed
      }
      return view(rec, false);
    },
  };
}

// ---------------------------------------------------------------------
// Server SyncEngine. The store is injectable so the host can persist
// it; the default in-memory store is a real recorded queue for this
// process, and wiring/persistence is the Coordinator's step.
// ---------------------------------------------------------------------
export function createMemoryOfflineDraftStore() {
  return { drafts: new Map(), queue: [], conflicts: new Map(), audit: [], seq: 0 };
}

export function createOfflineDraftService({ store = createMemoryOfflineDraftStore(),
  encryptionKey = null, applyHook = null } = {}) {
  const key = parseKey(encryptionKey);
  const nextSeq = () => ++store.seq;
  const draftKey = (tenantId, ownerId, clientDraftId) =>
    `${tenantId}|${ownerId}|${clientDraftId}`;

  function audit(type, who, fields = {}) {
    store.audit.push({ seq: nextSeq(), type, tenantId: who.tenantId,
      ownerId: who.accountId, ...fields }); // never content
  }
  function receipt(entry, extra = {}) {
    return { queueId: entry.queueId, clientDraftId: entry.clientDraftId,
      clientMutationId: entry.clientMutationId, status: entry.status,
      serverVersion: entry.resultingVersion, conflictId: entry.conflictId,
      attempts: entry.attempts, errorCode: entry.errorCode,
      applied: entry.status === "synced",
      recordedOnServer: true, isFinalSubmission: false,
      encryptionAtRest: Boolean(key), ...extra };
  }
  function draftView(rec, includeContent) {
    return { draftId: rec.draftId, clientDraftId: rec.clientDraftId, kind: rec.kind,
      targetRef: rec.targetRef, version: rec.version, contentHash: rec.contentHash,
      ...(includeContent ? { content: unseal(key, rec.sealed) } : {}),
      lastDeviceId: rec.lastDeviceId, isFinalSubmission: false };
  }

  function processEntry(entry) {
    if (!["queued", "retryable_failed"].includes(entry.status)) return entry;
    const blockedBy = store.queue.find((e) => e.seq < entry.seq &&
      e.tenantId === entry.tenantId && e.ownerId === entry.ownerId &&
      e.clientDraftId === entry.clientDraftId &&
      ["queued", "retryable_failed"].includes(e.status));
    if (blockedBy) { entry.status = "queued"; return entry; } // order preserved
    entry.attempts += 1;
    const who = { tenantId: entry.tenantId, accountId: entry.ownerId };
    try { if (applyHook) applyHook({ queueId: entry.queueId,
      clientDraftId: entry.clientDraftId, attempts: entry.attempts }); }
    catch {
      entry.status = "retryable_failed";
      entry.errorCode = "SYNC_APPLY_FAILED";
      audit("sync_retryable_failed", who, { queueId: entry.queueId,
        clientDraftId: entry.clientDraftId, attempts: entry.attempts });
      return entry;
    }
    const k = draftKey(entry.tenantId, entry.ownerId, entry.clientDraftId);
    const existing = store.drafts.get(k);
    if (!existing) {
      if (entry.baseVersion !== 0) {
        entry.status = "failed"; entry.errorCode = "BASE_VERSION_AHEAD";
        audit("sync_failed", who, { queueId: entry.queueId,
          clientDraftId: entry.clientDraftId, errorCode: entry.errorCode });
        return entry;
      }
      store.drafts.set(k, { draftId: randomUUID(), tenantId: entry.tenantId,
        ownerId: entry.ownerId, clientDraftId: entry.clientDraftId, kind: entry.kind,
        targetRef: entry.targetRef, version: 1, sealed: entry.sealed,
        contentHash: entry.contentHash, lastDeviceId: entry.deviceId });
      entry.status = "synced"; entry.resultingVersion = 1; entry.errorCode = null;
      audit("sync_applied", who, { queueId: entry.queueId,
        clientDraftId: entry.clientDraftId, version: 1 });
      return entry;
    }
    if (existing.contentHash === entry.contentHash) {
      entry.status = "synced"; entry.resultingVersion = existing.version;
      entry.errorCode = null;
      audit("sync_duplicate_content", who, { queueId: entry.queueId,
        clientDraftId: entry.clientDraftId, version: existing.version });
      return entry;
    }
    if (entry.baseVersion === existing.version) {
      existing.version += 1;
      existing.sealed = entry.sealed;
      existing.contentHash = entry.contentHash;
      existing.lastDeviceId = entry.deviceId;
      entry.status = "synced"; entry.resultingVersion = existing.version;
      entry.errorCode = null;
      audit("sync_applied", who, { queueId: entry.queueId,
        clientDraftId: entry.clientDraftId, version: existing.version });
      return entry;
    }
    if (entry.baseVersion < existing.version) {
      const conflict = { conflictId: randomUUID(), tenantId: entry.tenantId,
        ownerId: entry.ownerId, clientDraftId: entry.clientDraftId,
        baseVersion: entry.baseVersion, serverVersion: existing.version,
        serverSealed: existing.sealed, serverHash: existing.contentHash,
        clientSealed: entry.sealed, clientHash: entry.contentHash,
        deviceId: entry.deviceId, status: "open", resolution: null,
        resolvedVersion: null, copyClientDraftId: null, seq: nextSeq() };
      store.conflicts.set(conflict.conflictId, conflict);
      entry.status = "conflict"; entry.conflictId = conflict.conflictId;
      entry.resultingVersion = existing.version; entry.errorCode = null;
      audit("conflict_created", who, { queueId: entry.queueId,
        clientDraftId: entry.clientDraftId, conflictId: conflict.conflictId,
        serverVersion: existing.version, baseVersion: entry.baseVersion });
      return entry;
    }
    entry.status = "failed"; entry.errorCode = "BASE_VERSION_AHEAD";
    audit("sync_failed", who, { queueId: entry.queueId,
      clientDraftId: entry.clientDraftId, errorCode: entry.errorCode });
    return entry;
  }

  return {
    encryptionAtRest: Boolean(key),

    // Record first, then attempt. Client claims in the payload
    // (status/submitted/version/owner fields) are ignored: the
    // server decides status from baseVersion + content hash only.
    submitForSync(actor, input = {}, { process = true } = {}) {
      const who = checkActor(actor);
      const draft = checkDraftInput(input);
      const { clientMutationId, baseVersion, checksum = null } = input;
      if (!ID_RE.test(String(clientMutationId ?? "")))
        fail("VALIDATION_FAILED", { field: "clientMutationId" });
      if (!Number.isInteger(baseVersion) || baseVersion < 0)
        fail("VALIDATION_FAILED", { field: "baseVersion" });
      const hash = contentHash(draft.content);
      if (checksum !== null && (!HASH_RE.test(String(checksum)) || checksum !== hash)) {
        audit("sync_rejected", who, { clientDraftId: draft.clientDraftId,
          errorCode: "CHECKSUM_MISMATCH" });
        fail("CHECKSUM_MISMATCH");
      }
      const replay = store.queue.find((e) => e.tenantId === who.tenantId &&
        e.ownerId === who.accountId && e.clientMutationId === String(clientMutationId));
      if (replay) {
        if (replay.clientDraftId !== draft.clientDraftId ||
            replay.contentHash !== hash || replay.baseVersion !== baseVersion) {
          audit("sync_rejected", who, { clientDraftId: draft.clientDraftId,
            errorCode: "IDEMPOTENCY_CONFLICT" });
          fail("IDEMPOTENCY_CONFLICT");
        }
        return receipt(replay, { replayed: true });
      }
      const existing = store.drafts.get(
        draftKey(who.tenantId, who.accountId, draft.clientDraftId));
      if (existing && (existing.kind !== draft.kind ||
          existing.targetRef !== draft.targetRef))
        fail("VALIDATION_FAILED", { field: "clientDraftId", reason: "identity_mismatch" });
      const entry = { queueId: randomUUID(), seq: nextSeq(), tenantId: who.tenantId,
        ownerId: who.accountId, clientDraftId: draft.clientDraftId,
        clientMutationId: String(clientMutationId), kind: draft.kind,
        targetRef: draft.targetRef, deviceId: draft.deviceId, baseVersion,
        sealed: seal(key, draft.content), contentHash: hash,
        status: "queued", attempts: 0, resultingVersion: null,
        conflictId: null, errorCode: null };
      store.queue.push(entry);
      audit("sync_queued", who, { queueId: entry.queueId,
        clientDraftId: entry.clientDraftId, baseVersion });
      if (process) processEntry(entry);
      return receipt(entry);
    },

    // Host/worker drain, optionally scoped to one actor. Returns
    // counted outcomes; retryable entries stay recorded for retry.
    processQueue(actor = null) {
      const who = actor ? checkActor(actor) : null;
      const counts = { attempted: 0, synced: 0, conflict: 0,
        retryable_failed: 0, failed: 0, stillQueued: 0 };
      for (const entry of [...store.queue].sort((a, b) => a.seq - b.seq)) {
        if (who && (entry.tenantId !== who.tenantId || entry.ownerId !== who.accountId))
          continue;
        if (!["queued", "retryable_failed"].includes(entry.status)) continue;
        const before = entry.attempts;
        processEntry(entry);
        if (entry.attempts > before) counts.attempted += 1;
        if (entry.status === "queued") counts.stillQueued += 1;
        else counts[entry.status] += 1;
      }
      return counts;
    },

    status(actor, { includeContent = false } = {}) {
      const who = checkActor(actor);
      const drafts = [...store.drafts.values()]
        .filter((d) => d.tenantId === who.tenantId && d.ownerId === who.accountId)
        .map((d) => draftView(d, includeContent));
      const queue = store.queue
        .filter((e) => e.tenantId === who.tenantId && e.ownerId === who.accountId)
        .map((e) => receipt(e));
      const conflicts = [...store.conflicts.values()]
        .filter((c) => c.tenantId === who.tenantId && c.ownerId === who.accountId)
        .map((c) => ({ conflictId: c.conflictId, clientDraftId: c.clientDraftId,
          baseVersion: c.baseVersion, serverVersion: c.serverVersion,
          status: c.status, resolution: c.resolution }));
      const queueCounts = Object.fromEntries(QUEUE_STATUSES.map((s) =>
        [s, queue.filter((e) => e.status === s).length]));
      return { drafts, queue, conflicts, queueCounts,
        openConflicts: conflicts.filter((c) => c.status === "open").length,
        totalDrafts: drafts.length, encryptionAtRest: Boolean(key),
        isFinalSubmission: false };
    },

    getConflict(actor, conflictId) {
      const who = checkActor(actor);
      const c = store.conflicts.get(String(conflictId));
      if (!c || c.tenantId !== who.tenantId || c.ownerId !== who.accountId)
        fail("NOT_FOUND"); // same answer whether it exists or not
      return { conflictId: c.conflictId, clientDraftId: c.clientDraftId,
        baseVersion: c.baseVersion, serverVersion: c.serverVersion,
        status: c.status, resolution: c.resolution,
        serverContent: unseal(key, c.serverSealed),
        clientContent: unseal(key, c.clientSealed),
        isFinalSubmission: false };
    },

    resolveConflict(actor, input = {}) {
      const who = checkActor(actor);
      const { conflictId, choice, mergedContent = null } = input;
      if (!RESOLVE_CHOICES.includes(choice))
        fail("VALIDATION_FAILED", { field: "choice" });
      const c = store.conflicts.get(String(conflictId));
      if (!c || c.tenantId !== who.tenantId || c.ownerId !== who.accountId)
        fail("NOT_FOUND");
      if (c.status === "resolved") {
        if (c.resolution === choice)
          return { conflictId: c.conflictId, status: "resolved", resolution: choice,
            serverVersion: c.resolvedVersion, copyClientDraftId: c.copyClientDraftId,
            replayed: true, isFinalSubmission: false };
        fail("CONFLICT_ALREADY_RESOLVED");
      }
      const k = draftKey(who.tenantId, who.accountId, c.clientDraftId);
      const existing = store.drafts.get(k);
      if (!existing) fail("NOT_FOUND");
      // Overwriting choices are refused if the server moved again
      // after the conflict was recorded: the owner must re-review
      // the newest version instead of clobbering it unseen.
      if (["keep_mine", "merged"].includes(choice) &&
          existing.version !== c.serverVersion)
        fail("CONFLICT_STALE", { serverVersion: existing.version });
      let copyClientDraftId = null;
      if (choice === "keep_mine") {
        existing.version += 1; existing.sealed = c.clientSealed;
        existing.contentHash = c.clientHash; existing.lastDeviceId = c.deviceId;
      } else if (choice === "merged") {
        checkContent(mergedContent);
        existing.version += 1; existing.sealed = seal(key, mergedContent);
        existing.contentHash = contentHash(mergedContent);
        existing.lastDeviceId = c.deviceId;
      } else if (choice === "keep_both") {
        copyClientDraftId = `${c.clientDraftId}-copy-${nextSeq()}`.slice(0, 128);
        store.drafts.set(draftKey(who.tenantId, who.accountId, copyClientDraftId),
          { draftId: randomUUID(), tenantId: who.tenantId, ownerId: who.accountId,
            clientDraftId: copyClientDraftId, kind: existing.kind,
            targetRef: existing.targetRef, version: 1, sealed: c.clientSealed,
            contentHash: c.clientHash, lastDeviceId: c.deviceId });
      }
      // keep_server: server content stands; the client revision stays
      // in the resolved conflict record, never silently destroyed.
      c.status = "resolved"; c.resolution = choice;
      c.resolvedVersion = existing.version; c.copyClientDraftId = copyClientDraftId;
      audit("conflict_resolved", who, { conflictId: c.conflictId,
        clientDraftId: c.clientDraftId, resolution: choice,
        serverVersion: existing.version });
      return { conflictId: c.conflictId, status: "resolved", resolution: choice,
        serverVersion: existing.version, copyClientDraftId,
        isFinalSubmission: false };
    },

    auditFor(actor) {
      const who = checkActor(actor);
      return store.audit
        .filter((a) => a.tenantId === who.tenantId && a.ownerId === who.accountId)
        .map((a) => ({ ...a }));
    },
  };
}
