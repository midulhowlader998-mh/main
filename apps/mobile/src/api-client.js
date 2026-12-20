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

export const CSRF_HEADER = "x-csrf-token";
export const DEFAULT_TIMEOUT_MS = 15000;
export const DEVICE_LABEL = "mobile";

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

  async function request(method, path, { body = undefined, csrf = false, envelope = true } = {}) {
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

  return {
    base: apiBase,
    configError,
    request,
    refreshCsrf,
    /** POST /api/v1/auth/login — server sets the session cookie in the
     * platform jar; the body is { accountId, emailVerified, expiresAt }
     * and never contains a token. emailVerified:false must be shown
     * as pending, never as verified. */
    async login({ email, password, rememberMe }) {
      const data = await request("POST", "/api/v1/auth/login", {
        body: { email, password, rememberMe: rememberMe === true, deviceLabel: DEVICE_LABEL },
      });
      csrfToken = null; // new session: old token is stale by definition
      return data;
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
     * Returns { records: Map<name, record>, total }. */
    async modules() {
      const records = new Map();
      let total = null;
      for (let page = 0; page < 20; page++) {
        const payload = await request(
          "GET", `/health/modules?limit=100&offset=${records.size}`, { envelope: false });
        if (!Array.isArray(payload.modules)
            || !Number.isInteger(payload.pagination?.total)
            || payload.pagination.total < 0) {
          throw new ApiError({ kind: "bad_response", status: 200 });
        }
        total = payload.pagination.total;
        for (const record of payload.modules) {
          if (record && typeof record.name === "string") records.set(record.name, record);
        }
        if (records.size >= total) return { records, total };
        if (payload.modules.length === 0) break;
      }
      throw new ApiError({ kind: "bad_response", status: 200 });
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
  };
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

export const TERMS_VERSION = "v1"; // mirrors apps/web/src/register.js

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
  const values = { email, displayName, handle, password, dateOfBirth,
    locale: normalizeLocale(input.locale),
    termsAccepted: input.termsAccepted === true, termsVersion: TERMS_VERSION };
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
]);
export function serverFieldError(err) {
  const field = err instanceof ApiError ? err.details?.field : undefined;
  return typeof field === "string" && FORM_FIELDS.includes(field) ? field : null;
}
