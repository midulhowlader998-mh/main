import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { SsoProviderService, SSO_SCOPES, SSO_ROUTES,
  createSsoProviderRoutes, ssoConsentScreen, ssoScreen,
  validateRedirectUri } from "../index.js";

const dev = { tenantId: "t1", actorId: "dev1", role: "developer", ageBand: "adult" };
const dev2 = { tenantId: "t1", actorId: "dev2", role: "developer", ageBand: "adult" };
const user = { tenantId: "t1", actorId: "user1", role: "member", ageBand: "adult" };
const user2 = { tenantId: "t1", actorId: "user2", role: "member", ageBand: "adult" };
const minor = { tenantId: "t1", actorId: "kid1", role: "member", ageBand: "minor" };
const unknownAge = { tenantId: "t1", actorId: "user9", role: "member" };
const otherTenantUser = { tenantId: "t2", actorId: "user1", role: "member", ageBand: "adult" };
const secOp = { tenantId: "t1", actorId: "sec1", role: "security_operator", staffGrant: true, ageBand: "adult" };
const secNoGrant = { tenantId: "t1", actorId: "sec1", role: "security_operator", ageBand: "adult" };
const T0 = Date.parse("2026-01-01T00:00:00Z");
const VERIFIER = "verifier-0123456789-abcdefghijklmnopqrstuvwxyz-ABCDEFG";
const CHALLENGE = createHash("sha256").update(VERIFIER).digest("base64url");
const make = (opts = {}) => {
  let now = T0;
  const s = new SsoProviderService({ now: () => now,
    issuer: "https://identity.example.com", ...opts });
  return { s, advance: (ms) => { now += ms; } };
};
const clientBody = (over = {}) => ({ name: "Example Site",
  redirectUris: ["https://app.example.com/auth/callback"],
  scopes: ["openid", "profile", "email", "offline_access"], ...over });
const code = (fn) => { try { fn(); } catch (e) { return e.code; } return null; };
const acode = async (p) => { try { await p; } catch (e) { return e.code; } return null; };
const prepare = (s, client, over = {}, actor = user) =>
  s.prepareAuthorization(actor, { clientId: client.clientId,
    responseType: "code",
    redirectUri: "https://app.example.com/auth/callback",
    scopes: ["openid", "profile", "email"],
    state: "state-12345678", nonce: "nonce-12345678",
    codeChallenge: CHALLENGE, codeChallengeMethod: "S256", ...over });
const login = async (s, client, over = {}, actor = user) => {
  const prep = prepare(s, client, over, actor);
  const approved = s.approveAuthorization(actor, prep.requestId);
  const tokens = await s.exchangeToken({ grantType: "authorization_code",
    clientId: client.clientId, clientSecret: client.clientSecret,
    code: approved.code,
    redirectUri: "https://app.example.com/auth/callback",
    codeVerifier: VERIFIER });
  return { prep, approved, tokens };
};

test("ক্লায়েন্ট নিবন্ধনে secret একবার, সংরক্ষণে শুধু হ্যাশ", () => {
  const { s } = make();
  const c = s.registerClient(dev, clientBody());
  assert.match(c.clientSecret, /^sso_secret_[A-Za-z0-9_-]{43}$/);
  assert.equal(c.secretShownOnce, true);
  const listed = s.listClients(dev).clients[0];
  assert.equal(listed.clientSecret, undefined);
  assert.equal(listed.secretHash, undefined);
  assert.ok(!JSON.stringify(s.auditTrail(secOp)).includes(c.clientSecret));
  assert.equal(s.listClients(dev).signingBound, false);
});

test("public ক্লায়েন্টের secret নেই, PKCE দিয়েই লগইন হয়", async () => {
  const { s } = make();
  const c = s.registerClient(dev, clientBody({ clientType: "public" }));
  assert.equal(c.clientSecret, null);
  assert.equal(c.hasSecret, false);
  const { tokens } = await login(s, c);
  assert.match(tokens.accessToken, /^sso_at_/);
  assert.equal(tokens.idToken, null);
  assert.equal(tokens.signingBound, false);
});

