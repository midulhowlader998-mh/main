/**
 * Steps 56-60 photo upload (avatars) shared wiring — coordinator layer.
 *
 * The avatars module (apps/api/src/modules/avatars) passed QA + Security
 * at code level (docs/qa/steps-0056-0060-qa.md,
 * docs/security/steps-0056-0060-security.md) but nothing mounted it:
 * no routes on the server, and identity's avatarUrl had no binding to
 * a published variant. This module is that host side — construction,
 * provider ports, error translation and the avatarUrl port only;
 * topic module internals are not edited here. Mounting these routes
 * in wiring.js, the OpenAPI document and PROGRESS stay with the
 * coordinator.
 *
 * Providers (design: three host ports, none faked here):
 *   deps.storage    AvatarStorage   { put(key, bytes, contentType),
 *                                     delete(key) }
 *   deps.processor  AvatarProcessor { process(input) -> variants }
 *   deps.scanner    AvatarScanner   { scan(bytes, format) -> verdict }
 * None of the three exists in this repo yet, so with no deps an
 * upload answers the module's honest blocked_* status with HTTP 503
 * and the previous photo stays current — never a fake publish. A
 * provider that is present but malformed (missing methods) throws
 * TypeError at construction: a half-configured host must fail at
 * boot, not silently degrade to "unconfigured" or, worse, publish.
 * deps.requireScanClean defaults to true; only the literal `false`
 * waives it (a written host risk decision — the scan state is still
 * reported "pending", never "clean").
 *
 * deps.publicBaseUrl is the public base variant URLs are built from
 * (e.g. https://cdn.example.com/avatars). It is validated at
 * construction with identity's own validateAvatarUrl, so a base whose
 * variant URLs identity would reject (http, localhost, private IP,
 * credentials, query/fragment) fails at boot instead of publishing
 * photos whose avatarUrl can never be bound. Absent base = variant
 * url: null and avatarUrl: null — no guessed URL, ever.
 *
 * avatarUrl binding (the identity connection): `avatarPort` matches
 * identity/profile's ProfileAvatarPort ({ avatarFor(accountId) ->
 * { url } | null }) and `avatarUrlFor(accountId)` is the synchronous
 * read. Both return ONLY a currently published variant URL, re-run
 * through validateAvatarUrl; blocked/failed/deleted/superseded photos
 * yield null (initials), never a stale or client-supplied URL.
 * deps.syncAvatarUrl(accountId, urlOrNull, { assetId }) is the
 * optional write-through for the legacy identity avatarUrl column:
 * called only after a real publish (validated variant URL) or a real
 * delete (null). If it throws, the photo state is still the truth —
 * the response says avatarUrlSync.synced: false with the reason
 * instead of pretending the column moved.
 *
 * Request rules enforced here, on top of the module's own:
 *   - actor only from ctx.accountId (the authenticated session the
 *     app layer verified); body fields naming an owner/status/key/url
 *     are rejected by the module route, never ignored;
 *   - raw body size cap before base64 decode (AVATAR_BODY_LIMIT_BYTES;
 *     the coordinator must raise the app bodyLimitBytes to at least
 *     this or the app layer 413s large-but-legal photos first — the
 *     server default is 1,000,000 bytes, a 5 MiB photo is ~7 MB of
 *     base64 JSON);
 *   - Idempotency-Key header (wins) or body idempotencyKey; both
 *     present and different is a 422, not a silent pick;
 *   - AvatarError (code + statusCode) translated to the server
 *     HttpError (status + code + Bangla/English message) — untranslated
 *     it would collapse to a bare 500 in toHttpError;
 *   - storage keys stripped from every response body, defensively,
 *     even though the module's public shapes never carry them.
 *
 * Honest limits: the default store is the module's in-memory
 * reference store (not persistent, single process; the PostgreSQL
 * adapter for migrations/0001_avatars.sql does not exist yet —
 * inject deps.store when it does). No storage/processor/scanner
 * provider is configured by this file, so live publishing stays
 * blocked until the host supplies real ones and the flow is proven
 * end to end. Customers 0, revenue 0, pilot 0.
 */
import { HttpError } from "./errors.js";
import {
  AvatarError, AvatarService, MAX_AVATAR_BYTES, VARIANT_SIZES,
  avatarRoutes,
} from "../modules/avatars/index.ts";
import { validateAvatarUrl } from "../modules/identity/validation.ts";

/** Every avatar route and its gate; the coordinator mounts exactly
 *  these, so route-table drift is visible in one place. */
