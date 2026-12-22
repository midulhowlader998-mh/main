import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { SsoProviderService, redactForLog, ssoConsentScreen } from "../index.js";

const dev = { tenantId: "t1", actorId: "dev1", role: "developer", ageBand: "adult" };
const user = { tenantId: "t1", actorId: "user1", role: "member", ageBand: "adult" };
const secOp = { tenantId: "t1", actorId: "sec1", role: "security_operator", staffGrant: true, ageBand: "adult" };
const T0 = Date.parse("2026-01-01T00:00:00Z");
const VERIFIER = "verifier-0123456789-abcdefghijklmnopqrstuvwxyz-ABCDEFG";
const CHALLENGE = createHash("sha256").update(VERIFIER).digest("base64url");
const make = (opts = {}) => {
  let now = T0;
  const s = new SsoProviderService({ now: () => now,
    issuer: "https://identity.example.com", ...opts });
  return { s, advance: (ms) => { now += ms; } };
};
const body = (over = {}) => ({ name: "Example Site",
  redirectUris: ["https://app.example.com/auth/callback"],
  scopes: ["openid", "profile", "email", "offline_access"], ...over });
const code = (fn) => { try { fn(); } catch (e) { return e.code; } return null; };
const acode = async (p) => { try { await p; } catch (e) { return e.code; } return null; };
const prepare = (s, c, over = {}, actor = user) =>
  s.prepareAuthorization(actor, { clientId: c.clientId, responseType: "code",
    redirectUri: "https://app.example.com/auth/callback",
    scopes: ["openid", "profile", "email"],
    state: "state-12345678", nonce: "nonce-12345678",
    codeChallenge: CHALLENGE, codeChallengeMethod: "S256", ...over });
const login = async (s, c, over = {}, actor = user) => {
  const prep = prepare(s, c, over, actor);
  const approved = s.approveAuthorization(actor, prep.requestId);
  const tokens = await s.exchangeToken({ grantType: "authorization_code",
    clientId: c.clientId, clientSecret: c.clientSecret,
    code: approved.code,
    redirectUri: "https://app.example.com/auth/callback",
    codeVerifier: VERIFIER });
  return { approved, tokens };
};

test("দেহে ভাড়াটে/ভূমিকা/বয়স/সম্মতি বসানো যায় না", () => {
  const { s } = make();
  for (const field of ["tenantId", "actorId", "role", "ageBand", "isMinor",
    "staffGrant", "secretHash", "consentGranted", "isAdmin", "sub"])
    assert.equal(code(() => s.registerClient(dev,
      body({ [field]: "x" }))), "FORBIDDEN_FIELD", field);
  const c = s.registerClient(dev, body());
  assert.equal(code(() => prepare(s, c, { ageBand: "adult" },
    { tenantId: "t1", actorId: "kid1", role: "member", ageBand: "minor" })),
    "FORBIDDEN_FIELD");
});

test("টোকেন দিয়ে মূল অ্যাকাউন্টের ক্ষমতা মেলে না", async () => {
  const { s } = make();
  const c = s.registerClient(dev, body());
  const { tokens } = await login(s, c);
  for (const scope of ["billing.write", "keys.manage", "admin.all", "*"])
    assert.equal(code(() => s.authenticateAccessToken(tokens.accessToken,
      { tenantId: "t1", scope })), "INVALID_SCOPE", scope);
  // access টোকেন রিফ্রেশ হিসেবে বা কোড হিসেবে চলে না
  assert.equal(await acode(s.exchangeToken({ grantType: "refresh_token",
    clientId: c.clientId, clientSecret: c.clientSecret,
    refreshToken: tokens.accessToken })), "INVALID_GRANT");
});

test("অন্য ক্লায়েন্টের কোড/টোকেন চুরি করে ব্যবহার হয় না", async () => {
  const { s } = make();
  const c1 = s.registerClient(dev, body());
  const c2 = s.registerClient(dev, body({ name: "Other Site" }));
  const prep = prepare(s, c1);
  const approved = s.approveAuthorization(user, prep.requestId);
  assert.equal(await acode(s.exchangeToken(
    { grantType: "authorization_code", clientId: c2.clientId,
      clientSecret: c2.clientSecret, code: approved.code,
      redirectUri: "https://app.example.com/auth/callback",
      codeVerifier: VERIFIER })), "INVALID_GRANT");
  const { tokens } = await login(s, c1,
    { scopes: ["openid", "offline_access"] });
  assert.equal(s.introspect({ clientId: c2.clientId,
    clientSecret: c2.clientSecret, token: tokens.accessToken }).active,
    false);
  s.revokeToken({ clientId: c2.clientId, clientSecret: c2.clientSecret,
    token: tokens.accessToken });
  assert.ok(s.authenticateAccessToken(tokens.accessToken));
});

test("public ক্লায়েন্টে secret পাঠালে বা PKCE ভুল হলে নয়", async () => {
  const { s } = make();
  const c = s.registerClient(dev, body({ clientType: "public" }));
  const prep = prepare(s, c);
  const approved = s.approveAuthorization(user, prep.requestId);
  assert.equal(await acode(s.exchangeToken(
    { grantType: "authorization_code", clientId: c.clientId,
      clientSecret: "sso_secret_fake", code: approved.code,
      redirectUri: "https://app.example.com/auth/callback",
      codeVerifier: VERIFIER })), "INVALID_CLIENT");
  assert.equal(await acode(s.exchangeToken(
    { grantType: "authorization_code", clientId: c.clientId,
      code: approved.code,
      redirectUri: "https://app.example.com/auth/callback",
      codeVerifier: "wrong-verifier-0123456789-abcdefghijklmnopqrstuv" })),
    "INVALID_GRANT");
});

