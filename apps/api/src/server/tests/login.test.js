/**
 * Login steps: the HTTP login path end to end over real HTTP —
 * cookie flags and Max-Age matching the stored session expiry,
 * one-shape AUTH_INVALID failures, session-fixation revocation of a
 * presented cookie, the declared per-route IP rate limit (no email
 * bucket), login-CSRF Origin refusal, the audit-hook wiring
 * (bound only with an injected audit service + chain tenantId,
 * async append failures included), and the trusted-device cookie
 * (login design 7.1: issued on login, lock exemption with password
 * proof, rotation kills the old token, no power on other routes).
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { createWiredApp, createLoginAuditHook } from "../wiring.js";
import { createApp, normalizeSessionConfig } from "../index.js";
import { InMemoryIdentityRepository } from "../../modules/identity/memory-repository.ts";
import { AuditService } from "../../modules/audit/service.js";

async function withWired(options, fn) {
  const app = await createWiredApp({ loadModuleCode: false, rateLimit: false, ...options });
  const { port } = await app.start(0);
  try {
    return await fn(app, `http://127.0.0.1:${port}`);
  } finally {
    await app.close();
  }
}

/** Minimal client: explicit cookie header per request, raw Set-Cookie kept. */
async function req(base, method, path, { body, cookie, headers = {} } = {}) {
  const h = { ...headers };
  if (cookie) h.cookie = cookie;
  if (body !== undefined) h["content-type"] = "application/json";
  const res = await fetch(`${base}${path}`, {
    method, headers: h, body: body === undefined ? undefined : JSON.stringify(body),
  });
  const json = await res.json().catch(() => null);
  return {
    status: res.status, json, data: json?.data, error: json?.error,
    headers: res.headers, setCookies: res.headers.getSetCookie(),
  };
}
const post = (base, path, body, opts) => req(base, "POST", path, { body, ...opts });
const get = (base, path, opts) => req(base, "GET", path, opts);

const PASSWORD = "correct-horse-9";
async function register(base, handle) {
  const res = await post(base, "/api/v1/auth/register", {
    email: `${handle}@example.com`, handle, displayName: handle,
    password: PASSWORD, dateOfBirth: "2000-01-15",
    termsAccepted: true, termsVersion: "v1",
  });
  assert.equal(res.status, 202, JSON.stringify(res.json));
}
async function login(base, handle, opts = {}) {
  const { body = {}, ...rest } = opts;
  return post(base, "/api/v1/auth/login",
    { email: `${handle}@example.com`, password: PASSWORD, ...body }, rest);
}
function cookieValue(setCookies, name) {
  const line = setCookies.find((c) => c.startsWith(`${name}=`));
  return line ? line.slice(name.length + 1).split(";")[0] : null;
}
function cookieLine(setCookies, name) {
  return setCookies.find((c) => c.startsWith(`${name}=`)) ?? "";
}
function maxAgeOf(line) {
  const match = line.match(/Max-Age=(\d+)/);
  return match ? Number(match[1]) : null;
}

// Default lifetimes (identity DEFAULT_IDENTITY_CONFIG, login design
// 2.3): not remembered = 12h, rememberMe = 30d. Asserted exactly, and
// expiresAt is bracketed by the request window + TTL — a fixed
// tolerance around "now" flakes whenever scrypt login takes longer
// than the tolerance under parallel test load, because expiresAt is
// minted after password verification, not when the request started.
const SHORT_MAX_AGE = 12 * 60 * 60;
const REMEMBERED_MAX_AGE = 30 * 24 * 60 * 60;
function assertLifetime(res, expectedMaxAge, before, after, label) {
  const sessionLine = cookieLine(res.setCookies, "__Host-session");
  const csrfLine = cookieLine(res.setCookies, "__Host-csrf");
  assert.equal(maxAgeOf(sessionLine), expectedMaxAge,
    `${label}: session Max-Age exact: ${sessionLine}`);
  assert.equal(maxAgeOf(csrfLine), expectedMaxAge,
    `${label}: csrf Max-Age shares the session lifetime: ${csrfLine}`);
  const expiresMs = Date.parse(res.data.expiresAt);
  assert.ok(expiresMs >= before + expectedMaxAge * 1000,
    `${label}: expiresAt ${res.data.expiresAt} not before window+TTL`);
  assert.ok(expiresMs <= after + expectedMaxAge * 1000,
    `${label}: expiresAt ${res.data.expiresAt} not after window+TTL`);
  return sessionLine;
}

