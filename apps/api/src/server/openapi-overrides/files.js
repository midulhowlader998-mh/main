/**
 * files core-route OpenAPI schema overrides (27 operations,
 * Wave 29). Read from server/infra-wiring.js (body/query picks,
 * storageKey stripping, host-port 503s, error status map) and
 * modules/files service.js / validation.js / quota.js /
 * signed-links.js / kill-switch.js.
 *
 * Honest defaults of the wired app: file bytes never pass through
 * this JSON server and no host port is injected, so complete is
 * 503 UPLOAD_TRANSFER_NOT_CONFIGURED, the scanner callback is
 * 503 SCANNER_NOT_CONFIGURED (files stay scanStatus "pending",
 * never reported clean), signed-link redeem is 503
 * BYTE_DELIVERY_NOT_CONFIGURED without consuming the link, and
 * delete reports bytesDeletion "host_required". The signing
 * secret is ephemeral per process unless injected (scan-state
 * says which). Provenance/honesty rules are in the aggregator
 * header, ../openapi-overrides.js.
 */
import {
  arr, bool, dateTime, enumOf, err, infraKillSwitchBody, int,
  jsonBody, killSwitchRecord, killSwitchSnapshot, noBody,
  nullableStr, obj, ok, queryParam, str,
} from "./helpers.js";

const FILES_FLAGS = ["module", "uploads", "downloads", "signedLinks"];
const nullableDateTime = () => ({ type: ["string", "null"], format: "date-time" });

const fileView = obj(
  ["id", "tenantId", "ownerId", "visibility", "filename",
    "extension", "contentType", "category", "sizeBytes", "sha256",
    "status", "scanStatus", "scanner", "scannedAt", "scanDetail",
    "uploadExpiresAt", "createdAt", "updatedAt", "completedAt",
    "downloadable", "downloadBlockedReason"],
  {
    id: str(),
    tenantId: str({ description: "Bound tenant; never body-supplied." }),
    ownerId: str({ description: "Session account that initiated the upload." }),
    visibility: enumOf(["private", "tenant"], {
      description: "private = owner (or tenant owner/admin) only; tenant = same-tenant read, writes stay owner-or-admin.",
    }),
    filename: str({ maxLength: 255 }),
    extension: str({
      description: "Lowercased allowlisted extension (png/jpg/jpeg/gif/webp/pdf/txt/md/csv/json/docx/xlsx/pptx/zip/mp3/mp4).",
    }),
    contentType: str({ description: "Normalised MIME (parameters stripped, lowercased); must agree with the extension." }),
    category: enumOf(["image", "document", "archive", "audio", "video"]),
    sizeBytes: int({ minimum: 1, description: "Declared size; per-type cap applies (5-100 MiB, global 100 MiB)." }),
    sha256: nullableStr({ pattern: "^[a-f0-9]{64}$", description: "Declared (or host-observed on complete) checksum, lowercased; null when never supplied." }),
    status: enumOf(["pending_upload", "uploaded", "available", "quarantined", "rejected", "expired", "deleted"]),
    scanStatus: enumOf(["pending", "clean", "infected", "error"], {
      description: "Starts pending; only a signature-verified scanner callback can move it. No scanner is wired by default.",
    }),
    scanner: nullableStr(),
    scannedAt: nullableDateTime(),
    scanDetail: nullableStr({ maxLength: 500 }),
    uploadExpiresAt: dateTime(),
    createdAt: dateTime(),
    updatedAt: dateTime(),
    completedAt: nullableDateTime(),
    downloadable: bool({
      description: "True only when available + scan clean (default requireScanClean).",
    }),
    downloadBlockedReason: nullableStr({
      description: "Why not downloadable (e.g. \"virus scan pending (no scanner configured)\"), null when downloadable.",
    }),
  },
);
const quotaLimits = obj(["maxStorageBytes", "maxFiles", "maxPendingUploads"], {
  maxStorageBytes: int({ minimum: 0, description: "Default 1073741824 (1 GiB)." }),
  maxFiles: int({ minimum: 0, description: "Default 10000." }),
  maxPendingUploads: int({ minimum: 0, description: "Default 100." }),
});
const quotaUsage = obj(
  ["reservedBytes", "storedBytes", "fileCount", "pendingCount",
    "usedBytes", "limits", "remainingBytes"],
  {
    reservedBytes: int({ minimum: 0, description: "Bytes reserved by pending uploads; counts against the cap." }),
    storedBytes: int({ minimum: 0 }),
    fileCount: int({ minimum: 0 }),
    pendingCount: int({ minimum: 0 }),
    usedBytes: int({ minimum: 0, description: "reservedBytes + storedBytes." }),
    limits: quotaLimits,
    remainingBytes: int({ minimum: 0 }),
  },
);
const auditEntry = obj(["at", "actor", "action", "tenantId", "fileId", "detail"], {
  at: dateTime(),
  actor: nullableStr({ description: "Account id, scanner name, or null for system actions." }),
  action: str({ description: "e.g. upload.initiated, scan.clean, link.issued, file.deleted." }),
  tenantId: nullableStr(),
  fileId: nullableStr(),
  detail: { type: "object", additionalProperties: true },
});
const notFound = err(
  "404 FILE_NOT_FOUND — unknown, deleted, another tenant's, or a " +
  "private file of another member (indistinguishable on purpose).");