test("সম্মতির পর লগইন হয় ও শুধু অনুমোদিত স্কোপের টোকেন মেলে", async () => {
  const { s } = make();
  const c = s.registerClient(dev, clientBody());
  const { approved, tokens } = await login(s, c);
  assert.ok(approved.redirectUrl.startsWith(
    "https://app.example.com/auth/callback?code=sso_code_"));
  assert.ok(approved.redirectUrl.includes("state=state-12345678"));
  assert.equal(tokens.tokenType, "Bearer");
  assert.deepEqual(tokens.scopes, ["openid", "profile", "email"]);
  assert.equal(tokens.refreshToken, null); // offline_access চাওয়া হয়নি
  const auth = s.authenticateAccessToken(tokens.accessToken,
    { tenantId: "t1", scope: "email" });
  assert.equal(auth.userId, "user1");
  assert.equal(code(() => s.authenticateAccessToken(tokens.accessToken,
    { tenantId: "t1", scope: "phone" })), "SCOPE_DENIED");
});

test("অস্বীকারে লগইন হয় না, কোডও তৈরি হয় না", () => {
  const { s } = make();
  const c = s.registerClient(dev, clientBody());
  const prep = prepare(s, c);
  const denied = s.denyAuthorization(user, prep.requestId);
  assert.equal(denied.error, "access_denied");
  assert.ok(denied.redirectUrl.includes("error=access_denied"));
  assert.ok(!denied.redirectUrl.includes("code="));
  assert.equal(s.listConsents(user).total, 0);
  assert.equal(code(() => s.approveAuthorization(user, prep.requestId)),
    "INVALID_STATE");
});

test("redirect URI শুধু https ও হুবহু নিবন্ধিত ঠিকানা", () => {
  const { s } = make();
  for (const bad of ["http://app.example.com/cb",
    "https://app.example.com/cb#frag", "https://*.example.com/cb",
    "https://user:pass@app.example.com/cb", "https://localhost/cb",
    "https://127.0.0.1/cb", "javascript:alert(1)",
    "https://app.example.com\\@evil.example.com/cb"])
    assert.equal(validateRedirectUri(bad), null, bad);
  const c = s.registerClient(dev, clientBody());
  for (const uri of ["https://app.example.com/auth/callback/",
    "https://app.example.com/auth/callback?next=/home",
    "https://evil.example.com/auth/callback",
    "https://app.example.com.evil.example.com/auth/callback"])
    assert.equal(code(() => prepare(s, c, { redirectUri: uri })),
      "INVALID_REDIRECT_URI", uri);
});

test("স্কোপ তালিকা বন্ধ: ওয়াইল্ডকার্ড, বিলিং, অ্যাডমিন, অনিবন্ধিত নয়", () => {
  const { s } = make();
  for (const scopes of [["openid", "*"], ["openid", "billing.write"],
    ["openid", "admin.all"], ["profile"], [], ["openid", "openid"]])
    assert.equal(code(() => s.registerClient(dev, clientBody({ scopes }))),
      "INVALID_SCOPE", String(scopes));
  const c = s.registerClient(dev, clientBody());
  assert.equal(code(() => prepare(s, c,
    { scopes: ["openid", "phone"] })), "INVALID_SCOPE");
  assert.deepEqual([...SSO_SCOPES],
    ["openid", "profile", "email", "phone", "offline_access"]);
});

test("অনুমোদনে স্কোপ কমানো যায়, বাড়ানো যায় না", async () => {
  const { s } = make();
  const c = s.registerClient(dev, clientBody());
  const prep = prepare(s, c);
  assert.equal(code(() => s.approveAuthorization(user, prep.requestId,
    { approvedScopes: ["openid", "phone"] })), "INVALID_SCOPE");
  const approved = s.approveAuthorization(user, prep.requestId,
    { approvedScopes: ["openid", "profile"] });
  const tokens = await s.exchangeToken({ grantType: "authorization_code",
    clientId: c.clientId, clientSecret: c.clientSecret,
    code: approved.code,
    redirectUri: "https://app.example.com/auth/callback",
    codeVerifier: VERIFIER });
  assert.deepEqual(tokens.scopes, ["openid", "profile"]);
});

test("কোড একবারই চলে; পুনঃব্যবহারে টোকেন-পরিবার বাতিল", async () => {
  const { s } = make();
  const c = s.registerClient(dev, clientBody());
  const { approved, tokens } = await login(s, c);
  assert.equal(await acode(s.exchangeToken(
    { grantType: "authorization_code", clientId: c.clientId,
      clientSecret: c.clientSecret, code: approved.code,
      redirectUri: "https://app.example.com/auth/callback",
      codeVerifier: VERIFIER })), "INVALID_GRANT");
  assert.equal(code(() => s.authenticateAccessToken(tokens.accessToken)),
    "INVALID_TOKEN");
});

