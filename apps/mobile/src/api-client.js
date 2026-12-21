/** API client for the MAIN backend (apps/api) — mobile edition.
 *
 * Pure and injectable (fetchImpl) so it is unit-testable with a fake
 * fetch and no native runtime. The native shell supplies the platform
 * fetch; this file imports nothing platform-specific.
 *
 * Contract (apps/api/src/server + identity module), same as web:
 *  - Envelope: success { data, requestId }, error
 *    { error: { code, message: { en, bn }, details? }, requestId }.
 *  - Session is an httpOnly cookie set by the server (__Host-session).
 *    The server is cookie-session ONLY: a presented Authorization
 *    header without the session cookie is 401 (server README/session.js),
 *    so this client never invents a bearer-token flow, never sends an
 *    Authorization header, and never sees or stores a session token.
 *    The platform networking stack's cookie jar stores/sends the
 *    httpOnly cookies because every request keeps
 *    credentials: "include" — the shell must use a fetch whose cookie
 *    jar persists across app restarts, or login will not survive one.
 *  - Cookie-authenticated writes need the session-bound CSRF token in
 *    the x-csrf-token header. On mobile there is no document.cookie,
 *    so the token comes only from GET /api/v1/auth/csrf (body) and is
 *    cached in memory only — never in device storage.
 *  - The API base must resolve via config.resolveApiBase (absolute,
 *    https in production). request() accepts only relative /api/ or
 *    /health/ paths, so no caller or deep link can point credentials
 *    at another origin.
 *  - Until identity is wired server-side these honestly answer
 *    401 UNAUTHENTICATED / 501 AUTH_NOT_CONFIGURED; the UI shows that
 *    server message verbatim instead of pretending success.
 */
import { resolveApiBase } from "./config.js";
import { normalizeLocale, t } from "./i18n.js";


/** Fresh tenant-creation idempotency key (server accepts 16-128 chars
 * of [A-Za-z0-9_-]). Crypto-random where available; the fallback still
 * carries enough entropy for a client-side dedupe key, never a secret. */
function newTenantIdempotencyKey() {
  if (globalThis.crypto?.randomUUID) return globalThis.crypto.randomUUID();
  const rand = Math.random().toString(36).slice(2)
    + Math.random().toString(36).slice(2);
  return `mobile-tenant-${Date.now()}-${rand}`;
}

export const CSRF_HEADER = "x-csrf-token";
export const DEFAULT_TIMEOUT_MS = 15000;
export const DEVICE_LABEL = "mobile";
/** SEC-35 second-factor completion endpoint (identity service
 * completeMfaLogin): POST { challengeToken, totpCode|backupCode }. */
export const LOGIN_MFA_CHALLENGE_PATH = "/api/v1/auth/login/mfa";
/** Tenant member roles (tenant types.ts TenantRole) and invite
 * statuses (TenantInviteStatus) — the only values this client will
 * render; anything else from the server is a bad_response. */
export const TENANT_ROLES = Object.freeze(
  ["owner", "admin", "manager", "member", "viewer"]);
export const TENANT_INVITE_STATUSES = Object.freeze(
  ["pending", "accepted", "declined", "revoked"]);

/** A failure the UI can render honestly in either locale. `kind`
 * separates a real server answer (http, with code + bn/en messages)
 * from transport failures the server never saw
 * (network / timeout / bad_response) and from local config refusal. */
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
 * wording never reveals whether an account exists. Rate limiting is
 * recognised by status as well as by code. */
export function loginErrorKey(err) {
  if (!(err instanceof ApiError) || err.kind !== "http") return null;
  if (err.status === 429 || err.code === "RATE_LIMITED") return "err.rateLimited";
  if (err.code === "AUTH_INVALID") return "err.authInvalid";
  if (err.code === "LOGIN_LOCKED") return "err.loginLocked";
  if (err.code === "ACCOUNT_CLOSED") return "err.accountClosed";
  return null;
}

/** Localized, honest text for an ApiError: a known login code gets the
 * client's own bn/en wording; any other server answer is shown in the
 * server's own bn/en message; transport/config failures claim nothing
 * about the server. */
