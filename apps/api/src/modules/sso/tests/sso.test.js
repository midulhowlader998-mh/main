import { test } from "node:test";
import assert from "node:assert/strict";
import {
  KillSwitch, SsoService, createSsoRoutes, hashSecret, pkceChallenge, randomToken,
} from "../index.js";

const OWNER = "owner1";
const USER = "user1";
const REDIRECT = "https://app.example.com/auth/callback";

function makeService(over = {}) {
  let nowMs = Date.parse("2026-12-20T00:00:00Z");
  const service = new SsoService({
    now: () => nowMs,
    userProfileProvider: async () => ({
      name: "Midul", picture: "https://cdn.example.com/a.png", locale: "bn",
      email: "user@example.com", email_verified: true,
      password_hash: "MUST-NEVER-LEAK", private_notes: "MUST-NEVER-LEAK",
    }),
    ...over,
  });
  return { service, advance: (ms) => { nowMs += ms; } };
}

function register(service, over = {}) {
  return service.registerClient(OWNER, {
    name: "Example App", redirectUris: [REDIRECT],
    allowedScopes: ["openid", "profile", "email", "offline_access"], ...over,
  });
}

function pkce() {
  const verifier = randomToken(32); // 43-char base64url, valid RFC 7636 verifier
  return { verifier, challenge: pkceChallenge(verifier) };
}

function authorizeParams(client, challenge, over = {}) {
  return {
    userId: USER, clientId: client.clientId, redirectUri: REDIRECT,
    responseType: "code", scope: "openid profile", state: "state-123",
    codeChallenge: challenge, codeChallengeMethod: "S256", ...over,
  };
}

/** Full happy path: register -> consent -> approve -> exchange. */
function fullFlow(service, { scope = "openid profile", clientOver = {} } = {}) {
  const { client, clientSecret } = register(service, clientOver);
  const { verifier, challenge } = pkce();
  const params = authorizeParams(client, challenge, { scope });
  const prompt = service.authorizeRequest(params);
  assert.equal(prompt.status, "consent_required");
  const approved = service.approveConsent(params);
  assert.equal(approved.status, "approved");
  const tokens = service.token({
    grantType: "authorization_code", code: approved.code,
    clientId: client.clientId, clientSecret, redirectUri: REDIRECT, codeVerifier: verifier,
  });
  return { client, clientSecret, verifier, challenge, params, approved, tokens };
}

test("happy path: consent -> code -> tokens -> userinfo, state echoed", async () => {
  const { service } = makeService();
  const { approved, tokens } = fullFlow(service);
  assert.match(approved.redirectTo, /^https:\/\/app\.example\.com\/auth\/callback\?/);
  assert.ok(approved.redirectTo.includes("state=state-123"));
  assert.ok(approved.redirectTo.includes(`code=${approved.code}`));
  assert.equal(tokens.token_type, "Bearer");
  assert.equal(tokens.scope, "openid profile");
  assert.equal(tokens.refresh_token, undefined); // no offline_access consented
  const claims = await service.userinfo(tokens.access_token);
  assert.deepEqual(claims, {
    sub: USER, name: "Midul", picture: "https://cdn.example.com/a.png", locale: "bn",
  }); // email not consented; password_hash/private_notes never leak
});

test("prior consent skips the screen; prompt=consent forces it; prompt=none errors", () => {
  const { service } = makeService();
  const { client, params } = fullFlow(service);
  const again = service.authorizeRequest(params);
  assert.equal(again.status, "approved");
  assert.ok(again.code);
  assert.equal(service.authorizeRequest({ ...params, prompt: "consent" }).status, "consent_required");
  // New scope beyond consent + prompt=none -> consent_required error redirect
  const none = service.authorizeRequest({ ...params, scope: "openid email", prompt: "none" });
  assert.equal(none.status, "error");
  assert.ok(none.redirectTo.includes("error=consent_required"));
  assert.ok(none.redirectTo.includes("state=state-123"));
  assert.equal(client.clientId, params.clientId);
});

