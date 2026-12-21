/** API client for the MAIN backend (apps/api). Pure and injectable so the
 * auth/dashboard wiring is unit-testable with a fake fetch — no DOM needed.
 *
 * Contract (apps/api/src/server + identity module):
 *  - Envelope: success { data, requestId }, error
 *    { error: { code, message: { en, bn }, details? }, requestId }.
 *  - Session is an httpOnly cookie set by the server (__Host-session);
 *    this client never sees or stores a session token. Requests therefore
 *    always send credentials: "include".
 *  - The trusted-device cookie (__Host-device) is likewise httpOnly:
 *    this client never reads it, never copies it into a header or body,
 *    and never stores any token in web storage. The browser itself
 *    sends it with the login request because every request keeps
 *    credentials: "include" — that is the whole web side of the
 *    trusted-device flow, and the password is still required.
 *  - Cookie-authenticated writes need the session-bound CSRF token in the
 *    x-csrf-token header. It is JS-readable as the __Host-csrf cookie on
 *    the API origin, and GET /api/v1/auth/csrf re-issues it in the body
 *    (the only way to read it when web and API are different origins).
 *    The token is cached in memory only, never in web storage.
 *  - Endpoints: POST /api/v1/auth/login, POST /api/v1/identity/accounts
 *    (register), POST /api/v1/auth/logout, GET /api/v1/auth/me,
 *    GET /api/v1/identity/profile, POST /api/v1/auth/recovery,
 *    POST /api/v1/auth/recovery/consume, GET /health/modules (live
 *    per-module wired state for dashboard navigation), plus the
 *    Wave 15 learning / wallet / shop / community pages (below).
 *  - Until identity is wired server-side these honestly answer
 *    401 UNAUTHENTICATED / 501 AUTH_NOT_CONFIGURED; the UI shows that
 *    server message verbatim instead of pretending success.
 */
import { normalizeLocale, t } from "./i18n.js";

export const CSRF_HEADER = "x-csrf-token";

/** Fresh tenant-creation idempotency key (server accepts 16-128 chars
 * of [A-Za-z0-9_-]). Crypto-random where available; the fallback still
 * carries enough entropy for a client-side dedupe key, never a secret. */
function newTenantIdempotencyKey() {
  if (globalThis.crypto?.randomUUID) return globalThis.crypto.randomUUID();
  const rand = Math.random().toString(36).slice(2)
    + Math.random().toString(36).slice(2);
  return `web-tenant-${Date.now()}-${rand}`;
}
export const DEFAULT_TIMEOUT_MS = 15000;

/** A failure the UI can render honestly in either locale. `kind` separates
 * a real server answer (http, with code + bn/en messages) from transport
 * failures the server never saw (network / timeout / bad_response). */
export class ApiError extends Error {
  constructor({ kind, status = 0, code = null, messageEn = null, messageBn = null, details = undefined, requestId = null }) {
    super(messageEn ?? code ?? kind);
    this.name = "ApiError";
    this.kind = kind;
    this.status = status;
    this.code = code;
    this.messageEn = messageEn;
    this.messageBn = messageBn;
    this.details = details;
    this.requestId = requestId;
  }
}

/** Client message key for a known login failure code, or null. The
 * wording never reveals whether an account exists: AUTH_INVALID covers
 * unknown email and wrong password alike, and the locked/closed codes
 * only reach the client after the server has verified the password.
 * Rate limiting is recognised by status as well as by code, because a
 * general 429 may carry no login-specific code. */
export function loginErrorKey(err) {
  if (!(err instanceof ApiError) || err.kind !== "http") return null;
  if (err.status === 429 || err.code === "RATE_LIMITED") return "err.rateLimited";
  if (err.code === "AUTH_INVALID") return "err.authInvalid";
  if (err.code === "LOGIN_LOCKED") return "err.loginLocked";
  if (err.code === "ACCOUNT_CLOSED") return "err.accountClosed";
  return null;
}

/** Localized, honest text for an ApiError: a known login code gets the
 * client's own bn/en wording above; any other server answer is shown in
 * the server's own bn/en message; transport failures claim nothing. */
export function errorText(locale, err) {
  const loc = normalizeLocale(locale);
  if (err instanceof ApiError) {
    if (err.kind === "http") {
      const key = loginErrorKey(err);
      if (key) return t(loc, key);
      const msg = loc === "bn" ? err.messageBn : err.messageEn;
      if (msg) return msg;
      return t(loc, "err.unknown");
    }
    if (err.kind === "timeout") return t(loc, "err.timeout");
    if (err.kind === "bad_response") return t(loc, "err.badResponse");
    return t(loc, "err.network");
  }
  return t(loc, "err.unknown");
}

/** Normalize an API base: "" (same origin, the default) or an origin
 * without a trailing slash. Anything that is not http(s) is refused so a
 * tampered meta tag cannot point credentials at a javascript:/data: URL. */
export function normalizeApiBase(value) {
  const raw = String(value ?? "").trim();
  if (raw === "") return "";
  let url;
  try { url = new URL(raw); } catch { return ""; }
  if (url.protocol !== "https:" && url.protocol !== "http:") return "";
  return url.origin + (url.pathname === "/" ? "" : url.pathname.replace(/\/+$/, ""));
}

function readCsrfCookie(cookieString) {
  for (const part of String(cookieString ?? "").split(";")) {
    const eq = part.indexOf("=");
    if (eq <= 0) continue;
    const name = part.slice(0, eq).trim();
    if (name === "__Host-csrf" || name === "csrf") {
      const value = part.slice(eq + 1).trim();
      if (value) return value;
    }
  }
  return null;
}

/**
 * Create a client. `fetchImpl` and `cookieReader` are injectable for tests;
 * in the browser they default to global fetch and document.cookie.
 */
/** Coarse device labels only ("Chrome · Android", "Firefox", "Web").
 * Anything else — above all a raw user-agent string — is refused at
 * this boundary and replaced with the coarse truth "Web", so no
 * caller can leak a full UA into the login body by mistake. */
export function coarseDeviceLabel(value) {
  return typeof value === "string"
    && /^[A-Za-z][A-Za-z ]{0,30}( · [A-Za-z]{1,20})?$/.test(value.trim())
    ? value.trim() : "Web";
}

/** Session view whitelist (steps 11-15, design §2.3): only the fields
 * the device list may render survive; token/hash/account/tenant/IP
 * fields a server might add are stripped here and never reach the
 * page. A view without a usable id is a bad_response, never a row
 * with a guessed identity. */
function normalizeSessionView(raw) {
  if (!raw || typeof raw !== "object" || typeof raw.id !== "string" || !raw.id) {
    throw new ApiError({ kind: "bad_response", status: 200 });
  }
  const str = (v) => (typeof v === "string" && v ? v : null);
  return {
    id: raw.id,
    deviceLabel: str(raw.deviceLabel),
    createdAt: str(raw.createdAt),
    expiresAt: str(raw.expiresAt),
    lastRotatedAt: str(raw.lastRotatedAt),
    current: raw.current === true,
    revoked: raw.revoked === true,
  };
}

/** Passkey view whitelist (steps 16-20, design §2.7): only the
 * fields the security-settings list may render survive; credential
 * id / public key / user handle / AAGUID a server might add are
 * stripped here and never reach the page. A view without a usable
 * id is a bad_response, never a row with a guessed identity. */
function normalizePasskeyView(raw) {
  if (!raw || typeof raw !== "object" || typeof raw.id !== "string" || !raw.id) {
    throw new ApiError({ kind: "bad_response", status: 200 });
  }
  const str = (v) => (typeof v === "string" && v ? v : null);
  return {
    id: raw.id,
    label: typeof raw.label === "string" ? raw.label : "",
    createdAt: str(raw.createdAt),
    lastUsedAt: str(raw.lastUsedAt),
    transports: Array.isArray(raw.transports)
      ? [...new Set(raw.transports.filter((x) =>
          ["usb", "nfc", "ble", "internal", "hybrid", "smart-card"]
            .includes(x)))] : [],
    backedUp: raw.backedUp === true,
    cloneSuspected: raw.cloneSuspected === true,
  };
}

/** Bounded base64url string (charset + character bounds) for
 * passkey options answers; byte-exact bounds are re-checked in
 * passkey.js at conversion time. */
function isBoundedBase64Url(value, minChars, maxChars) {
  return typeof value === "string"
    && value.length >= minChars && value.length <= maxChars
    && /^[A-Za-z0-9_-]+$/.test(value) && value.length % 4 !== 1;
}

/** Bare hostname only: no scheme, port, or path in an rp id. */
function isBareHostname(value) {
  return typeof value === "string" && value.length > 0
    && value.length <= 253
    && /^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)*$/i
      .test(value);
}

/** Paths whose 401 is handled by their own flow, not the mid-session
 * hook: login/MFA (no session yet), the session checks themselves
 * (me / session / refresh — the lifecycle re-verifies from those),
 * and logout (its own honest failure path re-checks). Passkey paths
 * are exempt as a family: login verify's 401 is the generic
 * PASSKEY_FAILED, and register/revoke answer 401 MFA_REQUIRED for a
 * stale step-up on a live session — neither proves sign-out, and
 * main.js re-verifies itself on any other passkey 401. */
const UNAUTHORIZED_EXEMPT = new Set([
  "/api/v1/auth/login", "/api/v1/auth/login/mfa", "/api/v1/auth/me",
  "/api/v1/auth/session", "/api/v1/auth/session/refresh",
  "/api/v1/auth/logout",
  // CSRF re-issue is a preflight: the real write that follows
  // reports its own 401 through the hook.
  "/api/v1/auth/csrf",
]);

function isUnauthorizedExempt(path) {
  return UNAUTHORIZED_EXEMPT.has(path)
    || path.startsWith("/api/v1/auth/passkey/")
    || path === "/api/v1/auth/passkeys"
    || path.startsWith("/api/v1/auth/passkeys/");
}

/** POST-only kill-switch systems (Wave 30; mobile Wave 29 model):
 * search / reputation / miniapps have no GET snapshot pair — the
 * toggle is POST-only (platform.kill_switch.toggle) and state is
 * read only from each system's own audit-gated surface
 * (platform.audit.read), never invented:
 *  - search: GET /search/stats -> { documents, terms, enabled,
 *    killedTenants } (global enabled + per-tenant kills);
 *  - reputation: GET /reputation/status -> { enabled, killReason,
 *    entries, headHash };
 *  - miniapps: GET /miniapps/audit -> { audit: [...] }; there is
 *    NO direct state read, so state is audit-derived from the last
 *    platform.killed/platform.revived event and stays unknown
 *    (enabled: null) when the log holds no such event — absence is
 *    never read as "enabled" (a restored kill may predate the
 *    visible log).
 * reasonRule is the server's own: "never" (search records none),
 * "disable" (reputation), "always" (miniapps). */
export const POST_ONLY_KILL_SWITCH_SYSTEMS = Object.freeze([
  ["search", "/api/v1/search/stats", "/api/v1/search/kill-switch", "stats", "never"],
  ["reputation", "/api/v1/reputation/status", "/api/v1/reputation/kill-switch", "status", "disable"],
  ["miniapps", "/api/v1/miniapps/audit", "/api/v1/miniapps/platform/kill-switch", "audit", "always"],
].map(([id, statePath, togglePath, source, reasonRule]) =>
  Object.freeze({ id, statePath, togglePath, source, reasonRule })));

export function postOnlyKillSwitchSystem(systemId) {
  return POST_ONLY_KILL_SWITCH_SYSTEMS.find((s) => s.id === systemId) ?? null;
}

/** Whether this toggle needs a reason, per the server's rule. */
export function postOnlyReasonRequired(system, enabled) {
  if (!system) return false;
  if (system.reasonRule === "always") return true;
  if (system.reasonRule === "disable") return enabled === false;
  return false;
}

