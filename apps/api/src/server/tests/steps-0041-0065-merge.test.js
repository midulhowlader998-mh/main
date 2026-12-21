/**
 * Steps 41-65 coordinator merge regression: the joint reserved-names
 * gate on every live entry point (both register paths, tenant slug,
 * institution create/rename, subdomain checker, old domains reserved
 * route incl. similarity variants), honest availability oracles
 * (handle + tenant slug-check), global host binding with cache
 * headers, avatar per-route body limit with honest blocked publish,
 * profile route replacement and reputation explanation/actorRole.
 * Real HTTP over createWiredApp, in-memory; live DNS/TLS, storage/
 * scanner and PostgreSQL are NOT proven here (blocked, honestly).
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { createWiredApp } from "../wiring.js";
import { safeHandlerHeaders } from "../app.js";

const PW = "correct-horse-9";
const PNG_64 = "iVBORw0KGgoAAAANSUhEUgAAAEAAAABACAIAAAAlC+aJAAAAeklEQVR4nO3PUQkAIBTAwBfFKEYzuiH8OITBAtxmnf11wwUNaEEDWtCAFjSgBQ1oQQNa0IAWNKAFDWhBA1rQgBY0oAUNaEEDWtCAFjSgBQ1oQQNa0IAWNKAFDWhBA1rQgBY0oAUNaEEDWtCAFjSgBQ1oQQNa0IAWPHYB+38A08LJhaoAAAAASUVORK5CYII=";

class Client {
  constructor(base) { this.base = base; this.cookies = new Map(); }
  async req(method, path, { body, headers = {} } = {}) {
    const h = { ...headers };
    if (this.cookies.size) {
      h.cookie = [...this.cookies].map(([k, v]) => `${k}=${v}`).join("; ");
    }
    if (!["GET", "HEAD"].includes(method)) {
      const token = [...this.cookies].find(([k]) => k.endsWith("csrf"))?.[1];
      if (token) h["x-csrf-token"] = token;
    }
    if (body !== undefined) h["content-type"] = "application/json";
    const res = await fetch(`${this.base}${path}`, {
      method, headers: h,
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    for (const sc of res.headers.getSetCookie()) {
      const [pair] = sc.split(";");
      const eq = pair.indexOf("=");
      const name = pair.slice(0, eq).trim();
      const value = pair.slice(eq + 1).trim();
      if (value === "" || /max-age=0/i.test(sc)) this.cookies.delete(name);
      else this.cookies.set(name, value);
    }
    const json = await res.json().catch(() => null);
    return { status: res.status, json, data: json?.data,
      error: json?.error, headers: res.headers };
  }
  get(p, o) { return this.req("GET", p, o); }
  post(p, b = {}, o) { return this.req("POST", p, { body: b, ...o }); }
  patch(p, b = {}, o) { return this.req("PATCH", p, { body: b, ...o }); }
}

function rawReq(port, client, method, path, host, body) {
  return new Promise((resolve, reject) => {
    const headers = {
      host,
      cookie: [...client.cookies].map(([k, v]) => `${k}=${v}`).join("; "),
    };
    const csrf = [...client.cookies].find(([k]) => k.endsWith("csrf"))?.[1];
    if (csrf && method !== "GET") headers["x-csrf-token"] = csrf;
    let payload;
    if (body !== undefined) {
      payload = JSON.stringify(body);
      headers["content-type"] = "application/json";
      headers["content-length"] = Buffer.byteLength(payload);
    }
    const req = http.request(
      { host: "127.0.0.1", port, path, method, headers }, (res) => {
        let d = "";
        res.on("data", (x) => { d += x; });
        res.on("end", () => {
          let json = null;
          try { json = JSON.parse(d); } catch { /* keep null */ }
          resolve({ status: res.statusCode, headers: res.headers,
            json, data: json?.data, error: json?.error });
        });
      });
    req.on("error", reject);
    req.end(payload);
  });
}

async function makeUser(base, handle) {
  const client = new Client(base);
  const reg = await client.post("/api/v1/auth/register", {
    email: `${handle}@example.com`, handle, displayName: handle,
    password: PW, termsAccepted: true, termsVersion: "v1",
    dateOfBirth: "2000-01-15",
  });
  assert.equal(reg.status, 202, JSON.stringify(reg.json));
  const login = await client.post("/api/v1/auth/login", {
    email: `${handle}@example.com`, password: PW,
  });
  assert.equal(login.status, 200, JSON.stringify(login.json));
  return { client, id: login.data.accountId };
}

