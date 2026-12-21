/**
 * Authentication boundary.
 *
 * There is still NO session verifier wired by default, so without one
 * this module never authenticates anyone:
 *  - no credentials presented      -> 401 UNAUTHENTICATED
 *  - credentials presented         -> 501 AUTH_NOT_CONFIGURED
 *    (we cannot verify them, and pretending otherwise would be a lie)
 *  - login / register / logout     -> 501 AUTH_NOT_CONFIGURED
 *    (no cookie is set, no token is issued, no account is created)
 *
 * Wave 10: server/wiring.js injects the real identity verifier, so the
 * default `node server.js` entry authenticates for real; createApp()
 * without a verifier keeps the honest stub above.
 *
 * To go live, inject a real verifier via createApp({ authVerifier }):
 *   authVerifier(headers, { sessionToken, authMethod })
 *     -> { accountId, tenantId?, permissions?, sessionId? } | null
 * `sessionToken` is the value of the session cookie (session.js) when
 * present — verify THAT (e.g. identity.authenticate(sessionToken));
 * `authMethod` is "cookie" when the session cookie is present (even if
 * an Authorization header also rode along: ambient cookie auth wins, so
 * CSRF applies), else "bearer" when Authorization is present, else null.
 * tenantId/permissions are trusted ONLY because the verifier derived
 * them from the verified session — identity headers/body/query are
 * never consulted (x-user-id, x-tenant-id, ... are ignored entirely).
 */
import { httpError } from "./errors.js";
import { sanitizePermissions } from "./permissions.js";
import { normalizeSessionConfig, presentedCookie, csrfTokenFor } from "./session.js";

export function createAuth({ verifier = null, session = undefined } = {}) {
  const configured = typeof verifier === "function";
  const sessionConfig = normalizeSessionConfig(session);

  function credentialContext(headers = {}) {
    // Duplicate-cookie rule (session design 2.1): the session cookie
    // presented twice with differing values is ambiguous — an
    // invalid credential, never a guess at which value is real. It
    // still counts as a presented cookie credential (authMethod
    // "cookie", so a Bearer header riding along cannot bypass it),
    // but sessionToken stays null and authenticate() refuses it
    // without consulting the verifier. The same value twice is
    // simply that value. An ambiguous CSRF cookie likewise fails
    // the CSRF check in app.js (csrfCookieAmbiguous).
    const sessionCookie = presentedCookie(headers?.cookie, sessionConfig.cookieName);
    const csrfCookie = presentedCookie(headers?.cookie, sessionConfig.csrfCookieName);
    const sessionToken = !sessionCookie.ambiguous &&
      typeof sessionCookie.value === "string" && sessionCookie.value !== ""
      ? sessionCookie.value : null;
    const hasBearer = typeof headers.authorization === "string" && headers.authorization.trim() !== "";
    return {
      sessionToken,
      sessionCookieAmbiguous: sessionCookie.ambiguous,
      csrfCookieAmbiguous: csrfCookie.ambiguous,
      authMethod: sessionToken || sessionCookie.ambiguous ? "cookie"
        : hasBearer ? "bearer" : null,
    };
  }

  function presentedCredentials(headers = {}) {
    return credentialContext(headers).authMethod !== null;
  }

  /**
   * Resolve the caller. With no verifier this ALWAYS returns
   * { authenticated: false, accountId: null, reason }.
   */
  async function authenticate(headers = {}) {
    const { sessionToken, authMethod, sessionCookieAmbiguous } = credentialContext(headers);
    const base = {
      authenticated: false, accountId: null, tenantId: null, permissions: undefined,
      sessionId: null, authMethod, sessionToken, sessionExpiresAt: null,
      stepUpVerifiedAt: null,
    };
    if (!configured) {
      return { ...base, reason: authMethod ? "auth_not_configured" : "no_credentials" };
    }
    if (!authMethod) return { ...base, reason: "no_credentials" };
    // Ambiguous session cookie (2.1): invalid credential, plain 401,
    // the verifier is never asked to guess between the two values.
    if (sessionCookieAmbiguous) return { ...base, reason: "invalid_credentials" };
    const result = await verifier(headers, { sessionToken, authMethod });
    if (result && typeof result.accountId === "string" && result.accountId !== "") {
      return {
        authenticated: true,
        accountId: result.accountId,
        tenantId: typeof result.tenantId === "string" && result.tenantId !== "" ? result.tenantId : null,
        // undefined (verifier carries no grants) stays distinguishable
        // from [] (verified session with no grants) for deny reasons.
        permissions: result.permissions === undefined ? undefined : sanitizePermissions(result.permissions),
        sessionId: typeof result.sessionId === "string" ? result.sessionId : null,
        // Stored session expiry when the verifier states one; the CSRF
        // re-issue caps its cookie Max-Age at the remaining lifetime.
        sessionExpiresAt:
          typeof result.sessionExpiresAt === "string" &&
          !Number.isNaN(Date.parse(result.sessionExpiresAt))
            ? result.sessionExpiresAt
            : null,
        // Session-bound step-up stamp (SEC-03), verifier-asserted only.
        stepUpVerifiedAt:
          typeof result.stepUpVerifiedAt === "string" &&
          !Number.isNaN(Date.parse(result.stepUpVerifiedAt))
            ? result.stepUpVerifiedAt
            : null,
        authMethod,
        sessionToken,
        reason: "verified",
      };
    }
    return { ...base, reason: "invalid_credentials" };
  }

  /** Gate for any non-public route. Throws the honest error above. */
  async function requireAuth(headers = {}) {
    const auth = await authenticate(headers);
    if (auth.authenticated) return auth;
    if (auth.reason === "auth_not_configured") throw httpError.authNotConfigured();
    throw httpError.unauthenticated();
  }

  return { configured, sessionConfig, authenticate, requireAuth, presentedCredentials, credentialContext };
}

