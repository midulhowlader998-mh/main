/**
 * HTTP server wiring (node:http, zero dependencies).
 *
 * createApp() builds the router + registry + auth and returns a
 * request handler plus start()/close(); nothing listens until start()
 * is called, so tests bind an ephemeral port and prove real flows
 * over real HTTP.
 *
 * Wave 9 security pipeline, in order, for every request:
 *  1. rate limit   per-IP global + strict credential bucket, then a
 *                  per-account bucket once the session is verified (429);
 *                  steps 141-145 add the category layer (login subject/
 *                  IP, search/upload/payment/general user/tenant/IP)
 *                  after auth/permission/CSRF, replacing the old IP
 *                  buckets on the login paths it covers so no dimension
 *                  is counted under two rule sets (wiring-steps-0141)
 *  2. routing      404 / 405
 *  3. auth         non-public routes need a verified session (401/501);
 *                  dead-cookie logout with intent proof answers 200
 *                  alreadySignedOut and clears the stale cookies (2.6)
 *  4. permission   dotted codes need an RBAC grant (403, deny-by-default)
 *  5. CSRF         cookie-authenticated writes need x-csrf-token, and
 *                  cross-origin writes need an allowlisted Origin (403)
 *  6. body guards  JSON only, size cap
 *  7. handler      result may set/clear the session cookie
 *                  (setSessionToken / clearSessionCookie — SEC-04)
 *
 * Honest state: createApp() alone mounts built-in health/index routes
 * plus the auth stub (login 501, /health/ready 503) — no verifier is
 * injected by default. Wave 10 wiring (wiring.js, used by the
 * `node server.js` entry below) constructs identity+tenant+rbac for
 * real, injects the session verifier + RBAC checker, mounts their
 * routes, and declares its persistence honestly in readiness
 * (in-memory, or Postgres-partial when DATABASE_URL is set — Wave
 * 17 postgres-wiring.js), so /health/ready stays 503 until every
 * module's persistence is durable write-through.
 */
import { createServer } from "node:http";
import { randomUUID } from "node:crypto";
import { Router } from "./router.js";
import { ModuleRegistry, discoverModules, loadModules, DEFAULT_MODULES_DIR } from "./registry.js";
import { createAuth, authRoutes, sessionRoutes } from "./auth.js";
import { healthRoutes } from "./health.js";
import { buildOpenApiDocument } from "./openapi.js";
import { HttpError, errorBody, httpError, okBody, toHttpError } from "./errors.js";
import { enforcePermission, isPublicPermission, SIGNATURE_VERIFIED_PERMISSION } from "./permissions.js";
import {
  CSRF_HEADER, clearedSessionCookies, clearedTrustedDeviceCookie, csrfCookie,
  sessionCookies, trustedDeviceCookie, trustedDeviceTokenFromHeaders, verifyCsrfToken,
} from "./session.js";
import {
  RateLimiter, clientIp, normalizeRateLimitConfig, rateLimitHeaders,
  strictRateLimitBucket, strictBucketLimits,
} from "./rate-limit.js";

export const SERVICE_NAME = "main-api";
export const DEFAULT_BODY_LIMIT_BYTES = 1_000_000;
const UNSAFE_METHODS = new Set(["POST", "PUT", "PATCH", "DELETE"]);

// SEC-32: every API response carries the full hardening set. The API
// serves JSON only, so CSP can deny everything; HSTS is sent only
// when the deployment is configured secure (session.secure), since
// browsers ignore it over plain http and a dev box must not pin
// itself to https.
export const API_SECURITY_HEADERS = Object.freeze({
  "content-security-policy":
    "default-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
  "x-content-type-options": "nosniff",
  "x-frame-options": "DENY",
  "referrer-policy": "no-referrer",
  "permissions-policy": "camera=(), microphone=(), geolocation=(), payment=(), usb=()",
  "cache-control": "no-store",
});
export const HSTS_HEADER = "max-age=31536000; includeSubDomains";

// Handler-supplied headers (result.headers / err.headers) are an
// allowlist, and cache-control values are restricted to the
// non-cacheable directives: a handler must never turn an API answer
// shared-cacheable (public / max-age) — that would override the
// no-store security header above and poison shared caches across
// tenant hosts (steps 41-45 cache contract).
const SAFE_HANDLER_HEADER =
  /^(cache-control|vary|retry-after|ratelimit-[a-z]+|www-authenticate|location)$/i;