test("no signed-in user -> login_required, after client/redirect validation", () => {
  const { service } = makeService();
  const { client } = register(service);
  const { challenge } = pkce();
  const res = service.authorizeRequest(authorizeParams(client, challenge, { userId: null }));
  assert.equal(res.status, "login_required");
  // A bad redirect URI must throw even for anonymous users (no open redirect).
  assert.throws(
    () => service.authorizeRequest(authorizeParams(client, challenge,
      { userId: null, redirectUri: "https://evil.example.com/cb" })),
    /exactly match/);
});

test("deny returns access_denied redirect and mints no code", () => {
  const { service } = makeService();
  const { client } = register(service);
  const { challenge } = pkce();
  const denied = service.denyConsent(authorizeParams(client, challenge));
  assert.equal(denied.status, "denied");
  assert.ok(denied.redirectTo.includes("error=access_denied"));
  assert.equal(service.counts().codes, 0);
});

test("redirect URI exact match: trailing slash, subdomain, extra query, scheme all fail", () => {
  const { service } = makeService();
  const { client } = register(service);
  const { challenge } = pkce();
  for (const bad of [
    `${REDIRECT}/`, "https://sub.app.example.com/auth/callback",
    `${REDIRECT}?next=/admin`, "http://app.example.com/auth/callback",
    "https://app.example.com/auth/callback2", "https://app.example.com@evil.com/auth/callback",
  ]) {
    assert.throws(
      () => service.authorizeRequest(authorizeParams(client, challenge, { redirectUri: bad })),
      /exactly match/, bad);
  }
});

test("registration rejects unsafe redirect URIs; loopback http allowed for dev", () => {
  const { service } = makeService();
  for (const bad of [
    "http://app.example.com/cb", "https://*.example.com/cb",
    "https://app.example.com/cb#fragment", "https://user:pass@app.example.com/cb",
    "javascript:alert(1)", "not a url", "//app.example.com/cb",
  ]) {
    assert.throws(() => register(service, { redirectUris: [bad] }), /redirect_uri/, bad);
  }
  const dev = register(service, { redirectUris: ["http://localhost:3000/cb", "http://127.0.0.1:8080/cb"] });
  assert.equal(dev.client.redirectUris.length, 2);
  assert.throws(() => register(service, { redirectUris: [] }), /1-10/);
  assert.throws(() => register(service, { allowedScopes: ["profile"] }), /openid/);
  assert.throws(() => register(service, { allowedScopes: ["openid", "admin"] }), /unknown scope/);
});

test("PKCE mandatory, S256 only; wrong verifier fails and burns the code", () => {
  const { service } = makeService();
  const { client, clientSecret } = register(service);
  const { verifier, challenge } = pkce();
  assert.throws(() => service.authorizeRequest(
    authorizeParams(client, challenge, { codeChallenge: undefined })), /PKCE is mandatory/);
  assert.throws(() => service.authorizeRequest(
    authorizeParams(client, challenge, { codeChallengeMethod: "plain" })), /S256/);
  const approved = service.approveConsent(authorizeParams(client, challenge));
  const wrong = pkce().verifier;
  assert.throws(() => service.token({
    grantType: "authorization_code", code: approved.code, clientId: client.clientId,
    clientSecret, redirectUri: REDIRECT, codeVerifier: wrong,
  }), /code_verifier/);
  // Burned: even the correct verifier cannot redeem it now.
  assert.throws(() => service.token({
    grantType: "authorization_code", code: approved.code, clientId: client.clientId,
    clientSecret, redirectUri: REDIRECT, codeVerifier: verifier,
  }), /already used/);
});

test("code is single-use; replay revokes the tokens it minted", async () => {
  const { service } = makeService();
  const { client, clientSecret, verifier, approved, tokens } = fullFlow(service);
  assert.throws(() => service.token({
    grantType: "authorization_code", code: approved.code, clientId: client.clientId,
    clientSecret, redirectUri: REDIRECT, codeVerifier: verifier,
  }), /already used.*revoked/);
  await assert.rejects(() => service.userinfo(tokens.access_token), /invalid/);
});

