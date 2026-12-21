/**
 * Steps 81-85 — file upload shared-wiring follow-up.
 *
 * The upload module passed QA/Security at module level
 * (docs/qa/steps-0081-0085-qa.md,
 * docs/security/steps-0081-0085-security.md; design
 * docs/architecture/steps-0081-0085-file-upload-design.md). What
 * remained was the shared wiring: mount the upload-owned route table
 * (modules/files/upload/routes.js) on the real HTTP surface with the
 * session/tenant binding, context policy and caps intact, and with
 * honest blocked storage when no adapter exists. This module is that
 * wiring as a drop-in route table; it does not edit infra-wiring.js
 * itself — the coordinator mounts it there (exact steps below).
 *
 * COORDINATOR MOUNTING (read before registering):
 *  - Mount inside infra-wiring.js registerInfraModules, in the files
 *    mount, after the existing FilesService instance exists:
 *      const uploadWiring = createFileUploadWiring({
 *        files, tenant, rbac,
 *        storageAdapter: filesDeps.storageAdapter ?? null });
 *    filesDeps destructuring must pull storageAdapter out so it is
 *    not spread into FilesService options. With no adapter the
 *    wiring passes null through: start answers an honest
 *    503 STORAGE_NOT_CONFIGURED and creates no record — never inject
 *    InMemoryStorage as a production default (it is test/dev only
 *    and its own status() says durable:false).
 *  - The POST route below REPLACES the existing
 *    POST /api/v1/files/uploads entry in infra-wiring.js (same
 *    method+path, same tenant.resource.create gate). Never append
 *    beside it: the registry rejects duplicate method+path
 *    atomically, and if the old entry somehow registered first its
 *    gaps stay live (no context policy, a pending record created
 *    even with no storage behind it). Spread ...uploadWiring.routes
 *    in place of that one entry, BEFORE GET /api/v1/files/:id —
 *    the router is first-match, so GET /api/v1/files/uploads would
 *    otherwise be shadowed as file id "uploads". Inside this table
 *    contexts/storage-status already precede :uploadId.
 *  - Add the seven new entries of UPLOAD_ROUTE_PERMISSIONS to
 *    INFRA_ROUTE_PERMISSIONS (the POST entry is already there with
 *    the same gate) or infra-wiring's mount() gate-drift check
 *    throws at boot. That is the intended fail-loud behaviour.
 *  - Old-route relationship beyond the replaced POST: the legacy
 *    POST /api/v1/files/:id/complete + confirmUploadReceived host
 *    port stays only to drain pending records created before this
 *    wiring; new uploads never use it (completion is proven by the
 *    storage adapter's own stat inside UploadService). Retire it
 *    once no pre-wiring pending records remain. Answer-shape change
 *    clients must absorb: start now requires `context`, returns
 *    { upload, deduplicated } (201, or 200 on idempotent replay),
 *    and bytes arrive as JSON { chunkBase64 } on the chunks route
 *    (this server accepts JSON bodies only; the chunk route carries
 *    a bodyLimitBytes sized for a full base64 chunk). A completed
 *    upload is completed_pending_verification with usable:false
 *    until verification (steps 86-90) releases it — never report
 *    it usable from this layer.
 *  - Still the coordinator's, not claimed here: applying the
 *    upload session migration in sequence, OpenAPI overrides
 *    (openapi-overrides/files.js), scheduling
 *    uploadWiring.service.sweepExpired(), and live-HTTP proof.
 *    Customers 0, revenue 0, pilot 0.
 *
 * Routes (all under /api/v1/files/uploads):
 *  - POST /                              tenant.resource.create (replacement)
 *  - GET  /                              tenant.resource.read (own uploads)
 *  - GET  /contexts                      tenant.resource.read
 *  - GET  /storage-status                tenant.resource.read
 *  - GET  /:uploadId                     tenant.resource.read
 *  - POST /:uploadId/chunks              tenant.resource.update
 *  - POST /:uploadId/complete            tenant.resource.update
 *  - POST /:uploadId/cancel              tenant.resource.update
 *
 * Actor identity and tenant come only from the verified session
 * (ctx.accountId / ctx.tenantId); body/query tenantId, ownerId,
 * isAdmin, maxBytes and friends are allowlist-dropped here and again
 * in upload/routes.js, so a caller can neither act for another
 * tenant/owner nor raise a context cap. Membership of the bound
 * tenant is re-read per request (deps.tenant.membershipRole or
 * deps.membershipRole, required — construction fails closed without
 * it), mirroring infra-wiring's tenant.* rule so a stale custom-role
 * grant without membership gets nothing. If deps.rbac / deps.can is
 * given, the route's permission code is also re-checked in-handler;
 * the framework gate remains the primary enforcement either way.
 */
