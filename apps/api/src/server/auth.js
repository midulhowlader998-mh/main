/**
 * Auth stub — honest by construction.
 *
 * There is NO session verifier, user store, or token issuer wired into
 * this server yet, so this module never authenticates anyone:
 *  - no credentials presented      -> 401 UNAUTHENTICATED
 *  - credentials presented         -> 501 AUTH_NOT_CONFIGURED
 *    (we cannot verify them, and pretending otherwise would be a lie)
 *  - login / register / logout     -> 501 AUTH_NOT_CONFIGURED
 *    (no cookie is set, no token is issued, no account is created)
 *
 * Spoofable identity headers (x-user-id, x-actor-id, ...) are ignored
 * entirely; identity may only ever come from a verified session.
 *
 * To go live, inject a real verifier via createApp({ authVerifier })
 * where authVerifier(headers) resolves to { accountId } or null.
 * Until then `configured` stays false and /health/ready stays 503.
 */
import { httpError } from "./errors.js";

const CREDENTIAL_HEADERS = ["authorization", "cookie"];

export function createAuthStub({ verifier = null } = {}) {
  const configured = typeof verifier === "function";

  function presentedCredentials(headers = {}) {
    return CREDENTIAL_HEADERS.some((h) => typeof headers[h] === "string" && headers[h].trim() !== "");
  }

  /**
   * Resolve the caller. With no verifier this ALWAYS returns
   * { authenticated: false, accountId: null, reason }.
   */
  async function authenticate(headers = {}) {
    if (!configured) {
      return {
        authenticated: false,
        accountId: null,
        reason: presentedCredentials(headers) ? "auth_not_configured" : "no_credentials",
      };
    }
    const result = await verifier(headers);
    if (result && typeof result.accountId === "string" && result.accountId !== "") {
      return { authenticated: true, accountId: result.accountId, reason: "verified" };
    }
    return { authenticated: false, accountId: null, reason: "invalid_credentials" };
  }

  /** Gate for any non-public route. Throws the honest error above. */
  async function requireAuth(headers = {}) {
    const auth = await authenticate(headers);
    if (auth.authenticated) return auth;
    if (auth.reason === "auth_not_configured") throw httpError.authNotConfigured();
    throw httpError.unauthenticated();
  }

  return { configured, authenticate, requireAuth, presentedCredentials };
}

/**
 * Built-in auth endpoints. They exist so clients get a truthful,
 * machine-readable answer instead of a 404 that looks like a typo —
 * and so nobody mistakes this stub for a working login.
 */
export function authRoutes(auth) {
  const notConfigured = async () => { throw httpError.authNotConfigured(); };
  return [
    { method: "POST", path: "/api/v1/auth/login", permission: "public", handler: notConfigured },
    { method: "POST", path: "/api/v1/auth/register", permission: "public", handler: notConfigured },
    { method: "POST", path: "/api/v1/auth/logout", permission: "public", handler: notConfigured },
    {
      method: "GET",
      path: "/api/v1/auth/me",
      permission: "authenticated",
      handler: async (ctx) => ({ status: 200, body: { accountId: ctx.accountId } }),
    },
    {
      method: "GET",
      path: "/api/v1/me",
      permission: "authenticated",
      handler: async (ctx) => ({ status: 200, body: { accountId: ctx.accountId } }),
    },
  ];
}