test("code expires; exchange redirect_uri must match the authorize one exactly", () => {
  const { service, advance } = makeService();
  const { client, clientSecret } = register(service);
  const a = pkce();
  const approved = service.approveConsent(authorizeParams(client, a.challenge));
  assert.throws(() => service.token({
    grantType: "authorization_code", code: approved.code, clientId: client.clientId,
    clientSecret, redirectUri: `${REDIRECT}/`, codeVerifier: a.verifier,
  }), /exactly match/);
  const b = pkce();
  const approved2 = service.approveConsent(authorizeParams(client, b.challenge));
  advance(5 * 60_000 + 1);
  assert.throws(() => service.token({
    grantType: "authorization_code", code: approved2.code, clientId: client.clientId,
    clientSecret, redirectUri: REDIRECT, codeVerifier: b.verifier,
  }), /expired/);
});

test("scope escalation blocked at authorize, approve-subset, and refresh", () => {
  const { service } = makeService();
  const { client } = register(service, { allowedScopes: ["openid", "profile"] });
  const { challenge } = pkce();
  assert.throws(() => service.authorizeRequest(
    authorizeParams(client, challenge, { scope: "openid email" })), /not allowed/);
  // User may approve a subset, but never drop openid or add unrequested scopes.
  const subset = service.approveConsent(
    authorizeParams(client, challenge, { grantedScopes: ["openid"] }));
  assert.equal(subset.scope, "openid");
  assert.throws(() => service.approveConsent(
    authorizeParams(client, challenge, { grantedScopes: ["profile"] })), /openid/);
  assert.throws(() => service.approveConsent(
    authorizeParams(client, challenge, { grantedScopes: ["openid", "email"] })), /not allowed/);
});

test("confidential client secret required; public client works with PKCE alone", () => {
  const { service } = makeService();
  const { client, approved, verifier } = fullFlow(service);
  assert.ok(client.clientId);
  const pub = fullFlow(service, {
    clientOver: { clientType: "public", name: "Mobile App" },
  });
  assert.equal(pub.clientSecret, null);
  assert.ok(pub.tokens.access_token);
  assert.throws(() => service.rotateClientSecret(OWNER, pub.client.clientId), /public/);
  // Wrong secret on a fresh code -> invalid_client (401)
  const { client: c2, clientSecret: s2 } = register(service);
  const p = pkce();
  const ap = service.approveConsent(authorizeParams(c2, p.challenge));
  assert.throws(() => service.token({
    grantType: "authorization_code", code: ap.code, clientId: c2.clientId,
    clientSecret: "wrong-secret", redirectUri: REDIRECT, codeVerifier: p.verifier,
  }), (e) => e.oauthError === "invalid_client" && e.status === 401);
  assert.ok(s2 && approved && verifier);
});

test("secret rotation: old secret dies immediately, new one works", () => {
  const { service } = makeService();
  const { client, clientSecret } = register(service);
  const rotated = service.rotateClientSecret(OWNER, client.clientId);
  assert.notEqual(rotated.clientSecret, clientSecret);
  const p = pkce();
  const ap = service.approveConsent(authorizeParams(client, p.challenge));
  assert.throws(() => service.token({
    grantType: "authorization_code", code: ap.code, clientId: client.clientId,
    clientSecret, redirectUri: REDIRECT, codeVerifier: p.verifier,
  }), /client authentication/);
  const p2 = pkce();
  const ap2 = service.approveConsent(authorizeParams(client, p2.challenge));
  const tokens = service.token({
    grantType: "authorization_code", code: ap2.code, clientId: client.clientId,
    clientSecret: rotated.clientSecret, redirectUri: REDIRECT, codeVerifier: p2.verifier,
  });
  assert.ok(tokens.access_token);
});

test("offline_access: refresh rotates; reuse of rotated token kills the family", async () => {
  const { service } = makeService();
  const { client, clientSecret, tokens } =
    fullFlow(service, { scope: "openid offline_access" });
  assert.ok(tokens.refresh_token);
  const refreshed = service.token({
    grantType: "refresh_token", refreshToken: tokens.refresh_token,
    clientId: client.clientId, clientSecret,
  });
  assert.ok(refreshed.access_token && refreshed.refresh_token);
  assert.notEqual(refreshed.refresh_token, tokens.refresh_token);
  // Reuse the rotated-out token -> family revoked, newest access token dead.
  assert.throws(() => service.token({
    grantType: "refresh_token", refreshToken: tokens.refresh_token,
    clientId: client.clientId, clientSecret,
  }), /already rotated.*revoked/);
  await assert.rejects(() => service.userinfo(refreshed.access_token), /invalid/);
  assert.throws(() => service.token({
    grantType: "refresh_token", refreshToken: refreshed.refresh_token,
    clientId: client.clientId, clientSecret,
  }), /revoked/);
});