import { HttpError } from "./errors.js";
import { UploadService, createUploadRoutes } from "../modules/files/upload/index.js";

export const UPLOAD_WIRING_BASE = "/api/v1/files/uploads";
/** Old infra route these routes replace (never mount both). */
export const UPLOAD_REPLACED_ROUTE_KEYS = Object.freeze([
  "POST /api/v1/files/uploads",
]);
/** Gate per route; coordinator merges into INFRA_ROUTE_PERMISSIONS. */
export const UPLOAD_ROUTE_PERMISSIONS = Object.freeze({
  "POST /api/v1/files/uploads": "tenant.resource.create",
  "GET /api/v1/files/uploads": "tenant.resource.read",
  "GET /api/v1/files/uploads/contexts": "tenant.resource.read",
  "GET /api/v1/files/uploads/storage-status": "tenant.resource.read",
  "GET /api/v1/files/uploads/:uploadId": "tenant.resource.read",
  "POST /api/v1/files/uploads/:uploadId/chunks": "tenant.resource.update",
  "POST /api/v1/files/uploads/:uploadId/complete": "tenant.resource.update",
  "POST /api/v1/files/uploads/:uploadId/cancel": "tenant.resource.update",
});

/** Drop the replaced route from a route table (e.g. the files mount). */
export function dropReplacedUploadRoutes(routes) {
  if (!Array.isArray(routes)) {
    throw new TypeError("dropReplacedUploadRoutes needs a routes array");
  }
  const replaced = new Set(UPLOAD_REPLACED_ROUTE_KEYS);
  return routes.filter(
    (route) => !replaced.has(`${route?.method} ${route?.path}`));
}

const MAX_CHUNK_CEILING = 8 * 1024 * 1024; // module design: chunk <= 8 MiB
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
  503: "আপলোড এখন চালু করা হয়নি বা সাময়িকভাবে বন্ধ আছে",
};
const bad = (code, en, status = 400) =>
  new HttpError(status, code, en, BN_BY_STATUS[status] ?? BN_BY_STATUS[400]);
const pick = (obj, keys) => {
  const out = {};
  for (const k of keys) if (obj && obj[k] !== undefined) out[k] = obj[k];
  return out;
};

/** Defence in depth: storageKey must never reach a response body. */
function stripStorageKey(value) {
  if (Array.isArray(value)) return value.map(stripStorageKey);
  if (!value || typeof value !== "object") return value;
  const out = {};
  for (const [k, v] of Object.entries(value)) {
    if (k === "storageKey") continue;
    out[k] = stripStorageKey(v);
  }
  return out;
}

/**
 * Strictly decode one base64 chunk. Buffer.from(..., "base64") alone
 * silently ignores invalid characters, so the alphabet/padding shape
 * and the encoded-length cap are checked first; the decoded size is
 * capped before the bytes reach the service (which caps again).
 */
export function decodeChunkBase64(value, maxChunkBytes) {
  if (typeof value !== "string" || value.length === 0)
    throw bad("CHUNK_INVALID", "chunkBase64 must be a non-empty base64 string", 422);
  const maxEncoded = Math.ceil(maxChunkBytes / 3) * 4;
  if (value.length > maxEncoded)
    throw bad("CHUNK_TOO_LARGE",
      `chunk exceeds the ${maxChunkBytes}-byte limit`, 413);
  if (value.length % 4 !== 0 || !/^[A-Za-z0-9+/]+={0,2}$/.test(value))
    throw bad("CHUNK_INVALID", "chunkBase64 is not valid base64", 422);
  const chunk = Buffer.from(value, "base64");
  if (chunk.length === 0)
    throw bad("CHUNK_INVALID", "chunk must be non-empty bytes", 422);
  if (chunk.length > maxChunkBytes)
    throw bad("CHUNK_TOO_LARGE",
      `chunk is ${chunk.length} bytes; limit is ${maxChunkBytes}`, 413);
  return chunk;
}

function capInt(value, name, { min, max, fallback }) {
  if (value === undefined) return fallback;
  if (!Number.isInteger(value) || value < min || value > max)
    throw new TypeError(
      `createFileUploadWiring: deps.${name} must be an integer ${min}..${max}`);
  return value;
}

