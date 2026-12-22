/**
 * Steps 741-765 coordinator merge regression: role
 * verification, defect list, release process,
 * incident handling, alerting — 86 operations
 * mounted once under developer/platform, membership
 * and child-safety age band/class re-read per
 * request (unknown age is never proven adult), staff
 * grant absent = denied (no tenant user is a
 * super_admin, qa, architect, reviewer, security
 * reviewer, incident commander, child-safety
 * officer or ops manager; grant decisions, defect
 * triage/verify/waive, release approval, commander
 * work, child-safety clearance, postmortem approval,
 * alert rule writes and audit/stats all refuse
 * tenant users), no audit sink port exists in these
 * modules (internal append-only audit, auditChain
 * false), and authority/verification/evidence/
 * notification/signal ports honestly unbound (verify
 * always denies authority_unbound with
 * evidenceVerified false, publish gate fail-closed,
 * delivery declarative with live false, notifications
 * not_sent with the child-safety severity floor
 * held, health unknown with null values). Exact and
 * parameter-pattern collisions against the live
 * surface and internally were counted zero, so no
 * family needed a prefix. Every assertion runs over
 * real HTTP through createWiredApp, in-memory; live
 * PostgreSQL migration/RLS is NOT proven here.
 * Customers 0, revenue 0, pilot 0.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { createWiredApp } from "../wiring.js";
import {
  ROLE_VERIFICATION_ROUTE_PERMISSIONS,
  DEFECT_LIST_ROUTE_PERMISSIONS,
  RELEASE_PROCESS_ROUTE_PERMISSIONS,
  INCIDENT_HANDLING_ROUTE_PERMISSIONS,
  ALERTING_ROUTE_PERMISSIONS,
} from "../wiring-steps-0741-0765.js";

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
  ...Object.entries(ROLE_VERIFICATION_ROUTE_PERMISSIONS),
  ...Object.entries(DEFECT_LIST_ROUTE_PERMISSIONS),
  ...Object.entries(RELEASE_PROCESS_ROUTE_PERMISSIONS),
  ...Object.entries(INCIDENT_HANDLING_ROUTE_PERMISSIONS),
  ...Object.entries(ALERTING_ROUTE_PERMISSIONS),
].map(([key, permission]) => {
  const [method, path] = key.split(" ");
  return [method, path, permission];
});

test("741-765 routes mounted once with exact gates; anonymous refused", async () => {
  assert.equal(
    Object.keys(ROLE_VERIFICATION_ROUTE_PERMISSIONS).length, 11);
  assert.equal(
    Object.keys(DEFECT_LIST_ROUTE_PERMISSIONS).length, 21);
  assert.equal(
    Object.keys(RELEASE_PROCESS_ROUTE_PERMISSIONS).length, 19);
  assert.equal(
    Object.keys(INCIDENT_HANDLING_ROUTE_PERMISSIONS).length, 22);
  assert.equal(
    Object.keys(ALERTING_ROUTE_PERMISSIONS).length, 13);
  assert.equal(new Set(ALL.map(([m, p]) => `${m} ${p}`)).size, 86);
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
    assert.ok(summary.wired.includes("platform"), "platform");
    for (const phantom of ["role-verification", "defect-list",
      "release-process", "incident-handling", "alerting"])
      assert.ok(!summary.wired.includes(phantom), phantom);
    assert.deepEqual(summary.noEntry, []);
    assert.equal(summary.discovered, 49); // no new top-level module
    assert.equal(app.router.size, 3804); // +32 steps 991-1000, +86 steps 966-990, +115 steps 941-965, +120 steps 916-940, +106 steps 891-915, +94 steps 866-890, +98 steps 841-865, +96 steps 816-840, +93 steps 791-815, +69 steps 766-790, 2809 + 86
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
    assert.deepEqual(
      app.services.roleVerificationWiring.portsBound,
      { authorityVerifier: false, evidenceVerified: false,
        superAdmin: false, staffGrant: false,
        internalAudit: true, auditChain: false });
    assert.deepEqual(app.services.defectListWiring.portsBound,
      { verificationPort: false, qa: false, architect: false,
        reviewer: false, securityReviewer: false,
        superAdmin: false, staffGrant: false,
        internalAudit: true, auditChain: false });
    assert.deepEqual(
      app.services.releaseProcessWiring.portsBound,
      { evidencePort: false, live: false, reviewer: false,
        securityReviewer: false, superAdmin: false,
        staffGrant: false, internalAudit: true,
        auditChain: false });
    assert.deepEqual(
      app.services.incidentHandlingWiring.portsBound,
      { notificationPort: false, incidentCommander: false,
        securityReviewer: false, childSafetyOfficer: false,
        superAdmin: false, staffGrant: false,
        internalAudit: true, auditChain: false });
    assert.deepEqual(app.services.alertingWiring.portsBound,
      { signalPort: false, notificationPort: false,
        opsManager: false, superAdmin: false,
        staffGrant: false, internalAudit: true,
        auditChain: false });
  } finally { await app.close(); }
});

test("741-765 chain: honest blocked ports, staff denied, member refused", async () => {
  const app = await createWiredApp(
    { loadModuleCode: false, rateLimit: false });
  try {
    const { port } = await app.start(0);
    const base = `http://127.0.0.1:${port}`;
    const owner = await makeUser(base, "zeta741owner");
    const tenant = await makeTenant(owner, "zeta741school");
    const student = await makeUser(base, "zeta741student");
    await addMember(owner, tenant, student, "member");

    // Role verification: a grant request stays pending
    // with evidenceVerified false, verify always denies
    // (authority_unbound), decisions and audit/stats
    // refuse the tenant member (no super_admin), a
    // claim field refuses, and a plain member can read
    // the matrix but only verify themselves.
    let res = await owner.client.post(
      "/api/v1/developer/role-verification/grants", {
        grantRole: "reviewer", scope: "theme",
        validityDays: 90,
        justification: "থিম পর্যালোচনার অভিজ্ঞতা আছে",
        evidenceRef: "evidence-1",
      });
    assert.equal(res.status, 201, JSON.stringify(res.json));
    assert.equal(res.data.data.status, "pending");
    assert.equal(res.data.data.evidenceVerified, false);
    assert.equal(res.data.data.authorityBound, false);
    assert.equal(res.data.portsBound.authorityVerifier, false);
    const grantId = res.data.data.grantId;
    res = await owner.client.post(
      "/api/v1/developer/role-verification/verify",
      { grantRole: "reviewer", scope: "theme" });
    assert.equal(res.status, 200, JSON.stringify(res.json));
    assert.equal(res.data.data.granted, false);
    assert.equal(res.data.data.reason, "authority_unbound");
    assert.equal(res.data.data.authorityBound, false);
    for (const action of ["approve", "reject", "revoke"]) {
      res = await owner.client.post(
        `/api/v1/developer/role-verification/grants/${grantId}/${action}`,
        { reason: "সিদ্ধান্তের কারণ" });
      assert.equal(res.status, 403, `${action}: ${JSON.stringify(res.json)}`);
    }
    res = await owner.client.post(
      "/api/v1/developer/role-verification/grants", {
        grantRole: "qa_reviewer", scope: "all",
        validityDays: 30, justification: "কারণ লেখা আছে",
        role: "super_admin",
      });
    assert.equal(res.status, 400, JSON.stringify(res.json));
    assert.equal(res.error.code, "FORBIDDEN_FIELD");
    res = await owner.client.get(
      "/api/v1/admin/developer/role-verification/audit");
    assert.equal(res.status, 403, JSON.stringify(res.json));
    res = await owner.client.get(
      "/api/v1/admin/developer/role-verification/stats");
    assert.equal(res.status, 403, JSON.stringify(res.json));
    res = await student.client.get(
      "/api/v1/developer/role-verification/matrix");
    assert.equal(res.status, 200, JSON.stringify(res.json));
    assert.equal(res.data.data.authorityBound, false);
    res = await student.client.post(
      "/api/v1/developer/role-verification/verify",
      { subjectId: owner.id, grantRole: "reviewer" });
    assert.equal(res.status, 403, JSON.stringify(res.json));

    // Defect list: policy declares verification unbound,
    // a critical money defect blocks the publish gate
    // fail-closed (and an unregistered scope too),
    // triage/verify-close/waive and audit/stats refuse
    // the tenant developer, and a member has no role.
    res = await owner.client.get("/api/v1/developer/defect-list/policy");
    assert.equal(res.status, 200, JSON.stringify(res.json));
    assert.equal(res.data.data.verificationBound, false);
    assert.equal(res.data.portsBound.verificationPort, false);
    res = await owner.client.get(
      "/api/v1/developer/defect-list/publish-gate?releaseSlug=rel-1");
    assert.equal(res.status, 200, JSON.stringify(res.json));
    assert.equal(res.data.data.met, false);
    assert.equal(res.data.data.reasons[0].code, "scope_unregistered");
    res = await owner.client.post("/api/v1/developer/defect-list/defects", {
      titleBn: "অর্থ কাটা দুবার", titleEn: "Money charged twice",
      moduleSlug: "checkout", flowSlug: "pay",
      releaseSlug: "rel-1", category: "money",
      severity: "critical",
      stepsToReproduce: "১. পেমেন্ট করুন ২. আবার চেষ্টা করুন",
      expectedResult: "একবার কাটবে",
      actualResult: "দুবার কেটেছে",
    });
    assert.equal(res.status, 201, JSON.stringify(res.json));
    assert.equal(res.data.data.state, "new");
    assert.equal(res.data.data.blocking, true);
    const defectId = res.data.data.defectId;
    res = await owner.client.get(
      "/api/v1/developer/defect-list/publish-gate?releaseSlug=rel-1");
    assert.equal(res.data.data.met, false);
    assert.equal(res.data.data.blocking, 1);
    assert.equal(res.data.data.verificationBound, false);
    res = await owner.client.post(
      `/api/v1/developer/defect-list/defects/${defectId}/triage`,
      { assigneeId: owner.id });
    assert.equal(res.status, 403, JSON.stringify(res.json));
    res = await owner.client.post(
      `/api/v1/developer/defect-list/defects/${defectId}/verify-close`,
      { retestRef: "retest/1", regressionRef: "regression/1" });
    assert.equal(res.status, 403, JSON.stringify(res.json));
    res = await owner.client.post(
      `/api/v1/developer/defect-list/defects/${defectId}/waive`,
      { reason: "মওকুফের কারণ" });
    assert.equal(res.status, 403, JSON.stringify(res.json));
    res = await owner.client.get(
      "/api/v1/admin/developer/defect-list/audit");
    assert.equal(res.status, 403, JSON.stringify(res.json));
    res = await owner.client.get(
      "/api/v1/admin/developer/defect-list/stats");
    assert.equal(res.status, 403, JSON.stringify(res.json));
    res = await student.client.get("/api/v1/developer/defect-list/policy");
    assert.equal(res.status, 403, JSON.stringify(res.json));

    // Release process: a candidate drafts with live
    // false and appliedCount null, a non-independent
    // gate attests without evidence verification, an
    // independent gate and approval refuse the tenant
    // developer, rollout cannot start, audit/stats
    // refuse, and a member has no role.
    res = await owner.client.post(
      "/api/v1/developer/release-process/candidates", {
        releaseId: "rel-1", version: "2.0.0",
        rollbackVersion: "1.9.0", titleBn: "নতুন প্রকাশ",
        titleEn: "New release", notesBn: "পরিবর্তনের বিবরণ",
        notesEn: "Change details", sourceCommit: "abc1234",
        contentHash: "a".repeat(64), hasMigration: true,
        backwardCompatible: true, stages: [5, 25, 100],
      });
    assert.equal(res.status, 201, JSON.stringify(res.json));
    assert.equal(res.data.data.state, "draft");
    assert.equal(res.data.data.delivery.live, false);
    assert.equal(res.data.data.delivery.appliedCount, null);
    assert.equal(res.data.data.checklist.evidencePortBound, false);
    assert.equal(res.data.portsBound.evidencePort, false);
    assert.equal(res.data.portsBound.live, false);
    res = await owner.client.post(
      "/api/v1/developer/release-process/candidates/rel-1/gates/automated_tests",
      { outcome: "passed", evidenceRef: "evidence/tests-1" });
    assert.equal(res.status, 200, JSON.stringify(res.json));
    const gate = res.data.data.checklist.gates
      .find((g) => g.gate === "automated_tests");
    assert.equal(gate.status, "passed");
    assert.equal(gate.evidenceVerified, false);
    res = await owner.client.post(
      "/api/v1/developer/release-process/candidates/rel-1/gates/security_scan",
      { outcome: "passed", evidenceRef: "evidence/scan-1" });
    assert.equal(res.status, 403, JSON.stringify(res.json));
    res = await owner.client.post(
      "/api/v1/developer/release-process/candidates/rel-1/submit", {});
    assert.notEqual(res.status, 200, JSON.stringify(res.json));
    res = await owner.client.post(
      "/api/v1/developer/release-process/candidates/rel-1/approve",
      { slot: "release" });
    assert.equal(res.status, 403, JSON.stringify(res.json));
    res = await owner.client.post(
      "/api/v1/developer/release-process/candidates/rel-1/rollout/start",
      {});
    assert.notEqual(res.status, 200, JSON.stringify(res.json));
    res = await owner.client.get(
      "/api/v1/developer/release-process/candidates/rel-1");
    assert.equal(res.data.data.delivery.live, false);
    assert.notEqual(res.data.data.state, "rolling_out");
    res = await owner.client.get(
      "/api/v1/admin/developer/release-process/audit");
    assert.equal(res.status, 403, JSON.stringify(res.json));
    res = await owner.client.get(
      "/api/v1/admin/developer/release-process/stats");
    assert.equal(res.status, 403, JSON.stringify(res.json));
    res = await student.client.get(
      "/api/v1/developer/release-process/candidates");
    assert.equal(res.status, 403, JSON.stringify(res.json));

    // Incident handling: a child-safety incident opened
    // at low is floored to high with clearance pending
    // and notification not_sent/port_unbound, commander
    // assignment, transition, clearance and audit/stats
    // refuse tenant support, the public status hides
    // the child incident, and a member has no role.
    res = await owner.client.post("/api/v1/platform/incidents", {
      title: "শিশু-নিরাপত্তা প্রতিবেদন",
      summary: "পর্যালোচনা দরকার এমন প্রতিবেদন এসেছে।",
      category: "child_safety", severity: "low",
    });
    assert.equal(res.status, 201, JSON.stringify(res.json));
    assert.equal(res.data.data.status, "reported");
    assert.equal(res.data.data.severity, "high");
    assert.equal(res.data.data.declaredSeverity, "low");
    assert.equal(res.data.data.notification.status, "not_sent");
    assert.equal(res.data.data.notification.reason, "port_unbound");
    assert.equal(res.data.portsBound.notificationPort, false);
    const incidentId = res.data.data.incidentId ?? res.data.data.id;
    res = await owner.client.post(
      `/api/v1/platform/incidents/${incidentId}/commander`,
      { commanderId: owner.id });
    assert.equal(res.status, 403, JSON.stringify(res.json));
    res = await owner.client.post(
      `/api/v1/platform/incidents/${incidentId}/transition`,
      { to: "triaged", note: "দায়িত্ব নিলাম।" });
    assert.equal(res.status, 409, JSON.stringify(res.json));
    res = await owner.client.post(
      `/api/v1/platform/incidents/${incidentId}/child-safety-clearance`,
      { note: "ছাড়পত্রের নোট" });
    assert.equal(res.status, 403, JSON.stringify(res.json));
    res = await owner.client.get("/api/v1/platform/incidents/status");
    assert.equal(res.status, 200, JSON.stringify(res.json));
    assert.ok(!JSON.stringify(res.data.data)
      .includes("শিশু-নিরাপত্তা প্রতিবেদন"));
    res = await owner.client.get(
      "/api/v1/admin/platform/incidents/audit");
    assert.equal(res.status, 403, JSON.stringify(res.json));
    res = await owner.client.get(
      "/api/v1/admin/platform/incidents/stats");
    assert.equal(res.status, 403, JSON.stringify(res.json));
    res = await student.client.get("/api/v1/platform/incidents");
    assert.equal(res.status, 403, JSON.stringify(res.json));

    // Alerting: health is honestly unknown with no
    // rules and unbound ports, rule writes refuse the
    // tenant operator (no ops_manager), evaluate-all
    // invents no signal, audit/stats refuse, and a
    // member has no role.
    res = await owner.client.get("/api/v1/platform/alerting/health");
    assert.equal(res.status, 200, JSON.stringify(res.json));
    assert.equal(res.data.data.signalBound, false);
    assert.equal(res.data.data.total, 0);
    assert.equal(res.data.portsBound.signalPort, false);
    assert.equal(res.data.portsBound.notificationPort, false);
    res = await owner.client.put(
      "/api/v1/admin/platform/alerting/rules/api-errors", {
        name: "API ত্রুটির হার", signalType: "error_rate_bps",
        sourceRef: "api-main", warningThreshold: 500,
        criticalThreshold: 1000, enabled: true,
        reason: "প্রথম নিয়ম",
      });
    assert.equal(res.status, 403, JSON.stringify(res.json));
    res = await owner.client.post("/api/v1/platform/alerting/evaluate-all",
      {});
    assert.equal(res.status, 200, JSON.stringify(res.json));
    res = await owner.client.get("/api/v1/platform/alerting/summary");
    assert.equal(res.status, 200, JSON.stringify(res.json));
    assert.equal(res.data.data.signalBound, false);
    res = await owner.client.get("/api/v1/platform/alerting/alerts");
    assert.equal(res.status, 200, JSON.stringify(res.json));
    assert.equal(res.data.data.total, 0);
    res = await owner.client.get(
      "/api/v1/admin/platform/alerting/audit");
    assert.equal(res.status, 403, JSON.stringify(res.json));
    res = await owner.client.get(
      "/api/v1/admin/platform/alerting/stats");
    assert.equal(res.status, 403, JSON.stringify(res.json));
    res = await student.client.get("/api/v1/platform/alerting/health");
    assert.equal(res.status, 403, JSON.stringify(res.json));
  } finally { await app.close(); }
});