test("refresh scope can only narrow; refresh expiry enforced", () => {
  const { service, advance } = makeService();
  const { client, clientSecret, tokens } =
    fullFlow(service, { scope: "openid profile offline_access" });
  assert.throws(() => service.token({
    grantType: "refresh_token", refreshToken: tokens.refresh_token,
    clientId: client.clientId, clientSecret, scope: "openid email offline_access",
  }), /not allowed/);
  const narrowed = service.token({
    grantType: "refresh_token", refreshToken: tokens.refresh_token,
    clientId: client.clientId, clientSecret, scope: "openid",
  });
  assert.equal(narrowed.scope, "openid offline_access");
  advance(31 * 24 * 60 * 60_000);
  assert.throws(() => service.token({
    grantType: "refresh_token", refreshToken: narrowed.refresh_token,
    clientId: client.clientId, clientSecret,
  }), /expired/);
});

test("revoke: access token, refresh family, idempotent, other client cannot revoke", async () => {
  const { service } = makeService();
  const { client, clientSecret, tokens } =
    fullFlow(service, { scope: "openid offline_access" });
  const other = register(service, { name: "Other App" });
  assert.deepEqual(service.revoke({
    token: tokens.access_token, clientId: other.client.clientId,
    clientSecret: other.clientSecret,
  }), { revoked: false });
  await service.userinfo(tokens.access_token); // still alive
  assert.equal(service.revoke({
    token: tokens.refresh_token, clientId: client.clientId, clientSecret,
  }).revoked, true);
  await assert.rejects(() => service.userinfo(tokens.access_token), /invalid/);
  assert.deepEqual(service.revoke({
    token: tokens.refresh_token, clientId: client.clientId, clientSecret,
  }), { revoked: false, tokensRevoked: 0 });
  assert.deepEqual(service.revoke({
    token: "never-issued", clientId: client.clientId, clientSecret,
  }), { revoked: false });
});

test("introspect: active shape, revoked/unknown inactive, public client refused", () => {
  const { service } = makeService();
  const { client, clientSecret, tokens } = fullFlow(service);
  const info = service.introspect({
    token: tokens.access_token, clientId: client.clientId, clientSecret,
  });
  assert.equal(info.active, true);
  assert.equal(info.sub, USER);
  assert.equal(info.client_id, client.clientId);
  assert.equal(info.scope, "openid profile");
  assert.ok(info.exp > info.iat);
  assert.deepEqual(service.introspect({
    token: "nope", clientId: client.clientId, clientSecret,
  }), { active: false });
  const pub = register(service, { clientType: "public", name: "SPA" });
  assert.throws(() => service.introspect({
    token: tokens.access_token, clientId: pub.client.clientId,
  }), /confidential/);
});

test("consent list + revoke kills tokens and forces re-consent", async () => {
  const { service } = makeService();
  const { client, params, tokens } = fullFlow(service, { scope: "openid email" });
  const consents = service.listConsents(USER);
  assert.equal(consents.length, 1);
  assert.equal(consents[0].clientName, "Example App");
  assert.deepEqual(consents[0].scopes.map((s) => s.scope), ["openid", "email"]);
  const res = service.revokeConsent(USER, client.clientId);
  assert.equal(res.consentExisted, true);
  assert.ok(res.tokensRevoked >= 1);
  await assert.rejects(() => service.userinfo(tokens.access_token), /invalid/);
  assert.equal(service.authorizeRequest(params).status, "consent_required");
});

test("disable client revokes tokens and blocks authorize; owner isolation", async () => {
  const { service } = makeService();
  const { client, params, tokens } = fullFlow(service);
  assert.throws(() => service.disableClient("someone-else", client.clientId), /not found/);
  assert.throws(() => service.getClient("someone-else", client.clientId), /not found/);
  const res = service.disableClient(OWNER, client.clientId);
  assert.ok(res.tokensRevoked >= 1);
  await assert.rejects(() => service.userinfo(tokens.access_token), /invalid/);
  assert.throws(() => service.authorizeRequest(params), /disabled/);
  service.enableClient(OWNER, client.clientId);
  assert.equal(service.authorizeRequest(params).status, "approved"); // consent kept
});

