/**
 * Wave 13 Dev3 — files + audit + domains + language HTTP wiring.
 *
 * None of these four modules ships routes.js, so this layer defines
 * the HTTP surface over their services. Permission model (only codes
 * already in the RBAC catalog, proven at boot below — no catalog
 * expansion, so a gate can pass/fail for a real reason):
 *  - files: tenant.resource.read/create/update in the session-bound
 *    tenant (delete/revoke use update: the service enforces
 *    owner-or-admin, and resource.delete would lock a member out of
 *    deleting their own file). Owner/admin membership additionally maps
 *    to the module's isAdmin; manager/member/viewer never do, and a
 *    body isAdmin/ownerId/tenantId is never read.
 *  - audit: tenant.audit.read (entries/head/verify) and
 *    tenant.audit.export in the bound tenant only — there is NO
 *    generic append route, because a tenant admin must not be able
 *    to forge audit evidence over HTTP. Legal hold + retention
 *    purge are tenant.data.delete (owner only, non-delegatable).
 *  - domains: tenant.profile.read for own slug/custom-domain reads,
 *    tenant.settings.update for claim/rename/release/add/verify/ssl
 *    (owner/admin in the matrix). Slug check/suggest/resolve are
 *    authenticated (no tenant needed; a bound tenant only adds
 *    "yours" detection). Reserved names + routing confirmation are
 *    platform.system.configure, slug bans platform.content.moderate.
 *  - language: tenant.resource.* gates + membership-derived actor
 *    (owner/admin/manager = content admin, member/viewer = learner).
 *    Learner mutations need resource.create/update so a viewer
 *    (read-only) cannot enrol/review; content publish/import needs
 *    resource.publish, and the service's own admin check still
 *    blocks a member who holds resource.create.
 *  - every kill-switch: platform.kill_switch.toggle; snapshots and
 *    module-internal audit logs: platform.audit.read.
 * Tenant.* routes also re-read membership per request: a stale
 * custom-role grant without membership gets nothing.
 *
 * Honest host ports (nothing is faked when they are absent):
 *  - files bytes never pass through this JSON server. Initiate
 *    returns metadata only (storageKey stripped, always);
 *    complete answers 503 UPLOAD_TRANSFER_NOT_CONFIGURED until
 *    filesDeps.confirmUploadReceived({tenantId, accountId, fileId,
 *    body}) returns the host-observed {actualSizeBytes,
 *    actualSha256?, headerBytes}. The scanner callback is a
 *    signature-verified public route that answers 503
 *    SCANNER_NOT_CONFIGURED until filesDeps.verifyScannerSignature
 *    ({headers, rawBody, body}) is injected (then scannerConfigured
 *    defaults true); an unverified "clean" is never recorded.
 *    Signed-link redeem answers 503 BYTE_DELIVERY_NOT_CONFIGURED
 *    WITHOUT consuming the link until filesDeps.deliverBytes
 *    ({storageKey, file, ...}) is injected; storageKey is passed
 *    to that host port only and stripped from every response.
 *    Delete reports bytesDeletion "host_required" unless
 *    filesDeps.deleteBytes(storageKey) confirms.
 *  - files signing secret: filesDeps.signingSecret, or an ephemeral
 *    per-process secret when absent (links die on restart, like
 *    every other in-memory default here; scan-state says which).
 *  - domains: no DNS resolver / SSL provider by default, so verify
 *    honestly stays pending_dns (dns_resolver_not_configured) and
 *    SSL pending (ssl_provider_not_configured). Inject
 *    domainsDeps.dnsResolver / sslProvider / rootDomain (rootDomain
 *    defaults to the tenant root domain).
 *  - language: zero content ships; an admin imports packs with
 *    provenance. Module events are relayed to the audit chain of
 *    the bound tenant (drainEvents); while audit append is
 *    kill-switched off the events stay queued, never dropped.
 *  - audit service is shared with the login-audit binding: an
 *    injected auditDeps.service is the same instance both use.
 *
 * Persistence honesty: in-memory defaults, so persistent: true in
 * wiring.js also requires injected files/audit/domains/language
 * services.
 */
import { randomBytes } from "node:crypto";
import { HttpError } from "./errors.js";
import { PERMISSION_BY_CODE } from "../modules/rbac/catalog.js";
import { FilesService } from "../modules/files/index.js";
import { AuditService } from "../modules/audit/index.js";
import { DomainsService } from "../modules/domains/index.js";
import { LanguageService } from "../modules/language/index.js";
import { createSubdomainWiring } from "./wiring-steps-0041-0045.js";
import { createAuditLedgerWiring } from "./wiring-steps-0066-0070.js";
import { createFileUploadWiring } from "./wiring-steps-0081-0085.js";
import { createFileVerificationWiring } from "./wiring-steps-0086-0090.js";

