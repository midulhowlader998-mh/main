/**
 * Steps 16-20 passkey shared wiring, real HTTP end to end: the six
 * WebAuthn routes mounted on the identity module, registration ->
 * usernameless login -> list -> revoke through the core's software
 * test-authenticator (real ES256 signatures; a real device/browser
 * and a real RP domain are NOT proven here — design section 6).
 * In-memory mode; live PostgreSQL (migration 0007) is not proven.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { createWiredApp } from "../wiring.js";
import { TestAuthenticator } from
  "../../modules/identity/passkey/test-authenticator.ts";

const ORIGIN = "https://example.com";
const PASSKEY_ENV = {
  WEBAUTHN_RP_ID: "example.com",
  WEBAUTHN_RP_NAME: "Example",
  WEBAUTHN_ORIGINS: ORIGIN,
};
const PASSWORD = "correct-horse-9";

async function withWired(options, fn) {
  const app = await createWiredApp({
    loadModuleCode: false, rateLimit: false,
    passkey: { env: PASSKEY_ENV },
    ...options,
  });
  const { port } = await app.start(0);
  try {
    return await fn(app, `http://127.0.0.1:${port}`);
  } finally {
    await app.close();
  }
}

class Client {
  constructor(base) {
    this.base = base;
    this.cookies = new Map();
  }
  async req(method, path, { body, headers = {}, csrf = true } = {}) {
    const h = { ...headers };
    if (this.cookies.size) {
      h.cookie = [...this.cookies].map(([k, v]) => `${k}=${v}`).join("; ");
    }
    if (csrf && !["GET", "HEAD"].includes(method)) {
      const token = [...this.cookies].find(([k]) => k.endsWith("csrf"))?.[1];
      if (token) h["x-csrf-token"] = token;
    }
    if (body !== undefined) h["content-type"] = "application/json";
    const res = await fetch(`${this.base}${path}`, {
      method, headers: h,
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    for (const setCookie of res.headers.getSetCookie()) {
      const [pair] = setCookie.split(";");
      const eq = pair.indexOf("=");
      const name = pair.slice(0, eq).trim();
      const value = pair.slice(eq + 1).trim();
      if (value === "" || /max-age=0/i.test(setCookie)) {
        this.cookies.delete(name);
      } else this.cookies.set(name, value);
    }
    const json = await res.json().catch(() => null);
    return {
      status: res.status, json, data: json?.data, error: json?.error,
      headers: res.headers,
    };
  }
  get(p, opts) { return this.req("GET", p, opts); }
  post(p, body = {}, opts = {}) {
    return this.req("POST", p, { body, ...opts });
  }
  delete(p, opts) { return this.req("DELETE", p, opts); }
  sessionCookie() {
    return [...this.cookies].find(([k]) => k.includes("session"))?.[1];
  }
}

async function makeUser(base, handle) {
  const client = new Client(base);
  const registered = await client.post("/api/v1/auth/register", {
    email: `${handle}@example.com`, handle, displayName: handle,
    password: PASSWORD, dateOfBirth: "1990-01-01",
    termsAccepted: true, termsVersion: "v1",
  });
  assert.equal(registered.status, 202, JSON.stringify(registered.json));
  const logged = await client.post("/api/v1/auth/login", {
    email: `${handle}@example.com`, password: PASSWORD,
  });
  assert.equal(logged.status, 200, JSON.stringify(logged.json));
  return { client, accountId: logged.data.accountId };
}

/** Register one passkey for a signed-in client; returns its view. */
async function registerPasskey(client, authenticator, label = "phone") {
  const options = await client.post(
    "/api/v1/auth/passkey/register/options", {},
    { headers: { origin: ORIGIN } });
  assert.equal(options.status, 200, JSON.stringify(options.json));
  const credential = authenticator.createResponse({
    challenge: options.data.challenge,
    rpId: options.data.rp.id,
    userId: options.data.user.id,
  }, ORIGIN);
  const verified = await client.post(
    "/api/v1/auth/passkey/register/verify",
    { credential, label }, { headers: { origin: ORIGIN } });
  assert.equal(verified.status, 200, JSON.stringify(verified.json));
  return { options: options.data, view: verified.data.passkey };
}