test("narrowing allowedScopes revokes tokens that exceed the new allowance", async () => {
  const { service } = makeService();
  const { client, tokens } = fullFlow(service, { scope: "openid email" });
  service.updateClient(OWNER, client.clientId, { allowedScopes: ["openid", "profile"] });
  await assert.rejects(() => service.userinfo(tokens.access_token), /invalid/);
});

test("hashed at rest: snapshot contains no plaintext secret/code/tokens", () => {
  const { service } = makeService();
  const { clientSecret, approved, tokens } =
    fullFlow(service, { scope: "openid offline_access" });
  const dump = JSON.stringify(service.store.snapshot());
  for (const plaintext of [clientSecret, approved.code, tokens.access_token, tokens.refresh_token])
    assert.ok(!dump.includes(plaintext), "plaintext leaked into store");
  assert.ok(dump.includes(hashSecret(tokens.access_token)));
  assert.ok(dump.includes(hashSecret(clientSecret)));
  // Public client view never carries the hash either.
  assert.ok(!JSON.stringify(service.listClients(OWNER)).includes("secretHash"));
});

test("no password sharing: password/client_credentials/implicit grants refused", () => {
  const { service } = makeService();
  const { client, clientSecret } = register(service);
  for (const grantType of ["password", "client_credentials", "implicit", undefined]) {
    assert.throws(() => service.token({
      grantType, clientId: client.clientId, clientSecret,
      username: USER, password: "hunter2",
    }), (e) => e.oauthError === "unsupported_grant_type", String(grantType));
  }
  const { challenge } = pkce();
  assert.throws(() => service.authorizeRequest(
    authorizeParams(client, challenge, { responseType: "token" })),
    (e) => e.oauthError === "unsupported_response_type");
});

test("email scope releases email claims only when consented", async () => {
  const { service } = makeService();
  const { tokens } = fullFlow(service, { scope: "openid email" });
  assert.deepEqual(await service.userinfo(tokens.access_token), {
    sub: USER, email: "user@example.com", email_verified: true,
  });
});

test("kill-switch: flags gate registration/authorize/issuance; revoke always works", async () => {
  const killSwitch = new KillSwitch();
  const { service } = makeService({ killSwitch });
  const { client, clientSecret, tokens, params } =
    fullFlow(service, { scope: "openid offline_access" });

  killSwitch.set("clientRegistration", false, { by: "ops", reason: "abuse" });
  assert.throws(() => register(service), /disabled/);
  killSwitch.set("authorization", false, { by: "ops", reason: "incident" });
  assert.throws(() => service.authorizeRequest(params), /disabled/);
  killSwitch.set("tokenIssuance", false, { by: "ops", reason: "incident" });
  assert.throws(() => service.token({
    grantType: "refresh_token", refreshToken: tokens.refresh_token,
    clientId: client.clientId, clientSecret,
  }), (e) => e.status === 503);
  await service.userinfo(tokens.access_token); // existing token still valid

  killSwitch.set("module", false, { by: "ops", reason: "full stop" });
  assert.deepEqual(service.introspect({
    token: tokens.access_token, clientId: client.clientId, clientSecret,
  }), { active: false });
  await assert.rejects(() => service.userinfo(tokens.access_token), /disabled/);
  // Revocation is never gated.
  assert.equal(service.revoke({
    token: tokens.access_token, clientId: client.clientId, clientSecret,
  }).revoked, true);
  assert.throws(() => killSwitch.set("module", false, { by: "ops" }), /reason/);
  assert.throws(() => killSwitch.set("nope", true, { by: "ops" }), /unknown/);
});

