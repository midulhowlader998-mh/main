import { SsoError, fail } from "./errors.js";

/**
 * Framework-agnostic route handler. The host app adapts its framework's
 * request to { method, path, query, body, headers, authUserId,
 * reauthenticated } and writes back { status, body, headers }.
 * `authUserId` is the platform session user (owner for client management,
 * end user for authorize/consent) — this module never authenticates
 * passwords itself. `reauthenticated` is HOST-asserted only (true right
 * after a fresh login, to satisfy prompt=login); it is never read from
 * query/body, so a client cannot forge it.
 *
 *   POST   /sso/clients                  register client (secret shown once)
 *   GET    /sso/clients                  list own clients
 *   PATCH  /sso/clients/:id              update name/redirects/scopes
 *   POST   /sso/clients/:id/rotate-secret
 *   POST   /sso/clients/:id/disable      revokes all its tokens
 *   POST   /sso/clients/:id/enable
 *   GET    /sso/authorize                validate; consent descriptor or,
 *                                        with prior consent, code+redirectTo
 *   POST   /sso/authorize/approve        consent granted -> code+redirectTo
 *   POST   /sso/authorize/deny           -> access_denied redirectTo
 *   POST   /sso/token                    authorization_code | refresh_token
 *   POST   /sso/revoke                   RFC 7009 (always 200 on success)
 *   POST   /sso/introspect               RFC 7662 (confidential clients)
 *   GET    /sso/userinfo                 Bearer access token -> claims
 *   GET    /sso/consents                 apps the user has authorized
 *   DELETE /sso/consents/:clientId       withdraw consent + kill tokens
 *
 * Client authentication: HTTP Basic (client_id:client_secret) preferred,
 * or client_id/client_secret in the form body (public clients: id only).
 */
export function createSsoRoutes(service) {
  return async function handle({ method, path, query = {}, body = {}, headers = {}, authUserId = null, reauthenticated = false } = {}) {
    try {
      const seg = String(path).split("/").filter(Boolean);
      if (seg[0] !== "sso") fail("NOT_FOUND", "not found", { status: 404 });
      const route = `${method} /${seg.slice(1).join("/")}`;
      const clientAuth = parseClientAuth(headers, body);

      switch (true) {
        case route === "POST /clients":
          return ok(201, await service.registerClient(requireAuth(authUserId), body));
        case route === "GET /clients":
          return ok(200, { clients: service.listClients(requireAuth(authUserId)) });
        case method === "PATCH" && seg[1] === "clients" && seg.length === 3:
          return ok(200, { client: await service.updateClient(requireAuth(authUserId), seg[2], body) });
        case method === "POST" && seg[1] === "clients" && seg[3] === "rotate-secret":
          return ok(200, await service.rotateClientSecret(requireAuth(authUserId), seg[2]));
        case method === "POST" && seg[1] === "clients" && seg[3] === "disable":
          return ok(200, await service.disableClient(requireAuth(authUserId), seg[2]));
        case method === "POST" && seg[1] === "clients" && seg[3] === "enable":
          return ok(200, { client: await service.enableClient(requireAuth(authUserId), seg[2]) });

        case route === "GET /authorize":
          return ok(200, await service.authorizeRequest(
            { ...authorizeParams(query), userId: authUserId, reauthenticated: reauthenticated === true }));
        case route === "POST /authorize/approve":
          return ok(200, await service.approveConsent(
            { ...authorizeParams(body), userId: requireAuth(authUserId),
              reauthenticated: reauthenticated === true,
              grantedScopes: body.granted_scopes ?? body.grantedScopes }));
        case route === "POST /authorize/deny":
          return ok(200, await service.denyConsent(
            { ...authorizeParams(body), userId: requireAuth(authUserId) }));

        case route === "POST /token":
          return ok(200, await service.token({
            grantType: body.grant_type ?? body.grantType,
            code: body.code,
            redirectUri: body.redirect_uri ?? body.redirectUri,
            codeVerifier: body.code_verifier ?? body.codeVerifier,
            refreshToken: body.refresh_token ?? body.refreshToken,
            scope: body.scope,
            ...clientAuth,
          }), { "cache-control": "no-store", pragma: "no-cache" });
        case route === "POST /revoke":
          await service.revoke({ token: body.token, ...clientAuth });
          return ok(200, {}); // RFC 7009: 200 even for unknown tokens
        case route === "POST /introspect":
          return ok(200, service.introspect({ token: body.token, ...clientAuth }));
        case route === "GET /userinfo":
          return ok(200, await service.userinfo(parseBearer(headers)));
        case route === "GET /consents":
          return ok(200, { consents: service.listConsents(requireAuth(authUserId)) });
        case method === "DELETE" && seg[1] === "consents" && seg.length === 3:
          return ok(200, await service.revokeConsent(requireAuth(authUserId), seg[2]));
        default:
          fail("NOT_FOUND", `no route for ${method} ${path}`, { status: 404 });
      }
    } catch (err) {
      if (err instanceof SsoError) {
        const headers = err.oauthError === "invalid_client"
          ? { "www-authenticate": 'Basic realm="sso"' } : {};
        return { status: err.status, body: err.toWire(), headers };
      }
      throw err;
    }
  };
}

const ok = (status, body, headers = {}) => ({ status, body, headers });

function requireAuth(authUserId) {
  if (!authUserId)
    fail("LOGIN_REQUIRED", "a signed-in platform session is required",
      { oauthError: "login_required", status: 401 });
  return authUserId;
}

function authorizeParams(src) {
  return {
    clientId: src.client_id ?? src.clientId,
    redirectUri: src.redirect_uri ?? src.redirectUri,
    responseType: src.response_type ?? src.responseType ?? "code",
    scope: src.scope,
    state: src.state,
    nonce: src.nonce,
    codeChallenge: src.code_challenge ?? src.codeChallenge,
    codeChallengeMethod: src.code_challenge_method ?? src.codeChallengeMethod,
    prompt: src.prompt,
  };
}

function parseClientAuth(headers, body) {
  const auth = headers.authorization ?? headers.Authorization;
  if (typeof auth === "string" && auth.toLowerCase().startsWith("basic ")) {
    const decoded = Buffer.from(auth.slice(6), "base64").toString("utf8");
    const idx = decoded.indexOf(":");
    if (idx >= 0) {
      return {
        clientId: decodeURIComponent(decoded.slice(0, idx)),
        clientSecret: decodeURIComponent(decoded.slice(idx + 1)),
      };
    }
  }
  return {
    clientId: body.client_id ?? body.clientId,
    clientSecret: body.client_secret ?? body.clientSecret,
  };
}

function parseBearer(headers) {
  const auth = headers.authorization ?? headers.Authorization;
  if (typeof auth === "string" && auth.toLowerCase().startsWith("bearer "))
    return auth.slice(7).trim();
  return null;
}