// Location (steps 406-410 slug redirect) is same-origin API
// paths only: a handler can never redirect a caller off-site
// or to a non-API path through this allowlist.
const SAFE_LOCATION = /^\/api\/v1\/[A-Za-z0-9._~!$&'()*+,;=:@%\/-]*$/;
const SAFE_CACHE_CONTROL =
  /^(?:private|no-store|no-cache)(?:\s*,\s*(?:private|no-store|no-cache))*$/i;
export function safeHandlerHeaders(headers) {
  if (!headers || typeof headers !== "object") return {};
  return Object.fromEntries(Object.entries(headers).filter(([k, v]) =>
    SAFE_HANDLER_HEADER.test(k) && typeof v === "string" &&
    !/[\r\n]/.test(v) &&
    (k.toLowerCase() !== "cache-control" || SAFE_CACHE_CONTROL.test(v.trim())) &&
    (k.toLowerCase() !== "location" || SAFE_LOCATION.test(v.trim()))));
}

// Binary answers (steps 106-110 invoice PDF): a handler returning
// bodyBytes (Uint8Array) is served as-is, never base64-wrapped in
// JSON. Content-Type is allowlisted to application/pdf — the only
// binary consumer — and Content-Disposition to a sanitized
// attachment filename, so a handler can never smuggle arbitrary
// types or header values through this path. Security headers and
// no-store still apply exactly as for JSON.
export function binaryHeadersFor(result) {
  const headers = result?.headers ?? {};
  const type = String(headers["content-type"] ?? "").toLowerCase();
  if (type !== "application/pdf") return null;
  const disposition = String(headers["content-disposition"] ?? "");
  const m = /^attachment; filename="([A-Za-z0-9._-]{1,120})"$/.exec(disposition);
  return {
    "content-type": "application/pdf",
    ...(m ? { "content-disposition": `attachment; filename="${m[1]}"` } : {}),
  };
}

function sendBytes(res, status, bytes, { head = false, extraHeaders = {}, secure = false } = {}) {
  res.writeHead(status, {
    "content-length": bytes.byteLength,
    ...API_SECURITY_HEADERS,
    ...(secure ? { "strict-transport-security": HSTS_HEADER } : {}),
    ...extraHeaders,
  });
  res.end(head ? undefined : Buffer.from(bytes));
}

function sendJson(res, status, payload, { head = false, extraHeaders = {}, secure = false } = {}) {
  const text = JSON.stringify(payload);
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "content-length": Buffer.byteLength(text),
    ...API_SECURITY_HEADERS,
    ...(secure ? { "strict-transport-security": HSTS_HEADER } : {}),
    ...extraHeaders,
  });
  res.end(head ? undefined : text);
}

async function readBody(req, limitBytes) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > limitBytes) throw httpError.payloadTooLarge(limitBytes);
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString("utf8");
}

/**
 * Turn handler cookie directives into Set-Cookie values. Contradictory
 * or malformed directives throw (500, no cookie emitted) rather than
 * guessing — a half-set session is worse than an honest error.
 */
function cookieHeadersFor(result, sessionConfig) {
  if (!result || typeof result !== "object") return {};
  const {
    setSessionToken, clearSessionCookie, setCsrfToken, sessionCookieMaxAgeSeconds,
    csrfCookieMaxAgeSeconds, setTrustedDeviceToken, trustedDeviceMaxAgeSeconds,
    clearTrustedDeviceCookie,
  } = result;
  if (setSessionToken !== undefined && clearSessionCookie) {
    throw new Error("handler returned both setSessionToken and clearSessionCookie");
  }
  // Trusted-device clear (session design 2.6): password recovery and
  // account closure kill the server-side trusted record, so the
  // __Host-device cookie must die in the browser too. It composes
  // with clearSessionCookie (the usual pairing); setting a fresh
  // device token and clearing it in one answer is contradictory.
  if (setTrustedDeviceToken !== undefined && clearTrustedDeviceCookie) {
    throw new Error("handler returned both setTrustedDeviceToken and clearTrustedDeviceCookie");
  }
  const trustedClear = clearTrustedDeviceCookie
    ? [clearedTrustedDeviceCookie(sessionConfig)] : [];
  // Trusted-device token (login design 7.1): issued only together
  // with a fresh session, i.e. after password proof at login. A
  // device token riding on a logout/clear or a bare CSRF re-issue
  // is a handler bug and is refused, never emitted.
  if (setTrustedDeviceToken !== undefined && setSessionToken === undefined) {
    throw new Error("handler returned setTrustedDeviceToken without setSessionToken");
  }
  if (setSessionToken !== undefined) {
    const cookies = sessionCookies(sessionConfig, setSessionToken, sessionCookieMaxAgeSeconds);
    if (setTrustedDeviceToken !== undefined) {
      cookies.push(trustedDeviceCookie(
        sessionConfig, setTrustedDeviceToken, trustedDeviceMaxAgeSeconds));
    }
    return { "set-cookie": [...cookies, ...trustedClear] };
  }
  if (clearSessionCookie) {
    return { "set-cookie": [...clearedSessionCookies(sessionConfig), ...trustedClear] };
  }
  if (setCsrfToken !== undefined) {
    if (typeof setCsrfToken !== "string" || !/^[A-Za-z0-9._~-]{16,512}$/.test(setCsrfToken)) {
      throw new Error("handler returned an invalid setCsrfToken");
    }
    return { "set-cookie": [csrfCookie(sessionConfig, setCsrfToken, csrfCookieMaxAgeSeconds), ...trustedClear] };
  }
  return trustedClear.length ? { "set-cookie": trustedClear } : {};
}