test("routes: full flow over the handler with Basic client auth", async () => {
  const { service } = makeService();
  const handle = createSsoRoutes(service);
  const created = await handle({
    method: "POST", path: "/sso/clients", authUserId: OWNER,
    body: { name: "Web App", redirectUris: [REDIRECT], allowedScopes: ["openid", "profile"] },
  });
  assert.equal(created.status, 201);
  const { client, clientSecret } = created.body;
  const { verifier, challenge } = pkce();
  const query = {
    client_id: client.clientId, redirect_uri: REDIRECT, response_type: "code",
    scope: "openid profile", state: "xyz", code_challenge: challenge,
    code_challenge_method: "S256",
  };
  const prompt = await handle({ method: "GET", path: "/sso/authorize", query, authUserId: USER });
  assert.equal(prompt.body.status, "consent_required");
  assert.equal(prompt.body.consent.client.name, "Web App");
  const approved = await handle({
    method: "POST", path: "/sso/authorize/approve", body: query, authUserId: USER,
  });
  assert.equal(approved.body.status, "approved");
  const basic = Buffer.from(
    `${encodeURIComponent(client.clientId)}:${encodeURIComponent(clientSecret)}`).toString("base64");
  const tokenRes = await handle({
    method: "POST", path: "/sso/token",
    headers: { authorization: `Basic ${basic}` },
    body: {
      grant_type: "authorization_code", code: approved.body.code,
      redirect_uri: REDIRECT, code_verifier: verifier,
    },
  });
  assert.equal(tokenRes.status, 200);
  assert.equal(tokenRes.headers["cache-control"], "no-store");
  const me = await handle({
    method: "GET", path: "/sso/userinfo",
    headers: { authorization: `Bearer ${tokenRes.body.access_token}` },
  });
  assert.equal(me.body.sub, USER);
  const revoke = await handle({
    method: "POST", path: "/sso/revoke",
    headers: { authorization: `Basic ${basic}` },
    body: { token: tokenRes.body.access_token },
  });
  assert.equal(revoke.status, 200);
  const meAfter = await handle({
    method: "GET", path: "/sso/userinfo",
    headers: { authorization: `Bearer ${tokenRes.body.access_token}` },
  });
  assert.equal(meAfter.status, 401);
  assert.equal(meAfter.body.error, "invalid_token");
});

test("routes: unauthenticated management, bad client auth, unknown route", async () => {
  const { service } = makeService();
  const handle = createSsoRoutes(service);
  assert.equal((await handle({ method: "GET", path: "/sso/clients" })).status, 401);
  const bad = await handle({
    method: "POST", path: "/sso/token",
    body: { grant_type: "password", username: USER, password: "x" },
  });
  assert.equal(bad.body.error, "unsupported_grant_type");
  assert.equal((await handle({ method: "GET", path: "/sso/nope", authUserId: USER })).status, 404);
  const { client } = register(service);
  const wrongSecret = await handle({
    method: "POST", path: "/sso/introspect",
    body: { token: "x", client_id: client.clientId, client_secret: "wrong" },
  });
  assert.equal(wrongSecret.status, 401);
  assert.equal(wrongSecret.body.error, "invalid_client");
  assert.ok(wrongSecret.headers["www-authenticate"]);
});

test("audit log records lifecycle without secrets", () => {
  const { service } = makeService();
  const { clientSecret, tokens } = fullFlow(service, { scope: "openid offline_access" });
  const types = service.store.audit.map((e) => e.type);
  for (const t of ["client_registered", "consent_granted", "code_issued", "code_exchanged"])
    assert.ok(types.includes(t), t);
  const dump = JSON.stringify(service.store.audit);
  assert.ok(!dump.includes(clientSecret) && !dump.includes(tokens.access_token));
});

test("introspect: another client's token is inactive, no oracle (SEC-10)", () => {
  const { service } = makeService();
  const { client, clientSecret, tokens } = fullFlow(service);
  const other = register(service, { name: "Other App" });
  // Authenticated confidential client, but not the token's owner: same
  // answer as an unknown token, no sub/scope/client_id leak.
  assert.deepEqual(service.introspect({
    token: tokens.access_token,
    clientId: other.client.clientId, clientSecret: other.clientSecret,
  }), { active: false });
  assert.equal(service.introspect({
    token: tokens.access_token, clientId: client.clientId, clientSecret,
  }).active, true);
});

