// File verification service (steps 86-90): type truth + harmful-content
// decision. Fail-closed by construction:
//  - actual signature/structure decides, never the declared type;
//  - built-in inspection can only block or defer to the scanner port;
//  - "cleared" requires a named scanner, a host-verified callback, and a
//    verdict bound to the exact sha256 that was scanned;
//  - no scanner / scanner error / timeout / unverified verdict =>
//    "unavailable" (blocked, retryable), never silently cleared;
//  - infected / type-mismatch / active-content are terminal for that
//    content hash: revalidation of the same bytes is refused, so a
//    verdict cannot be laundered by asking again or another scanner.
//    Changed bytes are a new verification and void any old clearance.
import { randomUUID } from "node:crypto";
import { fail } from "../errors.js";
import { inspectBytes, sha256Hex } from "./inspect.js";

export const VERIFICATION_STATUSES = Object.freeze(
  ["queued", "running", "cleared", "blocked", "unavailable"]);
export const TERMINAL_REASONS = Object.freeze(new Set([
  "empty_file", "type_mismatch", "unrecognized_type", "active_content",
  "corrupt_file", "corrupt_archive", "trailing_data", "infected",
  "test_signature_detected", "macro_content", "dangerous_archive_entry",
  "nested_archive", "encrypted_archive", "unsafe_archive_path",
  "archive_too_many_entries", "archive_bomb_suspect",
]));

const MESSAGES = {
  queued:      { bn: "যাচাই চলছে — ফাইলটি এখনো ব্যবহার করা যাবে না", en: "Verification in progress — file not usable yet" },
  running:     { bn: "যাচাই চলছে — ফাইলটি এখনো ব্যবহার করা যাবে না", en: "Verification in progress — file not usable yet" },
  cleared:     { bn: "যাচাই সম্পন্ন — ফাইলটি ব্যবহারযোগ্য", en: "Verified — file is usable" },
  blocked:     { bn: "ফাইলটি আটকানো হয়েছে — ব্যবহার করা যাবে না", en: "File blocked — not usable" },
  unavailable: { bn: "যাচাই সম্পন্ন হয়নি — ফাইলটি আটকানো আছে, পরে আবার চেষ্টা করুন", en: "Verification incomplete — file stays blocked, retry later" },
  unknown:     { bn: "যাচাইয়ের অবস্থা অজানা — ফাইলটি আটকানো ধরে নিন", en: "Verification state unknown — treat file as blocked" },
};
export const statusMessage = (status, locale = "bn") =>
  (MESSAGES[status] ?? MESSAGES.unknown)[locale === "en" ? "en" : "bn"];

