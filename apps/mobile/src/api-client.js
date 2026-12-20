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

  function badResponse() {
    throw new ApiError({ kind: "bad_response", status: 200 });
  }
  const isStr = (v) => typeof v === "string" && v.length > 0;
  const TENANT_STATUSES = ["draft", "pending_review", "active", "suspended", "closed"];
  const TENANT_ROLES = ["owner", "admin", "manager", "member", "viewer"];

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
    async createTenant({ slug, kind, displayName, locale, timezone }) {
      // Allowlist body only: no tenantId, no maxMembers (plan property).
      const body = { slug, kind, displayName, locale: normalizeLocale(locale) };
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
    async issueBackupCodes({ password }) {
      const data = await write("POST", "/api/v1/auth/backup-codes", { password });
      if (!data || !Array.isArray(data.codes) || data.codes.length === 0
          || !data.codes.every((c) => isStr(c))) badResponse();
      return { codes: [...data.codes] };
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
  "slug", "kind", "timezone", "code", "totpCode", "backupCode", "proof", "mfa",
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