async function loginOptions(client) {
  const options = await client.post(
    "/api/v1/auth/passkey/login/options", {},
    { headers: { origin: ORIGIN } });
  assert.equal(options.status, 200, JSON.stringify(options.json));
  return options.data;
}

test("passkey: register -> login -> list -> revoke over real HTTP", async () => {
  const events = [];
  await withWired({
    identityDeps: { passkey: { onPasskeyEvent: (e) => events.push(e) } },
  }, async (app, base) => {
    assert.deepEqual(app.passkey, {
      configured: true, rpId: "example.com",
      repoMode: "in-memory", auditBound: false,
    });
    const { client, accountId } = await makeUser(base, "pk_person");
    const authenticator = new TestAuthenticator();
    const { options, view } = await registerPasskey(client, authenticator);

    // Options shape: RP from config, handle (never email) as the
    // user name, ES256/EdDSA only, discoverable + UV required.
    assert.equal(options.rp.id, "example.com");
    assert.equal(options.user.name, "pk_person");
    assert.deepEqual(options.pubKeyCredParams,
      [{ type: "public-key", alg: -7 }, { type: "public-key", alg: -8 }]);
    assert.equal(options.authenticatorSelection.residentKey, "required");
    assert.equal(options.authenticatorSelection.userVerification, "required");
    assert.equal(view.label, "phone");
    assert.equal(view.lastUsedAt, null);
    assert.ok(!("credentialId" in view) && !("publicKeyCose" in view));

    const listed = await client.get("/api/v1/auth/passkeys");
    assert.equal(listed.status, 200);
    assert.deepEqual(listed.data.passkeys.map((p) => p.id), [view.id]);

    // Usernameless login from a fresh client: session + trusted
    // device cookies, token never in the body, /auth/me proves it.
    const anon = new Client(base);
    const loginOpts = await loginOptions(anon);
    assert.deepEqual(loginOpts.allowCredentials, []);
    assert.equal(loginOpts.userVerification, "required");
    const assertion = authenticator.getResponse(
      { challenge: loginOpts.challenge, rpId: loginOpts.rpId }, ORIGIN);
    const logged = await anon.post("/api/v1/auth/passkey/login/verify",
      { credential: assertion, deviceLabel: "phone" },
      { headers: { origin: ORIGIN } });
    assert.equal(logged.status, 200, JSON.stringify(logged.json));
    assert.equal(logged.data.accountId, accountId);
    assert.equal(logged.data.mfaRequired, false);
    assert.equal(logged.data.emailVerified, false);
    assert.ok(!JSON.stringify(logged.data).includes("sessionToken"));
    const setCookies = logged.headers.getSetCookie().join("\n");
    assert.match(setCookies, /__Host-session=/);
    assert.match(setCookies, /__Host-device=/);
    const me = await anon.get("/api/v1/auth/me");
    assert.equal(me.status, 200);
    assert.equal(me.data.accountId, accountId);

    // Replay of the same assertion (spent challenge) fails generic.
    const replay = await new Client(base).post(
      "/api/v1/auth/passkey/login/verify", { credential: assertion },
      { headers: { origin: ORIGIN } });
    assert.equal(replay.status, 401);
    assert.equal(replay.error.code, "PASSKEY_FAILED");
    assert.equal(replay.error.details, undefined);

    // Revoke (fresh step-up from the passkey login itself), then
    // the credential is dead and a second revoke is idempotent.
    const revoked = await anon.delete(`/api/v1/auth/passkeys/${view.id}`,
      { headers: { origin: ORIGIN } });
    assert.equal(revoked.status, 200, JSON.stringify(revoked.json));
    assert.deepEqual(revoked.data, { revoked: true });
    const again = await anon.delete(`/api/v1/auth/passkeys/${view.id}`,
      { headers: { origin: ORIGIN } });
    assert.equal(again.status, 200);
    assert.deepEqual((await anon.get("/api/v1/auth/passkeys")).data,
      { passkeys: [] });

    const deadOpts = await loginOptions(new Client(base));
    const dead = await new Client(base).post(
      "/api/v1/auth/passkey/login/verify",
      { credential: authenticator.getResponse(
        { challenge: deadOpts.challenge, rpId: deadOpts.rpId }, ORIGIN) },
      { headers: { origin: ORIGIN } });
    assert.equal(dead.status, 401);
    assert.equal(dead.error.code, "PASSKEY_FAILED");
    assert.equal(dead.error.details, undefined);

    // Audit hook saw outcomes only — no challenge/credential/key.
    assert.deepEqual(events.map((e) => e.outcome), [
      "passkey_registered", "passkey_authenticated",
      "passkey_authentication_failed", "passkey_revoked",
      "passkey_authentication_failed",
    ]);
    for (const e of events) {
      assert.deepEqual(Object.keys(e).sort(),
        ["accountId", "label", "outcome", "passkeyId", "reason"]
          .filter((k) => k in e).sort());
    }
    assert.ok(!JSON.stringify(events).includes(
      authenticator.credentialId.toString("base64url")));
  });
});