test("introspect: explicitly trusted resource server may introspect", () => {
  const { service } = makeService();
  const { tokens } = fullFlow(service);
  const rs = register(service, { name: "Resource Server" });
  service.trustedIntrospectClientIds.add(rs.client.clientId);
  const info = service.introspect({
    token: tokens.access_token,
    clientId: rs.client.clientId, clientSecret: rs.clientSecret,
  });
  assert.equal(info.active, true);
  assert.equal(info.sub, USER);
});

test("consent expires: after consentTtlMs prior consent no longer auto-approves (SEC-10)", () => {
  const { service, advance } = makeService({ consentTtlMs: 60_000 });
  const { params } = fullFlow(service);
  assert.equal(service.authorizeRequest(params).status, "approved");
  advance(60_001);
  assert.equal(service.authorizeRequest(params).status, "consent_required");
  assert.deepEqual(service.listConsents(USER), []); // expired consent not listed
  // Re-consent works and is live again.
  assert.equal(service.approveConsent(params).status, "approved");
  assert.equal(service.authorizeRequest(params).status, "approved");
  assert.ok(service.listConsents(USER)[0].expiresAt);
});

test("consent expiry is per-scope: approving one scope does not extend another", () => {
  const { service, advance } = makeService({ consentTtlMs: 60_000 });
  const { client, params } = fullFlow(service, { scope: "openid email" });
  advance(30_000);
  // User re-consents to openid+profile only; email keeps its original expiry.
  service.approveConsent({ ...params, scope: "openid profile" });
  advance(30_001); // email grant now expired, profile grant still live
  assert.equal(service.authorizeRequest(
    { ...params, scope: "openid profile" }).status, "approved");
  assert.equal(service.authorizeRequest(
    { ...params, scope: "openid email" }).status, "consent_required");
  const listed = service.listConsents(USER);
  assert.deepEqual(listed[0].scopes.map((x) => x.scope), ["openid", "profile"]);
  assert.equal(client.clientId, listed[0].clientId);
});

test("SEC-10: consent revoke / disable / scope-narrow kill unused codes (Wave11)", () => {
  // (a) consent revoked after code issued -> exchange fails, even though
  // the code itself was never used.
  {
    const { service } = makeService();
    const { client, clientSecret, verifier, params } = fullFlow(service);
    const again = service.authorizeRequest(params); // prior consent -> code
    assert.equal(again.status, "approved");
    const res = service.revokeConsent(USER, client.clientId);
    assert.equal(res.codesRevoked, 1);
    assert.throws(() => service.token({
      grantType: "authorization_code", code: again.code,
      clientId: client.clientId, clientSecret, redirectUri: REDIRECT,
      codeVerifier: verifier,
    }), (e) => e.code === "CODE_REVOKED" && e.oauthError === "invalid_grant");
  }
  // (b) disable -> enable does not resurrect a pre-disable code.
  {
    const { service } = makeService();
    const { client, clientSecret, verifier, params } = fullFlow(service);
    const again = service.authorizeRequest(params);
    const res = service.disableClient(OWNER, client.clientId);
    assert.equal(res.codesRevoked, 1);
    service.enableClient(OWNER, client.clientId);
    assert.throws(() => service.token({
      grantType: "authorization_code", code: again.code,
      clientId: client.clientId, clientSecret, redirectUri: REDIRECT,
      codeVerifier: verifier,
    }), (e) => e.code === "CODE_REVOKED");
    // Fresh flow after re-enable still works (consent kept).
    const fresh = service.authorizeRequest(params);
    assert.equal(fresh.status, "approved");
    assert.ok(service.token({
      grantType: "authorization_code", code: fresh.code,
      clientId: client.clientId, clientSecret, redirectUri: REDIRECT,
      codeVerifier: verifier,
    }).access_token);
  }
  // (c) narrowing allowedScopes kills a code carrying the dropped scope;
  // a code inside the new allowance still exchanges.
  {
    const { service } = makeService();
    const { client, clientSecret, verifier, params } =
      fullFlow(service, { scope: "openid email" });
    const wide = service.authorizeRequest(params);
    service.updateClient(OWNER, client.clientId,
      { allowedScopes: ["openid", "profile"] });
    assert.throws(() => service.token({
      grantType: "authorization_code", code: wide.code,
      clientId: client.clientId, clientSecret, redirectUri: REDIRECT,
      codeVerifier: verifier,
    }), (e) => e.code === "CODE_REVOKED");
  }
  // (d) removing the bound redirect URI kills the code too.
  {
    const { service } = makeService();
    const { client, clientSecret, verifier, params } = fullFlow(service);
    const again = service.authorizeRequest(params);
    service.updateClient(OWNER, client.clientId,
      { redirectUris: ["https://app.example.com/other-callback"] });
    assert.throws(() => service.token({
      grantType: "authorization_code", code: again.code,
      clientId: client.clientId, clientSecret, redirectUri: REDIRECT,
      codeVerifier: verifier,
    }), (e) => e.code === "CODE_REVOKED");
  }
});