test("login e2e: cookie flags, Max-Age matches session expiry, me works", async () => {
  await withWired({}, async (_app, base) => {
    await register(base, "person_a");
    const before = Date.now();
    const res = await login(base, "person_a");
    const after = Date.now();
    assert.equal(res.status, 200, JSON.stringify(res.json));
    assert.equal(res.data.emailVerified, false, "pending verification stated, not hidden");

    const sessionLine = assertLifetime(res, SHORT_MAX_AGE, before, after, "short login");
    const csrfLine = cookieLine(res.setCookies, "__Host-csrf");
    assert.ok(sessionLine, "session cookie issued");
    assert.ok(csrfLine, "csrf cookie issued");
    for (const flag of ["HttpOnly", "Secure", "SameSite=Lax", "Path=/"]) {
      assert.ok(sessionLine.includes(flag), `session cookie has ${flag}: ${sessionLine}`);
    }
    assert.ok(!/Domain=/i.test(sessionLine), "__Host- cookie carries no Domain");
    for (const flag of ["Secure", "SameSite=Lax", "Path=/"]) {
      assert.ok(csrfLine.includes(flag), `csrf cookie has ${flag}: ${csrfLine}`);
    }
    assert.ok(!csrfLine.includes("HttpOnly"), "csrf cookie is readable by page JS");

    const token = cookieValue(res.setCookies, "__Host-session");
    assert.ok(token && !JSON.stringify(res.json).includes(token),
      "session token never appears in the body");
    const me = await get(base, "/api/v1/auth/me", { cookie: `__Host-session=${token}` });
    assert.equal(me.status, 200);
    assert.equal(me.data.accountId, res.data.accountId);
    assert.equal((await get(base, "/api/v1/auth/me")).status, 401);

    // CSRF recovery re-issue is capped at the short session's remaining
    // life — it must not hand back the 30-day default.
    const csrfRes = await get(base, "/api/v1/auth/csrf",
      { cookie: `__Host-session=${token}` });
    assert.equal(csrfRes.status, 200);
    const reissuedAge = maxAgeOf(cookieLine(csrfRes.setCookies, "__Host-csrf"));
    assert.ok(reissuedAge > 0 && reissuedAge <= SHORT_MAX_AGE,
      `re-issued csrf Max-Age ${reissuedAge} within short session life`);

    // rememberMe earns the longer lifetime; its Max-Age still matches
    // its own expiresAt (no two lifetimes in two places).
    const rememberedBefore = Date.now();
    const remembered = await login(base, "person_a", { body: { rememberMe: true } });
    const rememberedAfter = Date.now();
    assert.equal(remembered.status, 200);
    assertLifetime(remembered, REMEMBERED_MAX_AGE,
      rememberedBefore, rememberedAfter, "remembered login");

    // Only literal boolean true remembers over HTTP too (2.3): a string
    // "true" is the short lifetime, never an error.
    const stringBefore = Date.now();
    const stringRemembered = await login(base, "person_a",
      { body: { rememberMe: "true" } });
    const stringAfter = Date.now();
    assert.equal(stringRemembered.status, 200);
    assertLifetime(stringRemembered, SHORT_MAX_AGE,
      stringBefore, stringAfter, 'rememberMe="true" login');
  });
});