test("passkey: unauthenticated, CSRF-less and foreign-credential access refused", async () => {
  await withWired({}, async (app, base) => {
    const anon = new Client(base);
    for (const attempt of [
      () => anon.post("/api/v1/auth/passkey/register/options", {},
        { headers: { origin: ORIGIN } }),
      () => anon.post("/api/v1/auth/passkey/register/verify",
        { credential: {} }, { headers: { origin: ORIGIN } }),
      () => anon.get("/api/v1/auth/passkeys"),
      () => anon.delete("/api/v1/auth/passkeys/some-id",
        { headers: { origin: ORIGIN } }),
    ]) {
      const res = await attempt();
      assert.equal(res.status, 401, JSON.stringify(res.json));
    }

    const owner = await makeUser(base, "pk_owner");
    const authenticator = new TestAuthenticator();
    const { view } = await registerPasskey(owner.client, authenticator);

    // Cookie-authenticated writes without the CSRF token: 403.
    const noCsrfOptions = await owner.client.post(
      "/api/v1/auth/passkey/register/options", {},
      { headers: { origin: ORIGIN }, csrf: false });
    assert.equal(noCsrfOptions.status, 403);
    const noCsrfDelete = await owner.client.delete(
      `/api/v1/auth/passkeys/${view.id}`,
      { headers: { origin: ORIGIN }, csrf: false });
    assert.equal(noCsrfDelete.status, 403);

    // Another account cannot see or revoke the owner's credential;
    // foreign and unknown ids answer identically (no oracle).
    const other = await makeUser(base, "pk_other");
    assert.deepEqual((await other.client.get("/api/v1/auth/passkeys")).data,
      { passkeys: [] });
    const foreign = await other.client.delete(
      `/api/v1/auth/passkeys/${view.id}`, { headers: { origin: ORIGIN } });
    const unknown = await other.client.delete(
      "/api/v1/auth/passkeys/does-not-exist",
      { headers: { origin: ORIGIN } });
    for (const res of [foreign, unknown]) {
      assert.equal(res.status, 401, JSON.stringify(res.json));
      assert.equal(res.error.code, "PASSKEY_FAILED");
      assert.equal(res.error.details, undefined);
    }
    // The owner's credential survived both attempts.
    assert.deepEqual(
      (await owner.client.get("/api/v1/auth/passkeys")).data.passkeys
        .map((p) => p.id),
      [view.id]);
  });
});

