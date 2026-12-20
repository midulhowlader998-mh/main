import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { createApp, Router } from "../index.js";

let app;
let base;

before(async () => {
  app = await createApp({ corsOrigins: ["https://allowed.example"] });
  const { port } = await app.start(0);
  base = `http://127.0.0.1:${port}`;
});
after(async () => { await app.close(); });

const get = (p, init) => fetch(`${base}${p}`, init);
const postJson = (p, body, headers = {}) =>
  fetch(`${base}${p}`, {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });

test("GET /health is liveness only, with request id + envelope", async () => {
  const res = await get("/health");
  assert.equal(res.status, 200);
  assert.ok(res.headers.get("x-request-id"));
  assert.equal(res.headers.get("x-content-type-options"), "nosniff");
  const json = await res.json();
  assert.equal(json.data.status, "ok");
  // SEC-19: public liveness carries nothing else (service/uptime are ops detail).
  assert.deepEqual(Object.keys(json.data), ["status"]);
  assert.ok(json.requestId);
});

test("GET /health/ready is honestly 503: auth stub, nothing wired", async () => {
  const res = await get("/health/ready");
  assert.equal(res.status, 503);
  const { data } = await res.json();
  assert.equal(data.ready, false);
  // SEC-19: public readiness is ok-flags only — no configuration,
  // permission list, module names or other deployment detail.
  for (const check of Object.values(data.checks)) {
    assert.deepEqual(Object.keys(check), ["ok"]);
  }
  assert.equal(data.checks.auth.ok, false);
  assert.equal(data.checks.modulesWired.ok, false);
  assert.equal(data.checks.csrf.ok, true);
  assert.equal(data.checks.rateLimit.ok, true);
});

test("GET /health/modules counts match the list; pagination is bounded", async () => {
  const res = await get("/health/modules?limit=5&offset=0");
  assert.equal(res.status, 200);
  const { data } = await res.json();
  assert.equal(data.modules.length, 5);
  assert.equal(data.pagination.limit, 5);
  assert.ok(data.pagination.total >= 39);
  assert.equal(data.summary.discovered, data.pagination.total);
  // SEC-19: public summary is counts, not wired/failed name lists.
  // SEC-20: module code is not imported by default — discovered
  // modules are honestly notLoaded, none loaded/failed.
  assert.equal(data.summary.loaded, 0);
  assert.equal(
    data.summary.loaded + data.summary.notLoaded +
      data.summary.loadFailed + data.summary.noEntry,
    data.summary.discovered,
  );
  assert.equal(data.summary.wired, 0);
  const identity = (await (await get("/health/modules?limit=100")).json()).data.modules
    .find((m) => m.name === "identity");
  assert.equal(identity.wired, false);
  // Status and loadError must agree, whichever state identity is in.
  if (identity.status === "load-failed") assert.ok(identity.loadError.code);
  else assert.equal(identity.loadError, null);
});

test("root is a public signpost; /api/v1 route map is ops-only (SEC-19)", async () => {
  const root = await (await get("/")).json();
  assert.deepEqual(Object.keys(root.data).sort(), ["api", "health", "service"]);
  // Anonymous: no route/permission map (stub auth -> 401).
  const anon = await get("/api/v1");
  assert.equal(anon.status, 401);
  assert.equal((await anon.json()).data, undefined);
  // The map itself still exists for ops callers (proven with a real
  // verifier + grant in security.test.js); here the router is the truth.
  const routes = app.router.list();
  assert.ok(routes.some((r) => r.method === "GET" && r.path === "/health"));
  assert.ok(routes.every((r) => typeof r.permission === "string" && r.permission !== ""));
  assert.equal(routes.find((r) => r.path === "/api/v1").permission, "platform.audit.read");
});

test("unknown route 404 envelope bn/en; wrong method 405 with Allow", async () => {
  const res = await get("/api/v1/nope");
  assert.equal(res.status, 404);
  const json = await res.json();
  assert.equal(json.error.code, "NOT_FOUND");
  assert.ok(json.error.message.en && json.error.message.bn);
  const res405 = await fetch(`${base}/health`, { method: "POST" });
  assert.equal(res405.status, 405);
  assert.match(res405.headers.get("allow"), /GET/);
});