const STATUS_BY_CODE = {
  VALIDATION: 400, VALIDATION_ERROR: 400, PII_ID: 400,
  UNKNOWN_FLAG: 400, ACTOR_REQUIRED: 400, REASON_REQUIRED: 400,
  EVIDENCE_REQUIRED: 400, TENANT_REQUIRED: 400,
  NOT_FOUND: 404, FILE_NOT_FOUND: 404, DOMAIN_NOT_FOUND: 404,
  SLUG_NOT_YOURS: 404, DOMAIN_NOT_YOURS: 404, NOT_ENROLLED: 404,
  NO_TRANSFORM: 404,
  FORBIDDEN: 403, FILE_FORBIDDEN: 403, ADMIN_REQUIRED: 403,
  SCAN_UNVERIFIED: 403, LINK_INVALID: 403, LINK_REVOKED: 403,
  LINK_PURPOSE_MISMATCH: 403, LINK_DOWNLOAD_LIMIT: 403,
  IDEMPOTENCY_CONFLICT: 409, SLUG_TAKEN: 409, DOMAIN_TAKEN: 409,
  TENANT_HAS_SLUG: 409, NAME_RESERVED: 409, SLUG_REUSE_BANNED: 409,
  DOMAIN_REUSE_BANNED: 409, DOMAIN_ALREADY_ADDED: 409,
  DOMAIN_ALREADY_VERIFIED: 409, LEGAL_HOLD: 409,
  UPLOAD_NOT_PENDING: 409, SCAN_NOT_APPLICABLE: 409,
  FILE_NOT_DOWNLOADABLE: 409, CARD_SUSPENDED: 409,
  ALREADY_ANSWERED: 409, INVALID_STATE: 409, SLUG_NOT_BANNED: 409,
  SIZE_EXCEEDED: 413, QUOTA_EXCEEDED: 413,
  SIZE_MISMATCH: 422, CHECKSUM_MISMATCH: 422, CHECKSUM_INVALID: 422,
  MAGIC_MISMATCH: 422, HEADER_REQUIRED: 422, DOMAIN_LIMIT: 422,
  SSL_NOT_ELIGIBLE: 422, ROUTING_NOT_ELIGIBLE: 422,
  VERIFY_TOO_SOON: 429, DAILY_NEW_LIMIT: 429,
  UPLOAD_EXPIRED: 410, LINK_EXPIRED: 410,
  MODULE_DISABLED: 503,
};
const BN_BY_STATUS = {
  400: "তথ্য ঠিকভাবে দেওয়া হয়নি",
  401: "প্রথমে লগইন করতে হবে",
  403: "এই কাজের অনুমতি আপনার নেই",
  404: "খুঁজে পাওয়া যায়নি",
  409: "একই তথ্য আগেই আছে বা অবস্থা বদলে গেছে",
  410: "মেয়াদ শেষ হয়ে গেছে",
  413: "আকার বা সীমা ছাড়িয়ে গেছে",
  422: "বর্তমান অবস্থায় এই কাজ করা যাবে না",
  429: "অনেক বেশি অনুরোধ হয়েছে; কিছুক্ষণ পরে আবার চেষ্টা করুন",
  502: "বাইরের সেবা থেকে সাড়া পাওয়া যায়নি",
  503: "এই সেবা সাময়িকভাবে বন্ধ বা চালু করা হয়নি",
};

/** Translate a module error (code, maybe statusCode) into HttpError. */
export function infraHttpError(err) {
  if (err instanceof HttpError) return err;
  if (err && typeof err.code === "string" && err.code) {
    const status = Number.isInteger(err.statusCode) ? err.statusCode
      : STATUS_BY_CODE[err.code] ?? 400;
    const details = err.details && typeof err.details === "object"
      ? { ...err.details } : {};
    for (const k of ["field", "slug", "domain", "reuseBanUntil",
      "retryAfterSeconds", "flag", "status", "fileId"]) {
      if (err[k] !== undefined && details[k] === undefined) details[k] = err[k];
    }
    const httpErr = new HttpError(status, err.code,
      String(err.message ?? err.code),
      BN_BY_STATUS[status] ?? BN_BY_STATUS[400],
      Object.keys(details).length ? details : undefined);
    if (Number.isInteger(details.retryAfterSeconds)) {
      httpErr.headers = { "retry-after": String(details.retryAfterSeconds) };
    }
    return httpErr;
  }
  return err;
}

const pick = (obj, keys) => {
  const out = {};
  for (const k of keys) if (obj && obj[k] !== undefined) out[k] = obj[k];
  return out;
};
const bad = (code, en) => new HttpError(400, code, en, BN_BY_STATUS[400]);
const notConfigured = (code, en) =>
  new HttpError(503, code, en, BN_BY_STATUS[503]);
function intQuery(value, field) {
  if (value === undefined) return undefined;
  const n = Number(value);
  if (!Number.isInteger(n)) throw bad("INVALID_QUERY", `${field} must be an integer`);
  return n;
}

/** Every infra route and its gate; registerInfraModules proves the
 *  mounted tables match this exactly, so drift fails at boot. */