test("safeHandlerHeaders: cache-control cannot become cacheable", () => {
  assert.deepEqual(
    safeHandlerHeaders({ "cache-control": "public, max-age=31536000" }), {});
  assert.deepEqual(
    safeHandlerHeaders({ "cache-control": "private, no-store" }),
    { "cache-control": "private, no-store" });
  assert.deepEqual(
    safeHandlerHeaders({ "set-cookie": "evil=1", vary: "Host" }),
    { vary: "Host" });
  assert.deepEqual(safeHandlerHeaders({ vary: "x\r\nset-cookie: evil" }), {});
});

test("steps 41-65 merge: joint gates, oracles, host, avatar, reputation",
  async () => {
    const app = await createWiredApp({
      loadModuleCode: false, rateLimit: false,
      tenantDeps: { config: { rootDomain: "example.com" } },
    });
    const { port } = await app.start(0);
    const base = `http://127.0.0.1:${port}`;
    try {
      const anon = new Client(base);
      // Both register paths share the joint gate (catalog + dynamic).
      for (const path of ["/api/v1/auth/register",
                          "/api/v1/identity/accounts"]) {
        const r = await anon.post(path, {
          email: "w@example.com", handle: "wallet", displayName: "W",
          password: PW, termsAccepted: true, termsVersion: "v1",
          dateOfBirth: "2000-01-15",
        });
        assert.equal(r.status, 422, path);
        assert.equal(r.error.code, "NAME_RESERVED", path);
      }
      const owner = await makeUser(base, "mergeowner");
      const ops = await makeUser(base, "mergeops");
      app.services.rbac.bootstrapPlatformSuperAdmin(
        ops.id, { reason: "merge regression bootstrap" });

      let r = await ops.client.post("/api/v1/reserved-names/dynamic", {
        name: "mergebrand", category: "authority", contexts: [],
        reason: "merge regression brand protection",
      });
      assert.equal(r.status, 201, JSON.stringify(r.json));
      r = await owner.client.post("/api/v1/reserved-names/dynamic", {
        name: "sneakybrand", category: "authority", contexts: [],
        reason: "merge regression sneaky attempt",
      });
      assert.equal(r.status, 403);

      // Tenant slug + institution gates, then a valid tenant.
      r = await owner.client.post("/api/v1/tenants", {
        slug: "mergebrand", kind: "school",
        displayName: "Merge School", idempotencyKey: "merge-t1-1234567890",
      });
      assert.equal(r.status, 422);
      r = await owner.client.post("/api/v1/tenants", {
        slug: "alo-merge-school", kind: "school",
        displayName: "Alo Merge School",
        idempotencyKey: "merge-t2-1234567890",
      });
      assert.equal(r.status, 201, JSON.stringify(r.json));
      const tenantId = r.data.id;

      // Rename gate (authority + dynamic), valid rename still works.
      for (const displayName of ["Official", "Mergebrand"]) {
        r = await owner.client.patch(
          `/api/v1/tenants/${tenantId}/settings`, { displayName });
        assert.equal(r.status, 422, displayName);
      }
      r = await owner.client.patch(
        `/api/v1/tenants/${tenantId}/settings`,
        { displayName: "Alo Merge School 2" });
      assert.equal(r.status, 200);

      // Availability oracles agree with the gates.
      for (const slug of ["wallet", "mergebrand"]) {
        r = await owner.client.get(`/api/v1/tenants/slug-check/${slug}`);
        assert.equal(r.data.available, false, slug);
      }
      r = await anon.get("/api/v1/identity/handles/smtp");
      assert.equal(r.data.available, false);

      // Old domains reserved route joins the joint list, similarity
      // variants included, on handle/rename/oracle paths.
      r = await ops.client.post("/api/v1/domains/reserved", {
        name: "domprobe", reason: "merge regression old route",
      });
      assert.equal(r.status, 201, JSON.stringify(r.json));
      r = await anon.get("/api/v1/identity/handles/domprobe");
      assert.equal(r.data.available, false);
      r = await anon.post("/api/v1/identity/accounts", {
        email: "dp1@example.com", handle: "domprobe1", displayName: "DP1",
        password: PW, termsAccepted: true, termsVersion: "v1",
        dateOfBirth: "2000-01-15",
      });
      assert.equal(r.status, 422);
      r = await owner.client.patch(
        `/api/v1/tenants/${tenantId}/settings`,
        { displayName: "Domprobe School" });
      assert.equal(r.status, 422);

      // Subdomain layer on the root host: reserved check, no
      // lookalike suggestions, claim with honest DNS state + headers.
      r = await rawReq(port, owner.client, "GET",
        "/api/v1/domains/slug/check?slug=mergebrand", "example.com");
      assert.equal(r.status, 200);
      assert.match(JSON.stringify(r.data), /reserved/);
      assert.match(r.headers["cache-control"], /no-store/);
      assert.match(r.headers.vary, /Host/);
      r = await rawReq(port, owner.client, "GET",
        "/api/v1/domains/slug/suggestions?base=wallet", "example.com");
      assert.deepEqual(r.data.suggestions, []);
      r = await rawReq(port, owner.client, "POST",
        "/api/v1/domains/slug", "example.com",
        { slug: "alo-merge", idempotencyKey: "merge-slug-alo-1" });
      assert.equal(r.status, 201, JSON.stringify(r.json));
      assert.equal(r.data.servableViaDns, false);

      // Global host binding: own host serves with Vary: Host, a
      // foreign tenant host is refused for this session.
      const other = await makeUser(base, "mergeother");
      r = await other.client.post("/api/v1/tenants", {
        slug: "other-merge-school", kind: "school",
        displayName: "Other Merge School",
        idempotencyKey: "merge-t3-1234567890",
      });
      assert.equal(r.status, 201);
      r = await rawReq(port, other.client, "POST",
        "/api/v1/domains/slug", "example.com",
        { slug: "other-merge", idempotencyKey: "merge-slug-other-1" });
      assert.equal(r.status, 201);
      r = await rawReq(port, owner.client, "GET",
        "/api/v1/auth/me", "other-merge.example.com");
      assert.equal(r.status, 403);
      assert.equal(r.error.code, "TENANT_HOST_MISMATCH");
      r = await rawReq(port, owner.client, "GET",
        "/api/v1/auth/me", "alo-merge.example.com");
      assert.equal(r.status, 200);
      assert.match(r.headers.vary, /Host/);
      assert.match(r.headers["cache-control"], /no-store/);

      // Profile replacement route; avatarUrl is not patchable.
      r = await owner.client.get("/api/v1/identity/profile");
      assert.equal(r.status, 200);
      assert.equal("email" in r.data, false);
      r = await owner.client.patch("/api/v1/identity/profile", {
        avatarUrl: "https://evil.example/x.png",
        expectedVersion: r.data?.version ?? 1,
      });
      assert.equal(r.status, 403);

      // Avatar: per-route limit lets a >1MB body reach the handler;
      // no provider configured answers honest blocked 503. Other
      // routes keep the 1MB default.
      r = await owner.client.post("/api/v1/profile/avatar", {
        imageBase64: "A".repeat(1_200_000), contentType: "image/png",
        idempotencyKey: "merge-avatar-big-1",
      });
      assert.notEqual(r.status, 413);
      r = await owner.client.post("/api/v1/profile/avatar", {
        imageBase64: PNG_64, contentType: "image/png",
        idempotencyKey: "merge-avatar-small-1",
      });
      assert.equal(r.status, 503, JSON.stringify(r.json));
      assert.match(JSON.stringify(r.json), /blocked/);
      r = await owner.client.post("/api/v1/reserved-names/check", {
        context: "handle", name: "x".repeat(1_200_000),
      }, { headers: { connection: "close" } });
      assert.equal(r.status, 413);

      // Reputation: reason required, member cannot sanction, ops
      // can, subject explanation is sanitized, others are refused.
      r = await ops.client.post("/api/v1/reputation/events", {
        subjectId: owner.id, type: "sanction", context: "general",
        referenceId: "merge-ref-1", idempotencyKey: "merge-sanction-1",
      });
      assert.equal(r.status, 400);
      r = await owner.client.post("/api/v1/reputation/events", {
        subjectId: other.id, type: "sanction", context: "general",
        referenceId: "merge-ref-2", idempotencyKey: "merge-sanction-2",
        reason: "member trying to sanction a peer",
      });
      assert.equal(r.status, 403);
      r = await ops.client.post("/api/v1/reputation/events", {
        subjectId: owner.id, type: "sanction", context: "general",
        referenceId: "merge-ref-3", idempotencyKey: "merge-sanction-3",
        reason: "merge regression sanction reason",
      });
      assert.equal(r.status, 201, JSON.stringify(r.json));
      r = await owner.client.get("/api/v1/reputation/me/explanation");
      assert.equal(r.status, 200);
      assert.match(JSON.stringify(r.json),
        /merge regression sanction reason/);
      assert.equal(JSON.stringify(r.json).includes(ops.id), false);
      r = await other.client.get(
        `/api/v1/reputation/subjects/${owner.id}/explanation`);
      assert.equal(r.status, 403);
    } finally {
      await app.close();
    }
  });