function badPostOnly() {
  throw new ApiError({ kind: "bad_response", status: 200 });
}
const isCount = (v) => Number.isInteger(v) && v >= 0;
const isNonEmptyStr = (v) => typeof v === "string" && v.length > 0;

function expectKillReason(v) {
  if (v === null || v === undefined) return null;
  if (!v || typeof v !== "object" || !isNonEmptyStr(v.by)
      || !isNonEmptyStr(v.reason) || !isNonEmptyStr(v.at)) badPostOnly();
  return { by: v.by, reason: v.reason, at: v.at };
}

/** Parse one POST-only system's server state answer. enabled is
 * the server's boolean, or null ONLY for miniapps with no
 * platform event in the audit log (honestly unknown). Cross-
 * checks the server's own invariants (reputation: disabled
 * always carries a killReason, enabled never does). */
function expectPostOnlyState(system, data) {
  if (!data || typeof data !== "object") badPostOnly();
  if (system.id === "search") {
    if (typeof data.enabled !== "boolean" || !isCount(data.documents)
        || !isCount(data.terms) || !Array.isArray(data.killedTenants)
        || !data.killedTenants.every(isNonEmptyStr)) badPostOnly();
    return { systemId: system.id, enabled: data.enabled, source: "stats",
      documents: data.documents, terms: data.terms,
      killedTenants: [...data.killedTenants],
      killReason: null, entries: null, lastEvent: null, auditTotal: null };
  }
  if (system.id === "reputation") {
    if (typeof data.enabled !== "boolean" || !isCount(data.entries)
        || !isNonEmptyStr(data.headHash)) badPostOnly();
    const killReason = expectKillReason(data.killReason);
    if (data.enabled === (killReason !== null)) badPostOnly();
    return { systemId: system.id, enabled: data.enabled, source: "status",
      documents: null, terms: null, killedTenants: null,
      killReason, entries: data.entries, lastEvent: null, auditTotal: null };
  }
  // miniapps audit log
  if (!Array.isArray(data.audit)
      || !data.audit.every((e) => e && typeof e === "object"
        && isNonEmptyStr(e.action) && isNonEmptyStr(e.at)
        && isNonEmptyStr(e.actorId))) badPostOnly();
  const platformEvents = data.audit.filter((e) =>
    e.action === "platform.killed" || e.action === "platform.revived");
  const last = platformEvents.at(-1) ?? null;
  return { systemId: system.id,
    enabled: last === null ? null : last.action === "platform.revived",
    source: "audit", documents: null, terms: null, killedTenants: null,
    killReason: null, entries: null,
    lastEvent: last === null ? null : { action: last.action, at: last.at,
      actorId: last.actorId,
      reason: typeof last.reason === "string" ? last.reason : null },
    auditTotal: data.audit.length };
}

/** Parse a POST-only toggle answer and cross-check it against
 * the request; the caller still re-reads state as proof. */
function expectPostOnlyToggle(system, data, enabled, cleanReason) {
  if (!data || typeof data !== "object") badPostOnly();
  if (system.id === "search") {
    if (data.tenantId !== null || data.enabled !== enabled) badPostOnly();
    return { systemId: system.id, enabled, tenantId: null };
  }
  if (system.id === "reputation") {
    const state = expectPostOnlyState(system, data);
    if (state.enabled !== enabled) badPostOnly();
    return { systemId: system.id, enabled, killReason: state.killReason };
  }
  // miniapps: { platformKilled: null | { actorId, reason, at } }
  if (enabled) {
    if (data.platformKilled !== null) badPostOnly();
    return { systemId: system.id, enabled, platformKilled: null };
  }
  const killed = data.platformKilled;
  if (!killed || typeof killed !== "object"
      || !isNonEmptyStr(killed.actorId) || !isNonEmptyStr(killed.at)
      || killed.reason !== cleanReason) badPostOnly();
  return { systemId: system.id, enabled,
    platformKilled: { actorId: killed.actorId, reason: killed.reason,
      at: killed.at } };
}

