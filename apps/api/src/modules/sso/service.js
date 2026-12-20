import { generateId, hashSecret, randomToken, secretMatches, verifyPkce } from "./crypto.js";
import {
  fail, invalidClient, invalidGrant, invalidScope, unauthorizedClient,
} from "./errors.js";
import { KillSwitch } from "./kill-switch.js";
import {
  assertScopesWithin, claimsForScopes, describeScopes, parseScopes,
} from "./scopes.js";
import { SsoStore } from "./store.js";
import {
  requireId, validateClientName, validateCodeChallenge, validateCodeVerifier,
  validateOpaqueParam, validatePrompt, validatePublicUrl, validateRedirectUris,
} from "./validation.js";

export const CLIENT_TYPES = Object.freeze(["confidential", "public"]);
export const GRANT_TYPES = Object.freeze(["authorization_code", "refresh_token"]);

const iso = (ms) => new Date(ms).toISOString();

/**
 * "Login with platform" for third-party sites: OAuth 2.0 authorization-code
 * flow with mandatory PKCE (S256), explicit per-scope user consent, opaque
 * access/refresh tokens hashed at rest, refresh rotation with reuse
 * detection, and exact-match redirect URIs.
 *
 * The user's password is never involved: the third party never sees it, no
 * password grant exists, and userinfo releases only consented claims.
 * Honest scope: this is OAuth 2.0 + a userinfo endpoint, NOT a certified
 * OpenID Connect provider — there is no signed id_token, JWKS or discovery
 * document yet (see README). The `openid` scope means "release `sub`".
 */
export class SsoService {
  constructor({
    store = new SsoStore(),
    killSwitch = new KillSwitch(),
    now = () => Date.now(),
    codeTtlMs = 5 * 60_000,
    accessTokenTtlMs = 60 * 60_000,
    refreshTokenTtlMs = 30 * 24 * 60 * 60_000,
    refreshFamilyTtlMs = 90 * 24 * 60 * 60_000,
    consentTtlMs = 180 * 24 * 60 * 60_000,
    trustedIntrospectClientIds = [],
    userProfileProvider = null,
  } = {}) {
    for (const [name, v, lo, hi] of [
      ["codeTtlMs", codeTtlMs, 30_000, 10 * 60_000],
      ["accessTokenTtlMs", accessTokenTtlMs, 60_000, 24 * 60 * 60_000],
      ["refreshTokenTtlMs", refreshTokenTtlMs, 60 * 60_000, 90 * 24 * 60 * 60_000],
      ["refreshFamilyTtlMs", refreshFamilyTtlMs, refreshTokenTtlMs, 365 * 24 * 60 * 60_000],
      ["consentTtlMs", consentTtlMs, 60_000, 365 * 24 * 60 * 60_000],
    ]) {
      if (!Number.isFinite(v) || v < lo || v > hi)
        fail("INVALID_CONFIG", `${name} must be between ${lo} and ${hi} ms`);
    }
    this.store = store;
    this.killSwitch = killSwitch;
    this.now = now;
    this.codeTtlMs = codeTtlMs;
    this.accessTokenTtlMs = accessTokenTtlMs;
    this.refreshTokenTtlMs = refreshTokenTtlMs;
    this.refreshFamilyTtlMs = refreshFamilyTtlMs;
    this.consentTtlMs = consentTtlMs;
    if (!Array.isArray(trustedIntrospectClientIds) ||
        trustedIntrospectClientIds.some((id) => typeof id !== "string" || !id))
      fail("INVALID_CONFIG", "trustedIntrospectClientIds must be an array of client ids");
    // Resource servers (not token-issuing clients) allowed to introspect
    // other clients' tokens. Empty by default: own-client only.
    this.trustedIntrospectClientIds = new Set(trustedIntrospectClientIds);
    this.userProfileProvider = userProfileProvider;
  }