test("মেয়াদোত্তীর্ণ কোড ও ভুল PKCE/secret/redirect একই সাধারণ ত্রুটি", async () => {
  const { s, advance } = make();
  const c = s.registerClient(dev, clientBody());
  const prep = prepare(s, c);
  const approved = s.approveAuthorization(user, prep.requestId);
  advance(121000);
  assert.equal(await acode(s.exchangeToken(
    { grantType: "authorization_code", clientId: c.clientId,
      clientSecret: c.clientSecret, code: approved.code,
      redirectUri: "https://app.example.com/auth/callback",
      codeVerifier: VERIFIER })), "INVALID_GRANT");
  const prep2 = prepare(s, c);
  const approved2 = s.approveAuthorization(user, prep2.requestId);
  assert.equal(await acode(s.exchangeToken(
    { grantType: "authorization_code", clientId: c.clientId,
      clientSecret: "sso_secret_wrong", code: approved2.code,
      redirectUri: "https://app.example.com/auth/callback",
      codeVerifier: VERIFIER })), "INVALID_CLIENT");
  assert.equal(await acode(s.exchangeToken(
    { grantType: "authorization_code", clientId: c.clientId,
      clientSecret: c.clientSecret, code: approved2.code,
      redirectUri: "https://app.example.com/other",
      codeVerifier: VERIFIER })), "INVALID_GRANT");
  // ভুল চেষ্টায় কোড খরচ হয়ে গেছে, ঠিকভাবে দিলেও আর চলবে না
  assert.equal(await acode(s.exchangeToken(
    { grantType: "authorization_code", clientId: c.clientId,
      clientSecret: c.clientSecret, code: approved2.code,
      redirectUri: "https://app.example.com/auth/callback",
      codeVerifier: VERIFIER })), "INVALID_GRANT");
});

test("PKCE plain ও state/nonce ছাড়া অনুরোধ নয়", () => {
  const { s } = make();
  const c = s.registerClient(dev, clientBody());
  assert.equal(code(() => prepare(s, c,
    { codeChallengeMethod: "plain" })), "VALIDATION");
  assert.equal(code(() => prepare(s, c, { state: "short" })), "VALIDATION");
  assert.equal(code(() => prepare(s, c, { nonce: undefined })), "VALIDATION");
  assert.equal(code(() => prepare(s, c, { responseType: "token" })),
    "VALIDATION");
});

test("offline_access-এ রিফ্রেশ ঘূর্ণন; পুরোনো রিফ্রেশে পরিবার বাতিল", async () => {
  const { s } = make();
  const c = s.registerClient(dev, clientBody());
  const { tokens } = await login(s, c,
    { scopes: ["openid", "offline_access"] });
  assert.match(tokens.refreshToken, /^sso_rt_/);
  const next = await s.exchangeToken({ grantType: "refresh_token",
    clientId: c.clientId, clientSecret: c.clientSecret,
    refreshToken: tokens.refreshToken });
  assert.notEqual(next.refreshToken, tokens.refreshToken);
  assert.equal(await acode(s.exchangeToken({ grantType: "refresh_token",
    clientId: c.clientId, clientSecret: c.clientSecret,
    refreshToken: tokens.refreshToken })), "INVALID_GRANT");
  assert.equal(code(() => s.authenticateAccessToken(next.accessToken)),
    "INVALID_TOKEN");
});

test("userinfo: profile port ছাড়া শুধু sub, বানানো তথ্য নয়", async () => {
  const { s } = make();
  const c = s.registerClient(dev, clientBody());
  const { tokens } = await login(s, c);
  const info = await s.userinfo(tokens.accessToken);
  assert.equal(info.sub, "user1");
  assert.equal(info.email, undefined);
  assert.equal(info.profileBound, false);
});