export function createApiClient({ base = "", fetchImpl = null, cookieReader = null, timeoutMs = DEFAULT_TIMEOUT_MS, onUnauthorized = null } = {}) {
  const apiBase = normalizeApiBase(base);
  const doFetch = fetchImpl ?? ((...args) => globalThis.fetch(...args));
  const readCookie = cookieReader ?? (() => (typeof document === "undefined" ? "" : document.cookie));
  let csrfToken = null; // memory only; bound to the session server-side

  async function request(method, path, { body = undefined, csrf = false, envelope = true, acceptStatuses = null } = {}) {
    const headers = { accept: "application/json" };
    if (body !== undefined) headers["content-type"] = "application/json";
    if (csrf) {
      const token = csrfToken ?? readCsrfCookie(readCookie());
      if (token) headers[CSRF_HEADER] = token;
    }
    const controller = typeof AbortController === "undefined" ? null : new AbortController();
    const timer = controller ? setTimeout(() => controller.abort(), timeoutMs) : null;
    let res;
    try {
      res = await doFetch(`${apiBase}${path}`, {
        method,
        headers,
        credentials: "include",
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: controller?.signal,
      });
    } catch (err) {
      if (err?.name === "AbortError") throw new ApiError({ kind: "timeout" });
      throw new ApiError({ kind: "network" });
    } finally {
      if (timer) clearTimeout(timer);
    }
    let payload = null;
    try { payload = await res.json(); } catch { payload = null; }
    // Wave 28: /health/ready answers 503 with a real {ready,checks}
    // body when a gate fails — that body IS the answer, not an error
    // envelope. Only statuses the caller names are accepted this way.
    if (res.ok || (Array.isArray(acceptStatuses)
        && acceptStatuses.includes(res.status))) {
      if (!envelope) {
        // /health/* handler bodies are wrapped in the {data} envelope
        // by the server app; accept that and a bare body alike, but
        // never invent fields the server did not send.
        if (payload === null || typeof payload !== "object") {
          throw new ApiError({ kind: "bad_response", status: res.status });
        }
        return payload.data !== null && typeof payload.data === "object"
          ? payload.data : payload;
      }
      if (payload === null || typeof payload !== "object" || !("data" in payload)) {
        throw new ApiError({ kind: "bad_response", status: res.status });
      }
      return payload.data;
    }
    // Mid-session 401 (design §2.10): tell the shell once per failed
    // call so it can re-verify the session and, only if proven dead,
    // drop to anonymous and clear page data. The error still throws
    // to the caller unchanged; the hook never swallows or retries.
    if (res.status === 401 && onUnauthorized && !isUnauthorizedExempt(path)) {
      try { onUnauthorized({ method, path }); } catch { /* hook must not break the call */ }
    }
    const serverError = payload?.error;
    if (serverError && typeof serverError.code === "string") {
      throw new ApiError({
        kind: "http",
        status: res.status,
        code: serverError.code,
        messageEn: typeof serverError.message?.en === "string" ? serverError.message.en : null,
        messageBn: typeof serverError.message?.bn === "string" ? serverError.message.bn : null,
        details: serverError.details,
        requestId: typeof payload.requestId === "string" ? payload.requestId : null,
      });
    }
    throw new ApiError({ kind: "bad_response", status: res.status });
  }

  /** Fetch (and cache) the CSRF token for cookie-authenticated writes.
   * Bearer sessions are told required:false; cookie sessions get the
   * session-bound token. Failure is reported, never swallowed silently
   * into a write that would 403 without explanation. */
  async function refreshCsrf() {
    const data = await request("GET", "/api/v1/auth/csrf");
    csrfToken = typeof data?.csrfToken === "string" && data.csrfToken ? data.csrfToken : null;
    return csrfToken;
  }


  /** Cookie-authenticated write: attach the CSRF token, fetching it
   * first when the cookie is unreadable (split origins), and retry
   * exactly once with a fresh token on CSRF_FORBIDDEN (stale token
   * after re-login). The server's answer is otherwise shown as-is. */
  async function write(method, path, body) {
    if (!csrfToken && !readCsrfCookie(readCookie())) {
      try { await refreshCsrf(); } catch { /* write still attempted; server answer shown */ }
    }
    try {
      return await request(method, path, { body, csrf: true });
    } catch (err) {
      if (err instanceof ApiError && err.code === "CSRF_FORBIDDEN") {
        csrfToken = null;
        await refreshCsrf();
        return request(method, path, { body, csrf: true });
      }
      throw err;
    }
  }

  /** A list answer must carry an items array (learning/community
   * paginate as {items,total,…}); anything else is a bad_response,
   * never rendered as an empty list. */
  function expectItems(data) {
    if (!data || !Array.isArray(data.items)) {
      throw new ApiError({ kind: "bad_response", status: 200 });
    }
    return data;
  }
  /** Shop lists answer as {products:[…]} / {shops:[…]} / … */
  function expectField(data, field) {
    if (!data || !Array.isArray(data[field])) {
      throw new ApiError({ kind: "bad_response", status: 200 });
    }
    return data[field];
  }
  /** Kill-switch calls may only ever hit a module kill-switch route. */
  function assertKillSwitchPath(path) {
    if (typeof path !== "string"
        || !/^\/api\/v1\/[a-z][a-z0-9-]*\/kill-switch$/.test(path)) {
      throw new TypeError(`not a kill-switch route: ${path}`);
    }
  }

  return {
    base: apiBase,
    request,
    refreshCsrf,
    /** POST /api/v1/auth/login — server sets the session cookie; the body
     * is { mfaRequired: false, accountId, emailVerified, expiresAt } and
     * never contains the token. emailVerified is explicit: false means
     * verification is still pending and must be shown as such, never as
     * verified. rememberMe is sent as a real boolean (only literal true
     * counts). The httpOnly trusted-device cookie rides along only
     * because the browser sends it under credentials: "include"; it is
     * never read or attached by this code.
     * SEC-35: for an MFA-enabled account the password alone answers
     * 200 { mfaRequired: true, challengeToken, challengeExpiresAt,
     * methods } with NO session cookie — the caller must collect a
     * second factor and finish via loginMfa(); treating that answer
     * as signed in would be fake success. */
    async login({ email, password, rememberMe, deviceLabel }) {
      const data = await request("POST", "/api/v1/auth/login", {
        // Coarse label from deviceLabelFromUserAgent (sessions.js),
        // re-checked here: never a raw user-agent, never the old
        // fixed "web" that made every device look the same.
        body: { email, password, rememberMe: rememberMe === true,
          deviceLabel: coarseDeviceLabel(deviceLabel) },
      });
      csrfToken = readCsrfCookie(readCookie());
      return data;
    },
    /** POST /api/v1/auth/login/mfa — second login step: the challenge
     * token from login() plus exactly one factor (totpCode or
     * backupCode). Success answers like login and sets the session
     * cookie; failure is the bare AUTH_INVALID / LOGIN_LOCKED. The
     * challenge token is sent once from memory, never stored. */
    async loginMfa({ challengeToken, totpCode, backupCode }) {
      const data = await request("POST", "/api/v1/auth/login/mfa", {
        body: {
          challengeToken,
          ...(totpCode ? { totpCode } : {}),
          ...(backupCode ? { backupCode } : {}),
        },
      });
      csrfToken = readCsrfCookie(readCookie());
      return data;
    },
    /** GET /api/v1/identity/terms — public current terms state:
     * { version, placeholder, contentRef, acceptedVersions }.
     * placeholder: true means no approved legal text exists yet.
     * Wave 24: registration sends THIS version, so an answer without
     * a usable version string is a bad_response, never a silent
     * fallback to a client literal. */
    async termsCurrent() {
      const data = await request("GET", "/api/v1/identity/terms");
      if (!data || typeof data.version !== "string" || !data.version.trim()) {
        throw new ApiError({ kind: "bad_response", status: 200 });
      }
      return data;
    },
    /** Platform kill-switch (Wave 24): GET snapshot
     * { flags, history } (platform.audit.read) and POST toggle
     * { flag, enabled|value, reason } (platform.kill_switch.toggle) on the
     * module's own route. The path is restricted to the uniform
     * kill-switch route shape; the server still gates both calls and
     * its refusal is returned to the caller verbatim. A snapshot
     * without a flags object is a bad_response, never an empty state. */
    async killSwitchSnapshot(path) {
      assertKillSwitchPath(path);
      const data = await request("GET", path);
      if (!data || typeof data.flags !== "object" || data.flags === null
          || Array.isArray(data.flags)) {
        throw new ApiError({ kind: "bad_response", status: 200 });
      }
      return data;
    },
    async killSwitchToggle(path, { flag, enabled, reason, field = "enabled" }) {
      assertKillSwitchPath(path);
      // Wave 25: infra-wiring modules (files/audit/domains/language)
      // read `value`; every other snapshot module reads `enabled`.
      // Only those two field names may ever be sent.
      if (field !== "enabled" && field !== "value") {
        throw new TypeError(`not a kill-switch field: ${field}`);
      }
      const data = await write("POST", path, { flag, [field]: enabled, reason });
      if (!data || typeof data.flag !== "string"
          || typeof data.value !== "boolean") {
        throw new ApiError({ kind: "bad_response", status: 200 });
      }
      return data;
    },
    /* ---- POST-only kill-switch systems (Wave 30) ----
     * search/miniapps/reputation have no GET snapshot pair: the
     * toggle is POST-only. Their state is read only from the
     * server's own audit-gated status surface (search stats,
     * reputation status, miniapps audit log) — see
     * POST_ONLY_KILL_SWITCH_SYSTEMS. Reason rules are the
     * server's own: search records no reason (none is sent or
     * asked for), reputation requires one to disable, miniapps
     * requires one for every toggle. Local refusal (unknown
     * system, non-boolean target, missing/over-long reason) is a
     * TypeError with zero network; the server re-enforces all. */
    async postOnlyKillSwitchState(systemId) {
      const system = postOnlyKillSwitchSystem(systemId);
      if (!system) throw new TypeError(`not a POST-only kill-switch system: ${systemId}`);
      return expectPostOnlyState(system,
        await request("GET", system.statePath));
    },
    async togglePostOnlyKillSwitch(systemId, { enabled, reason } = {}) {
      const system = postOnlyKillSwitchSystem(systemId);
      if (!system || typeof enabled !== "boolean") {
        throw new TypeError(`not a POST-only kill-switch toggle: ${systemId}`);
      }
      const cleanReason = typeof reason === "string" ? reason.trim() : "";
      if (postOnlyReasonRequired(system, enabled) && !cleanReason) {
        throw new TypeError(`reason required to toggle ${system.id}`);
      }
      if (cleanReason.length > 500) {
        throw new TypeError("kill-switch reason too long");
      }
      const body = system.id === "reputation"
        ? { enabled, ...(cleanReason ? { reason: cleanReason } : {}) }
        : system.id === "miniapps"
          ? { killed: !enabled, reason: cleanReason }
          : { killed: !enabled }; // search: server records no reason
      const data = await write("POST", system.togglePath, body);
      return expectPostOnlyToggle(system, data, enabled, cleanReason);
    },
    /** GET /api/v1/identity/terms/me — own acceptance status:
     * { currentVersion, placeholder, contentRef, acceptedVersions,
     * acceptedVersion, hasAcceptedCurrent }. */
    termsMe() {
      return request("GET", "/api/v1/identity/terms/me");
    },
    /** POST /api/v1/identity/terms/accept — accept a version the
     * server currently accepts; the server appends the record and
     * answers { accepted, version, placeholder, hasAcceptedCurrent }. */
    termsAccept(version) {
      return write("POST", "/api/v1/identity/terms/accept", { termsVersion: version });
    },
    /** Terms admin (Wave 26): GET versions (platform.audit.read)
     * -> { versions, current, acceptedVersions, readiness };
     * POST versions (platform.terms.manage) registers a real draft
     * { version, contentRef, contentHash, content?, effectiveFrom? };
     * POST versions/:version/effective { content?,
     * acceptPreviousUntil? } makes it effective. Malformed success
     * shapes are bad_response; refusals (TERMS_CONTENT_REJECTED,
     * TERMS_CONFLICT, PERMISSION_DENIED, …) pass through verbatim.
     * Optional fields are sent only when present — never as nulls
     * the server would have to guess at. */
    async termsVersions() {
      const data = await request("GET", "/api/v1/identity/terms/versions");
      if (!data || !Array.isArray(data.versions)
          || !Array.isArray(data.acceptedVersions)) {
        throw new ApiError({ kind: "bad_response", status: 200 });
      }
      return data;
    },
    async termsRegisterVersion({ version, contentRef, contentHash,
        content = null, effectiveFrom = null }) {
      const data = await write("POST", "/api/v1/identity/terms/versions", {
        version, contentRef, contentHash,
        ...(content ? { content } : {}),
        ...(effectiveFrom ? { effectiveFrom } : {}),
      });
      if (!data || data.version !== version || data.status !== "draft") {
        throw new ApiError({ kind: "bad_response", status: 201 });
      }
      return data;
    },
    async termsMakeEffective(version,
        { content = null, acceptPreviousUntil = null } = {}) {
      const data = await write("POST",
        `/api/v1/identity/terms/versions/${encodeURIComponent(version)}/effective`, {
          ...(content ? { content } : {}),
          ...(acceptPreviousUntil ? { acceptPreviousUntil } : {}),
        });
      if (!data || data.version?.version !== version
          || data.version?.status !== "effective") {
        throw new ApiError({ kind: "bad_response", status: 200 });
      }
      return data;
    },
    /** POST /api/v1/identity/accounts — 201 { accountId, handle,
     * emailVerified: false, verificationDelivery }. No session is issued;
     * the user logs in next. */
    register(payload) {
      return request("POST", "/api/v1/identity/accounts", { body: payload });
    },
    /** POST /api/v1/auth/verify-email — body { token }; success is
     * { verified: true }. Every failure is the same VERIFICATION_INVALID
     * so the screen cannot tell expired/used/unknown apart. */
    verifyEmail({ token }) {
      return request("POST", "/api/v1/auth/verify-email", { body: { token } });
    },
    /** POST /api/v1/auth/verify-email/resend — always the same
     * acceptance shape { accepted, emailVerified, verificationDelivery }
     * whether or not the account exists. */
    resendVerification({ email }) {
      return request("POST", "/api/v1/auth/verify-email/resend", { body: { email } });
    },
    /** GET /api/v1/auth/me — 401 when signed out, 501 until auth is
     * configured server-side. Both are honest answers, not errors to hide. */
    me() {
      return request("GET", "/api/v1/auth/me");
    },
    /** GET /api/v1/identity/profile — the owner's private profile. */
    profile() {
      return request("GET", "/api/v1/identity/profile");
    },
    /** POST /api/v1/auth/logout — cookie write, so CSRF token required.
     * Refresh it first when the cookie is unreadable (split origins). */
    async logout() {
      if (!csrfToken && !readCsrfCookie(readCookie())) {
        try { await refreshCsrf(); } catch { /* logout attempt still made; server answer is shown */ }
      }
      try {
        return await request("POST", "/api/v1/auth/logout", { body: {}, csrf: true });
      } finally {
        csrfToken = null;
      }
    },
    /** GET /api/v1/auth/session — the current session's own view
     * { session: { id, deviceLabel, createdAt, expiresAt,
     * lastRotatedAt, current: true } } (design §2.3). */
    async authSession() {
      const data = await request("GET", "/api/v1/auth/session");
      return normalizeSessionView(data?.session);
    },
    /** GET /api/v1/auth/sessions — live devices only, newest first
     * { sessions: [...] } (design §2.3). A malformed answer is a
     * bad_response, never an empty list. */
    async authSessions() {
      const data = await request("GET", "/api/v1/auth/sessions");
      if (!data || !Array.isArray(data.sessions)) {
        throw new ApiError({ kind: "bad_response", status: 200 });
      }
      return data.sessions.map(normalizeSessionView);
    },
    /** POST /api/v1/auth/session/refresh — token rotation, same
     * session, expiry unchanged (design §2.2). The new token arrives
     * only as the httpOnly cookie; the body is
     * { sessionId, expiresAt, lastRotatedAt } and anything else the
     * server sends is stripped. The CSRF cookie is re-issued bound
     * to the new token, so the cached copy is refreshed. */
    async refreshSession() {
      const data = await write("POST", "/api/v1/auth/session/refresh", {});
      if (!data || typeof data.sessionId !== "string" || !data.sessionId) {
        throw new ApiError({ kind: "bad_response", status: 200 });
      }
      csrfToken = readCsrfCookie(readCookie()) ?? csrfToken;
      return {
        sessionId: data.sessionId,
        expiresAt: typeof data.expiresAt === "string" ? data.expiresAt : null,
        lastRotatedAt: typeof data.lastRotatedAt === "string" ? data.lastRotatedAt : null,
      };
    },
    /** DELETE /api/v1/auth/sessions/:id — revoke one device.
     * Answers { revoked: true, current } where current says whether
     * this device's own session died (then the server also clears
     * the cookies). current is null when the server did not say —
     * the caller then falls back to the list's own current flag,
     * never guesses a logout. */
    async revokeSession(sessionId) {
      const data = await write("DELETE",
        `/api/v1/auth/sessions/${encodeURIComponent(sessionId)}`, {});
      if (!data || data.revoked !== true) {
        throw new ApiError({ kind: "bad_response", status: 200 });
      }
      return { revoked: true,
        current: typeof data.current === "boolean" ? data.current : null };
    },
    /** POST /api/v1/auth/sessions/revoke-all — body { keepCurrent }
     * as a real boolean only; answers { revokedCount, keptCurrent }
     * (design §2.6). A count the server did not send stays null. */
    async revokeAllSessions({ keepCurrent } = {}) {
      const data = await write("POST", "/api/v1/auth/sessions/revoke-all",
        { keepCurrent: keepCurrent === true });
      if (!data || typeof data.keptCurrent !== "boolean") {
        throw new ApiError({ kind: "bad_response", status: 200 });
      }
      return {
        revokedCount: Number.isSafeInteger(data.revokedCount) && data.revokedCount >= 0
          ? data.revokedCount : null,
        keptCurrent: data.keptCurrent,
      };
    },
    /** POST /api/v1/auth/recovery — 202 { accepted, delivery }; delivery
     * is queued | accepted | not_configured | failed and must be shown
     * honestly ("accepted" = request accepted, outcome undisclosed). */
    requestRecovery({ email }) {
      return request("POST", "/api/v1/auth/recovery", { body: { email } });
    },
    /** GET /health/modules?limit&offset — the server's own per-module
     * state (discovered/loaded/wired + route counts). Public and
     * always paginated server-side, so follow pages until
     * the reported total is collected; a page that does not match the
     * documented shape is a bad_response, never silently partial.
     * Returns { records: Map<name, record>, total, summary } where
     * summary is the server's own counts object (ops callers get
     * name lists, public callers counts — SEC-19), or null when the
     * server sent none; counts are never computed client-side. */
    async modules() {
      const records = new Map();
      let total = null;
      let summary = null;
      for (let page = 0; page < 20; page++) {
        const payload = await request(
          "GET", `/health/modules?limit=100&offset=${records.size}`, { envelope: false });
        if (!Array.isArray(payload.modules)
            || !Number.isInteger(payload.pagination?.total)
            || payload.pagination.total < 0) {
          throw new ApiError({ kind: "bad_response", status: 200 });
        }
        total = payload.pagination.total;
        if (payload.summary && typeof payload.summary === "object"
            && !Array.isArray(payload.summary)) summary = payload.summary;
        for (const record of payload.modules) {
          if (record && typeof record.name === "string") records.set(record.name, record);
        }
        if (records.size >= total) return { records, total, summary };
        if (payload.modules.length === 0) break;
      }
      // Server reported more modules than it delivered: say so instead
      // of presenting a partial list as the whole truth.
      throw new ApiError({ kind: "bad_response", status: 200 });
    },
    /** GET /health/ready (Wave 28 ops dashboard) — 200 when every
     * gate passes, 503 with the same { ready, checks } body when one
     * fails; both are real answers and the failing checks must be
     * shown, never collapsed into a transport error. Detail beyond
     * per-check ok flags is ops-only server-side (SEC-19: verified
     * platform.audit.read); this client renders whatever the server
     * sent and invents no check. A body without a boolean ready and
     * a checks object is bad_response. */
    async readiness() {
      const data = await request("GET", "/health/ready",
        { envelope: false, acceptStatuses: [503] });
      if (!data || typeof data.ready !== "boolean"
          || !data.checks || typeof data.checks !== "object"
          || Array.isArray(data.checks)) {
        throw new ApiError({ kind: "bad_response", status: 200 });
      }
      return data;
    },

    /* ---- Wave 15: learning / wallet / shop / community pages ----
     * Read shapes are validated (expectItems/expectField) so a broken
     * or partial answer renders as an error, not as "no data".
     * Writes go through write() (CSRF) and carry a caller-generated
     * idempotency key where the module requires/accepts one. */
    learningCourses() {
      return request("GET", "/api/v1/learning/courses?limit=50&offset=0").then(expectItems);
    },
    learningMyEnrollments() {
      return request("GET", "/api/v1/learning/my-enrollments?limit=50&offset=0").then(expectItems);
    },
    learningPaths() {
      return request("GET", "/api/v1/learning/paths?limit=50&offset=0").then(expectItems);
    },
    learningSrsDue() {
      return request("GET", "/api/v1/learning/srs-cards/due?limit=50&offset=0").then(expectItems);
    },
    learningEnroll(courseId, idempotencyKey) {
      return write("POST", `/api/v1/learning/courses/${encodeURIComponent(courseId)}/enroll`,
        { idempotencyKey });
    },
    learningGradeSrs(cardId, grade) {
      return write("POST", `/api/v1/learning/srs-cards/${encodeURIComponent(cardId)}/grade`,
        { grade });
    },
    /** POST /api/v1/wallet/account — opens, or returns the existing
     * wallet for that currency. Without a licensed provider the
     * server answers status "pending_provider", shown as-is. */
    walletOpen(currency) {
      return write("POST", "/api/v1/wallet/account", { currency });
    },
    walletBalance(walletId) {
      return request("GET", `/api/v1/wallet/balance?walletId=${encodeURIComponent(walletId)}`);
    },
    walletPoints(walletId) {
      return request("GET", `/api/v1/wallet/points?walletId=${encodeURIComponent(walletId)}`);
    },
    walletLimits(walletId) {
      return request("GET", `/api/v1/wallet/limits?walletId=${encodeURIComponent(walletId)}`);
    },
    walletStatement(walletId) {
      return request("GET",
        `/api/v1/wallet/statement?walletId=${encodeURIComponent(walletId)}&limit=50`)
        .then((data) => expectField(data, "items"));
    },
    walletTopup(walletId, amountMinor, idempotencyKey) {
      return write("POST", "/api/v1/wallet/topups", { walletId, amountMinor, idempotencyKey });
    },
    /* ---- Wave 22: payout destinations + payout (SEC-03) ----
     * Registering needs a fresh step-up stamp on the session (the
     * server answers STEP_UP_REQUIRED without one) and lands as
     * pending_verification; only platform ops can verify/reject and
     * never their own. A payout to an unverified destination is
     * refused DESTINATION_NOT_VERIFIED — shown verbatim, never
     * dressed as success. */
    walletPayoutDestinations() {
      return request("GET", "/api/v1/wallet/payout-destinations")
        .then((d) => expectField(d, "destinations"));
    },
    walletRegisterPayoutDestination(payload) {
      return write("POST", "/api/v1/wallet/payout-destinations", payload);
    },
    walletVerifyPayoutDestination(id, verificationRef) {
      return write("POST",
        `/api/v1/wallet/payout-destinations/${encodeURIComponent(id)}/verify`,
        { verificationRef });
    },
    walletRejectPayoutDestination(id, reason) {
      return write("POST",
        `/api/v1/wallet/payout-destinations/${encodeURIComponent(id)}/reject`,
        { reason });
    },
    walletDisablePayoutDestination(id) {
      return write("POST",
        `/api/v1/wallet/payout-destinations/${encodeURIComponent(id)}/disable`, {});
    },
    walletRequestPayout(walletId, amountMinor, destinationRef, idempotencyKey) {
      return write("POST", "/api/v1/wallet/payouts",
        { walletId, amountMinor, destinationRef, idempotencyKey });
    },
    shopProducts() {
      return request("GET", "/api/v1/shop/products")
        .then((data) => expectField(data, "products"));
    },
    shopShops() {
      return request("GET", "/api/v1/shop/shops").then((data) => expectField(data, "shops"));
    },
    shopMyOrders() {
      return request("GET", "/api/v1/shop/my-orders")
        .then((data) => expectField(data, "orders"));
    },
    shopMyEntitlements() {
      return request("GET", "/api/v1/shop/my-entitlements")
        .then((data) => expectField(data, "entitlements"));
    },
    shopCheckout(productId, idempotencyKey) {
      return write("POST", "/api/v1/shop/checkouts",
        { items: [{ productId, qty: 1 }], idempotencyKey });
    },
    communityGroups() {
      return request("GET", "/api/v1/community/groups?page=1&pageSize=50").then(expectItems);
    },
    communityMyGroups() {
      return request("GET", "/api/v1/community/my/groups").then((data) => {
        if (!Array.isArray(data)) throw new ApiError({ kind: "bad_response", status: 200 });
        return data;
      });
    },
    communityJoin(groupId) {
      return write("POST", `/api/v1/community/groups/${encodeURIComponent(groupId)}/join`, {});
    },
    communityLeave(groupId) {
      return write("POST", `/api/v1/community/groups/${encodeURIComponent(groupId)}/leave`, {});
    },
    communityCreateGroup({ name, description }) {
      const body = { name };
      if (description) body.description = description;
      return write("POST", "/api/v1/community/groups", body);
    },
    /* ---- Wave 16: tenant picker + institution / exam / fees ----
     * All tenant-scoped except the tenant list/context itself: the
     * session's bound tenant (POST /tenants/context, revalidated by
     * the server on every request) decides whose data answers; the
     * client never sends a tenantId to institution/exam/fees. */
    tenants() {
      return request("GET", "/api/v1/tenants").then((d) => expectField(d, "tenants"));
    },
    tenantCreate({ slug, kind, displayName, locale, idempotencyKey }) {
      // Server (steps 36-40) requires an idempotency key: a caller that
      // retries the same form submission passes the same key and gets
      // the replay answer instead of a second tenant; without one we
      // mint a fresh key so a single submit still works.
      const key = typeof idempotencyKey === "string" && idempotencyKey
        ? idempotencyKey : newTenantIdempotencyKey();
      return write("POST", "/api/v1/tenants",
        { slug, kind, displayName, locale, idempotencyKey: key });
    },
    /** Binds the session to a tenant server-side; the answer is the
     * revalidated context { tenantId, slug, accountId, role }. */
    tenantSwitch(tenantId) {
      return write("POST", "/api/v1/tenants/context", { tenantId });
    },
    tenantSubmitReview(tenantId) {
      return write("POST", `/api/v1/tenants/${encodeURIComponent(tenantId)}/submit-review`, {});
    },
    /* ---- Wave 29: platform tenant review/suspension ----
     * POST /tenants/:id/activate (platform.tenant.review) and
     * POST /tenants/:id/suspension (platform.tenant.suspend) answer
     * the TenantView. The suspension route treats anything except
     * explicit `suspended: false` as suspend, so the boolean is
     * required and sent explicitly — never omitted. There is no
     * platform-wide tenant list endpoint; tenants() above answers
     * own memberships only. Refusals (PERMISSION_DENIED,
     * TENANT_NOT_FOUND, INVALID_TRANSITION) pass through verbatim;
     * a malformed success is bad_response, never rendered as done. */
    async tenantActivate(tenantId) {
      const data = await write("POST",
        `/api/v1/tenants/${encodeURIComponent(tenantId)}/activate`, {});
      if (!data || data.id !== tenantId || typeof data.status !== "string") {
        throw new ApiError({ kind: "bad_response", status: 200 });
      }
      return data;
    },
    async tenantSuspension(tenantId, suspended) {
      if (typeof suspended !== "boolean") {
        throw new TypeError("suspended must be an explicit boolean");
      }
      const data = await write("POST",
        `/api/v1/tenants/${encodeURIComponent(tenantId)}/suspension`,
        { suspended });
      if (!data || data.id !== tenantId || typeof data.status !== "string") {
        throw new ApiError({ kind: "bad_response", status: 200 });
      }
      return data;
    },
    /* ---- Wave 25: tenant member management ----
     * The tenant id travels only in the route path (the session's
     * bound context, chosen by the caller) — never in a body. Every
     * answer shape is checked; a malformed success is bad_response,
     * never rendered as done. Refusals (LAST_OWNER,
     * ESCALATION_BLOCKED, PERMISSION_DENIED, …) pass through verbatim. */
    tenantMembers(tenantId) {
      return request("GET", `/api/v1/tenants/${encodeURIComponent(tenantId)}/members`)
        .then((d) => expectField(d, "members"));
    },
    async tenantInviteMember(tenantId, { accountId, role }) {
      const data = await write("POST",
        `/api/v1/tenants/${encodeURIComponent(tenantId)}/members`,
        { accountId, role });
      if (!data || typeof data.id !== "string" || data.status !== "pending") {
        throw new ApiError({ kind: "bad_response", status: 202 });
      }
      return data;
    },
    /** POST /tenants/:id/members/invite (Wave 26 server, Wave 27 UI)
     * Invite by exact email/handle. The server answer is uniform
     * 202 { inviteSent: true } whether the account exists, is
     * already a member, or does not exist — no account/invite id is
     * returned, so the client must not claim an invite was created.
     * Anything else is bad_response, never rendered as sent. */
    async tenantInviteByIdentifier(tenantId, { identifier, role }) {
      const data = await write("POST",
        `/api/v1/tenants/${encodeURIComponent(tenantId)}/members/invite`,
        { identifier, role });
      if (data?.inviteSent !== true) {
        throw new ApiError({ kind: "bad_response", status: 202 });
      }
      return data;
    },
    /** GET /tenants/:id/invites — pending invites for managers.
     * Wave 28 / SEC-37: identifier-created invites come back as
     * { source:"identifier", identifier, ... } with no accountId
     * (a nonexistent identifier leaves an identical entry), while
     * account-created ones are { source:"account", accountId, ... };
     * revoke travels on the row id. Rows pass through untouched;
     * tenant-members.js renders both shapes. */
    tenantInvites(tenantId) {
      return request("GET", `/api/v1/tenants/${encodeURIComponent(tenantId)}/invites`)
        .then((d) => expectField(d, "invites"));
    },
    /** GET /api/v1/tenants/my-invites (Wave 26) — pending invites
     * addressed to the authenticated account only:
     * { invites: [{ id, tenantId, tenantSlug, tenantName,
     * tenantStatus, role, status, expiresAt, createdAt }] }.
     * No parameter names an account; expired/accepted/declined/
     * revoked and closed-tenant invites are excluded server-side. */
    tenantMyInvites() {
      return request("GET", "/api/v1/tenants/my-invites")
        .then((d) => expectField(d, "invites"));
    },
    async tenantAcceptInvite(inviteId) {
      const data = await write("POST",
        `/api/v1/tenants/invites/${encodeURIComponent(inviteId)}/accept`, {});
      if (!data || typeof data.accountId !== "string"
          || typeof data.role !== "string" || typeof data.tenantId !== "string") {
        throw new ApiError({ kind: "bad_response", status: 201 });
      }
      return data;
    },
    async tenantDeclineInvite(inviteId) {
      const data = await write("POST",
        `/api/v1/tenants/invites/${encodeURIComponent(inviteId)}/decline`, {});
      if (data?.declined !== true) {
        throw new ApiError({ kind: "bad_response", status: 200 });
      }
      return data;
    },
    async tenantRevokeInvite(tenantId, inviteId) {
      const data = await write("DELETE",
        `/api/v1/tenants/${encodeURIComponent(tenantId)}/invites/${encodeURIComponent(inviteId)}`, {});
      if (data?.revoked !== true) {
        throw new ApiError({ kind: "bad_response", status: 200 });
      }
      return data;
    },
    async tenantChangeMemberRole(tenantId, accountId, role) {
      const data = await write("PATCH",
        `/api/v1/tenants/${encodeURIComponent(tenantId)}/members/${encodeURIComponent(accountId)}/role`,
        { role });
      if (!data || data.accountId !== accountId || typeof data.role !== "string") {
        throw new ApiError({ kind: "bad_response", status: 200 });
      }
      return data;
    },
    async tenantRemoveMember(tenantId, accountId) {
      const data = await write("DELETE",
        `/api/v1/tenants/${encodeURIComponent(tenantId)}/members/${encodeURIComponent(accountId)}`, {});
      if (data?.removed !== true) {
        throw new ApiError({ kind: "bad_response", status: 200 });
      }
      return data;
    },
    institutionSummary() {
      return request("GET", "/api/v1/institution/summary");
    },
    institutionClasses() {
      return request("GET", "/api/v1/institution/classes")
        .then((d) => expectField(d, "classes"));
    },
    institutionSubjects() {
      return request("GET", "/api/v1/institution/subjects")
        .then((d) => expectField(d, "subjects"));
    },
    institutionTerms() {
      return request("GET", "/api/v1/institution/terms")
        .then((d) => expectField(d, "terms"));
    },
    institutionPreview(payload) {
      return write("POST", "/api/v1/institution/onboarding/preview", payload);
    },
    institutionOnboard(payload, idempotencyKey) {
      return write("POST", "/api/v1/institution/onboarding", { ...payload, idempotencyKey });
    },
    institutionAddClass(payload) {
      return write("POST", "/api/v1/institution/classes", payload);
    },
    exams() {
      return request("GET", "/api/v1/exams").then((d) => expectField(d, "exams"));
    },
    examStartAttempt(examId) {
      return write("POST", `/api/v1/exams/${encodeURIComponent(examId)}/attempts`, {});
    },
    examSubmitAttempt(attemptId, answers, idempotencyKey) {
      return write("POST", `/api/v1/exams/attempts/${encodeURIComponent(attemptId)}/submit`,
        { answers, idempotencyKey });
    },
    examResult(attemptId) {
      return request("GET", `/api/v1/exams/attempts/${encodeURIComponent(attemptId)}/result`);
    },
    examPublish(examId) {
      return write("POST", `/api/v1/exams/${encodeURIComponent(examId)}/publish`, {});
    },
    examClose(examId) {
      return write("POST", `/api/v1/exams/${encodeURIComponent(examId)}/close`, {});
    },
    examPublishResults(examId) {
      return write("POST", `/api/v1/exams/${encodeURIComponent(examId)}/publish-results`, {});
    },
    feesPlans() {
      return request("GET", "/api/v1/fees/plans").then((d) => expectField(d, "plans"));
    },
    feesInvoices() {
      return request("GET", "/api/v1/fees/invoices").then((d) => expectField(d, "invoices"));
    },
    feesCollections() {
      return request("GET", "/api/v1/fees/collections")
        .then((d) => expectField(d, "collections"));
    },
    feesSummary() {
      return request("GET", "/api/v1/fees/summary");
    },
    feesCreatePlan(payload, idempotencyKey) {
      return write("POST", "/api/v1/fees/plans", { ...payload, idempotencyKey });
    },
    feesCreateInvoice(payload, idempotencyKey) {
      return write("POST", "/api/v1/fees/invoices", { ...payload, idempotencyKey });
    },
    feesIssueInvoice(invoiceId) {
      return write("POST", `/api/v1/fees/invoices/${encodeURIComponent(invoiceId)}/issue`, {});
    },
    /** Manual collection: the server records pending_verification;
     * it settles only after a different staff member verifies. */
    feesRecordCollection(invoiceId, payload, idempotencyKey) {
      return write("POST", `/api/v1/fees/invoices/${encodeURIComponent(invoiceId)}/collections`,
        { ...payload, idempotencyKey });
    },
    feesVerifyCollection(collectionId) {
      return write("POST", `/api/v1/fees/collections/${encodeURIComponent(collectionId)}/verify`, {});
    },
    feesRejectCollection(collectionId, reason) {
      return write("POST", `/api/v1/fees/collections/${encodeURIComponent(collectionId)}/reject`,
        { reason });
    },
    feesReceipt(collectionId) {
      return request("GET", `/api/v1/fees/collections/${encodeURIComponent(collectionId)}/receipt`);
    },
    /* ---- Wave 17: creator / freelance / jobs / booking /
     * portfolio / chat + community posts/Q&A. List shapes are
     * validated and normalized to {items} or a plain array so a
     * broken answer renders as an error, never as "no data".
     * Writes go through write() (CSRF). Chat sends carry a
     * caller-generated clientMessageId (server idempotency). */
    creatorCreators() {
      return request("GET", "/api/v1/creator/creators?limit=50&offset=0").then(expectItems);
    },
    creatorContents() {
      return request("GET", "/api/v1/creator/contents?limit=50&offset=0").then(expectItems);
    },
    creatorFollowing() {
      return request("GET", "/api/v1/creator/my-following")
        .then((d) => expectField(d, "creators"));
    },
    creatorFollow(profileId) {
      return write("POST", `/api/v1/creator/profiles/${encodeURIComponent(profileId)}/follow`, {});
    },
    creatorUnfollow(profileId) {
      return write("DELETE", `/api/v1/creator/profiles/${encodeURIComponent(profileId)}/follow`, {});
    },
    creatorCreateProfile(payload) {
      return write("POST", "/api/v1/creator/profiles", payload);
    },
    freelanceGigs() {
      return request("GET", "/api/v1/freelance/gigs?limit=50")
        .then((d) => expectField(d, "gigs"));
    },
    freelanceMyGigs() {
      return request("GET", "/api/v1/freelance/my-gigs").then((d) => expectField(d, "gigs"));
    },
    freelanceMyProposals() {
      return request("GET", "/api/v1/freelance/my-proposals")
        .then((d) => expectField(d, "proposals"));
    },
    freelanceMyContracts() {
      return request("GET", "/api/v1/freelance/my-contracts")
        .then((d) => expectField(d, "contracts"));
    },
    freelanceCreateGig(payload) {
      return write("POST", "/api/v1/freelance/gigs", payload);
    },
    freelancePublishGig(gigId) {
      return write("POST", `/api/v1/freelance/gigs/${encodeURIComponent(gigId)}/publish`, {});
    },
    freelancePauseGig(gigId) {
      return write("POST", `/api/v1/freelance/gigs/${encodeURIComponent(gigId)}/pause`, {});
    },
    freelancePropose(gigId, payload) {
      return write("POST", `/api/v1/freelance/gigs/${encodeURIComponent(gigId)}/proposals`, payload);
    },
    freelanceWithdrawProposal(proposalId) {
      return write("POST", `/api/v1/freelance/proposals/${encodeURIComponent(proposalId)}/withdraw`, {});
    },
    jobsBoard() {
      return request("GET", "/api/v1/jobs/board?limit=50&offset=0").then((d) => {
        if (!d || !Array.isArray(d.jobs)) throw new ApiError({ kind: "bad_response", status: 200 });
        return { items: d.jobs, total: d.total };
      });
    },
    jobsEmployers() {
      return request("GET", "/api/v1/jobs/employers?limit=50&offset=0").then((d) => {
        if (!d || !Array.isArray(d.employers)) throw new ApiError({ kind: "bad_response", status: 200 });
        return { items: d.employers, total: d.total };
      });
    },
    jobsMyApplications() {
      return request("GET", "/api/v1/jobs/my-applications")
        .then((d) => expectField(d, "applications"));
    },
    jobsSaved() {
      return request("GET", "/api/v1/jobs/my-saved-jobs").then((d) => expectField(d, "saved"));
    },
    jobsSave(jobId) {
      return write("POST", `/api/v1/jobs/jobs/${encodeURIComponent(jobId)}/save`, {});
    },
    jobsUnsave(jobId) {
      return write("DELETE", `/api/v1/jobs/jobs/${encodeURIComponent(jobId)}/save`, {});
    },
    jobsApply(jobId, payload) {
      return write("POST", `/api/v1/jobs/jobs/${encodeURIComponent(jobId)}/applications`, payload);
    },
    jobsCreateEmployer(payload) {
      return write("POST", "/api/v1/jobs/employers", payload);
    },
    bookingOfferings() {
      return request("GET", "/api/v1/booking/offerings")
        .then((d) => expectField(d, "offerings"));
    },
    bookingMyOfferings() {
      return request("GET", "/api/v1/booking/my-offerings")
        .then((d) => expectField(d, "offerings"));
    },
    bookingMyBookings() {
      return request("GET", "/api/v1/booking/my-bookings")
        .then((d) => expectField(d, "bookings"));
    },
    bookingSlots(offeringId) {
      return request("GET",
        `/api/v1/booking/offerings/${encodeURIComponent(offeringId)}/slots?onlyAvailable=true`)
        .then((d) => expectField(d, "slots"));
    },
    bookingCreateOffering(payload) {
      return write("POST", "/api/v1/booking/offerings", payload);
    },
    bookingPublishOffering(offeringId) {
      return write("POST", `/api/v1/booking/offerings/${encodeURIComponent(offeringId)}/publish`, {});
    },
    bookingBookSlot(slotId, idempotencyKey) {
      return write("POST", `/api/v1/booking/slots/${encodeURIComponent(slotId)}/book`,
        { idempotencyKey });
    },
    bookingCancel(bookingId) {
      return write("POST", `/api/v1/booking/bookings/${encodeURIComponent(bookingId)}/cancel`, {});
    },
    portfolioPublic() {
      return request("GET", "/api/v1/portfolio/public?limit=50&offset=0").then(expectItems);
    },
    portfolioMine() {
      return request("GET", "/api/v1/portfolio/my-portfolio").then((d) => {
        if (!d || !("portfolio" in d)) throw new ApiError({ kind: "bad_response", status: 200 });
        return d;
      });
    },
    portfolioCreate(payload, idempotencyKey) {
      return write("POST", "/api/v1/portfolio/portfolios", { ...payload, idempotencyKey });
    },
    portfolioPublish(portfolioId) {
      return write("POST", `/api/v1/portfolio/portfolios/${encodeURIComponent(portfolioId)}/publish`, {});
    },
    portfolioUnpublish(portfolioId) {
      return write("POST", `/api/v1/portfolio/portfolios/${encodeURIComponent(portfolioId)}/unpublish`, {});
    },
    communityPosts(groupId) {
      return request("GET",
        `/api/v1/community/groups/${encodeURIComponent(groupId)}/posts?page=1&pageSize=50`)
        .then(expectItems);
    },
    communityQuestions(groupId) {
      return request("GET",
        `/api/v1/community/groups/${encodeURIComponent(groupId)}/questions?page=1&pageSize=50`)
        .then(expectItems);
    },
    communityCreatePost(groupId, body) {
      return write("POST", `/api/v1/community/groups/${encodeURIComponent(groupId)}/posts`, { body });
    },
    communityAskQuestion(groupId, payload) {
      return write("POST", `/api/v1/community/groups/${encodeURIComponent(groupId)}/questions`, payload);
    },
    chatConversations() {
      return request("GET", "/api/v1/chat/conversations")
        .then((d) => expectField(d, "conversations"));
    },
    chatMessages(conversationId) {
      return request("GET",
        `/api/v1/chat/conversations/${encodeURIComponent(conversationId)}/messages?limit=50`)
        .then((d) => {
          if (!d || !Array.isArray(d.messages)) throw new ApiError({ kind: "bad_response", status: 200 });
          return { items: d.messages };
        });
    },
    chatOpenDirect(otherUserId) {
      return write("POST", "/api/v1/chat/conversations/direct", { otherUserId });
    },
    chatCreateGroup(payload) {
      return write("POST", "/api/v1/chat/conversations/group", payload);
    },
    chatSend(conversationId, body, clientMessageId) {
      return write("POST", `/api/v1/chat/conversations/${encodeURIComponent(conversationId)}/messages`,
        { body, clientMessageId });
    },
    chatMarkRead(conversationId) {
      return write("POST", `/api/v1/chat/conversations/${encodeURIComponent(conversationId)}/read`, {});
    },
    /* ---- Wave 17 Dev3: site-builder / developer / search /
     * reputation / support / notifications ----
     * Support + notifications are tenant-bound server-side (session
     * context decides; no tenantId is ever sent). Public reads
     * (templates, published listings, public search/profile) work
     * signed out; personal sections are only requested signed in. */
    siteTemplates() {
      return request("GET", "/api/v1/site-builder/templates")
        .then((d) => expectField(d, "templates"));
    },
    siteMySites() {
      return request("GET", "/api/v1/site-builder/my/sites")
        .then((d) => expectField(d, "sites"));
    },
    siteCreate(payload) {
      return write("POST", "/api/v1/site-builder/sites", payload);
    },
    sitePublish(siteId) {
      return write("POST", `/api/v1/site-builder/sites/${encodeURIComponent(siteId)}/publish`, {});
    },
    siteUnpublish(siteId) {
      return write("POST", `/api/v1/site-builder/sites/${encodeURIComponent(siteId)}/unpublish`, {});
    },
    developerListings() {
      return request("GET", "/api/v1/developer/listings")
        .then((d) => expectField(d, "listings"));
    },
    /** GET /developer/me answers 404 until registered; that exact
     * answer becomes null (page offers registration), every other
     * failure stays a real error. */
    async developerMe() {
      try {
        return await request("GET", "/api/v1/developer/me");
      } catch (err) {
        if (err instanceof ApiError && err.status === 404) return null;
        throw err;
      }
    },
    developerRegister() {
      // Name/email come from the identity profile server-side.
      return write("POST", "/api/v1/developer/register", {});
    },
    developerMyListings() {
      return request("GET", "/api/v1/developer/my/listings")
        .then((d) => expectField(d, "listings"));
    },
    developerCreateListing(payload) {
      return write("POST", "/api/v1/developer/listings", payload);
    },
    developerPublishVersion(slug, version) {
      return write("POST",
        `/api/v1/developer/listings/${encodeURIComponent(slug)}/versions/${encodeURIComponent(version)}/publish`,
        {});
    },
    developerApiKeys() {
      return request("GET", "/api/v1/developer/api-keys")
        .then((d) => expectField(d, "apiKeys"));
    },
    /** The raw key is in this one answer only; the server stores
     * just its hash. Caller keeps it in memory, never in storage. */
    developerCreateApiKey(scopes) {
      return write("POST", "/api/v1/developer/api-keys", { scopes });
    },
    developerRevokeApiKey(keyId) {
      return write("DELETE", `/api/v1/developer/api-keys/${encodeURIComponent(keyId)}`, undefined);
    },
    /** Signed-in search sees what the viewer may see (/search/me);
     * signed-out search is the public index only. */
    searchRun({ query, mode, sort }, signedIn) {
      return signedIn
        ? write("POST", "/api/v1/search/me", { query, mode, sort, limit: 20, offset: 0 })
        : request("POST", "/api/v1/search", { body: { query, mode, sort, limit: 20, offset: 0 } });
    },
    searchSuggest(prefix, signedIn) {
      const path = signedIn ? "/api/v1/search/me/suggest" : "/api/v1/search/suggest";
      return request("GET", `${path}?prefix=${encodeURIComponent(prefix)}&limit=10`)
        .then((d) => expectField(d, "suggestions"));
    },
    reputationMyScore() {
      return request("GET", "/api/v1/reputation/me/score");
    },
    reputationMyBadges() {
      return request("GET", "/api/v1/reputation/me/badges")
        .then((d) => expectField(d, "badges"));
    },
    reputationMyPrivacy() {
      return request("GET", "/api/v1/reputation/me/privacy");
    },
    reputationSetPrivacy(payload) {
      return write("PATCH", "/api/v1/reputation/me/privacy", payload);
    },
    reputationMyDisputes() {
      return request("GET", "/api/v1/reputation/me/disputes")
        .then((d) => expectField(d, "disputes"));
    },
    /** Member profile when signed in (members-visibility honoured),
     * public profile otherwise; the server decides visibility. */
    reputationProfile(subjectId, signedIn) {
      const base = signedIn ? "/api/v1/reputation/member-profiles" : "/api/v1/reputation/profiles";
      return request("GET", `${base}/${encodeURIComponent(subjectId)}`);
    },
    supportTickets() {
      return request("GET", "/api/v1/support/tickets?limit=50&offset=0")
        .then((d) => expectField(d, "tickets"));
    },
    supportCreateTicket(payload, idempotencyKey) {
      return write("POST", "/api/v1/support/tickets", { ...payload, idempotencyKey });
    },
    supportTicket(ticketId) {
      return request("GET", `/api/v1/support/tickets/${encodeURIComponent(ticketId)}`);
    },
    supportReply(ticketId, body) {
      return write("POST", `/api/v1/support/tickets/${encodeURIComponent(ticketId)}/replies`,
        { body });
    },
    supportCsat(ticketId, payload) {
      return write("POST", `/api/v1/support/tickets/${encodeURIComponent(ticketId)}/csat`,
        payload);
    },
    notificationsInbox() {
      return request("GET", "/api/v1/notifications/inbox?limit=50").then((d) => {
        if (!d || !Array.isArray(d.items)) {
          throw new ApiError({ kind: "bad_response", status: 200 });
        }
        return d;
      });
    },
    notificationsMarkRead(notificationId) {
      return write("POST",
        `/api/v1/notifications/inbox/${encodeURIComponent(notificationId)}/read`, {});
    },
    notificationsPreferences() {
      return request("GET", "/api/v1/notifications/preferences").then((d) => {
        if (!d || typeof d.preferences !== "object" || d.preferences === null) {
          throw new ApiError({ kind: "bad_response", status: 200 });
        }
        return d.preferences;
      });
    },
    notificationsSetPreferences(payload) {
      return write("PUT", "/api/v1/notifications/preferences", payload)
        .then((d) => d?.preferences ?? d);
    },
    /* ---- Wave 18 Dev4: remaining module pages ----
     * Read shapes validated (expectItems/expectField) so a broken
     * answer renders as an error, never as "no data". Writes go
     * through write() (CSRF) with caller idempotency keys where the
     * module requires/accepts one. Tenant-scoped modules rely on the
     * session-bound tenant context; no tenantId is ever sent. */
    attendanceRoutines() { return request("GET", "/api/v1/attendance/routines").then((d) => expectField(d, "routines")); },
    attendanceSessions() { return request("GET", "/api/v1/attendance/sessions").then((d) => expectField(d, "sessions")); },
    attendanceLeave() { return request("GET", "/api/v1/attendance/leave").then((d) => expectField(d, "leave")); },
    attendanceCreateRoutine(p) { return write("POST", "/api/v1/attendance/routines", p); },
    attendancePublishRoutine(id) { return write("POST", `/api/v1/attendance/routines/${encodeURIComponent(id)}/publish`, {}); },
    attendanceArchiveRoutine(id) { return write("POST", `/api/v1/attendance/routines/${encodeURIComponent(id)}/archive`, {}); },
    attendanceCheckIn(id) { return write("POST", `/api/v1/attendance/sessions/${encodeURIComponent(id)}/check-in`, {}); },
    attendanceAddSlot(routineId, p) { return write("POST", `/api/v1/attendance/routines/${encodeURIComponent(routineId)}/slots`, p); },
    attendanceRequestLeave(p) { return write("POST", "/api/v1/attendance/leave", p); },
    attendanceCancelLeave(id) { return write("POST", `/api/v1/attendance/leave/${encodeURIComponent(id)}/cancel`, {}); },
    admissionCycles() { return request("GET", "/api/v1/admission/cycles").then((d) => expectField(d, "cycles")); },
    admissionCreateCycle(p) { return write("POST", "/api/v1/admission/cycles", p); },
    admissionOpenCycle(id) { return write("POST", `/api/v1/admission/cycles/${encodeURIComponent(id)}/open`, {}); },
    admissionCloseCycle(id) { return write("POST", `/api/v1/admission/cycles/${encodeURIComponent(id)}/close`, {}); },
    admissionApply(cycleId, p) { return write("POST", `/api/v1/admission/cycles/${encodeURIComponent(cycleId)}/applications`, p); },
    booksCatalog() { return request("GET", "/api/v1/books?limit=50&offset=0").then((d) => expectField(d, "books")); },
    booksLibrary() { return request("GET", "/api/v1/books/library").then((d) => expectField(d, "library")); },
    booksContinue() { return request("GET", "/api/v1/books/continue-reading?limit=20").then(expectItems); },
    booksBookmarks() { return request("GET", "/api/v1/books/bookmarks").then((d) => expectField(d, "bookmarks")); },
    booksEntitlements() { return request("GET", "/api/v1/books/my-entitlements").then((d) => expectField(d, "entitlements")); },
    booksSave(id) { return write("POST", `/api/v1/books/${encodeURIComponent(id)}/library`, {}); },
    booksRemoveLibrary(id) { return write("DELETE", `/api/v1/books/${encodeURIComponent(id)}/library`, {}); },
    booksRemoveBookmark(id) { return write("DELETE", `/api/v1/books/bookmarks/${encodeURIComponent(id)}`, {}); },
    booksCreate(p) { return write("POST", "/api/v1/books", p); },
    coursesCatalog() { return request("GET", "/api/v1/courses").then((d) => expectField(d, "courses")); },
    coursesMine() { return request("GET", "/api/v1/courses/mine").then((d) => expectField(d, "courses")); },
    coursesMyEnrolments() { return request("GET", "/api/v1/courses/my-enrolments").then((d) => expectField(d, "enrolments")); },
    coursesCreate(p) { return write("POST", "/api/v1/courses", p); },
    coursesAddLesson(courseId, p) { return write("POST", `/api/v1/courses/${encodeURIComponent(courseId)}/lessons`, p); },
    coursesPublishLesson(lessonId) { return write("POST", `/api/v1/courses/lessons/${encodeURIComponent(lessonId)}/publish`, {}); },
    coursesPublish(id) { return write("POST", `/api/v1/courses/${encodeURIComponent(id)}/publish`, {}); },
    coursesArchive(id) { return write("POST", `/api/v1/courses/${encodeURIComponent(id)}/archive`, {}); },
    coursesEnrol(id) { return write("POST", `/api/v1/courses/${encodeURIComponent(id)}/enrol`, {}); },
    coursesCancelEnrolment(id) { return write("POST", `/api/v1/courses/enrolments/${encodeURIComponent(id)}/cancel`, {}); },
    /** Public certificate check; a code the server does not know is
     * its own answer (valid:false or an error), never guessed here. */
    coursesVerifyCertificate(code) {
      return request("POST", "/api/v1/courses/certificates/verify", { body: { code } });
    },
    languageEnrollments() { return request("GET", "/api/v1/language/enrollments").then((d) => expectField(d, "enrollments")); },
    languageVocab() { return request("GET", "/api/v1/language/vocab?limit=50&offset=0").then(expectItems); },
    languageFrames() { return request("GET", "/api/v1/language/frames?limit=50&offset=0").then(expectItems); },
    languageDue(languageCode) {
      return request("GET", `/api/v1/language/cards/due?languageCode=${encodeURIComponent(languageCode)}&limit=50`).then(expectItems);
    },
    languageProgress(languageCode) {
      return request("GET", `/api/v1/language/progress?languageCode=${encodeURIComponent(languageCode)}`);
    },
    languageEnroll(p) { return write("POST", "/api/v1/language/enrollments", p); },
    languageCreateVocab(p) { return write("POST", "/api/v1/language/vocab", p); },
    languageAddCard(vocabId) { return write("POST", "/api/v1/language/cards", { vocabId }); },
    languageReviewCard(cardId, grade, clientAttemptId) {
      return write("POST", `/api/v1/language/cards/${encodeURIComponent(cardId)}/review`, { grade, clientAttemptId });
    },
    aiStatus() { return request("GET", "/api/v1/ai/status"); },
    aiUsage() { return request("GET", "/api/v1/ai/usage"); },
    aiTutor(p) { return write("POST", "/api/v1/ai/tutor", p); },
    adsAdvertisers() { return request("GET", "/api/v1/ads/advertisers").then((d) => expectField(d, "advertisers")); },
    adsCampaigns(advertiserId) {
      return request("GET", `/api/v1/ads/advertisers/${encodeURIComponent(advertiserId)}/campaigns`)
        .then((d) => expectField(d, "campaigns"));
    },
    adsCreateAdvertiser(p) { return write("POST", "/api/v1/ads/advertisers", p); },
    adsCreateCampaign(advertiserId, p) {
      return write("POST", `/api/v1/ads/advertisers/${encodeURIComponent(advertiserId)}/campaigns`, p);
    },
    adsCreateAd(campaignId, p) { return write("POST", `/api/v1/ads/campaigns/${encodeURIComponent(campaignId)}/ads`, p); },
    adsCampaignAction(id, action) {
      return write("POST", `/api/v1/ads/campaigns/${encodeURIComponent(id)}/${action}`, {});
    },
    automationCatalogue() { return request("GET", "/api/v1/automation/catalogue"); },
    automationWorkflows() { return request("GET", "/api/v1/automation/workflows").then((d) => expectField(d, "workflows")); },
    automationRuns() { return request("GET", "/api/v1/automation/runs").then((d) => expectField(d, "runs")); },
    automationTemplates() { return request("GET", "/api/v1/automation/templates").then((d) => expectField(d, "templates")); },
    automationStats() { return request("GET", "/api/v1/automation/stats"); },
    automationCreateWorkflow(definition) { return write("POST", "/api/v1/automation/workflows", { definition }); },
    automationSetStatus(id, status) {
      return write("POST", `/api/v1/automation/workflows/${encodeURIComponent(id)}/status`, { status });
    },
    automationRun(id, idempotencyKey) {
      return write("POST", `/api/v1/automation/workflows/${encodeURIComponent(id)}/runs`, { payload: {}, idempotencyKey });
    },
    automationCancelRun(id) { return write("POST", `/api/v1/automation/runs/${encodeURIComponent(id)}/cancel`, {}); },
    automationInstallTemplate(id) {
      return write("POST", `/api/v1/automation/templates/${encodeURIComponent(id)}/install`, {});
    },
    analyticsSummary() { return request("GET", "/api/v1/analytics/summary"); },
    analyticsCount() { return request("GET", "/api/v1/analytics/count"); },
    analyticsTimeseries() { return request("GET", "/api/v1/analytics/timeseries?bucket=day"); },
    analyticsIngest(p, idempotencyKey) { return write("POST", "/api/v1/analytics/events", { ...p, idempotencyKey }); },
    analyticsOptOut(identity) { return write("POST", "/api/v1/analytics/privacy/opt-out", { identity }); },
    domainsSlug() { return request("GET", "/api/v1/domains/slug"); },
    domainsCustom() { return request("GET", "/api/v1/domains/custom").then((d) => expectField(d, "domains")); },
    domainsCheckSlug(slug) { return request("GET", `/api/v1/domains/slug/check?slug=${encodeURIComponent(slug)}`); },
    domainsClaimSlug(slug) { return write("POST", "/api/v1/domains/slug", { slug }); },
    domainsAddCustom(domain) { return write("POST", "/api/v1/domains/custom", { domain }); },
    domainsVerify(domain) { return write("POST", `/api/v1/domains/custom/${encodeURIComponent(domain)}/verify`, {}); },
    domainsReissue(domain) { return write("POST", `/api/v1/domains/custom/${encodeURIComponent(domain)}/reissue`, {}); },
    domainsRemove(domain) { return write("DELETE", `/api/v1/domains/custom/${encodeURIComponent(domain)}`, {}); },
    filesList() { return request("GET", "/api/v1/files?limit=50").then((d) => expectField(d, "files")); },
    filesQuota() { return request("GET", "/api/v1/files/quota"); },
    filesScanState() { return request("GET", "/api/v1/files/scan-state"); },
    /** Starts a context-bound upload session (steps 81-85): the
     * server requires `context` (attachment/document/profile_photo/
     * course_material/media) and answers 422 without it, so it is
     * forwarded explicitly from the form values, never omitted. */
    filesInitiateUpload(p, idempotencyKey) {
      return write("POST", "/api/v1/files/uploads",
        { ...p, context: p?.context, idempotencyKey });
    },
    filesAbort(id) { return write("POST", `/api/v1/files/${encodeURIComponent(id)}/abort`, {}); },
    filesDelete(id) { return write("DELETE", `/api/v1/files/${encodeURIComponent(id)}`, {}); },
    auditEntries() { return request("GET", "/api/v1/audit/entries?limit=50&order=desc"); },
    auditHead() { return request("GET", "/api/v1/audit/head"); },
    auditVerify() { return request("GET", "/api/v1/audit/verify"); },
    auditExport(p) { return write("POST", "/api/v1/audit/export", { format: "json", ...p }); },
    miniappsStore() { return request("GET", "/api/v1/miniapps/store").then((d) => expectField(d, "apps")); },
    miniappsScopes() { return request("GET", "/api/v1/miniapps/scopes").then((d) => expectField(d, "scopes")); },
    miniappsMyApps() { return request("GET", "/api/v1/miniapps/my/apps").then((d) => expectField(d, "apps")); },
    miniappsInstalls() { return request("GET", "/api/v1/miniapps/installs"); },
    miniappsInstall(slug) {
      return write("POST", `/api/v1/miniapps/installs/${encodeURIComponent(slug)}`, { grantedOptionalScopes: [] });
    },
    miniappsUninstall(slug) { return write("DELETE", `/api/v1/miniapps/installs/${encodeURIComponent(slug)}`, {}); },
    miniappsCreate(p) { return write("POST", "/api/v1/miniapps/apps", p); },
    ssoClients() { return request("GET", "/api/v1/sso/clients").then((d) => expectField(d, "clients")); },
    ssoConsents() { return request("GET", "/api/v1/sso/consents").then((d) => expectField(d, "consents")); },
    /** The raw client secret is in this one answer only. */
    ssoRegisterClient(p) { return write("POST", "/api/v1/sso/clients", p); },
    ssoRotateSecret(id) { return write("POST", `/api/v1/sso/clients/${encodeURIComponent(id)}/rotate-secret`, {}); },
    ssoDisableClient(id) { return write("POST", `/api/v1/sso/clients/${encodeURIComponent(id)}/disable`, {}); },
    ssoEnableClient(id) { return write("POST", `/api/v1/sso/clients/${encodeURIComponent(id)}/enable`, {}); },
    ssoRevokeConsent(clientId) { return write("DELETE", `/api/v1/sso/consents/${encodeURIComponent(clientId)}`, {}); },
    billingPrices() { return request("GET", "/api/v1/billing/prices?limit=50").then(expectItems); },
    billingInvoices() { return request("GET", "/api/v1/billing/invoices?limit=50").then(expectItems); },
    billingCreatePrice(p) { return write("POST", "/api/v1/billing/prices", p); },
    billingSubscribe(priceId, idempotencyKey) {
      return write("POST", "/api/v1/billing/subscriptions", { priceId, idempotencyKey });
    },
    billingCheckout(priceId, idempotencyKey) {
      return write("POST", "/api/v1/billing/checkout-sessions", { priceId, idempotencyKey });
    },
    billingCancelSubscription(id) {
      return write("POST", `/api/v1/billing/subscriptions/${encodeURIComponent(id)}/cancel`, { atPeriodEnd: true });
    },
    paymentsProviders() { return request("GET", "/api/v1/payments/providers").then((d) => expectField(d, "providers")); },
    paymentsList() { return request("GET", "/api/v1/payments").then((d) => expectField(d, "payments")); },
    paymentsRefunds(id) {
      return request("GET", `/api/v1/payments/${encodeURIComponent(id)}/refunds`).then((d) => expectField(d, "refunds"));
    },
    paymentsCreate(p, idempotencyKey) { return write("POST", "/api/v1/payments", { ...p, idempotencyKey }); },
    earningListings() { return request("GET", "/api/v1/earning/listings?page=1&pageSize=50").then(expectItems); },
    earningMyListings() { return request("GET", "/api/v1/earning/my/listings?page=1&pageSize=50").then(expectItems); },
    earningMyOrders() { return request("GET", "/api/v1/earning/my/orders?page=1&pageSize=50").then(expectItems); },
    earningBalance() { return request("GET", "/api/v1/earning/my/balance?currency=BDT"); },
    earningLedger() { return request("GET", "/api/v1/earning/my/ledger?page=1&pageSize=50").then(expectItems); },
    earningPayouts() { return request("GET", "/api/v1/earning/my/payouts?page=1&pageSize=50").then(expectItems); },
    earningAffiliate() { return request("GET", "/api/v1/earning/my/affiliate"); },
    earningCreateListing(p) { return write("POST", "/api/v1/earning/listings", p); },
    earningSubmitListing(id) { return write("POST", `/api/v1/earning/listings/${encodeURIComponent(id)}/submit`, {}); },
    earningArchiveListing(id) { return write("POST", `/api/v1/earning/listings/${encodeURIComponent(id)}/archive`, {}); },
    earningOrder(listingId, idempotencyKey) {
      return write("POST", "/api/v1/earning/orders", { listingId, idempotencyKey });
    },
    earningCancelOrder(id) { return write("POST", `/api/v1/earning/orders/${encodeURIComponent(id)}/cancel`, {}); },
    earningConfirmReceipt(id) { return write("POST", `/api/v1/earning/orders/${encodeURIComponent(id)}/confirm-receipt`, {}); },
    earningRequestPayout(p) { return write("POST", "/api/v1/earning/my/payouts", p); },
    earningRegisterAffiliate(code) {
      return write("POST", "/api/v1/earning/affiliate/register", code ? { code } : {});
    },
    /** Own effective permissions; scope "platform" is how the wallet
     * page knows whether ops verify/reject controls may be offered
     * (platform.wallet.operate). The server still gates every write. */
    rbacEffective(scope) {
      const query = scope === "platform" ? "?scope=platform" : "";
      return request("GET", `/api/v1/rbac/me/effective${query}`);
    },
    rbacMatrix() { return request("GET", "/api/v1/rbac/matrix"); },
    rbacAssignments() { return request("GET", "/api/v1/rbac/assignments").then((d) => expectField(d, "assignments")); },
    rbacCustomRoles() { return request("GET", "/api/v1/rbac/custom-roles").then((d) => expectField(d, "customRoles")); },
    rbacCheck(permission) { return write("POST", "/api/v1/rbac/check", { permission }); },
    /** Steps 96-100: GET /api/v1/balance/wallets/:walletId — balance
     * recomputed from the ledger (total/held/usable/points separate).
     * No wallet-list endpoint exists; the id comes from the user or
     * the wallet page's stored id, never guessed. */
    balanceWallet(walletId) {
      return request("GET", `/api/v1/balance/wallets/${encodeURIComponent(walletId)}`);
    },
    rbacCreateCustomRole(p) { return write("POST", "/api/v1/rbac/custom-roles", p); },
    rbacDeleteCustomRole(code) { return write("DELETE", `/api/v1/rbac/custom-roles/${encodeURIComponent(code)}`, {}); },
    rbacAssign(p) { return write("POST", "/api/v1/rbac/assignments", p); },
    rbacRevokeAssignment(id) { return write("DELETE", `/api/v1/rbac/assignments/${encodeURIComponent(id)}`, {}); },
    /* ---- Wave 22: MFA / step-up / backup codes (SEC-30 / SEC-03) ----
     * The enroll secret and fresh backup codes are in those one
     * answers only; the caller keeps them in memory, never storage.
     * Step-up sends exactly one proof; the server stamps the session
     * and money routes read that stamp, never a client claim. */
    mfaStatus() {
      return request("GET", "/api/v1/auth/mfa");
    },
    mfaEnroll(password) {
      return write("POST", "/api/v1/auth/mfa/enroll", { password });
    },
    mfaConfirm(code) {
      return write("POST", "/api/v1/auth/mfa/confirm", { code });
    },
    mfaDisable(password, code) {
      return write("POST", "/api/v1/auth/mfa/disable",
        code ? { password, code } : { password });
    },
    stepUp(proof) {
      return write("POST", "/api/v1/auth/step-up", proof);
    },
    /* ---- Steps 16-20: passkeys (WebAuthn, design §7.3/§7.5) ----
     * Six routes. Register/list/revoke are cookie writes (CSRF via
     * write()); the two login routes are public like password login.
     * An unconfigured server answers every one 503 MODULE_DISABLED
     * reason not_configured — that error passes through verbatim so
     * the screen can say so honestly. Register/revoke answer 401
     * MFA_REQUIRED when the step-up stamp is stale. Options answers
     * are shape-checked before any ceremony starts; a malformed
     * answer is a bad_response, never handed to the authenticator. */
    async passkeys() {
      const data = await request("GET", "/api/v1/auth/passkeys");
      if (!data || !Array.isArray(data.passkeys)) {
        throw new ApiError({ kind: "bad_response", status: 200 });
      }
      return data.passkeys.map(normalizePasskeyView);
    },
    async passkeyRegisterOptions() {
      const data = await write("POST", "/api/v1/auth/passkey/register/options", {});
      // Shape + size bounds here (bad_response); the ceremony
      // values themselves are pinned in passkey.js before the
      // device is called. Challenge/user handle are 16-64 bytes,
      // i.e. 22-86 base64url characters — a 1-byte or megabyte
      // challenge never reaches the conversion, let alone device.
      if (!data || !isBoundedBase64Url(data.challenge, 22, 86)
          || !isBareHostname(data.rp?.id)
          || !isBoundedBase64Url(data.user?.id, 22, 86)
          || !Array.isArray(data.pubKeyCredParams)
          || data.pubKeyCredParams.length === 0
          || data.pubKeyCredParams.length > 2) {
        throw new ApiError({ kind: "bad_response", status: 200 });
      }
      return data;
    },
    async passkeyRegisterVerify(credential, label) {
      const data = await write("POST", "/api/v1/auth/passkey/register/verify",
        { credential, label: typeof label === "string" ? label : "" });
      return normalizePasskeyView(data?.passkey);
    },
    async passkeyLoginOptions() {
      const data = await request("POST", "/api/v1/auth/passkey/login/options",
        { body: {} });
      if (!data || !isBoundedBase64Url(data.challenge, 22, 86)
          || !isBareHostname(data.rpId)) {
        throw new ApiError({ kind: "bad_response", status: 200 });
      }
      return data;
    },
    /** Success answers like password login and sets the session
     * cookie; the body never contains the token. A passkey login
     * never needs a second MFA step (design §2.4), so an
     * mfaRequired answer is a bad_response, never "signed in". */
    async passkeyLoginVerify({ credential, deviceLabel, rememberMe } = {}) {
      const data = await request("POST", "/api/v1/auth/passkey/login/verify", {
        body: { credential, rememberMe: rememberMe === true,
          deviceLabel: coarseDeviceLabel(deviceLabel) },
      });
      // Only an explicit mfaRequired === false is a passkey login
      // success: "true", 1, or a missing field is a bad_response,
      // never "signed in". The answer is whitelisted like the
      // passkey view, so a token/credentialId a server might add
      // never reaches the caller, storage, or the page.
      if (!data || typeof data !== "object" || data.mfaRequired !== false
          || typeof data.accountId !== "string" || !data.accountId) {
        throw new ApiError({ kind: "bad_response", status: 200 });
      }
      csrfToken = readCsrfCookie(readCookie());
      return {
        mfaRequired: false,
        accountId: data.accountId,
        emailVerified: typeof data.emailVerified === "boolean"
          ? data.emailVerified : null,
        expiresAt: typeof data.expiresAt === "string" && data.expiresAt
          ? data.expiresAt : null,
      };
    },
    async passkeyRevoke(passkeyId) {
      const data = await write("DELETE",
        `/api/v1/auth/passkeys/${encodeURIComponent(passkeyId)}`, {});
      if (!data || data.revoked !== true) {
        throw new ApiError({ kind: "bad_response", status: 200 });
      }
      return { revoked: true };
    },
    /** SEC-35: with MFA active the server also requires one factor
     * (totpCode or backupCode) beside the password; without MFA the
     * password alone suffices. Exactly one factor is sent. */
    issueBackupCodes(password, factor = {}) {
      return write("POST", "/api/v1/auth/backup-codes", {
        password,
        ...(factor.totpCode ? { totpCode: factor.totpCode } : {}),
        ...(factor.backupCode ? { backupCode: factor.backupCode } : {}),
      }).then((d) => expectField(d, "codes"));
    },
    /** POST /api/v1/auth/recovery/consume — resets password, revokes all
     * sessions, clears the session cookie. */
    consumeRecovery({ token, newPassword }) {
      return request("POST", "/api/v1/auth/recovery/consume", { body: { token, newPassword } });
    },
  };
}