export class FileVerificationService {
  constructor({ scanner = null, now = () => Date.now(), idGen = () => randomUUID(),
                maxAttempts = 3, scanTimeoutMs = 30_000, revalidateCooldownMs = 60_000,
                maxManualRevalidations = 10 } = {}) {
    this.scanner = scanner; // port: async scan({fileId, sha256, bytes}) -> verdict
    this.now = now; this.idGen = idGen;
    this.maxAttempts = maxAttempts; this.scanTimeoutMs = scanTimeoutMs;
    this.revalidateCooldownMs = revalidateCooldownMs;
    this.maxManualRevalidations = maxManualRevalidations;
    this.records = new Map(); // fileId -> record (bytes kept only until terminal/cleared)
    this.auditLog = [];
  }
  setScanner(scanner) { this.scanner = scanner; }
  #iso = () => new Date(this.now()).toISOString();
  #audit(actor, action, rec, detail = {}) {
    this.auditLog.push({ actor, action, tenantId: rec.tenantId, fileId: rec.fileId,
      sha256: rec.sha256, at: this.#iso(), ...detail });
  }

  /**
   * Register an uploaded file for verification. Idempotent for the same
   * fileId + content hash. Different bytes under the same fileId void any
   * prior clearance and start a fresh verification.
   */
  enqueue({ tenantId, ownerId, fileId, filename, declaredExtension, visibility = "private", bytes } = {}) {
    if (!tenantId || !ownerId || !fileId)
      fail("VERIFICATION_INPUT_INVALID", "tenantId, ownerId and fileId are required", { statusCode: 422 });
    if (!(bytes instanceof Uint8Array))
      fail("VERIFICATION_INPUT_INVALID", "actual file bytes are required; declaration alone is never verified", { statusCode: 422 });
    if (!["private", "tenant"].includes(visibility))
      fail("VERIFICATION_INPUT_INVALID", "visibility must be private or tenant", { statusCode: 422 });
    const sha256 = sha256Hex(bytes);
    const existing = this.records.get(fileId);
    if (existing) {
      if (existing.tenantId !== tenantId)
        fail("FILE_NOT_FOUND", "file not found", { statusCode: 404 }); // no cross-tenant existence leak
      if (existing.sha256 === sha256)
        return { verification: this.#view(existing), deduplicated: true };
      // Bytes changed: old verdict (even cleared) no longer applies.
      this.#audit(ownerId, "verification.superseded", existing, { newSha256: sha256 });
    }
    const rec = { jobId: this.idGen(), tenantId, ownerId, fileId,
      filename: String(filename ?? ""), declaredExtension: String(declaredExtension ?? "").toLowerCase(),
      visibility, sha256, sizeBytes: bytes.length, bytes,
      status: "queued", reason: null, detectedType: null, scanner: null,
      scannedAt: null, scanDetail: null, attempts: 0, manualRevalidations: 0,
      lastManualAt: null, nextAttemptAt: null, createdAt: this.#iso(), updatedAt: this.#iso() };
    this.records.set(fileId, rec);
    this.#audit(ownerId, "verification.queued", rec);
    return { verification: this.#view(rec), deduplicated: false };
  }

  /** Process one due queued job. Returns the record view or null. */
  async processNext() {
    const rec = [...this.records.values()]
      .filter((r) => r.status === "queued" && (r.nextAttemptAt == null || r.nextAttemptAt <= this.now()))
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt))[0];
    if (!rec) return null;
    rec.status = "running"; rec.updatedAt = this.#iso();
    const inspected = inspectBytes(rec.bytes, rec.declaredExtension);
    if (!inspected.ok) return this.#finish(rec, "blocked", inspected.reason);
    rec.detectedType = inspected.detected;
    if (!this.scanner || typeof this.scanner.scan !== "function") {
      // Honest blocked state; does not burn an attempt.
      rec.status = "unavailable"; rec.reason = "scanner_not_configured";
      rec.updatedAt = this.#iso();
      this.#audit("system", "verification.unavailable", rec, { reason: rec.reason });
      return this.#view(rec);
    }
    let verdict;
    try {
      verdict = await Promise.race([
        this.scanner.scan({ fileId: rec.fileId, tenantId: rec.tenantId, sha256: rec.sha256, bytes: rec.bytes }),
        new Promise((_, reject) => setTimeout(() => reject(new Error("scan_timeout")), this.scanTimeoutMs).unref?.()),
      ]);
    } catch {
      return this.#scanFailed(rec, "scanner_error");
    }
    if (!verdict || verdict.signatureVerified !== true || !verdict.scanner
        || !["clean", "infected"].includes(verdict.verdict))
      return this.#scanFailed(rec, "scanner_unverified_verdict");
    if (verdict.scannedSha256 !== rec.sha256)
      return this.#scanFailed(rec, "scanner_hash_mismatch");
    rec.scanner = String(verdict.scanner).slice(0, 100);
    rec.scannedAt = this.#iso();
    rec.scanDetail = verdict.detail ? String(verdict.detail).slice(0, 500) : null; // internal only
    if (verdict.verdict === "infected") return this.#finish(rec, "blocked", "infected");
    return this.#finish(rec, "cleared", null);
  }

  async processAll(limit = 100) {
    let processed = 0;
    while (processed < limit && await this.processNext()) processed++;
    return processed;
  }

  #finish(rec, status, reason) {
    rec.status = status; rec.reason = reason; rec.nextAttemptAt = null;
    rec.updatedAt = this.#iso(); rec.bytes = null; // verdict bound to hash; drop bytes
    this.#audit("system", `verification.${status}`, rec, { reason });
    return this.#view(rec);
  }
  #scanFailed(rec, reason) {
    rec.attempts++;
    rec.status = "unavailable"; rec.reason = reason; rec.updatedAt = this.#iso();
    rec.nextAttemptAt = rec.attempts >= this.maxAttempts
      ? null : this.now() + 30_000 * 2 ** (rec.attempts - 1);
    if (rec.nextAttemptAt != null) rec.status = "queued"; // auto-retry, still blocked meanwhile
    this.#audit("system", "verification.unavailable", rec, { reason, attempts: rec.attempts });
    return this.#view(rec);
  }