test("userinfo: port থাকলেও স্কোপের বাইরের ক্ষেত্র যায় না", async () => {
  const { s } = make({ profileResolver: async () => ({
    name: "User One", email: "u@example.com", email_verified: true,
    phone_number: "+8801000000000", date_of_birth: "2000-01-01",
    address: "Secret Road" }) });
  const c = s.registerClient(dev, clientBody());
  const { tokens } = await login(s, c,
    { scopes: ["openid", "profile"] });
  const info = await s.userinfo(tokens.accessToken);
  assert.equal(info.name, "User One");
  assert.equal(info.email, undefined);
  assert.equal(info.phone_number, undefined);
  assert.equal(info.date_of_birth, undefined);
  assert.equal(info.address, undefined);
});

test("signing port অসংযুক্ত থাকলে id_token নয়; যুক্ত থাকলে port-এরটাই", async () => {
  const { s } = make();
  const c = s.registerClient(dev, clientBody());
  const { tokens } = await login(s, c);
  assert.equal(tokens.idToken, null);
  assert.deepEqual(s.discovery().id_token_signing_alg_values_supported, []);
  const bound = make({ tokenSigner: async ({ claims }) => {
    assert.equal(claims.sub, "user1");
    assert.equal(claims.nonce, "nonce-12345678");
    return "aaa.bbb.ccc";
  } });
  const c2 = bound.s.registerClient(dev, clientBody());
  const out = await login(bound.s, c2);
  assert.equal(out.tokens.idToken, "aaa.bbb.ccc");
  assert.equal(out.tokens.signingBound, true);
});

test("সম্মতি বাতিলে টোকেন সঙ্গে সঙ্গে অচল; তালিকা সৎ", async () => {
  const { s } = make();
  const c = s.registerClient(dev, clientBody());
  const { tokens } = await login(s, c);
  const consents = s.listConsents(user);
  assert.equal(consents.total, 1);
  assert.equal(consents.consents[0].clientName, "Example Site");
  s.revokeConsent(user, consents.consents[0].consentId);
  assert.equal(s.listConsents(user).total, 0);
  assert.equal(code(() => s.authenticateAccessToken(tokens.accessToken)),
    "INVALID_TOKEN");
  assert.equal(await acode(s.userinfo(tokens.accessToken)), "INVALID_TOKEN");
});

test("টোকেন বাতিল ও introspect সৎ উত্তর দেয়", async () => {
  const { s } = make();
  const c = s.registerClient(dev, clientBody());
  const { tokens } = await login(s, c);
  assert.equal(s.introspect({ clientId: c.clientId,
    clientSecret: c.clientSecret, token: tokens.accessToken }).active, true);
  assert.deepEqual(s.revokeToken({ clientId: c.clientId,
    clientSecret: c.clientSecret, token: tokens.accessToken }),
    { revoked: true });
  assert.equal(s.introspect({ clientId: c.clientId,
    clientSecret: c.clientSecret, token: tokens.accessToken }).active, false);
  assert.deepEqual(s.revokeToken({ clientId: c.clientId,
    clientSecret: c.clientSecret, token: "sso_at_unknown" }),
    { revoked: true });
});

test("অপ্রাপ্তবয়স্ক ও বয়স-অজানা শুধু openid+profile পায়", async () => {
  const { s } = make();
  const c = s.registerClient(dev, clientBody());
  for (const actor of [minor, unknownAge]) {
    assert.equal(code(() => prepare(s, c, {}, actor)),
      "MINOR_SCOPE_DENIED");
    assert.equal(code(() => prepare(s, c,
      { scopes: ["openid", "offline_access"] }, actor)),
      "MINOR_SCOPE_DENIED");
    const { tokens } = await login(s, c,
      { scopes: ["openid", "profile"] }, actor);
    assert.deepEqual(tokens.scopes, ["openid", "profile"]);
    assert.equal(tokens.refreshToken, null);
  }
});

test("অন্য ভাড়াটে ও অন্য ব্যবহারকারী আটকে যায়, অস্তিত্ব ফাঁস নয়", async () => {
  const { s } = make();
  const c = s.registerClient(dev, clientBody());
  assert.equal(code(() => prepare(s, c, {}, otherTenantUser)), "NOT_FOUND");
  const prep = prepare(s, c);
  assert.equal(code(() => s.approveAuthorization(user2, prep.requestId)),
    "NOT_FOUND");
  const { tokens } = await login(s, c);
  assert.equal(code(() => s.authenticateAccessToken(tokens.accessToken,
    { tenantId: "t2" })), "INVALID_TOKEN");
  assert.equal(code(() => s.getClient(dev2, c.clientId)), "NOT_FOUND");
  assert.equal(s.listClients(dev2).total, 0);
});