/* ---- Client-side validation, mirroring identity/validation.ts so users
 * get field errors before a round trip. The server re-validates everything;
 * these rules never replace it. Each validator returns { values, errors }
 * where errors maps field -> i18n key, and values is the exact payload
 * shape the API expects (passwords included only for the request itself). */

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const HANDLE_PATTERN = /^[a-z][a-z0-9_]{2,29}$/;
const PHONE_PATTERN = /^\+[1-9]\d{7,14}$/;
const WEAK_PASSWORDS = new Set(["password123", "1234567890", "qwerty1234", "iloveyou12", "bangladesh1"]);

function checkEmail(raw, errors) {
  const email = String(raw ?? "").trim().toLowerCase();
  if (email.length > 254 || !EMAIL_PATTERN.test(email)) errors.email = "err.email";
  return email;
}
function checkPassword(raw, errors, field = "password") {
  const password = typeof raw === "string" ? raw : "";
  if (password.length < 10 || password.length > 128) errors[field] = "err.password";
  else if (WEAK_PASSWORDS.has(password.toLowerCase()) || /^(.)\1+$/.test(password)) errors[field] = "err.passwordWeak";
  return password;
}

export function validateLogin(input = {}) {
  const errors = {};
  const email = checkEmail(input.email, errors);
  const password = typeof input.password === "string" ? input.password : "";
  // Login only requires a present password within the registration
  // ceiling; strength rules belong to register/reset so existing
  // passwords are never judged at sign-in. Over-long input is a field
  // error here and never reaches the server's password hashing.
  if (password.length === 0) errors.password = "err.passwordRequired";
  else if (password.length > 128) errors.password = "err.passwordTooLong";
  // Strictly boolean out: the checkbox's "on" (or an already-boolean
  // true) is the only way to ask to be remembered; every other value —
  // absent, "true", 1, anything — means not remembered.
  const rememberMe = input.rememberMe === true || input.rememberMe === "on";
  return { values: { email, password, rememberMe }, errors };
}

