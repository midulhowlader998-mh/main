/**
 * Steps 86-90 — file verification shared-wiring follow-up.
 *
 * The verification module passed QA/Security at module level
 * (docs/qa/steps-0086-0090-qa.md,
 * docs/security/steps-0086-0090-security.md; design
 * docs/architecture/steps-0086-0090-file-verification-design.md).
 * What remained was the shared wiring. This module is that wiring,
 * as a drop-in route table plus the download-gate helper; it does
 * not edit infra-wiring.js / wiring.js itself — the coordinator
 * mounts it there (exact instructions below).
 *
 * COORDINATOR INSTRUCTIONS (mandatory, in order):
 *  1. Construct ONE instance and share it everywhere:
 *       const verification86 = createFileVerificationWiring({
 *         scanner,            // real AV port or omit (see 4)
 *         membershipRole,     // (tenantId, accountId) -> role|null,
 *                             // same re-read infra-wiring does
 *         isAdmin: (ctx) => ctx.tenantRole === "owner" ||
 *                           ctx.tenantRole === "admin",
 *       });
 *     Routes, enqueue and the download gate MUST use this same
 *     instance/service, or a file cleared through one store stays
 *     unknown (404) to another. `verification86.service` is the
 *     underlying FileVerificationService if a host port needs it.
 *  2. Mount `verification86.routes` beside the existing files routes
 *     (infra-wiring.js files mount) and add the three
 *     method+path -> permission entries to that wiring's permission
 *     table exactly as exported in VERIFICATION_ROUTE_PERMISSIONS.
 *     Do not rename paths: they extend /api/v1/files/:id.
 *  3. DOWNLOAD GATE — assertUsable is compulsory on EVERY path that
 *     serves or authorizes bytes, re-checked at serve time with the
 *     CURRENT content hash (the files record's actualSha256, never
 *     a client-supplied hash):
 *       - POST /api/v1/files/:id/links (issueSignedLink): call
 *         verification86.assertDownloadAllowedForCtx(ctx, ctx.params.id,
 *           { currentSha256: file.actualSha256 }) BEFORE issuing.
 *       - POST /api/v1/files/links/redeem: resolve the file record
 *         from the verified token WITHOUT consuming the link, gate
 *         with the record's own tenantId/ownerId + actualSha256 via
 *         assertDownloadAllowed(...), and only then redeem + deliver.
 *         A gate failure must not consume a download. If the files
 *         service cannot peek a link without redeeming it, that peek
 *         is coordinator work — do not redeem first and gate after.
 *       - Any future preview/direct-download route: same gate first.
 *     There is no ungated byte path: a direct storage address must
 *     never bypass this check.
 *  4. Scanner: pass the real AV scanner port
 *     ({ scan({fileId, tenantId, sha256, bytes}) -> { verdict:
 *     "clean"|"infected", scanner, scannedSha256,
 *     signatureVerified: true } }, signature verified host-side).
 *     With NO scanner every inspected file honestly lands in
 *     `unavailable` and the gate answers 403 — fail-closed, never a
 *     fake clean. Do not waive this; until a scanner exists, no file
 *     is downloadable through the gate, by design.
 *  5. Enqueue on upload completion: when the host confirms received
 *     bytes (confirmUploadReceived / completeUpload path), call
 *     verification86.enqueueUpload({ tenantId, ownerId, fileId,
 *     filename, declaredExtension, visibility, bytes }) with the
 *     ACTUAL bytes from object storage, then drive
 *     verification86.processPending() from the worker/queue loop.
 *     Without enqueue the gate 404s; without processing the file
 *     stays `queued` and the gate 403s — both fail-closed.
 *  6. Close the old laundering path: files.recordScanResult can
 *     still flip infected -> clean in the legacy files service.
 *     Once this gate guards every byte path that flip is inert, but
 *     the coordinator should still close it at service level.
 *  7. Remaining coordinator work, not claimed here: OpenAPI entries,
 *     PROGRESS-BANGLA.md, migration
 *     verification/migrations/0001 in sequence + live PostgreSQL
 *     proof, persistent queue/object-storage byte supply.
 *
 * Routes (all under /api/v1/files/:id/verification):
 *  - GET  .../verification                tenant.resource.read
 *  - POST .../verification/revalidate     tenant.resource.update
 *  - GET  .../verification/download-gate  tenant.resource.read
 *        (?sha256=<current content hash> required, 64 hex)
 * The table is built by delegating to the module's own
 * verification/routes.js factory, so status/revalidate/gate
 * semantics stay the module's; this layer only binds the session
 * actor, the permission table and HttpError translation.
 *
 * Actor identity is the verified session only (ctx.accountId +
 * ctx.tenantId). Body/query fields naming an actor, tenant, owner,
 * role or isAdmin are never read. Cross-tenant and private
 * non-owner lookups answer the same 404 as a missing file (the
 * module enforces it; this layer must not pre-check existence in a
 * way that leaks). Admin power comes only from deps.isAdmin(ctx)
 * (coordinator-supplied, membership-derived); with no isAdmin dep
 * nobody is admin here — owner/tenant-visibility rules still apply,
 * fail-closed. If deps.membershipRole is supplied it is re-read per
 * request like infra-wiring's tenant.* routes; a non-member gets
 * 403 before the module is touched.
 *
 * Honest limits: default store is the module's in-memory reference
 * store (not persistent, single process). No scanner is configured
 * by this file. Customers 0, revenue 0, pilot 0.
 */