const forbidden = err(
  "403 FILE_FORBIDDEN — visible but not yours: writes are " +
  "owner-or-tenant-admin regardless of visibility.");
const disabled = (flag) => err(
  `503 MODULE_DISABLED — files ${flag} (or module) kill-switch off.`);


const uploadView = obj(
  ["uploadId", "fileId", "context", "filename", "contentType",
   "sizeBytes", "bytesReceived", "remainingBytes", "progressPercent",
   "state", "verification", "usable", "usableBlockedReason",
   "errorCode", "createdAt", "expiresAt", "completedAt"],
  {
    uploadId: str(), fileId: str(),
    context: enumOf(["profile_photo", "document", "attachment",
      "course_material", "media"]),
    filename: str(), contentType: str(),
    sizeBytes: int({ minimum: 1 }),
    bytesReceived: int({ minimum: 0 }),
    remainingBytes: int({ minimum: 0 }),
    progressPercent: int({ minimum: 0, maximum: 100 }),
    state: enumOf(["uploading", "completed_pending_verification",
      "cancelled", "failed", "expired"]),
    verification: {
      type: ["object", "null"],
      properties: { fileStatus: str(), scanStatus: str() },
      required: ["fileStatus", "scanStatus"],
      additionalProperties: false,
    },
    usable: bool({
      description: "True only when completed AND verification cleared the file downloadable; a completed upload alone is never usable.",
    }),
    usableBlockedReason: nullableStr(),
    errorCode: nullableStr(),
    createdAt: dateTime(), expiresAt: dateTime(),
    completedAt: nullableDateTime(),
  },
);
const verificationView = obj(
  ["fileId", "status", "reason", "detectedType", "declaredExtension",
   "sha256", "sizeBytes", "canDownload", "canRevalidate", "message",
   "messages", "updatedAt"],
  {
    fileId: str(),
    status: enumOf(["queued", "running", "cleared", "blocked",
      "unavailable"], {
      description: "cleared only on a named scanner's host-verified clean verdict for the exact sha256; no scanner/error/timeout is unavailable and blocks download (fail-closed).",
    }),
    reason: nullableStr(),
    detectedType: nullableStr(),
    declaredExtension: nullableStr(),
    sha256: nullableStr({ pattern: "^[a-f0-9]{64}$" }),
    sizeBytes: { type: ["integer", "null"], minimum: 0 },
    canDownload: bool(),
    canRevalidate: bool(),
    message: str(),
    messages: obj(["bn", "en"], { bn: str(), en: str() }),
    updatedAt: dateTime(),
  },
);
const uploadNotFound = err(
  "404 UPLOAD_NOT_FOUND — unknown, another tenant's, or another " +
  "owner's upload session (indistinguishable; admins do not write " +
  "into someone else's session).");

