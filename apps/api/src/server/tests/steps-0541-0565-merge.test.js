/**
 * Steps 541-565 coordinator merge regression: podcast,
 * online event, theme structure, plugin sandbox, SDK —
 * 97 operations mounted once under creator/booking/
 * developer, membership and child-safety age band
 * re-read per request (unknown age is never proven
 * adult, so podcast/event creation stays closed without
 * an age proof), staff grant absent = denied (no tenant
 * user is a platform admin, content manager, reviewer,
 * security operator, docs maintainer or super admin;
 * submitted themes/plugins never self-publish), no
 * audit sink port exists in these modules (internal
 * append-only audit, auditChain false), and file/
 * stream/entitlement/payment/refund/handler/site/
 * content ports honestly unbound (honest 503 /
 * HANDLER_UNBOUND / PORT_UNBOUND, counted-empty lists —
 * never fake upload, playback, confirmation,
 * entitlement or invocation). No route collided with a
 * live surface (exact and parameter-pattern overlap
 * counted zero), so spec paths are kept under /api/v1.
 * Real HTTP over createWiredApp, in-memory; live
 * PostgreSQL migration/RLS is NOT proven here. Customers
 * 0, revenue 0, pilot 0.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { createWiredApp } from "../wiring.js";
import {
  PODCAST_ROUTE_PERMISSIONS,
  ONLINE_EVENT_ROUTE_PERMISSIONS,
  THEME_STRUCTURE_ROUTE_PERMISSIONS,
  PLUGIN_SANDBOX_ROUTE_PERMISSIONS,
  SDK_ROUTE_PERMISSIONS,
} from "../wiring-steps-0541-0565.js";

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
  patch(p, b = {}, o) { return this.req("PATCH", p, { body: b, ...o }); }
  delete(p, o) { return this.req("DELETE", p, o); }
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
  ...Object.entries(PODCAST_ROUTE_PERMISSIONS),
  ...Object.entries(ONLINE_EVENT_ROUTE_PERMISSIONS),
  ...Object.entries(THEME_STRUCTURE_ROUTE_PERMISSIONS),
  ...Object.entries(PLUGIN_SANDBOX_ROUTE_PERMISSIONS),
  ...Object.entries(SDK_ROUTE_PERMISSIONS),
].map(([key, permission]) => {
  const [method, path] = key.split(" ");
  return [method, path, permission];
});

test("541-565 routes mounted once with exact gates; anonymous refused", async () => {
  assert.equal(Object.keys(PODCAST_ROUTE_PERMISSIONS).length, 22);
  assert.equal(
    Object.keys(ONLINE_EVENT_ROUTE_PERMISSIONS).length, 25);
  assert.equal(
    Object.keys(THEME_STRUCTURE_ROUTE_PERMISSIONS).length, 19);
  assert.equal(
    Object.keys(PLUGIN_SANDBOX_ROUTE_PERMISSIONS).length, 15);
  assert.equal(Object.keys(SDK_ROUTE_PERMISSIONS).length, 16);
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
    for (const name of ["creator", "booking", "developer"])
      assert.ok(summary.wired.includes(name), name);
    for (const phantom of ["podcast", "online-event",
      "theme-structure", "plugin-sandbox", "sdk"])
      assert.ok(!summary.wired.includes(phantom), phantom);
    assert.deepEqual(summary.noEntry, []);
    assert.equal(summary.discovered, 49); // no new top-level module
    assert.equal(app.router.size, 3804); // +32 steps 991-1000, +86 steps 966-990, +115 steps 941-965, +120 steps 916-940, +106 steps 891-915, +94 steps 866-890, +98 steps 841-865, +96 steps 816-840, +93 steps 791-815, +69 steps 766-790, +86 steps 741-765, +93 steps 716-740, +104 steps 691-715, +76 steps 666-690, +93 steps 641-665, +69 steps 616-640, +81 steps 591-615, +90 steps 566-590, 2106 + 97
    assert.deepEqual(ALL.filter(([m]) => m === "DELETE"), []);

    const { port } = await app.start(0);
    const base = `http://127.0.0.1:${port}`;
    const anon = new Client(base);
    for (const [method, path] of ALL) {
      const concrete = path.replace(/:[A-Za-z]+/g, "x");
      const res = await anon.req(method, concrete,
        { body: method === "GET" ? undefined : {} });
      assert.equal(res.status, 401, `${method} ${path}: ${res.status}`);
    }
    assert.deepEqual(app.services.podcastWiring.portsBound,
      { filePort: false, streamPort: false,
        entitlementPort: false, platformAdmin: false,
        contentManager: false, internalAudit: true,
        auditChain: false });
    assert.deepEqual(app.services.onlineEventWiring.portsBound,
      { paymentPort: false, refundPort: false,
        platformAdmin: false, internalAudit: true,
        auditChain: false });
    assert.deepEqual(app.services.themeStructureWiring.portsBound,
      { entitlementVerifier: false, reviewerGrant: false,
        superAdmin: false, internalAudit: true,
        auditChain: false });
    assert.deepEqual(app.services.pluginSandboxWiring.portsBound,
      { handlers: false, hostApi: false,
        reviewerGrant: false, securityOperator: false,
        superAdmin: false, internalAudit: true,
        auditChain: false });
    assert.deepEqual(app.services.sdkWiring.portsBound,
      { siteInfoProvider: false, contentReader: false,
        capabilityHandlers: false, docsMaintainer: false,
        reviewerGrant: false, superAdmin: false,
        internalAudit: true, auditChain: false });
  } finally { await app.close(); }
});

test("541-565 chain: honest blocked ports, staff denied, unknown age not adult", async () => {
  const app = await createWiredApp(
    { loadModuleCode: false, rateLimit: false });
  try {
    const { port } = await app.start(0);
    const base = `http://127.0.0.1:${port}`;
    const owner = await makeUser(base, "zeta541owner");
    const tenant = await makeTenant(owner, "zeta541school");
    const student = await makeUser(base, "zeta541student");
    await addMember(owner, tenant, student, "member");

    // Podcast: counted-empty list, body age claims are
    // rejected loudly, and creation stays closed while
    // no age proof exists (unknown is not adult); audit
    // is the tenant institution admin's, not a member's.
    let res = await owner.client.get("/api/v1/podcasts/shows");
    assert.equal(res.status, 200, JSON.stringify(res.json));
    assert.equal(res.data.data.total, 0);
    assert.equal(res.data.portsBound.filePort, false);
    const show = { slug: "biggan-kotha-541", titleBn: "বিজ্ঞান কথা",
      titleEn: "Science Talk", category: "education",
      audience: "all_ages" };
    res = await owner.client.post("/api/v1/podcasts/shows",
      { ...show, ageBand: "adult" });
    assert.equal(res.status, 400, JSON.stringify(res.json));
    assert.equal(res.error.code, "FORBIDDEN_FIELD");
    res = await owner.client.post("/api/v1/podcasts/shows", show);
    assert.equal(res.status, 403, JSON.stringify(res.json));
    assert.equal(res.error.code, "CHILD_SAFETY");
    res = await owner.client.get("/api/v1/admin/podcasts/stats");
    assert.equal(res.status, 200, JSON.stringify(res.json));
    res = await student.client.get("/api/v1/admin/podcasts/audit");
    assert.equal(res.status, 403, JSON.stringify(res.json));

    // Online event: counted-empty list, body age claims
    // rejected, organizer creation closed without an age
    // proof, stats are the institution admin's only.
    res = await owner.client.get("/api/v1/online-events");
    assert.equal(res.status, 200, JSON.stringify(res.json));
    assert.equal(res.data.data.total, 0);
    assert.equal(res.data.portsBound.paymentPort, false);
    const event = { kind: "webinar", titleBn: "গণিত ওয়েবিনার",
      titleEn: "Maths Webinar 541", publish: true,
      sessions: [{ id: "s1", startsAt: "2027-01-06T09:00:00Z",
        endsAt: "2027-01-06T10:00:00Z" }],
      capacity: 2, priceMinor: 0, currency: "BDT" };
    res = await owner.client.post("/api/v1/online-events",
      { ...event, ageBand: "adult" });
    assert.equal(res.status, 400, JSON.stringify(res.json));
    assert.equal(res.error.code, "FORBIDDEN_FIELD");
    res = await owner.client.post("/api/v1/online-events", event);
    assert.equal(res.status, 403, JSON.stringify(res.json));
    assert.equal(res.error.code, "CHILD_SAFETY");
    res = await owner.client.get("/api/v1/admin/online-events/stats");
    assert.equal(res.status, 200, JSON.stringify(res.json));
    res = await student.client.get(
      "/api/v1/admin/online-events/stats");
    assert.equal(res.status, 403, JSON.stringify(res.json));

    // Theme structure: owner registers a site and submits
    // a theme (pending review), cannot review it (no
    // reviewer grant), cannot apply it unpublished, and
    // the site stays on its default theme; a member has
    // no developer-module role; audit refuses the owner.
    res = await owner.client.post("/api/v1/sites", {
      id: "site-541", siteType: "institution",
      platformVersion: "2.0.0", nameBn: "উদাহরণ বিদ্যালয়",
      nameEn: "Example School", contentFingerprint: "content-541",
    });
    assert.equal(res.status, 201, JSON.stringify(res.json));
    res = await owner.client.post("/api/v1/developer/themes", {
      slug: "sobuj-campus-541", nameBn: "সবুজ ক্যাম্পাস",
      nameEn: "Green Campus", version: "1.0.0",
      visibility: "public", originalWorkAttestation: true,
      sourceDeclaration:
        "নিজের হাতে নতুন করে বিন্যাস ও উপাদান সাজিয়ে তৈরি করা হয়েছে।",
      license: "proprietary", minPlatformVersion: "1.0.0",
      maxPlatformVersion: "3.0.0",
      supportedSiteTypes: ["institution", "course"],
      layouts: [{ id: "home",
        regions: ["header", "hero", "main", "footer"] }],
      components: [{ id: "topbar", type: "header", region: "header" }],
      templates: [{ id: "front", layoutId: "home" }],
      tokens: { "--color-primary": "#14532d" },
      settingsSchema: [{ key: "accent", type: "color",
        default: "#14532d" }],
      screenshotAltBn: "সবুজ শিরোনামসহ প্রতিষ্ঠানের প্রথম পৃষ্ঠা",
      screenshotAltEn: "Institution front page with a green header",
    });
    assert.equal(res.status, 201, JSON.stringify(res.json));
    assert.equal(res.data.data.currentPublished, null);
    assert.equal(res.data.portsBound.reviewerGrant, false);
    res = await owner.client.post(
      "/api/v1/developer/themes/sobuj-campus-541/versions/" +
      "1.0.0/review", { decision: "approved" });
    assert.equal(res.status, 403, JSON.stringify(res.json));
    res = await owner.client.post(
      "/api/v1/sites/site-541/theme/apply",
      { slug: "sobuj-campus-541" });
    assert.equal(res.status, 409, JSON.stringify(res.json));
    assert.equal(res.error.code, "NOT_PUBLISHED");
    res = await owner.client.get("/api/v1/sites/site-541/theme");
    assert.equal(res.status, 200, JSON.stringify(res.json));
    res = await student.client.get("/api/v1/themes");
    assert.equal(res.status, 403, JSON.stringify(res.json));
    res = await owner.client.get("/api/v1/admin/themes/audit");
    assert.equal(res.status, 403, JSON.stringify(res.json));

    // Plugin sandbox: owner submits (pending review),
    // cannot review it, cannot enable it unreviewed, and
    // lists only their own; a member is refused; admin
    // stats refuse the owner.
    res = await owner.client.post("/api/v1/developer/plugins", {
      slug: "hello-block-541", version: "1.0.0",
      titleBn: "হ্যালো ব্লক", titleEn: "Hello block",
      declaredCapabilities: ["ui.block.render", "storage.kv"],
      hooks: [{ hook: "page.render", handler: "hello.render",
        requires: ["ui.block.render", "storage.kv"] }],
    });
    assert.equal(res.status, 201, JSON.stringify(res.json));
    assert.equal(res.data.data.state, "pending_review");
    assert.equal(res.data.portsBound.handlers, false);
    res = await owner.client.post(
      "/api/v1/developer/plugins/hello-block-541/review",
      { decision: "approve" });
    assert.equal(res.status, 403, JSON.stringify(res.json));
    res = await owner.client.post(
      "/api/v1/sites/site-541/plugins/hello-block-541/enable",
      { grantedCapabilities: ["ui.block.render"] });
    assert.equal(res.status, 409, JSON.stringify(res.json));
    assert.equal(res.error.code, "NOT_REVIEWED");
    res = await owner.client.get("/api/v1/developer/plugins");
    assert.equal(res.status, 200, JSON.stringify(res.json));
    assert.equal(res.data.data.total, 1);
    res = await student.client.get("/api/v1/developer/plugins");
    assert.equal(res.status, 403, JSON.stringify(res.json));
    res = await owner.client.get("/api/v1/admin/plugin-sandbox/stats");
    assert.equal(res.status, 403, JSON.stringify(res.json));

    // SDK: owner creates a key (raw shown once, never in
    // the list), whoami verifies it, site/content stay
    // honest PORT_UNBOUND, release drafting and audit
    // refuse the developer (no docs/reviewer grant), and
    // a member cannot create keys.
    res = await owner.client.post("/api/v1/developer/sdk/keys", {
      name: "আমার অ্যাপ",
      scopes: ["identity.read", "site.read", "content.read"],
    });
    assert.equal(res.status, 201, JSON.stringify(res.json));
    const rawKey = res.data.data.rawKey;
    assert.ok(rawKey.startsWith("main_sdk_"));
    assert.equal(res.data.portsBound.siteInfoProvider, false);
    res = await owner.client.get("/api/v1/developer/sdk/keys");
    assert.equal(res.status, 200, JSON.stringify(res.json));
    assert.equal(res.data.data.total, 1);
    assert.ok(!JSON.stringify(res.json).includes(rawKey));
    res = await owner.client.get("/api/v1/developer/sdk/whoami",
      { headers: { authorization: `Bearer ${rawKey}` } });
    assert.equal(res.status, 200, JSON.stringify(res.json));
    res = await owner.client.get("/api/v1/developer/sdk/site",
      { headers: { authorization: `Bearer ${rawKey}` } });
    assert.equal(res.status, 503, JSON.stringify(res.json));
    assert.equal(res.error.code, "PORT_UNBOUND");
    res = await owner.client.get(
      "/api/v1/developer/sdk/content/c1",
      { headers: { authorization: `Bearer ${rawKey}` } });
    assert.equal(res.status, 503, JSON.stringify(res.json));
    assert.equal(res.error.code, "PORT_UNBOUND");
    res = await owner.client.post("/api/v1/developer/sdk/releases",
      { version: "1.1.0" });
    assert.equal(res.status, 403, JSON.stringify(res.json));
    res = await owner.client.get("/api/v1/admin/developer/sdk/audit");
    assert.equal(res.status, 403, JSON.stringify(res.json));
    res = await student.client.post("/api/v1/developer/sdk/keys", {
      name: "x", scopes: ["identity.read"],
    });
    assert.equal(res.status, 403, JSON.stringify(res.json));
  } finally { await app.close(); }
});