test("ভূমিকা: সদস্য ক্লায়েন্ট বানাতে পারে না, কর্মী staffGrant ছাড়া নয়", () => {
  const { s } = make();
  assert.equal(code(() => s.registerClient(user, clientBody())), "FORBIDDEN");
  const c = s.registerClient(dev, clientBody());
  assert.equal(code(() => s.auditTrail(secNoGrant)), "FORBIDDEN");
  assert.equal(s.listClients(secOp).total, 1);
  assert.equal(code(() => s.rotateClientSecret(secOp, c.clientId)),
    "NOT_FOUND");
  assert.equal(s.disableClient(secOp, c.clientId).disabled, true);
});

test("secret ঘূর্ণনে পুরোনো secret অচল; দ্বৈত নিবন্ধনে secret আবার নয়", async () => {
  const { s } = make();
  const c = s.registerClient(dev,
    clientBody({ idempotencyKey: "reg-1" }));
  const dup = s.registerClient(dev, clientBody({ idempotencyKey: "reg-1" }));
  assert.equal(dup.clientId, c.clientId);
  assert.equal(dup.clientSecret, null);
  assert.equal(dup.duplicate, true);
  const rotated = s.rotateClientSecret(dev, c.clientId);
  assert.notEqual(rotated.clientSecret, c.clientSecret);
  const prep = prepare(s, c);
  const approved = s.approveAuthorization(user, prep.requestId);
  assert.equal(await acode(s.exchangeToken(
    { grantType: "authorization_code", clientId: c.clientId,
      clientSecret: c.clientSecret, code: approved.code,
      redirectUri: "https://app.example.com/auth/callback",
      codeVerifier: VERIFIER })), "INVALID_CLIENT");
});

test("ক্লায়েন্ট বন্ধ ও স্কোপ কমালে পুরোনো টোকেন অচল", async () => {
  const { s } = make();
  const c = s.registerClient(dev, clientBody());
  const { tokens } = await login(s, c);
  s.updateClient(dev, c.clientId, { scopes: ["openid", "profile"] });
  assert.equal(code(() => s.authenticateAccessToken(tokens.accessToken)),
    "INVALID_TOKEN");
  const c2 = s.registerClient(dev, clientBody({ name: "Second" }));
  const out = await login(s, c2);
  s.disableClient(dev, c2.clientId);
  assert.equal(code(() => s.authenticateAccessToken(out.tokens.accessToken)),
    "INVALID_TOKEN");
  assert.equal(code(() => prepare(s, c2)), "NOT_FOUND");
});

test("kill-switch: নতুন লেখা বন্ধ, বাতিল তবু চলে", async () => {
  const { s } = make();
  const c = s.registerClient(dev, clientBody());
  const { tokens } = await login(s, c);
  s.writesEnabled = false;
  assert.equal(code(() => s.registerClient(dev, clientBody())),
    "MODULE_DISABLED");
  assert.equal(code(() => prepare(s, c)), "MODULE_DISABLED");
  assert.deepEqual(s.revokeToken({ token: tokens.accessToken }, user),
    { revoked: true });
  assert.equal(s.disableClient(dev, c.clientId).disabled, true);
});

test("সম্মতি পর্দা বাংলা/ইংরেজি, এক বদল, মোবাইল-প্রথম, হুবহু তথ্য", () => {
  const { s } = make();
  const c = s.registerClient(dev, clientBody());
  assert.equal(code(() => s.registerClient(dev,
    clientBody({ name: "<script>Site</script>" }))), "VALIDATION");
  const prep = prepare(s, c);
  const bn = ssoConsentScreen(
    { ...prep, client: { name: "<script>Site</script>" } }, "bn");
  const en = ssoConsentScreen(prep, "en");
  assert.equal(bn.languageToggle.count, 1);
  assert.equal(bn.layout, "mobile-first");
  assert.equal(bn.clientName, "&lt;script&gt;Site&lt;/script&gt;");
  assert.equal(bn.redirectHost, "app.example.com");
  assert.ok(bn.scopes.some((x) => x.label.includes("ইমেইল")));
  assert.ok(en.scopes.some((x) => x.label.includes("email")));
  assert.ok(bn.noPasswordNotice.includes("পাসওয়ার্ড"));
  assert.ok(bn.signingNotice.includes("id_token"));
  assert.equal(bn.canDeny, true);
  const screen = ssoScreen({ clients: [], consents: [], role: "member" }, "bn");
  assert.ok(screen.clients.emptyLabel);
  assert.ok(screen.consents.emptyLabel);
});