test("মেয়াদোত্তীর্ণ access টোকেন ও অনুরোধ অচল", async () => {
  const { s, advance } = make();
  const c = s.registerClient(dev, body());
  const prep = prepare(s, c);
  advance(601000);
  assert.equal(code(() => s.approveAuthorization(user, prep.requestId)),
    "INVALID_STATE");
  const { tokens } = await login(s, c);
  advance(3601000);
  assert.equal(code(() => s.authenticateAccessToken(tokens.accessToken)),
    "INVALID_TOKEN");
  assert.equal(await acode(s.userinfo(tokens.accessToken)), "INVALID_TOKEN");
});

test("ভুল বদল-চেষ্টার ঝড় হার-সীমায় থামে", async () => {
  const { s } = make({ maxFailedExchangePerWindow: 3 });
  const c = s.registerClient(dev, body());
  let last = null;
  for (let i = 0; i < 5; i++) {
    last = await acode(s.exchangeToken(
      { grantType: "authorization_code", clientId: c.clientId,
        clientSecret: "sso_secret_wrong", code: "sso_code_fake",
        redirectUri: "https://app.example.com/auth/callback",
        codeVerifier: VERIFIER }, { ip: "203.0.113.9" }));
  }
  assert.equal(last, "RATE_LIMITED");
  assert.ok(!JSON.stringify(s.auditTrail(secOp)).includes("203.0.113.9"));
});

test("অডিট ও লগে কাঁচা secret/কোড/টোকেন/হ্যাশ নেই", async () => {
  const { s } = make();
  const c = s.registerClient(dev, body());
  const { approved, tokens } = await login(s, c,
    { scopes: ["openid", "offline_access"] });
  const audit = JSON.stringify(s.auditTrail(secOp));
  for (const secret of [c.clientSecret, approved.code,
    tokens.accessToken, tokens.refreshToken])
    assert.ok(!audit.includes(secret));
  const redacted = JSON.stringify(redactForLog(
    { clientSecret: c.clientSecret, note: `code ${approved.code}`,
      nested: { accessToken: tokens.accessToken } }));
  assert.ok(!redacted.includes(c.clientSecret));
  assert.ok(!redacted.includes(approved.code));
  assert.ok(!redacted.includes(tokens.accessToken));
});

test("সম্মতি পর্দা নকল করা যায় না: নাম escape, হোস্ট হুবহু", () => {
  const { s } = make();
  assert.equal(code(() => s.registerClient(dev,
    body({ name: "Real</b><script>alert(1)</script>" }))), "VALIDATION");
  const c = s.registerClient(dev, body());
  const prep = prepare(s, c);
  assert.equal(prep.redirectHost, "app.example.com");
  const screen = ssoConsentScreen(
    { ...prep, client: { name: "<script>alert(1)</script>" } }, "bn");
  assert.equal(screen.clientName,
    "&lt;script&gt;alert(1)&lt;/script&gt;");
  assert.equal(code(() => prepare(s, c,
    { redirectUri: "https://app.example.com@evil.example.com/cb" })),
    "INVALID_REDIRECT_URI");
});

test("signing port ব্যর্থ হলে টোকেনও মেলে না, ভুয়া id_token নয়", async () => {
  const { s } = make({ tokenSigner: async () => { throw new Error("down"); } });
  const c = s.registerClient(dev, body());
  const prep = prepare(s, c);
  const approved = s.approveAuthorization(user, prep.requestId);
  assert.equal(await acode(s.exchangeToken(
    { grantType: "authorization_code", clientId: c.clientId,
      clientSecret: c.clientSecret, code: approved.code,
      redirectUri: "https://app.example.com/auth/callback",
      codeVerifier: VERIFIER })), "PORT_UNBOUND");
  assert.equal(s.stats(secOp).activeAccessTokens, 0);
});

test("profile port ব্যর্থ হলে সৎ ৫০৩, বানানো userinfo নয়", async () => {
  const { s } = make({ profileResolver: async () => {
    throw new Error("down"); } });
  const c = s.registerClient(dev, body());
  const { tokens } = await login(s, c);
  assert.equal(await acode(s.userinfo(tokens.accessToken)), "PORT_UNBOUND");
});

test("রিফ্রেশে স্কোপ বাড়ানো যায় না, কমানো যায়", async () => {
  const { s } = make();
  const c = s.registerClient(dev, body());
  const { tokens } = await login(s, c,
    { scopes: ["openid", "profile", "offline_access"] });
  assert.equal(await acode(s.exchangeToken({ grantType: "refresh_token",
    clientId: c.clientId, clientSecret: c.clientSecret,
    refreshToken: tokens.refreshToken, scopes: ["openid", "email"] })),
    "INVALID_SCOPE");
});

test("অজানা/ভুল আকারের টোকেন একই সাধারণ ত্রুটি পায়", async () => {
  const { s } = make();
  for (const bad of [null, "", "garbage", "sso_rt_abc", 42])
    assert.equal(code(() => s.authenticateAccessToken(bad)), "INVALID_TOKEN");
  assert.equal(await acode(s.userinfo("sso_at_unknown")), "INVALID_TOKEN");
});
