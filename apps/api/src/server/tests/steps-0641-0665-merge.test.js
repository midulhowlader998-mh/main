/**
 * Steps 641-665 coordinator merge regression: prompt
 * safety, AI assistant, automation market, SSO
 * provider, hosting structure — 93 operations mounted
 * once under developer/identity, membership and
 * child-safety age band/class re-read per request
 * (prompt/assistant/SSO adult/minor/unknown, automation
 * child/teen/adult/unknown; unknown age is never
 * proven adult, so contact info stays blocked,
 * adult-only assistants stay closed, the market shows
 * everyone-rated templates only, and SSO client
 * registration and email/offline_access scopes stay
 * closed), staff grant absent = denied (no tenant user
 * is a safety reviewer, market manager, security
 * operator, hosting reviewer or super admin; policy
 * writes, appeal decisions, automation sync/withdraw/
 * report work and audit/stats all refuse tenant
 * users), no audit sink port exists in these modules
 * (internal append-only audit, auditChain false), and
 * classifier, AI provider/executor, automation
 * entitlement/install/runtime/verifier, SSO signer/
 * profile and hosting domain/SSL ports honestly
 * unbound (guard rules_only, assistant honest 503
 * PROVIDER_UNBOUND and approved actions pending
 * execution, paid entitlement pending and install/run
 * honest 503, idToken honestly null with opaque tokens
 * and sub-only userinfo, domain pending_verification
 * and SSL pending with live:false). Exact and
 * parameter-pattern collisions against the live
 * surface and internally were counted zero, so no
 * family needed a prefix; SSO /oauth and /.well-known
 * spec paths mount under /api/v1. Host seams seed only
 * setup state a staff grant would otherwise create (an
 * automation listing/install and an SSO client, and a
 * stub AI provider in a second app to reach the
 * approval path) — every assertion runs over real HTTP
 * through createWiredApp, in-memory; live PostgreSQL
 * migration/RLS is NOT proven here.
 * Customers 0, revenue 0, pilot 0.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createWiredApp } from "../wiring.js";
import {
  PROMPT_SAFETY_ROUTE_PERMISSIONS,
  AI_ASSISTANT_ROUTE_PERMISSIONS,
  AUTOMATION_MARKET_ROUTE_PERMISSIONS,
  SSO_PROVIDER_ROUTE_PERMISSIONS,
  HOSTING_STRUCTURE_ROUTE_PERMISSIONS,
} from "../wiring-steps-0641-0665.js";
import { AutomationMarketService }
  from "../../modules/developer/automation-market/index.js";
import { SsoProviderService }
  from "../../modules/identity/sso-provider/index.js";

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
  put(p, b = {}, o) { return this.req("PUT", p, { body: b, ...o }); }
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
  ...Object.entries(PROMPT_SAFETY_ROUTE_PERMISSIONS),
  ...Object.entries(AI_ASSISTANT_ROUTE_PERMISSIONS),
  ...Object.entries(AUTOMATION_MARKET_ROUTE_PERMISSIONS),
  ...Object.entries(SSO_PROVIDER_ROUTE_PERMISSIONS),
  ...Object.entries(HOSTING_STRUCTURE_ROUTE_PERMISSIONS),
].map(([key, permission]) => {
  const [method, path] = key.split(" ");
  return [method, path, permission];
});

test("641-665 routes mounted once with exact gates; anonymous refused", async () => {
  assert.equal(Object.keys(PROMPT_SAFETY_ROUTE_PERMISSIONS).length, 11);
  assert.equal(Object.keys(AI_ASSISTANT_ROUTE_PERMISSIONS).length, 18);
  assert.equal(
    Object.keys(AUTOMATION_MARKET_ROUTE_PERMISSIONS).length, 25);
  assert.equal(Object.keys(SSO_PROVIDER_ROUTE_PERMISSIONS).length, 19);
  assert.equal(
    Object.keys(HOSTING_STRUCTURE_ROUTE_PERMISSIONS).length, 20);
  // SSO spec paths translate under /api/v1 like every
  // other spec path; no collision needed a prefix.
  assert.ok("GET /api/v1/oauth/authorize"
    in SSO_PROVIDER_ROUTE_PERMISSIONS);
  assert.ok("POST /api/v1/oauth/token"
    in SSO_PROVIDER_ROUTE_PERMISSIONS);
  assert.ok("GET /api/v1/.well-known/openid-configuration"
    in SSO_PROVIDER_ROUTE_PERMISSIONS);
  assert.equal(new Set(ALL.map(([m, p]) => `${m} ${p}`)).size, 93);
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
    assert.ok(summary.wired.includes("identity"), "identity");
    for (const phantom of ["prompt-safety", "ai-assistant",
      "automation-market", "sso-provider", "hosting-structure"])
      assert.ok(!summary.wired.includes(phantom), phantom);
    assert.deepEqual(summary.noEntry, []);
    assert.equal(summary.discovered, 49); // no new top-level module
    assert.equal(app.router.size, 3804); // +32 steps 991-1000, +86 steps 966-990, +115 steps 941-965, +120 steps 916-940, +106 steps 891-915, +94 steps 866-890, +98 steps 841-865, +96 steps 816-840, +93 steps 791-815, +69 steps 766-790, +86 steps 741-765, +93 steps 716-740, 2612 + 104 steps 691-715 (2536 + 76 steps 666-690) steps 666-690 (2443 + 93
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
    assert.deepEqual(app.services.promptSafetyWiring.portsBound,
      { classifier: false, safetyReviewer: false,
        superAdmin: false, staffGrant: false,
        internalAudit: true, auditChain: false });
    assert.deepEqual(app.services.aiAssistantWiring.portsBound,
      { provider: false, toolExecutor: false,
        safetyReviewer: false, superAdmin: false,
        internalAudit: true, auditChain: false });
    assert.deepEqual(app.services.automationMarketWiring.portsBound,
      { entitlementChecker: false, installPort: false,
        runtimePort: false, installVerifier: false,
        marketManager: false, superAdmin: false,
        internalAudit: true, auditChain: false });
    assert.deepEqual(app.services.ssoProviderWiring.portsBound,
      { tokenSigner: false, profileResolver: false,
        securityOperator: false, superAdmin: false,
        staffGrant: false,
        internalAudit: true, auditChain: false });
    assert.deepEqual(app.services.hostingStructureWiring.portsBound,
      { domainVerificationPort: false, sslPort: false,
        reviewer: false, superAdmin: false,
        internalAudit: true, auditChain: false });
  } finally { await app.close(); }
});

test("641-665 chain: honest blocked ports, staff denied, unknown age restricted", async () => {
  // Host-seeded setup only: automation listings a market
  // manager would sync (plus one install made while an
  // install port was bound, then unbound) and an SSO
  // service whose client is registered once the live
  // tenant exists. Every port under test stays unbound.
  const automation = new AutomationMarketService({
    installPort: async () => ({ installed: true }) });
  const manager = { tenantId: "seed-tenant", actorId: "mgr-seed",
    role: "market_manager", ageBand: "adult" };
  const template = (over = {}) => ({
    slug: "morning-reminder", titleBn: "সকালের মনে করানো",
    titleEn: "Morning Reminder",
    summaryBn: "প্রতিদিন সকালে বিজ্ঞপ্তি",
    summaryEn: "A notification every morning",
    categories: ["productivity"], tags: ["reminder"],
    visibility: "public", reviewState: "approved",
    publishState: "published", approvalRef: "review-seed-1",
    version: "1.0.0", ageRating: "everyone",
    trigger: { type: "schedule.daily",
      params: { timeOfDay: "morning" } },
    steps: [{ id: "notify", action: "notification.send",
      params: { messageKey: "good-morning" } }],
    price: { type: "free" },
    developer: { slug: "seed-dev", displayName: "Seed",
      actorId: "dev-seed" },
    ...over });
  automation.syncListing(manager, template());
  automation.syncListing(manager, template({
    slug: "paid-reminder", titleEn: "Paid Reminder",
    approvalRef: "review-seed-2",
    price: { type: "paid", amountMinor: 49900, currency: "BDT" } }));
  automation.syncListing(manager, template({
    slug: "evening-reminder", titleEn: "Evening Reminder",
    approvalRef: "review-seed-3" }));
  automation.syncListing(manager, template({
    slug: "adult-reminder", titleEn: "Adult Reminder",
    approvalRef: "review-seed-4", ageRating: "adult" }));
  const sso = new SsoProviderService(
    { issuer: "https://identity.example.com" });
  const app = await createWiredApp(
    { loadModuleCode: false, rateLimit: false,
      automationMarketDeps: { service: automation },
      ssoProviderDeps: { service: sso } });
  try {
    const { port } = await app.start(0);
    const base = `http://127.0.0.1:${port}`;
    const owner = await makeUser(base, "zeta641owner");
    const tenant = await makeTenant(owner, "zeta641school");
    const student = await makeUser(base, "zeta641student");
    await addMember(owner, tenant, student, "member");

    // Prompt safety: body role claim rejected, a normal
    // prompt is allowed rules-only with the classifier
    // honestly unbound, contact info is blocked because
    // the child-safety store has no proven age (unknown
    // is never adult), an appeal can be filed but its
    // decision and policy writes and audit/stats refuse
    // the developer, and a member has no safety role.
    let res = await owner.client.post(
      "/api/v1/developer/ai/safety/check",
      { text: "হ্যালো", role: "safety_reviewer" });
    assert.equal(res.status, 400, JSON.stringify(res.json));
    assert.equal(res.error.code, "FORBIDDEN_FIELD");
    res = await owner.client.post(
      "/api/v1/developer/ai/safety/check",
      { text: "বাংলাদেশের রাজধানী কী?", task: "education" });
    assert.equal(res.status, 200, JSON.stringify(res.json));
    assert.equal(res.data.data.decision, "allow");
    assert.equal(res.data.data.classifierBound, false);
    assert.equal(res.data.data.classifierMode, "rules_only");
    assert.equal(res.data.data.ageBand, "unknown");
    assert.equal(res.data.portsBound.classifier, false);
    res = await owner.client.post(
      "/api/v1/developer/ai/safety/check",
      { text: "আমার ইমেইল test@example.com, ফোন 01700000000" });
    assert.equal(res.status, 200, JSON.stringify(res.json));
    assert.equal(res.data.data.decision, "block");
    assert.ok(res.data.data.flags.includes("contact_info_minor"));
    assert.equal(res.data.data.redactedText, null);
    const blockedId = res.data.data.eventId;
    assert.ok(!JSON.stringify(res.json).includes("test@example.com"));
    res = await owner.client.get(
      "/api/v1/developer/ai/safety/events");
    assert.equal(res.data.data.total, 2);
    assert.equal(res.data.data.classifierMode, "rules_only");
    res = await owner.client.post(
      `/api/v1/developer/ai/safety/events/${blockedId}/appeal`,
      { note: "এটা আমার নিজের তথ্য" });
    assert.equal(res.status, 201, JSON.stringify(res.json));
    assert.equal(res.data.data.status, "pending");
    const appealId = res.data.data.appealId;
    res = await owner.client.post(
      `/api/v1/admin/developer/ai/safety/appeals/${appealId}/decide`,
      { outcome: "overturned" });
    assert.equal(res.status, 403, JSON.stringify(res.json));
    res = await owner.client.get(
      "/api/v1/developer/ai/safety/policy");
    assert.equal(res.status, 200, JSON.stringify(res.json));
    assert.equal(res.data.data.classifierMode, "rules_only");
    res = await owner.client.put(
      "/api/v1/developer/ai/safety/policy",
      { ambiguousAction: "block" });
    assert.equal(res.status, 403, JSON.stringify(res.json));
    res = await owner.client.get(
      "/api/v1/admin/developer/ai/safety/audit");
    assert.equal(res.status, 403, JSON.stringify(res.json));
    res = await owner.client.get(
      "/api/v1/admin/developer/ai/safety/stats");
    assert.equal(res.status, 403, JSON.stringify(res.json));
    res = await student.client.post(
      "/api/v1/developer/ai/safety/check", { text: "হ্যালো" });
    assert.equal(res.status, 403, JSON.stringify(res.json));

    // AI assistant: definition and session work, an
    // adult-only assistant stays closed and memory stays
    // suppressed at unknown age, ask answers honest
    // PROVIDER_UNBOUND with no canned answer, and
    // audit/stats refuse the developer.
    res = await owner.client.post(
      "/api/v1/developer/ai-assistant/assistants", {
        name: "সহায়ক", instructions: "সহজ বাংলায় উত্তর দাও",
        tools: [{ name: "create_task" }],
      });
    assert.equal(res.status, 201, JSON.stringify(res.json));
    const assistantId = res.data.data.assistantId;
    assert.equal(res.data.portsBound.provider, false);
    assert.equal(res.data.portsBound.toolExecutor, false);
    res = await owner.client.post(
      `/api/v1/developer/ai-assistant/assistants/${assistantId}/activate`,
      {});
    assert.equal(res.status, 200, JSON.stringify(res.json));
    assert.equal(res.data.data.status, "active");
    res = await owner.client.post(
      "/api/v1/developer/ai-assistant/sessions",
      { assistantId, memoryOptIn: true });
    assert.equal(res.status, 201, JSON.stringify(res.json));
    assert.equal(res.data.data.ageBand, "unknown");
    assert.equal(res.data.data.memoryOptIn, false);
    assert.equal(res.data.data.memorySuppressed, true);
    const sessionId = res.data.data.sessionId;
    res = await owner.client.post(
      `/api/v1/developer/ai-assistant/sessions/${sessionId}/ask`,
      { message: "আমার কাজ বানাও" });
    assert.equal(res.status, 503, JSON.stringify(res.json));
    assert.equal(res.error.code, "PROVIDER_UNBOUND");
    res = await owner.client.get(
      `/api/v1/developer/ai-assistant/sessions/${sessionId}/actions`);
    assert.equal(res.status, 200, JSON.stringify(res.json));
    assert.equal(res.data.data.total, 0);
    res = await owner.client.post(
      "/api/v1/developer/ai-assistant/assistants", {
        name: "প্রাপ্তবয়স্ক", instructions: "খ", adultOnly: true,
      });
    assert.equal(res.status, 201, JSON.stringify(res.json));
    const adultAssistantId = res.data.data.assistantId;
    res = await owner.client.post(
      `/api/v1/developer/ai-assistant/assistants/${adultAssistantId}/activate`,
      {});
    assert.equal(res.status, 200, JSON.stringify(res.json));
    res = await owner.client.post(
      "/api/v1/developer/ai-assistant/sessions",
      { assistantId: adultAssistantId });
    assert.equal(res.status, 403, JSON.stringify(res.json));
    assert.equal(res.error.code, "AGE_RESTRICTED");
    res = await owner.client.get(
      "/api/v1/admin/developer/ai-assistant/audit");
    assert.equal(res.status, 403, JSON.stringify(res.json));
    res = await owner.client.get(
      "/api/v1/admin/developer/ai-assistant/stats");
    assert.equal(res.status, 403, JSON.stringify(res.json));

    // Automation market: unknown age sees everyone-rated
    // templates only (the adult one is the same
    // not-found), ratings are unavailable with null
    // numbers, paid entitlement stays pending and its
    // install is refused, a free install with exact
    // consent answers honest INSTALL_UNBOUND and leaves
    // no install record, sync/withdraw/audit/stats
    // refuse the developer, and a member can browse.
    res = await owner.client.get(
      "/api/v1/developer/automation-market");
    assert.equal(res.status, 200, JSON.stringify(res.json));
    assert.equal(res.data.data.total, 3);
    assert.deepEqual(
      res.data.data.listings.map((l) => l.slug).sort(),
      ["evening-reminder", "morning-reminder", "paid-reminder"]);
    const paid = res.data.data.listings
      .find((l) => l.slug === "paid-reminder");
    assert.equal(paid.entitlement.state, "pending");
    assert.equal(paid.rating.state, "unavailable");
    assert.equal(paid.rating.average, null);
    assert.equal(res.data.portsBound.installPort, true); // seeded seam
    res = await owner.client.get(
      "/api/v1/developer/automation-market/adult-reminder");
    assert.equal(res.status, 404, JSON.stringify(res.json));
    res = await owner.client.get(
      "/api/v1/developer/automation-market/paid-reminder/install");
    assert.equal(res.status, 200, JSON.stringify(res.json));
    assert.equal(res.data.data.summary.entitlement.state, "pending");
    const paidPerms = res.data.data.summary.permissions
      .map((p) => p.code);
    res = await owner.client.post(
      "/api/v1/developer/automation-market/paid-reminder/install",
      { consent: true, acknowledgedPermissions: paidPerms });
    assert.equal(res.status, 409, JSON.stringify(res.json));
    assert.equal(res.error.code, "ENTITLEMENT_PENDING");
    // Seed one real install through the service while
    // its install port is bound (host setup), then
    // unbind: from here install and run are the honest
    // unbound states and no new record is written.
    const seededInstall = await automation.install(
      { tenantId: tenant.id, actorId: owner.id,
        role: "developer", ageBand: "adult" },
      "morning-reminder",
      { consent: true,
        acknowledgedPermissions: paidPerms });
    assert.equal(seededInstall.installed, true);
    automation.installPort = null;
    res = await owner.client.get(
      "/api/v1/developer/automation-market/evening-reminder/install");
    assert.equal(res.status, 200, JSON.stringify(res.json));
    assert.equal(res.data.data.summary.installState, "unavailable");
    const freePerms = res.data.data.summary.permissions
      .map((p) => p.code);
    res = await owner.client.post(
      "/api/v1/developer/automation-market/evening-reminder/install",
      { consent: true, acknowledgedPermissions: freePerms });
    assert.equal(res.status, 503, JSON.stringify(res.json));
    assert.equal(res.error.code, "INSTALL_UNBOUND");
    res = await owner.client.get(
      "/api/v1/developer/automation-market/my-installs");
    assert.equal(res.data.data.total, 1); // only the seeded install
    res = await owner.client.post(
      "/api/v1/developer/automation-market/morning-reminder/run", {});
    assert.equal(res.status, 503, JSON.stringify(res.json));
    assert.equal(res.error.code, "RUNTIME_UNBOUND");
    res = await owner.client.get(
      "/api/v1/developer/automation-market/my-runs");
    assert.equal(res.data.data.total, 0);
    res = await owner.client.post(
      "/api/v1/admin/developer/automation-market/sync",
      template({ slug: "self-listed" }));
    assert.equal(res.status, 403, JSON.stringify(res.json));
    res = await owner.client.post(
      "/api/v1/admin/developer/automation-market/morning-reminder/withdraw",
      { reason: "নিজে সরাই" });
    assert.equal(res.status, 403, JSON.stringify(res.json));
    res = await owner.client.get(
      "/api/v1/admin/developer/automation-market/audit");
    assert.equal(res.status, 403, JSON.stringify(res.json));
    res = await owner.client.get(
      "/api/v1/admin/developer/automation-market/stats");
    assert.equal(res.status, 403, JSON.stringify(res.json));
    res = await student.client.get(
      "/api/v1/developer/automation-market");
    assert.equal(res.status, 200, JSON.stringify(res.json));
    assert.equal(res.data.data.total, 3);

    // SSO provider: client registration is closed at
    // unknown age (never proven adult) and for members;
    // with a host-seeded client, email scope is denied
    // while openid+profile consent completes, the token
    // exchange returns opaque tokens with idToken
    // honestly null and no refresh token, userinfo
    // carries sub only, discovery declares no signing
    // algorithm, and audit/stats refuse the developer.
    res = await owner.client.post("/api/v1/identity/sso/clients", {
      name: "Example Site",
      redirectUris: ["https://app.example.com/auth/callback"],
      scopes: ["openid", "profile", "email", "offline_access"],
    });
    assert.equal(res.status, 403, JSON.stringify(res.json));
    assert.equal(res.error.code, "MINOR_SCOPE_DENIED");
    res = await student.client.post("/api/v1/identity/sso/clients", {
      name: "Student Site",
      redirectUris: ["https://student.example.com/cb"],
      scopes: ["openid"],
    });
    assert.equal(res.status, 403, JSON.stringify(res.json));
    const seededClient = sso.registerClient(
      { tenantId: tenant.id, actorId: owner.id,
        role: "developer", ageBand: "adult" },
      { name: "Example Site",
        redirectUris: ["https://app.example.com/auth/callback"],
        scopes: ["openid", "profile", "email", "offline_access"] });
    const verifier =
      "verifier-0123456789-abcdefghijklmnopqrstuvwxyz-ABCDEFG";
    const challenge = createHash("sha256").update(verifier)
      .digest("base64url");
    const authorizeQuery = (scope) =>
      `/api/v1/oauth/authorize?client_id=${seededClient.clientId}` +
      "&response_type=code" +
      "&redirect_uri=" +
      encodeURIComponent("https://app.example.com/auth/callback") +
      `&scope=${encodeURIComponent(scope)}` +
      "&state=state-12345678&nonce=nonce-12345678" +
      `&code_challenge=${challenge}&code_challenge_method=S256`;
    res = await owner.client.get(authorizeQuery("openid email"));
    assert.equal(res.status, 403, JSON.stringify(res.json));
    assert.equal(res.error.code, "MINOR_SCOPE_DENIED");
    res = await owner.client.get(authorizeQuery("openid profile"));
    assert.equal(res.status, 200, JSON.stringify(res.json));
    assert.equal(res.data.data.ageRestricted, true);
    assert.equal(res.data.data.signingBound, false);
    const requestId = res.data.data.requestId;
    res = await owner.client.post("/api/v1/oauth/authorize/approve",
      { requestId });
    assert.equal(res.status, 200, JSON.stringify(res.json));
    const code = res.data.data.code;
    assert.ok(code.startsWith("sso_code_"));
    res = await owner.client.post("/api/v1/oauth/token", {
      grant_type: "authorization_code",
      client_id: seededClient.clientId,
      client_secret: seededClient.clientSecret,
      code,
      redirect_uri: "https://app.example.com/auth/callback",
      code_verifier: verifier,
    });
    assert.equal(res.status, 200, JSON.stringify(res.json));
    assert.ok(res.data.data.accessToken.startsWith("sso_at_"));
    assert.equal(res.data.data.idToken, null);
    assert.equal(res.data.data.signingBound, false);
    assert.equal(res.data.data.refreshToken, null);
    assert.deepEqual(res.data.data.scopes, ["openid", "profile"]);
    assert.equal(res.data.portsBound.tokenSigner, false);
    assert.equal(res.data.portsBound.profileResolver, false);
    const accessToken = res.data.data.accessToken;
    res = await owner.client.get("/api/v1/oauth/userinfo",
      { headers: { authorization: `Bearer ${accessToken}` } });
    assert.equal(res.status, 200, JSON.stringify(res.json));
    assert.equal(res.data.data.sub, owner.id);
    assert.equal(res.data.data.profileBound, false);
    assert.equal(res.data.data.name, undefined);
    assert.equal(res.data.data.email, undefined);
    res = await owner.client.get(
      "/api/v1/.well-known/openid-configuration");
    assert.equal(res.status, 200, JSON.stringify(res.json));
    assert.deepEqual(
      res.data.data.id_token_signing_alg_values_supported, []);
    assert.equal(res.data.data.signingBound, false);
    res = await owner.client.get("/api/v1/identity/sso/consents");
    assert.equal(res.data.data.total, 1);
    res = await owner.client.get(
      "/api/v1/admin/identity/sso/audit");
    assert.equal(res.status, 403, JSON.stringify(res.json));
    res = await owner.client.get(
      "/api/v1/admin/identity/sso/stats");
    assert.equal(res.status, 403, JSON.stringify(res.json));

    // Hosting structure: a plan is draft then ready but
    // never live, a deployment record is recorded and
    // not live, a domain binds pending_verification and
    // verification answers honest DOMAIN_PORT_UNBOUND
    // leaving it pending, SSL cannot be requested on an
    // unverified domain, usage counts only real records
    // with runtime unavailable, audit/stats refuse the
    // developer, and a member has no hosting role.
    res = await owner.client.post(
      "/api/v1/developer/hosting-structure/plans", {
        planId: "my-site", kind: "site", runtime: "static",
        name: "আমার সাইট",
        structure: { entrypoint: "index.html", publicDir: "public",
          healthPath: "/health", routes: ["/", "/about"],
          envKeys: ["API_URL"] },
        quotas: { storageMb: 512, maxDomains: 2,
          maxDeployments: 3 },
      });
    assert.equal(res.status, 201, JSON.stringify(res.json));
    assert.equal(res.data.data.state, "draft");
    assert.equal(res.data.data.live, false);
    assert.equal(res.data.portsBound.domainVerificationPort, false);
    assert.equal(res.data.portsBound.sslPort, false);
    res = await owner.client.post(
      "/api/v1/developer/hosting-structure/plans/my-site/ready", {});
    assert.equal(res.status, 200, JSON.stringify(res.json));
    assert.equal(res.data.data.state, "ready");
    assert.equal(res.data.data.live, false);
    assert.equal(res.data.data.activation, "pending");
    res = await owner.client.post(
      "/api/v1/developer/hosting-structure/deployments", {
        planId: "my-site", version: "1.0.0",
        fingerprint: "a".repeat(64), sizeBytes: 1000,
      });
    assert.equal(res.status, 201, JSON.stringify(res.json));
    assert.equal(res.data.data.state, "recorded");
    assert.equal(res.data.data.live, false);
    res = await owner.client.post(
      "/api/v1/developer/hosting-structure/domains",
      { planId: "my-site", hostname: "Example.COM." });
    assert.equal(res.status, 201, JSON.stringify(res.json));
    assert.equal(res.data.data.hostname, "example.com");
    assert.equal(res.data.data.state, "pending_verification");
    assert.equal(res.data.data.live, false);
    assert.equal(res.data.data.verificationPortBound, false);
    res = await owner.client.post(
      "/api/v1/developer/hosting-structure/domains/example.com/verify",
      {});
    assert.equal(res.status, 503, JSON.stringify(res.json));
    assert.equal(res.error.code, "DOMAIN_PORT_UNBOUND");
    res = await owner.client.get(
      "/api/v1/developer/hosting-structure/plans/my-site/domains");
    assert.equal(res.data.data.domains[0].state,
      "pending_verification");
    assert.equal(res.data.data.domains[0].live, false);
    res = await owner.client.post(
      "/api/v1/developer/hosting-structure/domains/example.com/ssl/request",
      {});
    assert.equal(res.status, 409, JSON.stringify(res.json));
    assert.equal(res.error.code, "DOMAIN_NOT_VERIFIED");
    res = await owner.client.post(
      "/api/v1/developer/hosting-structure/domains/example.com/ssl/issue",
      {});
    assert.equal(res.status, 409, JSON.stringify(res.json));
    assert.equal(res.error.code, "DOMAIN_NOT_VERIFIED");
    res = await owner.client.get(
      "/api/v1/developer/hosting-structure/plans/my-site/usage");
    assert.equal(res.status, 200, JSON.stringify(res.json));
    assert.equal(res.data.data.live, false);
    assert.equal(res.data.data.runtimeUsage.source, "unavailable");
    res = await owner.client.get(
      "/api/v1/admin/developer/hosting-structure/audit");
    assert.equal(res.status, 403, JSON.stringify(res.json));
    res = await owner.client.get(
      "/api/v1/admin/developer/hosting-structure/stats");
    assert.equal(res.status, 403, JSON.stringify(res.json));
    res = await student.client.get(
      "/api/v1/developer/hosting-structure/plans");
    assert.equal(res.status, 403, JSON.stringify(res.json));
  } finally { await app.close(); }

  // Executor pending: a second app with only a stub AI
  // provider bound (host seam) reaches the approval
  // path; the executor stays unbound, so an approved
  // consequential action is honestly
  // approved_pending_execution and never executed.
  const app2 = await createWiredApp(
    { loadModuleCode: false, rateLimit: false,
      aiAssistantDeps: { provider: {
        respond: async () => ({ text: "কাজের প্রস্তাব তৈরি।",
          toolProposals: [{ tool: "create_task",
            args: { title: "কাজ" } }] }),
      } } });
  try {
    const { port } = await app2.start(0);
    const base = `http://127.0.0.1:${port}`;
    const owner = await makeUser(base, "zeta641exec");
    const tenant2 = await makeTenant(owner, "zeta641execschool");
    // Host-seeded age proof in the child-safety store:
    // at unknown age a consequential proposal is
    // rejected outright, so the approval path needs a
    // proven-adult subject; the executor stays unbound.
    app2.services.childSafety281.state.children.push(
      { tenantId: tenant2.id, childUserId: owner.id,
        birthYear: 2000 });
    let res = await owner.client.post(
      "/api/v1/developer/ai-assistant/assistants", {
        name: "সহায়ক", instructions: "সহজ বাংলায় উত্তর দাও",
        tools: [{ name: "create_task" }],
      });
    assert.equal(res.status, 201, JSON.stringify(res.json));
    assert.equal(res.data.portsBound.provider, true); // stub seam
    assert.equal(res.data.portsBound.toolExecutor, false);
    const assistantId = res.data.data.assistantId;
    res = await owner.client.post(
      `/api/v1/developer/ai-assistant/assistants/${assistantId}/activate`,
      {});
    assert.equal(res.status, 200, JSON.stringify(res.json));
    res = await owner.client.post(
      "/api/v1/developer/ai-assistant/sessions", { assistantId });
    assert.equal(res.status, 201, JSON.stringify(res.json));
    assert.equal(res.data.data.ageBand, "adult");
    const sessionId = res.data.data.sessionId;
    res = await owner.client.post(
      `/api/v1/developer/ai-assistant/sessions/${sessionId}/ask`,
      { message: "কাজ বানাও" });
    assert.equal(res.status, 200, JSON.stringify(res.json));
    assert.equal(res.data.data.actions.length, 1);
    assert.equal(res.data.data.actions[0].status, "pending_approval");
    assert.equal(res.data.data.usage, null);
    const actionId = res.data.data.actions[0].actionId;
    res = await owner.client.post(
      `/api/v1/developer/ai-assistant/actions/${actionId}/approve`, {});
    assert.equal(res.status, 200, JSON.stringify(res.json));
    assert.equal(res.data.data.status, "approved_pending_execution");
    res = await owner.client.post(
      `/api/v1/developer/ai-assistant/actions/${actionId}/approve`, {});
    assert.equal(res.status, 200, JSON.stringify(res.json));
    assert.equal(res.data.data.status, "approved_pending_execution");
  } finally { await app2.close(); }
});
