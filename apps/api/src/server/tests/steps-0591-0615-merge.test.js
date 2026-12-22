/**
 * Steps 591-615 coordinator merge regression: rollback,
 * revenue share, mini-app structure, mini-app
 * permissions, mini-app market — 81 operations mounted
 * once under developer, membership and child-safety age
 * band re-read per request (the market receives child/
 * teen/adult/unknown; unknown age is never proven
 * adult), staff grant absent = denied (no tenant user
 * is a reviewer, finance manager, security operator,
 * market manager or super admin; revenue rule/sale/
 * refund/payout processing, mini-app review and market
 * sync all refuse tenant users), no audit sink port
 * exists in these modules (internal append-only audit,
 * auditChain false), and deployment/sale/refund/payout/
 * runtime/handler/entitlement/install ports honestly
 * unbound (honest 503 PORT_UNBOUND / RUNTIME_UNBOUND /
 * HANDLER_UNBOUND / INSTALL_UNBOUND, entitlement
 * pending, ratings unavailable — never fake rollback,
 * earnings, paid, launch, call, ownership or install;
 * the rollback safety path itself stays reachable). No
 * route collided with a live surface (exact and
 * parameter-pattern overlap counted zero); two internal
 * collisions (structure vs permissions developer
 * mini-apps create, structure slug vs permissions
 * installations list) were resolved by prefixing the
 * permissions developer and installations families.
 * Real HTTP over createWiredApp, in-memory; live
 * PostgreSQL migration/RLS is NOT proven here.
 * Customers 0, revenue 0, pilot 0.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { createWiredApp } from "../wiring.js";
import {
  DEVELOPER_ROLLBACK_ROUTE_PERMISSIONS,
  REVENUE_SHARE_ROUTE_PERMISSIONS,
  MINI_APP_STRUCTURE_ROUTE_PERMISSIONS,
  MINI_APP_PERMISSION_ROUTE_PERMISSIONS,
  MINI_APP_MARKET_ROUTE_PERMISSIONS,
} from "../wiring-steps-0591-0615.js";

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
  ...Object.entries(DEVELOPER_ROLLBACK_ROUTE_PERMISSIONS),
  ...Object.entries(REVENUE_SHARE_ROUTE_PERMISSIONS),
  ...Object.entries(MINI_APP_STRUCTURE_ROUTE_PERMISSIONS),
  ...Object.entries(MINI_APP_PERMISSION_ROUTE_PERMISSIONS),
  ...Object.entries(MINI_APP_MARKET_ROUTE_PERMISSIONS),
].map(([key, permission]) => {
  const [method, path] = key.split(" ");
  return [method, path, permission];
});

test("591-615 routes mounted once with exact gates; anonymous refused", async () => {
  assert.equal(
    Object.keys(DEVELOPER_ROLLBACK_ROUTE_PERMISSIONS).length, 13);
  assert.equal(
    Object.keys(REVENUE_SHARE_ROUTE_PERMISSIONS).length, 17);
  assert.equal(
    Object.keys(MINI_APP_STRUCTURE_ROUTE_PERMISSIONS).length, 15);
  assert.equal(
    Object.keys(MINI_APP_PERMISSION_ROUTE_PERMISSIONS).length, 16);
  assert.equal(
    Object.keys(MINI_APP_MARKET_ROUTE_PERMISSIONS).length, 20);
  // The two internal collisions are resolved by prefix:
  // structure keeps the canonical developer mini-apps
  // create and slug paths, the permissions developer
  // and installations families sit under their prefixes.
  assert.ok("POST /api/v1/developer/mini-apps"
    in MINI_APP_STRUCTURE_ROUTE_PERMISSIONS);
  assert.ok(("POST /api/v1/developer/mini-app-permissions/" +
    "mini-apps") in MINI_APP_PERMISSION_ROUTE_PERMISSIONS);
  assert.ok("GET /api/v1/mini-apps/:slug"
    in MINI_APP_STRUCTURE_ROUTE_PERMISSIONS);
  assert.ok(("GET /api/v1/mini-apps/permissions/installations")
    in MINI_APP_PERMISSION_ROUTE_PERMISSIONS);
  assert.equal(new Set(ALL.map(([m, p]) => `${m} ${p}`)).size, 81);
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
    for (const phantom of ["rollback", "revenue-share",
      "mini-app-structure", "mini-app-permissions",
      "mini-app-market"])
      assert.ok(!summary.wired.includes(phantom), phantom);
    assert.deepEqual(summary.noEntry, []);
    assert.equal(summary.discovered, 49); // no new top-level module
    assert.equal(app.router.size, 3804); // +32 steps 991-1000, +86 steps 966-990, +115 steps 941-965, +120 steps 916-940, +106 steps 891-915, +94 steps 866-890, +98 steps 841-865, +96 steps 816-840, +93 steps 791-815, +69 steps 766-790, +86 steps 741-765, +93 steps 716-740, 2612 + 104 steps 691-715 (2536 + 76 steps 666-690) steps 666-690 (2443 + 93 steps 641-665 (2374 + 69) steps 616-640 (2293 + 81)
    // One DELETE: consent-grant revoke, a state change.
    assert.deepEqual(ALL.filter(([m]) => m === "DELETE").map(
      ([m, p]) => `${m} ${p}`),
      ["DELETE /api/v1/mini-apps/:id/grants/:scope"]);

    const { port } = await app.start(0);
    const base = `http://127.0.0.1:${port}`;
    const anon = new Client(base);
    for (const [method, path] of ALL) {
      const concrete = path.replace(/:[A-Za-z]+/g, "x");
      const res = await anon.req(method, concrete,
        { body: method === "GET" ? undefined : {} });
      assert.equal(res.status, 401, `${method} ${path}: ${res.status}`);
    }
    assert.deepEqual(app.services.developerRollbackWiring.portsBound,
      { deploymentPort: false, reviewerGrant: false,
        superAdmin: false, internalAudit: true,
        auditChain: false });
    assert.deepEqual(app.services.revenueShareWiring.portsBound,
      { verifiedSalePort: false, verifiedRefundPort: false,
        payoutPort: false, financeManager: false,
        superAdmin: false, internalAudit: true,
        auditChain: false });
    assert.deepEqual(app.services.miniAppStructureWiring.portsBound,
      { runtimePort: false, reviewerGrant: false,
        securityOperator: false, superAdmin: false,
        internalAudit: true, auditChain: false });
    assert.deepEqual(app.services.miniAppPermissionWiring.portsBound,
      { handlers: false, hostApi: false,
        reviewerGrant: false, securityOperator: false,
        superAdmin: false, internalAudit: true,
        auditChain: false });
    assert.deepEqual(app.services.miniAppMarketWiring.portsBound,
      { entitlementChecker: false, installPort: false,
        installVerifier: false, marketManager: false,
        superAdmin: false, internalAudit: true,
        auditChain: false });
  } finally { await app.close(); }
});

test("591-615 chain: honest blocked ports, staff denied, no self-approval", async () => {
  const app = await createWiredApp(
    { loadModuleCode: false, rateLimit: false });
  try {
    const { port } = await app.start(0);
    const base = `http://127.0.0.1:${port}`;
    const owner = await makeUser(base, "zeta591owner");
    const tenant = await makeTenant(owner, "zeta591school");
    const student = await makeUser(base, "zeta591student");
    await addMember(owner, tenant, student, "member");

    // Rollback: releases registered, deployment ledger
    // moves 1.0.0 -> 2.0.0, preview names the target
    // honestly not executable, the safety path itself is
    // reachable and answers honest PORT_UNBOUND with the
    // current version and revision untouched and the
    // failed attempt in history; audit/stats refuse the
    // developer, body role claims are rejected, and a
    // member has no developer role.
    let res = await owner.client.post(
      "/api/v1/developer/rollback/releases", {
        artifactId: "my-theme-591", kind: "theme",
        version: "1.0.0", fingerprint: "a".repeat(64),
        role: "reviewer",
      });
    assert.equal(res.status, 400, JSON.stringify(res.json));
    assert.equal(res.error.code, "FORBIDDEN_FIELD");
    for (const [version, fp] of [["1.0.0", "a"], ["2.0.0", "b"]]) {
      res = await owner.client.post(
        "/api/v1/developer/rollback/releases", {
          artifactId: "my-theme-591", kind: "theme",
          version, fingerprint: fp.repeat(64),
        });
      assert.equal(res.status, 201, JSON.stringify(res.json));
    }
    assert.equal(res.data.portsBound.deploymentPort, false);
    for (const version of ["1.0.0", "2.0.0"]) {
      res = await owner.client.post(
        "/api/v1/developer/rollback/deployments", {
          siteId: "site-591", artifactId: "my-theme-591", version,
        });
      assert.equal(res.status, 201, JSON.stringify(res.json));
    }
    assert.equal(res.data.data.currentVersion, "2.0.0");
    assert.equal(res.data.data.revision, 2);
    res = await owner.client.get(
      "/api/v1/developer/rollback/deployments/site-591/" +
      "my-theme-591/preview");
    assert.equal(res.status, 200, JSON.stringify(res.json));
    assert.equal(res.data.data.targetVersion, "1.0.0");
    assert.equal(res.data.data.executable, false);
    assert.equal(res.data.data.portBound, false);
    const previewToken = res.data.data.previewToken;
    res = await owner.client.post(
      "/api/v1/developer/rollback/deployments/site-591/" +
      "my-theme-591/rollback", {
        reason: "নতুন সংস্করণে সমস্যা দেখা দিয়েছে",
        idempotencyKey: "rollback-591-1", previewToken,
      });
    assert.equal(res.status, 503, JSON.stringify(res.json));
    assert.equal(res.error.code, "PORT_UNBOUND");
    res = await owner.client.get(
      "/api/v1/developer/rollback/deployments/site-591/my-theme-591");
    assert.equal(res.status, 200, JSON.stringify(res.json));
    assert.equal(res.data.data.currentVersion, "2.0.0");
    assert.equal(res.data.data.revision, 2);
    res = await owner.client.get(
      "/api/v1/developer/rollback/deployments/site-591/" +
      "my-theme-591/history");
    assert.equal(res.status, 200, JSON.stringify(res.json));
    assert.equal(res.data.data.total, 1);
    assert.equal(res.data.data.executions[0].state, "failed");
    assert.equal(res.data.data.executions[0].errorCode, "PORT_UNBOUND");
    res = await owner.client.get(
      "/api/v1/admin/developer/rollback/audit");
    assert.equal(res.status, 403, JSON.stringify(res.json));
    res = await owner.client.get(
      "/api/v1/admin/developer/rollback/stats");
    assert.equal(res.status, 403, JSON.stringify(res.json));
    res = await student.client.post(
      "/api/v1/developer/rollback/releases", {
        artifactId: "student-theme-591", kind: "theme",
        version: "1.0.0", fingerprint: "c".repeat(64),
      });
    assert.equal(res.status, 403, JSON.stringify(res.json));

    // Revenue share: statement counted-empty with every
    // amount zero and no rule, entries empty, payout
    // request refused against zero available (no fake
    // earnings, nothing paid), and every finance surface
    // (rule proposal, sale, refund, payout processing,
    // audit, stats) refuses the developer; a member has
    // no developer role.
    res = await owner.client.get(
      "/api/v1/developer/revenue-share/statement?currency=BDT");
    assert.equal(res.status, 200, JSON.stringify(res.json));
    assert.equal(res.data.data.statement.saleCount, 0);
    assert.equal(res.data.data.statement.developerShareMinor, 0);
    assert.equal(res.data.data.statement.availableMinor, 0);
    assert.equal(res.data.data.statement.paidOutMinor, 0);
    assert.equal(res.data.data.rule, null);
    assert.equal(res.data.portsBound.verifiedSalePort, false);
    assert.equal(res.data.portsBound.verifiedRefundPort, false);
    assert.equal(res.data.portsBound.payoutPort, false);
    res = await owner.client.get(
      "/api/v1/developer/revenue-share/entries");
    assert.equal(res.status, 200, JSON.stringify(res.json));
    assert.equal(res.data.data.total, 0);
    res = await owner.client.get(
      "/api/v1/developer/revenue-share/rules");
    assert.equal(res.status, 200, JSON.stringify(res.json));
    assert.equal(res.data.data.rule, null);
    res = await owner.client.post(
      "/api/v1/developer/revenue-share/payouts",
      { currency: "BDT", amountMinor: 100 });
    assert.equal(res.status, 409, JSON.stringify(res.json));
    assert.equal(res.error.code, "PAYOUT_EXCEEDS_AVAILABLE");
    res = await owner.client.get(
      "/api/v1/developer/revenue-share/payouts");
    assert.equal(res.status, 200, JSON.stringify(res.json));
    assert.equal(res.data.data.total, 0);
    res = await owner.client.post(
      "/api/v1/admin/developer/revenue-share/rules", {
        developerBps: 7000, platformBps: 3000,
        payoutThresholdMinor: 1000, reason: "নিজের হার নিজে বসাই",
      });
    assert.equal(res.status, 403, JSON.stringify(res.json));
    res = await owner.client.post(
      "/api/v1/admin/developer/revenue-share/sales",
      { saleRef: "sale-591" });
    assert.equal(res.status, 403, JSON.stringify(res.json));
    res = await owner.client.post(
      "/api/v1/admin/developer/revenue-share/refunds",
      { saleRef: "sale-591", refundRef: "refund-591" });
    assert.equal(res.status, 403, JSON.stringify(res.json));
    res = await owner.client.post(
      "/api/v1/admin/developer/revenue-share/payouts/pay-591/process",
      {});
    assert.equal(res.status, 403, JSON.stringify(res.json));
    res = await owner.client.get(
      "/api/v1/admin/developer/revenue-share/audit");
    assert.equal(res.status, 403, JSON.stringify(res.json));
    res = await owner.client.get(
      "/api/v1/admin/developer/revenue-share/stats");
    assert.equal(res.status, 403, JSON.stringify(res.json));
    res = await student.client.get(
      "/api/v1/developer/revenue-share/statement?currency=BDT");
    assert.equal(res.status, 403, JSON.stringify(res.json));

    // Mini-app structure: draft created and submitted,
    // review refuses the owner (staff-only, no
    // self-approval), publish of an unapproved version
    // is refused, launch is honest NOT_PUBLISHED with
    // the runtime port unbound, the unpublished app is
    // invisible to a member, a member cannot create, and
    // admin audit/stats/writes refuse the developer.
    const manifest = {
      slug: "notice-board-591", nameBn: "নোটিশ বোর্ড",
      nameEn: "Notice Board", version: "1.0.0",
      visibility: "public", originalWorkAttestation: true,
      sourceDeclaration:
        "নিজের হাতে নতুন করে পৃষ্ঠা ও উপাদান সাজিয়ে তৈরি করা হয়েছে।",
      license: "proprietary", entryPageId: "home",
      pages: [
        { id: "home", titleBn: "প্রথম পৃষ্ঠা",
          componentIds: ["title", "notice", "open-btn"] },
        { id: "detail", titleBn: "বিবরণ",
          componentIds: ["body", "items"] },
      ],
      components: [
        { id: "title", type: "heading", labelBn: "নোটিশ" },
        { id: "notice", type: "card", labelBn: "আজকের নোটিশ",
          bindingId: "saved" },
        { id: "open-btn", type: "button", labelBn: "খুলুন",
          actionId: "open" },
        { id: "body", type: "text", labelBn: "বিবরণ লেখা" },
        { id: "items", type: "list", bindingId: "catalog" },
      ],
      actions: [
        { id: "open", type: "navigate", targetPageId: "detail" },
        { id: "reload", type: "refresh_binding", bindingId: "saved" },
      ],
      dataBindings: [
        { id: "saved", source: "app_storage", mode: "read" },
        { id: "catalog", source: "catalog_items", mode: "read" },
      ],
    };
    res = await owner.client.post("/api/v1/developer/mini-apps",
      manifest);
    assert.equal(res.status, 201, JSON.stringify(res.json));
    assert.equal(res.data.data.versions[0].status, "draft");
    assert.equal(res.data.portsBound.runtimePort, false);
    res = await owner.client.post(
      "/api/v1/developer/mini-apps/notice-board-591/" +
      "versions/1.0.0/submit", {});
    assert.equal(res.status, 200, JSON.stringify(res.json));
    assert.equal(res.data.data.versions[0].status, "submitted");
    res = await owner.client.post(
      "/api/v1/developer/mini-apps/notice-board-591/" +
      "versions/1.0.0/review", { decision: "approved" });
    assert.equal(res.status, 403, JSON.stringify(res.json));
    res = await owner.client.post(
      "/api/v1/developer/mini-apps/notice-board-591/" +
      "versions/1.0.0/publish", {});
    assert.equal(res.status, 409, JSON.stringify(res.json));
    assert.equal(res.error.code, "INVALID_STATE");
    res = await owner.client.post(
      "/api/v1/mini-apps/notice-board-591/launch", {});
    assert.equal(res.status, 409, JSON.stringify(res.json));
    assert.equal(res.error.code, "NOT_PUBLISHED");
    res = await owner.client.get("/api/v1/mini-apps");
    assert.equal(res.status, 200, JSON.stringify(res.json));
    assert.equal(res.data.data.total, 1);
    assert.equal(res.data.data.runtimeBound, false);
    res = await student.client.get("/api/v1/mini-apps");
    assert.equal(res.status, 200, JSON.stringify(res.json));
    assert.equal(res.data.data.total, 0);
    res = await student.client.get(
      "/api/v1/mini-apps/notice-board-591");
    assert.equal(res.status, 404, JSON.stringify(res.json));
    res = await student.client.post("/api/v1/developer/mini-apps",
      { ...manifest, slug: "student-app-591" });
    assert.equal(res.status, 403, JSON.stringify(res.json));
    res = await owner.client.get("/api/v1/admin/mini-apps/audit");
    assert.equal(res.status, 403, JSON.stringify(res.json));
    res = await owner.client.get("/api/v1/admin/mini-apps/stats");
    assert.equal(res.status, 403, JSON.stringify(res.json));
    res = await owner.client.post("/api/v1/admin/mini-apps/writes",
      { enabled: false });
    assert.equal(res.status, 403, JSON.stringify(res.json));

    // Mini-app permissions: declaration through the
    // prefixed developer family, review refuses the
    // owner (staff-only), install of the unreviewed app
    // is refused, the declared permissions are readable
    // by the declarer, the installations list through
    // its prefixed family is counted-empty for a member,
    // a call on an unknown installation is an honest
    // not-found (handlers unbound, nothing runs), admin
    // audit/stats refuse the developer, and a member
    // cannot declare.
    const declaration = {
      slug: "study-timer-591", version: "1.0.0",
      titleBn: "পড়ার টাইমার", titleEn: "Study timer",
      declaredCapabilities: [
        { capability: "ui.render", purposeBn: "টাইমার দেখাতে",
          purposeEn: "Show the timer" },
        { capability: "storage.kv",
          purposeBn: "নিজের সেটিং রাখতে",
          purposeEn: "Keep its own settings" },
      ],
    };
    res = await owner.client.post(
      "/api/v1/developer/mini-app-permissions/mini-apps",
      declaration);
    assert.equal(res.status, 201, JSON.stringify(res.json));
    assert.equal(res.data.data.state, "pending_review");
    assert.equal(res.data.portsBound.handlers, false);
    assert.equal(res.data.portsBound.hostApi, false);
    res = await owner.client.post(
      "/api/v1/developer/mini-app-permissions/mini-apps/" +
      "study-timer-591/review", { decision: "approve" });
    assert.equal(res.status, 403, JSON.stringify(res.json));
    res = await student.client.post(
      "/api/v1/mini-apps/study-timer-591/install", {});
    assert.equal(res.status, 409, JSON.stringify(res.json));
    assert.equal(res.error.code, "NOT_REVIEWED");
    res = await owner.client.get(
      "/api/v1/mini-apps/study-timer-591/permissions");
    assert.equal(res.status, 200, JSON.stringify(res.json));
    assert.equal(res.data.data.total, 2);
    res = await student.client.get(
      "/api/v1/mini-apps/permissions/installations");
    assert.equal(res.status, 200, JSON.stringify(res.json));
    assert.equal(res.data.data.total, 0);
    res = await student.client.post(
      "/api/v1/mini-apps/permissions/installations/" +
      "inst-591/call",
      { capability: "ui.render", handler: "timer.show", input: {} });
    assert.equal(res.status, 404, JSON.stringify(res.json));
    res = await owner.client.get(
      "/api/v1/admin/mini-app-permissions/audit");
    assert.equal(res.status, 403, JSON.stringify(res.json));
    res = await owner.client.get(
      "/api/v1/admin/mini-app-permissions/stats");
    assert.equal(res.status, 403, JSON.stringify(res.json));
    res = await student.client.post(
      "/api/v1/developer/mini-app-permissions/mini-apps",
      { ...declaration, slug: "student-timer-591" });
    assert.equal(res.status, 403, JSON.stringify(res.json));

    // Mini-app market: counted-empty catalogue for owner
    // and member (unknown age from the child-safety
    // store, never proven adult), sync manager-only and
    // denied to both, private list is the developer's,
    // unknown slug is an honest not-found on read and
    // install (no fake owned/installed, ratings
    // unavailable behind unbound ports), my-installs
    // counted-empty, and admin reports/stats refuse the
    // developer.
    res = await owner.client.get(
      "/api/v1/developer/mini-app-market");
    assert.equal(res.status, 200, JSON.stringify(res.json));
    assert.equal(res.data.data.total, 0);
    assert.equal(res.data.portsBound.entitlementChecker, false);
    assert.equal(res.data.portsBound.installPort, false);
    assert.equal(res.data.portsBound.installVerifier, false);
    res = await student.client.get(
      "/api/v1/developer/mini-app-market");
    assert.equal(res.status, 200, JSON.stringify(res.json));
    assert.equal(res.data.data.total, 0);
    const listing = {
      slug: "study-timer-591", titleBn: "পড়ার টাইমার",
      titleEn: "Study timer", categories: ["education"],
      tags: ["timer"], visibility: "public",
      reviewState: "approved", publishState: "published",
      approvalRef: "review-591", version: "1.0.0",
      ageRating: "everyone", permissions: ["storage.private"],
      price: { type: "free" },
      developer: { slug: "rahim-dev", displayName: "Rahim" },
    };
    res = await owner.client.post(
      "/api/v1/admin/developer/mini-app-market/sync", listing);
    assert.equal(res.status, 403, JSON.stringify(res.json));
    res = await student.client.post(
      "/api/v1/admin/developer/mini-app-market/sync", listing);
    assert.equal(res.status, 403, JSON.stringify(res.json));
    res = await owner.client.get(
      "/api/v1/developer/mini-app-market/private");
    assert.equal(res.status, 200, JSON.stringify(res.json));
    assert.equal(res.data.data.total, 0);
    res = await student.client.get(
      "/api/v1/developer/mini-app-market/private");
    assert.equal(res.status, 403, JSON.stringify(res.json));
    res = await owner.client.get(
      "/api/v1/developer/mini-app-market/study-timer-591");
    assert.equal(res.status, 404, JSON.stringify(res.json));
    res = await student.client.post(
      "/api/v1/developer/mini-app-market/study-timer-591/install",
      { consent: true, grantedPermissions: ["storage.private"] });
    assert.equal(res.status, 404, JSON.stringify(res.json));
    res = await student.client.get(
      "/api/v1/developer/mini-app-market/my-installs");
    assert.equal(res.status, 200, JSON.stringify(res.json));
    assert.equal(res.data.data.total, 0);
    res = await owner.client.get(
      "/api/v1/admin/developer/mini-app-market/reports");
    assert.equal(res.status, 403, JSON.stringify(res.json));
    res = await owner.client.get(
      "/api/v1/admin/developer/mini-app-market/stats");
    assert.equal(res.status, 403, JSON.stringify(res.json));
  } finally { await app.close(); }
});