test("wrong password and unknown email: identical 401 AUTH_INVALID, no cookie", async () => {
  await withWired({}, async (_app, base) => {
    await register(base, "person_b");
    const wrong = await post(base, "/api/v1/auth/login",
      { email: "person_b@example.com", password: "wrong-password-1" });
    const unknown = await post(base, "/api/v1/auth/login",
      { email: "nobody_here@example.com", password: "wrong-password-1" });
    for (const res of [wrong, unknown]) {
      assert.equal(res.status, 401);
      assert.equal(res.error.code, "AUTH_INVALID");
      assert.equal(res.setCookies.length, 0, "failed login issues no cookie");
    }
    assert.deepEqual(
      { code: wrong.error.code, message: wrong.error.message,
        messageBn: wrong.error.messageBn, details: wrong.error.details },
      { code: unknown.error.code, message: unknown.error.message,
        messageBn: unknown.error.messageBn, details: unknown.error.details },
      "failure shape reveals neither existence nor reason",
    );
  });
});

test("session fixation: presented session is revoked on successful login", async () => {
  await withWired({}, async (_app, base) => {
    await register(base, "person_c");
    await register(base, "person_d");
    const first = await login(base, "person_c");
    const oldToken = cookieValue(first.setCookies, "__Host-session");
    assert.equal((await get(base, "/api/v1/auth/me",
      { cookie: `__Host-session=${oldToken}` })).status, 200);

    // A FAILED login must not revoke the presented session.
    const failed = await post(base, "/api/v1/auth/login",
      { email: "person_c@example.com", password: "wrong-password-1" },
      { cookie: `__Host-session=${oldToken}` });
    assert.equal(failed.status, 401);
    assert.equal((await get(base, "/api/v1/auth/me",
      { cookie: `__Host-session=${oldToken}` })).status, 200,
      "failed login leaves the presented session alive");

    // Successful login presenting the old cookie: old dies, new differs.
    const second = await login(base, "person_c",
      { cookie: `__Host-session=${oldToken}` });
    assert.equal(second.status, 200, JSON.stringify(second.json));
    const newToken = cookieValue(second.setCookies, "__Host-session");
    assert.ok(newToken && newToken !== oldToken, "fresh token, never the presented one");
    assert.equal((await get(base, "/api/v1/auth/me",
      { cookie: `__Host-session=${oldToken}` })).status, 401,
      "presented session revoked server-side");
    assert.equal((await get(base, "/api/v1/auth/me",
      { cookie: `__Host-session=${newToken}` })).status, 200);

    // Cross-account: another account's planted session dies too.
    const other = await login(base, "person_d");
    const otherToken = cookieValue(other.setCookies, "__Host-session");
    const planted = await login(base, "person_c",
      { cookie: `__Host-session=${otherToken}` });
    assert.equal(planted.status, 200);
    assert.equal((await get(base, "/api/v1/auth/me",
      { cookie: `__Host-session=${otherToken}` })).status, 401,
      "planted session of another account revoked");

    // A dead/garbage presented cookie does not block login.
    const garbage = await login(base, "person_c",
      { cookie: "__Host-session=not-a-real-session-token-value" });
    assert.equal(garbage.status, 200);
  });
});

