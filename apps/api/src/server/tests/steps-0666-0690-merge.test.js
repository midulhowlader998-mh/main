/**
 * Steps 666-690 coordinator merge regression:
 * developer analytics, theme templates, plugin
 * templates, security scan, license verification — 76
 * operations mounted once under developer, membership
 * and child-safety age band/class re-read per request
 * (unknown age is never proven adult), staff grant
 * absent = denied (no tenant user is an analytics
 * reviewer, system actor, reviewer, security
 * reviewer/operator or super admin; event recording,
 * review/yank, appeal decisions, conflict work and
 * audit/stats all refuse tenant users), no audit sink
 * port exists in these modules (internal append-only
 * audit, auditChain false), and analytics source,
 * theme entitlement/materialization, plugin handler/
 * host-API, scanner and license verification ports
 * honestly unbound (sources unavailable with null
 * numbers and k>=5 suppression, paid theme entitlement
 * pending with live:false, invoke honest
 * HANDLER_UNBOUND, scan rules_only with no AV/CVE
 * claim and critical blocking publish, license
 * pending_verification with the gate closed). Exact
 * and parameter-pattern collisions against the live
 * surface and internally were counted zero, so no
 * family needed a prefix. Host seams seed only setup
 * state a staff grant would otherwise create (one
 * reviewed+published paid theme) — every assertion
 * runs over real HTTP through createWiredApp,
 * in-memory; live PostgreSQL migration/RLS is NOT
 * proven here. Customers 0, revenue 0, pilot 0.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { createWiredApp } from "../wiring.js";
import {
  DEVELOPER_ANALYTICS_ROUTE_PERMISSIONS,
  THEME_TEMPLATE_ROUTE_PERMISSIONS,
  PLUGIN_TEMPLATES_ROUTE_PERMISSIONS,
  SECURITY_SCAN_ROUTE_PERMISSIONS,
  LICENSE_VERIFICATION_ROUTE_PERMISSIONS,
} from "../wiring-steps-0666-0690.js";
import { ThemeTemplateService, ORIGINAL_STARTERS }
  from "../../modules/developer/theme-templates/index.js";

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
  ...Object.entries(DEVELOPER_ANALYTICS_ROUTE_PERMISSIONS),
  ...Object.entries(THEME_TEMPLATE_ROUTE_PERMISSIONS),
  ...Object.entries(PLUGIN_TEMPLATES_ROUTE_PERMISSIONS),
  ...Object.entries(SECURITY_SCAN_ROUTE_PERMISSIONS),
  ...Object.entries(LICENSE_VERIFICATION_ROUTE_PERMISSIONS),
].map(([key, permission]) => {
  const [method, path] = key.split(" ");
  return [method, path, permission];
});

test("666-690 routes mounted once with exact gates; anonymous refused", async () => {
  assert.equal(
    Object.keys(DEVELOPER_ANALYTICS_ROUTE_PERMISSIONS).length, 9);
  assert.equal(
    Object.keys(THEME_TEMPLATE_ROUTE_PERMISSIONS).length, 19);
  assert.equal(
    Object.keys(PLUGIN_TEMPLATES_ROUTE_PERMISSIONS).length, 21);
  assert.equal(
    Object.keys(SECURITY_SCAN_ROUTE_PERMISSIONS).length, 13);
  assert.equal(
    Object.keys(LICENSE_VERIFICATION_ROUTE_PERMISSIONS).length, 14);
  assert.equal(new Set(ALL.map(([m, p]) => `${m} ${p}`)).size, 76);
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
    assert.ok(summary.wired.includes("developer"), "developer");
    for (const phantom of ["developer-analytics", "theme-templates",
      "plugin-templates", "security-scan", "license-verification"])
      assert.ok(!summary.wired.includes(phantom), phantom);
    assert.deepEqual(summary.noEntry, []);
    assert.equal(summary.discovered, 49); // no new top-level module
    assert.equal(app.router.size, 3804); // +32 steps 991-1000, +86 steps 966-990, +115 steps 941-965, +120 steps 916-940, +106 steps 891-915, +94 steps 866-890, +98 steps 841-865, +96 steps 816-840, +93 steps 791-815, +69 steps 766-790, +86 steps 741-765, +93 steps 716-740, 2612 + 104 steps 691-715 (2536 + 76 steps 666-690)
    // No DELETE in this cycle: every removal is a state
    // change, nothing is hard-deleted.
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
    assert.deepEqual(app.services.developerAnalyticsWiring.portsBound,
      { usageSource: false, installSource: false,
        revenueSource: false, analyticsReviewer: false,
        system: false, superAdmin: false, staffGrant: false,
        internalAudit: true, auditChain: false });
    assert.deepEqual(app.services.themeTemplateWiring.portsBound,
      { entitlementVerifier: false, materializationPort: false,
        reviewer: false, superAdmin: false,
        internalAudit: true, auditChain: false });
    assert.deepEqual(app.services.pluginTemplatesWiring.portsBound,
      { handlers: false, hostApi: false, reviewer: false,
        securityOperator: false, superAdmin: false,
        internalAudit: true, auditChain: false });
    assert.deepEqual(app.services.securityScanWiring.portsBound,
      { scanner: false, scannerMode: "rules_only",
        antivirus: false, dependencyVulnerabilityCheck: false,
        securityReviewer: false, superAdmin: false,
        internalAudit: true, auditChain: false });
    assert.deepEqual(
      app.services.licenseVerificationWiring.portsBound,
      { verificationPort: false, reviewer: false,
        superAdmin: false,
        internalAudit: true, auditChain: false });
  } finally { await app.close(); }
});

test("666-690 chain: honest blocked ports, staff denied, member refused", async () => {
  // Host-seeded setup only: one paid theme a reviewer
  // approved and its developer published (the live
  // tenant user holds no reviewer grant, so this state
  // cannot be created over HTTP here). Every port
  // under test stays unbound.
  const theme = new ThemeTemplateService();
  const seedDev = { tenantId: "seed-tenant", actorId: "seed-dev",
    role: "theme_developer" };
  const paidManifest = { ...structuredClone(ORIGINAL_STARTERS[0]),
    slug: "paid-aurora", priceMinor: 49900, currency: "BDT" };
  theme.submitTemplate(seedDev, paidManifest);
  theme.reviewTemplate(
    { tenantId: "seed-tenant", actorId: "seed-reviewer",
      role: "reviewer" },
    "paid-aurora", "1.0.0", { decision: "approved" });
  theme.publishTemplate(seedDev, "paid-aurora", "1.0.0");

  const app = await createWiredApp(
    { loadModuleCode: false, rateLimit: false,
      themeTemplateDeps: { service: theme } });
  try {
    const { port } = await app.start(0);
    const base = `http://127.0.0.1:${port}`;
    const owner = await makeUser(base, "zeta666owner");
    const tenant = await makeTenant(owner, "zeta666school");
    const student = await makeUser(base, "zeta666student");
    await addMember(owner, tenant, student, "member");

    // Developer analytics: all three sources are
    // unavailable with null numbers (never zero) at
    // k=5, sync answers honest SOURCE_UNBOUND, event
    // recording is system-only, audit/stats refuse the
    // developer, and a member has no analytics role.
    let res = await owner.client.get(
      "/api/v1/developer/analytics/overview");
    assert.equal(res.status, 200, JSON.stringify(res.json));
    assert.equal(res.data.data.smallGroupK, 5);
    assert.equal(res.data.data.sources.length, 3);
    for (const source of res.data.data.sources) {
      assert.equal(source.state, "unavailable", source.source);
      assert.equal(source.sourceBound, false, source.source);
      assert.equal(source.eventCount, null, source.source);
      assert.equal(source.distinctSubjects, null, source.source);
      assert.equal(source.series, null, source.source);
    }
    assert.equal(res.data.portsBound.usageSource, false);
    assert.equal(res.data.portsBound.revenueSource, false);
    res = await owner.client.post(
      "/api/v1/developer/analytics/sync/usage", {});
    assert.equal(res.status, 503, JSON.stringify(res.json));
    assert.equal(res.error.code, "SOURCE_UNBOUND");
    res = await owner.client.post(
      "/api/v1/developer/analytics/sync/usage",
      { role: "system", total: 999 });
    assert.equal(res.status, 400, JSON.stringify(res.json));
    assert.equal(res.error.code, "FORBIDDEN_FIELD");
    res = await owner.client.post(
      "/api/v1/system/developer/analytics/events", {
        eventRef: "evt-1", developerActorId: owner.id,
        appSlug: "my-app", source: "usage", metric: "open",
        occurredOn: "2026-12-01", subjectRef: "subject-1",
      });
    assert.equal(res.status, 403, JSON.stringify(res.json));
    res = await owner.client.get(
      "/api/v1/admin/developer/analytics/audit");
    assert.equal(res.status, 403, JSON.stringify(res.json));
    res = await owner.client.get(
      "/api/v1/admin/developer/analytics/stats");
    assert.equal(res.status, 403, JSON.stringify(res.json));
    res = await student.client.get(
      "/api/v1/developer/analytics/overview");
    assert.equal(res.status, 403, JSON.stringify(res.json));

    // Theme templates: the paid published template
    // previews as entitlement pending with live false,
    // apply answers honest ENTITLEMENT_UNBOUND and the
    // assignment stays empty; a live submission cannot
    // be self-reviewed or published, audit/stats refuse
    // the developer, and a member has no template role.
    res = await owner.client.post(
      "/api/v1/developer/theme-templates/sites", {
        id: "site-1", siteType: "institution",
        platformVersion: "1.0.0", nameBn: "আমার প্রতিষ্ঠান",
        contentFingerprint: "content-fingerprint-1",
      });
    assert.equal(res.status, 201, JSON.stringify(res.json));
    res = await owner.client.post(
      "/api/v1/developer/theme-templates/sites/site-1/preview",
      { slug: "paid-aurora" });
    assert.equal(res.status, 201, JSON.stringify(res.json));
    assert.equal(res.data.data.entitlementState, "pending");
    assert.equal(res.data.data.live, false);
    assert.equal(res.data.portsBound.entitlementVerifier, false);
    assert.equal(res.data.portsBound.materializationPort, false);
    res = await owner.client.post(
      "/api/v1/developer/theme-templates/sites/site-1/apply",
      { slug: "paid-aurora" });
    assert.equal(res.status, 503, JSON.stringify(res.json));
    assert.equal(res.error.code, "ENTITLEMENT_UNBOUND");
    res = await owner.client.get(
      "/api/v1/developer/theme-templates/sites/site-1/assignment");
    assert.equal(res.status, 200, JSON.stringify(res.json));
    assert.equal(res.data.data.slug, null);
    assert.equal(res.data.data.live, false);
    res = await owner.client.post(
      "/api/v1/developer/theme-templates",
      structuredClone(ORIGINAL_STARTERS[1]));
    assert.equal(res.status, 201, JSON.stringify(res.json));
    assert.equal(res.data.data.slug, "starter-dokan");
    res = await owner.client.post(
      "/api/v1/developer/theme-templates/starter-dokan" +
      "/versions/1.0.0/review", { decision: "approved" });
    assert.equal(res.status, 403, JSON.stringify(res.json));
    res = await owner.client.post(
      "/api/v1/developer/theme-templates/starter-dokan" +
      "/versions/1.0.0/publish", {});
    assert.equal(res.status, 409, JSON.stringify(res.json));
    assert.equal(res.error.code, "INVALID_STATE");
    res = await owner.client.get(
      "/api/v1/developer/theme-templates/admin/audit");
    assert.equal(res.status, 403, JSON.stringify(res.json));
    res = await owner.client.get(
      "/api/v1/developer/theme-templates/admin/stats");
    assert.equal(res.status, 403, JSON.stringify(res.json));
    res = await student.client.get(
      "/api/v1/developer/theme-templates");
    assert.equal(res.status, 403, JSON.stringify(res.json));

    // Plugin templates: the six starters list with
    // handlers honestly unbound, a live draft cannot be
    // self-reviewed or published, a starter installs
    // with exact consent and invoke answers honest
    // HANDLER_UNBOUND (installation stays enabled, the
    // failed call is ledgered, failure count does not
    // move), writes/audit/stats refuse the developer,
    // and a member has no plugin role.
    res = await owner.client.get(
      "/api/v1/developer/plugin-templates/templates");
    assert.equal(res.status, 200, JSON.stringify(res.json));
    assert.equal(res.data.data.total, 6);
    assert.ok(res.data.data.templates.every((t) =>
      t.versions.every((v) => v.hooks.every(
        (h) => h.handlerBound === false))));
    assert.equal(res.data.portsBound.handlers, false);
    res = await owner.client.post(
      "/api/v1/developer/plugin-templates/templates", {
        slug: "my-notice-plugin", version: "1.0.0",
        titleBn: "আমার বিজ্ঞপ্তি প্লাগইন",
        titleEn: "My notice plugin", category: "notice",
        declaredCapabilities: ["content.read", "notify.send"],
        hooks: [{ hook: "notice.prepare",
          handler: "host.my_notice",
          requires: ["content.read", "notify.send"] }],
        configSchema: [{ key: "prefix", type: "string",
          required: false }],
        originalWorkAttestation: true,
        sourceDeclaration: "নিজের লেখা মৌলিক ছাঁচ, বাইরের নকল নয়।",
      });
    assert.equal(res.status, 201, JSON.stringify(res.json));
    res = await owner.client.post(
      "/api/v1/developer/plugin-templates/templates" +
      "/my-notice-plugin/versions/1.0.0/submit", {});
    assert.equal(res.status, 200, JSON.stringify(res.json));
    res = await owner.client.post(
      "/api/v1/developer/plugin-templates/templates" +
      "/my-notice-plugin/versions/1.0.0/review",
      { decision: "approved" });
    assert.equal(res.status, 403, JSON.stringify(res.json));
    res = await owner.client.post(
      "/api/v1/developer/plugin-templates/templates" +
      "/my-notice-plugin/versions/1.0.0/publish", {});
    assert.equal(res.status, 409, JSON.stringify(res.json));
    res = await owner.client.post(
      "/api/v1/developer/plugin-templates/installations", {
        templateSlug: "content-block-starter", siteId: "site-1",
        grantedCapabilities: ["content.read", "ui.block.render"],
        consent: true,
      });
    assert.equal(res.status, 201, JSON.stringify(res.json));
    assert.equal(res.data.data.state, "enabled");
    const installationId = res.data.data.id;
    res = await owner.client.post(
      `/api/v1/developer/plugin-templates/installations/` +
      `${installationId}/invoke`,
      { hook: "page.block.render", input: {} });
    assert.equal(res.status, 503, JSON.stringify(res.json));
    assert.equal(res.error.code, "HANDLER_UNBOUND");
    res = await owner.client.get(
      `/api/v1/developer/plugin-templates/installations/` +
      `${installationId}/invocations`);
    assert.equal(res.status, 200, JSON.stringify(res.json));
    assert.equal(res.data.data.total, 1);
    assert.equal(res.data.data.invocations[0].outcome, "failed");
    assert.equal(res.data.data.invocations[0].code,
      "HANDLER_UNBOUND");
    res = await owner.client.get(
      "/api/v1/developer/plugin-templates/installations");
    assert.equal(res.data.data.installations[0].state, "enabled");
    assert.equal(res.data.data.installations[0].failureCount, 0);
    res = await owner.client.post(
      "/api/v1/admin/developer/plugin-templates/writes",
      { enabled: false, reason: "নিজে বন্ধ করি" });
    assert.equal(res.status, 403, JSON.stringify(res.json));
    res = await owner.client.get(
      "/api/v1/admin/developer/plugin-templates/audit");
    assert.equal(res.status, 403, JSON.stringify(res.json));
    res = await owner.client.get(
      "/api/v1/admin/developer/plugin-templates/stats");
    assert.equal(res.status, 403, JSON.stringify(res.json));
    res = await student.client.get(
      "/api/v1/developer/plugin-templates/templates");
    assert.equal(res.status, 403, JSON.stringify(res.json));

    // Security scan: a clean package passes rules-only
    // with no AV/CVE claim and the gate open; a secret
    // plus a dangerous field is critical, blocked, the
    // gate closed and the secret value never returned;
    // an appeal can be filed but its decision and
    // audit/stats refuse the developer, and a member
    // cannot scan.
    const cleanScan = {
      submissionId: "sub-clean", kind: "plugin",
      version: "1.0.0",
      manifest: { name: "আমার প্লাগইন", license: "MIT",
        permissions: [{ capability: "content.read",
          purposeBn: "লেখা পড়তে" }],
        dependencies: [{ name: "left-pad", version: "1.3.0" }] },
      files: [{ path: "index.js",
        content: "import pad from 'left-pad';\n" +
          "export const x = pad('হ্যালো', 5);\n" }],
    };
    res = await owner.client.post(
      "/api/v1/developer/security/scans", cleanScan);
    assert.equal(res.status, 201, JSON.stringify(res.json));
    assert.equal(res.data.data.verdict, "passed");
    assert.equal(res.data.data.scannerBound, false);
    assert.equal(res.data.data.scannerMode, "rules_only");
    assert.equal(res.data.data.publishGate.canPublish, true);
    assert.equal(res.data.portsBound.scanner, false);
    assert.equal(res.data.portsBound.antivirus, false);
    assert.equal(
      res.data.portsBound.dependencyVulnerabilityCheck, false);
    const fakeSecret = "sk-" + "a".repeat(24);
    res = await owner.client.post(
      "/api/v1/developer/security/scans", {
        submissionId: "sub-critical", kind: "plugin",
        version: "1.0.0",
        manifest: { name: "x", disableSandbox: true },
        files: [{ path: "config.js",
          content: `export const key = "${fakeSecret}";` }],
      });
    assert.equal(res.status, 201, JSON.stringify(res.json));
    assert.equal(res.data.data.verdict, "blocked");
    assert.ok(res.data.data.findingCounts.critical >= 1);
    assert.equal(res.data.data.publishGate.canPublish, false);
    assert.ok(!JSON.stringify(res.json).includes(fakeSecret));
    const blockedScanId = res.data.data.scanId;
    res = await owner.client.get(
      "/api/v1/developer/security/submissions/" +
      "sub-critical/publish-gate");
    assert.equal(res.status, 200, JSON.stringify(res.json));
    assert.equal(res.data.data.canPublish, false);
    res = await owner.client.post(
      `/api/v1/developer/security/scans/${blockedScanId}/appeal`,
      { note: "ভুল ধরেছে মনে হয়" });
    assert.equal(res.status, 201, JSON.stringify(res.json));
    assert.equal(res.data.data.status, "pending");
    const appealId = res.data.data.appealId;
    res = await owner.client.post(
      `/api/v1/admin/developer/security/appeals/${appealId}/decide`,
      { outcome: "overturned", note: "নিজে উল্টাই" });
    assert.equal(res.status, 403, JSON.stringify(res.json));
    res = await owner.client.get(
      "/api/v1/admin/developer/security/audit");
    assert.equal(res.status, 403, JSON.stringify(res.json));
    res = await owner.client.get(
      "/api/v1/admin/developer/security/stats");
    assert.equal(res.status, 403, JSON.stringify(res.json));
    res = await student.client.post(
      "/api/v1/developer/security/scans", cleanScan);
    assert.equal(res.status, 403, JSON.stringify(res.json));

    // License verification: a declaration is created
    // pending (never verified), verify answers honest
    // VERIFICATION_PORT_UNBOUND and it stays pending,
    // the publish gate stays closed, conflict work and
    // audit/stats refuse the developer, and a member
    // has no license role.
    res = await owner.client.post(
      "/api/v1/developer/license-verification/declarations", {
        declarationId: "theme-license",
        declarationType: "licensed", subjectKind: "theme",
        subjectId: "aurora-theme", subjectVersion: "1.0.0",
        scope: ["publish", "sell"],
        evidence: [{ kind: "license_document",
          ref: "vault:ev-license-1", sha256: "a".repeat(64) }],
        attestation: true, licensorName: "Aurora Studio",
        licenseName: "Extended License",
      });
    assert.equal(res.status, 201, JSON.stringify(res.json));
    assert.equal(res.data.data.state, "pending_verification");
    assert.equal(res.data.data.verified, false);
    assert.equal(res.data.data.verificationPortBound, false);
    assert.equal(res.data.portsBound.verificationPort, false);
    res = await owner.client.post(
      "/api/v1/developer/license-verification/declarations" +
      "/theme-license/verify", {});
    assert.equal(res.status, 503, JSON.stringify(res.json));
    assert.equal(res.error.code, "VERIFICATION_PORT_UNBOUND");
    res = await owner.client.get(
      "/api/v1/developer/license-verification/declarations" +
      "/theme-license/status");
    assert.equal(res.status, 200, JSON.stringify(res.json));
    assert.equal(res.data.data.verified, false);
    assert.equal(res.data.data.blockedReason,
      "pending_verification");
    res = await owner.client.post(
      "/api/v1/developer/license-verification/publish-gate", {
        subjectKind: "theme", subjectId: "aurora-theme",
        subjectVersion: "1.0.0", use: "publish",
      });
    assert.equal(res.status, 200, JSON.stringify(res.json));
    assert.equal(res.data.data.allowed, false);
    assert.equal(res.data.data.reason, "pending_verification");
    res = await owner.client.get(
      "/api/v1/reviewer/license-verification/conflicts");
    assert.equal(res.status, 403, JSON.stringify(res.json));
    res = await owner.client.get(
      "/api/v1/admin/developer/license-verification/audit");
    assert.equal(res.status, 403, JSON.stringify(res.json));
    res = await owner.client.get(
      "/api/v1/admin/developer/license-verification/stats");
    assert.equal(res.status, 403, JSON.stringify(res.json));
    res = await student.client.get(
      "/api/v1/developer/license-verification/declarations");
    assert.equal(res.status, 403, JSON.stringify(res.json));
  } finally { await app.close(); }
});