export function errorText(locale, err) {
  const loc = normalizeLocale(locale);
  if (err instanceof ApiError) {
    if (err.kind === "config") return t(loc, err.code ?? "config.apiBaseInvalid");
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

/** Discriminate a POST /auth/login answer (SEC-35, identity
 * LoginOutcome). Exactly two honest outcomes exist:
 *  - { kind: "session", accountId, emailVerified, expiresAt } — the
 *    server set the session cookie; only literal true is verified.
 *  - { kind: "mfa_challenge", challengeToken, methods, expiresAt } —
 *    mfaRequired:true, password matched but an enrolled second
 *    factor is still owed; NO session exists yet and nothing here
 *    may be read as signed in. The challengeToken authenticates
 *    nothing else, expires in minutes and is spent once; it lives
 *    in memory only and is never rendered or persisted.
 * Picked fields only, so a password or code can never ride along.
 * Anything else is a bad_response, never a guessed session. */
export function parseLoginResult(data) {
  if (!data || typeof data !== "object") {
    throw new ApiError({ kind: "bad_response", status: 200 });
  }
  if (data.mfaRequired === true) {
    if (typeof data.challengeToken !== "string" || !data.challengeToken) {
      throw new ApiError({ kind: "bad_response", status: 200 });
    }
    const methods = (Array.isArray(data.methods) ? data.methods : [])
      .filter((m) => m === "totp" || m === "backup_code");
    return { kind: "mfa_challenge", challengeToken: data.challengeToken,
      methods: methods.length ? methods : ["totp", "backup_code"],
      expiresAt: typeof data.challengeExpiresAt === "string"
        ? data.challengeExpiresAt : null };
  }
  if (typeof data.accountId === "string" && data.accountId) {
    return { kind: "session", accountId: data.accountId,
      emailVerified: data.emailVerified === true,
      expiresAt: typeof data.expiresAt === "string" ? data.expiresAt : null };
  }
  throw new ApiError({ kind: "bad_response", status: 200 });
}

/** A terms version as the registry issues it: short, no whitespace
 * or control characters. Anything else is a broken answer, never
 * a version consent may be recorded against. */
export function isTermsVersion(v) {
  return typeof v === "string" && v.trim() === v
    && v.length > 0 && v.length <= 64 && ![...v].some((c) => c.charCodeAt(0) <= 0x20 || c.charCodeAt(0) === 0x7f);
}

/** Consent kinds (identity types.ts TermsConsentKind, SEC-36):
 * "placeholder-consent" is consent to a version with NO approved
 * legal text yet; "terms-consent" is consent to published terms.
 * The server sends the kind verbatim on every terms answer — this
 * client never derives or relabels it. */
export const TERMS_CONSENT_KINDS = Object.freeze(
  ["placeholder-consent", "terms-consent"]);

export function isTermsConsentKind(v) {
  return TERMS_CONSENT_KINDS.includes(v);
}

/** The server's own pairing: placeholder:true is always
 * placeholder-consent, placeholder:false always terms-consent.
 * A contradictory pair is a broken answer, never rendered. */
export function termsConsentKindMatches(placeholder, consentKind) {
  return typeof placeholder === "boolean"
    && consentKind === (placeholder
      ? "placeholder-consent" : "terms-consent");
}

function assertRelativeApiPath(path) {
  if (typeof path !== "string"
      || !(path.startsWith("/api/") || path.startsWith("/health/"))
      || path.includes("\\") || path.includes("://")) {
    throw new ApiError({ kind: "config", code: "config.apiBaseInvalid" });
  }
}

/**
 * Create a client. `base` is validated by resolveApiBase; an invalid
 * base does not throw at construction (the shell must still render an
 * honest config-error screen) — every request then refuses locally
 * with kind "config" and no network call is made.
 */
export function createMobileApiClient({ base = "", dev = false, fetchImpl = null, timeoutMs = DEFAULT_TIMEOUT_MS } = {}) {
  const resolved = resolveApiBase(base, { dev });
  const apiBase = resolved.ok ? resolved.base : null;
  const configError = resolved.ok ? null : resolved.error;
  const doFetch = fetchImpl ?? ((...args) => globalThis.fetch(...args));
  let csrfToken = null; // memory only; bound to the session server-side

  async function request(method, path, { body = undefined, csrf = false, envelope = true, allowStatuses = [] } = {}) {
    assertRelativeApiPath(path);
    if (apiBase === null) throw new ApiError({ kind: "config", code: configError });
    const headers = { accept: "application/json" };
    if (body !== undefined) headers["content-type"] = "application/json";
    if (csrf && csrfToken) headers[CSRF_HEADER] = csrfToken;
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
    // Wave 28: /health/ready answers 503 with a real { ready:false,
    // checks } body when a gate fails — that is an answer to render,
    // not a transport/server error. Only allowlisted statuses with a
    // data object take this path; every other non-2xx stays an error.
    if (!res.ok && allowStatuses.includes(res.status)
        && payload !== null && typeof payload === "object"
        && payload.data !== null && typeof payload.data === "object") {
      return payload.data;
    }
    if (res.ok) {
      if (!envelope) {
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

  /** Fetch (and cache in memory) the CSRF token for cookie writes. */
  async function refreshCsrf() {
    const data = await request("GET", "/api/v1/auth/csrf");
    csrfToken = typeof data?.csrfToken === "string" && data.csrfToken ? data.csrfToken : null;
    return csrfToken;
  }

  /** Cookie-authenticated write: fetch the CSRF token first when not
   * cached, retry exactly once with a fresh token on CSRF_FORBIDDEN
   * (stale token after re-login). Otherwise the server's answer is
   * shown as-is. */
  async function write(method, path, body) {
    if (!csrfToken) {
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

  /** A list answer must carry an items array; anything else is a
   * bad_response, never rendered as an empty list. */
  function expectItems(data) {
    if (!data || !Array.isArray(data.items)) {
      throw new ApiError({ kind: "bad_response", status: 200 });
    }
    return data;
  }

  function badResponse() {
    throw new ApiError({ kind: "bad_response", status: 200 });
  }
  const isStr = (v) => typeof v === "string" && v.length > 0;
  const TENANT_STATUSES = ["draft", "pending_review", "active", "suspended", "closed"];

  /** TenantView shape (tenant service view()): picked fields only.
   * A malformed tenant is bad_response, never rendered half-true. */
  function expectTenant(data, { withRole = false } = {}) {
    if (!data || typeof data !== "object"
        || !isStr(data.id) || !isStr(data.slug) || !isStr(data.kind)
        || !TENANT_STATUSES.includes(data.status)
        || !data.settings || typeof data.settings !== "object"
        || typeof data.settings.displayName !== "string"
        || !Number.isInteger(data.memberCount) || data.memberCount < 0
        || !Number.isInteger(data.maxMembers) || data.maxMembers < 0
        || (withRole && !TENANT_ROLES.includes(data.role))) badResponse();
    const tenant = {
      id: data.id, slug: data.slug, kind: data.kind, status: data.status,
      displayName: data.settings.displayName,
      locale: typeof data.settings.locale === "string" ? data.settings.locale : null,
      timezone: typeof data.settings.timezone === "string" ? data.settings.timezone : null,
      memberCount: data.memberCount, maxMembers: data.maxMembers,
      createdAt: typeof data.createdAt === "string" ? data.createdAt : null,
    };
    if (withRole) tenant.role = data.role;
    return tenant;
  }

  /** Member row (tenant service listMembers): picked fields only.
   * The server sends no display name/handle here — none is invented. */
  function expectMember(data) {
    if (!data || typeof data !== "object"
        || !isStr(data.accountId) || !TENANT_ROLES.includes(data.role)
        || !isStr(data.joinedAt)) badResponse();
    return { accountId: data.accountId, role: data.role, joinedAt: data.joinedAt };
  }

  /** Invite view (tenant service inviteView, SEC-37 shape):
   * picked fields only. An unknown status is bad_response —
   * never rendered pending.
   *  - source "account": the inviter named an accountId they
   *    already knew; the row carries it back.
   *  - source "identifier": invited by email/handle. The row
   *    carries ONLY the identifier the inviter typed (normalized,
   *    "@handle" for handles; null on a pre-SEC-37 row) and never
   *    an accountId — the same shape whether a real account
   *    matched, was already a member, or does not exist (blind
   *    rows included), so the list is not an existence oracle.
   *    An identifier row that nevertheless carries an accountId
   *    is a leaking answer: bad_response, never rendered.
   *  - source absent (pre-SEC-37 server): inferred from the row
   *    itself — accountId named means account, otherwise
   *    identifier with identifier null. Nothing is guessed from
   *    what the inviter typed into a form. */
  function expectInvite(data) {
    if (!data || typeof data !== "object"
        || !isStr(data.id) || !isStr(data.tenantId)
        || !(data.source === undefined
          || data.source === "account" || data.source === "identifier")
        || !(data.accountId === null || data.accountId === undefined
          || isStr(data.accountId))
        || !(data.identifier === null || data.identifier === undefined
          || (isStr(data.identifier) && data.identifier.length <= 255
            && !/[\s\u0000-\u001f\u007f]/.test(data.identifier)))
        || !TENANT_ROLES.includes(data.role)
        || !TENANT_INVITE_STATUSES.includes(data.status)
        || !isStr(data.expiresAt) || !isStr(data.createdAt)) badResponse();
    const source = data.source
      ?? (isStr(data.accountId) ? "account" : "identifier");
    if (source === "account" && !isStr(data.accountId)) badResponse();
    if (source === "identifier" && isStr(data.accountId)) badResponse();
    return { id: data.id, tenantId: data.tenantId, source,
      accountId: source === "account" ? data.accountId : null,
      identifier: source === "identifier"
        ? (data.identifier ?? null) : null,
      anonymized: source === "identifier",
      role: data.role, status: data.status,
      expiresAt: data.expiresAt, createdAt: data.createdAt };
  }

/** Module summary (server health.js /health/modules): the public
   * shape carries COUNTS (loadFailed/noEntry/wired as numbers); a
   * verified ops caller (platform.audit.read) gets the name LISTS.
   * Normalized to counts always + names only when the server sent
   * them (null = withheld, never an invented empty list), with
   * detailLevel saying which shape actually arrived. A missing
   * summary is null (unknown); a malformed one is bad_response. */
  function expectModuleSummary(data) {
    if (data === null || data === undefined) return null;
    const count = (v) => Number.isInteger(v) && v >= 0;
    const names = (v) => Array.isArray(v)
      && v.every((x) => typeof x === "string" && x.length > 0);
    if (!data || typeof data !== "object"
        || !count(data.discovered) || !count(data.loaded)
        || !count(data.notLoaded) || !count(data.wiredRoutes)
        || !(count(data.loadFailed) || names(data.loadFailed))
        || !(count(data.noEntry) || names(data.noEntry))
        || !(count(data.wired) || names(data.wired))) badResponse();
    const part = (v) => Array.isArray(v)
      ? { count: v.length, names: [...v] } : { count: v, names: null };
    const loadFailed = part(data.loadFailed);
    const noEntry = part(data.noEntry);
    const wired = part(data.wired);
    return {
      discovered: data.discovered, loaded: data.loaded,
      notLoaded: data.notLoaded, wiredRoutes: data.wiredRoutes,
      loadFailedCount: loadFailed.count, loadFailedNames: loadFailed.names,
      noEntryCount: noEntry.count, noEntryNames: noEntry.names,
      wiredCount: wired.count, wiredNames: wired.names,
      detailLevel: [loadFailed, noEntry, wired].some((x) => x.names !== null)
        ? "ops" : "public",
    };
  }

  /** One readiness check detail value, sanitized for display:
   * scalars and string lists only (capped). Nested objects are
   * dropped, never rendered — ops detail must not become a pipe
   * for whatever a future check happens to attach. */
  function sanitizeCheckDetail(check) {
    const detail = {};
    for (const [key, value] of Object.entries(check)) {
      if (key === "ok" || !/^[A-Za-z][A-Za-z0-9_-]{0,63}$/.test(key)) continue;
      if (typeof value === "boolean" || value === null
          || (typeof value === "number" && Number.isFinite(value))) {
        detail[key] = value;
      } else if (typeof value === "string") {
        detail[key] = value.slice(0, 300);
      } else if (Array.isArray(value)
          && value.every((x) => typeof x === "string")) {
        detail[key] = value.slice(0, 200).map((x) => x.slice(0, 128));
      }
    }
    return detail;
  }

  /** Readiness answer (server health.js): { ready, checks } where
   * every check carries a boolean ok. Public callers see ok flags
   * only; a verified ops caller sees the detail behind each gate.
   * ready must agree with the checks — a ready:true beside a
   * failing check (or the reverse) is bad_response, never rendered
   * as ready. detailLevel reports which shape actually arrived. */
  function expectReadiness(data) {
    if (!data || typeof data !== "object"
        || typeof data.ready !== "boolean"
        || !data.checks || typeof data.checks !== "object"
        || Array.isArray(data.checks)
        || Object.keys(data.checks).length === 0) badResponse();
    const checks = [];
    for (const [name, check] of Object.entries(data.checks)) {
      if (!/^[A-Za-z][A-Za-z0-9_-]{0,63}$/.test(name)
          || !check || typeof check !== "object"
          || typeof check.ok !== "boolean") badResponse();
      checks.push({ name, ok: check.ok, detail: sanitizeCheckDetail(check) });
    }
    if (data.ready !== checks.every((c) => c.ok)) badResponse();
    return {
      ready: data.ready,
      checks,
      detailLevel: checks.some((c) => Object.keys(c.detail).length > 0)
        ? "ops" : "public",
    };
  }

  /** My-invite view (tenant service MyTenantInviteView, Wave 26):
   * a pending invite addressed to the caller, with the tenant's
   * slug/name/status named by the server. Status is only ever
   * "pending" here (accepted/declined/revoked/expired rows are
   * excluded server-side); anything else is a bad_response, never
   * rendered as actionable. Picked fields only — no inviter or
   * account detail rides along. */
  function expectMyInvite(data) {
    if (!data || typeof data !== "object"
        || !isStr(data.id) || !isStr(data.tenantId)
        || !isStr(data.tenantSlug) || !isStr(data.tenantName)
        || !TENANT_STATUSES.includes(data.tenantStatus)
        || !TENANT_ROLES.includes(data.role)
        || data.status !== "pending"
        || !isStr(data.expiresAt) || !isStr(data.createdAt)) badResponse();
    return { id: data.id, tenantId: data.tenantId,
      tenantSlug: data.tenantSlug, tenantName: data.tenantName,
      tenantStatus: data.tenantStatus, role: data.role,
      status: data.status, expiresAt: data.expiresAt,
      createdAt: data.createdAt };
  }

  const DESTINATION_STATUSES = ["pending_verification", "verified", "rejected", "disabled"];
  const PAYOUT_STATUSES = ["requested", "settled", "failed", "rejected"];

  /** PayoutDestination shape (wallet types.ts): picked fields only.
   * An unknown status is bad_response — a destination is never
   * rendered verified on a status this client does not know. */
  function expectDestination(data) {
    if (!data || typeof data !== "object"
        || !isStr(data.id) || !isStr(data.destinationRef)
        || !DESTINATION_STATUSES.includes(data.status)
        || !(data.label === null || typeof data.label === "string")
        || !(data.last4 === null || typeof data.last4 === "string")
        || !(data.ownerAccountId === undefined || isStr(data.ownerAccountId))) badResponse();
    return {
      id: data.id, destinationRef: data.destinationRef,
      label: data.label ?? null, last4: data.last4 ?? null,
      status: data.status,
      ownerAccountId: typeof data.ownerAccountId === "string" ? data.ownerAccountId : null,
      verificationRef: typeof data.verificationRef === "string" ? data.verificationRef : null,
      rejectionReason: typeof data.rejectionReason === "string" ? data.rejectionReason : null,
      createdAt: typeof data.createdAt === "string" ? data.createdAt : null,
      updatedAt: typeof data.updatedAt === "string" ? data.updatedAt : null,
    };
  }

  return {
    base: apiBase,
    configError,
    request,
    refreshCsrf,
    /** POST /api/v1/auth/login — either the server sets the session
     * cookie ({ kind:"session", accountId, emailVerified, expiresAt },
     * never a token in the body) or, when MFA is enrolled (SEC-35),
     * it answers an mfa_challenge and NO session exists yet. The
     * password is sent once and never retained here. */
    async login({ email, password, rememberMe }) {
      const data = await request("POST", "/api/v1/auth/login", {
        body: { email, password, rememberMe: rememberMe === true, deviceLabel: DEVICE_LABEL },
      });
      csrfToken = null; // new session/challenge: old token is stale
      return parseLoginResult(data);
    },
    /** Complete an MFA login challenge with exactly one second
     * factor (TOTP or backup code). The code leaves in the request
     * body only; success is the server's session answer, parsed the
     * same way — a second challenge answer is shown, not looped. */
    async completeLoginMfa({ challengeToken, totpCode, backupCode }) {
      const proof = { totpCode, backupCode };
      const fields = ["totpCode", "backupCode"]
        .filter((k) => proof[k] !== undefined);
      if (fields.length !== 1 || typeof proof[fields[0]] !== "string"
          || !proof[fields[0]]
          || typeof challengeToken !== "string" || !challengeToken) {
        throw new ApiError({ kind: "config", code: "err.proofRequired" });
      }
      const data = await request("POST", LOGIN_MFA_CHALLENGE_PATH, {
        body: { challengeToken, [fields[0]]: proof[fields[0]] },
      });
      csrfToken = null;
      return parseLoginResult(data);
    },
    /** POST /api/v1/identity/accounts — 202 { accepted, emailVerified,
     * verificationDelivery } (verified live Wave 20), no session
     * issued; the user logs in next. verificationDelivery (e.g.
     * not_configured) is shown honestly, never as mail sent. */
    register(payload) {
      return request("POST", "/api/v1/identity/accounts", { body: payload });
    },
    verifyEmail({ token }) {
      return request("POST", "/api/v1/auth/verify-email", { body: { token } });
    },
    resendVerification({ email }) {
      return request("POST", "/api/v1/auth/verify-email/resend", { body: { email } });
    },
    /** GET /api/v1/auth/me — 401 signed out, 501 until auth is
     * configured server-side. Both are honest answers. */
    me() {
      return request("GET", "/api/v1/auth/me");
    },
    profile() {
      return request("GET", "/api/v1/identity/profile");
    },
    async logout() {
      try {
        return await write("POST", "/api/v1/auth/logout", {});
      } finally {
        csrfToken = null;
      }
    },
    /** POST /api/v1/auth/recovery — delivery is queued | accepted |
     * not_configured | failed and must be shown honestly. */
    requestRecovery({ email }) {
      return request("POST", "/api/v1/auth/recovery", { body: { email } });
    },
    consumeRecovery({ token, newPassword }) {
      return request("POST", "/api/v1/auth/recovery/consume", { body: { token, newPassword } });
    },
    /** GET /health/modules — follow pagination until the reported
     * total is collected; a short/partial answer is a bad_response,
     * never presented as the whole truth.
     * Returns { records: Map<name, record>, total, summary } where
     * summary is the normalized server summary (Wave 28). */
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
        // Wave 28: keep the server summary (counts publicly, name
        // lists for a verified ops caller) beside the records.
        if (summary === null) summary = expectModuleSummary(payload.summary);
        for (const record of payload.modules) {
          if (record && typeof record.name === "string") records.set(record.name, record);
        }
        if (records.size >= total) return { records, total, summary };
        if (payload.modules.length === 0) break;
      }
      throw new ApiError({ kind: "bad_response", status: 200 });
    },
    /** GET /health/ready (Wave 28, ops summary): 200 when every
     * gate passes, 503 with the same { ready, checks } body when
     * one fails — both are answers, parsed identically. Detail
     * behind each check is ops-only server-side (SEC-19); a public
     * shape is reported as detailLevel "public", never upgraded. */
    async opsReadiness() {
      const data = await request("GET", "/health/ready",
        { envelope: false, allowStatuses: [503] });
      return expectReadiness(data);
    },
    notificationsInbox() {
      return request("GET", "/api/v1/notifications/inbox?limit=50").then(expectItems);
    },
    notificationsMarkRead(notificationId) {
      return write("POST",
        `/api/v1/notifications/inbox/${encodeURIComponent(notificationId)}/read`, {});
    },
    learningCourses() {
      return request("GET", "/api/v1/learning/courses?limit=50&offset=0").then(expectItems);
    },
    learningMyEnrollments() {
      return request("GET", "/api/v1/learning/my-enrollments?limit=50&offset=0").then(expectItems);
    },
    /* ---- Tenants (Wave 22) ----
     * Tenant context lives in the server session: notifications /
     * learning / create bodies NEVER carry a tenantId (the server
     * derives it from the session and ignores spoofed body values).
     * The single exception is POST /tenants/context itself, whose
     * whole contract is "bind this tenant to my session" — the
     * server revalidates membership on every switch. */
    async myTenants() {
      const data = await request("GET", "/api/v1/tenants");
      if (!data || !Array.isArray(data.tenants)) badResponse();
      return { tenants: data.tenants.map((t) => expectTenant(t, { withRole: true })) };
    },
    async createTenant({ slug, kind, displayName, locale, timezone, idempotencyKey }) {
      // Allowlist body only: no tenantId, no maxMembers (plan property).
      // Server (steps 36-40) requires an idempotency key: a retry of
      // the same submission passes the same key for the replay answer;
      // without one we mint a fresh key so a single submit still works.
      const key = typeof idempotencyKey === "string" && idempotencyKey
        ? idempotencyKey : newTenantIdempotencyKey();
      const body = { slug, kind, displayName, locale: normalizeLocale(locale),
        idempotencyKey: key };
      if (typeof timezone === "string" && timezone) body.timezone = timezone;
      return expectTenant(await write("POST", "/api/v1/tenants", body));
    },
    async switchTenant(tenantId) {
      const data = await write("POST", "/api/v1/tenants/context", { tenantId });
      if (!data || !isStr(data.tenantId) || !isStr(data.slug)
          || !isStr(data.accountId) || !TENANT_ROLES.includes(data.role)
          || !Array.isArray(data.permissions)
          || !data.permissions.every((x) => typeof x === "string")) badResponse();
      return { tenantId: data.tenantId, slug: data.slug,
        accountId: data.accountId, role: data.role, permissions: [...data.permissions] };
    },
    async submitTenantReview(tenantId) {
      const data = await write("POST",
        `/api/v1/tenants/${encodeURIComponent(tenantId)}/submit-review`, {});
      return expectTenant(data);
    },
    /* ---- Platform tenant actions (Wave 30, ops-tenants.js) ----
     * There is NO platform-wide tenant list endpoint to call:
     * platform.tenant.read is catalog-only and GET /tenants is
     * own memberships. The two platform writes that exist:
     * activate (platform.tenant.review) and suspension
     * (platform.tenant.suspend). The suspension route treats
     * anything except explicit false as suspend, so a
     * non-boolean is refused locally, zero network — the wire
     * always carries an explicit boolean. The answer must be
     * the tenant that was named, in the status the action
     * promises (reactivate restores the suspended-from status,
     * so only "not suspended" is checkable); anything else is
     * bad_response, never rendered as success. */
    async activateTenant(tenantId) {
      if (!isStr(tenantId) || tenantId.trim() !== tenantId
          || tenantId.length > 200) {
        throw new ApiError({ kind: "config", code: "opsTenants.idRequired" });
      }
      const tenant = expectTenant(await write("POST",
        `/api/v1/tenants/${encodeURIComponent(tenantId)}/activate`, {}));
      if (tenant.id !== tenantId || tenant.status !== "active") badResponse();
      return tenant;
    },
    async setTenantSuspension(tenantId, suspended) {
      if (!isStr(tenantId) || tenantId.trim() !== tenantId
          || tenantId.length > 200) {
        throw new ApiError({ kind: "config", code: "opsTenants.idRequired" });
      }
      if (typeof suspended !== "boolean") {
        throw new ApiError({ kind: "config", code: "opsTenants.actionRequired" });
      }
      const tenant = expectTenant(await write("POST",
        `/api/v1/tenants/${encodeURIComponent(tenantId)}/suspension`,
        { suspended }));
      if (tenant.id !== tenantId
          || (suspended && tenant.status !== "suspended")
          || (!suspended && tenant.status === "suspended")) badResponse();
      return tenant;
    },
    /* ---- Tenant members + invites (Wave 25/26, tenant routes.ts) ----
     * Server gates, exactly as wired: member list needs
     * tenant.member.read AND the service's manager+ rule (member/
     * viewer get the service's 403 PERMISSION_DENIED verbatim);
     * inviting needs tenant.member.invite AND owner/admin in the
     * service, answers 202 pending — NO membership exists until
     * the invited account accepts for itself. Role change needs
     * tenant.rbac.assign + owner/admin; removal is authenticated
     * (self-leave works without a manage grant). "My invites"
     * (Wave 26) is GET /tenants/my-invites: pending invites
     * addressed to the authenticated account only, across tenants,
     * no tenant context needed (the invitee is not a member yet);
     * accept/decline then work from that list by invite id.
     * Invite targets: an accountId (answer names the pending
     * invite) or, Wave 27, an exact email/handle via
     * POST /tenants/:id/members/invite, whose answer is UNIFORM
     * ({ inviteSent: true }) for existing, already-member and
     * nonexistent targets alike — no account/invite id returns,
     * so it is not an existence oracle. */
    async tenantMembers(tenantId) {
      const data = await request("GET",
        `/api/v1/tenants/${encodeURIComponent(tenantId)}/members`);
      if (!data || !Array.isArray(data.members)) badResponse();
      return { members: data.members.map(expectMember) };
    },
    async inviteTenantMember(tenantId, { accountId, role }) {
      if (!isStr(accountId) || accountId.trim() !== accountId) {
        throw new ApiError({ kind: "config", code: "err.memberAccount" });
      }
      if (!TENANT_ROLES.includes(role)) {
        throw new ApiError({ kind: "config", code: "err.memberRole" });
      }
      // Allowlist body only: no status/membership claim can leave here.
      return expectInvite(await write("POST",
        `/api/v1/tenants/${encodeURIComponent(tenantId)}/members`,
        { accountId, role }));
    },
    /** Invite by exact email/handle (Wave 27, tenant service
     * inviteByIdentifier). The ONLY honest success shape is
     * { inviteSent: true }: an answer carrying an accountId,
     * invite id or any existence signal is a bad_response, never
     * rendered. Actor-side refusals (permission, rank, suspended,
     * malformed identifier, kill switch, rate limit) surface
     * verbatim as http errors — they depend on the caller, not on
     * whether the target exists. */
    async inviteTenantMemberByIdentifier(tenantId, { identifier, role }) {
      const { values, errors } = validateTenantInviteByIdentifier(
        { identifier, role });
      if (errors.identifier) {
        throw new ApiError({ kind: "config", code: "err.inviteIdentifier" });
      }
      if (errors.role) {
        throw new ApiError({ kind: "config", code: "err.memberRole" });
      }
      const data = await write("POST",
        `/api/v1/tenants/${encodeURIComponent(tenantId)}/members/invite`,
        { identifier: values.identifier, role: values.role });
      if (!data || data.inviteSent !== true
          || Object.keys(data).length !== 1) badResponse();
      return { inviteSent: true };
    },
    async tenantInvites(tenantId) {
      const data = await request("GET",
        `/api/v1/tenants/${encodeURIComponent(tenantId)}/invites`);
      if (!data || !Array.isArray(data.invites)) badResponse();
      const invites = data.invites.map(expectInvite);
      if (new Set(invites.map((i) => i.id)).size !== invites.length) {
        badResponse();
      }
      // Counted from the rows actually sent (SEC-37 anonymized
      // rows included); rows the server withholds are not counted
      // or claimed — absence here proves nothing about a target.
      return { invites,
        anonymizedCount: invites.filter((i) => i.anonymized).length };
    },
    /** GET /api/v1/tenants/my-invites — pending invites addressed
     * to me, server order verbatim (soonest expiry first). A
     * non-array answer or a malformed/duplicate row is a
     * bad_response, never a guessed empty list. */
    async myTenantInvites() {
      const data = await request("GET", "/api/v1/tenants/my-invites");
      if (!data || !Array.isArray(data.invites)) badResponse();
      const invites = data.invites.map(expectMyInvite);
      if (new Set(invites.map((i) => i.id)).size !== invites.length) {
        badResponse();
      }
      return { invites };
    },
    async acceptTenantInvite(inviteId) {
      if (!isStr(inviteId) || inviteId.trim() !== inviteId) {
        throw new ApiError({ kind: "config", code: "err.inviteId" });
      }
      const data = await write("POST",
        `/api/v1/tenants/invites/${encodeURIComponent(inviteId)}/accept`, {});
      if (!data || !isStr(data.accountId) || !isStr(data.tenantId)
          || !TENANT_ROLES.includes(data.role)) badResponse();
      return { accountId: data.accountId, role: data.role, tenantId: data.tenantId };
    },
    async declineTenantInvite(inviteId) {
      if (!isStr(inviteId) || inviteId.trim() !== inviteId) {
        throw new ApiError({ kind: "config", code: "err.inviteId" });
      }
      const data = await write("POST",
        `/api/v1/tenants/invites/${encodeURIComponent(inviteId)}/decline`, {});
      if (!data || data.declined !== true) badResponse();
      return { declined: true };
    },
    async revokeTenantInvite(tenantId, inviteId) {
      const data = await write("DELETE",
        `/api/v1/tenants/${encodeURIComponent(tenantId)}/invites/${encodeURIComponent(inviteId)}`);
      if (!data || data.revoked !== true) badResponse();
      return { revoked: true };
    },
    async changeTenantMemberRole(tenantId, accountId, role) {
      if (!TENANT_ROLES.includes(role)) {
        throw new ApiError({ kind: "config", code: "err.memberRole" });
      }
      const data = await write("PATCH",
        `/api/v1/tenants/${encodeURIComponent(tenantId)}/members/${encodeURIComponent(accountId)}/role`,
        { role });
      if (!data || !isStr(data.accountId)
          || !TENANT_ROLES.includes(data.role)) badResponse();
      return { accountId: data.accountId, role: data.role };
    },
    async removeTenantMember(tenantId, accountId) {
      const data = await write("DELETE",
        `/api/v1/tenants/${encodeURIComponent(tenantId)}/members/${encodeURIComponent(accountId)}`);
      if (!data || data.removed !== true) badResponse();
      return { removed: true };
    },
    /* ---- Step-up / MFA (Wave 21 identity routes) ----
     * Passwords/codes go in the request body only; nothing here
     * caches or returns them. The enroll secret and backup codes
     * are shown once by the server — callers must drop them from
     * UI state after display (see security.js). */
    async mfaStatus() {
      const data = await request("GET", "/api/v1/auth/mfa");
      if (!data || typeof data.enabled !== "boolean"
          || typeof data.pending !== "boolean"
          || !(data.confirmedAt === null || typeof data.confirmedAt === "string")) badResponse();
      return { enabled: data.enabled, pending: data.pending, confirmedAt: data.confirmedAt };
    },
    async mfaEnroll({ password }) {
      const data = await write("POST", "/api/v1/auth/mfa/enroll", { password });
      if (!data || !isStr(data.secret) || !isStr(data.otpauthUri)
          || data.status !== "pending") badResponse();
      return { secret: data.secret, otpauthUri: data.otpauthUri, status: "pending" };
    },
    async mfaConfirm({ code }) {
      const data = await write("POST", "/api/v1/auth/mfa/confirm", { code });
      if (!data || data.enabled !== true) badResponse();
      return { enabled: true };
    },
    async mfaDisable({ password, code }) {
      const body = { password };
      if (typeof code === "string" && code) body.code = code;
      const data = await write("POST", "/api/v1/auth/mfa/disable", body);
      if (!data || data.enabled !== false) badResponse();
      return { enabled: false };
    },
    async stepUp(proof) {
      // Exactly one proof field leaves the device (server enforces
      // the same); anything else is refused locally, no network call.
      const fields = ["password", "totpCode", "backupCode"]
        .filter((k) => proof?.[k] !== undefined);
      if (fields.length !== 1 || typeof proof[fields[0]] !== "string" || !proof[fields[0]]) {
        throw new ApiError({ kind: "config", code: "err.proofRequired" });
      }
      const data = await write("POST", "/api/v1/auth/step-up",
        { [fields[0]]: proof[fields[0]] });
      if (!data || !isStr(data.stepUpVerifiedAt)
          || Number.isNaN(Date.parse(data.stepUpVerifiedAt))
          || !["password", "totp", "backup_code"].includes(data.method)) badResponse();
      return { stepUpVerifiedAt: data.stepUpVerifiedAt, method: data.method };
    },
    async issueBackupCodes({ password, totpCode, backupCode }) {
      // SEC-35: with MFA active the server also requires a second
      // factor (MFA_REQUIRED otherwise); exactly one may ride along.
      const body = { password };
      if (typeof totpCode === "string" && totpCode) body.totpCode = totpCode;
      else if (typeof backupCode === "string" && backupCode) body.backupCode = backupCode;
      const data = await write("POST", "/api/v1/auth/backup-codes", body);
      if (!data || !Array.isArray(data.codes) || data.codes.length === 0
          || !data.codes.every((c) => isStr(c))) badResponse();
      return { codes: [...data.codes] };
    },
    /* ---- Payout destinations + payout (Wave 23, SEC-03) ----
     * Tenant context is the server session's; no body here carries
     * tenantId. Registering needs a fresh step-up stamp (server
     * answers STEP_UP_REQUIRED without one) and lands as
     * pending_verification; only platform ops verify/reject and
     * never their own. A payout to an unverified destination is
     * refused DESTINATION_NOT_VERIFIED — surfaced verbatim. */
    async payoutDestinations() {
      const data = await request("GET", "/api/v1/wallet/payout-destinations");
      if (!data || !Array.isArray(data.destinations)) badResponse();
      return { destinations: data.destinations.map(expectDestination) };
    },
    async registerPayoutDestination({ destinationRef, label, last4 }) {
      // Allowlist body only: no status/verified claim can leave here.
      const body = { destinationRef };
      if (typeof label === "string" && label) body.label = label;
      if (typeof last4 === "string" && last4) body.last4 = last4;
      return expectDestination(
        await write("POST", "/api/v1/wallet/payout-destinations", body));
    },
    async verifyPayoutDestination(id, verificationRef) {
      return expectDestination(await write("POST",
        `/api/v1/wallet/payout-destinations/${encodeURIComponent(id)}/verify`,
        { verificationRef }));
    },
    async rejectPayoutDestination(id, reason) {
      return expectDestination(await write("POST",
        `/api/v1/wallet/payout-destinations/${encodeURIComponent(id)}/reject`,
        { reason }));
    },
    async disablePayoutDestination(id) {
      return expectDestination(await write("POST",
        `/api/v1/wallet/payout-destinations/${encodeURIComponent(id)}/disable`, {}));
    },
    /** POST /api/v1/wallet/account — opens or returns the wallet for
     * a currency. Without a licensed provider the server answers
     * status "pending_provider"; that is shown as-is, never active. */
    async walletOpen(currency) {
      const data = await write("POST", "/api/v1/wallet/account", { currency });
      if (!data || !isStr(data.id) || !isStr(data.status)
          || !isStr(data.currency)) badResponse();
      return { id: data.id, status: data.status, currency: data.currency,
        kycTier: Number.isInteger(data.kycTier) ? data.kycTier : null };
    },
    async requestPayout({ walletId, amountMinor, destinationRef, idempotencyKey }) {
      const data = await write("POST", "/api/v1/wallet/payouts",
        { walletId, amountMinor, destinationRef, idempotencyKey });
      if (!data || !isStr(data.id) || !PAYOUT_STATUSES.includes(data.status)
          || !Number.isInteger(data.amountMinor) || !isStr(data.currency)
          || !isStr(data.destinationRef)) badResponse();
      return { id: data.id, status: data.status,
        amountMinor: data.amountMinor, currency: data.currency,
        destinationRef: data.destinationRef,
        failureReason: typeof data.failureReason === "string"
          ? data.failureReason : null };
    },
    /* ---- Terms (Wave 23/26 identity routes) ----
     * Current version is public; placeholder:true means no approved
     * legal text exists yet and none may be invented client-side.
     * consentKind / acceptedConsentKind / requiresReconsent are
     * the server's words verbatim (SEC-36): a placeholder consent
     * is never relabelled terms consent here, and reconsent is
     * never derived locally. A missing field or a contradictory
     * placeholder/kind pair is a bad_response. */
    async currentTerms() {
      const data = await request("GET", "/api/v1/identity/terms");
      if (!data || !isTermsVersion(data.version)
          || !termsConsentKindMatches(data.placeholder, data.consentKind)
          || !(data.contentRef === null || typeof data.contentRef === "string")
          || !(data.contentHash === null || typeof data.contentHash === "string")
          || !Array.isArray(data.acceptedVersions)
          || !data.acceptedVersions.every((v) => isTermsVersion(v))) badResponse();
      return { version: data.version, placeholder: data.placeholder,
        consentKind: data.consentKind,
        contentRef: data.contentRef ?? null,
        contentHash: data.contentHash ?? null,
        acceptedVersions: [...data.acceptedVersions] };
    },
    async termsStatus() {
      const data = await request("GET", "/api/v1/identity/terms/me");
      if (!data || !isTermsVersion(data.currentVersion)
          || !termsConsentKindMatches(data.placeholder, data.consentKind)
          || !(data.contentRef === null || typeof data.contentRef === "string")
          || !(data.contentHash === null || typeof data.contentHash === "string")
          || !Array.isArray(data.acceptedVersions)
          || !data.acceptedVersions.every((v) => isTermsVersion(v))
          || !(data.acceptedVersion === null
            || isTermsVersion(data.acceptedVersion))
          || !(data.acceptedPlaceholder === null
            || typeof data.acceptedPlaceholder === "boolean")
          || !(data.acceptedConsentKind === null
            || isTermsConsentKind(data.acceptedConsentKind))
          || typeof data.hasAcceptedCurrent !== "boolean"
          || typeof data.requiresReconsent !== "boolean"
          // The server's pairing, checked not assumed: reconsent
          // is owed exactly when current is not accepted, and an
          // accepted kind exists exactly with an accepted version.
          || data.requiresReconsent === data.hasAcceptedCurrent
          || (data.acceptedVersion === null)
            !== (data.acceptedConsentKind === null)
          || (data.acceptedVersion === null)
            !== (data.acceptedPlaceholder === null)
          || (data.acceptedVersion !== null
            && !termsConsentKindMatches(
              data.acceptedPlaceholder, data.acceptedConsentKind))) {
        badResponse();
      }
      return { currentVersion: data.currentVersion,
        placeholder: data.placeholder, consentKind: data.consentKind,
        contentRef: data.contentRef ?? null,
        contentHash: data.contentHash ?? null,
        acceptedVersions: [...data.acceptedVersions],
        acceptedVersion: data.acceptedVersion ?? null,
        acceptedPlaceholder: data.acceptedPlaceholder ?? null,
        acceptedConsentKind: data.acceptedConsentKind ?? null,
        hasAcceptedCurrent: data.hasAcceptedCurrent,
        requiresReconsent: data.requiresReconsent };
    },
    async acceptTerms(termsVersion) {
      const data = await write("POST", "/api/v1/identity/terms/accept",
        { termsVersion });
      if (!data || data.accepted !== true || !isTermsVersion(data.version)
          || !termsConsentKindMatches(data.placeholder, data.consentKind)
          || !(data.contentHash === null || typeof data.contentHash === "string")
          || typeof data.hasAcceptedCurrent !== "boolean") badResponse();
      return { accepted: true, version: data.version,
        placeholder: data.placeholder, consentKind: data.consentKind,
        contentHash: data.contentHash ?? null,
        hasAcceptedCurrent: data.hasAcceptedCurrent };
    },
    /** Own effective platform permissions — the only signal that may
     * offer ops verify/reject controls (platform.wallet.operate).
     * The server still gates every write. */
    async platformPermissions() {
      const data = await request("GET", "/api/v1/rbac/me/effective?scope=platform");
      if (!data || !Array.isArray(data.permissions)
          || !data.permissions.every((p) => typeof p === "string")) badResponse();
      return { permissions: [...data.permissions] };
    },
    /* ---- Kill-switch (Wave 24, platform gate) ----
     * GET snapshot needs platform.audit.read, POST toggle needs
     * platform.kill_switch.toggle (server-enforced; the model also
     * withholds controls without them). Only catalog systems are
     * reachable — no caller-supplied path. Disabling without a
     * reason is refused locally, zero network (server rule too).
     * Snapshot: { flags: {flag: boolean}, history: [record] };
     * toggle answers the appended record, re-read by the model. */
    async killSwitchSnapshot(systemId) {
      const system = killSwitchSystem(systemId);
      if (!system) throw new ApiError({ kind: "config", code: "err.killSwitchFlag" });
      return expectKillSwitchSnapshot(await request("GET", system.path));
    },
    async toggleKillSwitch(systemId, { flag, enabled, reason } = {}) {
      const system = killSwitchSystem(systemId);
      if (!system || typeof flag !== "string" || !FLAG_PATTERN.test(flag)
          || typeof enabled !== "boolean") {
        throw new ApiError({ kind: "config", code: "err.killSwitchFlag" });
      }
      const cleanReason = typeof reason === "string" ? reason.trim() : "";
      if (!enabled && !cleanReason) {
        throw new ApiError({ kind: "config", code: "err.killSwitchReason" });
      }
      if (cleanReason.length > 500) {
        throw new ApiError({ kind: "config", code: "err.killSwitchReason" });
      }
      const body = { flag, [system.bodyField]: enabled };
      if (cleanReason) body.reason = cleanReason;
      const data = await write("POST", system.path, body);
      const record = expectKillSwitchRecord(data);
      if (record.flag !== flag || record.value !== enabled) badResponse();
      return record;
    },
    /* ---- POST-only kill-switch systems (Wave 29) ----
     * search/miniapps/reputation have no GET snapshot pair: the
     * toggle is POST-only. Their state is read only from the
     * server's own audit-gated status surface (search stats,
     * reputation status, miniapps audit log) — see
     * POST_ONLY_KILL_SWITCH_SYSTEMS. Reason rules are the
     * server's own: search records no reason (none is sent or
     * asked for), reputation requires one to disable, miniapps
     * requires one for every toggle. Local refusal = zero
     * network; the server re-enforces all of it. */
    async postOnlyKillSwitchState(systemId) {
      const system = postOnlyKillSwitchSystem(systemId);
      if (!system) throw new ApiError({ kind: "config", code: "err.killSwitchFlag" });
      return expectPostOnlyState(system,
        await request("GET", system.statePath));
    },
    async togglePostOnlyKillSwitch(systemId, { enabled, reason } = {}) {
      const system = postOnlyKillSwitchSystem(systemId);
      if (!system || typeof enabled !== "boolean") {
        throw new ApiError({ kind: "config", code: "err.killSwitchFlag" });
      }
      const cleanReason = typeof reason === "string" ? reason.trim() : "";
      if (postOnlyReasonRequired(system, enabled) && !cleanReason) {
        throw new ApiError({ kind: "config", code: "err.killSwitchReason" });
      }
      if (cleanReason.length > 500) {
        throw new ApiError({ kind: "config", code: "err.killSwitchReason" });
      }
      const body = system.id === "reputation"
        ? { enabled, ...(cleanReason ? { reason: cleanReason } : {}) }
        : system.id === "miniapps"
          ? { killed: !enabled, reason: cleanReason }
          : { killed: !enabled }; // search: server records no reason
      const data = await write("POST", system.togglePath, body);
      return expectPostOnlyToggle(system, data, enabled, cleanReason);
    },
  };
}

/** Kill-switch systems with a GET snapshot + POST toggle pair
 * (Wave 24). bodyField is the server's own contract: the infra
 * modules (files/audit/domains/language) take { flag, value },
 * every other module takes { flag, enabled }. POST-only toggles
 * without a snapshot (search/miniapps/reputation) live in the
 * separate POST_ONLY catalog below (Wave 29) with their own
 * audit-gated state source; they never join this snapshot list. */
export const KILL_SWITCH_SYSTEMS = Object.freeze([
  ["identity", "/api/v1/identity/kill-switch", "enabled"],
  ["tenant", "/api/v1/tenants/kill-switch", "enabled"],
  ["sso", "/api/v1/sso/kill-switch", "enabled"],
  ["ads", "/api/v1/ads/kill-switch", "enabled"],
  ["automation", "/api/v1/automation/kill-switch", "enabled"],
  ["analytics", "/api/v1/analytics/kill-switch", "enabled"],
  ["ai", "/api/v1/ai/kill-switch", "enabled"],
  ["community", "/api/v1/community/kill-switch", "enabled"],
  ["developer", "/api/v1/developer/kill-switch", "enabled"],
  ["earning", "/api/v1/earning/kill-switch", "enabled"],
  ["site-builder", "/api/v1/site-builder/kill-switch", "enabled"],
  ["files", "/api/v1/files/kill-switch", "value"],
  ["audit", "/api/v1/audit/kill-switch", "value"],
  ["domains", "/api/v1/domains/kill-switch", "value"],
  ["language", "/api/v1/language/kill-switch", "value"],
].map(([id, path, bodyField]) => Object.freeze({ id, path, bodyField })));

export function killSwitchSystem(systemId) {
  return KILL_SWITCH_SYSTEMS.find((s) => s.id === systemId) ?? null;
}

/** POST-only kill-switch systems (Wave 29): toggle is POST-only
 * (platform.kill_switch.toggle); state comes from the system's
 * own audit-gated read (platform.audit.read), never invented:
 *  - search: GET /search/stats -> { documents, terms, enabled,
 *    killedTenants } (global enabled + per-tenant kills);
 *  - reputation: GET /reputation/status -> { enabled, killReason,
 *    entries, headHash };
 *  - miniapps: GET /miniapps/audit -> { audit: [...] }; there is
 *    NO direct state read, so state is audit-derived from the
 *    last platform.killed/platform.revived event and stays
 *    unknown (enabled: null) when the log holds no such event —
 *    absence is never read as "enabled" (a restored kill may
 *    predate the visible log).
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
 * the request; the model still re-reads state as proof. */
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

const FLAG_PATTERN = /^[A-Za-z][A-Za-z0-9_]{0,63}$/;

function expectKillSwitchRecord(data) {
  if (!data || typeof data !== "object"
      || typeof data.flag !== "string" || !FLAG_PATTERN.test(data.flag)
      || typeof data.value !== "boolean"
      || typeof data.by !== "string" || !data.by
      || !(data.reason === null || data.reason === undefined
        || typeof data.reason === "string")
      || typeof data.at !== "string" || !data.at) {
    throw new ApiError({ kind: "bad_response", status: 200 });
  }
  return { flag: data.flag, value: data.value, by: data.by,
    reason: typeof data.reason === "string" ? data.reason : null, at: data.at };
}

function expectKillSwitchSnapshot(data) {
  if (!data || typeof data !== "object"
      || !data.flags || typeof data.flags !== "object"
      || Array.isArray(data.flags)
      || Object.keys(data.flags).length === 0
      || !Object.entries(data.flags).every(([flag, value]) =>
        FLAG_PATTERN.test(flag) && typeof value === "boolean")
      || !Array.isArray(data.history)) {
    throw new ApiError({ kind: "bad_response", status: 200 });
  }
  return { flags: { ...data.flags },
    history: data.history.map(expectKillSwitchRecord) };
}

/* ---- Client-side validation, mirroring the web client / identity
 * rules so users get field errors before a round trip. The server
 * re-validates everything; these never replace it. Errors map
 * field -> i18n key. Passwords appear in values only for the request
 * itself and must never be persisted by the shell. */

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
  if (password.length === 0) errors.password = "err.passwordRequired";
  else if (password.length > 128) errors.password = "err.passwordTooLong";
  return { values: { email, password, rememberMe: input.rememberMe === true }, errors };
}

/** Registration validation. termsVersion must be the version the
 * server just issued via GET /identity/terms (terms.js
 * submitRegistration fetches it fresh); there is deliberately no
 * client-side literal fallback — without a server-issued version
 * validation fails with err.termsVersion and nothing is sent. */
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
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dateOfBirth)
      || Number.isNaN(Date.parse(`${dateOfBirth}T00:00:00Z`))) {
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
  if (input.termsAccepted !== true) errors.termsAccepted = "err.terms";
  const termsVersion = isTermsVersion(input.termsVersion)
    ? input.termsVersion : null;
  if (termsVersion === null) errors.termsVersion = "err.termsVersion";
  const values = { email, displayName, handle, password, dateOfBirth,
    locale: normalizeLocale(input.locale),
    termsAccepted: input.termsAccepted === true, termsVersion };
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

/** Map a server error's details.field onto a rendered form field. */
export const FORM_FIELDS = Object.freeze([
  "email", "password", "newPassword", "displayName", "handle", "phone", "dateOfBirth", "token", "termsAccepted",
  "slug", "kind", "timezone", "code", "totpCode", "backupCode", "proof", "mfa",
  "destinationRef", "label", "last4", "verificationRef", "reason", "amountMinor", "walletId",
  "termsVersion", "flag", "enabled", "accountId", "role", "inviteId", "identifier",
]);
export function serverFieldError(err) {
  const field = err instanceof ApiError ? err.details?.field : undefined;
  return typeof field === "string" && FORM_FIELDS.includes(field) ? field : null;
}

/* ---- Tenant create / step-up validation (mirrors tenant slug.ts +
 * identity step-up; server re-validates, reserved-slug look-alikes
 * are decided server-side and shown verbatim). ---- */
export const TENANT_KINDS = Object.freeze([
  "kindergarten", "primary_school", "school", "college", "school_and_college",
  "madrasa", "university", "polytechnic", "coaching", "shop",
  "creator_space", "custom",
]);
const TENANT_SLUG_PATTERN = /^[a-z0-9](?:[a-z0-9-]{1,38}[a-z0-9])?$/;

export function validateTenantCreate(input = {}) {
  const errors = {};
  const slug = String(input.slug ?? "").trim().toLowerCase();
  if (slug.length < 3 || slug.length > 40
      || !TENANT_SLUG_PATTERN.test(slug) || slug.includes("--")) {
    errors.slug = "err.tenantSlug";
  }
  const kind = typeof input.kind === "string" ? input.kind : "";
  if (!TENANT_KINDS.includes(kind)) errors.kind = "err.tenantKind";
  const displayName = String(input.displayName ?? "").trim();
  if (!displayName || displayName.length > 120) errors.displayName = "err.tenantName";
  const timezone = String(input.timezone ?? "").trim();
  if (timezone) {
    try { new Intl.DateTimeFormat("en", { timeZone: timezone }); }
    catch { errors.timezone = "err.timezone"; }
  }
  const values = { slug, kind, displayName, locale: normalizeLocale(input.locale) };
  if (timezone) values.timezone = timezone;
  return { values, errors };
}

/** Step-up proof from a form: exactly one method's field is kept,
 * the others are dropped so two proofs can never be sent together. */
export function validateStepUp(input = {}) {
  const errors = {};
  const method = ["password", "totp", "backup_code"].includes(input.method)
    ? input.method : null;
  if (method === null) errors.proof = "err.proofRequired";
  const values = { method };
  if (method === "password") {
    values.password = typeof input.password === "string" ? input.password : "";
    if (!values.password) errors.password = "err.passwordRequired";
  } else if (method === "totp") {
    values.totpCode = String(input.totpCode ?? "").trim();
    if (!/^\d{6}$/.test(values.totpCode)) errors.totpCode = "err.totpCode";
  } else if (method === "backup_code") {
    values.backupCode = String(input.backupCode ?? "").trim();
    if (!values.backupCode) errors.backupCode = "err.backupCode";
  }
  return { values, errors };
}

export function validateMfaCode(input = {}) {
  const code = String(input.code ?? "").trim();
  const errors = {};
  if (!/^\d{6}$/.test(code)) errors.code = "err.totpCode";
  return { values: { code }, errors };
}

/** MFA login challenge second factor: exactly one of TOTP / backup
 * code is kept, the other dropped, so two codes never leave together. */
export function validateLoginChallenge(input = {}) {
  const errors = {};
  const method = ["totp", "backup_code"].includes(input.method) ? input.method : null;
  if (method === null) errors.proof = "err.proofRequired";
  const values = { method };
  if (method === "totp") {
    values.totpCode = String(input.totpCode ?? "").trim();
    if (!/^\d{6}$/.test(values.totpCode)) errors.totpCode = "err.totpCode";
  } else if (method === "backup_code") {
    values.backupCode = String(input.backupCode ?? "").trim();
    if (!values.backupCode) errors.backupCode = "err.backupCode";
  }
  return { values, errors };
}

/* ---- Payout destination / payout validation (mirrors wallet
 * service: destinationRef is a masked/tokenised descriptor of at
 * most 128 chars, label at most 80, last4 is 2-4 digits; server
 * re-validates). A bare long digit string looks like a raw account
 * number and is refused locally — it must never be typed here. ---- */
export function validatePayoutDestination(input = {}) {
  const errors = {};
  const destinationRef = String(input.destinationRef ?? "").trim();
  if (!destinationRef || destinationRef.length > 128) {
    errors.destinationRef = "err.destinationRef";
  } else if (/^\d{9,}$/.test(destinationRef.replace(/[\s-]/g, ""))) {
    errors.destinationRef = "err.destinationRefRaw";
  }
  const label = String(input.label ?? "").trim();
  if (label.length > 80) errors.label = "err.destinationLabel";
  const last4 = String(input.last4 ?? "").trim();
  if (last4 && !/^\d{2,4}$/.test(last4)) errors.last4 = "err.last4";
  const values = { destinationRef };
  if (label) values.label = label;
  if (last4) values.last4 = last4;
  return { values, errors };
}

export function validatePayoutRequest(input = {}) {
  const errors = {};
  const walletId = String(input.walletId ?? "").trim();
  if (!walletId) errors.walletId = "err.walletId";
  const amountMinor = typeof input.amountMinor === "number"
    ? input.amountMinor : Number.NaN;
  if (!Number.isInteger(amountMinor) || amountMinor <= 0) {
    errors.amountMinor = "err.amountMinor";
  }
  const destinationRef = String(input.destinationRef ?? "").trim();
  if (!destinationRef || destinationRef.length > 128) {
    errors.destinationRef = "err.destinationRef";
  }
  return { values: { walletId, amountMinor, destinationRef }, errors };
}

/* ---- Tenant member validation (mirrors tenant service: invite
 * target is an accountId, role is one of TenantRole; rank and
 * duplicate/quota rules are the server's and its refusal is shown
 * verbatim). ---- */
export function validateTenantInvite(input = {}) {
  const errors = {};
  const accountId = String(input.accountId ?? "").trim();
  if (!accountId || accountId.length > 128 || /\s/.test(accountId)) {
    errors.accountId = "err.memberAccount";
  }
  const role = typeof input.role === "string" ? input.role : "";
  if (!TENANT_ROLES.includes(role)) errors.role = "err.memberRole";
  return { values: { accountId, role }, errors };
}

/** Normalize an invite identifier exactly as the server does
 * (tenant service inviteByIdentifier): trim, lowercase, and a
 * leading "@" is dropped only when no second "@" follows (so
 * "@handle" is a handle, "a@b" stays an email). */
export function normalizeInviteIdentifier(raw) {
  const trimmed = String(raw ?? "").trim().toLowerCase();
  return trimmed.startsWith("@") && !trimmed.includes("@", 1)
    ? trimmed.slice(1) : trimmed;
}

/** Invite-by-email/handle validation, mirroring the server's
 * shape rule only: 1-254 chars, no whitespace/control. Whether
 * the shape looks like a real email/handle is deliberately NOT
 * judged locally beyond that — a well-shaped-but-unknown and a
 * misshapen-but-accepted identifier both get the server's uniform
 * answer, and no local rule may become an existence signal.
 * `kind` is the server's own classification (contains "@" after
 * normalization = email, else handle), for labelling only. */
export function validateTenantInviteByIdentifier(input = {}) {
  const errors = {};
  const identifier = normalizeInviteIdentifier(input.identifier);
  if (!identifier || identifier.length > 254
      || /[\s\u0000-\u001f\u007f]/.test(identifier)) {
    errors.identifier = "err.inviteIdentifier";
  }
  const role = typeof input.role === "string" ? input.role : "";
  if (!TENANT_ROLES.includes(role)) errors.role = "err.memberRole";
  return { values: { identifier, role,
    kind: identifier.includes("@") ? "email" : "handle" }, errors };
}

export function validateTenantInviteId(input = {}) {
  const errors = {};
  const inviteId = String(input.inviteId ?? "").trim();
  if (!inviteId || inviteId.length > 128 || /\s/.test(inviteId)) {
    errors.inviteId = "err.inviteId";
  }
  return { values: { inviteId }, errors };
}