export const AVATAR_ROUTE_PERMISSIONS = Object.freeze({
  "POST /api/v1/profile/avatar": "authenticated",
  "DELETE /api/v1/profile/avatar": "authenticated",
  "GET /api/v1/profile/avatar": "authenticated",
  "GET /api/v1/accounts/:id/avatar": "public",
});

/** Largest legal JSON body: base64 of a 5 MiB photo plus the small
 *  envelope fields (contentType, crop, idempotencyKey). The app layer
 *  must allow at least this many bytes for the upload route. */
export const AVATAR_BODY_LIMIT_BYTES =
  Math.ceil(MAX_AVATAR_BYTES / 3) * 4 + 8192;

const BN_BY_CODE = {
  AVATAR_ACCESS_DENIED: "প্রথমে লগইন করতে হবে",
  VALIDATION_ERROR: "তথ্য ঠিকভাবে দেওয়া হয়নি",
  IMAGE_TOO_LARGE: "ছবিটি অনুমোদিত আকারের চেয়ে বড়",
  IMAGE_TYPE_MISMATCH: "ঘোষিত ছবির ধরন আসল ছবির সঙ্গে মেলে না",
  IMAGE_FORMAT_UNSUPPORTED: "এই ধরনের ছবি গ্রহণ করা হয় না; JPEG, PNG বা WebP দিন",
  IMAGE_ANIMATED: "চলমান (animated) ছবি গ্রহণ করা হয় না",
  IMAGE_POLYGLOT: "ছবির ফাইলে অতিরিক্ত তথ্য লুকানো আছে; গ্রহণ করা হয়নি",
  IMAGE_MALFORMED: "ছবির ফাইলটি ত্রুটিপূর্ণ",
  IMAGE_TRUNCATED: "ছবির ফাইলটি অসম্পূর্ণ",
  IMAGE_EMPTY: "ছবির ফাইল খালি",
  IMAGE_TOO_SMALL: "ছবিটি খুব ছোট",
  IMAGE_DIMENSIONS_EXCEEDED: "ছবির মাত্রা অনুমোদিত সীমার চেয়ে বড়",
  IMAGE_METADATA_REMAINS: "ছবিতে অতিরিক্ত তথ্য রয়ে গেছে; গ্রহণ করা হয়নি",
  IDEMPOTENCY_CONFLICT: "একই Idempotency-Key ভিন্ন ছবির জন্য ব্যবহার হয়েছে",
  MODULE_DISABLED: "ছবি আপলোড সাময়িকভাবে বন্ধ আছে",
  UPLOAD_RATE_LIMITED: "অনেক বেশি আপলোড হয়েছে; কিছুক্ষণ পরে আবার চেষ্টা করুন",
  PAYLOAD_TOO_LARGE: "অনুরোধের বডি অনুমোদিত সীমার চেয়ে বড়",
  NOT_FOUND: "খুঁজে পাওয়া যায়নি",
};
const BN_BY_STATUS = {
  400: "তথ্য ঠিকভাবে দেওয়া হয়নি",
  401: "প্রথমে লগইন করতে হবে",
  403: "এই কাজের অনুমতি আপনার নেই",
  404: "খুঁজে পাওয়া যায়নি",
  409: "একই তথ্য আগেই আছে বা অবস্থা বদলে গেছে",
  413: "আকার বা সীমা ছাড়িয়ে গেছে",
  422: "বর্তমান অবস্থায় এই কাজ করা যাবে না",
  429: "অনেক বেশি অনুরোধ হয়েছে; কিছুক্ষণ পরে আবার চেষ্টা করুন",
  503: "এই সেবা সাময়িকভাবে বন্ধ বা চালু করা হয়নি",
};

/** Translate a module AvatarError into the server HttpError shape.
 *  Anything else passes through untouched (the app layer turns it
 *  into a generic 500 and logs it — internals never reach the client). */
export function avatarHttpError(err) {
  if (err instanceof HttpError) return err;
  if (err instanceof AvatarError) {
    const status = Number.isInteger(err.statusCode) ? err.statusCode : 422;
    return new HttpError(
      status, err.code, String(err.message ?? err.code),
      BN_BY_CODE[err.code] ?? BN_BY_STATUS[status] ?? BN_BY_STATUS[422],
      err.details && typeof err.details === "object"
        ? { ...err.details } : undefined);
  }
  return err;
}

const SECRET_KEYS = new Set(
  ["storageKey", "orphanedKeys", "deletionPendingKeys"]);

