/**
 * Steps 991-1000 coordinator merge regression:
 * site analytics, site export — 32 operations
 * mounted once under platform, membership and
 * child-safety age band/class re-read per request
 * (unknown age is never proven adult), staff grant
 * never bound or minted from a self-claimed
 * identity = denied (no tenant user is staff,
 * super_admin, qa, verifier, support, ops_observer
 * or security_reviewer), no audit sink port exists
 * in these modules (internal append-only audit,
 * auditChain false, analytics audit/stats own
 * tenant+site only, export audit/stats own tenant
 * only — checked at merge, no leak found), and
 * ownership/collection plus site/collector/storage
 * ports honestly unbound (OWNERSHIP_UNKNOWN,
 * numbers null/unavailable with no fake visitor,
 * SITE_DIRECTORY_UNBOUND, export pending with no
 * fake download link). Midul's corrected scope
 * over real HTTP below: a physical-store site
 * export request is accepted and stays honestly
 * pending while collector/storage are unbound,
 * dating is SITE_KIND_EXCLUDED, and no module
 * carries a digital-only bar. Exact/pattern/
 * literal-parameter collisions against the live
 * surface and inside counted zero; four DELETEs.
 * Sites below are seeded by binding the ownership/
 * site ports directly on the services, then
 * removing the ownership port again — every
 * assertion runs over real HTTP through
 * createWiredApp, in-memory. Live PostgreSQL
 * migration/RLS is NOT proven here. This closes
 * the 1000 steps at code level only.
 * Customers 0, revenue 0, pilot 0.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { createWiredApp } from "../wiring.js";
import {
  SITE_ANALYTICS_ROUTE_PERMISSIONS,
  SITE_EXPORT_ROUTE_PERMISSIONS,
} from "../wiring-steps-0991-1000.js";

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
  put(p, b = {}, o) { return this.req("PUT", p, { body: b, ...o }); }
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
  ...Object.entries(SITE_ANALYTICS_ROUTE_PERMISSIONS),
  ...Object.entries(SITE_EXPORT_ROUTE_PERMISSIONS),
].map(([key, permission]) => {
  const [method, path] = key.split(" ");
  return [method, path, permission];
});

test("991-1000 routes mounted once with exact gates; anonymous refused", async () => {
  assert.equal(Object.keys(
    SITE_ANALYTICS_ROUTE_PERMISSIONS).length, 20);
  assert.equal(Object.keys(
    SITE_EXPORT_ROUTE_PERMISSIONS).length, 12);
  assert.equal(new Set(ALL.map(([m, p]) => `${m} ${p}`)).size, 32);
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
    const summary = app.registry.summary();
    assert.ok(summary.wired.includes("platform"), "platform");
    for (const phantom of ["site-analytics", "site-export"])
      assert.ok(!summary.wired.includes(phantom), phantom);
    assert.deepEqual(summary.noEntry, []);
    assert.equal(summary.discovered, 49); // no new top-level module
    assert.equal(app.router.size, 3804); // 3772 + 32
    assert.equal(ALL.filter(([m]) => m === "DELETE").length, 4);

    const { port } = await app.start(0);
    const base = `http://127.0.0.1:${port}`;
    const anon = new Client(base);
    for (const [method, path] of ALL) {
      const concrete = path.replace(/:[A-Za-z]+/g, "x");
      const res = await anon.req(method, concrete,
        { body: method === "GET" ? undefined : {} });
      assert.equal(res.status, 401, `${method} ${path}: ${res.status}`);
    }
    assert.deepEqual(app.services.siteAnalyticsWiring.portsBound,
      { siteOwnershipPort: false, collectionPort: false,
        staffGrant: false, internalAudit: true,
        auditChain: false });
    assert.deepEqual(app.services.siteExportWiring.portsBound,
      { sitePort: false, collectorPort: false,
        storagePort: false, opsObserver: false,
        superAdmin: false, securityReviewer: false,
        staffGrant: false, physicalCommerceAllowed: true,
        internalAudit: true, auditChain: false });
  } finally { await app.close(); }
});

test("991-1000 chain: physical store export pending honestly, analytics numbers null/unavailable, staff denied", async () => {
  const app = await createWiredApp(
    { loadModuleCode: false, rateLimit: false });
  try {
    const { port } = await app.start(0);
    const base = `http://127.0.0.1:${port}`;
    const owner = await makeUser(base, "zeta991owner");
    const tenant = await makeTenant(owner, "zeta991school");
    const member = await makeUser(base, "zeta991member");
    await addMember(owner, tenant, member, "member");

    // Site analytics: registering a site refuses
    // honestly (OWNERSHIP_UNKNOWN, ownership port
    // unbound). Seeded by binding the ownership port
    // directly on the service, then removing it:
    // the owner registers over HTTP and every number
    // stays null/unavailable (collection port
    // unbound — no fake visitor, view or
    // conversion), an event is refused, a non-site
    // member cannot see the site, audit/stats answer
    // the owner with own tenant+site rows only.
    const analyticsDef = { siteId: "site-991",
      nameBn: "আমার দোকান", nameEn: "My Store" };
    let res = await owner.client.post(
      "/api/v1/platform/site-analytics/sites", analyticsDef);
    assert.equal(res.status, 503, JSON.stringify(res.json));
    assert.equal(res.error.code, "OWNERSHIP_UNKNOWN");
    const analyticsSvc = app.services.siteAnalytics991;
    analyticsSvc.siteOwnershipPort = async ({ actorId }) =>
      actorId === owner.id
        ? { verified: true, ownerId: actorId,
            verificationRef: `own:${actorId}` }
        : { verified: false };
    res = await owner.client.post(
      "/api/v1/platform/site-analytics/sites", analyticsDef);
    assert.equal(res.status, 201, JSON.stringify(res.json));
    assert.equal(res.data.data.myRole, "owner");
    assert.equal(res.data.data.dataStatus, "unavailable");
    analyticsSvc.siteOwnershipPort = null;
    res = await owner.client.get(
      "/api/v1/platform/site-analytics/sites/site-991/summary");
    assert.equal(res.status, 200, JSON.stringify(res.json));
    assert.equal(res.data.data.dataStatus, "unavailable");
    assert.equal(res.data.data.views, null);
    assert.equal(res.data.data.visitors, null);
    assert.equal(res.data.data.byLanguage, null);
    assert.equal(res.data.data.goals, null);
    assert.equal(res.data.portsBound.collectionPort, false);
    for (const p of ["pages", "goals", "export"]) {
      res = await owner.client.get(
        `/api/v1/platform/site-analytics/sites/site-991/${p}`);
      assert.equal(res.status, 200, `${p}: ${JSON.stringify(res.json)}`);
      assert.equal(res.data.data.dataStatus, "unavailable", p);
    }
    assert.equal(res.data.data.report, null);
    res = await owner.client.post(
      "/api/v1/platform/site-analytics/sites/site-991/consents",
      { visitorKey: "visitor-key-991-abcdef", ageBand: "adult" });
    assert.equal(res.status, 201, JSON.stringify(res.json));
    res = await owner.client.post(
      "/api/v1/platform/site-analytics/events",
      { siteId: "site-991", eventId: "evt-991",
        eventKind: "page_view", pageRef: "/",
        languageLabel: "bn", deviceLabel: "mobile",
        visitorKey: "visitor-key-991-abcdef" });
    assert.equal(res.status, 503, JSON.stringify(res.json));
    assert.equal(res.error.code, "COLLECTION_UNAVAILABLE");
    res = await member.client.get(
      "/api/v1/platform/site-analytics/sites/site-991/summary");
    assert.equal(res.status, 404, JSON.stringify(res.json));
    for (const p of ["audit", "stats"]) {
      res = await member.client.get(
        `/api/v1/platform/site-analytics/sites/site-991/${p}`);
      assert.equal(res.status, 404, `${p}: ${JSON.stringify(res.json)}`);
      res = await owner.client.get(
        `/api/v1/platform/site-analytics/sites/site-991/${p}`);
      assert.equal(res.status, 200, `${p}: ${JSON.stringify(res.json)}`);
    }
    assert.equal(res.data.data.customers, 0);
    assert.equal(res.data.data.revenue, 0);
    assert.equal(res.data.data.pilot, 0);

    // Site export: requesting refuses honestly
    // (SITE_DIRECTORY_UNBOUND, site port unbound).
    // Seeded by binding only the site directory port
    // directly on the service (collector/storage
    // stay unbound): the PHYSICAL-store site export
    // request is accepted and stays pending with
    // pendingReason port_unbound, process is blocked
    // port_unbound, download refuses not-ready with
    // no token or link minted, dating is excluded,
    // a readonly member can list but not request,
    // and audit/stats answer the owner own-tenant
    // only while the member is refused.
    res = await owner.client.post(
      "/api/v1/platform/site-export/sites/site-991/exports",
      { format: "json", clientRequestKey: "req-991" });
    assert.equal(res.status, 503, JSON.stringify(res.json));
    assert.equal(res.error.code, "SITE_DIRECTORY_UNBOUND");
    const exportSvc = app.services.siteExport996;
    const kinds = { "site-991": "physical_store",
      "site-991-hotel": "hotel", "site-991-dating": "dating" };
    exportSvc.sitePort = async ({ tenantId, siteId }) =>
      tenantId === tenant.id && kinds[siteId]
        ? { tenantId, siteId, siteKind: kinds[siteId],
            title: siteId }
        : null;
    res = await member.client.post(
      "/api/v1/platform/site-export/sites/site-991/exports",
      { format: "json", clientRequestKey: "req-991-member" });
    assert.equal(res.status, 403, JSON.stringify(res.json));
    res = await owner.client.post(
      "/api/v1/platform/site-export/sites/site-991/exports",
      { format: "json", clientRequestKey: "req-991" });
    assert.equal(res.status, 202, JSON.stringify(res.json));
    assert.equal(res.data.data.siteKind, "physical_store");
    assert.equal(res.data.data.status, "pending");
    assert.equal(res.data.data.pendingReason, "port_unbound");
    assert.equal(res.data.data.downloadAvailable, false);
    assert.equal(res.data.data.checksum, null);
    assert.equal(res.data.data.itemCount, null);
    assert.equal(res.data.portsBound.collectorPort, false);
    assert.equal(res.data.portsBound.storagePort, false);
    assert.equal(res.data.portsBound.physicalCommerceAllowed,
      true);
    const exportId = res.data.data.exportId;
    res = await owner.client.post(
      `/api/v1/platform/site-export/sites/site-991/exports/${exportId}/process`,
      {});
    assert.equal(res.status, 200, JSON.stringify(res.json));
    assert.equal(res.data.data.status, "pending");
    assert.equal(res.data.data.blocked, "port_unbound");
    res = await owner.client.get(
      `/api/v1/platform/site-export/sites/site-991/exports/${exportId}/download`);
    assert.equal(res.status, 409, JSON.stringify(res.json));
    assert.equal(res.error.code, "EXPORT_NOT_READY");
    assert.ok(!JSON.stringify(res.json).includes("downloadToken"));
    assert.ok(!JSON.stringify(res.json).includes("downloadUrl"));
    res = await owner.client.post(
      "/api/v1/platform/site-export/sites/site-991-dating/exports",
      { format: "json", clientRequestKey: "req-991-dating" });
    assert.equal(res.status, 403, JSON.stringify(res.json));
    assert.equal(res.error.code, "SITE_KIND_EXCLUDED");
    res = await member.client.get(
      "/api/v1/platform/site-export/sites/site-991/exports");
    assert.equal(res.status, 200, JSON.stringify(res.json));
    assert.equal(res.data.data.count, 1);
    for (const p of ["audit", "stats"]) {
      res = await member.client.get(
        `/api/v1/admin/platform/site-export/${p}`);
      assert.equal(res.status, 403, `${p}: ${JSON.stringify(res.json)}`);
      res = await owner.client.get(
        `/api/v1/admin/platform/site-export/${p}`);
      assert.equal(res.status, 200, `${p}: ${JSON.stringify(res.json)}`);
    }
    assert.equal(res.data.data.total, 1);
    assert.equal(res.data.data.customers, 0);
    assert.equal(res.data.data.revenue, 0);
    assert.equal(res.data.data.pilot, 0);
    exportSvc.sitePort = null;
  } finally { await app.close(); }
});