test("session fixation: revoke failure surfaces, login not claimed successful", async () => {
  const repo = new InMemoryIdentityRepository();
  let armed = false;
  const wrapped = new Proxy(repo, {
    get(target, prop) {
      // Wave 22: revocation goes through the atomic
      // revokeSessionById port method, not an updateSession copy.
      if (prop === "revokeSessionById") {
        return async (...args) => {
          if (armed) throw new Error("session store unavailable");
          return target.revokeSessionById(...args);
        };
      }
      const value = target[prop];
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
  await withWired({ identityDeps: { repo: wrapped } }, async (_app, base) => {
    await register(base, "person_e");
    const first = await login(base, "person_e");
    const oldToken = cookieValue(first.setCookies, "__Host-session");
    armed = true;
    const res = await login(base, "person_e", { cookie: `__Host-session=${oldToken}` });
    assert.ok(res.status >= 500, `revoke failure is an error, got ${res.status}`);
    assert.equal(cookieValue(res.setCookies, "__Host-session"), null,
      "no new session cookie issued on revoke failure");
    armed = false;
    // Honest state: the old session is still alive because its
    // revocation is exactly what failed.
    assert.equal((await get(base, "/api/v1/auth/me",
      { cookie: `__Host-session=${oldToken}` })).status, 200);
  });
});

test("declared login IP bucket enforced: generic 429, no email bucket to dodge", async () => {
  // Server global/auth buckets raised so only the route's declared
  // bucket (ip 30 per window) can trip.
  await withWired(
    { rateLimit: { max: 100_000, authMax: 100_000 } },
    async (_app, base) => {
      for (let i = 0; i < 30; i++) {
        // Rotating emails: with no email bucket the IP count still grows.
        const res = await post(base, "/api/v1/auth/login",
          { email: `guess_${i}@example.com`, password: "wrong-password-1" });
        assert.equal(res.status, 401, `attempt ${i + 1} reaches the login handler`);
      }
      const limited = await post(base, "/api/v1/auth/login",
        { email: "fresh_address@example.com", password: "wrong-password-1" });
      assert.equal(limited.status, 429);
      assert.equal(limited.error.code, "RATE_LIMITED");
      assert.ok(Number(limited.headers.get("retry-after")) > 0, "Retry-After present");
      assert.deepEqual(Object.keys(limited.error.details ?? {}), ["retryAfterSeconds"],
        "429 names no bucket");
      assert.ok(!/bucket|email|\bip\b/i.test(JSON.stringify(limited.error)),
        "429 does not say which bucket tripped");
    },
  );
});

test("login CSRF: cross-site Origin refused, same-origin allowed", async () => {
  await withWired({}, async (_app, base) => {
    await register(base, "person_f");
    const evil = await login(base, "person_f",
      { headers: { origin: "https://evil.example" } });
    assert.equal(evil.status, 403);
    assert.equal(evil.error.code, "CSRF_FORBIDDEN");
    assert.equal(evil.setCookies.length, 0, "refused login issues no cookie");
    const malformed = await login(base, "person_f",
      { headers: { origin: "not a url" } });
    assert.equal(malformed.status, 403);
    const same = await login(base, "person_f", { headers: { origin: base } });
    assert.equal(same.status, 200, JSON.stringify(same.json));
  });
});

test("login audit: unbound by default, bound only with injected service + chain", async () => {
  await withWired({}, async (app, base) => {
    assert.equal(app.loginAudit.bound, false,
      "default wiring records no login audit and says so");
    assert.match(app.loginAudit.reason, /auditDeps/);
    await register(base, "person_g");
    assert.equal((await login(base, "person_g")).status, 200,
      "login works with the hook unbound");
  });

  // Half a configuration fails loud instead of recording nothing.
  await assert.rejects(
    createWiredApp({ loadModuleCode: false, auditDeps: { service: new AuditService() } }),
    /auditDeps requires both/,
  );
  await assert.rejects(
    createWiredApp({ loadModuleCode: false, auditDeps: { tenantId: "platform" } }),
    /auditDeps requires both/,
  );

  const audit = new AuditService();
  await withWired(
    { auditDeps: { service: audit, tenantId: "platform" } },
    async (app, base) => {
      assert.deepEqual(
        { bound: app.loginAudit.bound, tenantId: app.loginAudit.tenantId },
        { bound: true, tenantId: "platform" },
      );
      await register(base, "person_h");
      const ok = await login(base, "person_h", { body: { deviceLabel: "test device" } });
      assert.equal(ok.status, 200);
      const bad = await post(base, "/api/v1/auth/login",
        { email: "ghost@example.com", password: "wrong-password-1" });
      assert.equal(bad.status, 401);

      const { entries, totalMatching } = audit.query("platform",
        { action: "identity.login" });
      assert.equal(totalMatching, 2, "one audit entry per login attempt");
      assert.equal(entries[0].outcome, "success");
      assert.equal(entries[0].actorId, ok.data.accountId);
      assert.equal(entries[0].metadata.loginOutcome, "success");
      assert.equal(entries[0].metadata.deviceLabel, "test device");
      assert.equal(entries[1].outcome, "failure");
      assert.equal(entries[1].actorId, "unknown", "unknown email: no account attributed");
      assert.equal(entries[1].actorType, "system");
      const serialized = JSON.stringify(entries);
      assert.ok(!serialized.includes("person_h@example.com"), "no email in audit");
      assert.ok(!serialized.includes(PASSWORD), "no password in audit");
      assert.ok(!serialized.includes(cookieValue(ok.setCookies, "__Host-session")),
        "no session token in audit");
    },
  );
});

test("login audit: append failure never changes the login answer, error observed", async () => {
  const failures = [];
  const broken = { append() { throw new Error("audit store down"); } };
  await withWired(
    {
      auditDeps: {
        service: broken, tenantId: "platform",
        onError: (error, event) => failures.push({ error, event }),
      },
    },
    async (app, base) => {
      assert.equal(app.loginAudit.errorPath, "auditDeps.onError");
      await register(base, "person_i");
      const res = await login(base, "person_i");
      assert.equal(res.status, 200, "audit failure does not fail the login");
      assert.ok(cookieValue(res.setCookies, "__Host-session"));
      assert.equal(failures.length, 1, "failure surfaced, not swallowed");
      assert.equal(failures[0].event.outcome, "success");
    },
  );
  // The hook itself refuses unknown outcomes instead of misrecording.
  const hook = createLoginAuditHook({ service: new AuditService(), tenantId: "platform" });
  assert.throws(() => hook({ outcome: "mystery", deviceLabel: "x" }),
    /unknown login event outcome/);
});

test("login audit: async append rejection reaches onError, answer unchanged", async () => {
  // The hook returns the append promise (design 7.2), so an async
  // store's rejection is the hook caller's to route — not an
  // unhandled rejection and not silently lost.
  const hook = createLoginAuditHook({
    service: { append: async () => { throw new Error("async audit down"); } },
    tenantId: "platform",
  });
  const pending = hook({ outcome: "success", accountId: "acct-1", deviceLabel: "x" });
  assert.ok(pending instanceof Promise, "hook returns the append promise");
  await assert.rejects(pending, /async audit down/);

  const failures = [];
  const unhandled = [];
  const onUnhandled = (reason) => unhandled.push(reason);
  process.on("unhandledRejection", onUnhandled);
  try {
    await withWired(
      {
        auditDeps: {
          service: { append: async () => { throw new Error("async audit down"); } },
          tenantId: "platform",
          onError: (error, event) => failures.push({ error, event }),
        },
      },
      async (_app, base) => {
        await register(base, "person_j");
        const res = await login(base, "person_j");
        assert.equal(res.status, 200, "async audit failure does not fail the login");
        assert.ok(cookieValue(res.setCookies, "__Host-session"));
        assert.equal(failures.length, 1, "async failure surfaced via onError");
        assert.match(String(failures[0].error?.message), /async audit down/);
        assert.equal(failures[0].event.outcome, "success");
        const bad = await post(base, "/api/v1/auth/login",
          { email: "person_j@example.com", password: "wrong-password-1" });
        assert.equal(bad.status, 401, "failure answer unchanged by audit failure");
        assert.equal(failures.length, 2, "every attempt's async failure surfaced");
      },
    );
    // Give any stray rejected promise a turn to surface before judging.
    await new Promise((resolve) => setImmediate(resolve));
    assert.deepEqual(unhandled, [], "no unhandled rejection from audit append");
  } finally {
    process.removeListener("unhandledRejection", onUnhandled);
  }
});

test("trusted device: issued on login, breaks the lock cycle, rotates, old token dead", async () => {
  await withWired({}, async (_app, base) => {
    await register(base, "person_td");
    const first = await login(base, "person_td");
    assert.equal(first.status, 200, JSON.stringify(first.json));
    const deviceLine = cookieLine(first.setCookies, "__Host-device");
    assert.ok(deviceLine, `device cookie issued on login: ${first.setCookies}`);
    for (const flag of ["HttpOnly", "Secure", "SameSite=Lax", "Path=/"]) {
      assert.ok(deviceLine.includes(flag), `device cookie has ${flag}: ${deviceLine}`);
    }
    assert.ok(!/Domain=/i.test(deviceLine), "__Host- device cookie carries no Domain");
    assert.ok(maxAgeOf(deviceLine) > 0, `device Max-Age stated: ${deviceLine}`);
    const device1 = cookieValue(first.setCookies, "__Host-device");
    assert.ok(device1 && !JSON.stringify(first.json).includes(device1),
      "device token never appears in the body");

    // The device cookie alone is not a credential anywhere else.
    assert.equal((await get(base, "/api/v1/auth/me",
      { cookie: `__Host-device=${device1}` })).status, 401,
      "device cookie grants nothing on other routes");

    const lockAccount = async () => {
      for (let i = 0; i < 5; i++) {
        const res = await post(base, "/api/v1/auth/login",
          { email: "person_td@example.com", password: "wrong-password-1" });
        assert.equal(res.status, 401, `wrong attempt ${i + 1} is AUTH_INVALID`);
        assert.equal(res.setCookies.length, 0, "failed login issues no cookie");
      }
    };

    await lockAccount();
    const lockedOut = await login(base, "person_td");
    assert.equal(lockedOut.status, 429, "locked, no device cookie: correct password refused");
    assert.equal(lockedOut.error.code, "LOGIN_LOCKED");
    assert.equal(lockedOut.setCookies.length, 0, "locked login issues no cookie");

    // Trusted device + correct password breaks the victim-lock cycle.
    const exempt = await login(base, "person_td",
      { cookie: `__Host-device=${device1}` });
    assert.equal(exempt.status, 200,
      `trusted device enters despite the lock: ${JSON.stringify(exempt.json)}`);
    const device2 = cookieValue(exempt.setCookies, "__Host-device");
    assert.ok(device2 && device2 !== device1, "device token rotates on every login");

    // Lock again: the rotated-away token no longer exempts, and
    // without any device cookie the lock still refuses.
    await lockAccount();
    const stale = await login(base, "person_td",
      { cookie: `__Host-device=${device1}` });
    assert.equal(stale.status, 429, "rotated-away device token gives no exemption");
    assert.equal(stale.error.code, "LOGIN_LOCKED");
    const noDevice = await login(base, "person_td");
    assert.equal(noDevice.status, 429, "locked without device cookie stays 429");

    const exemptAgain = await login(base, "person_td",
      { cookie: `__Host-device=${device2}` });
    assert.equal(exemptAgain.status, 200, "current device token still exempts");
    const device3 = cookieValue(exemptAgain.setCookies, "__Host-device");
    assert.ok(device3 && device3 !== device2, "rotation continues");

    // The device token never replaces the password.
    const wrongWithDevice = await post(base, "/api/v1/auth/login",
      { email: "person_td@example.com", password: "wrong-password-1" },
      { cookie: `__Host-device=${device3}` });
    assert.equal(wrongWithDevice.status, 401, "device + wrong password is still refused");
    assert.equal(wrongWithDevice.error.code, "AUTH_INVALID");
    assert.equal(wrongWithDevice.setCookies.length, 0);
  });
});

test("trusted device: ctx only on the login route, malformed directives refused", async () => {
  const presented = "p".repeat(43);
  const seen = [];
  const app = await createApp({
    loadModuleCode: false, rateLimit: false, builtinAuthRoutes: false,
  });
  app.registry.registerModule({
    name: "device-probe",
    routes: [
      {
        method: "POST", path: "/api/v1/auth/login", permission: "public",
        handler: async (ctx) => {
          seen.push(["login", ctx.trustedDeviceToken]);
          return {
            status: 200, body: {},
            setSessionToken: "s".repeat(43), sessionCookieMaxAgeSeconds: 3600,
            setTrustedDeviceToken: "d".repeat(43), trustedDeviceMaxAgeSeconds: 7_776_000,
          };
        },
      },
      {
        method: "GET", path: "/api/v1/probe", permission: "public",
        handler: async (ctx) => ({ status: 200, body: { seen: ctx.trustedDeviceToken } }),
      },
      {
        method: "POST", path: "/api/v1/bad-device-alone", permission: "public",
        handler: async () => ({
          status: 200, body: {},
          setTrustedDeviceToken: "d".repeat(43), trustedDeviceMaxAgeSeconds: 3600,
        }),
      },
      {
        method: "POST", path: "/api/v1/bad-device-shape", permission: "public",
        handler: async () => ({
          status: 200, body: {},
          setSessionToken: "s".repeat(43), sessionCookieMaxAgeSeconds: 3600,
          setTrustedDeviceToken: "short", trustedDeviceMaxAgeSeconds: 3600,
        }),
      },
      {
        method: "POST", path: "/api/v1/bad-device-age", permission: "public",
        handler: async () => ({
          status: 200, body: {},
          setSessionToken: "s".repeat(43), sessionCookieMaxAgeSeconds: 3600,
          setTrustedDeviceToken: "d".repeat(43), trustedDeviceMaxAgeSeconds: 0,
        }),
      },
    ],
  });
  const { port } = await app.start(0);
  const base = `http://127.0.0.1:${port}`;
  try {
    const ok = await post(base, "/api/v1/auth/login", {},
      { cookie: `__Host-device=${presented}` });
    assert.equal(ok.status, 200);
    assert.deepEqual(seen, [["login", presented]],
      "login ctx carries the presented device token");
    const line = cookieLine(ok.setCookies, "__Host-device");
    for (const flag of ["HttpOnly", "Secure", "SameSite=Lax", "Path=/", "Max-Age=7776000"]) {
      assert.ok(line.includes(flag), `device cookie has ${flag}: ${line}`);
    }
    assert.ok(!/Domain=/i.test(line), "no Domain on device cookie");

    const probe = await get(base, "/api/v1/probe",
      { cookie: `__Host-device=${presented}` });
    assert.equal(probe.data.seen, null, "other routes never see the device token");

    const malformed = await post(base, "/api/v1/auth/login", {},
      { cookie: "__Host-device=x" });
    assert.equal(malformed.status, 200);
    assert.deepEqual(seen[1], ["login", null],
      "malformed device cookie is indistinguishable from absent");

    for (const path of ["/api/v1/bad-device-alone", "/api/v1/bad-device-shape",
      "/api/v1/bad-device-age"]) {
      const res = await post(base, path, {});
      assert.ok(res.status >= 500, `${path}: malformed directive refused, got ${res.status}`);
      assert.equal(res.setCookies.length, 0, `${path}: no cookie emitted`);
    }
  } finally {
    await app.close();
  }

  // Insecure dev opt-out drops the __Host- prefix, session-style.
  assert.equal(normalizeSessionConfig({}).deviceCookieName, "__Host-device");
  assert.equal(normalizeSessionConfig({ secure: false }).deviceCookieName, "device");
  assert.throws(
    () => normalizeSessionConfig({ secure: false, deviceCookieName: "__Host-device" }),
    /__Host- but secure=false/);
  assert.throws(
    () => normalizeSessionConfig({ deviceCookieName: "__Host-session" }),
    /must all differ/);

  const devApp = await createApp({
    loadModuleCode: false, rateLimit: false, builtinAuthRoutes: false,
    session: { secure: false },
  });
  devApp.registry.registerModule({
    name: "device-probe-dev",
    routes: [{
      method: "POST", path: "/api/v1/auth/login", permission: "public",
      handler: async () => ({
        status: 200, body: {},
        setSessionToken: "s".repeat(43), sessionCookieMaxAgeSeconds: 3600,
        setTrustedDeviceToken: "d".repeat(43), trustedDeviceMaxAgeSeconds: 3600,
      }),
    }],
  });
  const dev = await devApp.start(0);
  try {
    const res = await post(`http://127.0.0.1:${dev.port}`, "/api/v1/auth/login", {});
    assert.equal(res.status, 200);
    const line = cookieLine(res.setCookies, "device");
    assert.ok(line.startsWith("device="), `insecure dev name has no __Host-: ${line}`);
    assert.ok(!line.includes("Secure"), "no Secure flag in insecure dev");
    for (const flag of ["HttpOnly", "SameSite=Lax", "Path=/"]) {
      assert.ok(line.includes(flag), `dev device cookie has ${flag}: ${line}`);
    }
  } finally {
    await devApp.close();
  }
});