  #visible(tenantId, actorId, fileId, isAdmin) {
    const rec = this.records.get(fileId);
    if (!rec || rec.tenantId !== tenantId) fail("FILE_NOT_FOUND", "file not found", { statusCode: 404 });
    if (!isAdmin && rec.ownerId !== actorId && rec.visibility !== "tenant")
      fail("FILE_NOT_FOUND", "file not found", { statusCode: 404 });
    return rec;
  }

  getStatus({ tenantId, actorId, fileId, isAdmin = false, locale = "bn" } = {}) {
    return this.#view(this.#visible(tenantId, actorId, fileId, isAdmin), locale);
  }

  /**
   * Manual revalidation: only from unavailable (scanner was absent/failed).
   * Terminal blocks and cleared files refuse; cooldown + cap stop abuse.
   * Host must re-supply bytes if they were dropped after a terminal state —
   * for unavailable they are retained.
   */
  revalidate({ tenantId, actorId, fileId, isAdmin = false } = {}) {
    const rec = this.#visible(tenantId, actorId, fileId, isAdmin);
    if (!isAdmin && rec.ownerId !== actorId)
      fail("FILE_FORBIDDEN", "only the owner or an admin can revalidate", { statusCode: 403 });
    if (rec.status === "cleared" || rec.status === "blocked")
      fail("REVALIDATION_NOT_ALLOWED",
        rec.status === "cleared" ? "file already verified for this content"
          : "blocked content cannot be revalidated; upload a corrected file",
        { statusCode: 409 });
    if (rec.status === "queued" || rec.status === "running")
      return { verification: this.#view(rec), deduplicated: true };
    if (!rec.bytes)
      fail("CONTENT_BYTES_REQUIRED", "actual file bytes must be re-supplied for revalidation", { statusCode: 409 });
    if (rec.manualRevalidations >= this.maxManualRevalidations)
      fail("REVALIDATION_LIMIT", "manual revalidation limit reached", { statusCode: 429 });
    if (rec.lastManualAt != null && this.now() - rec.lastManualAt < this.revalidateCooldownMs)
      fail("REVALIDATION_COOLDOWN", "wait before revalidating again", { statusCode: 429 });
    rec.manualRevalidations++; rec.lastManualAt = this.now();
    rec.attempts = 0; rec.status = "queued"; rec.reason = null; rec.nextAttemptAt = null;
    rec.updatedAt = this.#iso();
    this.#audit(actorId, "verification.revalidate_requested", rec);
    return { verification: this.#view(rec), deduplicated: false };
  }

  /**
   * The gate every download/preview/link path must call. Throws unless the
   * file is cleared for the exact content hash being served.
   * `hostObservedHash` must be true ONLY when currentSha256 was computed
   * by the host from the stored bytes/record — never for a hash a client
   * supplied. Only a host-observed mismatch may mark content_changed;
   * an untrusted mismatch is a plain 403 that mutates nothing.
   */
  assertUsable({ tenantId, actorId, fileId, isAdmin = false, currentSha256 = null,
                 hostObservedHash = false } = {}) {
    const rec = this.#visible(tenantId, actorId, fileId, isAdmin);
    if (currentSha256 != null && currentSha256 !== rec.sha256
        && hostObservedHash !== true) {
      // Untrusted (client-supplied) hash: refuse this call only. It is
      // NOT evidence the stored bytes changed, so the record, its
      // verdict and any retained bytes stay exactly as they were —
      // otherwise anyone who can view a cleared file could destroy
      // its clearance with one request carrying a wrong hash.
      fail("FILE_NOT_VERIFIED", "supplied content hash does not match the verified content",
        { statusCode: 403, details: { status: rec.status, reason: "hash_mismatch" } });
    }
    if (currentSha256 != null && currentSha256 !== rec.sha256) {
      // Bytes for the new content are not held here: unavailable until the
      // host re-enqueues the actual bytes (never verify a hash alone).
      rec.status = "unavailable"; rec.reason = "content_changed"; rec.scanner = null; rec.bytes = null;
      rec.scannedAt = null; rec.updatedAt = this.#iso();
      this.#audit(actorId, "verification.content_changed", rec);
      fail("FILE_NOT_VERIFIED", "file content changed since verification; blocked until re-verified",
        { statusCode: 403, details: { status: rec.status, reason: rec.reason } });
    }
    if (rec.status !== "cleared")
      fail("FILE_NOT_VERIFIED", statusMessage(rec.status, "en"),
        { statusCode: 403, details: { status: rec.status, reason: rec.reason } });
    return { fileId: rec.fileId, sha256: rec.sha256, cleared: true };
  }

  /** Ops-only internal view (scanner detail); never a user API response. */
  opsInspect({ fileId, role } = {}) {
    if (!["ops", "system"].includes(role))
      fail("FILE_FORBIDDEN", "ops role required", { statusCode: 403 });
    const rec = this.records.get(fileId);
    if (!rec) fail("FILE_NOT_FOUND", "file not found", { statusCode: 404 });
    const { bytes, ...rest } = rec;
    return { ...rest, audit: this.auditLog.filter((a) => a.fileId === fileId) };
  }

  #view(rec, locale = "bn") {
    // No storage key, no scanner detail/threat name, no bytes: a blocked
    // file leaks nothing beyond its reason category to its owner.
    return { fileId: rec.fileId, status: rec.status, reason: rec.reason,
      detectedType: rec.detectedType, declaredExtension: rec.declaredExtension,
      sha256: rec.sha256, sizeBytes: rec.sizeBytes,
      canDownload: rec.status === "cleared",
      canRevalidate: rec.status === "unavailable",
      message: statusMessage(rec.status, locale),
      messages: { bn: statusMessage(rec.status, "bn"), en: statusMessage(rec.status, "en") },
      updatedAt: rec.updatedAt };
  }
}
