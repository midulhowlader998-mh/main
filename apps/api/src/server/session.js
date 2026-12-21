/**
 * Session cookie + CSRF (Wave 9, closes SEC-04).
 *
 * The identity module returns `setSessionToken` / `clearSessionCookie`
 * from its handlers; this layer is what actually turns those into
 * Set-Cookie headers — previously they were silently dropped.
 *
 * Cookie contract (defaults):
 *  - session: __Host-session, HttpOnly, Secure, SameSite=Lax, Path=/,
 *    no Domain (host-bound; __Host- prefix enforces exactly that).
 *  - csrf:    __Host-csrf, NOT HttpOnly (page JS reads it and echoes it
 *    in the x-csrf-token header), otherwise identical flags.
 *  - device:  __Host-device, HttpOnly, Secure, SameSite=Lax, Path=/,
 *    no Domain (trusted-device token, login design 7.1). It is NOT a
 *    credential: it is read only for the login handler (app.js puts
 *    it in that route's ctx and null everywhere else), it never
 *    authenticates a request by itself, and a fresh one is issued
 *    only alongside a fresh session after password proof.
 * Secure defaults ON. Turning it off is an explicit dev-only opt-out
 * (SESSION_COOKIE_SECURE=false) and then the __Host- names are refused,
 * because a __Host- cookie without Secure is invalid and browsers drop
 * it silently — failing loud at startup beats a login that never sticks.
 *
 * CSRF token: base64url(HMAC-SHA256(key = session token, "csrf-v1")).
 * It is bound to the session, needs no server storage and no extra
 * secret: an attacker who cannot read the HttpOnly session cookie
 * cannot compute it, and a token minted for one session is useless for
 * another. Verification is constant-time. This requires session tokens
 * to be high-entropy (identity issues 32 random bytes); tokens shorter
 * than 32 chars or outside the cookie-safe charset are refused rather
 * than emitted as a malformed Set-Cookie.
 *
 * When CSRF is enforced (server.js): every state-changing non-public
 * request that carries the session cookie must present a matching
 * x-csrf-token, and any state-changing request with an Origin header
 * must be same-origin or CORS-allowlisted (login-CSRF / cross-site
 * form defence; public login/register rely on the Origin check so a
 * stale cookie can never lock a user out of signing in). Bearer
 * requests without the session cookie are not ambient credentials and
 * are exempt from the token check; signed webhooks
 * (public:signature-verified) are exempt from both.
 *
 * Duplicate-cookie rule (session design 2.1): the same cookie name
 * presented twice with the SAME value is that value; presented with
 * DIFFERENT values the cookie is ambiguous and invalid — no value is
 * picked by position. This holds for the session, CSRF and
 * trusted-device cookies alike: an ambiguous session cookie is a
 * presented-but-invalid credential (401, never a guess), an ambiguous
 * device cookie grants no lock exemption, and an ambiguous CSRF
 * cookie fails the CSRF check. A session token is accepted ONLY as
 * the session cookie; `Authorization: Bearer <session token>` is not
 * a credential path (session design 2.1, mobile transport deferred).
 */
import { createHmac, timingSafeEqual } from "node:crypto";

export const CSRF_HEADER = "x-csrf-token";
export const DEFAULT_SESSION_MAX_AGE_SECONDS = 30 * 24 * 60 * 60; // matches identity session TTL
const MAX_SESSION_MAX_AGE_SECONDS = 90 * 24 * 60 * 60;
// Trusted-device lifetime is the identity core's config
// (trustedDeviceTtlMs); the server only refuses absurd values rather
// than inventing its own lifetime.
const MAX_DEVICE_MAX_AGE_SECONDS = 366 * 24 * 60 * 60;
const TOKEN_RE = /^[A-Za-z0-9._~-]{32,512}$/;
const COOKIE_NAME_RE = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/;