import { HttpError } from "./errors.js";
import {
  FileVerificationService, createVerificationRoutes,
} from "../modules/files/verification/index.js";

/** Every verification route and its gate; the coordinator mounts
 *  exactly these, so route-table drift is visible in one place. */
export const VERIFICATION_ROUTE_PERMISSIONS = Object.freeze({
  "GET /api/v1/files/:id/verification": "tenant.resource.read",
  "POST /api/v1/files/:id/verification/revalidate": "tenant.resource.update",
  "GET /api/v1/files/:id/verification/download-gate": "tenant.resource.read",
});

const SHA256_RE = /^[0-9a-f]{64}$/;
const BN_BY_STATUS = {
  400: "তথ্য ঠিকভাবে দেওয়া হয়নি",
  401: "প্রথমে লগইন করতে হবে",
  403: "ফাইলটি যাচাইয়ে ছাড়া পায়নি; ডাউনলোড করা যাবে না",
  404: "খুঁজে পাওয়া যায়নি",
  409: "বর্তমান অবস্থায় এই কাজ করা যাবে না",
  422: "তথ্য ঠিকভাবে দেওয়া হয়নি",
  429: "অনেক বেশি অনুরোধ হয়েছে; কিছুক্ষণ পরে আবার চেষ্টা করুন",
  503: "এই সেবা সাময়িকভাবে বন্ধ আছে",
};
const BN_BY_CODE = {
  FILE_NOT_VERIFIED: "ফাইলটি যাচাইয়ে ছাড়া পায়নি; ডাউনলোড করা যাবে না",
  FILE_NOT_FOUND: "খুঁজে পাওয়া যায়নি",
  FILE_FORBIDDEN: "এই কাজের অনুমতি আপনার নেই",
  REVALIDATION_NOT_ALLOWED: "এই ফাইল আবার যাচাই করা যাবে না; সংশোধিত ফাইল আপলোড করুন",
  REVALIDATION_COOLDOWN: "কিছুক্ষণ পরে আবার যাচাইয়ের চেষ্টা করুন",
  REVALIDATION_LIMIT: "আবার যাচাইয়ের সীমা শেষ হয়েছে",
  CONTENT_BYTES_REQUIRED: "আসল ফাইল ছাড়া আবার যাচাই করা যাবে না",
  VERIFICATION_INPUT_INVALID: "তথ্য ঠিকভাবে দেওয়া হয়নি",
};

/** Translate a verification module error (code + statusCode) into
 *  the server HttpError. Details are allowlisted to status/reason:
 *  scanner detail, threat names and storage keys never leave. */
export function verificationWiringHttpError(err) {
  if (err instanceof HttpError) return err;
  if (err && typeof err.code === "string" && err.code) {
    const status = err.statusCode ?? err.status ?? 400;
    const details = {};
    if (err.details && typeof err.details === "object") {
      if (typeof err.details.status === "string")
        details.status = err.details.status;
      if (typeof err.details.reason === "string")
        details.reason = err.details.reason;
    }
    return new HttpError(status, err.code,
      String(err.message ?? err.code),
      err.messageBn ?? BN_BY_CODE[err.code] ??
        BN_BY_STATUS[status] ?? BN_BY_STATUS[400],
      Object.keys(details).length ? details : undefined);
  }
  return err;
}