export const INFRA_ROUTE_PERMISSIONS = Object.freeze({
  // files
  "POST /api/v1/files/uploads": "tenant.resource.create",
  "GET /api/v1/files/uploads": "tenant.resource.read",
  "GET /api/v1/files/uploads/contexts": "tenant.resource.read",
  "GET /api/v1/files/uploads/storage-status": "tenant.resource.read",
  "GET /api/v1/files/uploads/:uploadId": "tenant.resource.read",
  "POST /api/v1/files/uploads/:uploadId/chunks": "tenant.resource.update",
  "POST /api/v1/files/uploads/:uploadId/complete": "tenant.resource.update",
  "POST /api/v1/files/uploads/:uploadId/cancel": "tenant.resource.update",
  "GET /api/v1/files/:id/verification": "tenant.resource.read",
  "POST /api/v1/files/:id/verification/revalidate": "tenant.resource.update",
  "GET /api/v1/files/:id/verification/download-gate": "tenant.resource.read",
  "GET /api/v1/files": "tenant.resource.read",
  "GET /api/v1/files/quota": "tenant.resource.read",
  "PATCH /api/v1/files/quota": "tenant.settings.update",
  "GET /api/v1/files/scan-state": "platform.audit.read",
  "GET /api/v1/files/audit": "platform.audit.read",
  "POST /api/v1/files/sweep": "platform.system.configure",
  "GET /api/v1/files/kill-switch": "platform.audit.read",
  "POST /api/v1/files/kill-switch": "platform.kill_switch.toggle",
  "POST /api/v1/files/links/redeem": "public:signature-verified",
  "POST /api/v1/files/scan-callback": "public:signature-verified",
  "GET /api/v1/files/:id": "tenant.resource.read",
  "POST /api/v1/files/:id/complete": "tenant.resource.update",
  "POST /api/v1/files/:id/abort": "tenant.resource.update",
  "POST /api/v1/files/:id/links": "tenant.resource.create",
  "DELETE /api/v1/files/:id/links/:jti": "tenant.resource.update",
  "DELETE /api/v1/files/:id": "tenant.resource.update",
  // audit
  "GET /api/v1/audit/entries": "tenant.audit.read",
  "GET /api/v1/audit/entries/:seq": "tenant.audit.read",
  "GET /api/v1/audit/head": "tenant.audit.read",
  "GET /api/v1/audit/verify": "tenant.audit.read",
  "GET /api/v1/audit/coverage": "tenant.audit.read",
  "POST /api/v1/audit/export": "tenant.audit.export",
  "POST /api/v1/audit/legal-hold": "tenant.data.delete",
  "POST /api/v1/audit/legal-hold/release": "tenant.data.delete",
  "POST /api/v1/audit/retention": "tenant.data.delete",
  "GET /api/v1/audit/kill-switch": "platform.audit.read",
  "POST /api/v1/audit/kill-switch": "platform.kill_switch.toggle",
  // domains
  "GET /api/v1/domains/slug/check": "authenticated",
  "GET /api/v1/domains/slug/suggestions": "authenticated",
  "GET /api/v1/domains/slug": "tenant.profile.read",
  "GET /api/v1/domains/slug/settings": "tenant.profile.read",
  "POST /api/v1/domains/slug": "tenant.settings.update",
  "PATCH /api/v1/domains/slug": "tenant.settings.update",
  "DELETE /api/v1/domains/slug": "tenant.settings.update",
  "POST /api/v1/domains/slug/ban": "platform.content.moderate",
  "POST /api/v1/domains/slug/ban/lift": "platform.content.moderate",
  "GET /api/v1/domains/custom": "tenant.profile.read",
  "POST /api/v1/domains/custom": "tenant.settings.update",
  "GET /api/v1/domains/custom/:domain": "tenant.profile.read",
  "DELETE /api/v1/domains/custom/:domain": "tenant.settings.update",
  "POST /api/v1/domains/custom/:domain/reissue": "tenant.settings.update",
  "POST /api/v1/domains/custom/:domain/verify": "tenant.settings.update",
  "POST /api/v1/domains/custom/:domain/ssl": "tenant.settings.update",
  "POST /api/v1/domains/custom/:domain/routing": "platform.system.configure",
  "DELETE /api/v1/domains/custom/:domain/routing": "platform.system.configure",
  "GET /api/v1/domains/reserved": "platform.audit.read",
  "POST /api/v1/domains/reserved": "platform.system.configure",
  "GET /api/v1/domains/resolve": "authenticated",
  "GET /api/v1/domains/audit": "platform.audit.read",
  "GET /api/v1/domains/kill-switch": "platform.audit.read",
  "POST /api/v1/domains/kill-switch": "platform.kill_switch.toggle",
  // language
  "GET /api/v1/language/health": "public",
  "POST /api/v1/language/enrollments": "tenant.resource.create",
  "GET /api/v1/language/enrollments": "tenant.resource.read",
  "PATCH /api/v1/language/enrollments/:languageCode": "tenant.resource.update",
  "GET /api/v1/language/vocab": "tenant.resource.read",
  "POST /api/v1/language/vocab": "tenant.resource.create",
  "POST /api/v1/language/vocab/:id/publish": "tenant.resource.publish",
  "POST /api/v1/language/vocab/:id/archive": "tenant.resource.publish",
  "GET /api/v1/language/frames": "tenant.resource.read",
  "POST /api/v1/language/frames": "tenant.resource.create",
  "POST /api/v1/language/frames/:id/publish": "tenant.resource.publish",
  "POST /api/v1/language/frames/:id/archive": "tenant.resource.publish",
  "POST /api/v1/language/packs/import": "tenant.resource.publish",
  "POST /api/v1/language/cards": "tenant.resource.create",
  "POST /api/v1/language/cards/next": "tenant.resource.create",
  "GET /api/v1/language/cards/due": "tenant.resource.read",
  "POST /api/v1/language/cards/:id/review": "tenant.resource.update",
  "POST /api/v1/language/cards/:id/reset": "tenant.resource.update",
  "POST /api/v1/language/drills": "tenant.resource.create",
  "POST /api/v1/language/drills/:id/submit": "tenant.resource.update",
  "GET /api/v1/language/progress": "tenant.resource.read",
  "GET /api/v1/language/attempts": "tenant.resource.read",
  "GET /api/v1/language/kill-switch": "platform.audit.read",
  "POST /api/v1/language/kill-switch": "platform.kill_switch.toggle",
});

for (const [key, permission] of Object.entries(INFRA_ROUTE_PERMISSIONS)) {
  if (permission.includes(".") && !PERMISSION_BY_CODE.has(permission)) {
    throw new Error(
      `infra-wiring: ${key} gate ${permission} is not in the RBAC catalog`);
  }
}

/**
 * Construct (or accept injected) files/audit/domains/language
 * services and register their routes. Returns the services.
 */
