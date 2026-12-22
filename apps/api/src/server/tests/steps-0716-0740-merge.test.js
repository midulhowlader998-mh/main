/**
 * Steps 716-740 coordinator merge regression:
 * accessibility checks, mockup, QA strategy,
 * automated testing, regression — 93 operations
 * mounted once under developer, membership and
 * child-safety age band/class re-read per request
 * (unknown age is never proven adult), staff grant
 * absent = denied (no tenant user is a reviewer,
 * security reviewer, qa, qa_reviewer or super admin;
 * waive, mockup review, plan review/sign-off, defect
 * verify/waive, quarantine, baseline and audit/stats
 * all refuse tenant users), no audit sink port exists
 * in these modules (internal append-only audit,
 * auditChain false), and device/image/execution/runner
 * ports honestly unbound (staticOnly with
 * deviceVerified false and NO_REPORT gate closed,
 * screenshot null with honest IMAGE_PORT_UNBOUND and
 * gate closed unapproved, cases not_executed with
 * honest EXECUTION_UNBOUND and exit gate unmet, runs
 * pending/not_run with null or real-zero counts and
 * every gate fail-closed). Exact and parameter-pattern
 * collisions against the live surface and internally
 * were counted zero, so no family needed a prefix.
 * Every assertion runs over real HTTP through
 * createWiredApp, in-memory; live PostgreSQL
 * migration/RLS is NOT proven here.
 * Customers 0, revenue 0, pilot 0.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { createWiredApp } from "../wiring.js";
import {
  ACCESSIBILITY_CHECKS_ROUTE_PERMISSIONS,
  MOCKUP_ROUTE_PERMISSIONS,
  QA_STRATEGY_ROUTE_PERMISSIONS,
  AUTOMATED_TESTING_ROUTE_PERMISSIONS,
  REGRESSION_ROUTE_PERMISSIONS,
} from "../wiring-steps-0716-0740.js";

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
  ...Object.entries(ACCESSIBILITY_CHECKS_ROUTE_PERMISSIONS),
  ...Object.entries(MOCKUP_ROUTE_PERMISSIONS),
  ...Object.entries(QA_STRATEGY_ROUTE_PERMISSIONS),
  ...Object.entries(AUTOMATED_TESTING_ROUTE_PERMISSIONS),
  ...Object.entries(REGRESSION_ROUTE_PERMISSIONS),
].map(([key, permission]) => {
  const [method, path] = key.split(" ");
  return [method, path, permission];
});

test("716-740 routes mounted once with exact gates; anonymous refused", async () => {
  assert.equal(
    Object.keys(ACCESSIBILITY_CHECKS_ROUTE_PERMISSIONS).length, 16);
  assert.equal(Object.keys(MOCKUP_ROUTE_PERMISSIONS).length, 19);
  assert.equal(Object.keys(QA_STRATEGY_ROUTE_PERMISSIONS).length, 24);
  assert.equal(
    Object.keys(AUTOMATED_TESTING_ROUTE_PERMISSIONS).length, 19);
  assert.equal(Object.keys(REGRESSION_ROUTE_PERMISSIONS).length, 15);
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
    for (const phantom of ["accessibility-checks", "mockup",
      "qa-strategy", "automated-testing", "regression"])
      assert.ok(!summary.wired.includes(phantom), phantom);
    assert.deepEqual(summary.noEntry, []);
    assert.equal(summary.discovered, 49); // no new top-level module
    assert.equal(app.router.size, 3804); // +32 steps 991-1000, +86 steps 966-990, +115 steps 941-965, +120 steps 916-940, +106 steps 891-915, +94 steps 866-890, +98 steps 841-865, +96 steps 816-840, +93 steps 791-815, +69 steps 766-790, 2809 + 86 steps 741-765 (2716 + 93)
    // The mockup DELETE is its own soft-remove and the
    // QA DELETE removes a draft case record only; no
    // other DELETE exists in this cycle.
    assert.deepEqual(ALL.filter(([m]) => m === "DELETE")
      .map(([, p]) => p).sort(), [
        "/api/v1/developer/mockup/:slug/versions/:version/comments/:commentId",
        "/api/v1/developer/qa-strategy/plans/:slug/cases/:caseKey",
      ]);

    const { port } = await app.start(0);
    const base = `http://127.0.0.1:${port}`;
    const anon = new Client(base);
    for (const [method, path] of ALL) {
      const concrete = path.replace(/:[A-Za-z]+/g, "x");
      const res = await anon.req(method, concrete,
        { body: method === "GET" ? undefined : {} });
      assert.equal(res.status, 401, `${method} ${path}: ${res.status}`);
    }
    assert.deepEqual(
      app.services.accessibilityChecksWiring.portsBound,
      { staticOnly: true, deviceVerified: false,
        screenReaderVerified: false, keyboardVerified: false,
        reviewer: false, superAdmin: false, staffGrant: false,
        internalAudit: true, auditChain: false });
    assert.deepEqual(app.services.mockupWiring.portsBound,
      { imagePort: false, screenshotAvailable: false,
        reviewer: false, superAdmin: false, staffGrant: false,
        internalAudit: true, auditChain: false });
    assert.deepEqual(app.services.qaStrategyWiring.portsBound,
      { executionPort: false, qa: false, reviewer: false,
        securityReviewer: false, superAdmin: false,
        staffGrant: false, internalAudit: true,
        auditChain: false });
    assert.deepEqual(
      app.services.automatedTestingWiring.portsBound,
      { runner: false, qaReviewer: false, superAdmin: false,
        staffGrant: false, internalAudit: true,
        auditChain: false });
    assert.deepEqual(app.services.regressionWiring.portsBound,
      { runner: false, qaReviewer: false, superAdmin: false,
        staffGrant: false, internalAudit: true,
        auditChain: false });
  } finally { await app.close(); }
});

const goodElements = () => ([
  { id: "title", type: "heading", headingLevel: 1,
    labelBn: "ড্যাশবোর্ড", labelEn: "Dashboard",
    foregroundColor: "#14231b", backgroundColor: "#ffffff",
    textSize: "large" },
  { id: "save", type: "button", labelBn: "সংরক্ষণ করুন",
    labelEn: "Save changes", foregroundColor: "#ffffff",
    backgroundColor: "#14532d", focusColor: "#14532d",
    surfaceColor: "#ffffff",
    focusable: true, focusVisible: true, focusOrder: 1,
    touchWidthPx: 120, touchHeightPx: 48 },
  { id: "name", type: "input", labelBn: "নাম", labelEn: "Name",
    foregroundColor: "#14231b", backgroundColor: "#ffffff",
    focusColor: "#14532d", focusable: true, focusVisible: true,
    focusOrder: 2, touchWidthPx: 200, touchHeightPx: 48,
    errorTextBn: "নাম লিখতে হবে", errorTextEn: "Name is required",
    errorNotColorOnly: true },
  { id: "hero", type: "image", altBn: "বিদ্যালয়ের ছবি",
    altEn: "Photo of the school" },
  { id: "confirm", type: "dialog", labelBn: "নিশ্চিত করুন",
    labelEn: "Confirm", foregroundColor: "#14231b",
    backgroundColor: "#ffffff", focusTrap: true, focusReturn: true },
  { id: "results", type: "table", labelBn: "ফলাফল",
    labelEn: "Results", foregroundColor: "#14231b",
    backgroundColor: "#ffffff", headerRow: true },
  { id: "note", type: "text", labelBn: "টীকা", labelEn: "Note",
    foregroundColor: "#3f5548", backgroundColor: "#ffffff" },
]);

const mockupSpec = () => ({
  slug: "checkout-screen", version: "1.0.0",
  titleBn: "পরিশোধ পর্দা", titleEn: "Checkout screen",
  purposeBn: "কোডের আগে বিন্যাস অনুমোদন",
  purposeEn: "Approve layout before code",
  changeKind: "new_screen", targetKey: "shop/checkout",
  screens: [{
    id: "checkout", titleBn: "পরিশোধ", titleEn: "Checkout",
    viewports: [
      { kind: "mobile", widthPx: 360, mobileStack: true },
      { kind: "desktop", widthPx: 1280 },
    ],
    states: ["ready", "empty", "loading", "error"],
    components: [
      { id: "head", type: "header", labelBn: "শিরোনাম",
        labelEn: "Heading" },
      { id: "pay", type: "button", labelBn: "পরিশোধ করুন",
        labelEn: "Pay now", touchTargetPx: 48 },
      { id: "empty", type: "empty_state", labelBn: "ঝুড়ি খালি",
        labelEn: "Basket is empty" },
    ],
  }],
});

test("716-740 chain: honest blocked ports, staff denied, member refused", async () => {
  const app = await createWiredApp(
    { loadModuleCode: false, rateLimit: false });
  try {
    const { port } = await app.start(0);
    const base = `http://127.0.0.1:${port}`;
    const owner = await makeUser(base, "zeta716owner");
    const tenant = await makeTenant(owner, "zeta716school");
    const student = await makeUser(base, "zeta716student");
    await addMember(owner, tenant, student, "member");

    // Accessibility: no report keeps the publish gate
    // closed (NO_REPORT, staticOnly, deviceVerified
    // false), a good declaration audits static-only and
    // the gate passes on that evidence, a member reads
    // the report but cannot audit, claim fields refuse,
    // and waive/audit/stats refuse the tenant admin
    // (reviewer/super-admin grants absent).
    const gateQuery = "?subjectType=theme&subjectId=school-theme"
      + "&subjectVersion=1.0.0";
    let res = await owner.client.get(
      `/api/v1/developer/accessibility-checks/publish-gate${gateQuery}`);
    assert.equal(res.status, 200, JSON.stringify(res.json));
    assert.equal(res.data.data.code, "NO_REPORT");
    assert.equal(res.data.data.publishable, false);
    assert.equal(res.data.data.staticOnly, true);
    assert.equal(res.data.data.deviceVerified, false);
    assert.equal(res.data.portsBound.staticOnly, true);
    assert.equal(res.data.portsBound.deviceVerified, false);
    res = await owner.client.post(
      "/api/v1/developer/accessibility-checks/audits", {
        subjectType: "theme", subjectId: "school-theme",
        subjectVersion: "1.0.0", elements: goodElements(),
      });
    assert.equal(res.status, 201, JSON.stringify(res.json));
    assert.equal(res.data.data.publishable, true);
    assert.equal(res.data.data.checks, 22);
    assert.equal(res.data.data.failed, 0);
    assert.equal(res.data.data.staticOnly, true);
    assert.equal(res.data.data.deviceVerified, false);
    assert.equal(res.data.data.screenReaderVerified, false);
    assert.equal(res.data.data.keyboardVerified, false);
    assert.equal(res.data.data.live, false);
    const reportId = res.data.data.reportId;
    res = await owner.client.get(
      `/api/v1/developer/accessibility-checks/publish-gate${gateQuery}`);
    assert.equal(res.data.data.code, "GATE_PASSED");
    assert.equal(res.data.data.critical, 0);
    res = await student.client.get(
      `/api/v1/developer/accessibility-checks/reports/${reportId}`);
    assert.equal(res.status, 200, JSON.stringify(res.json));
    assert.equal(res.data.data.deviceVerified, false);
    res = await student.client.post(
      "/api/v1/developer/accessibility-checks/audits", {
        subjectType: "theme", subjectId: "school-theme",
        subjectVersion: "1.0.0", elements: goodElements(),
      });
    assert.equal(res.status, 403, JSON.stringify(res.json));
    res = await owner.client.post(
      "/api/v1/developer/accessibility-checks/audits", {
        subjectType: "theme", subjectId: "school-theme",
        subjectVersion: "1.0.0", elements: goodElements(),
        role: "reviewer",
      });
    assert.equal(res.status, 400, JSON.stringify(res.json));
    assert.equal(res.error.code, "FORBIDDEN_FIELD");
    res = await owner.client.post(
      "/api/v1/developer/accessibility-checks/tasks/x/waive",
      { reason: "ছাড়ের কারণ লেখা আছে" });
    assert.equal(res.status, 403, JSON.stringify(res.json));
    res = await owner.client.get(
      "/api/v1/admin/developer/accessibility-checks/audit");
    assert.equal(res.status, 403, JSON.stringify(res.json));
    res = await owner.client.get(
      "/api/v1/admin/developer/accessibility-checks/stats");
    assert.equal(res.status, 403, JSON.stringify(res.json));

    // Mockup: criteria declare the image port unbound
    // and screenshot unavailable, a draft submits but
    // self review refuses and the gate stays closed,
    // attach answers honest IMAGE_PORT_UNBOUND with
    // screenshot null, audit/stats refuse the
    // developer, and a member cannot see the
    // unapproved draft at all.
    res = await owner.client.get("/api/v1/developer/mockup/criteria");
    assert.equal(res.status, 200, JSON.stringify(res.json));
    assert.equal(res.data.data.imagePort, "unbound_pending");
    assert.equal(res.data.data.screenshotAvailable, false);
    assert.equal(res.data.portsBound.imagePort, false);
    assert.equal(res.data.portsBound.screenshotAvailable, false);
    res = await owner.client.post(
      "/api/v1/developer/mockup", mockupSpec());
    assert.equal(res.status, 201, JSON.stringify(res.json));
    assert.equal(res.data.data.versions[0].status, "draft");
    assert.equal(res.data.data.versions[0].screenshot, null);
    assert.equal(res.data.data.versions[0].isScreenshot, false);
    assert.equal(res.data.data.gateAllowed, false);
    res = await owner.client.post(
      "/api/v1/developer/mockup/checkout-screen/versions/1.0.0/submit",
      {});
    assert.equal(res.status, 200, JSON.stringify(res.json));
    res = await owner.client.post(
      "/api/v1/developer/mockup/checkout-screen/versions/1.0.0/review",
      { decision: "approved" });
    assert.equal(res.status, 403, JSON.stringify(res.json));
    res = await owner.client.post(
      "/api/v1/developer/mockup/gate-check",
      { slug: "checkout-screen" });
    assert.equal(res.status, 409, JSON.stringify(res.json));
    assert.equal(res.error.code, "MOCKUP_NOT_APPROVED");
    res = await owner.client.post(
      "/api/v1/developer/mockup/checkout-screen/versions/1.0.0/image",
      {});
    assert.equal(res.status, 503, JSON.stringify(res.json));
    assert.equal(res.error.code, "IMAGE_PORT_UNBOUND");
    res = await owner.client.get("/api/v1/developer/mockup/admin/audit");
    assert.equal(res.status, 403, JSON.stringify(res.json));
    res = await owner.client.get("/api/v1/developer/mockup/admin/stats");
    assert.equal(res.status, 403, JSON.stringify(res.json));
    res = await student.client.get(
      "/api/v1/developer/mockup/checkout-screen");
    assert.equal(res.status, 404, JSON.stringify(res.json));
    res = await student.client.post(
      "/api/v1/developer/mockup", mockupSpec());
    assert.equal(res.status, 403, JSON.stringify(res.json));

    // QA strategy: policy declares execution unbound
    // and no pass without evidence, a plan drafts with
    // a not_executed case and declared-not-executed
    // coverage, submit works but review/sign-off refuse
    // the developer, recording a result on the
    // unapproved plan refuses and audit/stats refuse;
    // a member has no QA role.
    res = await owner.client.get("/api/v1/developer/qa-strategy/policy");
    assert.equal(res.status, 200, JSON.stringify(res.json));
    assert.equal(res.data.data.executionBound, false);
    assert.equal(res.data.data.passWithoutEvidenceAllowed, false);
    assert.equal(res.data.data.realUserDataAllowed, false);
    assert.equal(res.data.portsBound.executionPort, false);
    res = await owner.client.post("/api/v1/developer/qa-strategy/plans", {
      slug: "checkout-qa",
      titleBn: "চেকআউট পরীক্ষা-পরিকল্পনা",
      titleEn: "Checkout test plan",
      moduleSlug: "checkout", riskLevel: "high", flows: ["pay"],
      environments: ["ci", "staging"],
      entryCriteria: { flow_inventory: true, role_matrix: true,
        synthetic_data: true, environment_declared: true,
        rollback_declared: true, evidence_rules: true },
    });
    assert.equal(res.status, 201, JSON.stringify(res.json));
    assert.equal(res.data.data.state, "draft");
    res = await owner.client.post(
      "/api/v1/developer/qa-strategy/plans/checkout-qa/cases", {
        caseKey: "case-happy", titleBn: "সফল ক্ষেত্র",
        titleEn: "Happy case", flow: "pay", kind: "happy",
        level: "unit", locales: ["bn", "en"],
        viewports: ["mobile", "desktop"],
        rolesTested: ["member", "developer"],
        expectedBn: "প্রত্যাশিত ফল", expectedEn: "Expected result",
      });
    assert.equal(res.status, 201, JSON.stringify(res.json));
    res = await owner.client.get(
      "/api/v1/developer/qa-strategy/plans/checkout-qa/coverage");
    assert.equal(res.status, 200, JSON.stringify(res.json));
    assert.equal(res.data.data.executionBound, false);
    assert.equal(res.data.data.coverage.executed.executed, 0);
    assert.equal(res.data.data.coverage.executed.state, "not_executed");
    res = await owner.client.get(
      "/api/v1/developer/qa-strategy/plans/checkout-qa/gates");
    assert.equal(res.data.data.exitGate.met, false);
    res = await owner.client.post(
      "/api/v1/developer/qa-strategy/plans/checkout-qa/submit", {});
    assert.equal(res.status, 200, JSON.stringify(res.json));
    res = await owner.client.post(
      "/api/v1/developer/qa-strategy/plans/checkout-qa/review",
      { decision: "approved" });
    assert.equal(res.status, 403, JSON.stringify(res.json));
    res = await owner.client.post(
      "/api/v1/developer/qa-strategy/plans/checkout-qa/sign-off",
      { note: "সাইন-অফের নোট" });
    assert.equal(res.status, 403, JSON.stringify(res.json));
    res = await owner.client.post(
      "/api/v1/developer/qa-strategy/plans/checkout-qa/cases/case-happy/result",
      { result: "passed", evidenceRef: "ci/run-1" });
    assert.notEqual(res.status, 200, JSON.stringify(res.json));
    res = await owner.client.get(
      "/api/v1/developer/qa-strategy/plans/checkout-qa/cases");
    assert.equal(res.data.data.cases[0].status, "not_executed");
    res = await owner.client.get(
      "/api/v1/admin/developer/qa-strategy/audit");
    assert.equal(res.status, 403, JSON.stringify(res.json));
    res = await owner.client.get(
      "/api/v1/admin/developer/qa-strategy/stats");
    assert.equal(res.status, 403, JSON.stringify(res.json));
    res = await student.client.get("/api/v1/developer/qa-strategy/policy");
    assert.equal(res.status, 403, JSON.stringify(res.json));

    // Automated testing: a declarative suite registers
    // with executesCode false, a run stays pending with
    // null verdict/counts/coverage and runner_unbound,
    // the merge gate and coverage stay closed/unavailable,
    // quarantine and audit/stats refuse the developer,
    // and a member has no testing role.
    res = await owner.client.post("/api/v1/developer/testing/suites", {
      slug: "core-flow", titleBn: "মূল প্রবাহ", titleEn: "Core flow",
      target: { type: "module", ref: "developer-testing" },
      cases: [
        { caseId: "login-ok", titleBn: "লগইন", titleEn: "Login",
          kind: "e2e", critical: true },
        { caseId: "pay-ok", titleBn: "অর্থ", titleEn: "Payment",
          kind: "api", critical: true },
      ],
    });
    assert.equal(res.status, 201, JSON.stringify(res.json));
    assert.equal(res.data.data.executesCode, false);
    assert.equal(res.data.data.runnerBound, false);
    const suiteId = res.data.data.suiteId;
    res = await owner.client.post(
      `/api/v1/developer/testing/suites/${suiteId}/runs`,
      { trigger: "ci" });
    assert.equal(res.status, 201, JSON.stringify(res.json));
    assert.equal(res.data.data.status, "pending");
    assert.equal(res.data.data.verdict, null);
    assert.equal(res.data.data.counts, null);
    assert.equal(res.data.data.coverage, null);
    assert.equal(res.data.data.reason, "runner_unbound");
    assert.equal(res.data.portsBound.runner, false);
    res = await owner.client.get(
      `/api/v1/developer/testing/suites/${suiteId}/gate`);
    assert.equal(res.data.data.canMerge, false);
    assert.equal(res.data.data.reason, "run_pending");
    res = await owner.client.get(
      `/api/v1/developer/testing/suites/${suiteId}/coverage`);
    assert.equal(res.data.data.coverage, null);
    assert.equal(res.data.data.coverageState, "unavailable");
    res = await owner.client.get("/api/v1/developer/testing/status");
    assert.equal(res.data.data.runnerState, "unbound");
    assert.equal(res.data.data.executesCode, false);
    res = await owner.client.post(
      `/api/v1/admin/developer/testing/suites/${suiteId}/cases/login-ok/quarantine`,
      { note: "অস্থির পরীক্ষা আলাদা করুন" });
    assert.equal(res.status, 403, JSON.stringify(res.json));
    res = await owner.client.get("/api/v1/admin/developer/testing/audit");
    assert.equal(res.status, 403, JSON.stringify(res.json));
    res = await owner.client.get("/api/v1/admin/developer/testing/stats");
    assert.equal(res.status, 403, JSON.stringify(res.json));
    res = await student.client.get("/api/v1/developer/testing/status");
    assert.equal(res.status, 403, JSON.stringify(res.json));

    // Regression: a pre-release suite with a case runs
    // not_run with real zero counts, baseline refuses
    // the developer, the release gate stays closed
    // fail-closed, audit/stats refuse, and a member has
    // no regression role.
    res = await owner.client.post("/api/v1/developer/regression/suites", {
      subjectId: "sub-1", version: "1.0.0", tier: "pre_release",
      titleBn: "প্রকাশ-পূর্ব দল", titleEn: "Pre-release suite",
    });
    assert.equal(res.status, 201, JSON.stringify(res.json));
    const regSuiteId = res.data.data.suiteId;
    res = await owner.client.post(
      `/api/v1/developer/regression/suites/${regSuiteId}/cases`, {
        caseId: "login-flow", titleBn: "লগইন", titleEn: "Login",
        severity: "critical", defectRef: "defect-1",
      });
    assert.equal(res.status, 201, JSON.stringify(res.json));
    res = await owner.client.post(
      `/api/v1/developer/regression/suites/${regSuiteId}/run`, {});
    assert.equal(res.status, 201, JSON.stringify(res.json));
    assert.equal(res.data.data.verdict, "not_run");
    assert.equal(res.data.data.runnerBound, false);
    assert.deepEqual(res.data.data.counts,
      { passed: 0, failed: 0, skipped: 0, total: 0 });
    assert.equal(res.data.portsBound.runner, false);
    const regRunId = res.data.data.runId;
    res = await owner.client.post(
      `/api/v1/developer/regression/suites/${regSuiteId}/baseline`,
      { runId: regRunId });
    assert.equal(res.status, 403, JSON.stringify(res.json));
    res = await owner.client.get(
      "/api/v1/developer/regression/subjects/sub-1/1.0.0/release-gate");
    assert.equal(res.status, 200, JSON.stringify(res.json));
    assert.equal(res.data.data.canRelease, false);
    assert.equal(res.data.data.runnerBound, false);
    res = await owner.client.get(
      "/api/v1/admin/developer/regression/audit");
    assert.equal(res.status, 403, JSON.stringify(res.json));
    res = await owner.client.get(
      "/api/v1/admin/developer/regression/stats");
    assert.equal(res.status, 403, JSON.stringify(res.json));
    res = await student.client.get(
      "/api/v1/developer/regression/subjects/sub-1/1.0.0/release-gate");
    assert.equal(res.status, 403, JSON.stringify(res.json));
  } finally { await app.close(); }
});