test("SEC-10: state is mandatory on authorize/approve/deny (Wave11)", () => {
  const { service } = makeService();
  const { client } = register(service);
  const { challenge } = pkce();
  for (const bad of [undefined, null, "", "   "]) {
    const params = authorizeParams(client, challenge, { state: bad });
    assert.throws(() => service.authorizeRequest(params),
      (e) => e.code === "STATE_REQUIRED", String(bad));
    assert.throws(() => service.approveConsent(params),
      (e) => e.code === "STATE_REQUIRED", String(bad));
    assert.throws(() => service.denyConsent(params),
      (e) => e.code === "STATE_REQUIRED", String(bad));
  }
  assert.equal(service.counts().codes, 0);
});

test("SEC-10: prompt=login forces re-authentication, prior consent not enough (Wave11)", () => {
  const { service } = makeService();
  const { params } = fullFlow(service); // consent now on file
  const res = service.authorizeRequest({ ...params, prompt: "login" });
  assert.equal(res.status, "login_required");
  assert.equal(res.prompt, "login");
  assert.equal(res.code, undefined);
  // Consent-clicking does not satisfy prompt=login either, and records
  // no new consent/code.
  const codesBefore = service.counts().codes;
  assert.equal(service.approveConsent({ ...params, prompt: "login" }).status,
    "login_required");
  assert.equal(service.counts().codes, codesBefore);
  // Host-asserted fresh login satisfies it; prior consent then issues.
  const ok = service.authorizeRequest(
    { ...params, prompt: "login", reauthenticated: true });
  assert.equal(ok.status, "approved");
  assert.ok(ok.code);
  // prompt=login+consent: reauth first, then the consent screen.
  assert.equal(service.authorizeRequest(
    { ...params, prompt: "login consent" }).status, "login_required");
  assert.equal(service.authorizeRequest(
    { ...params, prompt: "login consent", reauthenticated: true }).status,
    "consent_required");
});

test("SEC-10: exchange re-validates consent; route cannot forge reauthenticated (Wave11)", async () => {
  // Consent expires between code issue and exchange (code TTL is longer):
  // the code was never explicitly revoked, exchange must still fail.
  const { service, advance } = makeService({ consentTtlMs: 60_000 });
  const { client, clientSecret, verifier, params } = fullFlow(service);
  const again = service.authorizeRequest(params);
  assert.equal(again.status, "approved");
  advance(60_001);
  assert.throws(() => service.token({
    grantType: "authorization_code", code: again.code,
    clientId: client.clientId, clientSecret, redirectUri: REDIRECT,
    codeVerifier: verifier,
  }), (e) => e.code === "CONSENT_REVOKED");

  // Over routes, `reauthenticated` in the query is client input and is
  // ignored; only the host-supplied flag satisfies prompt=login.
  const { service: svc2 } = makeService();
  const flow = fullFlow(svc2);
  const handle = createSsoRoutes(svc2);
  const query = {
    client_id: flow.client.clientId, redirect_uri: REDIRECT,
    response_type: "code", scope: "openid profile", state: "state-123",
    code_challenge: flow.challenge, code_challenge_method: "S256",
    prompt: "login", reauthenticated: "true",
  };
  const forged = await handle(
    { method: "GET", path: "/sso/authorize", query, authUserId: USER });
  assert.equal(forged.body.status, "login_required");
  const hostAsserted = await handle(
    { method: "GET", path: "/sso/authorize", query, authUserId: USER,
      reauthenticated: true });
  assert.equal(hostAsserted.body.status, "approved");
});