/**
 * Build the steps 81-85 upload wiring.
 * deps: { files, storageAdapter?|storage?, uploadService?,
 *         tenant?|membershipRole, rbac?|can?,
 *         maxActivePerOwner?, maxChunkBytes?, sessionTtlSeconds?,
 *         now?, idGen? }
 * Exactly one service source: a prebuilt uploadService, or files
 * (the existing FilesService from infra-wiring) plus an optional
 * storage adapter — absent adapter means honest blocked storage,
 * never an in-memory substitute. Caps are coordinator-set only and
 * bounded here so a wiring typo cannot disable them; context
 * type/size policy itself lives in the module and cannot be raised
 * by any caller. Returns { routes, service, storageStatus,
 * replacedRouteKeys }.
 */
export function createFileUploadWiring(deps = {}) {
  const membershipRole = typeof deps.membershipRole === "function"
    ? deps.membershipRole
    : typeof deps.tenant?.membershipRole === "function"
      ? deps.tenant.membershipRole.bind(deps.tenant)
      : null;
  if (!membershipRole)
    throw new TypeError(
      "createFileUploadWiring needs deps.tenant.membershipRole or deps.membershipRole (tenant binding fails closed)");

  const capDeps = ["maxActivePerOwner", "maxChunkBytes", "sessionTtlSeconds"]
    .filter((k) => deps[k] !== undefined);
  let service;
  if (deps.uploadService !== undefined) {
    if (deps.files !== undefined || deps.storageAdapter !== undefined ||
        deps.storage !== undefined || capDeps.length)
      throw new TypeError(
        "createFileUploadWiring: pass either uploadService alone or files/storageAdapter/caps, not both");
    service = deps.uploadService;
    for (const method of ["start", "writeChunk", "complete", "cancel",
      "get", "listMine", "storageStatus"]) {
      if (!service || typeof service[method] !== "function")
        throw new TypeError(
          `createFileUploadWiring needs an upload service (missing ${method})`);
    }
  } else {
    const files = deps.files;
    for (const method of ["initiateUpload", "getFile", "completeUpload",
      "abortUpload"]) {
      if (!files || typeof files[method] !== "function")
        throw new TypeError(
          `createFileUploadWiring needs the existing files service (missing ${method})`);
    }
    // No adapter -> UploadService's BlockedStorage: start is an
    // honest 503 before any record exists. A malformed adapter
    // throws in assertStoragePort instead of degrading silently.
    service = new UploadService({
      files,
      storage: deps.storageAdapter ?? deps.storage ?? null,
      maxActivePerOwner: capInt(deps.maxActivePerOwner, "maxActivePerOwner",
        { min: 1, max: 20, fallback: 5 }),
      maxChunkBytes: capInt(deps.maxChunkBytes, "maxChunkBytes",
        { min: 1, max: MAX_CHUNK_CEILING, fallback: MAX_CHUNK_CEILING }),
      sessionTtlSeconds: capInt(deps.sessionTtlSeconds, "sessionTtlSeconds",
        { min: 60, max: 86_400, fallback: 3600 }),
      ...(deps.now ? { now: deps.now } : {}),
      ...(deps.idGen ? { idGen: deps.idGen } : {}),
    });
  }
  const maxChunkBytes = Number.isInteger(service.maxChunkBytes) &&
      service.maxChunkBytes > 0
    ? Math.min(service.maxChunkBytes, MAX_CHUNK_CEILING)
    : MAX_CHUNK_CEILING;
  const uploadRoutes = createUploadRoutes(service);

  const canCode = (ctx, code) => {
    if (typeof deps.can === "function")
      return deps.can(ctx.accountId, code, { tenantId: ctx.tenantId }) === true;
    if (deps.rbac && typeof deps.rbac.can === "function")
      return deps.rbac.can(ctx.accountId, code, { tenantId: ctx.tenantId }) === true;
    return null; // no permission source: framework gate is the enforcement
  };

  // Session/tenant binding, re-checked in-handler so the table fails
  // closed even if mounted without the framework permission gate.
  const bindActor = async (ctx, permission) => {
    if (!ctx?.accountId || typeof ctx.accountId !== "string")
      throw new HttpError(401, "UNAUTHENTICATED",
        "authentication required", BN_BY_STATUS[401]);
    if (!ctx.tenantId || typeof ctx.tenantId !== "string")
      throw new HttpError(403, "PERMISSION_DENIED",
        "this module requires a tenant bound to the session",
        BN_BY_STATUS[403], { permission, reason: "tenant_required" });
    const role = await membershipRole(ctx.tenantId, ctx.accountId);
    if (!role)
      throw new HttpError(403, "PERMISSION_DENIED",
        "this module requires membership of the bound tenant",
        BN_BY_STATUS[403], { permission, reason: "not_tenant_member" });
    if (canCode(ctx, permission) === false)
      throw new HttpError(403, "PERMISSION_DENIED",
        `permission denied: ${permission}`, BN_BY_STATUS[403],
        { permission, reason: "not_granted" });
    return { tenantId: ctx.tenantId, actorId: ctx.accountId };
  };

  const dispatch = (permission, build) => async (ctx) => {
    const actor = await bindActor(ctx, permission);
    const result = await uploadRoutes.handle({
      method: build.method,
      path: build.path(ctx),
      actor,
      body: build.body ? build.body(ctx) : {},
      query: build.query ? build.query(ctx) : {},
      chunk: build.chunk ? build.chunk(ctx) : null,
    });
    if (result.status >= 400) {
      const error = result.body?.error ?? {};
      const status = result.status >= 500 && result.status !== 503
        ? 500 : result.status;
      throw new HttpError(status,
        status === 500 ? "INTERNAL" : (error.code ?? "ERROR"),
        status === 500 ? "internal server error"
          : String(error.message ?? error.code ?? "request failed"),
        BN_BY_STATUS[status] ?? BN_BY_STATUS[400],
        error.details ? stripStorageKey(error.details) : undefined);
    }
    return { status: result.status, body: stripStorageKey(result.body) };
  };
  const route = (method, path, build, extra = {}) => ({
    method, path,
    permission: UPLOAD_ROUTE_PERMISSIONS[`${method} ${path}`],
    handler: dispatch(
      UPLOAD_ROUTE_PERMISSIONS[`${method} ${path}`],
      { method, ...build }),
    ...extra,
  });
  const idPath = (suffix = "") => (ctx) =>
    `/uploads/${encodeURIComponent(String(ctx.params?.uploadId ?? ""))}${suffix}`;

  const routes = [
    // Replacement for the old infra POST (context-bound, storage-
    // honest). Body allowlist: context policy fields only.
    route("POST", UPLOAD_WIRING_BASE, {
      path: () => "/uploads",
      body: (ctx) => pick(ctx.body, ["context", "filename", "contentType",
        "sizeBytes", "sha256", "visibility", "idempotencyKey"]),
    }),
    route("GET", UPLOAD_WIRING_BASE, {
      path: () => "/uploads",
      query: (ctx) => pick(ctx.query, ["state"]),
    }),
    // Static segments before :uploadId (router is first-match).
    route("GET", `${UPLOAD_WIRING_BASE}/contexts`, {
      path: () => "/uploads/contexts",
      query: (ctx) => {
        const locale = ctx.query?.locale ?? "bn";
        if (!["bn", "en"].includes(locale))
          throw bad("INVALID_QUERY", "locale must be bn or en");
        return { locale };
      },
    }),
    route("GET", `${UPLOAD_WIRING_BASE}/storage-status`, {
      path: () => "/uploads/storage-status",
    }),
    route("GET", `${UPLOAD_WIRING_BASE}/:uploadId`, { path: idPath() }),
    route("POST", `${UPLOAD_WIRING_BASE}/:uploadId/chunks`, {
      path: idPath("/chunks"),
      // Bytes travel as base64 JSON on this server; a raw `chunk`
      // body field is never read.
      chunk: (ctx) => decodeChunkBase64(ctx.body?.chunkBase64, maxChunkBytes),
    }, {
      // Full base64 chunk + JSON overhead, within the router's
      // 16 MiB ceiling; every other route keeps the server default.
      bodyLimitBytes: Math.ceil(maxChunkBytes / 3) * 4 + 1024,
    }),
    route("POST", `${UPLOAD_WIRING_BASE}/:uploadId/complete`,
      { path: idPath("/complete") }),
    route("POST", `${UPLOAD_WIRING_BASE}/:uploadId/cancel`,
      { path: idPath("/cancel") }),
  ];

  return {
    routes,
    service,
    storageStatus: () => service.storageStatus(),
    replacedRouteKeys: UPLOAD_REPLACED_ROUTE_KEYS,
  };
}