test("পথ-কারখানা: OAuth পথ, discovery, ত্রুটিতে দুই ভাষা", async () => {
  const { s } = make();
  const handle = createSsoProviderRoutes(s);
  assert.equal(SSO_ROUTES.length, 19);
  const created = await handle({ method: "POST",
    path: "/api/identity/sso/clients", actor: dev, body: clientBody() });
  assert.equal(created.status, 201);
  const auth = await handle({ method: "GET", path: "/oauth/authorize",
    actor: user, query: { client_id: created.body.clientId,
      response_type: "code",
      redirect_uri: "https://app.example.com/auth/callback",
      scope: "openid profile", state: "state-12345678",
      nonce: "nonce-12345678", code_challenge: CHALLENGE,
      code_challenge_method: "S256", locale: "en" } });
  assert.equal(auth.status, 200);
  assert.equal(auth.body.screen.locale, "en");
  const approved = await handle({ method: "POST",
    path: "/oauth/authorize/approve", actor: user,
    body: { request_id: auth.body.requestId } });
  const token = await handle({ method: "POST", path: "/oauth/token",
    body: { grant_type: "authorization_code",
      client_id: created.body.clientId,
      client_secret: created.body.clientSecret,
      code: approved.body.code,
      redirect_uri: "https://app.example.com/auth/callback",
      code_verifier: VERIFIER } });
  assert.equal(token.status, 200);
  const info = await handle({ method: "GET", path: "/oauth/userinfo",
    headers: { authorization: `Bearer ${token.body.accessToken}` } });
  assert.equal(info.body.sub, "user1");
  const discovery = await handle({ method: "GET",
    path: "/.well-known/openid-configuration" });
  assert.deepEqual(discovery.body.response_types_supported, ["code"]);
  const basic = Buffer.from(
    `${created.body.clientId}:${created.body.clientSecret}`).toString("base64");
  const introspected = await handle({ method: "POST",
    path: "/oauth/introspect",
    headers: { authorization: `Basic ${basic}` },
    body: { token: token.body.accessToken } });
  assert.equal(introspected.body.active, true);
  const missing = await handle({ method: "GET", path: "/nope", actor: user });
  assert.equal(missing.status, 404);
  assert.ok(missing.body.error.messages.bn);
  assert.ok(missing.body.error.messages.en);
});

test("মাইগ্রেশন: RLS, হ্যাশ-কলাম, down-এ সব DROP, জীবন্ত DB নয়", () => {
  const sql = readFileSync(new URL(
    "../migrations/0001_sso_provider.sql", import.meta.url), "utf8");
  const down = readFileSync(new URL(
    "../migrations/0001_sso_provider.down.sql", import.meta.url), "utf8");
  for (const table of ["sso_clients", "sso_authorization_requests",
    "sso_consents", "sso_codes", "sso_tokens", "sso_audit"]) {
    assert.ok(sql.includes(`ALTER TABLE ${table} ENABLE ROW LEVEL SECURITY`));
    assert.ok(sql.includes(`ALTER TABLE ${table} FORCE ROW LEVEL SECURITY`));
    assert.ok(down.includes(`DROP TABLE IF EXISTS ${table}`));
  }
  assert.ok(sql.includes("NOT applied to any live database"));
  assert.ok(!/raw_(secret|code|token)/.test(sql));
  assert.ok(sql.includes("code_challenge_method = 'S256'"));
});

test("পরিসংখ্যানে গ্রাহক/আয়/পাইলট শূন্য, signing সৎভাবে অসংযুক্ত", async () => {
  const { s } = make();
  const c = s.registerClient(dev, clientBody());
  await login(s, c);
  const stats = s.stats(secOp);
  assert.equal(stats.customers, 0);
  assert.equal(stats.revenue, 0);
  assert.equal(stats.pilot, 0);
  assert.equal(stats.signingBound, false);
  assert.equal(stats.auditChain, false);
  assert.equal(stats.activeAccessTokens, 1);
});