/** Defence in depth: no storage key ever leaves in a response body,
 *  whatever shape a future module result takes. */
function stripStorageKeys(value, depth = 0) {
  if (depth > 6 || value === null || typeof value !== "object") return value;
  if (Array.isArray(value))
    return value.map((v) => stripStorageKeys(v, depth + 1));
  const out = {};
  for (const [k, v] of Object.entries(value)) {
    if (SECRET_KEYS.has(k)) continue;
    out[k] = stripStorageKeys(v, depth + 1);
  }
  return out;
}

function requireProvider(name, provider, methods) {
  if (provider === null || provider === undefined) return null;
  if (typeof provider !== "object" && typeof provider !== "function")
    throw new TypeError(`avatar ${name} provider must be an object or null`);
  for (const method of methods)
    if (typeof provider[method] !== "function")
      throw new TypeError(
        `avatar ${name} provider is missing ${method}() — ` +
        "refusing to boot half-configured");
  return provider;
}

function validatePublicBaseUrl(raw) {
  if (raw === null || raw === undefined) return null;
  if (typeof raw !== "string" || !raw.trim())
    throw new TypeError("avatar publicBaseUrl must be a non-empty string or null");
  const base = raw.trim().replace(/\/+$/, "");
  if (/[?#\s\\]/.test(base))
    throw new TypeError(
      "avatar publicBaseUrl must not contain a query, fragment, " +
      "whitespace or backslash");
  try {
    // A variant URL built on this base must be a URL identity will
    // accept as avatarUrl; check that now, at boot, not after publish.
    validateAvatarUrl(`${base}/probe/256`);
  } catch {
    throw new TypeError(
      "avatar publicBaseUrl must be a public https base whose variant " +
      "URLs identity accepts as avatarUrl (no http, localhost, " +
      "private IP or credentials)");
  }
  return base;
}

/** Pick the variant URL identity should show: the preferred size when
 *  present, else the largest published variant that has a URL. */
export function pickAvatarVariantUrl(avatar, preferredSize = 256) {
  const variants = avatar?.variants;
  if (!Array.isArray(variants)) return null;
  const withUrl = variants.filter(
    (v) => v && typeof v.url === "string" && v.url.length > 0);
  if (!withUrl.length) return null;
  const preferred = withUrl.find((v) => v.size === preferredSize);
  const chosen = preferred ??
    [...withUrl].sort((a, b) => (b.size ?? 0) - (a.size ?? 0))[0];
  try {
    return validateAvatarUrl(chosen.url);
  } catch {
    return null; // a URL identity would reject never reaches avatarUrl
  }
}

/**
 * Build the wired avatar service + routes.
 *
 * deps (all optional; absent provider = honestly blocked, see header):
 *   storage, processor, scanner   provider ports (shapes above)
 *   publicBaseUrl                 public https base for variant URLs
 *   requireScanClean              only literal false waives the scan
 *   rateLimit, store, now, newId  passed to AvatarService
 *   displayNameFor(accountId)     display name for the initials
 *                                 fallback (sync or async; a throw
 *                                 yields initials: null, reads stay up)
 *   syncAvatarUrl(accountId, urlOrNull, { assetId })
 *                                 legacy identity avatarUrl write-through
 *   preferredVariantSize          variant avatarUrl binds to (256)
 *   logger                        optional { error } sink
 *
 * Returns { service, routes, avatarPort, avatarUrlFor, status,
 *           bodyLimitBytes } — routes are
 * [{ method, path, permission, handler }], handler(ctx) ->
 * { status, body } with ctx as the app layer builds it (accountId
 * from the verified session, params, body, rawBody, headers).
 */
export function createAvatarWiring(deps = {}) {
  if (!deps || typeof deps !== "object" || Array.isArray(deps))
    throw new TypeError("createAvatarWiring deps must be an object");
  const storage = requireProvider("storage", deps.storage, ["put", "delete"]);
  const processor = requireProvider("processor", deps.processor, ["process"]);
  const scanner = requireProvider("scanner", deps.scanner, ["scan"]);
  const publicBaseUrl = validatePublicBaseUrl(deps.publicBaseUrl);
  const requireScanClean = deps.requireScanClean !== false;
  const preferredVariantSize = deps.preferredVariantSize ?? 256;
  if (!VARIANT_SIZES.includes(preferredVariantSize))
    throw new TypeError(
      `preferredVariantSize must be one of ${VARIANT_SIZES.join("/")}`);
  const displayNameFor = typeof deps.displayNameFor === "function"
    ? deps.displayNameFor : null;
  const syncAvatarUrl = typeof deps.syncAvatarUrl === "function"
    ? deps.syncAvatarUrl : null;
  const logger = deps.logger ?? null;

  const service = new AvatarService({
    ...(deps.store ? { store: deps.store } : {}),
    storage, processor, scanner, requireScanClean, publicBaseUrl,
    ...(deps.rateLimit ? { rateLimit: deps.rateLimit } : {}),
    ...(deps.now ? { now: deps.now } : {}),
    ...(deps.newId ? { newId: deps.newId } : {}),
  });

  /** The one avatarUrl truth: published variant URL or null. */
  function avatarUrlFor(accountId) {
    return pickAvatarVariantUrl(
      service.getAvatar(accountId).avatar, preferredVariantSize);
  }

  /** identity/profile ProfileAvatarPort: { url } for a published
   *  photo, null for initials. A malformed account id is "no photo",
   *  not an outage; real store failures throw so profile can say
   *  "unavailable" instead of silently showing initials. */
  const avatarPort = {
    async avatarFor(accountId) {
      let url;
      try {
        url = avatarUrlFor(accountId);
      } catch (err) {
        if (err instanceof AvatarError &&
            err.code === "AVATAR_ACCESS_DENIED") return null;
        throw err;
      }
      return url ? { url } : null;
    },
  };

  async function initialsName(accountId) {
    if (!displayNameFor) return null;
    try {
      const name = await displayNameFor(accountId);
      return typeof name === "string" && name.trim() ? name : null;
    } catch (err) {
      logger?.error?.("avatar displayNameFor failed", err);
      return null;
    }
  }

  /** Write-through to the legacy identity column, honestly reported.
   *  Never called with a guessed URL or for an unpublished photo. */
  async function syncAvatarUrlHonest(accountId, url, assetId) {
    if (!syncAvatarUrl) return { synced: false, reason: "not_wired" };
    if (url === undefined)
      return { synced: false, reason: "public_base_url_unconfigured" };
    try {
      await syncAvatarUrl(accountId, url, { assetId: assetId ?? null });
      return { synced: true };
    } catch (err) {
      logger?.error?.("avatar syncAvatarUrl failed", err);
      return { synced: false, reason: "sync_failed" };
    }
  }

  const moduleRoutes = avatarRoutes(service);
  const moduleHandler = (method, path) =>
    moduleRoutes.find((r) => r.method === method && r.path === path).handler;

  async function guard(fn) {
    try {
      const result = await fn();
      return { status: result.status, body: stripStorageKeys(result.body) };
    } catch (err) {
      throw avatarHttpError(err);
    }
  }

  const routes = [
    {
      method: "POST", path: "/api/v1/profile/avatar",
      permission: AVATAR_ROUTE_PERMISSIONS["POST /api/v1/profile/avatar"],
      handler: (ctx) => guard(async () => {
        // Body cap before any base64 decode work. rawBody is what the
        // app layer read; a direct caller without it still hits the
        // module's decoded-size cap.
        if (typeof ctx?.rawBody === "string" &&
            Buffer.byteLength(ctx.rawBody) > AVATAR_BODY_LIMIT_BYTES)
          throw new HttpError(413, "PAYLOAD_TOO_LARGE",
            `request body exceeds ${AVATAR_BODY_LIMIT_BYTES} bytes`,
            BN_BY_CODE.PAYLOAD_TOO_LARGE,
            { limitBytes: AVATAR_BODY_LIMIT_BYTES });
        const headerKey = ctx?.headers?.["idempotency-key"];
        const bodyKey = ctx?.body?.idempotencyKey;
        if (headerKey !== undefined && typeof headerKey !== "string")
          throw new HttpError(422, "VALIDATION_ERROR",
            "Idempotency-Key header must be a string",
            BN_BY_CODE.VALIDATION_ERROR);
        if (headerKey !== undefined && bodyKey !== undefined &&
            headerKey !== bodyKey)
          throw new HttpError(422, "VALIDATION_ERROR",
            "Idempotency-Key header and body idempotencyKey differ",
            BN_BY_CODE.VALIDATION_ERROR);
        const result = await moduleHandler("POST", "/api/v1/profile/avatar")({
          accountId: ctx?.accountId, // session only, never the body
          params: ctx?.params ?? {},
          body: ctx?.body,
          headers: ctx?.headers ?? {},
        });
        const body = result.body;
        // avatarUrl always mirrors the CURRENT published photo: the
        // new one after publish, the untouched old one after a
        // blocked/failed attempt.
        const avatarUrl = pickAvatarVariantUrl(body.avatar, preferredVariantSize);
        const avatarUrlSync = body.published
          ? await syncAvatarUrlHonest(ctx.accountId,
              avatarUrl ?? undefined, body.assetId)
          : { synced: false, reason: body.status };
        return { status: result.status,
                 body: { ...body, avatarUrl, avatarUrlSync } };
      }),
    },
    {
      method: "DELETE", path: "/api/v1/profile/avatar",
      permission: AVATAR_ROUTE_PERMISSIONS["DELETE /api/v1/profile/avatar"],
      handler: (ctx) => guard(async () => {
        const result = await moduleHandler(
          "DELETE", "/api/v1/profile/avatar")({
          accountId: ctx?.accountId, params: ctx?.params ?? {},
          body: ctx?.body, headers: ctx?.headers ?? {},
        });
        const avatarUrlSync = result.body.deleted
          ? await syncAvatarUrlHonest(ctx.accountId, null, null)
          : { synced: false, reason: "no_photo" };
        return { status: result.status,
                 body: { ...result.body, avatarUrl: null, avatarUrlSync } };
      }),
    },
    {
      method: "GET", path: "/api/v1/profile/avatar",
      permission: AVATAR_ROUTE_PERMISSIONS["GET /api/v1/profile/avatar"],
      handler: (ctx) => guard(async () => {
        const accountId = ctx?.accountId;
        const view = service.getAvatar(
          accountId, await initialsName(accountId));
        return { status: 200, body: {
          ...view,
          avatarUrl: pickAvatarVariantUrl(view.avatar, preferredVariantSize),
          policy: service.uploadPolicy(),
        } };
      }),
    },
    {
      method: "GET", path: "/api/v1/accounts/:id/avatar",
      permission: AVATAR_ROUTE_PERMISSIONS["GET /api/v1/accounts/:id/avatar"],
      handler: (ctx) => guard(async () => {
        const id = ctx?.params?.id;
        // Profile avatarVisibility governs the public route too:
        // a private/members photo never leaves through here.
        if (typeof deps.canViewAvatar === "function") {
          let allowed = false;
          try { allowed = (await deps.canViewAvatar(id)) === true; }
          catch { allowed = false; }
          if (!allowed) {
            return { status: 200, body: {
              accountId: id, avatar: null, avatarUrl: null,
              initials: null, visibility: "private",
            } };
          }
        }
        let view;
        try {
          view = service.getAvatar(id, await initialsName(id));
        } catch (err) {
          // A malformed id is simply not found on the public route —
          // no auth-shaped answer, no existence oracle beyond the
          // public photo itself.
          if (err instanceof AvatarError &&
              err.code === "AVATAR_ACCESS_DENIED")
            throw new HttpError(404, "NOT_FOUND", "account not found",
                                BN_BY_CODE.NOT_FOUND);
          throw err;
        }
        return { status: 200, body: {
          ...view,
          avatarUrl: pickAvatarVariantUrl(view.avatar, preferredVariantSize),
        } };
      }),
    },
  ];

  /** Provider truth for readiness/coordinator checks. providersReady
   *  means the ports exist — live publishing is proven only by a real
   *  upload reaching a real provider, which this file cannot claim. */
  function status() {
    const blockedReasons = [];
    if (!scanner && requireScanClean) blockedReasons.push("blocked_scan_pending");
    if (!processor) blockedReasons.push("blocked_processor_unconfigured");
    if (!storage) blockedReasons.push("blocked_storage_unconfigured");
    return {
      storageConfigured: storage !== null,
      processorConfigured: processor !== null,
      scannerConfigured: scanner !== null,
      publicBaseUrlConfigured: publicBaseUrl !== null,
      requireScanClean,
      uploadsEnabled: service.uploadPolicy().uploadsEnabled,
      providersReady: blockedReasons.length === 0,
      blockedReasons,
      avatarUrlSyncWired: syncAvatarUrl !== null,
      storeMode: deps.store ? "injected" : "memory-reference-not-persistent",
      bodyLimitBytes: AVATAR_BODY_LIMIT_BYTES,
    };
  }

  return { service, routes, avatarPort, avatarUrlFor, status,
           bodyLimitBytes: AVATAR_BODY_LIMIT_BYTES };
}