export const FILES_OVERRIDES = Object.freeze({
  "POST /api/v1/files/uploads": {
    summary: "Start a context-bound upload session (steps 81-85)",
    requestBody: jsonBody({
      type: "object",
      required: ["context", "filename", "contentType", "sizeBytes"],
      properties: {
        context: enumOf(["profile_photo", "document", "attachment",
          "course_material", "media"], {
          description: "Required. The context fixes allowed extensions, size cap and visibilities; the caller cannot widen them. Missing/unknown is 422 UPLOAD_CONTEXT_INVALID; a type outside the context is 422 CONTEXT_TYPE_NOT_ALLOWED.",
        }),
        filename: str({
          minLength: 1, maxLength: 255,
          description: "Allowlisted extension, no path separators/dotfiles/blocked inner extensions (422 FILENAME_INVALID / EXTENSION_*).",
        }),
        contentType: str({
          description: "Declared MIME; must agree with the extension (422 CONTENT_TYPE_*). Executables and active content have no allowlisted type.",
        }),
        sizeBytes: int({
          minimum: 1,
          description: "Positive integer; over the context cap is 413 CONTEXT_SIZE_EXCEEDED. Reserved against tenant quota now.",
        }),
        sha256: {
          type: ["string", "null"], pattern: "^[a-fA-F0-9]{64}$",
          description: "Optional declared checksum; malformed is 422 CHECKSUM_INVALID.",
        },
        visibility: enumOf(["private", "tenant"], {
          description: "Default \"private\"; must be allowed by the context (422 VISIBILITY_INVALID).",
        }),
        idempotencyKey: {
          type: ["string", "null"],
          description: "Optional; same key + same declaration replays the session (deduplicated: true); same key + different declaration is 409.",
        },
      },
    }, "Owner and tenant come from the session. Without a configured storage adapter this is an honest 503 STORAGE_NOT_CONFIGURED and NO record or session is created."),
    responses: {
      "201": ok("Upload session started (or idempotent replay). Bytes go to the chunks route.", obj(
        ["upload", "deduplicated"],
        { upload: uploadView, deduplicated: bool() })),
      "409": err("409 IDEMPOTENCY_CONFLICT — key reused with a different declaration."),
      "413": err("413 CONTEXT_SIZE_EXCEEDED / SIZE_EXCEEDED / QUOTA_EXCEEDED."),
      "422": err("422 UPLOAD_CONTEXT_INVALID / CONTEXT_TYPE_NOT_ALLOWED / FILENAME_INVALID / EXTENSION_* / CONTENT_TYPE_* / SIZE_INVALID / CHECKSUM_INVALID / VISIBILITY_INVALID."),
      "503": err("503 STORAGE_NOT_CONFIGURED (no storage adapter; nothing created) or MODULE_DISABLED (uploads kill-switch off)."),
    },
  },
  "GET /api/v1/files/uploads": {
    summary: "List the caller's upload sessions",
    parameters: [
      queryParam("state", { type: "string" },
        "Optional session-state filter; unknown is 422 UPLOAD_STATE_INVALID."),
    ],
    responses: {
      "200": ok("Own sessions in the bound tenant, oldest first.", obj(
        ["uploads", "count"],
        { uploads: arr(uploadView), count: int({ minimum: 0 }) })),
      "422": err("422 UPLOAD_STATE_INVALID."),
    },
  },
  "GET /api/v1/files/uploads/contexts": {
    summary: "Upload context catalogue (types, caps, labels)",
    parameters: [
      queryParam("locale", { type: "string", enum: ["bn", "en"] },
        "Label locale; default bn, otherwise 400 INVALID_QUERY."),
    ],
    responses: {
      "200": ok("Every context with its fixed policy.", obj(["contexts"], {
        contexts: arr(obj(
          ["context", "label", "extensions", "accept", "maxBytes",
           "visibilities"], {
            context: str(), label: str(),
            extensions: arr(str()), accept: str(),
            maxBytes: int({ minimum: 1 }),
            visibilities: arr(str()),
          })),
      })),
      "400": err("400 INVALID_QUERY — locale not bn/en."),
    },
  },
  "GET /api/v1/files/uploads/storage-status": {
    summary: "Honest upload storage state",
    responses: {
      "200": ok("Whether a storage adapter is configured and durable; in-memory storage says durable: false plainly.", obj(
        ["storage"], {
          storage: obj(["configured", "durable", "kind", "reason"], {
            configured: bool(), durable: bool(), kind: str(),
            reason: nullableStr(),
          }),
        })),
    },
  },
  "GET /api/v1/files/uploads/:uploadId": {
    summary: "Read one own upload session (progress + usability)",
    responses: {
      "200": ok("The session view; usable stays false until verification clears.", obj(
        ["upload"], { upload: uploadView })),
      "404": uploadNotFound,
    },
  },
  "POST /api/v1/files/uploads/:uploadId/chunks": {
    summary: "Append one base64 chunk to an upload session",
    requestBody: jsonBody({
      type: "object",
      required: ["chunkBase64"],
      properties: {
        chunkBase64: str({
          description: "Base64 bytes (per-route body limit applies). A raw chunk field is never read. Overflow past the declared size is refused.",
        }),
      },
    }),
    responses: {
      "200": ok("Chunk accepted; progress updated.", obj(
        ["upload"], { upload: uploadView })),
      "404": uploadNotFound,
      "409": err("409 UPLOAD_NOT_ACTIVE — session completed/cancelled/failed/expired."),
      "413": err("413 CHUNK_TOO_LARGE / SIZE_EXCEEDED — chunk or declared-size overflow."),
      "422": err("422 CHUNK_INVALID — missing or malformed base64."),
      "503": err("503 STORAGE_NOT_CONFIGURED / MODULE_DISABLED."),
    },
  },
  "POST /api/v1/files/uploads/:uploadId/complete": {
    summary: "Complete an upload session; verification runs and is reported",
    requestBody: noBody(),
    responses: {
      "200": ok("Completed pending verification, with the verification verdict after one processing pass (unavailable when no scanner is configured — download stays blocked).", obj(
        ["upload", "deduplicated", "verification"], {
          upload: uploadView,
          deduplicated: bool(),
          verification: verificationView,
          filesScanSync: str({
            description: "Present when the verdict was mirrored to the files scan state (clean/infected) or mirroring failed (failed:<code>, never hidden).",
          }),
        })),
      "404": uploadNotFound,
      "409": err("409 UPLOAD_INCOMPLETE (bytes short of declared) / UPLOAD_NOT_ACTIVE."),
      "410": err("410 UPLOAD_EXPIRED — session expired; start a new upload."),
      "422": err("422 SIZE_MISMATCH / CHECKSUM_MISMATCH / MAGIC_MISMATCH — upload marked rejected."),
      "503": err("503 STORAGE_NOT_CONFIGURED / MODULE_DISABLED."),
    },
  },
  "POST /api/v1/files/uploads/:uploadId/cancel": {
    summary: "Cancel an upload session, discarding partial bytes",
    requestBody: noBody(),
    responses: {
      "200": ok("Cancelled (re-cancel replays deduplicated: true).", obj(
        ["upload", "deduplicated"],
        { upload: uploadView, deduplicated: bool() })),
      "404": uploadNotFound,
      "409": err("409 UPLOAD_NOT_ACTIVE — already completed/failed."),
    },
  },
  "GET /api/v1/files/:id/verification": {
    summary: "File verification status (steps 86-90)",
    parameters: [
      queryParam("locale", { type: "string", enum: ["bn", "en"] },
        "Message locale; default bn."),
    ],
    responses: {
      "200": ok("Verification view; no storage key, scanner detail or bytes.", obj(
        ["verification"], { verification: verificationView })),
      "404": notFound,
    },
  },
  "POST /api/v1/files/:id/verification/revalidate": {
    summary: "Re-run verification from unavailable (owner/admin)",
    requestBody: noBody("Body actor/tenant fields are never read."),
    responses: {
      "200": ok("Already queued/running (deduplicated) or reprocessed verdict.", obj(
        ["verification", "deduplicated"], {
          verification: verificationView,
          deduplicated: bool(),
          filesScanSync: str(),
          fileStatus: str(), scanStatus: str(),
        })),
      "202": ok("Revalidation queued and processed once; verdict in verification.", obj(
        ["verification", "deduplicated"], {
          verification: verificationView,
          deduplicated: { type: "boolean", const: false },
          filesScanSync: str(),
          fileStatus: str(), scanStatus: str(),
        })),
      "403": forbidden,
      "404": notFound,
      "409": err("409 REVALIDATION_NOT_ALLOWED — cleared or terminally blocked content cannot be revalidated (upload a corrected file); CONTENT_BYTES_REQUIRED when bytes are no longer held."),
      "429": err("429 REVALIDATION_COOLDOWN / REVALIDATION_LIMIT."),
    },
  },
  "GET /api/v1/files/:id/verification/download-gate": {
    summary: "Download gate: passes only for cleared exact content",
    parameters: [
      queryParam("sha256", { type: "string" },
        "Hash of the bytes about to be served; a mismatch marks the file unavailable (content changed) and blocks."),
    ],
    responses: {
      "200": ok("Gate passed; host may serve and must re-check on every redemption.", obj(
        ["fileId", "sha256", "cleared"], {
          fileId: str(),
          sha256: str({ pattern: "^[a-f0-9]{64}$" }),
          cleared: { type: "boolean", const: true },
        })),
      "403": err("403 FILE_NOT_VERIFIED — not cleared (queued/blocked/unavailable/content changed); fail-closed, including when no scanner is configured."),
      "404": notFound,
    },
  },
  "GET /api/v1/files": {
    summary: "List files visible to the caller in the bound tenant",
    parameters: [
      queryParam("status", { type: "string" },
        "Exact status filter; not validated — an unknown value simply matches nothing."),
      queryParam("ownerId", { type: "string" }, "Exact owner filter."),
      queryParam("search", { type: "string" }, "Case-insensitive filename substring."),
      queryParam("limit", { type: "string" },
        "Integer 1-200, default 50; a non-integer is 400 INVALID_QUERY, out of range 400 LIMIT_INVALID."),
      queryParam("cursor", { type: "string" },
        "File id of the last row of the previous page; a cursor matching nothing in this listing is 400 CURSOR_INVALID."),
    ],
    responses: {
      "200": ok("Visible files (own + tenant-visibility; tenant owner/admin see all), oldest first.", obj(
        ["files", "nextCursor", "total"],
        {
          files: arr(fileView),
          nextCursor: nullableStr(),
          total: int({ minimum: 0, description: "Rows matching the filters before cursor paging." }),
        })),
      "400": err("400 INVALID_QUERY / LIMIT_INVALID / CURSOR_INVALID."),
    },
  },
  "GET /api/v1/files/quota": {
    summary: "Tenant storage quota usage and limits",
    responses: {
      "200": ok("Quota usage for the bound tenant.", quotaUsage),
    },
  },
  "PATCH /api/v1/files/quota": {
    summary: "Set tenant quota limits (partial merge)",
    requestBody: jsonBody({
      type: "object",
      properties: {
        maxStorageBytes: int({ minimum: 0 }),
        maxFiles: int({ minimum: 0 }),
        maxPendingUploads: int({ minimum: 0 }),
      },
    }, "Absent fields keep their current limit; 0 is allowed (blocks new uploads). An explicit null or non-integer is 400 QUOTA_INVALID. Unknown fields are ignored."),
    responses: {
      "200": ok("New limits plus current usage.", obj(["limits", "usage"], {
        limits: quotaLimits,
        usage: quotaUsage,
      })),
      "400": err("400 QUOTA_INVALID — a limit is not a non-negative integer."),
    },
  },
  "GET /api/v1/files/scan-state": {
    summary: "Scanner/signing/host-port configuration state (ops)",
    responses: {
      "200": ok("Honest wiring state; nothing here claims a scanner exists.", obj(
        ["scannerConfigured", "requireScanClean", "pendingScanCount",
          "scanErrorCount", "signingSecretSource",
          "scannerCallbackConfigured", "byteTransferConfigured",
          "byteDeliveryConfigured", "uploadStorage",
          "verificationScannerConfigured",
          "verificationByteReaderConfigured"],
        {
          scannerConfigured: bool({ description: "False by default: uploaded files stay scan pending and undownloadable." }),
          requireScanClean: bool(),
          pendingScanCount: int({ minimum: 0 }),
          scanErrorCount: int({ minimum: 0 }),
          signingSecretSource: enumOf(
            ["injected-service", "injected", "ephemeral-process"],
            { description: "ephemeral-process = signed links die on restart." }),
          scannerCallbackConfigured: bool(),
          byteTransferConfigured: bool(),
          byteDeliveryConfigured: bool(),
          uploadStorage: obj(["configured", "durable", "kind", "reason"], {
            configured: bool(), durable: bool(), kind: str(),
            reason: nullableStr(),
          }),
          verificationScannerConfigured: bool({
            description: "False by default: verification is unavailable and downloads stay blocked.",
          }),
          verificationByteReaderConfigured: bool(),
        })),
    },
  },
  "GET /api/v1/files/audit": {
    summary: "Files module audit log (ops)",
    responses: {
      "200": ok("In-process audit entries for file actions.", obj(["audit"], {
        audit: arr(auditEntry),
      })),
    },
  },
  "POST /api/v1/files/sweep": {
    summary: "Expire stale pending uploads, releasing quota (ops)",
    requestBody: noBody(),
    responses: {
      "200": ok("Sweep result.", obj(["expired"], {
        expired: int({ minimum: 0 }),
      })),
    },
  },
  "GET /api/v1/files/kill-switch": {
    summary: "Files kill-switch snapshot (ops)",
    responses: {
      "200": ok("Flags and change history; reads stay available while off.", killSwitchSnapshot(FILES_FLAGS)),
    },
  },
  "POST /api/v1/files/kill-switch": {
    summary: "Toggle a files kill-switch flag (ops)",
    requestBody: infraKillSwitchBody(FILES_FLAGS),
    responses: {
      "200": ok("The recorded change.", killSwitchRecord(FILES_FLAGS)),
      "400": err("400 INVALID_FIELD (value not boolean) / UNKNOWN_FLAG / REASON_REQUIRED (disabling without a reason)."),
    },
  },
  "POST /api/v1/files/links/redeem": {
    summary: "Redeem a signed download link (token in body, never URL)",
    requestBody: jsonBody({
      type: "object",
      required: ["token"],
      properties: {
        token: str({ description: "The v1.<payload>.<signature> token issued by POST /files/{id}/links." }),
        purpose: {
          type: ["string", "null"],
          description: "Optional expected purpose (download/preview); a mismatch is 403 LINK_PURPOSE_MISMATCH. Null/absent skips the check.",
        },
      },
    }),
    responses: {
      "200": ok("Link redeemed and bytes handed to the host delivery port.", obj(
        ["file", "purpose", "contentType", "sizeBytes",
          "contentDisposition", "downloadsUsed", "downloadsRemaining",
          "delivery"],
        {
          file: fileView,
          purpose: enumOf(["download", "preview"]),
          contentType: str(),
          sizeBytes: int({ minimum: 1 }),
          contentDisposition: str(),
          downloadsUsed: int({ minimum: 1 }),
          downloadsRemaining: int({ minimum: 0 }),
          delivery: { description: "Whatever the injected deliverBytes host port returns; host-defined, never the storageKey." },
        })),
      "403": err("403 LINK_INVALID (malformed/bad signature) / LINK_REVOKED / LINK_PURPOSE_MISMATCH / LINK_DOWNLOAD_LIMIT / FILE_NOT_VERIFIED — verification gate re-checked before redemption; a failed gate does not consume the download."),
      "404": notFound,
      "409": err("409 FILE_NOT_DOWNLOADABLE — quarantined/deleted/scan state re-checked at redemption."),
      "410": err("410 LINK_EXPIRED."),
      "502": err("502 BYTE_DELIVERY_FAILED — host delivery failed after redemption; the download was counted."),
      "503": err("503 BYTE_DELIVERY_NOT_CONFIGURED — default wiring: no delivery port, refused BEFORE redeeming so the link is not consumed. Or MODULE_DISABLED (downloads off)."),
    },
  },
  "POST /api/v1/files/scan-callback": {
    summary: "Scanner verdict callback (signature-verified by the host)",
    requestBody: jsonBody({
      type: "object",
      properties: {
        tenantId: str({ description: "If present must match the file's tenant, else 404." }),
        fileId: str(),
        scanner: str({ description: "Scanner name; absent/non-string is 400 SCANNER_REQUIRED (once a verifier is configured)." }),
        result: enumOf(["clean", "infected", "error"]),
        detail: {
          description: "Optional detail, stored String()-coerced and truncated to 500 chars; falsy becomes null.",
        },
      },
    }, "In the default wiring this always 503s before any field is read (see responses)."),
    responses: {
      "200": ok("Verdict recorded (clean duplicate replays deduplicated).", obj(
        ["file", "deduplicated"],
        { file: fileView, deduplicated: bool() })),
      "400": err("400 SCANNER_REQUIRED / SCAN_RESULT_INVALID."),
      "403": err("403 SCAN_UNVERIFIED — injected signature verifier did not return true; nothing recorded."),
      "404": notFound,
      "409": err("409 SCAN_NOT_APPLICABLE (file not in uploaded/available/quarantined) or SCAN_RESULT_TERMINAL — an infected/quarantined verdict is terminal; a later clean/error callback cannot launder it (upload a corrected file)."),
      "503": err("503 SCANNER_NOT_CONFIGURED — default wiring: no signature verifier injected, so no verdict (least of all \"clean\") is ever recorded."),
    },
  },
  "GET /api/v1/files/:id": {
    summary: "Read one visible file's metadata",
    responses: {
      "200": ok("The file view (storageKey never included).", obj(["file"], { file: fileView })),
      "404": notFound,
    },
  },
  "POST /api/v1/files/:id/complete": {
    summary: "Complete an upload from host-observed bytes",
    requestBody: noBody(
      "No body fields are read by this server; the body is passed " +
      "to the injected confirmUploadReceived host port, which must " +
      "return the host-observed {actualSizeBytes, actualSha256?, " +
      "headerBytes}. Size/checksum/magic-byte checks then run " +
      "server-side; the file lands as uploaded with scan still pending."),
    responses: {
      "200": ok("Upload completed; verification enqueued and processed once when the host supplied bytes, otherwise honestly unavailable (bytes_not_supplied_by_host) and download stays blocked.", obj(
        ["file", "verification"], {
          file: fileView,
          verification: verificationView,
          filesScanSync: str(),
        })),
      "403": forbidden,
      "404": notFound,
      "409": err("409 UPLOAD_NOT_PENDING."),
      "410": err("410 UPLOAD_EXPIRED — session expired; initiate a new upload."),
      "422": err("422 UPLOAD_BYTES_NOT_CONFIRMED (host port returned nothing) / SIZE_MISMATCH / CHECKSUM_MISMATCH / CHECKSUM_INVALID / HEADER_REQUIRED / MAGIC_MISMATCH — the upload is marked rejected."),
      "503": err("503 UPLOAD_TRANSFER_NOT_CONFIGURED — default wiring: no transfer host port, bytes were not received here and completion is not recorded. Or MODULE_DISABLED (uploads off)."),
    },
  },
  "POST /api/v1/files/:id/abort": {
    summary: "Abort a pending upload, releasing its quota reservation",
    requestBody: noBody(),
    responses: {
      "200": ok("Aborted (status expired).", obj(["file"], { file: fileView })),
      "403": forbidden,
      "404": notFound,
      "409": err("409 UPLOAD_NOT_PENDING — only a pending upload can be aborted."),
    },
  },
  "POST /api/v1/files/:id/links": {
    summary: "Issue a signed download/preview link for a downloadable file",
    requestBody: jsonBody({
      type: "object",
      properties: {
        purpose: enumOf(["download", "preview"], {
          description: "Default \"download\"; anything else (incl. null) is 400 LINK_PURPOSE_INVALID.",
        }),
        ttlSeconds: int({
          minimum: 60, maximum: 604800,
          description: "Default 3600; outside 60-604800 (7 days) is 400 LINK_TTL_INVALID.",
        }),
        maxDownloads: int({
          minimum: 1, maximum: 1000,
          description: "Default 5 (download) / 20 (preview); explicit null (unlimited) is refused 400 LINK_MAX_DOWNLOADS_INVALID.",
        }),
      },
    }),
    responses: {
      "201": ok("Link issued; token travels in the body, never a URL.", obj(
        ["token", "jti", "purpose", "issuedAt", "expiresAt",
          "maxDownloads", "redeemPath"],
        {
          token: str({ description: "v1.<base64url payload>.<base64url HMAC>." }),
          jti: str(),
          purpose: enumOf(["download", "preview"]),
          issuedAt: dateTime(),
          expiresAt: dateTime(),
          maxDownloads: int({ minimum: 1, maximum: 1000 }),
          redeemPath: { type: "string", const: "/api/v1/files/links/redeem" },
        })),
      "400": err("400 LINK_PURPOSE_INVALID / LINK_TTL_INVALID / LINK_MAX_DOWNLOADS_INVALID."),
      "403": err("403 FILE_FORBIDDEN (visible but not yours) or FILE_NOT_VERIFIED — verification has not cleared this exact content (incl. never enqueued or no scanner); a legacy clean scan callback alone does not authorise bytes."),
      "404": notFound,
      "409": err("409 FILE_NOT_DOWNLOADABLE — e.g. scan pending with no scanner configured (the default), quarantined, not yet uploaded."),
      "503": disabled("signedLinks/downloads"),
    },
  },
  "DELETE /api/v1/files/:id/links/:jti": {
    summary: "Revoke a signed link by jti",
    requestBody: noBody(),
    responses: {
      "200": ok("Revoked. An unknown jti also answers revoked: true (revocation is recorded regardless).", obj(
        ["jti", "revoked"],
        { jti: str(), revoked: { type: "boolean", const: true } })),
      "403": forbidden,
      "404": notFound,
    },
  },
  "DELETE /api/v1/files/:id": {
    summary: "Delete a file (metadata tombstone; byte deletion is the host's)",
    requestBody: noBody(),
    responses: {
      "200": ok("Deleted; live links revoked, quota released.", obj(
        ["fileId", "deleted", "bytesDeletion", "revokedLinks"],
        {
          fileId: str(),
          deleted: { type: "boolean", const: true },
          bytesDeletion: enumOf(["host_required", "confirmed", "failed"], {
            description: "\"host_required\" in the default wiring (no deleteBytes port): metadata is gone, bytes are not claimed deleted.",
          }),
          revokedLinks: int({ minimum: 0 }),
        })),
      "403": forbidden,
      "404": notFound,
    },
  },
});