export async function createApp({
  modulesDir = DEFAULT_MODULES_DIR,
  // SEC-20: importing every module entry point at startup runs side
  // effects for code that may never be wired. Default OFF: discovery
  // is filesystem-only, wired modules are imported explicitly by the
  // wiring layer. Opt in (true) only for a load-health probe.
  loadModuleCode = false,
  authVerifier = null,
  permissionChecker = null,
  session = undefined,
  rateLimit = undefined,
  builtinAuthRoutes = true,
  readinessChecks = {},
  corsOrigins = [],
  bodyLimitBytes = DEFAULT_BODY_LIMIT_BYTES,
  logger = null,
  // Real body schemas for core routes (openapi-overrides.js). The
  // wired app passes CORE_SCHEMA_OVERRIDES so the live document
  // matches docs/api; a bare createApp() passes none and honestly
  // documents only its stub routes, envelope-only.
  openApiOverrides = {},
  hostGuard = null,
  // Steps 141-145 category rate limit: { check(ctx) -> headers,
  // suppressAuthStrict(method, path) } from wiring-steps-0141-0145.
  // Null (bare createApp) keeps the server buckets exactly as before.
  categoryRateLimit = null,
  // Steps 146-150 observability feed: called once per completed
  // request with { method, path, route, status, errorCode, tenantId,
  // durationMs }; failures in the hook never affect the answer.
  onRequestComplete = null,
} = {}) {
  if (permissionChecker !== null && typeof permissionChecker !== "function") {
    throw new TypeError("permissionChecker must be a function (see rbacPermissionChecker)");
  }
  if (categoryRateLimit !== null &&
      typeof categoryRateLimit?.check !== "function") {
    throw new TypeError("categoryRateLimit must provide check(ctx)");
  }
  if (onRequestComplete !== null && typeof onRequestComplete !== "function") {
    throw new TypeError("onRequestComplete must be a function");
  }
  if (![true, false, "session"].includes(builtinAuthRoutes)) {
    throw new TypeError('builtinAuthRoutes must be true, false, or "session"');
  }
  const RESERVED_CHECKS = ["auth", "rbac", "csrf", "rateLimit", "modulesLoaded", "modulesWired"];
  for (const [name, check] of Object.entries(readinessChecks ?? {})) {
    if (RESERVED_CHECKS.includes(name)) {
      throw new TypeError(`readinessChecks.${name} would shadow a built-in check`);
    }
    // Plain { ok } object, or an async function returning one
    // (resolved fresh per /health/ready call — Wave 17 database check).
    if (typeof check !== "function" &&
        (!check || typeof check !== "object" || typeof check.ok !== "boolean")) {
      throw new TypeError(
        `readinessChecks.${name} must be an object with boolean ok or a function returning one`);
    }
  }
  const startedAt = Date.now();
  const router = new Router();
  const registry = new ModuleRegistry(router);
  const auth = createAuth({ verifier: authVerifier, session });
  const sessionConfig = auth.sessionConfig;
  const rateLimitConfig = normalizeRateLimitConfig(rateLimit);
  const limiter = new RateLimiter({
    now: rateLimitConfig.now ?? Date.now,
    maxKeys: rateLimitConfig.maxKeys,
    store: rateLimitConfig.store,
  });

  const discovered = await discoverModules(modulesDir);
  if (loadModuleCode) await loadModules(discovered, modulesDir);
  registry.seed(discovered);

  let openApiCache = { size: -1, doc: null };
  const builtins = [
    {
      // SEC-19: public root is a signpost only — no wiring state, no
      // module list, no auth/RBAC configuration disclosure.
      method: "GET",
      path: "/",
      permission: "public",
      handler: async () => ({
        status: 200,
        body: { service: SERVICE_NAME, api: "/api/v1", health: "/health" },
      }),
    },
    {
      // SEC-19: the full route+permission map is ops-only
      // (platform.audit.read = platform_ops/auditor/super-admin).
      // Anonymous callers get 401, signed-in non-ops get 403.
      method: "GET",
      path: "/api/v1",
      permission: "platform.audit.read",
      handler: async () => ({
        status: 200,
        body: { routes: router.list(), pagination: { total: router.size } },
      }),
    },
    {
      // Wave 20 Dev3: OpenAPI 3.1 document generated from the live
      // route table (openapi.js), including this route itself.
      // Same SEC-19 gate as the route index above: the document
      // carries every path + permission, so it is ops-only today;
      // a public/redacted developer variant is a separate decision.
      // Served inside the standard { data, requestId } envelope —
      // the raw document is docs/api/openapi.json (generated by
      // tools/generate-openapi.mjs, drift-checked in tests).
      method: "GET",
      path: "/api/v1/openapi.json",
      permission: "platform.audit.read",
      handler: async () => {
        // Router only grows (no unregister), so size is a sound
        // cache key; a later registerModule changes it.
        if (openApiCache.size !== router.size) {
          openApiCache = { size: router.size, doc: buildOpenApiDocument(router.list(), { overrides: openApiOverrides }) };
        }
        return { status: 200, body: openApiCache.doc };
      },
    },
    ...healthRoutes({
      registry, auth, startedAt, service: SERVICE_NAME, router,
      permissionCheckerConfigured: typeof permissionChecker === "function",
      rateLimitEnabled: rateLimitConfig.enabled,
      extraChecks: readinessChecks ?? {},
    }),
    // true: stub login/register/logout + session routes (no verifier).
    // "session": only me/csrf — identity owns login/register/logout.
    // false: none.
    ...(builtinAuthRoutes === true ? authRoutes(auth)
      : builtinAuthRoutes === "session" ? sessionRoutes(auth) : []),
  ];
  for (const route of builtins) {
    router.add({ method: route.method, pattern: route.path, permission: route.permission, module: "server", handler: route.handler, opsDetail: route.opsDetail === true });
  }

  const corsAllow = new Set(corsOrigins);

  // Shared-store failure fails CLOSED (503): silently degrading to
  // per-process counters would multiply every limit by instance
  // count exactly when the deployment is under stress (Wave 21).
  async function limitCheck(key, limits) {
    try {
      return await limiter.checkAsync(key, limits);
    } catch {
      throw new HttpError(503, "RATE_LIMIT_UNAVAILABLE",
        "rate limiting is temporarily unavailable; try again later",
        "হার-সীমা যাচাই সাময়িকভাবে অনুপলব্ধ; কিছুক্ষণ পরে আবার চেষ্টা করুন");
    }
  }

  async function checkRateLimit(req, pathname) {
    if (!rateLimitConfig.enabled) return {};
    if (req.method === "GET" && pathname === "/health") return {}; // liveness probe
    const ip = clientIp(req, rateLimitConfig);
    const now = (rateLimitConfig.now ?? Date.now)();
    let result = await limitCheck(`global:${ip}`, { max: rateLimitConfig.max, windowMs: rateLimitConfig.windowMs });
    // Strict named buckets (auth/sso/webhook/slug, Wave 21 SEC-15
    // tail) count on top of global, per IP (+ webhook provider).
    // Steps 141-145: on the login paths the category layer covers,
    // its login rule is the one IP authority — the auth-strict bucket
    // is suppressed there so the same IP dimension is not counted
    // under two rule sets (global aggregate still counts).
    let strict = result.allowed ? strictRateLimitBucket(req.method, pathname) : null;
    if (strict?.bucket === "auth" &&
        categoryRateLimit?.suppressAuthStrict?.(req.method, pathname)) {
      strict = null;
    }
    if (strict) {
      result = await limitCheck(
        `${strict.bucket}${strict.keySuffix}:${ip}`,
        strictBucketLimits(rateLimitConfig, strict.bucket));
    }
    const headers = rateLimitHeaders(result, now);
    if (!result.allowed) {
      const retryAfterSeconds = Math.max(1, Math.ceil(result.retryAfterMs / 1000));
      const err = httpError.rateLimited(retryAfterSeconds);
      err.headers = { ...headers, "retry-after": String(retryAfterSeconds) };
      throw err;
    }
    return headers;
  }

  /**
   * Per-account bucket (SEC-15 residual): only a verified session has
   * an accountId, so this runs after auth, before permission/handler —
   * a permission-denied flood still counts against the account.
   * Returns headers for the tighter of the IP/account buckets.
   */
  async function checkAccountRateLimit(accountId, ipHeaders) {
    if (!rateLimitConfig.enabled) return ipHeaders;
    if (typeof accountId !== "string" || accountId === "") return ipHeaders;
    const now = (rateLimitConfig.now ?? Date.now)();
    const result = await limitCheck(`account:${accountId}`, {
      max: rateLimitConfig.accountMax,
      windowMs: rateLimitConfig.accountWindowMs,
    });
    const headers = rateLimitHeaders(result, now);
    if (!result.allowed) {
      const retryAfterSeconds = Math.max(1, Math.ceil(result.retryAfterMs / 1000));
      const err = httpError.rateLimited(retryAfterSeconds);
      err.headers = { ...headers, "retry-after": String(retryAfterSeconds) };
      throw err;
    }
    // Advertise whichever bucket runs out first.
    const ipRemaining = Number(ipHeaders["ratelimit-remaining"] ?? Number.POSITIVE_INFINITY);
    return result.remaining < ipRemaining ? headers : ipHeaders;
  }

  /**
   * CSRF + Origin enforcement for state-changing requests.
   * Signed webhooks are exempt (the handler verifies the signature;
   * providers send no session cookie and arbitrary Origins).
   */
  function checkCsrf(req, route, credential) {
    if (!UNSAFE_METHODS.has(req.method)) return;
    if (route.permission === SIGNATURE_VERIFIED_PERMISSION) return;
    const origin = req.headers.origin;
    if (origin) {
      let originHost = null;
      try { originHost = new URL(origin).host; } catch { /* malformed Origin: deny below */ }
      const sameOrigin = originHost !== null && originHost === req.headers.host;
      if (!sameOrigin && !corsAllow.has(origin)) throw httpError.csrfForbidden("origin_mismatch");
    }
    // Ambient cookie auth must prove intent with the session-bound
    // token — on non-public routes, where the cookie grants authority.
    // Public writes (login/register) get the Origin check above but no
    // token requirement: a stale/revoked session cookie whose csrf
    // cookie is gone must not lock the user out of logging in again.
    // Bearer-only writes have no ambient authority to abuse.
    if (credential.sessionToken && !isPublicPermission(route.permission)) {
      // Duplicate-cookie rule (session design 2.1): a CSRF cookie
      // presented with differing values is invalid, so the check
      // fails even if the header happens to match — which cookie
      // the page read is exactly what is ambiguous.
      if (credential.csrfCookieAmbiguous ||
          !verifyCsrfToken(credential.sessionToken, req.headers[CSRF_HEADER])) {
        throw httpError.csrfForbidden("token_mismatch");
      }
    }
  }

  /**
   * Intent proof for dead-cookie logout (session design 2.6): the
   * session is already dead/expired/absent, so there is no authority
   * to protect — only the browser's stale cookies to clear. Clearing
   * still needs proof the request is the user's own intent, never a
   * cross-site form (logout-CSRF): either a CSRF token validly bound
   * to the presented (dead) session token — only a page that could
   * read the CSRF cookie can present it — or a same-origin /
   * CORS-allowlisted Origin. An ambiguous CSRF cookie proves
   * nothing (2.1); an ambiguous session cookie has no token to bind
   * to, so only the Origin proof can clear it.
   */
  function deadCookieLogoutProof(req, credential) {
    if (credential.sessionToken && !credential.csrfCookieAmbiguous &&
        verifyCsrfToken(credential.sessionToken, req.headers[CSRF_HEADER])) {
      return true;
    }
    const origin = req.headers.origin;
    if (!origin) return false;
    if (corsAllow.has(origin)) return true;
    try { return new URL(origin).host === req.headers.host; } catch { return false; }
  }

  async function handle(req, res) {
    const startedMs = Date.now();
    const meta = { method: req.method, path: null, route: null,
      status: null, errorCode: null, tenantId: null };
    try {
      await handleInner(req, res, meta);
    } finally {
      if (onRequestComplete) {
        try {
          onRequestComplete({ ...meta,
            durationMs: Math.max(0, Date.now() - startedMs) });
        } catch { /* observability must never break the answer */ }
      }
    }
  }

  async function handleInner(req, res, meta) {
    const requestId = randomUUID();
    const head = req.method === "HEAD";
    const corsHeaders = {};
    const origin = req.headers.origin;
    if (origin && corsAllow.has(origin)) {
      corsHeaders["access-control-allow-origin"] = origin;
      corsHeaders["access-control-allow-credentials"] = "true";
      corsHeaders["access-control-expose-headers"] = "x-request-id, ratelimit-limit, ratelimit-remaining, ratelimit-reset, retry-after";
      corsHeaders["vary"] = "Origin";
    }
    let limitHeaders = {};
    // Steps 41-45 host cache directives, filled by the host guard
    // below and applied to success AND error answers: tenant-host
    // pages vary by Host and never enter a shared cache.
    let hostHeaders = {};
    try {
      const url = new URL(req.url ?? "/", "http://localhost");
      const pathname = url.pathname.length > 1 ? url.pathname.replace(/\/+$/, "") : url.pathname;
      meta.path = pathname;
      const query = Object.fromEntries(url.searchParams);

      if (req.method === "OPTIONS") {
        const match = router.match("GET", pathname) ?? router.match("POST", pathname);
        const headers = { ...corsHeaders };
        if (origin && corsAllow.has(origin)) {
          headers["access-control-allow-methods"] = "GET, POST, PUT, PATCH, DELETE, OPTIONS";
          headers["access-control-allow-headers"] = `content-type, authorization, ${CSRF_HEADER}`;
        }
        meta.status = match ? 204 : 404;
        res.writeHead(meta.status, {
          ...API_SECURITY_HEADERS,
          ...(sessionConfig.secure ? { "strict-transport-security": HSTS_HEADER } : {}),
          ...headers,
        });
        res.end();
        return;
      }

      limitHeaders = await checkRateLimit(req, pathname);

      const match = router.match(req.method, pathname);
      if (!match) throw httpError.notFound(pathname);
      if (match.allowedMethods) {
        const err = httpError.methodNotAllowed(req.method, match.allowedMethods);
        meta.status = 405; meta.errorCode = err.code;
        sendJson(res, 405, errorBody(err, requestId), {
          head, secure: sessionConfig.secure,
          extraHeaders: { allow: match.allowedMethods.join(", "), "x-request-id": requestId, ...corsHeaders, ...limitHeaders },
        });
        return;
      }
      const { route, params } = match;
      meta.route = route.pattern;
      const credential = auth.credentialContext(req.headers);

      // Auth + permission gates. Public/signature-verified routes skip
      // auth; every dotted permission additionally needs an RBAC grant
      // (permissions.js, deny-by-default). With the stub, non-public
      // routes throw 401/501 — by design.
      let authResult = null;
      if (!isPublicPermission(route.permission)) {
        try {
          authResult = await auth.requireAuth(req.headers);
        } catch (err) {
          // Dead-cookie logout (session design 2.6): the session is
          // already revoked/expired, or no cookie was presented at
          // all. With intent proof (deadCookieLogoutProof) the
          // answer is an honest 200 alreadySignedOut plus clearing
          // the stale session/CSRF cookies, so a shared device does
          // not keep a dead credential in the browser. Without proof
          // the plain 401 stands and no cookie is touched. A 501
          // (no verifier configured) is never rewritten: without a
          // verifier we cannot claim the session is dead. A live
          // session never reaches here — its logout runs the real
          // handler under the normal CSRF check below.
          if (req.method === "POST" && pathname === "/api/v1/auth/logout" &&
              err?.status === 401 && err?.code === "UNAUTHENTICATED" &&
              deadCookieLogoutProof(req, credential)) {
            meta.status = 200;
            sendJson(res, 200,
              okBody({ loggedOut: true, alreadySignedOut: true }, requestId), {
                head, secure: sessionConfig.secure,
                extraHeaders: {
                  "x-request-id": requestId, ...corsHeaders, ...limitHeaders,
                  "set-cookie": clearedSessionCookies(sessionConfig),
                },
              });
            return;
          }
          throw err;
        }
        limitHeaders = await checkAccountRateLimit(authResult?.accountId, limitHeaders);
        await enforcePermission({
          permission: route.permission,
          auth: authResult,
          permissionChecker,
          method: req.method,
          path: pathname,
          logger,
        });
      } else if (route.opsDetail && credential.authMethod) {
        // SEC-19: a public health route widens to full detail only for
        // a verified ops caller. Any failure (bad/stale credential,
        // no grant, stub auth) silently keeps the minimal public
        // shape — the endpoint must not become an auth oracle.
        try {
          const candidate = await auth.requireAuth(req.headers);
          await enforcePermission({
            permission: "platform.audit.read",
            auth: candidate,
            permissionChecker,
            method: req.method,
            path: pathname,
            logger,
          });
          authResult = candidate;
        } catch { authResult = null; }
      }

      checkCsrf(req, route, credential);

      // Steps 141-145 category rate limit: after routing/auth/
      // permission/CSRF (so floods that never earn a handler stay on
      // the aggregate server buckets), before body parsing (a denied
      // upload is refused without reading it; cost comes from the
      // declared content-length, capped by the body limit anyway).
      // The exact login route defers to wiring.js, which counts
      // subject + IP once the body is parsed.
      if (categoryRateLimit) {
        const contentLength = Number.parseInt(
          req.headers["content-length"] ?? "", 10);
        const categoryHeaders = await categoryRateLimit.check({
          method: req.method,
          path: pathname,
          accountId: authResult?.accountId ?? null,
          tenantId: authResult?.tenantId ?? null,
          ip: clientIp(req, rateLimitConfig),
          costBytes: Number.isInteger(contentLength) && contentLength > 0
            ? contentLength : null,
          permission: route.permission,
        });
        const categoryRemaining = Number(
          categoryHeaders?.["ratelimit-remaining"] ??
          Number.POSITIVE_INFINITY);
        const currentRemaining = Number(
          limitHeaders["ratelimit-remaining"] ?? Number.POSITIVE_INFINITY);
        if (categoryHeaders && categoryRemaining < currentRemaining)
          limitHeaders = categoryHeaders;
      }

      let body = {};
      let rawBody = "";
      if (!["GET", "HEAD", "DELETE"].includes(req.method)) {
        rawBody = await readBody(req, route.bodyLimitBytes ?? bodyLimitBytes);
        if (route.rawBody) {
          // Steps 116-120: signed-webhook raw body. No content-type or
          // JSON gate here — the handler verifies the HMAC over these
          // exact bytes first and parses only after verification;
          // malformed/non-object bodies become the module's recorded
          // rejection, never a pre-emptive parse error. body stays {}.
        } else if (rawBody.trim() !== "") {
          const type = String(req.headers["content-type"] ?? "");
          if (!type.toLowerCase().includes("application/json")) throw httpError.unsupportedMediaType();
          try { body = JSON.parse(rawBody); } catch { throw httpError.invalidJson(); }
          if (body === null || typeof body !== "object" || Array.isArray(body)) {
            throw httpError.badRequest("request body must be a JSON object", "অনুরোধের বডি JSON অবজেক্ট হতে হবে");
          }
        }
      } else if (req.method === "DELETE") {
        rawBody = await readBody(req, route.bodyLimitBytes ?? bodyLimitBytes);
        if (rawBody.trim() !== "") {
          try { body = JSON.parse(rawBody); } catch { throw httpError.invalidJson(); }
        }
      }

      const accountId = authResult?.accountId;
      const tenantId = authResult?.tenantId ?? null;
      meta.tenantId = tenantId;
      // Global host binding (steps 41-45): a session bound to one
      // tenant must never act under another tenant's host.
      if (hostGuard) {
        const hostContext = await hostGuard({
          headers: req.headers, tenantId, accountId,
          method: req.method, path: pathname });
        const kind = hostContext?.kind;
        if (typeof kind === "string" &&
            kind !== "not_configured" && kind !== "disabled") {
          hostHeaders = {
            vary: corsHeaders.vary ? `${corsHeaders.vary}, Host` : "Host",
          };
          if (["tenant", "gone", "not_found", "invalid_host",
               "custom_domain"].includes(kind)) {
            hostHeaders["cache-control"] = "private, no-store";
          }
        }
      }
      const permissions = authResult?.permissions ?? [];
      const result = await route.handler({
        method: req.method,
        path: pathname,
        params,
        query,
        body,
        rawBody,
        headers: req.headers,
        requestId,
        accountId,
        tenantId,
        permissions,
        // True only on an opsDetail route after the ops verification
        // above succeeded (SEC-19); false everywhere else.
        opsDetail: route.opsDetail === true && authResult !== null,
        actor: authResult ? { accountId, tenantId, permissions } : null,
        authMethod: authResult?.authMethod ?? credential.authMethod,
        sessionId: authResult?.sessionId ?? null,
        sessionExpiresAt: authResult?.sessionExpiresAt ?? null,
        stepUpVerifiedAt: authResult?.stepUpVerifiedAt ?? null,
        // Raw token only for verified-auth handlers (e.g. CSRF re-issue);
        // public handlers must never act on an unverified cookie.
        sessionToken: authResult ? credential.sessionToken : null,
        // Trusted-device token (login design 7.1): exposed ONLY to
        // the login handler, where the identity core checks it
        // against the account after password proof. Every other
        // route gets null — the device cookie is not a credential
        // and grants nothing anywhere else.
        trustedDeviceToken:
          req.method === "POST" && pathname === "/api/v1/auth/login"
            ? trustedDeviceTokenFromHeaders(req.headers, sessionConfig)
            : null,
        // Resolved client IP (XFF only under trustProxy) for
        // per-route rate-limit policies declared by modules.
        ip: clientIp(req, rateLimitConfig),
      });
      const status = result && Number.isInteger(result.status) ? result.status : 200;
      meta.status = status;
      if (result?.bodyBytes !== undefined) {
        const binary = result.bodyBytes instanceof Uint8Array
          ? binaryHeadersFor(result) : null;
        if (!binary) throw new Error("handler returned invalid bodyBytes");
        sendBytes(res, status, result.bodyBytes, {
          head, secure: sessionConfig.secure,
          extraHeaders: {
            "x-request-id": requestId, ...corsHeaders, ...limitHeaders,
            ...binary, ...hostHeaders,
          },
        });
      } else {
      const data = result && "body" in result ? result.body : result ?? null;
      sendJson(res, status, okBody(data, requestId), {
        head, secure: sessionConfig.secure,
        extraHeaders: {
          "x-request-id": requestId, ...corsHeaders, ...limitHeaders,
          ...safeHandlerHeaders(result?.headers),
          // Host directives win over handler headers: a tenant-host
          // answer stays private/no-store and Vary: Host regardless.
          ...hostHeaders,
          ...cookieHeadersFor(result, sessionConfig),
        },
      });
      }
    } catch (err) {
      const httpErr = toHttpError(err);
      meta.status = httpErr.status;
      meta.errorCode = httpErr.code;
      if (httpErr.status >= 500 && httpErr.code === "INTERNAL" && logger) {
        logger.error?.(`[${requestId}]`, err);
      }
      if (!res.headersSent) {
        sendJson(res, httpErr.status, errorBody(httpErr, requestId), {
          head, secure: sessionConfig.secure,
          extraHeaders: {
            "x-request-id": requestId, ...corsHeaders, ...limitHeaders,
            ...safeHandlerHeaders(err?.headers),
            ...hostHeaders,
            // A 413 leaves part of the request body unread; the
            // socket cannot be reused for the next request, so say
            // so instead of letting the client discover a reset.
            ...(httpErr.status === 413 ? { connection: "close" } : {}),
          },
        });
      } else {
        res.end();
      }
    }
  }

  const server = createServer((req, res) => { void handle(req, res); });
  server.headersTimeout = 10_000;
  server.requestTimeout = 30_000;

  return {
    server,
    router,
    registry,
    auth,
    sessionConfig,
    rateLimitConfig,
    limiter,
    handle,
    /** Listen; resolves with the bound address. Port 0 = ephemeral (tests). */
    start(port = 0, host = "127.0.0.1") {
      return new Promise((resolve, reject) => {
        server.once("error", reject);
        server.listen(port, host, () => {
          server.removeListener("error", reject);
          resolve(server.address());
        });
      });
    },
    close() {
      return new Promise((resolve) => {
        if (!server.listening) return resolve();
        server.closeAllConnections?.();
        server.close(() => resolve());
      });
    },
  };
}