/** Second login step (SEC-35): exactly one factor leaves the client,
 * chosen by the method picker — the server refuses more than one.
 * Values carry only the chosen factor; the challenge token is added
 * by main.js from memory, never from a form field. */
export function validateMfaChallenge(input = {}) {
  const method = input.method === "backup_code" ? "backup_code" : "totp";
  if (method === "totp") {
    const totpCode = String(input.totpCode ?? "").trim();
    return /^\d{6}$/.test(totpCode)
      ? { values: { totpCode }, errors: {} }
      : { values: {}, errors: { totpCode: "auth.mfa.invalidCode" } };
  }
  const backupCode = String(input.backupCode ?? "").trim();
  return backupCode
    ? { values: { backupCode }, errors: {} }
    : { values: {}, errors: { backupCode: "auth.mfa.invalidCode" } };
}

export function validateRegister(input = {}, now = new Date()) {
  const errors = {};
  const email = checkEmail(input.email, errors);
  const displayName = String(input.displayName ?? "").trim();
  if (!displayName || displayName.length > 80) errors.displayName = "err.displayName";
  const handle = String(input.handle ?? "").trim().toLowerCase();
  if (!HANDLE_PATTERN.test(handle)) errors.handle = "err.handle";
  const phoneRaw = String(input.phone ?? "").replace(/[\s()-]/g, "");
  let phone;
  if (phoneRaw !== "") {
    if (!PHONE_PATTERN.test(phoneRaw)) errors.phone = "err.phone";
    else phone = phoneRaw;
  }
  const password = checkPassword(input.password, errors);
  const dateOfBirth = String(input.dateOfBirth ?? "").trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dateOfBirth) || Number.isNaN(Date.parse(`${dateOfBirth}T00:00:00Z`))) {
    errors.dateOfBirth = "err.dob";
  } else {
    const dob = new Date(`${dateOfBirth}T00:00:00Z`);
    if (dob.toISOString().slice(0, 10) !== dateOfBirth) {
      errors.dateOfBirth = "err.dob";
    } else {
      let age = now.getUTCFullYear() - dob.getUTCFullYear();
      const m = now.getUTCMonth() - dob.getUTCMonth();
      if (m < 0 || (m === 0 && now.getUTCDate() < dob.getUTCDate())) age--;
      if (age < 18 || age > 60) errors.dateOfBirth = "err.age";
    }
  }
  const values = { email, displayName, handle, password, dateOfBirth, locale: normalizeLocale(input.locale) };
  if (phone !== undefined) values.phone = phone;
  return { values, errors };
}

export function validateRecovery(input = {}) {
  const errors = {};
  const email = checkEmail(input.email, errors);
  return { values: { email }, errors };
}

export function validateReset(input = {}) {
  const errors = {};
  const token = String(input.token ?? "").trim();
  if (!token) errors.token = "err.token";
  const newPassword = checkPassword(input.newPassword, errors, "newPassword");
  return { values: { token, newPassword }, errors };
}

/** Map a server error's details.field (identity VALIDATION_ERROR etc.)
 * onto a form field when it names one we render, so the message lands
 * next to the input instead of only in the summary. */
export const FORM_FIELDS = Object.freeze([
  "email", "password", "newPassword", "displayName", "handle", "phone", "dateOfBirth", "token", "termsAccepted",
]);
export function serverFieldError(err) {
  const field = err instanceof ApiError ? err.details?.field : undefined;
  return typeof field === "string" && FORM_FIELDS.includes(field) ? field : null;
}