test("auth stub: no credentials -> 401, spoofed identity header ignored", async () => {
  assert.equal((await get("/api/v1/me")).status, 401);
  const spoof = await get("/api/v1/me", { headers: { "x-user-id": "admin", "x-actor-id": "admin" } });
  assert.equal(spoof.status, 401);
  assert.equal((await spoof.json()).error.code, "UNAUTHENTICATED");
});

test("auth stub: presented credentials cannot be verified -> 501, never accepted", async () => {
  const res = await get("/api/v1/me", { headers: { authorization: "Bearer anything" } });
  assert.equal(res.status, 501);
  assert.equal((await res.json()).error.code, "AUTH_NOT_CONFIGURED");
});

test("auth stub: login/register/logout issue nothing", async () => {
  for (const p of ["/api/v1/auth/login", "/api/v1/auth/register", "/api/v1/auth/logout"]) {
    const res = await postJson(p, { email: "a@b.example", password: "secret123" });
    assert.equal(res.status, 501, p);
    assert.equal(res.headers.get("set-cookie"), null, p);
    const json = await res.json();
    assert.equal(json.error.code, "AUTH_NOT_CONFIGURED");
    assert.equal(json.data, undefined);
  }
});

test("body guards: invalid JSON 400, wrong media type 415, non-object 400", async () => {
  assert.equal((await postJson("/api/v1/auth/login", "{nope")).status, 400);
  const wrong = await fetch(`${base}/api/v1/auth/login`, {
    method: "POST", headers: { "content-type": "text/plain" }, body: "hi",
  });
  assert.equal(wrong.status, 415);
  assert.equal((await postJson("/api/v1/auth/login", "[1,2]")).status, 400);
});

test("oversized body -> 413", async () => {
  const small = await createApp({ loadModuleCode: false, bodyLimitBytes: 16 });
  const { port } = await small.start(0);
  try {
    const res = await fetch(`http://127.0.0.1:${port}/api/v1/auth/login`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email: "a-very-long-address@example.com" }),
    });
    assert.equal(res.status, 413);
    assert.equal((await res.json()).error.code, "PAYLOAD_TOO_LARGE");
  } finally { await small.close(); }
});

test("CORS: only allowlisted origins get ACAO", async () => {
  const ok = await get("/health", { headers: { origin: "https://allowed.example" } });
  assert.equal(ok.headers.get("access-control-allow-origin"), "https://allowed.example");
  const no = await get("/health", { headers: { origin: "https://evil.example" } });
  assert.equal(no.headers.get("access-control-allow-origin"), null);
});

test("HEAD /health has headers but no body", async () => {
  const res = await fetch(`${base}/health`, { method: "HEAD" });
  assert.equal(res.status, 200);
  assert.equal(await res.text(), "");
});

test("registry: wiring a public route works end to end; authed route stays gated", async () => {
  app.registry.registerModule({
    name: "probe",
    routes: [
      { method: "GET", path: "/api/v1/probe/ping", permission: "public",
        handler: async (ctx) => ({ status: 200, body: { pong: true, q: ctx.query.q ?? null } }) },
      { method: "GET", path: "/api/v1/probe/secret", permission: "authenticated",
        handler: async () => ({ status: 200, body: { secret: true } }) },
      { method: "GET", path: "/api/v1/probe/boom", permission: "public",
        handler: async () => { const e = new Error("domain says no"); e.status = 422; e.code = "DOMAIN_NO"; throw e; } },
      { method: "GET", path: "/api/v1/probe/crash", permission: "public",
        handler: async () => { throw new Error("stack-secret-detail"); } },
    ],
  });
  const ping = await (await get("/api/v1/probe/ping?q=1")).json();
  assert.deepEqual(ping.data, { pong: true, q: "1" });
  assert.equal((await get("/api/v1/probe/secret")).status, 401);
  const boom = await get("/api/v1/probe/boom");
  assert.equal(boom.status, 422);
  assert.equal((await boom.json()).error.code, "DOMAIN_NO");
  const crash = await get("/api/v1/probe/crash");
  assert.equal(crash.status, 500);
  const crashText = await crash.text();
  assert.ok(!crashText.includes("stack-secret-detail"));
  assert.equal(app.registry.get("probe").wired, true);
});