/** Defensive strip for response bodies: the module's user view is
 *  already clean, but storage keys / scanner internals / raw bytes
 *  must not ride out even if a future view grows them. */
const STRIP_KEYS = new Set(["storageKey", "scanDetail", "scanner",
  "threat", "threatName", "bytes", "detail"]);
export function sanitizeVerificationBody(value) {
  if (Array.isArray(value)) return value.map(sanitizeVerificationBody);
  if (!value || typeof value !== "object") return value;
  const out = {};
  for (const [k, v] of Object.entries(value)) {
    if (STRIP_KEYS.has(k)) continue;
    out[k] = sanitizeVerificationBody(v);
  }
  return out;
}

/**
 * Build the steps 86-90 verification wiring.
 * deps: { service|verification?, scanner?, isAdmin?, membershipRole?,
 *         now?, idGen?, ...serviceOptions }
 * An injected service wins; otherwise one is constructed with
 * deps.scanner (absent scanner = honest unavailable, see header).
 * A present-but-malformed scanner/service throws TypeError at
 * construction: a half-configured host fails at boot, never
 * silently degrades. Returns { routes, service, scannerConfigured,
 * enqueueUpload, processPending, assertDownloadAllowed,
 * assertDownloadAllowedForCtx }.
 */
export function createFileVerificationWiring(deps = {}) {
  let service = deps.service ?? deps.verification ?? null;
  if (service) {
    for (const method of ["enqueue", "processNext", "processAll",
      "getStatus", "revalidate", "assertUsable"]) {
      if (typeof service[method] !== "function")
        throw new TypeError(
          `createFileVerificationWiring needs a file verification service (missing ${method})`);
    }
    if (deps.scanner !== undefined && deps.scanner !== null) {
      if (typeof deps.scanner.scan !== "function")
        throw new TypeError(
          "createFileVerificationWiring scanner must expose scan()");
      if (typeof service.setScanner === "function")
        service.setScanner(deps.scanner);
    }
  } else {
    if (deps.scanner !== undefined && deps.scanner !== null &&
        typeof deps.scanner.scan !== "function")
      throw new TypeError(
        "createFileVerificationWiring scanner must expose scan()");
    const { scanner = null, isAdmin, membershipRole,
      service: _s, verification: _v, ...serviceOptions } = deps;
    service = new FileVerificationService({ scanner, ...serviceOptions });
  }
  const handle = createVerificationRoutes(service);

  const requireSession = (ctx) => {
    if (!ctx?.accountId || !ctx?.tenantId)
      throw new HttpError(401, "UNAUTHENTICATED",
        "authentication required", BN_BY_STATUS[401]);
    return { accountId: ctx.accountId, tenantId: ctx.tenantId };
  };
  const checkMembership = async (ctx) => {
    if (typeof deps.membershipRole !== "function") return;
    const role = await deps.membershipRole(ctx.tenantId, ctx.accountId);
    if (!role)
      throw new HttpError(403, "PERMISSION_DENIED",
        "this module requires membership of the bound tenant",
        "এই প্রতিষ্ঠানের সদস্য না হলে এই অংশ ব্যবহার করা যাবে না",
        { reason: "not_tenant_member" });
  };
  const actorFor = (ctx) => ({
    tenantId: ctx.tenantId,
    accountId: ctx.accountId,
    // Admin only from the coordinator's membership-derived dep;
    // never from body/query, never guessed from ctx fields.
    role: typeof deps.isAdmin === "function" && deps.isAdmin(ctx) === true
      ? "admin" : "member",
  });

  // Delegate to the module route factory with the session actor;
  // its { status, body } / error envelope becomes { status, body }
  // or a thrown HttpError, matching every other server wiring.
  const delegate = async (ctx, method, suffix, query = {}) => {
    requireSession(ctx);
    await checkMembership(ctx);
    const res = await handle({
      method,
      path: `/files/${encodeURIComponent(ctx.params.id)}/verification${suffix}`,
      actor: actorFor(ctx),
      body: {}, // body actor/tenant/role fields are never forwarded
      query,
    });
    if (res.status >= 400) {
      const e = res.body?.error ?? {};
      const err = new Error(e.message ?? e.code ?? "verification error");
      err.code = e.code ?? "INTERNAL";
      err.statusCode = res.status;
      err.details = e.details;
      throw verificationWiringHttpError(err);
    }
    return { status: res.status, body: sanitizeVerificationBody(res.body) };
  };

  const route = (method, path, fn) => {
    const permission = VERIFICATION_ROUTE_PERMISSIONS[`${method} ${path}`];
    if (!permission)
      throw new TypeError(
        `wiring-steps-0086-0090: no gate declared for ${method} ${path}`);
    return { method, path, permission, handler: fn };
  };

  const routes = [
    route("GET", "/api/v1/files/:id/verification", async (ctx) => {
      const locale = ctx.query?.locale ?? "bn";
      if (!["bn", "en"].includes(locale))
        throw new HttpError(400, "INVALID_QUERY",
          "locale must be bn or en", BN_BY_STATUS[400]);
      return delegate(ctx, "GET", "", { locale });
    }),
    route("POST", "/api/v1/files/:id/verification/revalidate",
      (ctx) => delegate(ctx, "POST", "/revalidate")),
    route("GET", "/api/v1/files/:id/verification/download-gate",
      async (ctx) => {
        // The gate is only meaningful against the current bytes:
        // a missing/malformed hash is refused, never treated as
        // "check status only" (design: gate with current hash).
        const sha256 = ctx.query?.sha256;
        if (typeof sha256 !== "string" || !SHA256_RE.test(sha256))
          throw new HttpError(400, "INVALID_QUERY",
            "sha256 query (current content hash, 64 hex) is required",
            BN_BY_STATUS[400]);
        return delegate(ctx, "GET", "/download-gate", { sha256 });
      }),
  ];

  /**
   * The download gate for existing byte paths (coordinator step 3).
   * Server-side values only: tenantId/actorId from the session or
   * the file record, currentSha256 from the stored bytes record —
   * never from the client. Returns { fileId, sha256, cleared: true }
   * or throws HttpError: 404 cross-tenant/private/missing (same
   * answer, no existence leak), 403 FILE_NOT_VERIFIED for queued /
   * blocked / unavailable (incl. no scanner) / changed bytes.
   * A missing or malformed current hash fails closed with 403:
   * unverifiable bytes are never served.
   */
  const assertDownloadAllowed = ({ tenantId, actorId, fileId,
    isAdmin = false, currentSha256 = null } = {}) => {
    if (!tenantId || !actorId || !fileId)
      throw new HttpError(403, "FILE_NOT_VERIFIED",
        "download gate needs tenant, actor and file from server records",
        BN_BY_CODE.FILE_NOT_VERIFIED,
        { status: "unavailable", reason: "gate_input_missing" });
    if (typeof currentSha256 !== "string" || !SHA256_RE.test(currentSha256))
      throw new HttpError(403, "FILE_NOT_VERIFIED",
        "current content hash is required; unverifiable bytes stay blocked",
        BN_BY_CODE.FILE_NOT_VERIFIED,
        { status: "unavailable", reason: "current_hash_required" });
    try {
      return service.assertUsable({
        tenantId, actorId, fileId,
        isAdmin: isAdmin === true, currentSha256,
        // This helper's contract is server-record hashes only (see
        // above), so a mismatch here IS host-observed byte change.
        hostObservedHash: true,
      });
    } catch (err) {
      throw verificationWiringHttpError(err);
    }
  };

  /** Session-ctx form of the gate for authenticated download paths. */
  const assertDownloadAllowedForCtx = async (ctx, fileId,
    { currentSha256 = null } = {}) => {
    requireSession(ctx);
    await checkMembership(ctx);
    return assertDownloadAllowed({
      tenantId: ctx.tenantId, actorId: ctx.accountId, fileId,
      isAdmin: actorFor(ctx).role === "admin", currentSha256,
    });
  };

  /** Enqueue actual uploaded bytes for verification (step 5). The
   *  response view is sanitized like every other body here. */
  const enqueueUpload = (input) => {
    try {
      const r = service.enqueue(input);
      return { ...r, verification: sanitizeVerificationBody(r.verification) };
    } catch (err) {
      throw verificationWiringHttpError(err);
    }
  };

  /** Drive queued verifications (worker loop calls this). */
  const processPending = (limit = 100) => service.processAll(limit);

  return {
    routes,
    service,
    get scannerConfigured() { return Boolean(service.scanner?.scan); },
    enqueueUpload,
    processPending,
    assertDownloadAllowed,
    assertDownloadAllowedForCtx,
  };
}
