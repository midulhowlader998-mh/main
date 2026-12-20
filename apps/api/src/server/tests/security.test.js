/**
 * Wave 9 security tests: permission enforcement (SEC-01), session
 * cookie + CSRF (SEC-04), rate limiting (SEC-15 server half).
 * Everything runs over real HTTP against an ephemeral port.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  createApp, configFromEnv, rbacPermissionChecker, RateLimiter, csrfTokenFor,
} from "../index.js";

async function withApp(options, fn) {
  const app = await createApp({ loadModuleCode: false, ...options });
  const { port } = await app.start(0);
  const base = `http://127.0.0.1:${port}`;
  try { return await fn(app, base); } finally { await app.close(); }
}

const postJson = (base, p, body = {}, headers = {}) =>
  fetch(`${base}${p}`, {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: JSON.stringify(body),
  });

const bearer = (who) => ({ authorization: `Bearer ${who}` });

// ---------- SEC-01: permission grammar + registration ----------

test("registration rejects invalid permissions, accepts the grammar", async () => {
  await withApp({}, async (app) => {
    for (const bad of ["admin", "public:evil", "*", "wallet:ops", "Tenant.Read", "", "tenant..read", "tenant."]) {
      assert.throws(
        () => app.router.add({ method: "GET", pattern: "/api/v1/x", permission: bad, module: "t", handler: async () => ({}) }),
        /invalid permission/,
        bad,
      );
    }
    for (const good of ["public", "public:signature-verified", "authenticated", "tenant.rbac.assign", "learning.course.read"]) {
      app.router.add({ method: "GET", pattern: `/api/v1/ok-${good.replace(/[^a-z]/g, "")}`, permission: good, module: "t", handler: async () => ({}) });
    }
  });
});

test("registration is atomic: bad permission on last route mounts nothing", async () => {
  await withApp({}, async (app) => {
    assert.throws(() => app.registry.registerModule({
      name: "atomic",
      routes: [
        { method: "GET", path: "/api/v1/atomic/ok", permission: "public", handler: async () => ({}) },
        { method: "GET", path: "/api/v1/atomic/bad", permission: "admin", handler: async () => ({}) },
      ],
    }), /invalid permission/);
    assert.equal(app.router.match("GET", "/api/v1/atomic/ok"), null);
  });
});

// ---------- SEC-01: RBAC enforcement ----------

function rbacApp(extra = {}) {
  const grants = {
    admin: ["platform.payout.decide"],
    owner: ["tenant.rbac.assign"],
    plain: [],
  };
  return {
    authVerifier: async (headers) => {
      const who = headers.authorization?.replace("Bearer ", "");
      if (!who || !(who in grants)) return null;
      return { accountId: who, tenantId: who === "owner" ? "tenant-1" : null };
    },
    permissionChecker: rbacPermissionChecker({
      explain: (userId, permission, { tenantId }) => {
        const allowed = (grants[userId] ?? []).includes(permission) &&
          (!permission.startsWith("tenant.") || tenantId === "tenant-1");
        return { allowed, reason: allowed ? "granted" : "not_granted" };
      },
    }),
    ...extra,
  };
}

function registerGuarded(app) {
  app.registry.registerModule({
    name: "guarded",
    routes: [
      { method: "GET", path: "/api/v1/guarded/payout", permission: "platform.payout.decide",
        handler: async () => ({ status: 200, body: { ok: true } }) },
      { method: "POST", path: "/api/v1/guarded/assign", permission: "tenant.rbac.assign",
        handler: async (ctx) => ({ status: 200, body: { tenantId: ctx.tenantId } }) },
      { method: "GET", path: "/api/v1/guarded/me", permission: "authenticated",
        handler: async (ctx) => ({ status: 200, body: { accountId: ctx.accountId } }) },
    ],
  });
}

test("dotted permission: grant passes, authenticated-but-ungranted is 403", async () => {
  await withApp(rbacApp(), async (app, base) => {
    registerGuarded(app);
    assert.equal((await fetch(`${base}/api/v1/guarded/payout`, { headers: bearer("admin") })).status, 200);
    const denied = await fetch(`${base}/api/v1/guarded/payout`, { headers: bearer("plain") });
    assert.equal(denied.status, 403);
    const json = await denied.json();
    assert.equal(json.error.code, "PERMISSION_DENIED");
    assert.deepEqual(json.error.details, { permission: "platform.payout.decide", reason: "not_granted" });
    // No credentials at all is still 401, spoofed tenant header changes nothing.
    assert.equal((await fetch(`${base}/api/v1/guarded/payout`)).status, 401);
    const spoof = await postJson(base, "/api/v1/guarded/assign", {}, { ...bearer("plain"), "x-tenant-id": "tenant-1" });
    assert.equal(spoof.status, 403);
    // Tenant grant works only with the session-bound tenant.
    const ok = await postJson(base, "/api/v1/guarded/assign", {}, bearer("owner"));
    assert.equal(ok.status, 200);
    assert.equal((await ok.json()).data.tenantId, "tenant-1");
    // Authenticated route still just needs a session.
    assert.equal((await fetch(`${base}/api/v1/guarded/me`, { headers: bearer("plain") })).status, 200);
  });
});

test("tenant.* without a session tenant denies before the checker runs", async () => {
  let checkerCalls = 0;
  await withApp({
    authVerifier: async () => ({ accountId: "u1" }), // no tenantId
    permissionChecker: async () => { checkerCalls += 1; return true; },
  }, async (app, base) => {
    registerGuarded(app);
    const res = await postJson(base, "/api/v1/guarded/assign", {}, bearer("x"));
    assert.equal(res.status, 403);
    assert.equal((await res.json()).error.details.reason, "tenant_required");
    assert.equal(checkerCalls, 0);
  });
});

test("no checker: exact session grants only, wildcard grants nothing, absent grants deny", async () => {
  const sessions = {
    granted: { accountId: "g", permissions: ["platform.payout.decide"] },
    wild: { accountId: "w", permissions: ["*"] },
    bare: { accountId: "b" }, // verifier carries no grants at all
  };
  await withApp({
    authVerifier: async (headers) => sessions[headers.authorization?.replace("Bearer ", "")] ?? null,
  }, async (app, base) => {
    registerGuarded(app);
    assert.equal((await fetch(`${base}/api/v1/guarded/payout`, { headers: bearer("granted") })).status, 200);
    const wild = await fetch(`${base}/api/v1/guarded/payout`, { headers: bearer("wild") });
    assert.equal(wild.status, 403);
    assert.equal((await wild.json()).error.details.reason, "not_granted");
    const bare = await fetch(`${base}/api/v1/guarded/payout`, { headers: bearer("bare") });
    assert.equal(bare.status, 403);
    assert.equal((await bare.json()).error.details.reason, "rbac_not_configured");
  });
});

test("checker throwing fails closed: 403, handler never runs", async () => {
  let handlerRan = false;
  await withApp({
    authVerifier: async () => ({ accountId: "u1" }),
    permissionChecker: async () => { throw new Error("rbac store down"); },
  }, async (app, base) => {
    app.registry.registerModule({
      name: "guarded",
      routes: [{ method: "GET", path: "/api/v1/guarded/payout", permission: "platform.payout.decide",
        handler: async () => { handlerRan = true; return { status: 200, body: {} }; } }],
    });
    const res = await fetch(`${base}/api/v1/guarded/payout`, { headers: bearer("x") });
    assert.equal(res.status, 403);
    assert.equal((await res.json()).error.details.reason, "checker_error");
    assert.equal(handlerRan, false);
  });
});

test("signature-verified webhook: no session, cross-origin, handler verifies", async () => {
  await withApp({}, async (app, base) => {
    app.registry.registerModule({
      name: "hooks",
      routes: [{ method: "POST", path: "/api/v1/hooks/pay", permission: "public:signature-verified",
        handler: async (ctx) => ctx.headers["x-signature"] === "good"
          ? { status: 200, body: { ok: true } }
          : { status: 401, body: { ok: false } } }],
    });
    const ok = await postJson(base, "/api/v1/hooks/pay", {}, { origin: "https://provider.example", "x-signature": "good" });
    assert.equal(ok.status, 200);
    const bad = await postJson(base, "/api/v1/hooks/pay", {}, { origin: "https://provider.example" });
    assert.equal(bad.status, 401);
  });
});

test("handler module: per-method permissions + actor context from session", async () => {
  let seen = null;
  await withApp(rbacApp(), async (app, base) => {
    app.registry.registerHandlerModule({
      name: "fnmod",
      prefix: "/api/v1/fnmod",
      permission: { GET: "authenticated", default: "platform.payout.decide" },
      handle: async (input) => { seen = input; return { status: 200, body: { ok: true } }; },
    });
    assert.equal((await fetch(`${base}/api/v1/fnmod/x`, { headers: bearer("plain") })).status, 200);
    assert.equal(seen.actorId, "plain");
    assert.equal((await fetch(`${base}/api/v1/fnmod/x`, { method: "DELETE", headers: bearer("plain") })).status, 403);
    assert.equal((await fetch(`${base}/api/v1/fnmod/x`, { method: "DELETE", headers: bearer("admin") })).status, 200);
    // Missing a method in the map (no default) refuses registration.
    assert.throws(() => app.registry.registerHandlerModule({
      name: "fnbad", prefix: "/api/v1/fnbad",
      permission: { GET: "public" }, handle: async () => ({ status: 200, body: {} }),
    }), /invalid permission/);
    assert.equal(app.router.match("GET", "/api/v1/fnbad/x"), null);
  });
});

// ---------- SEC-04: session cookie + CSRF ----------

const SESSION_TOKEN = "s".repeat(43);
const OTHER_TOKEN = "t".repeat(43);

function cookieApp(extra = {}) {
  return {
    authVerifier: async (headers, { sessionToken, authMethod }) => {
      if (authMethod === "cookie") {
        return sessionToken === SESSION_TOKEN ? { accountId: "cookie-user", tenantId: "tenant-1" } : null;
      }
      return headers.authorization === "Bearer good" ? { accountId: "bearer-user" } : null;
    },
    ...extra,
  };
}

function registerFakeIdentity(app) {
  app.registry.registerModule({
    name: "fakeid",
    routes: [
      { method: "POST", path: "/api/v1/fakeid/login", permission: "public",
        handler: async () => ({ status: 200, body: { accountId: "cookie-user" }, setSessionToken: SESSION_TOKEN }) },
      { method: "POST", path: "/api/v1/fakeid/logout", permission: "authenticated",
        handler: async () => ({ status: 200, body: { ok: true }, clearSessionCookie: true }) },
      { method: "POST", path: "/api/v1/fakeid/write", permission: "authenticated",
        handler: async (ctx) => ({ status: 200, body: { by: ctx.accountId, method: ctx.authMethod } }) },
    ],
  });
}

function setCookies(res) {
  return res.headers.getSetCookie ? res.headers.getSetCookie() : [res.headers.get("set-cookie")].filter(Boolean);
}

test("login sets __Host- session + csrf cookies; token never in body", async () => {
  await withApp(cookieApp(), async (app, base) => {
    registerFakeIdentity(app);
    const res = await postJson(base, "/api/v1/fakeid/login", { email: "a@b.example" });
    assert.equal(res.status, 200);
    const cookies = setCookies(res);
    const session = cookies.find((c) => c.startsWith("__Host-session="));
    const csrf = cookies.find((c) => c.startsWith("__Host-csrf="));
    assert.ok(session && csrf, cookies.join(" | "));
    assert.match(session, /HttpOnly/);
    assert.match(session, /Secure/);
    assert.match(session, /SameSite=Lax/);
    assert.match(session, /Path=\//);
    assert.doesNotMatch(session, /Domain=/);
    assert.doesNotMatch(csrf, /HttpOnly/);
    assert.ok(csrf.includes(`__Host-csrf=${csrfTokenFor(SESSION_TOKEN)}`));
    assert.ok(!(await res.text()).includes(SESSION_TOKEN));
  });
});

test("csrf re-issue Max-Age is capped at the verifier-stated session expiry", async () => {
  const expiresAt = new Date(Date.now() + 3600_000).toISOString();
  await withApp({
    authVerifier: async (_headers, { sessionToken }) =>
      sessionToken === SESSION_TOKEN
        ? { accountId: "cookie-user", sessionExpiresAt: expiresAt }
        : null,
  }, async (_app, base) => {
    const res = await fetch(`${base}/api/v1/auth/csrf`,
      { headers: { cookie: `__Host-session=${SESSION_TOKEN}` } });
    assert.equal(res.status, 200);
    const line = setCookies(res).find((c) => c.startsWith("__Host-csrf="));
    const age = Number(line.match(/Max-Age=(\d+)/)[1]);
    assert.ok(age > 3500 && age <= 3600, `csrf Max-Age ${age} capped at remaining hour`);
  });
});

test("cookie writes require the session-bound CSRF token; bearer writes do not", async () => {
  await withApp(cookieApp(), async (app, base) => {
    registerFakeIdentity(app);
    const cookie = { cookie: `__Host-session=${SESSION_TOKEN}` };
    // Cookie read works without CSRF.
    assert.equal((await fetch(`${base}/api/v1/me`, { headers: cookie })).status, 200);
    // Cookie write without / with wrong / with another session's token: 403.
    for (const headers of [
      cookie,
      { ...cookie, "x-csrf-token": "wrong" },
      { ...cookie, "x-csrf-token": csrfTokenFor(OTHER_TOKEN) },
    ]) {
      const res = await postJson(base, "/api/v1/fakeid/write", {}, headers);
      assert.equal(res.status, 403);
      assert.equal((await res.json()).error.code, "CSRF_FORBIDDEN");
    }
    // Correct token passes; bearer-only passes; cookie+bearer still needs CSRF.
    const ok = await postJson(base, "/api/v1/fakeid/write", {},
      { ...cookie, "x-csrf-token": csrfTokenFor(SESSION_TOKEN) });
    assert.equal(ok.status, 200);
    assert.equal((await postJson(base, "/api/v1/fakeid/write", {}, bearer("good"))).status, 200);
    assert.equal((await postJson(base, "/api/v1/fakeid/write", {},
      { ...cookie, ...bearer("good") })).status, 403);
    // CSRF recovery endpoint re-issues the token for cookie sessions.
    const csrfRes = await fetch(`${base}/api/v1/auth/csrf`, { headers: cookie });
    assert.equal(csrfRes.status, 200);
    assert.equal((await csrfRes.json()).data.csrfToken, csrfTokenFor(SESSION_TOKEN));
    assert.ok(setCookies(csrfRes).some((c) => c.startsWith("__Host-csrf=")));
    const bearerCsrf = await fetch(`${base}/api/v1/auth/csrf`, { headers: bearer("good") });
    assert.deepEqual((await bearerCsrf.json()).data, { csrfToken: null, required: false });
  });
});

test("logout clears both cookies", async () => {
  await withApp(cookieApp(), async (app, base) => {
    registerFakeIdentity(app);
    const res = await postJson(base, "/api/v1/fakeid/logout", {}, {
      cookie: `__Host-session=${SESSION_TOKEN}`,
      "x-csrf-token": csrfTokenFor(SESSION_TOKEN),
    });
    assert.equal(res.status, 200);
    const cookies = setCookies(res);
    assert.ok(cookies.some((c) => c.startsWith("__Host-session=;") && c.includes("Max-Age=0")));
    assert.ok(cookies.some((c) => c.startsWith("__Host-csrf=;") && c.includes("Max-Age=0")));
  });
});

test("cross-origin writes are refused even without a cookie (login CSRF)", async () => {
  await withApp(cookieApp({ corsOrigins: ["https://allowed.example"] }), async (app, base) => {
    registerFakeIdentity(app);
    const evil = await postJson(base, "/api/v1/fakeid/login", {}, { origin: "https://evil.example" });
    assert.equal(evil.status, 403);
    assert.equal((await evil.json()).error.details.reason, "origin_mismatch");
    assert.equal(setCookies(evil).length, 0);
    assert.equal((await postJson(base, "/api/v1/fakeid/login", {}, { origin: base })).status, 200);
    assert.equal((await postJson(base, "/api/v1/fakeid/login", {}, { origin: "https://allowed.example" })).status, 200);
    assert.equal((await postJson(base, "/api/v1/fakeid/login", {}, { origin: "not a url" })).status, 403);
    // Stale session cookie without a CSRF token must not lock out login.
    assert.equal((await postJson(base, "/api/v1/fakeid/login", {},
      { cookie: `__Host-session=${OTHER_TOKEN}` })).status, 200);
    // Preflight advertises the CSRF header + credentials for allowlisted origins.
    const pre = await fetch(`${base}/api/v1/fakeid/write`, {
      method: "OPTIONS", headers: { origin: "https://allowed.example" },
    });
    assert.match(pre.headers.get("access-control-allow-headers"), /x-csrf-token/);
    assert.equal(pre.headers.get("access-control-allow-credentials"), "true");
  });
});

test("cookie config: insecure dev opt-out renames cookies; invalid combos refuse", async () => {
  await withApp(cookieApp({ session: { secure: false } }), async (app, base) => {
    registerFakeIdentity(app);
    const res = await postJson(base, "/api/v1/fakeid/login", {});
    const cookies = setCookies(res);
    assert.ok(cookies.some((c) => c.startsWith("session=") && !c.includes("Secure")));
    assert.ok(cookies.some((c) => c.startsWith("csrf=")));
  });
  await assert.rejects(createApp({ loadModuleCode: false, session: { secure: false, cookieName: "__Host-session" } }), /__Host-/);
  await assert.rejects(createApp({ loadModuleCode: false, session: { secure: false, sameSite: "None" } }), /SameSite=None/);
});

test("malformed cookie directives fail closed: 500, no Set-Cookie", async () => {
  await withApp({}, async (app, base) => {
    app.registry.registerModule({
      name: "badcookie",
      routes: [
        { method: "POST", path: "/api/v1/badcookie/short", permission: "public",
          handler: async () => ({ status: 200, body: {}, setSessionToken: "short" }) },
        { method: "POST", path: "/api/v1/badcookie/both", permission: "public",
          handler: async () => ({ status: 200, body: {}, setSessionToken: SESSION_TOKEN, clearSessionCookie: true }) },
        { method: "POST", path: "/api/v1/badcookie/age-zero", permission: "public",
          handler: async () => ({ status: 200, body: {}, setSessionToken: SESSION_TOKEN, sessionCookieMaxAgeSeconds: 0 }) },
        { method: "POST", path: "/api/v1/badcookie/age-huge", permission: "public",
          handler: async () => ({ status: 200, body: {}, setSessionToken: SESSION_TOKEN, sessionCookieMaxAgeSeconds: 365 * 24 * 3600 }) },
        { method: "POST", path: "/api/v1/badcookie/csrf-age", permission: "public",
          handler: async () => ({ status: 200, body: {}, setCsrfToken: csrfTokenFor(SESSION_TOKEN), csrfCookieMaxAgeSeconds: -1 }) },
      ],
    });
    for (const p of ["/api/v1/badcookie/short", "/api/v1/badcookie/both",
      "/api/v1/badcookie/age-zero", "/api/v1/badcookie/age-huge",
      "/api/v1/badcookie/csrf-age"]) {
      const res = await postJson(base, p, {});
      assert.equal(res.status, 500, p);
      assert.equal(setCookies(res).length, 0, p);
    }
  });
});

// ---------- SEC-15: rate limiting ----------

test("global rate limit: 429 with Retry-After + RateLimit headers; /health exempt", async () => {
  await withApp({ rateLimit: { max: 3, windowMs: 60_000 } }, async (app, base) => {
    for (let i = 0; i < 3; i++) assert.equal((await fetch(`${base}/`)).status, 200);
    const limited = await fetch(`${base}/`);
    assert.equal(limited.status, 429);
    assert.equal((await limited.json()).error.code, "RATE_LIMITED");
    assert.ok(Number(limited.headers.get("retry-after")) >= 1);
    assert.equal(limited.headers.get("ratelimit-limit"), "3");
    assert.equal(limited.headers.get("ratelimit-remaining"), "0");
    assert.equal((await fetch(`${base}/health`)).status, 200);
  });
});

test("auth bucket is stricter than global and counts credential attempts", async () => {
  await withApp({ rateLimit: { max: 100, windowMs: 60_000, authMax: 2, authWindowMs: 60_000 } },
    async (app, base) => {
      assert.equal((await postJson(base, "/api/v1/auth/login", {})).status, 501);
      assert.equal((await postJson(base, "/api/v1/auth/login", {})).status, 501);
      const limited = await postJson(base, "/api/v1/auth/login", {});
      assert.equal(limited.status, 429);
      assert.equal(limited.headers.get("ratelimit-limit"), "2");
      // Non-auth routes still have global headroom.
      assert.equal((await fetch(`${base}/`)).status, 200);
    });
});

test("window resets; X-Forwarded-For spoofing ignored unless trustProxy", async () => {
  let now = 1_000_000;
  await withApp({ rateLimit: { max: 1, windowMs: 10_000, now: () => now } }, async (app, base) => {
    assert.equal((await fetch(`${base}/`, { headers: { "x-forwarded-for": "1.2.3.4" } })).status, 200);
    // Different spoofed XFF, same socket: still limited.
    assert.equal((await fetch(`${base}/`, { headers: { "x-forwarded-for": "5.6.7.8" } })).status, 429);
    now += 10_001;
    assert.equal((await fetch(`${base}/`)).status, 200);
  });
  await withApp({ rateLimit: { max: 1, windowMs: 60_000, trustProxy: true } }, async (app, base) => {
    assert.equal((await fetch(`${base}/`, { headers: { "x-forwarded-for": "1.2.3.4" } })).status, 200);
    assert.equal((await fetch(`${base}/`, { headers: { "x-forwarded-for": "5.6.7.8" } })).status, 200);
    assert.equal((await fetch(`${base}/`, { headers: { "x-forwarded-for": "1.2.3.4" } })).status, 429);
  });
  // Unit: denied hits do not extend the window; map stays bounded.
  let t = 0;
  const limiter = new RateLimiter({ now: () => t, maxKeys: 2 });
  assert.equal(limiter.check("a", { max: 1, windowMs: 100 }).allowed, true);
  t = 50;
  assert.equal(limiter.check("a", { max: 1, windowMs: 100 }).allowed, false);
  t = 101;
  assert.equal(limiter.check("a", { max: 1, windowMs: 100 }).allowed, true);
  limiter.check("b", { max: 1, windowMs: 100 });
  limiter.check("c", { max: 1, windowMs: 100 });
  assert.ok(limiter.size <= 2);
});

test("rateLimit: false disables; configFromEnv defaults are secure", async () => {
  await withApp({ rateLimit: false }, async (app, base) => {
    for (let i = 0; i < 5; i++) assert.equal((await fetch(`${base}/`)).status, 200);
  });
  const config = configFromEnv({});
  assert.equal(config.session.secure, true);
  assert.equal(config.rateLimit.enabled, true);
  assert.equal(config.rateLimit.trustProxy, false);
  assert.equal(configFromEnv({ SESSION_COOKIE_SECURE: "false" }).session.secure, false);
  assert.throws(() => configFromEnv({ TRUST_PROXY: "maybe" }), /TRUST_PROXY/);
  assert.throws(() => configFromEnv({ RATE_LIMIT_MAX: "-5" }), /RATE_LIMIT_MAX/);
});

// ---------- readiness honesty for RBAC ----------

test("readiness: dotted routes without a checker are not ready; with one they can be", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "main-server-rbac-"));
  try {
    await mkdir(path.join(dir, "fake"));
    await writeFile(path.join(dir, "fake", "index.js"), "export const x = 1;\n");
    const baseOptions = {
      modulesDir: dir,
      // Ops grant on the session so the SEC-19 detail shape is reachable.
      authVerifier: async () => ({ accountId: "u1", permissions: ["platform.audit.read"] }),
    };
    const wire = (app) => app.registry.registerModule({
      name: "fake",
      routes: [{ method: "GET", path: "/api/v1/fake/payout", permission: "platform.payout.decide",
        handler: async () => ({ status: 200, body: {} }) }],
    });
    await withApp(baseOptions, async (app, base) => {
      wire(app);
      const res = await fetch(`${base}/health/ready`);
      assert.equal(res.status, 503);
      const { data } = await res.json();
      // SEC-19: anonymous readiness detail is ok-flags only.
      assert.deepEqual(data.checks.rbac, { ok: false });
      // Verified ops caller sees the full detail, including the
      // builtin ops route-index permission.
      const ops = await fetch(`${base}/health/ready`, { headers: bearer("ops") });
      assert.equal(ops.status, 503);
      const opsData = (await ops.json()).data;
      assert.equal(opsData.checks.rbac.ok, false);
      assert.deepEqual(opsData.checks.rbac.dottedPermissions,
        ["platform.audit.read", "platform.payout.decide"]);
      // And the route map itself: ops 200, anonymous 401.
      assert.equal((await fetch(`${base}/api/v1`, { headers: bearer("ops") })).status, 200);
      assert.equal((await fetch(`${base}/api/v1`)).status, 401);
    });
    await withApp({ ...baseOptions, permissionChecker: async () => true }, async (app, base) => {
      wire(app);
      const res = await fetch(`${base}/health/ready`);
      assert.equal(res.status, 200);
      assert.equal((await res.json()).data.ready, true);
    });
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test("per-account rate limit: bounds one account across IPs, other accounts unaffected", async () => {
  // Global IP bucket is roomy; the account bucket is the binding limit.
  await withApp(
    { ...rbacApp(), rateLimit: { max: 100, windowMs: 60_000, accountMax: 3, accountWindowMs: 60_000, trustProxy: true } },
    async (app, base) => {
      registerGuarded(app);
      const me = (who, ip) => fetch(`${base}/api/v1/guarded/me`, {
        headers: { ...bearer(who), "x-forwarded-for": ip },
      });
      // Same account rotating source IPs still hits its own bucket.
      assert.equal((await me("plain", "1.1.1.1")).status, 200);
      assert.equal((await me("plain", "2.2.2.2")).status, 200);
      const third = await me("plain", "3.3.3.3");
      assert.equal(third.status, 200);
      assert.equal(third.headers.get("ratelimit-limit"), "3");
      assert.equal(third.headers.get("ratelimit-remaining"), "0");
      const limited = await me("plain", "4.4.4.4");
      assert.equal(limited.status, 429);
      assert.equal((await limited.json()).error.code, "RATE_LIMITED");
      assert.ok(Number(limited.headers.get("retry-after")) >= 1);
      // A different account from a previously used IP is unaffected.
      assert.equal((await me("admin", "1.1.1.1")).status, 200);
      // Public routes carry no account bucket.
      assert.equal((await fetch(`${base}/`)).status, 200);
    },
  );
  // Config plumbing: env defaults + validation.
  const config = configFromEnv({});
  assert.equal(config.rateLimit.accountMax, 600);
  assert.equal(config.rateLimit.accountWindowMs, 60_000);
  assert.equal(configFromEnv({ RATE_LIMIT_ACCOUNT_MAX: "50" }).rateLimit.accountMax, 50);
  assert.throws(() => configFromEnv({ RATE_LIMIT_ACCOUNT_MAX: "0" }), /RATE_LIMIT_ACCOUNT_MAX/);
  await withApp({ rateLimit: { accountMax: 0 } }, async () => {}).then(
    () => assert.fail("accountMax 0 must refuse"),
    (err) => assert.match(String(err), /accountMax/),
  );
});
