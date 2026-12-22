/**
 * Steps 616-640 coordinator merge regression: api key,
 * webhook delivery, AI gateway, model routing, cost
 * ceiling — 69 operations mounted once under developer,
 * membership and child-safety age band/class re-read
 * per request (AI subject adult/minor/unknown, routing
 * child/teen/adult/unknown; unknown age is never proven
 * adult, so adult-only AI tasks stay closed), staff
 * grant absent = denied (no tenant user is a security
 * operator, safety reviewer, cost manager, system actor
 * or super admin; audit/stats, webhook event emission,
 * routing model/rule writes and cost cap proposal/
 * approval all refuse tenant users), no audit sink port
 * exists in these modules (internal append-only audit,
 * auditChain false), and live-key approval, webhook
 * transport/DNS/sealer, AI provider, routing health and
 * cost provider-echo ports honestly unbound (test keys
 * work, live key honest 503 PORT_UNBOUND, webhook test
 * pending and never delivered, AI honest 503
 * PROVIDER_UNBOUND with no canned answer, routing
 * health unknown and NO_ROUTE, cost reservation
 * fail-closed with no fake spend). Three exact
 * collisions with the older developer api-keys surface
 * (POST/GET collection, DELETE item) were resolved by
 * prefixing the newer api-key tenant family under
 * developer/api-key/api-keys. Real HTTP over
 * createWiredApp, in-memory; live PostgreSQL
 * migration/RLS is NOT proven here.
 * Customers 0, revenue 0, pilot 0.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { createWiredApp } from "../wiring.js";
import {
  API_KEY_ROUTE_PERMISSIONS,
  WEBHOOK_DELIVERY_ROUTE_PERMISSIONS,
  AI_GATEWAY_ROUTE_PERMISSIONS,
  MODEL_ROUTING_ROUTE_PERMISSIONS,
  COST_CEILING_ROUTE_PERMISSIONS,
} from "../wiring-steps-0616-0640.js";

const PW = "correct-horse-9";

class Client {
  constructor(base) { this.base = base; this.cookies = new Map(); }
  async req(method, path, { body, headers = {} } = {}) {
    const h = { ...headers };
    if (this.cookies.size)
      h.cookie = [...this.cookies].map(([k, v]) => `${k}=${v}`).join("; ");
    if (!["GET", "HEAD"].includes(method)) {
      const token = [...this.cookies].find(([k]) => k.endsWith("csrf"))?.[1];
      if (token) h["x-csrf-token"] = token;
    }
    if (body !== undefined) h["content-type"] = "application/json";
    const res = await fetch(`${this.base}${path}`, {
      method, headers: h, redirect: "manual",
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
  delete(p, o) { return this.req("DELETE", p, o); }
  patch(p, b = {}, o) { return this.req("PATCH", p, { body: b, ...o }); }
}

async function makeUser(base, handle) {
  const client = new Client(base);
  const reg = await client.post("/api/v1/auth/register", {
    email: `${handle}@example.com`, handle, displayName: handle,
    password: PW, dateOfBirth: "2000-01-15",
    termsAccepted: true, termsVersion: "v1",
  });
  assert.equal(reg.status, 202, JSON.stringify(reg.json));
  const login = await client.post("/api/v1/auth/login", {
    email: `${handle}@example.com`, password: PW,
    dateOfBirth: "2000-01-15", termsAccepted: true, termsVersion: "v1",
  });
  assert.equal(login.status, 200, JSON.stringify(login.json));
  return { client, id: login.data.accountId };
}

async function makeTenant(user, slug) {
  const created = await user.client.post("/api/v1/tenants", {
    slug, kind: "school", displayName: slug,
    idempotencyKey: `tenant-create-${slug}`,
  });
  assert.equal(created.status, 201, JSON.stringify(created.json));
  return created.data;
}

async function addMember(owner, tenant, user, role) {
  const invited = await owner.client.post(
    `/api/v1/tenants/${tenant.id}/members`,
    { accountId: user.id, role });
  assert.equal(invited.status, 202, JSON.stringify(invited.json));
  const accepted = await user.client.post(
    `/api/v1/tenants/invites/${invited.data.id}/accept`, {});
  assert.equal(accepted.status, 201, JSON.stringify(accepted.json));
  const ctx = await user.client.post("/api/v1/tenants/context",
    { tenantId: tenant.id });
  assert.equal(ctx.status, 200, JSON.stringify(ctx.json));
}


const ALL = [
  ...Object.entries(API_KEY_ROUTE_PERMISSIONS),
  ...Object.entries(WEBHOOK_DELIVERY_ROUTE_PERMISSIONS),
  ...Object.entries(AI_GATEWAY_ROUTE_PERMISSIONS),
  ...Object.entries(MODEL_ROUTING_ROUTE_PERMISSIONS),
  ...Object.entries(COST_CEILING_ROUTE_PERMISSIONS),
].map(([key, permission]) => {
  const [method, path] = key.split(" ");
  return [method, path, permission];
});

test("616-640 routes mounted once with exact gates; anonymous refused", async () => {
  assert.equal(Object.keys(API_KEY_ROUTE_PERMISSIONS).length, 12);
  assert.equal(
    Object.keys(WEBHOOK_DELIVERY_ROUTE_PERMISSIONS).length, 12);
  assert.equal(Object.keys(AI_GATEWAY_ROUTE_PERMISSIONS).length, 10);
  assert.equal(
    Object.keys(MODEL_ROUTING_ROUTE_PERMISSIONS).length, 22);
  assert.equal(
    Object.keys(COST_CEILING_ROUTE_PERMISSIONS).length, 13);
  // The three exact collisions are resolved by prefix:
  // the older developer api-keys surface keeps its
  // canonical collection/item paths, the newer tenant
  // family sits under developer/api-key/api-keys, and
  // its admin family keeps the canonical admin paths.
  assert.ok("POST /api/v1/developer/api-key/api-keys"
    in API_KEY_ROUTE_PERMISSIONS);
  assert.ok(!("POST /api/v1/developer/api-keys"
    in API_KEY_ROUTE_PERMISSIONS));
  assert.ok("DELETE /api/v1/developer/api-key/api-keys/:id"
    in API_KEY_ROUTE_PERMISSIONS);
  assert.ok("GET /api/v1/admin/developer/api-keys/audit"
    in API_KEY_ROUTE_PERMISSIONS);
  assert.equal(new Set(ALL.map(([m, p]) => `${m} ${p}`)).size, 69);
  const app = await createWiredApp(
    { loadModuleCode: false, rateLimit: false });
  try {
    const list = app.router.list();
    for (const [method, path, permission] of ALL) {
      const rows = list.filter(
        (r) => r.method === method && r.path === path);
      assert.equal(rows.length, 1, `${method} ${path}`);
      assert.equal(rows[0].permission, permission, `${method} ${path}`);
      assert.equal(permission, "tenant.resource.read",
        `${method} ${path}`);
    }
    // The older api-keys surface is untouched, exactly
    // once each, beside the prefixed newer family.
    for (const [method, path] of [
      ["POST", "/api/v1/developer/api-keys"],
      ["GET", "/api/v1/developer/api-keys"],
      ["DELETE", "/api/v1/developer/api-keys/:id"],
      ["POST", "/api/v1/developer/api-keys/verify"],
    ]) {
      assert.equal(list.filter(
        (r) => r.method === method && r.path === path).length, 1,
        `${method} ${path}`);
    }
    const summary = app.registry.summary();
    assert.ok(summary.wired.includes("developer"), "developer");
    for (const phantom of ["api-key", "webhook-delivery",
      "ai-gateway", "model-routing", "cost-ceiling"])
      assert.ok(!summary.wired.includes(phantom), phantom);
    assert.deepEqual(summary.noEntry, []);
    assert.equal(summary.discovered, 49); // no new top-level module
    assert.equal(app.router.size, 3804); // +32 steps 991-1000, +86 steps 966-990, +115 steps 941-965, +120 steps 916-940, +106 steps 891-915, +94 steps 866-890, +98 steps 841-865, +96 steps 816-840, +93 steps 791-815, +69 steps 766-790, +86 steps 741-765, +93 steps 716-740, 2612 + 104 steps 691-715 (2536 + 76 steps 666-690) steps 666-690 (2443 + 93 steps 641-665 (2374 + 69)
    // One DELETE: api-key revoke, a state change.
    assert.deepEqual(ALL.filter(([m]) => m === "DELETE").map(
      ([m, p]) => `${m} ${p}`),
      ["DELETE /api/v1/developer/api-key/api-keys/:id"]);

    const { port } = await app.start(0);
    const base = `http://127.0.0.1:${port}`;
    const anon = new Client(base);
    for (const [method, path] of ALL) {
      const concrete = path.replace(/:[A-Za-z]+/g, "x");
      const res = await anon.req(method, concrete,
        { body: method === "GET" ? undefined : {} });
      assert.equal(res.status, 401, `${method} ${path}: ${res.status}`);
    }
    assert.deepEqual(app.services.apiKeyWiring.portsBound,
      { liveActivationChecker: false, securityOperator: false,
        superAdmin: false, staffGrant: false,
        internalAudit: true, auditChain: false });
    assert.deepEqual(app.services.webhookDeliveryWiring.portsBound,
      { transport: false, dnsResolver: false,
        secretSealer: false, system: false, superAdmin: false,
        internalAudit: true, auditChain: false });
    assert.deepEqual(app.services.aiGatewayWiring.portsBound,
      { provider: false, modelCatalog: false,
        safetyReviewer: false, superAdmin: false,
        internalAudit: true, auditChain: false });
    assert.deepEqual(app.services.modelRoutingWiring.portsBound,
      { providerHealth: false, superAdmin: false,
        internalAudit: true, auditChain: false });
    assert.deepEqual(app.services.costCeilingWiring.portsBound,
      { providerUsagePort: false, costManager: false,
        superAdmin: false, internalAudit: true,
        auditChain: false });
  } finally { await app.close(); }
});

test("616-640 chain: honest blocked ports, staff denied, unknown age restricted", async () => {
  // Host-configured AI model catalog only, so the
  // provider-unbound and age-restriction paths are
  // reachable live; the provider itself stays unbound.
  const app = await createWiredApp(
    { loadModuleCode: false, rateLimit: false,
      aiGatewayDeps: { models: ["model-a"],
        defaultModel: "model-a" } });
  try {
    const { port } = await app.start(0);
    const base = `http://127.0.0.1:${port}`;
    const owner = await makeUser(base, "zeta616owner");
    const tenant = await makeTenant(owner, "zeta616school");
    const student = await makeUser(base, "zeta616student");
    await addMember(owner, tenant, student, "member");

    // Api key: body role claim rejected, live key honest
    // PORT_UNBOUND with nothing minted, test key works
    // end to end (create once-shown, authenticate via
    // Authorization header, usage counted, revoke kills
    // it), audit/stats refuse the developer, and a
    // member has no developer role.
    let res = await owner.client.post(
      "/api/v1/developer/api-key/api-keys", {
        name: "Server key", scopes: ["content.read"],
        role: "security_operator",
      });
    assert.equal(res.status, 400, JSON.stringify(res.json));
    assert.equal(res.error.code, "FORBIDDEN_FIELD");
    res = await owner.client.post(
      "/api/v1/developer/api-key/api-keys", {
        name: "Live key", scopes: ["content.read"],
        environment: "live",
      });
    assert.equal(res.status, 503, JSON.stringify(res.json));
    assert.equal(res.error.code, "PORT_UNBOUND");
    res = await owner.client.get(
      "/api/v1/developer/api-key/api-keys");
    assert.equal(res.status, 200, JSON.stringify(res.json));
    assert.equal(res.data.data.total, 0);
    assert.equal(res.data.data.liveActivationBound, false);
    assert.equal(res.data.portsBound.liveActivationChecker, false);
    res = await owner.client.post(
      "/api/v1/developer/api-key/api-keys",
      { name: "Server key", scopes: ["content.read"] });
    assert.equal(res.status, 201, JSON.stringify(res.json));
    assert.match(res.data.data.rawKey, /^main_test_/);
    assert.equal(res.data.data.environment, "test");
    const rawKey = res.data.data.rawKey;
    const keyId = res.data.data.keyId ?? res.data.data.id;
    res = await owner.client.get(
      "/api/v1/developer/api-key/api-keys");
    assert.equal(res.data.data.total, 1);
    assert.ok(!JSON.stringify(res.json).includes(rawKey));
    res = await owner.client.post(
      "/api/v1/developer/api-key/api-keys/authenticate",
      { scope: "content.read", environment: "test",
        endpoint: "content" },
      { headers: { authorization: `Bearer ${rawKey}` } });
    assert.equal(res.status, 200, JSON.stringify(res.json));
    assert.equal(res.data.data.authenticated, true);
    assert.deepEqual(res.data.data.scopes, ["content.read"]);
    res = await owner.client.post(
      "/api/v1/developer/api-key/api-keys/authenticate",
      { scope: "orders.read", environment: "test" },
      { headers: { authorization: `Bearer ${rawKey}` } });
    assert.equal(res.error.code, "SCOPE_DENIED",
      JSON.stringify(res.json));
    res = await owner.client.get(
      "/api/v1/developer/api-key/api-keys/usage");
    assert.equal(res.status, 200, JSON.stringify(res.json));
    assert.ok(res.data.data.total >= 1);
    assert.ok(!JSON.stringify(res.json).includes(rawKey));
    res = await owner.client.get(
      "/api/v1/admin/developer/api-keys/audit");
    assert.equal(res.status, 403, JSON.stringify(res.json));
    res = await owner.client.get(
      "/api/v1/admin/developer/api-keys/stats");
    assert.equal(res.status, 403, JSON.stringify(res.json));
    res = await student.client.post(
      "/api/v1/developer/api-key/api-keys",
      { name: "Student key", scopes: ["content.read"] });
    assert.equal(res.status, 403, JSON.stringify(res.json));
    res = await owner.client.delete(
      `/api/v1/developer/api-key/api-keys/${keyId}`);
    assert.equal(res.status, 200, JSON.stringify(res.json));
    assert.equal(res.data.data.state, "revoked");
    res = await owner.client.post(
      "/api/v1/developer/api-key/api-keys/authenticate",
      { scope: "content.read", environment: "test" },
      { headers: { authorization: `Bearer ${rawKey}` } });
    assert.equal(res.status, 401, JSON.stringify(res.json));
    assert.equal(res.error.code, "INVALID_KEY");

    // Webhook delivery: endpoint registered with the
    // secret shown once and never listed, test event
    // stays pending and never delivered without a
    // transport (attempt count untouched), event
    // emission is system-only and refused, audit/stats
    // refuse the developer, and a member cannot register.
    res = await owner.client.post("/api/v1/developer/webhooks", {
      name: "আমার হুক", url: "https://hooks.example.com/in",
      events: ["order.paid"],
    });
    assert.equal(res.status, 201, JSON.stringify(res.json));
    assert.ok(res.data.data.signingSecret.startsWith("whsec_"));
    const signingSecret = res.data.data.signingSecret;
    const endpointId = res.data.data.endpointId;
    assert.equal(res.data.portsBound.transport, false);
    assert.equal(res.data.portsBound.dnsResolver, false);
    assert.equal(res.data.portsBound.secretSealer, false);
    res = await owner.client.get("/api/v1/developer/webhooks");
    assert.equal(res.data.data.total, 1);
    assert.ok(!JSON.stringify(res.json).includes(signingSecret));
    res = await owner.client.post(
      `/api/v1/developer/webhooks/${endpointId}/test`, {});
    assert.equal(res.status, 200, JSON.stringify(res.json));
    assert.equal(res.data.data.state, "pending");
    assert.equal(res.data.data.sent, false);
    assert.equal(res.data.data.code, "TRANSPORT_UNBOUND");
    assert.equal(res.data.data.attemptCount, 0);
    res = await owner.client.get(
      `/api/v1/developer/webhooks/${endpointId}/deliveries`);
    assert.equal(res.data.data.total, 1);
    assert.equal(res.data.data.deliveries[0].state, "pending");
    assert.equal(res.data.data.deliveries[0].deliveredAt, null);
    res = await owner.client.post(
      "/api/v1/developer/webhooks/events",
      { type: "order.paid", data: { orderId: "o1" } });
    assert.equal(res.status, 403, JSON.stringify(res.json));
    res = await owner.client.get(
      "/api/v1/admin/developer/webhooks/audit");
    assert.equal(res.status, 403, JSON.stringify(res.json));
    res = await owner.client.get(
      "/api/v1/admin/developer/webhooks/stats");
    assert.equal(res.status, 403, JSON.stringify(res.json));
    res = await student.client.post("/api/v1/developer/webhooks", {
      name: "Student hook", url: "https://student.example.com/in",
      events: ["order.paid"],
    });
    assert.equal(res.status, 403, JSON.stringify(res.json));

    // AI gateway: key minted, complete answers honest
    // PROVIDER_UNBOUND (no canned answer, usage ledger
    // stays empty), an adult-only task is AGE_RESTRICTED
    // because the child-safety store has no proven age
    // for this account (unknown is never adult),
    // audit/stats refuse the developer, a member cannot
    // mint, and revoking the key kills the call.
    res = await owner.client.post("/api/v1/developer/ai/keys", {
      name: "আমার অ্যাপ",
      scopes: ["ai.complete", "ai.embed", "ai.usage.read"],
    });
    assert.equal(res.status, 201, JSON.stringify(res.json));
    assert.ok(res.data.data.rawKey.startsWith("main_ai_"));
    const aiRawKey = res.data.data.rawKey;
    const aiKeyId = res.data.data.keyId ?? res.data.data.id;
    assert.equal(res.data.portsBound.provider, false);
    res = await owner.client.post("/api/v1/developer/ai/complete",
      { prompt: "বাংলাদেশের রাজধানী কী?", task: "education" },
      { headers: { authorization: `Bearer ${aiRawKey}` } });
    assert.equal(res.status, 503, JSON.stringify(res.json));
    assert.equal(res.error.code, "PROVIDER_UNBOUND");
    res = await owner.client.post("/api/v1/developer/ai/complete",
      { prompt: "হ্যালো", task: "dating" },
      { headers: { authorization: `Bearer ${aiRawKey}` } });
    assert.equal(res.status, 403, JSON.stringify(res.json));
    assert.equal(res.error.code, "AGE_RESTRICTED");
    res = await owner.client.get("/api/v1/developer/ai/usage");
    assert.equal(res.status, 200, JSON.stringify(res.json));
    assert.equal(res.data.data.total, 0);
    res = await owner.client.get("/api/v1/admin/developer/ai/audit");
    assert.equal(res.status, 403, JSON.stringify(res.json));
    res = await owner.client.get("/api/v1/admin/developer/ai/stats");
    assert.equal(res.status, 403, JSON.stringify(res.json));
    res = await student.client.post("/api/v1/developer/ai/keys",
      { name: "Student AI", scopes: ["ai.complete"] });
    assert.equal(res.status, 403, JSON.stringify(res.json));
    res = await owner.client.post(
      `/api/v1/developer/ai/keys/${aiKeyId}/revoke`, {});
    assert.equal(res.status, 200, JSON.stringify(res.json));
    res = await owner.client.post("/api/v1/developer/ai/complete",
      { prompt: "হ্যালো", task: "education" },
      { headers: { authorization: `Bearer ${aiRawKey}` } });
    assert.equal(res.status, 401, JSON.stringify(res.json));
    assert.equal(res.error.code, "INVALID_KEY");

    // Model routing: counted-empty models/rules/
    // decisions, model and rule writes are super-admin
    // only and refused (health port unbound, nothing
    // fake-healthy), the tenant admin may read narrowing
    // overrides but an override naming an unregistered
    // model is refused, a member cannot read overrides,
    // and simulate/route answer honest NO_ROUTE.
    res = await owner.client.get(
      "/api/v1/developer/model-routing/models");
    assert.equal(res.status, 200, JSON.stringify(res.json));
    assert.equal(res.data.data.total, 0);
    assert.equal(res.data.portsBound.providerHealth, false);
    res = await owner.client.post(
      "/api/v1/developer/model-routing/models", {
        id: "model-a", providerId: "provider-a",
        nameBn: "মডেল ক", nameEn: "Model A",
        capabilities: ["chat"], inputModalities: ["text"],
        outputModalities: ["text"], languages: ["bn"],
        childSafe: true,
      });
    assert.equal(res.status, 403, JSON.stringify(res.json));
    res = await owner.client.post(
      "/api/v1/developer/model-routing/rules",
      { id: "rule-1", taskType: "chat", language: "bn",
        modelChain: ["model-a"] });
    assert.equal(res.status, 403, JSON.stringify(res.json));
    res = await owner.client.get(
      "/api/v1/developer/model-routing/overrides");
    assert.equal(res.status, 200, JSON.stringify(res.json));
    assert.equal(res.data.data.total, 0);
    res = await owner.client.post(
      "/api/v1/developer/model-routing/overrides",
      { id: "override-1", taskType: "chat", language: "bn",
        allowedModelIds: ["model-a"] });
    assert.equal(res.error.code, "UNKNOWN_MODEL",
      JSON.stringify(res.json));
    res = await student.client.get(
      "/api/v1/developer/model-routing/overrides");
    assert.equal(res.status, 403, JSON.stringify(res.json));
    res = await student.client.get(
      "/api/v1/developer/model-routing/models");
    assert.equal(res.status, 200, JSON.stringify(res.json));
    assert.equal(res.data.data.total, 0);
    for (const path of ["simulate", "route"]) {
      res = await owner.client.post(
        `/api/v1/developer/model-routing/${path}`,
        { taskType: "chat", language: "bn" });
      assert.equal(res.status, 422, JSON.stringify(res.json));
      assert.equal(res.error.code, "NO_ROUTE");
    }
    res = await owner.client.get(
      "/api/v1/developer/model-routing/decisions");
    assert.equal(res.data.data.total, 0);
    res = await owner.client.get(
      "/api/v1/admin/developer/model-routing/audit");
    assert.equal(res.status, 403, JSON.stringify(res.json));
    res = await owner.client.get(
      "/api/v1/admin/developer/model-routing/stats");
    assert.equal(res.status, 403, JSON.stringify(res.json));

    // Cost ceiling: counted-empty caps/ledger/
    // reservations/summary with the provider echo
    // unbound, reservation fails closed without a cap
    // (no fake spend written), cap proposal/approval are
    // cost-manager only and refused, settling an unknown
    // reservation is an honest not-found, audit/stats
    // refuse the developer, and a member is refused.
    res = await owner.client.get(
      "/api/v1/developer/cost-ceiling/caps");
    assert.equal(res.status, 200, JSON.stringify(res.json));
    assert.equal(res.data.data.total, 0);
    assert.equal(res.data.data.providerBound, false);
    assert.equal(res.data.portsBound.providerUsagePort, false);
    res = await owner.client.get(
      "/api/v1/developer/cost-ceiling/summary");
    assert.equal(res.status, 200, JSON.stringify(res.json));
    assert.deepEqual(res.data.data.summaries, []);
    res = await owner.client.post(
      "/api/v1/developer/cost-ceiling/reservations", {
        currency: "BDT", estimatedMinor: 100,
        keyRef: "key-616", modelRef: "model-a",
      });
    assert.equal(res.status, 409, JSON.stringify(res.json));
    assert.equal(res.error.code, "CAP_NOT_CONFIGURED");
    res = await owner.client.get(
      "/api/v1/developer/cost-ceiling/ledger");
    assert.equal(res.data.data.total, 0);
    res = await owner.client.get(
      "/api/v1/developer/cost-ceiling/reservations");
    assert.equal(res.data.data.total, 0);
    res = await owner.client.post(
      "/api/v1/admin/developer/cost-ceiling/caps", {
        scopeType: "tenant", currency: "BDT", capMinor: 100000,
        reason: "নিজের ছাদ নিজে বসাই",
      });
    assert.equal(res.status, 403, JSON.stringify(res.json));
    res = await owner.client.post(
      "/api/v1/admin/developer/cost-ceiling/caps/cap-616/approve",
      {});
    assert.equal(res.status, 403, JSON.stringify(res.json));
    res = await owner.client.post(
      "/api/v1/developer/cost-ceiling/reservations/" +
      "res-616/settle", {});
    assert.equal(res.status, 404, JSON.stringify(res.json));
    res = await owner.client.get(
      "/api/v1/admin/developer/cost-ceiling/audit");
    assert.equal(res.status, 403, JSON.stringify(res.json));
    res = await owner.client.get(
      "/api/v1/admin/developer/cost-ceiling/stats");
    assert.equal(res.status, 403, JSON.stringify(res.json));
    res = await student.client.get(
      "/api/v1/developer/cost-ceiling/caps");
    assert.equal(res.status, 403, JSON.stringify(res.json));
  } finally { await app.close(); }
});