export function normalizeSessionConfig(input = {}) {
  const secure = input.secure !== false;
  const sameSiteRaw = String(input.sameSite ?? "Lax");
  const sameSite = sameSiteRaw.charAt(0).toUpperCase() + sameSiteRaw.slice(1).toLowerCase();
  if (!["Lax", "Strict", "None"].includes(sameSite)) {
    throw new TypeError(`session sameSite must be Lax, Strict or None: ${input.sameSite}`);
  }
  if (sameSite === "None" && !secure) {
    throw new TypeError("session SameSite=None requires Secure cookies");
  }
  const cookieName = input.cookieName ?? (secure ? "__Host-session" : "session");
  const csrfCookieName = input.csrfCookieName ?? (secure ? "__Host-csrf" : "csrf");
  const deviceCookieName = input.deviceCookieName ?? (secure ? "__Host-device" : "device");
  for (const [label, name] of [
    ["cookieName", cookieName],
    ["csrfCookieName", csrfCookieName],
    ["deviceCookieName", deviceCookieName],
  ]) {
    if (typeof name !== "string" || !COOKIE_NAME_RE.test(name)) {
      throw new TypeError(`session ${label} is not a valid cookie name: ${name}`);
    }
    if (name.startsWith("__Host-") && !secure) {
      throw new TypeError(`session ${label} "${name}" uses __Host- but secure=false; browsers would drop it`);
    }
  }
  if (new Set([cookieName, csrfCookieName, deviceCookieName]).size !== 3) {
    throw new TypeError("session, csrf and device cookie names must all differ");
  }
  const maxAgeSeconds = input.maxAgeSeconds ?? DEFAULT_SESSION_MAX_AGE_SECONDS;
  if (!Number.isInteger(maxAgeSeconds) || maxAgeSeconds <= 0 || maxAgeSeconds > MAX_SESSION_MAX_AGE_SECONDS) {
    throw new TypeError(`session maxAgeSeconds must be an integer in 1..${MAX_SESSION_MAX_AGE_SECONDS}`);
  }
  return Object.freeze({ secure, sameSite, cookieName, csrfCookieName, deviceCookieName, maxAgeSeconds });
}

function cookieAttrs(config, { httpOnly, maxAgeSeconds }) {
  const parts = ["Path=/", `Max-Age=${maxAgeSeconds}`, `SameSite=${config.sameSite}`];
  if (config.secure) parts.push("Secure");
  if (httpOnly) parts.push("HttpOnly");
  return parts.join("; ");
}

export function assertSessionToken(token) {
  if (typeof token !== "string" || !TOKEN_RE.test(token)) {
    throw new Error("handler returned an invalid setSessionToken (need 32+ cookie-safe chars)");
  }
  return token;
}

function clampMaxAge(value, fallback) {
  if (value === undefined) return fallback;
  if (!Number.isInteger(value) || value <= 0 || value > MAX_SESSION_MAX_AGE_SECONDS) {
    throw new Error(`invalid sessionCookieMaxAgeSeconds: ${value}`);
  }
  return value;
}

/** Set-Cookie values for a fresh session + its bound CSRF token. */
export function sessionCookies(config, token, maxAgeSeconds) {
  assertSessionToken(token);
  const maxAge = clampMaxAge(maxAgeSeconds, config.maxAgeSeconds);
  return [
    `${config.cookieName}=${token}; ${cookieAttrs(config, { httpOnly: true, maxAgeSeconds: maxAge })}`,
    `${config.csrfCookieName}=${csrfTokenFor(token)}; ${cookieAttrs(config, { httpOnly: false, maxAgeSeconds: maxAge })}`,
  ];
}

function clearedCookie(config, name, { httpOnly, sameSite = config.sameSite }) {
  const expired = "Path=/; Max-Age=0; Expires=Thu, 01 Jan 1970 00:00:00 GMT";
  const tail = `; SameSite=${sameSite}${config.secure ? "; Secure" : ""}`;
  return `${name}=; ${expired}${tail}${httpOnly ? "; HttpOnly" : ""}`;
}

/** Set-Cookie values that clear both cookies (logout / closure). */
export function clearedSessionCookies(config) {
  return [
    clearedCookie(config, config.cookieName, { httpOnly: true }),
    clearedCookie(config, config.csrfCookieName, { httpOnly: false }),
  ];
}

/**
 * Set-Cookie value that clears the trusted-device cookie (session
 * design 2.6). Only password recovery and account closure clear it —
 * there the server-side trusted record dies, so the cookie would be a
 * dead token left in the browser. Ordinary logout keeps it: it is
 * the lock exemption for the next login, not a session. SameSite=Lax
 * mirrors how the cookie is issued (trustedDeviceCookie).
 */
export function clearedTrustedDeviceCookie(config) {
  return clearedCookie(config, config.deviceCookieName,
    { httpOnly: true, sameSite: "Lax" });
}

/**
 * Re-issue only the CSRF cookie (GET /api/v1/auth/csrf recovery).
 * maxAgeSeconds, when given, is the session's remaining lifetime: the
 * re-issued cookie must never outlive the session it is bound to (a
 * short not-remembered login must not regain a 30-day CSRF cookie).
 * Omitted only when the verifier cannot state an expiry, in which case
 * the configured default applies.
 */
export function csrfCookie(config, token, maxAgeSeconds) {
  const maxAge = clampMaxAge(maxAgeSeconds, config.maxAgeSeconds);
  return `${config.csrfCookieName}=${token}; ${cookieAttrs(config, { httpOnly: false, maxAgeSeconds: maxAge })}`;
}

