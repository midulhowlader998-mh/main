/**
 * Wave 23 Dev1 HTTP proof: SEC-35 MFA second factor, identity
 * kill switch, terms registry — end to end over real HTTP through
 * the wired app (no route-handler shortcuts).
 *
 * Flow: register -> login -> enroll+confirm MFA -> issue backup
 * codes -> logout -> password-only login answers an MFA challenge
 * with NO session cookie and the profile stays 401 -> wrong factor
 * 401 -> backup code completes, session cookie issued -> step-up
 * password-only refused, backup-code step-up ok -> backup reissue
 * password-only refused, password+factor 201 -> terms endpoints
 * show v1 placeholder + recorded acceptance -> ops freezes
 * registration (503) while login still works -> revive.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { createWiredApp } from "../wiring.js";
import { totpCode } from "../../modules/identity/secrets.ts";

async function withWired(fn) {
  const app = await createWiredApp({ loadModuleCode: false, rateLimit: false });
  const { port } = await app.start(0);
  try {
    return await fn(app, `http://127.0.0.1:${port}`);
  } finally {
    await app.close();
  }
}

class Client {
  constructor(base) { this.base = base; this.cookies = new Map(); }
  async req(method, path, { body, csrf = true } = {}) {
    const headers = {};
    if (this.cookies.size) {
      headers.cookie = [...this.cookies].map(([k, v]) => `${k}=${v}`).join("; ");
    }
    if (csrf && !["GET", "HEAD"].includes(method)) {
      const token = [...this.cookies].find(([k]) => k.endsWith("csrf"))?.[1];
      if (token) headers["x-csrf-token"] = token;
    }
    if (body !== undefined) headers["content-type"] = "application/json";
    const res = await fetch(`${this.base}${path}`, {
      method, headers,
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const setCookies = res.headers.getSetCookie();
    for (const setCookie of setCookies) {
      const [pair] = setCookie.split(";");
      const eq = pair.indexOf("=");
      const name = pair.slice(0, eq).trim();
      const value = pair.slice(eq + 1).trim();
      if (value === "" || /max-age=0/i.test(setCookie)) this.cookies.delete(name);
      else this.cookies.set(name, value);
    }
    const json = await res.json().catch(() => null);
    return { status: res.status, json, data: json?.data, error: json?.error, setCookies };
  }
  get(path) { return this.req("GET", path); }
  post(path, body = {}) { return this.req("POST", path, { body }); }
  hasSessionCookie() {
    return [...this.cookies.keys()].some((k) => k.endsWith("session"));
  }
}

const PASSWORD = "correct-horse-9";
async function registerAndLogin(base, handle) {
  const client = new Client(base);
  const reg = await client.post("/api/v1/auth/register", {
    email: `${handle}@example.com`, handle, displayName: handle,
    password: PASSWORD, dateOfBirth: "2000-01-15",
    termsAccepted: true, termsVersion: "v1",
  });
  assert.equal(reg.status, 202, JSON.stringify(reg.json));
  const login = await client.post("/api/v1/auth/login",
    { email: `${handle}@example.com`, password: PASSWORD });
  assert.equal(login.status, 200, JSON.stringify(login.json));
  assert.equal(login.data.mfaRequired, false);
  assert.ok(client.hasSessionCookie(), "session cookie issued");
  return { client, accountId: login.data.accountId };
}

test("SEC-35 + kill-switch + terms over HTTP", async () => {
  await withWired(async (app, base) => {
    const user = await registerAndLogin(base, "w23_user");
    const c = user.client;

    // Terms: current is the v1 placeholder, acceptance recorded.
    const terms = await new Client(base).get("/api/v1/identity/terms");
    assert.equal(terms.status, 200, JSON.stringify(terms.json));
    assert.equal(terms.data.version, "v1");
    assert.equal(terms.data.placeholder, true);
    assert.equal(terms.data.contentRef, null);
    const myTerms = await c.get("/api/v1/identity/terms/me");
    assert.equal(myTerms.data.acceptedVersion, "v1");
    assert.equal(myTerms.data.hasAcceptedCurrent, true);
    assert.equal(myTerms.data.placeholder, true);

    // Enroll + confirm MFA.
    const enroll = await c.post("/api/v1/auth/mfa/enroll", { password: PASSWORD });
    assert.equal(enroll.status, 201, JSON.stringify(enroll.json));
    const secret = enroll.data.secret;
    const confirm = await c.post("/api/v1/auth/mfa/confirm",
      { code: totpCode(secret, Date.now()) });
    assert.equal(confirm.status, 200, JSON.stringify(confirm.json));
    assert.equal(confirm.data.enabled, true);

    // Backup reissue password-only refused now that MFA is on;
    // password + next-step TOTP (confirm code cannot replay) works.
    const reissueNoFactor = await c.post("/api/v1/auth/backup-codes",
      { password: PASSWORD });
    assert.equal(reissueNoFactor.status, 401, JSON.stringify(reissueNoFactor.json));
    assert.equal(reissueNoFactor.error.code, "MFA_REQUIRED");
    const issued = await c.post("/api/v1/auth/backup-codes",
      { password: PASSWORD, totpCode: totpCode(secret, Date.now() + 31_000) });
    assert.equal(issued.status, 201, JSON.stringify(issued.json));
    const codes = issued.data.codes;
    assert.equal(codes.length, 10);

    const logout = await c.post("/api/v1/auth/logout", {});
    assert.equal(logout.status, 200, JSON.stringify(logout.json));
    assert.equal(c.hasSessionCookie(), false);

    // Password-only login: challenge, NO session cookie, no accountId.
    const anon = new Client(base);
    const challenge = await anon.post("/api/v1/auth/login",
      { email: "w23_user@example.com", password: PASSWORD });
    assert.equal(challenge.status, 200, JSON.stringify(challenge.json));
    assert.equal(challenge.data.mfaRequired, true);
    assert.equal(typeof challenge.data.challengeToken, "string");
    assert.deepEqual(challenge.data.methods, ["totp", "backup_code"]);
    assert.ok(!("accountId" in challenge.data));
    assert.equal(anon.hasSessionCookie(), false,
      "challenge must not set a session cookie");
    const profileAnon = await anon.get("/api/v1/identity/profile");
    assert.equal(profileAnon.status, 401);

    // Wrong factor refused; backup code completes and only then
    // does a session cookie exist.
    const wrong = await anon.post("/api/v1/auth/login/mfa",
      { challengeToken: challenge.data.challengeToken, backupCode: "AAAA-BBBB-CCCC-DDDD" });
    assert.equal(wrong.status, 401, JSON.stringify(wrong.json));
    assert.equal(wrong.error.code, "AUTH_INVALID");
    assert.equal(anon.hasSessionCookie(), false);
    const done = await anon.post("/api/v1/auth/login/mfa",
      { challengeToken: challenge.data.challengeToken, backupCode: codes[0] });
    assert.equal(done.status, 200, JSON.stringify(done.json));
    assert.equal(done.data.mfaRequired, false);
    assert.equal(done.data.accountId, user.accountId);
    assert.ok(anon.hasSessionCookie(), "session cookie after factor");
    const profile = await anon.get("/api/v1/identity/profile");
    assert.equal(profile.status, 200, JSON.stringify(profile.json));

    // Step-up: password alone refused, backup code stamps.
    const stepPassword = await anon.post("/api/v1/auth/step-up",
      { password: PASSWORD });
    assert.equal(stepPassword.status, 401, JSON.stringify(stepPassword.json));
    assert.equal(stepPassword.error.code, "MFA_REQUIRED");
    const stepCode = await anon.post("/api/v1/auth/step-up",
      { backupCode: codes[1] });
    assert.equal(stepCode.status, 200, JSON.stringify(stepCode.json));
    assert.equal(stepCode.data.method, "backup_code");

    // Backup reissue with password + a remaining backup code.
    const reissued = await anon.post("/api/v1/auth/backup-codes",
      { password: PASSWORD, backupCode: codes[2] });
    assert.equal(reissued.status, 201, JSON.stringify(reissued.json));
    assert.equal(reissued.data.codes.length, 10);

    // Kill switch: plain user denied; ops freezes registration
    // (503) while login (challenge flow) still works; revive.
    const denied = await anon.post("/api/v1/identity/kill-switch",
      { flag: "registration", enabled: false, reason: "nope" });
    assert.equal(denied.status, 403, JSON.stringify(denied.json));

    const ops = await registerAndLogin(base, "w23_person");
    app.services.rbac.bootstrapPlatformSuperAdmin(ops.accountId,
      { by: "host", reason: "wave23 identity test operator" });
    const noReason = await ops.client.post("/api/v1/identity/kill-switch",
      { flag: "registration", enabled: false });
    assert.equal(noReason.status, 400, JSON.stringify(noReason.json));
    const frozen = await ops.client.post("/api/v1/identity/kill-switch",
      { flag: "registration", enabled: false, reason: "incident" });
    assert.equal(frozen.status, 200, JSON.stringify(frozen.json));

    const regBody = {
      email: "w23_new@example.com", handle: "w23_new", displayName: "New",
      password: PASSWORD, dateOfBirth: "2000-01-15",
      termsAccepted: true, termsVersion: "v1",
    };
    const regFrozen = await new Client(base).post("/api/v1/auth/register", regBody);
    assert.equal(regFrozen.status, 503, JSON.stringify(regFrozen.json));
    assert.equal(regFrozen.error.code, "MODULE_DISABLED");

    const loginFrozen = await new Client(base).post("/api/v1/auth/login",
      { email: "w23_user@example.com", password: PASSWORD });
    assert.equal(loginFrozen.status, 200, JSON.stringify(loginFrozen.json));
    assert.equal(loginFrozen.data.mfaRequired, true,
      "login challenge still issued while registration frozen");

    const revived = await ops.client.post("/api/v1/identity/kill-switch",
      { flag: "registration", enabled: true });
    assert.equal(revived.status, 200, JSON.stringify(revived.json));
    const snapshot = await ops.client.get("/api/v1/identity/kill-switch");
    assert.equal(snapshot.data.flags.registration, true);
    const regOk = await new Client(base).post("/api/v1/auth/register", regBody);
    assert.equal(regOk.status, 202, JSON.stringify(regOk.json));
  });
});

test("SEC-36: placeholder-consent named on register/me/accept + readiness gate", async () => {
  const { createDefaultTermsRegistry, hashTermsContent } =
    await import("../terms-registry.js");
  const registry = createDefaultTermsRegistry();
  const app = await createWiredApp({
    loadModuleCode: false, rateLimit: false,
    identityDeps: { termsRegistry: registry },
  });
  const { port } = await app.start(0);
  const base = `http://127.0.0.1:${port}`;
  try {
    // Register answer names placeholder-consent explicitly.
    const c = new Client(base);
    const reg = await c.post("/api/v1/auth/register", {
      email: "sec36@example.com", handle: "sec36_user",
      displayName: "Sec36", password: PASSWORD,
      dateOfBirth: "2000-01-15", termsAccepted: true, termsVersion: "v1",
    });
    assert.equal(reg.status, 202, JSON.stringify(reg.json));
    assert.deepEqual(reg.data.terms, {
      version: "v1", placeholder: true,
      consentKind: "placeholder-consent", contentHash: null,
    });
    // Duplicate registration: identical terms summary, no new record.
    const dup = await new Client(base).post("/api/v1/auth/register", {
      email: "sec36@example.com", handle: "sec36_other",
      displayName: "Other", password: PASSWORD,
      dateOfBirth: "2000-01-15", termsAccepted: true, termsVersion: "v1",
    });
    assert.equal(dup.status, 202);
    assert.deepEqual(dup.data.terms, reg.data.terms);

    const login = await c.post("/api/v1/auth/login",
      { email: "sec36@example.com", password: PASSWORD });
    assert.equal(login.status, 200, JSON.stringify(login.json));

    const me = await c.get("/api/v1/identity/terms/me");
    assert.equal(me.data.placeholder, true);
    assert.equal(me.data.consentKind, "placeholder-consent");
    assert.equal(me.data.acceptedConsentKind, "placeholder-consent");
    assert.equal(me.data.hasAcceptedCurrent, true);
    assert.equal(me.data.requiresReconsent, false);

    // Readiness: terms gate fails while placeholder (public ok-only).
    const ready = await (await fetch(`${base}/health/ready`)).json();
    assert.deepEqual(ready.data.checks.terms, { ok: false });
    assert.equal(registry.readiness().ok, false);
    assert.match(registry.readiness().reason, /placeholder-consent/);

    // Operator publishes real text as v2 (hash-pinned, verified).
    const content = "operator-approved terms text (test fixture)";
    registry.registerVersion({
      version: "v2", contentRef: "docs/legal/terms-v2",
      contentHash: hashTermsContent(content), content,
    });
    registry.makeEffective("v2");

    // Old placeholder acceptance does not count: re-consent required.
    const meAfter = await c.get("/api/v1/identity/terms/me");
    assert.equal(meAfter.data.currentVersion, "v2");
    assert.equal(meAfter.data.placeholder, false);
    assert.equal(meAfter.data.consentKind, "terms-consent");
    assert.equal(meAfter.data.acceptedVersion, "v1");
    assert.equal(meAfter.data.acceptedConsentKind, "placeholder-consent");
    assert.equal(meAfter.data.hasAcceptedCurrent, false);
    assert.equal(meAfter.data.requiresReconsent, true);

    const readyAfter = await (await fetch(`${base}/health/ready`)).json();
    assert.deepEqual(readyAfter.data.checks.terms, { ok: true });

    const accepted = await c.post("/api/v1/identity/terms/accept",
      { termsVersion: "v2" });
    assert.equal(accepted.status, 200, JSON.stringify(accepted.json));
    assert.equal(accepted.data.placeholder, false);
    assert.equal(accepted.data.consentKind, "terms-consent");
    assert.equal(accepted.data.contentHash, hashTermsContent(content));
    assert.equal(accepted.data.hasAcceptedCurrent, true);
    const meFinal = await c.get("/api/v1/identity/terms/me");
    assert.equal(meFinal.data.requiresReconsent, false);
  } finally {
    await app.close();
  }
});