export function registerInfraModules(app, {
  tenant, rbac, now = null, rootDomain = null,
  filesDeps = {}, auditDeps = {}, domainsDeps = {}, languageDeps = {},
  reservedChecker = null,
  // Steps 46-50 joint list: a name added through the old domains
  // reserved route is forwarded into ReservedNamesService so the
  // similarity rules (not only exact match) guard every entry point.
  onReservedNameAdded = null,
} = {}) {
  const msNow = now ? () => now().getTime() : undefined;
  const dateNow = now ? () => now() : undefined;

  const {
    service: filesService, signingSecret, confirmUploadReceived,
    verifyScannerSignature, deliverBytes, deleteBytes,
    // Steps 81-90 host ports: object-storage adapter for upload
    // sessions (absent = honest 503, never in-memory), AV scanner
    // port for verification (absent = unavailable, fail-closed),
    // and a byte reader so verification inspects the actual stored
    // bytes on completion (absent = verification cannot enqueue and
    // the download gate stays closed).
    storageAdapter = null, verificationScanner = null,
    verificationService = null, readStoredBytes = null,
    ...filesOpts
  } = filesDeps;
  const signingSecretSource = filesService ? "injected-service"
    : signingSecret ? "injected" : "ephemeral-process";
  const files = filesService ?? new FilesService({
    signingSecret: signingSecret ?? randomBytes(32).toString("base64url"),
    scannerConfigured: Boolean(verifyScannerSignature || verificationScanner),
    ...(msNow ? { now: msNow } : {}),
    ...filesOpts,
  });

  const { service: auditService, tenantId: _loginChain, onError: _onError,
    ...auditOpts } = auditDeps;
  // SEC-23: keyed chain by default. An ephemeral per-process key
  // still stops DB-write forgery within the process lifetime; a
  // durable deployment MUST inject auditDeps.chainKey (held outside
  // the DB) so exports verify after restart.
  const audit = auditService ?? new AuditService({
    ...(msNow ? { now: msNow } : {}),
    chainKey: randomBytes(32).toString("base64url"),
    ...auditOpts,
  });

  const { service: domainsService, ...domainsOpts } = domainsDeps;
  const domains = domainsService ?? new DomainsService({
    ...(rootDomain ? { rootDomain } : {}),
    ...(dateNow ? { now: dateNow } : {}),
    ...domainsOpts,
  });

  // Steps 41-45: subdomain layer replaces the old slug handlers.
  // authorize: read/check any member, mutations owner/admin only.
  const subdomainWiring = createSubdomainWiring({
    domains,
    reservedChecker: async (input) => {
      // One list, not two: names added through the old domains
      // reserved route (domains.store.dynamicReserved) block here
      // too, and the joint 46-50 checker decides everything else.
      const name = String(input?.name ?? "").toLowerCase();
      if (domains.store?.dynamicReserved?.has?.(name)) {
        return { reserved: true, status: "reserved", reason: "reserved" };
      }
      if (reservedChecker) return reservedChecker(input);
      return { reserved: false, status: "allowed", normalized: name };
    },
    ...(rootDomain ? { rootDomain } : {}),
    ...(dateNow ? { now: dateNow } : {}),
    authorize: async ({ actorAccountId, tenantId, action }) => {
      if (!actorAccountId || !tenantId) return false;
      const role = await tenant.membershipRole(tenantId, actorAccountId);
      if (!role) return false;
      return action === "read" || action === "check"
        ? true : role === "owner" || role === "admin";
    },
  });

  const { service: languageService, ...languageOpts } = languageDeps;
  const language = languageService ?? new LanguageService({
    ...(dateNow ? { clock: dateNow } : {}), ...languageOpts,
  });

  // ---- shared helpers -------------------------------------------------
  const route = (method, path, status, fn, extra = {}) => {
    const permission = INFRA_ROUTE_PERMISSIONS[`${method} ${path}`];
    if (!permission) {
      throw new TypeError(`infra-wiring: no gate declared for ${method} ${path}`);
    }
    return {
      method, path, permission, ...extra,
      handler: async (ctx) => {
        try {
          let tenantRole = null;
          if (permission.startsWith("tenant.")) {
            tenantRole = ctx.tenantId && ctx.accountId
              ? await tenant.membershipRole(ctx.tenantId, ctx.accountId)
              : null;
            if (!tenantRole) {
              throw new HttpError(403, "PERMISSION_DENIED",
                "this module requires membership of the bound tenant",
                "এই প্রতিষ্ঠানের সদস্য না হলে এই অংশ ব্যবহার করা যাবে না",
                { permission, reason: "not_tenant_member" });
            }
          }
          const result = await fn({ ...ctx, tenantRole });
          if (result && typeof result === "object" &&
              Number.isInteger(result.status) && "body" in result) {
            return result;
          }
          return { status, body: result };
        } catch (err) {
          throw infraHttpError(err);
        }
      },
    };
  };
  const isTenantAdmin = (ctx) =>
    ctx.tenantRole === "owner" || ctx.tenantRole === "admin";
  const killSwitchRoutes = (base, service) => [
    route("GET", `${base}/kill-switch`, 200,
      () => service.killSwitch.snapshot()),
    route("POST", `${base}/kill-switch`, 200, (ctx) => {
      if (typeof ctx.body.value !== "boolean") {
        throw bad("INVALID_FIELD", "value must be a boolean");
      }
      return service.killSwitch.set(ctx.body.flag, ctx.body.value,
        { by: ctx.accountId, reason: ctx.body.reason ?? null });
    }),
  ];
  const mount = (name, routes) => {
    for (const r of routes) {
      const declared = INFRA_ROUTE_PERMISSIONS[`${r.method} ${r.path}`];
      if (declared !== r.permission) {
        throw new TypeError(
          `infra-wiring: ${r.method} ${r.path} gate drift (${r.permission} != ${declared})`);
      }
    }
    app.registry.registerModule({ name, routes });
  };

  // ============================ files =================================
  const fileActor = (ctx) => ({
    tenantId: ctx.tenantId, actorId: ctx.accountId, isAdmin: isTenantAdmin(ctx),
  });
  // Steps 81-85: context-bound upload sessions replace the legacy
  // metadata-only initiate (same POST path/gate). No storage adapter
  // = start answers honest 503 STORAGE_NOT_CONFIGURED, no record.
  const uploadWiring = createFileUploadWiring({
    files, tenant, rbac, storageAdapter,
    ...(msNow ? { now: msNow } : {}),
  });
  // Steps 86-90: ONE verification instance shared by routes, enqueue
  // on completion and the download gate. No scanner = unavailable
  // (fail-closed), never a fake clean.
  const verificationWiring = createFileVerificationWiring({
    ...(verificationService ? { service: verificationService } : {}),
    scanner: verificationScanner,
    membershipRole: (tenantId, accountId) =>
      tenant.membershipRole(tenantId, accountId),
    isAdmin: (ctx) => isTenantAdmin(ctx),
    ...(msNow ? { now: msNow } : {}),
  });
  const verificationScannerName =
    typeof verificationScanner?.name === "string" && verificationScanner.name
      ? verificationScanner.name : "verification-scanner";
  // After a verification verdict, mirror it into the files record so
  // downloadable/usable tell the same truth as the gate: cleared ->
  // clean (the verdict was host-verified inside the verification
  // service), infected -> quarantined. Other blocks stay pending;
  // the gate blocks them regardless. A mirror failure (e.g. an
  // earlier infected verdict is terminal) is reported, not hidden.
  const syncVerificationToFiles = async (tenantId, fileId, view) => {
    if (!view) return null;
    const result = view.status === "cleared" ? "clean"
      : view.status === "blocked" && view.reason === "infected"
        ? "infected" : null;
    if (!result) return null;
    try {
      await files.recordScanResult({
        tenantId, fileId, scanner: verificationScannerName,
        result, signatureVerified: true,
      });
      return result;
    } catch (err) {
      return `failed:${err?.code ?? "ERROR"}`;
    }
  };
  // Enqueue the ACTUAL stored bytes for verification and settle one
  // processing pass. Bytes come from the host reader port or an
  // adapter read(); without either, verification honestly cannot
  // run and the gate stays closed (no record = not cleared).
  const enqueueVerification = async ({ tenantId, file, bytes = null }) => {
    let actual = bytes instanceof Uint8Array ? bytes : null;
    if (!actual && typeof readStoredBytes === "function") {
      actual = await readStoredBytes({
        tenantId, fileId: file.id, ownerId: file.ownerId,
      });
    }
    if (!(actual instanceof Uint8Array) &&
        storageAdapter && typeof storageAdapter.read === "function") {
      actual = await storageAdapter.read(
        `${tenantId}/${file.id}.${file.extension}`);
    }
    if (!(actual instanceof Uint8Array)) {
      return {
        status: "unavailable", reason: "bytes_not_supplied_by_host",
        canDownload: false,
        message: "Verification could not run: the host supplied no stored bytes; the file stays blocked.",
      };
    }
    const enqueued = verificationWiring.enqueueUpload({
      tenantId, ownerId: file.ownerId, fileId: file.id,
      filename: file.filename, declaredExtension: file.extension,
      visibility: file.visibility, bytes: actual,
    });
    await verificationWiring.processPending();
    const view = verificationWiring.service.getStatus({
      tenantId, actorId: file.ownerId, fileId: file.id, isAdmin: true,
    });
    const synced = await syncVerificationToFiles(tenantId, file.id, view);
    return { ...view, ...(synced ? { filesScanSync: synced } : {}),
      deduplicated: enqueued.deduplicated === true };
  };
  // Download gate (steps 86-90): compulsory before issuing or
  // redeeming a signed link, re-checked with the stored record's own
  // hash. No verification record / no hash / not cleared = 403,
  // fail-closed; a legacy scanner-callback "clean" alone no longer
  // authorizes bytes.
  const assertVerificationGate = ({ tenantId, actorId, isAdmin, file }) => {
    if (!verificationWiring.service.records?.has?.(file.id)) {
      throw new HttpError(403, "FILE_NOT_VERIFIED",
        "file has no verification record; download is blocked until verification clears it",
        BN_BY_STATUS[403],
        { status: "unavailable", reason: "verification_not_enqueued" });
    }
    return verificationWiring.assertDownloadAllowed({
      tenantId, actorId, fileId: file.id, isAdmin,
      currentSha256: file.sha256 ?? null,
    });
  };
  mount("files", [
    // Upload sessions first: GET /files/uploads must not be shadowed
    // by GET /files/:id. Completion also enqueues verification with
    // the actual stored bytes and settles one processing pass.
    ...uploadWiring.routes.map((r) => route(r.method, r.path, 200,
      async (ctx) => {
        const result = await r.handler(ctx);
        if (r.method === "POST" &&
            r.path === "/api/v1/files/uploads/:uploadId/complete" &&
            result?.body?.upload?.fileId) {
          const file = files.getFile({
            tenantId: ctx.tenantId, actorId: ctx.accountId,
            fileId: result.body.upload.fileId, isAdmin: isTenantAdmin(ctx),
          }).file;
          const verification = await enqueueVerification(
            { tenantId: ctx.tenantId, file });
          return { status: result.status,
            body: { ...result.body, verification } };
        }
        return result;
      },
      r.bodyLimitBytes ? { bodyLimitBytes: r.bodyLimitBytes } : {})),
    // Verification status/revalidate/download-gate. Revalidate also
    // settles processing and mirrors the verdict into files.
    ...verificationWiring.routes.map((r) => route(r.method, r.path, 200,
      async (ctx) => {
        const result = await r.handler(ctx);
        if (r.method === "POST" &&
            r.path === "/api/v1/files/:id/verification/revalidate") {
          await verificationWiring.processPending();
          const file = files.getFile({
            ...fileActor(ctx), fileId: ctx.params.id }).file;
          const view = verificationWiring.service.getStatus({
            tenantId: ctx.tenantId, actorId: ctx.accountId,
            fileId: ctx.params.id, isAdmin: isTenantAdmin(ctx),
          });
          const synced = await syncVerificationToFiles(
            ctx.tenantId, ctx.params.id, view);
          return { status: 200, body: {
            verification: view,
            ...(synced ? { filesScanSync: synced } : {}),
            fileStatus: file.status, scanStatus: file.scanStatus,
          } };
        }
        return result;
      })),
    route("GET", "/api/v1/files/quota", 200,
      (ctx) => files.quotaUsage(ctx.tenantId)),
    route("PATCH", "/api/v1/files/quota", 200, async (ctx) => ({
      limits: await files.setQuotaLimits(ctx.tenantId,
        pick(ctx.body, ["maxStorageBytes", "maxFiles", "maxPendingUploads"])),
      usage: files.quotaUsage(ctx.tenantId),
    })),
    route("GET", "/api/v1/files/scan-state", 200, () => ({
      ...files.scanState(),
      signingSecretSource,
      scannerCallbackConfigured: Boolean(verifyScannerSignature),
      byteTransferConfigured: Boolean(confirmUploadReceived),
      byteDeliveryConfigured: Boolean(deliverBytes),
      uploadStorage: uploadWiring.storageStatus(),
      verificationScannerConfigured: verificationWiring.scannerConfigured,
      verificationByteReaderConfigured:
        typeof readStoredBytes === "function" ||
        typeof storageAdapter?.read === "function",
    })),
    route("GET", "/api/v1/files/audit", 200,
      () => ({ audit: files.auditLog() })),
    route("POST", "/api/v1/files/sweep", 200,
      () => files.sweepExpiredUploads()),
    ...killSwitchRoutes("/api/v1/files", files),
    route("POST", "/api/v1/files/links/redeem", 200, async (ctx) => {
      // No byte delivery wired: refuse BEFORE redeeming so the
      // link's download count is not consumed for nothing.
      if (typeof deliverBytes !== "function") {
        throw notConfigured("BYTE_DELIVERY_NOT_CONFIGURED",
          "no byte-delivery host port is configured; the link was not redeemed");
      }
      // Steps 86-90 gate BEFORE consuming: peek the verified token
      // (signature/expiry/revocation checked, nothing consumed),
      // resolve the file record server-side, and require cleared
      // verification for its current hash.
      const peeked = files.peekSignedLink(ctx.body.token,
        { purpose: ctx.body.purpose ?? null }).file;
      assertVerificationGate({
        tenantId: peeked.tenantId, actorId: peeked.ownerId,
        isAdmin: true, file: peeked,
      });
      const { storageKey, ...rest } = await files.redeemSignedLink(
        ctx.body.token, { purpose: ctx.body.purpose ?? null });
      const delivery = await deliverBytes({ storageKey, ...rest });
      if (!delivery) {
        throw new HttpError(502, "BYTE_DELIVERY_FAILED",
          "byte delivery failed after the link was redeemed (download counted)",
          BN_BY_STATUS[502]);
      }
      return { ...rest, delivery };
    }),
    route("POST", "/api/v1/files/scan-callback", 200, async (ctx) => {
      if (typeof verifyScannerSignature !== "function") {
        throw notConfigured("SCANNER_NOT_CONFIGURED",
          "no scanner signature verifier is configured; scan result not recorded");
      }
      const verified = await verifyScannerSignature({
        headers: ctx.headers, rawBody: ctx.rawBody, body: ctx.body,
      });
      if (verified !== true) {
        throw new HttpError(403, "SCAN_UNVERIFIED",
          "scanner callback signature did not verify", BN_BY_STATUS[403]);
      }
      return files.recordScanResult({
        ...pick(ctx.body, ["tenantId", "fileId", "scanner", "result", "detail"]),
        signatureVerified: true,
      });
    }),
    route("GET", "/api/v1/files", 200, (ctx) => files.listFiles({
      ...fileActor(ctx),
      status: ctx.query.status ?? null,
      ownerId: ctx.query.ownerId ?? null,
      search: ctx.query.search ?? null,
      limit: intQuery(ctx.query.limit, "limit") ?? 50,
      cursor: ctx.query.cursor ?? null,
    })),
    route("GET", "/api/v1/files/:id", 200, (ctx) =>
      files.getFile({ ...fileActor(ctx), fileId: ctx.params.id })),
    route("POST", "/api/v1/files/:id/complete", 200, async (ctx) => {
      // Retry of a completion that already landed (e.g. via the
      // upload-session route) answers the same idempotent success
      // in every configuration — scanner or not, transfer port or
      // not — instead of 503 UPLOAD_TRANSFER_NOT_CONFIGURED.
      const replay = files.completedUploadReplay({
        ...fileActor(ctx), fileId: ctx.params.id });
      if (replay) {
        let verification;
        try {
          verification = verificationWiring.service.getStatus({
            tenantId: ctx.tenantId, actorId: ctx.accountId,
            fileId: ctx.params.id, isAdmin: isTenantAdmin(ctx),
          });
        } catch {
          verification = { status: "unavailable",
            reason: "verification_not_enqueued", canDownload: false };
        }
        return { ...replay, verification };
      }
      if (typeof confirmUploadReceived !== "function") {
        throw notConfigured("UPLOAD_TRANSFER_NOT_CONFIGURED",
          "no upload-transfer host port is configured; bytes were not received here and completion is not recorded");
      }
      const observed = await confirmUploadReceived({
        tenantId: ctx.tenantId, accountId: ctx.accountId,
        fileId: ctx.params.id, body: ctx.body,
      });
      if (!observed || typeof observed !== "object") {
        throw new HttpError(422, "UPLOAD_BYTES_NOT_CONFIRMED",
          "host did not confirm receiving the upload bytes", BN_BY_STATUS[422]);
      }
      const headerBytes = Array.isArray(observed.headerBytes)
        ? Uint8Array.from(observed.headerBytes) : observed.headerBytes;
      const completed = await files.completeUpload({
        ...fileActor(ctx), fileId: ctx.params.id,
        actualSizeBytes: observed.actualSizeBytes,
        actualSha256: observed.actualSha256 ?? null,
        headerBytes: headerBytes ?? null,
      });
      // Steps 86-90: verification inspects the actual bytes (host
      // may return them as observed.bytes, or via readStoredBytes);
      // without bytes it stays unavailable and the gate stays shut.
      const verification = await enqueueVerification({
        tenantId: ctx.tenantId, file: completed.file,
        bytes: observed.bytes instanceof Uint8Array
          ? observed.bytes
          : Array.isArray(observed.bytes)
            ? Uint8Array.from(observed.bytes) : null,
      });
      return { ...completed, verification };
    }),
    route("POST", "/api/v1/files/:id/abort", 200, (ctx) =>
      files.abortUpload({ ...fileActor(ctx), fileId: ctx.params.id })),
    route("POST", "/api/v1/files/:id/links", 201, async (ctx) => {
      // Gate first (steps 86-90): no cleared verification, no link —
      // even if a scanner callback already marked the file clean.
      const file = files.getFile({
        ...fileActor(ctx), fileId: ctx.params.id }).file;
      assertVerificationGate({
        tenantId: ctx.tenantId, actorId: ctx.accountId,
        isAdmin: isTenantAdmin(ctx), file,
      });
      const { url: _url, ...link } = await files.issueSignedLink({
        ...fileActor(ctx), fileId: ctx.params.id,
        ...pick(ctx.body, ["purpose", "ttlSeconds", "maxDownloads"]),
      });
      // Token travels in the body, never in a URL that gets logged.
      return { ...link, redeemPath: "/api/v1/files/links/redeem" };
    }),
    route("DELETE", "/api/v1/files/:id/links/:jti", 200, (ctx) =>
      files.revokeSignedLink({
        ...fileActor(ctx), fileId: ctx.params.id, jti: ctx.params.jti,
      })),
    route("DELETE", "/api/v1/files/:id", 200, async (ctx) => {
      const { storageKey, ...rest } = await files.deleteFile({
        ...fileActor(ctx), fileId: ctx.params.id,
      });
      if (typeof deleteBytes !== "function") return rest;
      try {
        const done = await deleteBytes(storageKey);
        return { ...rest, bytesDeletion: done ? "confirmed" : "host_required" };
      } catch {
        return { ...rest, bytesDeletion: "failed" };
      }
    }),
  ]);

  // ============================ audit =================================
  // Steps 66-70: the audit-owned route table replaces the old block —
  // viewer/actorRole now reach the service on every call (defense in
  // depth), GET /audit/coverage is new, entries default order is
  // "desc" (?order=asc still works), and there is still deliberately
  // NO append route. Membership re-check is preserved inside the
  // wiring for tenant.* routes.
  const auditWiring = createAuditLedgerWiring({ audit, rbac, tenant });
  mount("audit", auditWiring.routes);

  // =========================== domains ================================
  mount("domains", [
    ...subdomainWiring.routes,
    route("POST", "/api/v1/domains/slug/ban", 200, (ctx) =>
      domains.banSlug({
        slug: ctx.body.slug, by: ctx.accountId, reason: ctx.body.reason,
      })),
    route("POST", "/api/v1/domains/slug/ban/lift", 200, (ctx) =>
      domains.liftSlugBan({
        slug: ctx.body.slug, by: ctx.accountId, reason: ctx.body.reason,
      })),
    route("GET", "/api/v1/domains/custom", 200, (ctx) => ({
      domains: domains.listCustomDomains(ctx.tenantId),
    })),
    route("POST", "/api/v1/domains/custom", 201, (ctx) =>
      domains.addCustomDomain({
        tenantId: ctx.tenantId, domain: ctx.body.domain,
        actorId: ctx.accountId,
      })),
    route("GET", "/api/v1/domains/custom/:domain", 200, (ctx) =>
      domains.getCustomDomain({
        tenantId: ctx.tenantId, domain: ctx.params.domain,
      })),
    route("DELETE", "/api/v1/domains/custom/:domain", 200, (ctx) =>
      domains.removeCustomDomain({
        tenantId: ctx.tenantId, domain: ctx.params.domain,
        actorId: ctx.accountId, reason: ctx.body.reason ?? null,
      })),
    route("POST", "/api/v1/domains/custom/:domain/reissue", 200, (ctx) =>
      domains.reissueVerification({
        tenantId: ctx.tenantId, domain: ctx.params.domain,
        actorId: ctx.accountId,
      })),
    route("POST", "/api/v1/domains/custom/:domain/verify", 200, (ctx) =>
      domains.verifyCustomDomain({
        tenantId: ctx.tenantId, domain: ctx.params.domain,
        actorId: ctx.accountId,
      })),
    route("POST", "/api/v1/domains/custom/:domain/ssl", 200, (ctx) =>
      domains.requestSsl({
        tenantId: ctx.tenantId, domain: ctx.params.domain,
        actorId: ctx.accountId,
      })),
    route("POST", "/api/v1/domains/custom/:domain/routing", 200, (ctx) =>
      domains.markRoutingConfirmed({
        domain: ctx.params.domain, by: ctx.accountId,
        evidence: ctx.body.evidence,
      })),
    route("DELETE", "/api/v1/domains/custom/:domain/routing", 200, (ctx) =>
      domains.markRoutingLost({
        domain: ctx.params.domain, by: ctx.accountId,
        reason: ctx.body.reason,
      })),
    route("GET", "/api/v1/domains/reserved", 200,
      () => domains.listReserved()),
    route("POST", "/api/v1/domains/reserved", 201, async (ctx) => {
      const added = domains.addReservedName({
        name: ctx.body.name, by: ctx.accountId, reason: ctx.body.reason,
      });
      // Forward into the joint reserved-names list (similarity
      // rules everywhere). If this throws, the name still blocks
      // exact-match on every gate via dynamicReserved and the
      // error surfaces — retrying the same add re-runs the forward
      // (both stores are duplicate-safe), never a silent half-state
      // reported as success.
      if (onReservedNameAdded) {
        await onReservedNameAdded({
          name: added.name, by: ctx.accountId, reason: ctx.body.reason,
        });
      }
      return added;
    }),
    route("GET", "/api/v1/domains/resolve", 200, (ctx) =>
      domains.resolveHost(ctx.query.host)),
    route("GET", "/api/v1/domains/audit", 200,
      () => ({ audit: domains.auditLog() })),
    ...killSwitchRoutes("/api/v1/domains", domains),
  ]);

  // =========================== language ===============================
  const langActor = (ctx) => ({
    tenantId: ctx.tenantId,
    userId: ctx.accountId,
    role: ["owner", "admin", "manager"].includes(ctx.tenantRole)
      ? "admin" : "learner",
  });
  // Relay module events into the bound tenant's audit chain. While
  // audit append is kill-switched off, events stay queued in the
  // module (never drained-and-dropped); the next mutation relays
  // the backlog once appends are back.
  const relayLanguageEvents = async () => {
    if (!audit.killSwitch.isEnabled("append")) return;
    // Peek, append, then drain: an audit failure leaves the events
    // queued for the next mutation instead of drained-and-dropped.
    // The idempotency key (the language event id) makes a re-relay
    // after a drain-persistence failure a duplicate, not a second
    // audit entry; occurredAt pins the replay payload.
    const queued = [...language.store.events];
    for (const event of queued) {
      await audit.append({
        tenantId: event.tenantId,
        actorId: event.actorId,
        actorType: "user",
        action: `language.${event.action}`,
        resourceType: event.targetType,
        resourceId: event.targetId,
        outcome: "success",
        occurredAt: event.at,
        idempotencyKey: `language:${event.id}`,
        metadata: event.reason ? { reason: String(event.reason).slice(0, 500) } : {},
      });
    }
    if (queued.length) await language.drainEvents();
  };
  const langMutation = (fn) => async (ctx) => {
    const result = await fn(ctx);
    await relayLanguageEvents();
    return result;
  };
  const contentQuery = (ctx) => ({
    languageCode: ctx.query.languageCode,
    cefr: ctx.query.cefr,
    status: ctx.query.status,
    limit: intQuery(ctx.query.limit, "limit"),
    offset: intQuery(ctx.query.offset, "offset"),
  });
  mount("language", [
    route("GET", "/api/v1/language/health", 200, () => language.health()),
    route("POST", "/api/v1/language/enrollments", 201, langMutation(async (ctx) => {
      const result = await language.enroll(langActor(ctx),
        pick(ctx.body, ["languageCode", "sourceLanguageCode",
          "dailyGoalXp", "dailyNewLimit"]));
      return { status: result.created ? 201 : 200, body: result };
    })),
    route("GET", "/api/v1/language/enrollments", 200, (ctx) => ({
      enrollments: language.listEnrollments(langActor(ctx)),
    })),
    route("PATCH", "/api/v1/language/enrollments/:languageCode", 200,
      langMutation((ctx) => language.updateEnrollmentSettings(
        langActor(ctx), ctx.params.languageCode,
        pick(ctx.body, ["dailyGoalXp", "dailyNewLimit"])))),
    route("GET", "/api/v1/language/vocab", 200, (ctx) =>
      language.listVocab(langActor(ctx), contentQuery(ctx))),
    route("POST", "/api/v1/language/vocab", 201, langMutation((ctx) =>
      language.createVocab(langActor(ctx),
        pick(ctx.body, ["languageCode", "term", "meaningBn", "example",
          "exampleBn", "cefr", "skill", "source"])))),
    route("POST", "/api/v1/language/vocab/:id/publish", 200,
      langMutation((ctx) => language.publishVocab(langActor(ctx), ctx.params.id))),
    route("POST", "/api/v1/language/vocab/:id/archive", 200,
      langMutation((ctx) => language.archiveVocab(langActor(ctx), ctx.params.id))),
    route("GET", "/api/v1/language/frames", 200, (ctx) =>
      language.listFrames(langActor(ctx), contentQuery(ctx))),
    route("POST", "/api/v1/language/frames", 201, langMutation((ctx) =>
      language.createFrame(langActor(ctx),
        pick(ctx.body, ["languageCode", "pattern", "glossBn", "slots",
          "transforms", "alternatives", "cefr", "source"])))),
    route("POST", "/api/v1/language/frames/:id/publish", 200,
      langMutation((ctx) => language.publishFrame(langActor(ctx), ctx.params.id))),
    route("POST", "/api/v1/language/frames/:id/archive", 200,
      langMutation((ctx) => language.archiveFrame(langActor(ctx), ctx.params.id))),
    route("POST", "/api/v1/language/packs/import", 201, langMutation((ctx) =>
      language.importPack(langActor(ctx),
        pick(ctx.body, ["languageCode", "source", "publish", "vocab", "frames"])))),
    route("POST", "/api/v1/language/cards", 201, langMutation(async (ctx) => {
      const result = await language.addCard(langActor(ctx),
        pick(ctx.body, ["vocabId", "today"]));
      return { status: result.created ? 201 : 200, body: result };
    })),
    route("POST", "/api/v1/language/cards/next", 201, langMutation((ctx) =>
      language.addNextCards(langActor(ctx),
        pick(ctx.body, ["languageCode", "today", "count"])))),
    route("GET", "/api/v1/language/cards/due", 200, (ctx) =>
      language.dueQueue(langActor(ctx), {
        languageCode: ctx.query.languageCode,
        today: ctx.query.today,
        limit: intQuery(ctx.query.limit, "limit"),
      })),
    route("POST", "/api/v1/language/cards/:id/review", 200,
      langMutation((ctx) => language.reviewCard(langActor(ctx), {
        cardId: ctx.params.id,
        ...pick(ctx.body, ["grade", "today", "clientAttemptId"]),
      }))),
    route("POST", "/api/v1/language/cards/:id/reset", 200,
      langMutation((ctx) => language.resetCard(langActor(ctx), {
        cardId: ctx.params.id, ...pick(ctx.body, ["today"]),
      }))),
    route("POST", "/api/v1/language/drills", 201, langMutation((ctx) =>
      language.startDrill(langActor(ctx),
        pick(ctx.body, ["frameId", "today", "kind", "transformKind"])))),
    route("POST", "/api/v1/language/drills/:id/submit", 200,
      langMutation((ctx) => language.submitDrill(langActor(ctx), {
        drillId: ctx.params.id,
        ...pick(ctx.body, ["answer", "today", "clientAttemptId"]),
      }))),
    route("GET", "/api/v1/language/progress", 200, (ctx) =>
      language.getProgress(langActor(ctx), {
        languageCode: ctx.query.languageCode, today: ctx.query.today,
      })),
    route("GET", "/api/v1/language/attempts", 200, (ctx) =>
      language.listAttempts(langActor(ctx), {
        languageCode: ctx.query.languageCode,
        limit: intQuery(ctx.query.limit, "limit"),
        offset: intQuery(ctx.query.offset, "offset"),
      })),
    ...killSwitchRoutes("/api/v1/language", language),
  ]);

  return { files, audit, domains, language, subdomain: subdomainWiring.service,
    resolveHost: subdomainWiring.resolveHost,
    fileUploads: uploadWiring.service,
    fileVerification: verificationWiring.service,
    verificationWiring, uploadWiring };
}