test("passkey: wrong Origin refused at the server layer; wrong ceremony origin burns the challenge", async () => {
  await withWired({
    // A CORS-allowlisted origin that is NOT an RP origin must still
    // fail the passkey handler's exact Origin check.
    corsOrigins: ["https://other.example.net"],
  }, async (app, base) => {
    const { client } = await makeUser(base, "pk_origin");
    const authenticator = new TestAuthenticator();
    await registerPasskey(client, authenticator);

    const anon = new Client(base);
    for (const headers of [
      { origin: "https://evil.example.com" },
      { origin: "https://other.example.net" },
      {}, // missing Origin fails the ceremony check
    ]) {
      const res = await anon.post(
        "/api/v1/auth/passkey/login/options", {}, { headers });
      assert.equal(res.status, 403, JSON.stringify(res.json));
    }

    // Correct header, wrong origin inside clientDataJSON: generic
    // 401, and the challenge is spent — a corrected retry on the
    // same challenge still fails.
    const opts = await loginOptions(anon);
    const wrongOrigin = authenticator.getResponse(
      { challenge: opts.challenge, rpId: opts.rpId }, ORIGIN,
      { origin: "https://evil.example.com" });
    const refused = await anon.post("/api/v1/auth/passkey/login/verify",
      { credential: wrongOrigin }, { headers: { origin: ORIGIN } });
    assert.equal(refused.status, 401);
    assert.equal(refused.error.code, "PASSKEY_FAILED");
    assert.equal(refused.error.details, undefined);
    const corrected = authenticator.getResponse(
      { challenge: opts.challenge, rpId: opts.rpId }, ORIGIN);
    const retry = await anon.post("/api/v1/auth/passkey/login/verify",
      { credential: corrected }, { headers: { origin: ORIGIN } });
    assert.equal(retry.status, 401);
    assert.equal(retry.error.code, "PASSKEY_FAILED");
  });
});

test("passkey: stale step-up blocks register/revoke; kill switch blocks register only", async () => {
  let clock = new Date("2026-12-21T00:00:00.000Z");
  await withWired({ now: () => clock }, async (app, base) => {
    const { client } = await makeUser(base, "pk_stepup");
    const authenticator = new TestAuthenticator();
    const { view } = await registerPasskey(client, authenticator);

    // Eleven minutes after login the step-up stamp is stale.
    clock = new Date(clock.getTime() + 11 * 60 * 1000);
    const staleOptions = await client.post(
      "/api/v1/auth/passkey/register/options", {},
      { headers: { origin: ORIGIN } });
    assert.equal(staleOptions.status, 401);
    assert.equal(staleOptions.error.code, "MFA_REQUIRED");
    assert.deepEqual(staleOptions.error.details,
      { reason: "step_up_required" });
    const staleDelete = await client.delete(
      `/api/v1/auth/passkeys/${view.id}`, { headers: { origin: ORIGIN } });
    assert.equal(staleDelete.status, 401);
    assert.equal(staleDelete.error.code, "MFA_REQUIRED");

    // Step up again (password proof) and registration reopens.
    const stepped = await client.post("/api/v1/auth/step-up",
      { password: PASSWORD }, { headers: { origin: ORIGIN } });
    assert.equal(stepped.status, 200, JSON.stringify(stepped.json));

    // Kill switch `module` off: registration (mutation) 503s, but
    // passkey login and revoke stay open (design 2.3).
    app.services.identity.killSwitch.set("module", false,
      { by: "test", reason: "freeze" });
    const frozen = await client.post(
      "/api/v1/auth/passkey/register/options", {},
      { headers: { origin: ORIGIN } });
    assert.equal(frozen.status, 503);
    assert.equal(frozen.error.code, "MODULE_DISABLED");

    const anon = new Client(base);
    const opts = await loginOptions(anon);
    const logged = await anon.post("/api/v1/auth/passkey/login/verify",
      { credential: authenticator.getResponse(
        { challenge: opts.challenge, rpId: opts.rpId }, ORIGIN) },
      { headers: { origin: ORIGIN } });
    assert.equal(logged.status, 200, JSON.stringify(logged.json));
    const revoked = await anon.delete(`/api/v1/auth/passkeys/${view.id}`,
      { headers: { origin: ORIGIN } });
    assert.equal(revoked.status, 200, JSON.stringify(revoked.json));
  });
});

