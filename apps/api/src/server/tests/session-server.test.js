/**
 * Session steps 11-15, Developer 3 (server): the five server gaps of
 * docs/architecture/steps-0011-0015-session-design.md, over real HTTP.
 *
 *  2.7 tenant context lives on the session record (setSessionTenant),
 *      no process-local map, no silent eviction; a binding that no
 *      longer validates is cleared and the request is contextless; a
 *      failed clear is logged and the request is still contextless; a
 *      failed bind is an error, never a success claim.
 *  2.6 dead-cookie logout: dead/expired/absent session + intent proof
 *      (session-bound CSRF token, or same-origin/allowlisted Origin)
 *      answers 200 { loggedOut, alreadySignedOut } and clears the
 *      session/CSRF cookies; without proof 401 and cookies untouched.
 *      A live session's logout still needs the CSRF token.
 *  2.6 clearTrustedDeviceCookie directive clears __Host-device.
 *  2.1 duplicate cookies: same name + differing values is invalid for
 *      session, CSRF and trusted-device cookies; same value twice is
 *      that value.
 *  2.9 one verifier for every protected API: counted from the wired
 *      router table, a revoked token gets 401 on every non-public
 *      route; public and signature-verified exceptions are listed and
 *      counted separately; handler-not-run is proven with instrumented
 *      handlers on the same app.js gate; the two optional-actor public
 *      surfaces (community, earning) treat a revoked token as
 *      anonymous, never as an error and never as an actor.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { createWiredApp } from "../wiring.js";
import { createApp } from "../app.js";
import {
  csrfTokenFor, parseCookies, presentedCookie, sessionTokenFromHeaders,
  trustedDeviceTokenFromHeaders, normalizeSessionConfig,
} from "../session.js";
import { InMemoryIdentityRepository } from "../../modules/identity/memory-repository.ts";
import { InMemoryTenantRepository } from "../../modules/tenant/memory-repository.ts";

async function withWired(options, fn) {
  const app = await createWiredApp({ loadModuleCode: false, rateLimit: false, ...options });
  const { port } = await app.start(0);
  try {
    return await fn(app, `http://127.0.0.1:${port}`);
  } finally {
    await app.close();
  }
}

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
async function registerAndLogin(base, handle) {
  const registered = await post(base, "/api/v1/auth/register", {
    email: `${handle}@example.com`, handle, displayName: handle,
    password: PASSWORD, dateOfBirth: "1995-06-15",
    termsAccepted: true, termsVersion: "v1",
  });
  assert.equal(registered.status, 202, JSON.stringify(registered.json));
  const login = await post(base, "/api/v1/auth/login", {
    email: `${handle}@example.com`, password: PASSWORD,
  });
  assert.equal(login.status, 200, JSON.stringify(login.json));
  const value = (name) => {
    const line = login.setCookies.find((c) => c.startsWith(`${name}=`));
    return line ? line.slice(name.length + 1).split(";")[0] : null;
  };
  const token = value("__Host-session");
  const csrf = value("__Host-csrf");
  assert.ok(token && csrf, "login sets session + csrf cookies");
  return {
    accountId: login.data.accountId, token, csrf,
    cookie: `__Host-session=${token}; __Host-csrf=${csrf}`,
    csrfHeader: { "x-csrf-token": csrf },
  };
}

const clearedNames = (setCookies) => setCookies
  .filter((c) => /max-age=0/i.test(c))
  .map((c) => c.split("=")[0])
  .sort();

// ---------- 2.7 tenant context on the session record ----------

test("2.7 tenant binding is on the session record and survives a fresh app instance", async () => {
  const identityRepo = new InMemoryIdentityRepository();
  const tenantRepo = new InMemoryTenantRepository();
  const deps = {
    identityDeps: { repo: identityRepo },
    tenantDeps: { repo: tenantRepo },
  };
  let user; let tenantId;
  await withWired(deps, async (_app, base) => {
    user = await registerAndLogin(base, "bind_owner");
    const created = await post(base, "/api/v1/tenants",
      { slug: "bind-school", kind: "school", displayName: "Bind", idempotencyKey: "tenant-create-bind-school" },
      { cookie: user.cookie, headers: user.csrfHeader });
    assert.equal(created.status, 201, JSON.stringify(created.json));
    tenantId = created.data.id;
    // The binding is the record's tenantId, not process memory.
    const sessions = await identityRepo.listSessions(user.accountId);
    assert.equal(sessions.length, 1);
    assert.equal(sessions[0].tenantId, tenantId);
    assert.equal((await get(base, "/api/v1/auth/me", { cookie: user.cookie })).data.tenantId,
      tenantId);
  });
  // A brand-new app instance over the same repositories (restart /
  // second instance): the same cookie still carries its context.
  await withWired(deps, async (_app, base) => {
    const me = await get(base, "/api/v1/auth/me", { cookie: user.cookie });
    assert.equal(me.status, 200, JSON.stringify(me.json));
    assert.equal(me.data.tenantId, tenantId,
      "context comes from the session record, not a process map");
  });
});

test("2.7 binding that no longer validates is cleared; request proceeds contextless", async () => {
  const identityRepo = new InMemoryIdentityRepository();
  await withWired({ identityDeps: { repo: identityRepo } }, async (_app, base) => {
    const user = await registerAndLogin(base, "stale_bind");
    const [session] = await identityRepo.listSessions(user.accountId);
    // Bind directly to a tenant the account is not a member of (the
    // state after removal/suspension): the verifier must clear it.
    assert.equal(await identityRepo.setSessionTenant(
      user.accountId, session.id, "tenant_not_mine", new Date().toISOString()), true);
    const me = await get(base, "/api/v1/auth/me", { cookie: user.cookie });
    assert.equal(me.status, 200);
    assert.equal(me.data.tenantId, null, "contextless, not an error");
    const [after] = await identityRepo.listSessions(user.accountId);
    assert.equal(after.tenantId ?? null, null, "binding cleared from the record");
  });
});

test("2.7 failed binding clear is logged; request still contextless, next request clears", async () => {
  const repo = new InMemoryIdentityRepository();
  let armed = false;
  const wrapped = new Proxy(repo, {
    get(target, prop) {
      if (prop === "setSessionTenant") {
        return async (accountId, sessionId, tenantId, nowIso) => {
          if (armed && tenantId === null) throw new Error("session store unavailable");
          return target.setSessionTenant(accountId, sessionId, tenantId, nowIso);
        };
      }
      const value = target[prop];
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
  const logs = [];
  const logger = { error: (...args) => logs.push(args.map(String).join(" ")) };
  await withWired({ identityDeps: { repo: wrapped }, logger }, async (_app, base) => {
    const user = await registerAndLogin(base, "clear_fail");
    const [session] = await repo.listSessions(user.accountId);
    await repo.setSessionTenant(
      user.accountId, session.id, "tenant_not_mine", new Date().toISOString());
    armed = true;
    const me = await get(base, "/api/v1/auth/me", { cookie: user.cookie });
    assert.equal(me.status, 200, "ordinary path is not blocked by the failed clear");
    assert.equal(me.data.tenantId, null, "contextless despite the failed clear");
    assert.ok(logs.some((l) => l.includes("tenant context clear failed")),
      `clear failure is logged, got: ${logs.join(" | ")}`);
    const [still] = await repo.listSessions(user.accountId);
    assert.equal(still.tenantId, "tenant_not_mine",
      "honest state: the record still holds the binding until a clear succeeds");
    armed = false;
    const me2 = await get(base, "/api/v1/auth/me", { cookie: user.cookie });
    assert.equal(me2.data.tenantId, null);
    const [after] = await repo.listSessions(user.accountId);
    assert.equal(after.tenantId ?? null, null, "next request clears it for real");
  });
});

test("2.7 failed bind write is an error, never a success claim", async () => {
  const repo = new InMemoryIdentityRepository();
  let armed = false;
  const wrapped = new Proxy(repo, {
    get(target, prop) {
      if (prop === "setSessionTenant") {
        return async (accountId, sessionId, tenantId, nowIso) => {
          if (armed && tenantId !== null) throw new Error("session store unavailable");
          return target.setSessionTenant(accountId, sessionId, tenantId, nowIso);
        };
      }
      const value = target[prop];
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
  await withWired({ identityDeps: { repo: wrapped } }, async (_app, base) => {
    const user = await registerAndLogin(base, "bind_fail");
    const created = await post(base, "/api/v1/tenants",
      { slug: "bindfail-school", kind: "school", displayName: "BindFail", idempotencyKey: "tenant-create-bindfail-school" },
      { cookie: user.cookie, headers: user.csrfHeader });
    assert.equal(created.status, 201, JSON.stringify(created.json));
    armed = true;
    const switched = await post(base, "/api/v1/tenants/context",
      { tenantId: created.data.id },
      { cookie: user.cookie, headers: user.csrfHeader });
    assert.ok(switched.status >= 500,
      `bind failure surfaces as an error, got ${switched.status}`);
  });
});

// ---------- 2.6 dead-cookie logout ----------

test("2.6 dead-cookie logout: proof clears cookies with alreadySignedOut, no proof is 401 untouched", async () => {
  await withWired({}, async (_app, base) => {
    const user = await registerAndLogin(base, "dead_logout");
    // Live logout: real handler, no alreadySignedOut, device cookie kept.
    const live = await post(base, "/api/v1/auth/logout", {},
      { cookie: user.cookie, headers: user.csrfHeader });
    assert.equal(live.status, 200);
    assert.deepEqual(live.data, { loggedOut: true });
    assert.deepEqual(clearedNames(live.setCookies),
      ["__Host-csrf", "__Host-session"],
      "live logout clears session+csrf only, never the trusted-device cookie");

    // Dead session + session-bound CSRF proof.
    const deadCsrf = await post(base, "/api/v1/auth/logout", {},
      { cookie: user.cookie, headers: user.csrfHeader });
    assert.equal(deadCsrf.status, 200, JSON.stringify(deadCsrf.json));
    assert.deepEqual(deadCsrf.data, { loggedOut: true, alreadySignedOut: true });
    assert.deepEqual(clearedNames(deadCsrf.setCookies),
      ["__Host-csrf", "__Host-session"]);

    // Dead session, no proof at all: 401, no cookie touched.
    const noProof = await post(base, "/api/v1/auth/logout", {},
      { cookie: user.cookie });
    assert.equal(noProof.status, 401);
    assert.equal(noProof.setCookies.length, 0, "cookies untouched without proof");

    // Dead session + cross-site Origin, no CSRF: logout-CSRF refused.
    const evil = await post(base, "/api/v1/auth/logout", {},
      { cookie: user.cookie, headers: { origin: "https://evil.example" } });
    assert.equal(evil.status, 401);
    assert.equal(evil.setCookies.length, 0);

    // Dead session + same-origin Origin proof, no CSRF token.
    const sameOrigin = await post(base, "/api/v1/auth/logout", {},
      { cookie: user.cookie, headers: { origin: base } });
    assert.equal(sameOrigin.status, 200);
    assert.deepEqual(sameOrigin.data, { loggedOut: true, alreadySignedOut: true });
    assert.deepEqual(clearedNames(sameOrigin.setCookies),
      ["__Host-csrf", "__Host-session"]);

    // No cookie at all: same rule — proof clears, no proof is 401.
    const bare = await post(base, "/api/v1/auth/logout", {},
      { headers: { origin: base } });
    assert.equal(bare.status, 200);
    assert.deepEqual(bare.data, { loggedOut: true, alreadySignedOut: true });
    assert.deepEqual(clearedNames(bare.setCookies),
      ["__Host-csrf", "__Host-session"]);
    const bareNoProof = await post(base, "/api/v1/auth/logout", {});
    assert.equal(bareNoProof.status, 401);
    assert.equal(bareNoProof.setCookies.length, 0);
  });
});

test("2.6 live-session logout still requires the CSRF token; Origin alone is not enough", async () => {
  await withWired({}, async (_app, base) => {
    const user = await registerAndLogin(base, "live_logout");
    const originOnly = await post(base, "/api/v1/auth/logout", {},
      { cookie: user.cookie, headers: { origin: base } });
    assert.equal(originOnly.status, 403, "live session: CSRF token is mandatory");
    assert.equal((await get(base, "/api/v1/auth/me", { cookie: user.cookie })).status, 200,
      "blocked logout kept the session");
    const proper = await post(base, "/api/v1/auth/logout", {},
      { cookie: user.cookie, headers: user.csrfHeader });
    assert.equal(proper.status, 200);
    assert.deepEqual(proper.data, { loggedOut: true });
  });
});

// ---------- 2.6 clearTrustedDeviceCookie directive ----------

test("2.6 clearTrustedDeviceCookie directive clears __Host-device; contradictions fail closed", async () => {
  const app = await createApp({ loadModuleCode: false, rateLimit: false });
  const { port } = await app.start(0);
  const base = `http://127.0.0.1:${port}`;
  const token = "t".repeat(43);
  try {
    app.registry.registerModule({
      name: "trustedclear",
      routes: [
        { method: "POST", path: "/api/v1/trustedclear/both", permission: "public",
          handler: async () => ({ status: 200, body: {},
            clearSessionCookie: true, clearTrustedDeviceCookie: true }) },
        { method: "POST", path: "/api/v1/trustedclear/only", permission: "public",
          handler: async () => ({ status: 200, body: {},
            clearTrustedDeviceCookie: true }) },
        { method: "POST", path: "/api/v1/trustedclear/contra", permission: "public",
          handler: async () => ({ status: 200, body: {},
            setSessionToken: token, setTrustedDeviceToken: token,
            trustedDeviceMaxAgeSeconds: 3600, clearTrustedDeviceCookie: true }) },
      ],
    });
    const both = await post(base, "/api/v1/trustedclear/both", {});
    assert.equal(both.status, 200);
    assert.deepEqual(clearedNames(both.setCookies),
      ["__Host-csrf", "__Host-device", "__Host-session"]);
    const deviceLine = both.setCookies.find((c) => c.startsWith("__Host-device="));
    assert.match(deviceLine, /HttpOnly/);
    assert.match(deviceLine, /Max-Age=0/);

    const only = await post(base, "/api/v1/trustedclear/only", {});
    assert.equal(only.status, 200);
    assert.deepEqual(clearedNames(only.setCookies), ["__Host-device"]);

    const contra = await post(base, "/api/v1/trustedclear/contra", {});
    assert.equal(contra.status, 500, "set + clear trusted device is contradictory");
    assert.equal(contra.setCookies.length, 0, "no cookie emitted on contradiction");
  } finally {
    await app.close();
  }
});

// ---------- 2.1 duplicate cookies ----------

test("2.1 duplicate session cookie: same value valid, differing values invalid either order", async () => {
  await withWired({}, async (_app, base) => {
    const user = await registerAndLogin(base, "dupe_session");
    const same = await get(base, "/api/v1/auth/me", {
      cookie: `__Host-session=${user.token}; __Host-session=${user.token}`,
    });
    assert.equal(same.status, 200, "same value twice is that value");
    for (const cookie of [
      `__Host-session=garbage-token-value; __Host-session=${user.token}`,
      `__Host-session=${user.token}; __Host-session=garbage-token-value`,
    ]) {
      const res = await get(base, "/api/v1/auth/me", { cookie });
      assert.equal(res.status, 401, `ambiguous session cookie refused: ${cookie}`);
    }
    // A Bearer header riding along cannot bypass the ambiguous cookie.
    const bearer = await get(base, "/api/v1/auth/me", {
      cookie: `__Host-session=garbage-token-value; __Host-session=${user.token}`,
      headers: { authorization: `Bearer ${user.token}` },
    });
    assert.equal(bearer.status, 401);
    // The real session is unharmed by all of the above.
    assert.equal((await get(base, "/api/v1/auth/me", { cookie: user.cookie })).status, 200);
  });
});

test("2.1 duplicate CSRF cookie: differing values fail the CSRF check, same value passes", async () => {
  await withWired({}, async (_app, base) => {
    const user = await registerAndLogin(base, "dupe_csrf");
    const ambiguous = await post(base, "/api/v1/auth/logout", {}, {
      cookie: `__Host-session=${user.token}; __Host-csrf=${user.csrf}; __Host-csrf=other-value`,
      headers: user.csrfHeader,
    });
    assert.equal(ambiguous.status, 403,
      "ambiguous CSRF cookie fails even with a matching header");
    assert.equal((await get(base, "/api/v1/auth/me", { cookie: user.cookie })).status, 200,
      "session survived the refused write");
    const same = await post(base, "/api/v1/auth/logout", {}, {
      cookie: `__Host-session=${user.token}; __Host-csrf=${user.csrf}; __Host-csrf=${user.csrf}`,
      headers: user.csrfHeader,
    });
    assert.equal(same.status, 200, "same CSRF value twice is valid");
  });
});

test("2.1 duplicate trusted-device cookie: differing values grant nothing, same value reads", () => {
  const config = normalizeSessionConfig();
  const device = "d".repeat(43);
  const other = "e".repeat(43);
  assert.equal(trustedDeviceTokenFromHeaders(
    { cookie: `__Host-device=${device}; __Host-device=${device}` }, config), device);
  assert.equal(trustedDeviceTokenFromHeaders(
    { cookie: `__Host-device=${device}; __Host-device=${other}` }, config), null);
  assert.equal(trustedDeviceTokenFromHeaders(
    { cookie: `__Host-device=${other}; __Host-device=${device}` }, config), null);
  // Parser level: ambiguous names are omitted, same-value names kept.
  assert.deepEqual(parseCookies("a=1; a=1; b=2; b=3; c=4"), { a: "1", c: "4" });
  assert.deepEqual(presentedCookie("a=1; a=2", "a"),
    { present: true, ambiguous: true, value: null });
  assert.equal(sessionTokenFromHeaders(
    { cookie: "__Host-session=x; __Host-session=y" }, config), null);
});

// ---------- 2.9 one verifier, counted ----------

test("2.9 gate ordering: instrumented handlers never run for a revoked token", async () => {
  const LIVE = "live-token-value";
  const calls = { authenticated: 0, dotted: 0, public: 0, signature: 0 };
  const app = await createApp({
    loadModuleCode: false,
    rateLimit: false,
    builtinAuthRoutes: false,
    authVerifier: async (_headers, { sessionToken }) =>
      sessionToken === LIVE ? { accountId: "acc_1", tenantId: null } : null,
    permissionChecker: async () => ({ allowed: false, reason: "not_granted" }),
  });
  const { port } = await app.start(0);
  const base = `http://127.0.0.1:${port}`;
  try {
    app.registry.registerModule({
      name: "gateprobe",
      routes: [
        { method: "GET", path: "/api/v1/gateprobe/authenticated", permission: "authenticated",
          handler: async () => { calls.authenticated += 1; return { status: 200, body: {} }; } },
        { method: "POST", path: "/api/v1/gateprobe/dotted", permission: "tenant.rbac.assign",
          handler: async () => { calls.dotted += 1; return { status: 200, body: {} }; } },
        { method: "GET", path: "/api/v1/gateprobe/public", permission: "public",
          handler: async () => { calls.public += 1; return { status: 200, body: {} }; } },
        { method: "POST", path: "/api/v1/gateprobe/hook", permission: "public:signature-verified",
          handler: async () => { calls.signature += 1; return { status: 200, body: {} }; } },
      ],
    });
    const dead = { cookie: "__Host-session=revoked-token-value" };
    assert.equal((await get(base, "/api/v1/gateprobe/authenticated", dead)).status, 401);
    assert.equal((await post(base, "/api/v1/gateprobe/dotted", {},
      { ...dead, headers: { "x-csrf-token": csrfTokenFor("revoked-token-value") } })).status, 401);
    assert.equal(calls.authenticated, 0, "authenticated handler never ran");
    assert.equal(calls.dotted, 0, "dotted handler never ran");
    // Exceptions run their handlers (signature verified inside them).
    assert.equal((await get(base, "/api/v1/gateprobe/public", dead)).status, 200);
    assert.equal((await post(base, "/api/v1/gateprobe/hook", {}, dead)).status, 200);
    assert.equal(calls.public, 1);
    assert.equal(calls.signature, 1);
    // Live session, no grant: permission gate denies before the handler.
    const live = { cookie: `__Host-session=${LIVE}` };
    assert.equal((await post(base, "/api/v1/gateprobe/dotted", {},
      { ...live, headers: { "x-csrf-token": csrfTokenFor(LIVE) } })).status, 403);
    assert.equal(calls.dotted, 0, "dotted handler still never ran");
  } finally {
    await app.close();
  }
});

test("2.9 wired router counted: revoked token gets 401 on every non-public route", async (t) => {
  await withWired({}, async (app, base) => {
    const routes = app.router.list();
    const byClass = { public: [], signature: [], authenticated: [], dotted: [] };
    for (const route of routes) {
      if (route.permission === "public") byClass.public.push(route);
      else if (route.permission === "public:signature-verified") byClass.signature.push(route);
      else if (route.permission === "authenticated") byClass.authenticated.push(route);
      else byClass.dotted.push(route);
    }
    const nonPublic = [...byClass.authenticated, ...byClass.dotted];
    t.diagnostic(
      `routes total=${routes.length} public=${byClass.public.length} ` +
      `signature=${byClass.signature.length} authenticated=${byClass.authenticated.length} ` +
      `dotted=${byClass.dotted.length} nonPublic=${nonPublic.length}`);
    assert.equal(
      byClass.public.length + byClass.signature.length + nonPublic.length,
      routes.length, "permission classes partition the whole router table");
    assert.ok(byClass.public.length > 0, "public exception list is non-empty");
    assert.ok(byClass.signature.length > 0, "signature exception list is non-empty");
    assert.ok(nonPublic.some((r) => r.method === "POST" && r.path === "/api/v1/auth/logout"),
      "logout itself is a non-public route in the count");

    // A genuinely revoked token: login, then logout for real. No CSRF
    // header and no Origin ride along, so dead-cookie logout (2.6)
    // has no intent proof and must answer the same plain 401.
    const user = await registerAndLogin(base, "uniform_person");
    const out = await post(base, "/api/v1/auth/logout", {},
      { cookie: user.cookie, headers: user.csrfHeader });
    assert.equal(out.status, 200);
    const deadCookie = `__Host-session=${user.token}`;

    const concrete = (pattern) => pattern
      .replace(/:[A-Za-z_][A-Za-z0-9_]*/g, "zz-no-such-id-zz")
      .replace(/\/\*$/, "/zz-no-such-id-zz");
    const failures = [];
    const BATCH = 25;
    for (let i = 0; i < nonPublic.length; i += BATCH) {
      const slice = nonPublic.slice(i, i + BATCH);
      const results = await Promise.all(slice.map(async (route) => {
        const res = await req(base, route.method, concrete(route.path), {
          cookie: deadCookie,
          body: ["POST", "PUT", "PATCH"].includes(route.method) ? {} : undefined,
        });
        return { route, status: res.status, code: res.error?.code };
      }));
      for (const { route, status, code } of results) {
        if (status !== 401 || code !== "UNAUTHENTICATED") {
          failures.push(`${route.method} ${route.path} (${route.permission}) -> ${status} ${code}`);
        }
      }
    }
    assert.deepEqual(failures, [],
      `every non-public route must 401 for a revoked token (${nonPublic.length} checked)`);

    // Optional-actor exceptions (comms + ai-earning): a revoked token
    // on their public reads is anonymous — same answer as no cookie,
    // never 401, never an actor.
    for (const prefix of ["/api/v1/community", "/api/v1/earning"]) {
      const probe = byClass.public.find(
        (r) => r.method === "GET" && r.path.startsWith(prefix));
      assert.ok(probe, `a public GET route exists under ${prefix}`);
      const path = concrete(probe.path);
      const anon = await get(base, path);
      const dead = await get(base, path, { cookie: deadCookie });
      assert.notEqual(dead.status, 401, `${prefix} public read must not 401`);
      assert.equal(dead.status, anon.status,
        `${prefix} revoked token is treated exactly as anonymous`);
      t.diagnostic(`optional-actor probe ${probe.method} ${probe.path} -> ${dead.status}`);
    }
  });
});