/** Back-compat name from Wave 8. */
export const createAuthStub = createAuth;

/**
 * Built-in auth endpoints. They exist so clients get a truthful,
 * machine-readable answer instead of a 404 that looks like a typo —
 * and so nobody mistakes this stub for a working login. When the
 * identity module is wired (its own /api/v1/auth/login), create the app
 * with builtinAuthRoutes: false so the routes do not collide.
 */
export function authRoutes(auth) {
  const notConfigured = async () => { throw httpError.authNotConfigured(); };
  return [
    { method: "POST", path: "/api/v1/auth/login", permission: "public", handler: notConfigured },
    { method: "POST", path: "/api/v1/auth/register", permission: "public", handler: notConfigured },
    { method: "POST", path: "/api/v1/auth/logout", permission: "public", handler: notConfigured },
    ...sessionRoutes(auth),
  ];
}

/**
 * Session introspection routes that stay valid once a real verifier is
 * wired (identity owns login/register/logout then): who am I, and CSRF
 * token re-issue. createApp({ builtinAuthRoutes: "session" }) mounts
 * only these.
 */
export function sessionRoutes(auth) {
  const me = async (ctx) => ({
    status: 200,
    body: { accountId: ctx.accountId, tenantId: ctx.tenantId ?? null, authMethod: ctx.authMethod ?? null },
  });
  return [
    { method: "GET", path: "/api/v1/auth/me", permission: "authenticated", handler: me },
    { method: "GET", path: "/api/v1/me", permission: "authenticated", handler: me },
    {
      // CSRF token recovery for cookie sessions whose csrf cookie was
      // lost/cleared: re-issues the session-bound token. Bearer callers
      // need none (not ambient) and are told so, honestly.
      method: "GET",
      path: "/api/v1/auth/csrf",
      permission: "authenticated",
      handler: async (ctx) => {
        if (ctx.authMethod !== "cookie" || !ctx.sessionToken) {
          return { status: 200, body: { csrfToken: null, required: false } };
        }
        const csrfToken = csrfTokenFor(ctx.sessionToken);
        const result = { status: 200, body: { csrfToken, required: true }, setCsrfToken: csrfToken };
        // Cap the re-issued cookie at the session's remaining life:
        // remember-me and short sessions alike, it dies with the session.
        const expiresMs = Date.parse(ctx.sessionExpiresAt ?? "");
        if (!Number.isNaN(expiresMs)) {
          result.csrfCookieMaxAgeSeconds = Math.max(
            1, Math.ceil((expiresMs - Date.now()) / 1000));
        }
        return result;
      },
    },
  ];
}