test("passkey: presented session is revoked on passkey login (fixation)", async () => {
  await withWired({}, async (app, base) => {
    const { client } = await makeUser(base, "pk_fixation");
    const authenticator = new TestAuthenticator();
    await registerPasskey(client, authenticator);
    const planted = new Client(base);
    planted.cookies = new Map(client.cookies);
    const plantedToken = planted.sessionCookie();
    assert.ok(plantedToken);

    const opts = await loginOptions(planted);
    const logged = await planted.post("/api/v1/auth/passkey/login/verify",
      { credential: authenticator.getResponse(
        { challenge: opts.challenge, rpId: opts.rpId }, ORIGIN) },
      { headers: { origin: ORIGIN } });
    assert.equal(logged.status, 200, JSON.stringify(logged.json));
    assert.notEqual(planted.sessionCookie(), plantedToken);

    // The presented (planted) session is dead server-side.
    const stale = new Client(base);
    stale.cookies = new Map(client.cookies);
    assert.equal((await stale.get("/api/v1/auth/me")).status, 401);
    assert.equal((await planted.get("/api/v1/auth/me")).status, 200);
  });
});

test("passkey: unconfigured answers honest 503; partial config aborts boot", async () => {
  await withWired({ passkey: { env: {} } }, async (app, base) => {
    assert.deepEqual(app.passkey, {
      configured: false, rpId: null, repoMode: null, auditBound: false,
    });
    assert.equal(app.services.passkey, null);
    const anon = new Client(base);
    const options = await anon.post("/api/v1/auth/passkey/login/options", {});
    assert.equal(options.status, 503);
    assert.equal(options.error.code, "MODULE_DISABLED");
    assert.deepEqual(options.error.details, { reason: "not_configured" });

    const { client } = await makeUser(base, "pk_unconfigured");
    for (const attempt of [
      () => client.post("/api/v1/auth/passkey/register/options", {}),
      () => client.get("/api/v1/auth/passkeys"),
      () => client.delete("/api/v1/auth/passkeys/some-id"),
    ]) {
      const res = await attempt();
      assert.equal(res.status, 503, JSON.stringify(res.json));
      assert.deepEqual(res.error.details, { reason: "not_configured" });
    }
  });

  // Half a config is a boot failure, never a silent RP guess.
  await assert.rejects(
    createWiredApp({
      rateLimit: false,
      passkey: { env: { WEBAUTHN_RP_ID: "example.com" } },
    }),
    /must be set together/);
  await assert.rejects(
    createWiredApp({
      rateLimit: false,
      passkey: { env: {
        WEBAUTHN_RP_ID: "example.com", WEBAUTHN_RP_NAME: "Example",
        WEBAUTHN_ORIGINS: "https://unrelated.example.net",
      } },
    }),
    /origin host must be rpId/);
});

test("passkey: declared login-options bucket limits challenge minting", async () => {
  await withWired({
    // Server buckets wide open; only the declared per-route bucket
    // (30 / 15 min per IP) can trip.
    rateLimit: { max: 100_000, authMax: 100_000, accountMax: 100_000 },
  }, async (app, base) => {
    const anon = new Client(base);
    let last = null;
    for (let i = 0; i < 31; i++) {
      last = await anon.post("/api/v1/auth/passkey/login/options", {},
        { headers: { origin: ORIGIN } });
      if (i < 30) assert.equal(last.status, 200, `attempt ${i + 1}`);
    }
    assert.equal(last.status, 429, JSON.stringify(last.json));
    assert.equal(last.error.code, "RATE_LIMITED");
  });
});