test("registry: invalid registrations are rejected atomically", () => {
  assert.throws(() => app.registry.registerModule({
    name: "bad1",
    routes: [{ method: "GET", path: "/api/v1/bad1/x", handler: async () => ({}) }],
  }), /permission/);
  assert.throws(() => app.registry.registerModule({
    name: "bad2",
    routes: [{ method: "GET", path: "/outside/x", permission: "public", handler: async () => ({}) }],
  }), /\/api\/v1\//);
  assert.throws(() => app.registry.registerModule({
    name: "bad3",
    routes: [
      { method: "GET", path: "/api/v1/bad3/ok", permission: "public", handler: async () => ({}) },
      { method: "GET", path: "/health", permission: "public", handler: async () => ({}) },
    ],
  }), /\/api\/v1\/|duplicate/);
  assert.equal(app.router.match("GET", "/api/v1/bad3/ok"), null);
  assert.throws(() => app.registry.registerModule({
    name: "probe",
    routes: [{ method: "GET", path: "/api/v1/probe/ping", permission: "public", handler: async () => ({}) }],
  }), /duplicate/);
});

test("registry: function-style handler module gets stripped path + null actor", async () => {
  let seen = null;
  app.registry.registerHandlerModule({
    name: "probefn",
    prefix: "/api/v1/probefn",
    permission: "public",
    handle: async (input) => { seen = input; return { status: 200, body: { path: input.path } }; },
  });
  const res = await get("/api/v1/probefn/matrix?tenantId=t1");
  assert.equal(res.status, 200);
  assert.equal((await res.json()).data.path, "/probefn/matrix");
  assert.equal(seen.actorId, null);
  assert.equal(seen.query.tenantId, "t1");
});

test("router unit: params, wildcard, 405 set", () => {
  const r = new Router();
  r.add({ method: "GET", pattern: "/api/v1/x/:id", permission: "public", module: "t", handler: async () => ({}) });
  r.add({ method: "POST", pattern: "/api/v1/y/*", permission: "public", module: "t", handler: async () => ({}) });
  assert.equal(r.match("GET", "/api/v1/x/abc%20d").params.id, "abc d");
  assert.equal(r.match("POST", "/api/v1/y/a/b").params["*"], "a/b");
  assert.deepEqual(r.match("DELETE", "/api/v1/x/1").allowedMethods, ["GET", "HEAD"]);
  assert.equal(r.match("GET", "/nope"), null);
});

test("readiness CAN go green: verifier + all modules load + one wired", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "main-server-test-"));
  try {
    await mkdir(path.join(dir, "fake"));
    await writeFile(path.join(dir, "fake", "index.js"), "export const x = 1;\n");
    const green = await createApp({
      modulesDir: dir,
      authVerifier: async (headers) =>
        headers.authorization === "Bearer good" ? { accountId: "acct-1" } : null,
      // SEC-19: the builtin ops route index is a dotted-permission
      // route, so readiness honestly requires an RBAC checker.
      permissionChecker: async () => true,
    });
    green.registry.registerModule({
      name: "fake",
      routes: [{ method: "GET", path: "/api/v1/fake/ping", permission: "public",
        handler: async () => ({ status: 200, body: { pong: true } }) }],
    });
    const { port } = await green.start(0);
    try {
      const ready = await fetch(`http://127.0.0.1:${port}/health/ready`);
      assert.equal(ready.status, 200);
      assert.equal((await ready.json()).data.ready, true);
      const me = await fetch(`http://127.0.0.1:${port}/api/v1/me`, {
        headers: { authorization: "Bearer good" },
      });
      assert.equal(me.status, 200);
      assert.equal((await me.json()).data.accountId, "acct-1");
      const bad = await fetch(`http://127.0.0.1:${port}/api/v1/me`, {
        headers: { authorization: "Bearer bad" },
      });
      assert.equal(bad.status, 401);
    } finally { await green.close(); }
  } finally { await rm(dir, { recursive: true, force: true }); }
});