export function assertTrustedDeviceToken(token) {
  if (typeof token !== "string" || !TOKEN_RE.test(token)) {
    throw new Error("handler returned an invalid setTrustedDeviceToken (need 32+ cookie-safe chars)");
  }
  return token;
}

/**
 * Set-Cookie value for a fresh trusted-device token (login design
 * 7.1). Same strictness as the session token: malformed token or a
 * missing/absurd Max-Age throws rather than emitting a cookie whose
 * lifetime disagrees with the core's stored record. SameSite is Lax
 * by design even when the session cookie is configured Strict: the
 * device cookie must ride along on a top-level navigation back to
 * the login page, and it grants nothing without the password.
 */
export function trustedDeviceCookie(config, token, maxAgeSeconds) {
  assertTrustedDeviceToken(token);
  if (!Number.isInteger(maxAgeSeconds) || maxAgeSeconds <= 0 ||
      maxAgeSeconds > MAX_DEVICE_MAX_AGE_SECONDS) {
    throw new Error(`invalid trustedDeviceMaxAgeSeconds: ${maxAgeSeconds}`);
  }
  const parts = ["Path=/", `Max-Age=${maxAgeSeconds}`, "SameSite=Lax"];
  if (config.secure) parts.push("Secure");
  parts.push("HttpOnly");
  return `${config.deviceCookieName}=${token}; ${parts.join("; ")}`;
}

export function csrfTokenFor(sessionToken) {
  return createHmac("sha256", sessionToken).update("csrf-v1").digest("base64url");
}

/** Constant-time check of a presented x-csrf-token against the session. */
export function verifyCsrfToken(sessionToken, presented) {
  if (typeof sessionToken !== "string" || sessionToken === "") return false;
  if (typeof presented !== "string" || presented === "") return false;
  const expected = Buffer.from(csrfTokenFor(sessionToken), "utf8");
  const given = Buffer.from(presented, "utf8");
  return expected.length === given.length && timingSafeEqual(expected, given);
}

/**
 * Presented state of one cookie name (session design 2.1): the same
 * name twice with the SAME value is that value; twice with DIFFERENT
 * values is ambiguous — the cookie is invalid and no value is picked
 * by position. Returns { present, ambiguous, value } with value null
 * unless exactly one distinct value was presented.
 */
export function presentedCookie(header, name) {
  const values = new Set();
  if (typeof header === "string") {
    for (const part of header.split(";")) {
      const eq = part.indexOf("=");
      if (eq <= 0) continue;
      if (part.slice(0, eq).trim() !== name) continue;
      let value = part.slice(eq + 1).trim();
      if (value.length >= 2 && value.startsWith('"') && value.endsWith('"')) value = value.slice(1, -1);
      try { value = decodeURIComponent(value); } catch { /* keep raw */ }
      values.add(value);
    }
  }
  if (values.size === 0) return { present: false, ambiguous: false, value: null };
  if (values.size > 1) return { present: true, ambiguous: true, value: null };
  return { present: true, ambiguous: false, value: [...values][0] };
}

/**
 * Parse a Cookie header into a plain object. A name presented with
 * differing values is ambiguous (2.1) and omitted entirely — callers
 * that must distinguish "absent" from "ambiguous" (the credential
 * boundary) use presentedCookie() instead.
 */
export function parseCookies(header) {
  const out = {};
  if (typeof header !== "string") return out;
  const seen = new Map(); // name -> Set of distinct values
  for (const part of header.split(";")) {
    const eq = part.indexOf("=");
    if (eq <= 0) continue;
    const name = part.slice(0, eq).trim();
    if (!name) continue;
    let value = part.slice(eq + 1).trim();
    if (value.length >= 2 && value.startsWith('"') && value.endsWith('"')) value = value.slice(1, -1);
    try { value = decodeURIComponent(value); } catch { /* keep raw */ }
    if (!seen.has(name)) seen.set(name, new Set());
    seen.get(name).add(value);
  }
  for (const [name, values] of seen) {
    if (values.size === 1) out[name] = [...values][0];
  }
  return out;
}

export function sessionTokenFromHeaders(headers, config) {
  const token = parseCookies(headers?.cookie)[config.cookieName];
  return typeof token === "string" && token !== "" ? token : null;
}

/**
 * Presented trusted-device token, or null. Shape-checked here so a
 * malformed value is indistinguishable from an absent cookie and
 * never reaches the identity core. Callers must expose this ONLY to
 * the login handler (app.js): on every other route the device
 * cookie grants nothing.
 */
export function trustedDeviceTokenFromHeaders(headers, config) {
  const token = parseCookies(headers?.cookie)[config.deviceCookieName];
  return typeof token === "string" && TOKEN_RE.test(token) ? token : null;
}