  #audit(type, fields = {}) {
    // Audit never records codes, tokens, secrets or their hashes.
    this.store.log({ type, at: iso(this.now()), ...fields });
  }

  // ---------------------------------------------------------------- clients
  registerClient(ownerId, {
    name, clientType = "confidential", redirectUris, allowedScopes,
    homepageUrl = null, logoUrl = null,
  } = {}) {
    this.killSwitch.assertEnabled("clientRegistration");
    requireId(ownerId, "ownerId");
    if (!CLIENT_TYPES.includes(clientType))
      fail("INVALID_CLIENT_TYPE", `clientType must be one of: ${CLIENT_TYPES.join(", ")}`);
    const scopes = parseScopes(allowedScopes);
    if (!scopes.includes("openid"))
      invalidScope("allowedScopes must include openid (this is a login service)");
    const clientSecret = clientType === "confidential" ? randomToken(32) : null;
    const client = {
      clientId: generateId("sso_client"),
      ownerId,
      name: validateClientName(name),
      clientType,
      secretHash: clientSecret ? hashSecret(clientSecret) : null,
      redirectUris: validateRedirectUris(redirectUris),
      allowedScopes: scopes,
      homepageUrl: validatePublicUrl(homepageUrl, "homepageUrl"),
      logoUrl: validatePublicUrl(logoUrl, "logoUrl"),
      status: "active",
      createdAt: iso(this.now()),
      updatedAt: iso(this.now()),
    };
    this.store.putClient(client);
    this.#audit("client_registered", { clientId: client.clientId, ownerId, clientType });
    // The secret is returned exactly once, here; only its hash is stored.
    return { client: this.#publicClient(client), clientSecret, secretShownOnce: clientSecret !== null };
  }

  #publicClient(client) {
    const { secretHash, ...rest } = client;
    return structuredClone(rest);
  }

  #ownedClient(ownerId, clientId) {
    requireId(ownerId, "ownerId");
    const client = this.store.getClient(clientId);
    if (!client || client.ownerId !== ownerId)
      fail("CLIENT_NOT_FOUND", "client not found", { status: 404 });
    return client;
  }

  listClients(ownerId) {
    requireId(ownerId, "ownerId");
    return this.store.listClientsByOwner(ownerId).map((c) => this.#publicClient(c));
  }

  getClient(ownerId, clientId) {
    return this.#publicClient(this.#ownedClient(ownerId, clientId));
  }

  updateClient(ownerId, clientId, patch = {}) {
    const client = this.#ownedClient(ownerId, clientId);
    if (patch.name !== undefined) client.name = validateClientName(patch.name);
    if (patch.redirectUris !== undefined) {
      client.redirectUris = validateRedirectUris(patch.redirectUris);
      // SEC-10: a code bound to a now-deregistered redirect URI dies too.
      for (const c of this.store.codesWhere(
        (c) => c.clientId === clientId && !client.redirectUris.includes(c.redirectUri)))
        this.#revokeCodeRecord(c, "redirect_uri_removed");
    }
    if (patch.homepageUrl !== undefined)
      client.homepageUrl = validatePublicUrl(patch.homepageUrl, "homepageUrl");
    if (patch.logoUrl !== undefined)
      client.logoUrl = validatePublicUrl(patch.logoUrl, "logoUrl");
    if (patch.allowedScopes !== undefined) {
      const scopes = parseScopes(patch.allowedScopes);
      if (!scopes.includes("openid")) invalidScope("allowedScopes must include openid");
      client.allowedScopes = scopes;
      // Narrowing what a client may hold revokes tokens AND unused codes
      // that now exceed it (SEC-10: codes used to survive and exchange
      // into the old, wider scope).
      for (const t of this.store.tokensWhere(
        (t) => t.clientId === clientId && !t.revokedAt &&
          t.scopes.some((s) => !scopes.includes(s))))
        this.#revokeTokenRecord(t, "scope_narrowed");
      for (const c of this.store.codesWhere(
        (c) => c.clientId === clientId &&
          c.scopes.some((s) => !scopes.includes(s))))
        this.#revokeCodeRecord(c, "scope_narrowed");
    }
    client.updatedAt = iso(this.now());
    this.#audit("client_updated", { clientId, ownerId });
    return this.#publicClient(client);
  }

  /** Immediate rotation: the old secret stops working at once. Shown once. */
  rotateClientSecret(ownerId, clientId) {
    const client = this.#ownedClient(ownerId, clientId);
    if (client.clientType !== "confidential")
      fail("PUBLIC_CLIENT", "public clients have no secret to rotate (PKCE is their proof)");
    const clientSecret = randomToken(32);
    client.secretHash = hashSecret(clientSecret);
    client.updatedAt = iso(this.now());
    this.#audit("client_secret_rotated", { clientId, ownerId });
    return { clientId, clientSecret, secretShownOnce: true };
  }

  /** Disable: blocks authorize/token and revokes every live token + code. */
  disableClient(ownerId, clientId) {
    const client = this.#ownedClient(ownerId, clientId);
    client.status = "disabled";
    client.updatedAt = iso(this.now());
    let revoked = 0;
    for (const t of this.store.tokensWhere((t) => t.clientId === clientId && !t.revokedAt)) {
      this.#revokeTokenRecord(t, "client_disabled"); revoked += 1;
    }
    // SEC-10: unused codes die with the client — re-enabling must not
    // resurrect a code minted before the disable.
    let codesRevoked = 0;
    for (const c of this.store.codesWhere((c) => c.clientId === clientId))
      if (this.#revokeCodeRecord(c, "client_disabled")) codesRevoked += 1;
    this.#audit("client_disabled", { clientId, ownerId, tokensRevoked: revoked, codesRevoked });
    return { client: this.#publicClient(client), tokensRevoked: revoked, codesRevoked };
  }

  enableClient(ownerId, clientId) {
    const client = this.#ownedClient(ownerId, clientId);
    client.status = "active";
    client.updatedAt = iso(this.now());
    this.#audit("client_enabled", { clientId, ownerId });
    return this.#publicClient(client);
  }

  /**
   * Authenticate a client at the token/revoke/introspect endpoints.
   * Confidential clients must present their secret; public clients have
   * none and rely on PKCE (code flow) / token possession (refresh).
   */
  #authenticateClient(clientId, clientSecret) {
    const client = typeof clientId === "string" ? this.store.getClient(clientId) : null;
    if (!client) invalidClient("unknown client");
    if (client.status !== "active") unauthorizedClient("client is disabled");
    if (client.clientType === "confidential" && !secretMatches(clientSecret, client.secretHash))
      invalidClient();
    return client;
  }

  // ------------------------------------------------------------ authorize
  /**
   * Validate an authorization request end-to-end (client, exact redirect
   * URI, response_type=code only, mandatory PKCE S256, scopes inside the
   * client's allowance). Returns one of:
   *  { status: "login_required" }                    no authenticated user,
   *        or prompt=login without a fresh re-authentication (SEC-10: the
   *        host re-authenticates the user, then retries with the
   *        host-asserted `reauthenticated: true` — never a client param)
   *  { status: "consent_required", consent: {...} }  show the consent screen
   *  { status: "approved", code, redirectTo, ... }   prior consent covers it
   * Errors before redirect-URI validation are thrown, never redirected —
   * an unvalidated redirect target must never receive anything.
   */
  authorizeRequest(params = {}) {
    this.killSwitch.assertEnabled("authorization");
    const req = this.#validateAuthorizeParams(params);
    if (!params.userId) return { status: "login_required", client: this.#consentClient(req.client) };
    requireId(params.userId, "userId");
    // prompt=login: prior consent/session is never enough — no code (and
    // no consent screen shortcut) until the host proves a fresh login.
    if (req.prompt?.includes("login") && params.reauthenticated !== true)
      return { status: "login_required", prompt: "login", client: this.#consentClient(req.client) };
    const consent = this.store.getConsent(params.userId, req.client.clientId);
    const covered = consent &&
      req.scopes.every((s) => this.#consentScopeLive(consent, s));
    if (covered && !req.prompt?.includes("consent"))
      return this.#issueCode(params.userId, req);
    if (req.prompt?.includes("none")) {
      return {
        status: "error", error: "consent_required",
        redirectTo: this.#redirectWith(req.redirectUri,
          { error: "consent_required", state: req.state }),
      };
    }
    return {
      status: "consent_required",
      consent: {
        client: this.#consentClient(req.client),
        scopes: describeScopes(req.scopes),
        redirectUri: req.redirectUri,
        state: req.state,
        stateMissing: false, // state is mandatory (SEC-10); kept for descriptor compat
      },
    };
  }

  // Consent expires per scope: each granted scope is live only until its own
  // expiry, so approving one scope never extends another, and a scope that
  // was narrowed away and later re-requested needs fresh consent once its
  // original grant has expired. Legacy records without expiry fail closed.
  #consentScopeLive(consent, scope) {
    if (!consent?.scopes?.includes(scope)) return false;
    const exp = consent.scopeExpiresAt?.[scope] ?? consent.expiresAt;
    return typeof exp === "string" && Date.parse(exp) > this.now();
  }
  #liveConsentScopes(consent) {
    return (consent?.scopes ?? []).filter((s) => this.#consentScopeLive(consent, s));
  }

  /**
   * User approved on the consent screen. Every parameter is re-validated
   * from scratch (the descriptor handed to the UI is never trusted), the
   * granted scopes may be a subset of what was requested, and only then is
   * a code minted and consent remembered.
   */
  approveConsent(params = {}) {
    this.killSwitch.assertEnabled("authorization");
    requireId(params.userId, "userId");
    const req = this.#validateAuthorizeParams(params);
    // prompt=login cannot be satisfied by clicking consent: re-authenticate
    // first (host-asserted), and record no consent until then.
    if (req.prompt?.includes("login") && params.reauthenticated !== true)
      return { status: "login_required", prompt: "login", client: this.#consentClient(req.client) };
    const granted = params.grantedScopes === undefined
      ? req.scopes : parseScopes(params.grantedScopes);
    assertScopesWithin(granted, req.scopes, "authorization request");
    if (!granted.includes("openid"))
      invalidScope("openid cannot be dropped from a login consent");
    const existing = this.store.getConsent(params.userId, req.client.clientId);
    const liveExisting = existing ? this.#liveConsentScopes(existing) : [];
    const scopeExpiresAt = {};
    for (const s of liveExisting)
      scopeExpiresAt[s] = existing.scopeExpiresAt?.[s] ?? existing.expiresAt;
    const expiresAt = iso(this.now() + this.consentTtlMs);
    for (const s of granted) scopeExpiresAt[s] = expiresAt;
    const scopes = [...new Set([...liveExisting, ...granted])];
    this.store.putConsent({
      userId: params.userId,
      clientId: req.client.clientId,
      scopes,
      scopeExpiresAt,
      expiresAt: iso(Math.max(...scopes.map((s) => Date.parse(scopeExpiresAt[s])))),
      grantedAt: liveExisting.length ? existing.grantedAt : iso(this.now()),
      updatedAt: iso(this.now()),
    });
    this.#audit("consent_granted",
      { userId: params.userId, clientId: req.client.clientId, scopes: granted });
    return this.#issueCode(params.userId, { ...req, scopes: granted });
  }

  denyConsent(params = {}) {
    this.killSwitch.assertEnabled("authorization");
    requireId(params.userId, "userId");
    const req = this.#validateAuthorizeParams(params);
    this.#audit("authorize_denied", { userId: params.userId, clientId: req.client.clientId });
    return {
      status: "denied", error: "access_denied",
      redirectTo: this.#redirectWith(req.redirectUri,
        { error: "access_denied", state: req.state }),
    };
  }

  #validateAuthorizeParams({
    clientId, redirectUri, responseType = "code", scope, state, nonce,
    codeChallenge, codeChallengeMethod, prompt,
  } = {}) {
    const client = typeof clientId === "string" ? this.store.getClient(clientId) : null;
    if (!client) fail("UNKNOWN_CLIENT", "unknown client_id", { status: 400 });
    if (client.status !== "active") unauthorizedClient("client is disabled");
    // Exact string match only. No normalization, no prefix, no wildcards.
    if (typeof redirectUri !== "string" || !client.redirectUris.includes(redirectUri))
      fail("REDIRECT_URI_MISMATCH",
        "redirect_uri does not exactly match a registered redirect URI");
    if (responseType !== "code")
      fail("UNSUPPORTED_RESPONSE_TYPE",
        "only response_type=code is supported (no implicit/hybrid flows)",
        { oauthError: "unsupported_response_type" });
    const scopes = scope === undefined || scope === null || scope === ""
      ? ["openid"] : parseScopes(scope);
    assertScopesWithin(scopes, client.allowedScopes);
    // SEC-10: state is mandatory (login-CSRF defence) — a missing/empty
    // state is an invalid request, not a flag on the consent screen.
    const cleanState = validateOpaqueParam(state, "state");
    if (cleanState === null || cleanState.trim() === "")
      fail("STATE_REQUIRED",
        "state is required (unguessable value, echoed back for CSRF verification)");
    return {
      client,
      redirectUri,
      scopes,
      state: cleanState,
      nonce: validateOpaqueParam(nonce, "nonce"),
      codeChallenge: validateCodeChallenge(codeChallenge, codeChallengeMethod),
      prompt: validatePrompt(prompt),
    };
  }

  #consentClient(client) {
    return {
      clientId: client.clientId, name: client.name,
      homepageUrl: client.homepageUrl, logoUrl: client.logoUrl,
    };
  }

  #redirectWith(redirectUri, params) {
    const url = new URL(redirectUri);
    for (const [k, v] of Object.entries(params))
      if (v !== null && v !== undefined) url.searchParams.set(k, v);
    return url.toString();
  }

  #issueCode(userId, req) {
    const code = randomToken(32);
    const record = {
      codeHash: hashSecret(code),
      clientId: req.client.clientId,
      userId,
      redirectUri: req.redirectUri,
      scopes: [...req.scopes],
      nonce: req.nonce,
      codeChallenge: req.codeChallenge,
      familyId: generateId("fam"),
      createdAt: iso(this.now()),
      expiresAt: iso(this.now() + this.codeTtlMs),
      usedAt: null,
      revokedAt: null,
      revokeReason: null,
    };
    this.store.putCode(record);
    this.#audit("code_issued", { userId, clientId: req.client.clientId, scopes: req.scopes });
    return {
      status: "approved",
      code,
      state: req.state,
      scope: req.scopes.join(" "),
      expiresIn: Math.floor(this.codeTtlMs / 1000),
      redirectTo: this.#redirectWith(req.redirectUri, { code, state: req.state }),
    };
  }

  // ---------------------------------------------------------------- tokens
  #mintTokens({ client, userId, scopes, nonce, familyId, familyExpiresAtMs }) {
    const nowMs = this.now();
    const accessToken = randomToken(32);
    this.store.putToken({
      tokenHash: hashSecret(accessToken), kind: "access",
      clientId: client.clientId, userId, scopes: [...scopes], nonce,
      familyId, familyExpiresAt: iso(familyExpiresAtMs),
      createdAt: iso(nowMs), expiresAt: iso(nowMs + this.accessTokenTtlMs),
      revokedAt: null, revokeReason: null, replacedByHash: null,
    });
    let refreshToken = null;
    if (scopes.includes("offline_access")) {
      refreshToken = randomToken(32);
      this.store.putToken({
        tokenHash: hashSecret(refreshToken), kind: "refresh",
        clientId: client.clientId, userId, scopes: [...scopes], nonce,
        familyId, familyExpiresAt: iso(familyExpiresAtMs),
        createdAt: iso(nowMs),
        expiresAt: iso(Math.min(nowMs + this.refreshTokenTtlMs, familyExpiresAtMs)),
        revokedAt: null, revokeReason: null, replacedByHash: null,
      });
    }
    return {
      access_token: accessToken,
      token_type: "Bearer",
      expires_in: Math.floor(this.accessTokenTtlMs / 1000),
      scope: scopes.join(" "),
      ...(refreshToken ? { refresh_token: refreshToken } : {}),
    };
  }

  /** Kill an unused code. Used/expired codes need no revoking. */
  #revokeCodeRecord(record, reason) {
    if (record.usedAt || record.revokedAt) return false;
    if (Date.parse(record.expiresAt) <= this.now()) return false;
    record.revokedAt = iso(this.now());
    record.revokeReason = reason;
    return true;
  }

  #revokeTokenRecord(record, reason) {
    if (record.revokedAt) return false;
    record.revokedAt = iso(this.now());
    record.revokeReason = reason;
    return true;
  }

  #revokeFamily(familyId, reason) {
    let n = 0;
    for (const t of this.store.tokensWhere((t) => t.familyId === familyId))
      if (this.#revokeTokenRecord(t, reason)) n += 1;
    return n;
  }

  /**
   * Token endpoint. Only authorization_code and refresh_token grants exist.
   * password / client_credentials / implicit are refused outright — a third
   * party must never collect or replay the user's password.
   */
  token({ grantType, ...rest } = {}) {
    if (grantType === "authorization_code") return this.#exchangeCode(rest);
    if (grantType === "refresh_token") return this.#refresh(rest);
    fail("UNSUPPORTED_GRANT_TYPE",
      `grant_type ${grantType ?? "(missing)"} is not supported; ` +
      `only ${GRANT_TYPES.join(" and ")} exist (no password sharing)`,
      { oauthError: "unsupported_grant_type" });
  }

  #exchangeCode({ code, clientId, clientSecret, redirectUri, codeVerifier } = {}) {
    this.killSwitch.assertEnabled("tokenIssuance");
    const client = this.#authenticateClient(clientId, clientSecret);
    if (typeof code !== "string" || code === "")
      invalidGrant("INVALID_CODE", "code is required");
    const record = this.store.getCodeByHash(hashSecret(code));
    if (!record) invalidGrant("INVALID_CODE", "authorization code not recognized");
    if (record.clientId !== client.clientId)
      invalidGrant("CODE_CLIENT_MISMATCH", "code was issued to a different client");
    if (record.usedAt) {
      // Replay of a spent code: assume theft, kill everything it minted.
      const revoked = this.#revokeFamily(record.familyId, "code_replay");
      this.#audit("code_replay_detected",
        { userId: record.userId, clientId: client.clientId, tokensRevoked: revoked });
      invalidGrant("CODE_REPLAYED", "authorization code was already used; its tokens were revoked");
    }
    // Burn the code on first presentation by its own client, even if a
    // later check fails, so verifiers/redirects cannot be brute-forced.
    record.usedAt = iso(this.now());
    if (record.revokedAt)
      invalidGrant("CODE_REVOKED",
        "authorization code was revoked (consent withdrawn, client disabled, or scopes/redirect narrowed)");
    if (Date.parse(record.expiresAt) <= this.now())
      invalidGrant("CODE_EXPIRED", "authorization code has expired");
    if (redirectUri !== record.redirectUri)
      invalidGrant("REDIRECT_URI_MISMATCH",
        "redirect_uri must exactly match the one used in the authorization request");
    validateCodeVerifier(codeVerifier);
    if (!verifyPkce(codeVerifier, record.codeChallenge))
      invalidGrant("PKCE_VERIFICATION_FAILED", "code_verifier does not match code_challenge");
    // SEC-10 defence in depth: re-validate at exchange time, so no path
    // that forgot to revoke the code can mint tokens — the redirect URI
    // must still be registered, scopes still within the client's current
    // allowance, and consent still live for every scope.
    if (!client.redirectUris.includes(record.redirectUri))
      invalidGrant("REDIRECT_URI_MISMATCH",
        "redirect_uri is no longer registered for this client");
    if (record.scopes.some((s) => !client.allowedScopes.includes(s)))
      invalidGrant("SCOPE_NO_LONGER_ALLOWED",
        "code scopes exceed the client's current allowed scopes");
    const consent = this.store.getConsent(record.userId, client.clientId);
    if (!record.scopes.every((s) => this.#consentScopeLive(consent, s)))
      invalidGrant("CONSENT_REVOKED",
        "user consent for this code is no longer live");
    const tokens = this.#mintTokens({
      client, userId: record.userId, scopes: record.scopes, nonce: record.nonce,
      familyId: record.familyId,
      familyExpiresAtMs: this.now() + this.refreshFamilyTtlMs,
    });
    this.#audit("code_exchanged",
      { userId: record.userId, clientId: client.clientId, scopes: record.scopes });
    return tokens;
  }

  #refresh({ refreshToken, clientId, clientSecret, scope } = {}) {
    this.killSwitch.assertEnabled("tokenIssuance");
    const client = this.#authenticateClient(clientId, clientSecret);
    if (typeof refreshToken !== "string" || refreshToken === "")
      invalidGrant("INVALID_REFRESH_TOKEN", "refresh_token is required");
    const record = this.store.getTokenByHash(hashSecret(refreshToken));
    if (!record || record.kind !== "refresh" || record.clientId !== client.clientId)
      invalidGrant("INVALID_REFRESH_TOKEN", "refresh token not recognized for this client");
    if (record.revokedAt) {
      if (record.replacedByHash) {
        // A rotated-out token resurfaced: the family is compromised.
        const revoked = this.#revokeFamily(record.familyId, "refresh_reuse");
        this.#audit("refresh_reuse_detected",
          { userId: record.userId, clientId: client.clientId, tokensRevoked: revoked });
        invalidGrant("REFRESH_REUSE_DETECTED",
          "refresh token was already rotated; the whole token family was revoked");
      }
      invalidGrant("REFRESH_REVOKED", "refresh token has been revoked");
    }
    if (Date.parse(record.expiresAt) <= this.now() ||
        Date.parse(record.familyExpiresAt) <= this.now())
      invalidGrant("REFRESH_EXPIRED", "refresh token has expired; sign in again");
    if (record.scopes.some((s) => !client.allowedScopes.includes(s)))
      invalidGrant("SCOPE_NO_LONGER_ALLOWED",
        "refresh token scopes exceed the client's current allowed scopes");
    let scopes = record.scopes;
    if (scope !== undefined && scope !== null && scope !== "") {
      scopes = parseScopes(scope);
      assertScopesWithin(scopes, record.scopes, "refresh token"); // narrow only
      if (!scopes.includes("offline_access")) scopes = [...scopes, "offline_access"];
    }
    const tokens = this.#mintTokens({
      client, userId: record.userId, scopes, nonce: record.nonce,
      familyId: record.familyId,
      familyExpiresAtMs: Date.parse(record.familyExpiresAt),
    });
    // Rotation: the presented token dies now and points at its successor.
    this.#revokeTokenRecord(record, "rotated");
    record.replacedByHash = hashSecret(tokens.refresh_token);
    this.#audit("token_refreshed", { userId: record.userId, clientId: client.clientId });
    return tokens;
  }

  /**
   * RFC 7009 revocation. Idempotent and non-revealing: unknown tokens and
   * tokens belonging to another client return { revoked: false } with no
   * error. Revoking a refresh token revokes its whole family. Never gated
   * by the kill-switch.
   */
  revoke({ token, clientId, clientSecret } = {}) {
    const client = this.#authenticateClient(clientId, clientSecret);
    if (typeof token !== "string" || token === "") return { revoked: false };
    const record = this.store.getTokenByHash(hashSecret(token));
    if (!record || record.clientId !== client.clientId) return { revoked: false };
    let revoked = 0;
    if (record.kind === "refresh") revoked = this.#revokeFamily(record.familyId, "revoked");
    else if (this.#revokeTokenRecord(record, "revoked")) revoked = 1;
    this.#audit("token_revoked",
      { userId: record.userId, clientId: client.clientId, kind: record.kind, tokensRevoked: revoked });
    return { revoked: revoked > 0, tokensRevoked: revoked };
  }

  /**
   * RFC 7662 introspection for resource servers. Requires an authenticated
   * confidential client (a public client_id alone must not become an oracle
   * for token validity) AND that client must own the token, unless it is in
   * trustedIntrospectClientIds. When the module kill-switch is off, every
   * token reports inactive.
   */
  introspect({ token, clientId, clientSecret } = {}) {
    const client = this.#authenticateClient(clientId, clientSecret);
    if (client.clientType !== "confidential")
      unauthorizedClient("introspection requires a confidential client");
    if (!this.killSwitch.isEnabled("module")) return { active: false };
    if (typeof token !== "string" || token === "") return { active: false };
    const record = this.store.getTokenByHash(hashSecret(token));
    if (!record || record.revokedAt || Date.parse(record.expiresAt) <= this.now())
      return { active: false };
    // Only the token's own client (or an explicitly trusted resource server)
    // may introspect it; any other client gets the same non-revealing
    // inactive answer as for an unknown token — no sub/scope oracle.
    if (record.clientId !== client.clientId &&
        !this.trustedIntrospectClientIds.has(client.clientId))
      return { active: false };
    return {
      active: true,
      client_id: record.clientId,
      sub: record.userId,
      scope: record.scopes.join(" "),
      token_type: "Bearer",
      token_kind: record.kind,
      iat: Math.floor(Date.parse(record.createdAt) / 1000),
      exp: Math.floor(Date.parse(record.expiresAt) / 1000),
    };
  }

  /**
   * Claims for a valid access token, filtered by its consented scopes via
   * an allowlist — even if the profile provider returns password hashes or
   * other private fields, they cannot leak through here.
   */
  async userinfo(accessToken) {
    this.killSwitch.assertEnabled("module");
    if (typeof accessToken !== "string" || accessToken === "")
      fail("INVALID_TOKEN", "access token is required",
        { oauthError: "invalid_token", status: 401 });
    const record = this.store.getTokenByHash(hashSecret(accessToken));
    if (!record || record.kind !== "access" || record.revokedAt ||
        Date.parse(record.expiresAt) <= this.now())
      fail("INVALID_TOKEN", "access token is invalid, expired or revoked",
        { oauthError: "invalid_token", status: 401 });
    const profile = this.userProfileProvider
      ? (await this.userProfileProvider(record.userId)) ?? {} : {};
    const allowed = claimsForScopes(record.scopes);
    const claims = { sub: record.userId };
    for (const claim of allowed) {
      if (claim !== "sub" && profile[claim] !== undefined) claims[claim] = profile[claim];
    }
    return claims;
  }

  // -------------------------------------------------------------- consents
  listConsents(userId) {
    requireId(userId, "userId");
    return this.store.listConsentsByUser(userId)
      .map((c) => ({ consent: c, live: this.#liveConsentScopes(c) }))
      .filter(({ live }) => live.length > 0)
      .map(({ consent: c, live }) => {
        const client = this.store.getClient(c.clientId);
        return {
          clientId: c.clientId,
          clientName: client?.name ?? null,
          homepageUrl: client?.homepageUrl ?? null,
          scopes: describeScopes(live),
          grantedAt: c.grantedAt,
          updatedAt: c.updatedAt,
          expiresAt: c.expiresAt ?? null,
        };
      });
  }

  /**
   * User withdraws consent: consent row gone, every token AND unused code
   * for the pair dead (SEC-10: a pre-revocation code must not exchange).
   */
  revokeConsent(userId, clientId) {
    requireId(userId, "userId");
    const existed = this.store.deleteConsent(userId, clientId);
    let revoked = 0;
    for (const t of this.store.tokensWhere(
      (t) => t.userId === userId && t.clientId === clientId && !t.revokedAt))
      if (this.#revokeTokenRecord(t, "consent_revoked")) revoked += 1;
    let codesRevoked = 0;
    for (const c of this.store.codesWhere(
      (c) => c.userId === userId && c.clientId === clientId))
      if (this.#revokeCodeRecord(c, "consent_revoked")) codesRevoked += 1;
    this.#audit("consent_revoked", { userId, clientId, tokensRevoked: revoked, codesRevoked });
    return { consentExisted: existed, tokensRevoked: revoked, codesRevoked };
  }

  counts() { return this.store.counts(); }
}