function envBool(env, name, fallback) {
  const raw = env[name];
  if (raw === undefined || raw === "") return fallback;
  if (["true", "1", "yes"].includes(raw.toLowerCase())) return true;
  if (["false", "0", "no"].includes(raw.toLowerCase())) return false;
  throw new Error(`invalid ${name}: ${raw} (expected true/false)`);
}

function envInt(env, name, fallback) {
  const raw = env[name];
  if (raw === undefined || raw === "") return fallback;
  const value = Number.parseInt(raw, 10);
  if (!Number.isInteger(value) || value <= 0 || String(value) !== raw.trim()) {
    throw new Error(`invalid ${name}: ${raw}`);
  }
  return value;
}

export function configFromEnv(env = process.env) {
  const port = Number.parseInt(env.PORT ?? "4000", 10);
  if (!Number.isInteger(port) || port < 0 || port > 65535) {
    throw new Error(`invalid PORT: ${env.PORT}`);
  }
  return {
    port,
    host: env.HOST ?? "127.0.0.1",
    corsOrigins: (env.CORS_ORIGINS ?? "").split(",").map((s) => s.trim()).filter(Boolean),
    tenant: { rootDomain: env.TENANT_ROOT_DOMAIN ?? "localhost" },
    session: {
      // Secure by default; SESSION_COOKIE_SECURE=false is a dev-only
      // opt-out for plain-http non-localhost testing.
      secure: envBool(env, "SESSION_COOKIE_SECURE", true),
      sameSite: env.SESSION_COOKIE_SAMESITE ?? "Lax",
    },
    rateLimit: {
      enabled: envBool(env, "RATE_LIMIT_ENABLED", true),
      max: envInt(env, "RATE_LIMIT_MAX", 300),
      windowMs: envInt(env, "RATE_LIMIT_WINDOW_MS", 60_000),
      authMax: envInt(env, "RATE_LIMIT_AUTH_MAX", 30),
      authWindowMs: envInt(env, "RATE_LIMIT_AUTH_WINDOW_MS", 15 * 60_000),
      accountMax: envInt(env, "RATE_LIMIT_ACCOUNT_MAX", 600),
      accountWindowMs: envInt(env, "RATE_LIMIT_ACCOUNT_WINDOW_MS", 60_000),
      ssoMax: envInt(env, "RATE_LIMIT_SSO_MAX", 60),
      ssoWindowMs: envInt(env, "RATE_LIMIT_SSO_WINDOW_MS", 15 * 60_000),
      webhookMax: envInt(env, "RATE_LIMIT_WEBHOOK_MAX", 300),
      webhookWindowMs: envInt(env, "RATE_LIMIT_WEBHOOK_WINDOW_MS", 60_000),
      slugMax: envInt(env, "RATE_LIMIT_SLUG_MAX", 30),
      slugWindowMs: envInt(env, "RATE_LIMIT_SLUG_WINDOW_MS", 15 * 60_000),
      inviteMax: envInt(env, "RATE_LIMIT_INVITE_MAX", 30),
      inviteWindowMs: envInt(env, "RATE_LIMIT_INVITE_WINDOW_MS", 15 * 60_000),
      // Only behind a proxy you control that overwrites X-Forwarded-For.
      trustProxy: envBool(env, "TRUST_PROXY", false),
    },
  };
}

