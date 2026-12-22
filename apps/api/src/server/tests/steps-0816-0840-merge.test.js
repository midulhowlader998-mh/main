/**
 * Steps 816-840 coordinator merge regression: load
 * test, security audit, privacy, data deletion,
 * data export — 96 operations mounted once under
 * platform, membership and child-safety age band/
 * class re-read per request (unknown age is never
 * proven adult, so privacy optional consent stays
 * blocked for child/unknown-age accounts and
 * legalAdvice stays false), staff grant never bound
 * or minted from a self-claimed identity = denied
 * (no tenant user is a super_admin, qa, verifier,
 * auditor, privacy_ops, module_owner or
 * ops_observer; capacity approval, audit scan/
 * check/close, purpose/notice writing and request
 * queue/fulfil, deletion approval/execution and
 * export audit/stats all refuse tenant users), no
 * audit sink port exists in these modules (internal
 * append-only audit, auditChain false), and runner/
 * scanner/identity/fulfilment/notification/
 * deletion-executor/collector/storage/delivery
 * ports honestly unbound (runs not_executed with
 * capacity unknown, automated checks unknown with
 * secureClaim false, identity unknown with nothing
 * fulfilled or sent, deletion pending and
 * not_deleted, export pending with download honest
 * 503). Exact, parameter-pattern and literal/
 * parameter overlap collisions against the live
 * surface were counted zero, so no family needed a
 * prefix; internally one literal/parameter overlap
 * (privacy requests/queue against requests/:id) is
 * resolved by literal-first mounting, proven below
 * by the queue refusing as staff work, never as an
 * id lookup. Every assertion runs over real HTTP
 * through createWiredApp, in-memory; the privacy
 * purpose/notice and the deletion approval are
 * seeded through the host service seam only so the
 * consent/deletion gates can be reached over HTTP
 * (no staff grant is bound for any tenant user by
 * that seeding). Live PostgreSQL migration/RLS is
 * NOT proven here. Customers 0, revenue 0, pilot 0.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { createWiredApp } from "../wiring.js";
import {
  LOAD_TEST_ROUTE_PERMISSIONS,
  SECURITY_AUDIT_ROUTE_PERMISSIONS,
  PRIVACY_ROUTE_PERMISSIONS,
  DATA_DELETION_ROUTE_PERMISSIONS,
  DATA_EXPORT_ROUTE_PERMISSIONS,
} from "../wiring-steps-0816-0840.js";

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
  ...Object.entries(LOAD_TEST_ROUTE_PERMISSIONS),
  ...Object.entries(SECURITY_AUDIT_ROUTE_PERMISSIONS),
  ...Object.entries(PRIVACY_ROUTE_PERMISSIONS),
  ...Object.entries(DATA_DELETION_ROUTE_PERMISSIONS),
  ...Object.entries(DATA_EXPORT_ROUTE_PERMISSIONS),
].map(([key, permission]) => {
  const [method, path] = key.split(" ");
  return [method, path, permission];
});

test("816-840 routes mounted once with exact gates; anonymous refused", async () => {
  assert.equal(
    Object.keys(LOAD_TEST_ROUTE_PERMISSIONS).length, 17);
  assert.equal(
    Object.keys(SECURITY_AUDIT_ROUTE_PERMISSIONS).length, 23);
  assert.equal(
    Object.keys(PRIVACY_ROUTE_PERMISSIONS).length, 29);
  assert.equal(
    Object.keys(DATA_DELETION_ROUTE_PERMISSIONS).length, 17);
  assert.equal(
    Object.keys(DATA_EXPORT_ROUTE_PERMISSIONS).length, 10);
  assert.equal(new Set(ALL.map(([m, p]) => `${m} ${p}`)).size, 96);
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
    for (const phantom of ["load-test", "security-audit",
      "privacy", "data-deletion", "data-export"])
      assert.ok(!summary.wired.includes(phantom), phantom);
    assert.deepEqual(summary.noEntry, []);
    assert.equal(summary.discovered, 49); // no new top-level module
    assert.equal(app.router.size, 3804); // +32 steps 991-1000, +86 steps 966-990, +115 steps 941-965, +120 steps 916-940, +106 steps 891-915, +94 steps 866-890, +98 steps 841-865, 3057 + 96
    assert.deepEqual(ALL.filter(([m]) => m === "DELETE"),
      [["DELETE",
        "/api/v1/platform/data-export/jobs/:exportId",
        "tenant.resource.read"]]);

    const { port } = await app.start(0);
    const base = `http://127.0.0.1:${port}`;
    const anon = new Client(base);
    for (const [method, path] of ALL) {
      const concrete = path.replace(/:[A-Za-z]+/g, "x");
      const res = await anon.req(method, concrete,
        { body: method === "GET" ? undefined : {} });
      assert.equal(res.status, 401, `${method} ${path}: ${res.status}`);
    }
    assert.deepEqual(app.services.loadTestWiring.portsBound,
      { runnerPort: false, qa: false, verifier: false,
        superAdmin: false, staffGrant: false,
        internalAudit: true, auditChain: false });
    assert.deepEqual(app.services.securityAuditWiring.portsBound,
      { scannerPort: false, auditor: false, verifier: false,
        superAdmin: false, staffGrant: false,
        internalAudit: true, auditChain: false });
    assert.deepEqual(app.services.privacyWiring.portsBound,
      { identityPort: false, fulfilmentPort: false,
        notificationPort: false, privacyOps: false,
        moduleOwner: false, superAdmin: false,
        staffGrant: false, internalAudit: true,
        auditChain: false });
    assert.deepEqual(app.services.dataDeletionWiring.portsBound,
      { deletionExecutorPort: false, privacyOps: false,
        superAdmin: false, staffGrant: false,
        internalAudit: true, auditChain: false });
    assert.deepEqual(app.services.dataExportWiring.portsBound,
      { collectorPort: false, storagePort: false,
        deliveryPort: false, opsObserver: false,
        superAdmin: false, staffGrant: false,
        internalAudit: true, auditChain: false });
  } finally { await app.close(); }
});

test("816-840 chain: honest blocked ports, staff denied, member limits", async () => {
  const app = await createWiredApp(
    { loadModuleCode: false, rateLimit: false });
  try {
    const { port } = await app.start(0);
    const base = `http://127.0.0.1:${port}`;
    const owner = await makeUser(base, "zeta816owner");
    const tenant = await makeTenant(owner, "zeta816school");
    const student = await makeUser(base, "zeta816student");
    await addMember(owner, tenant, student, "member");

    // Load test: a member cannot create a plan, the
    // tenant admin can; the run stays not_executed
    // (runner unbound, metrics null), capacity stays
    // unknown with no claim, check/approve/
    // conditional-accept/block/revoke and audit/
    // stats refuse (no qa/verifier grant), a role
    // claim refuses.
    const plan = {
      planKey: "checkout-load",
      titleBn: "চেকআউট বোঝা পরীক্ষা", titleEn: "Checkout load test",
      objectiveBn: "চেকআউট সেবা কত বোঝা নিতে পারে তা মাপা",
      objectiveEn: "Measure how much load checkout can carry",
      scenarioBn: "কৃত্রিম ক্রেতা একসঙ্গে চেকআউট করেন",
      scenarioEn: "Synthetic buyers check out concurrently",
      successCriteriaBn: "ভুলের হার ও p95 সীমার মধ্যে থাকে",
      successCriteriaEn: "Error rate and p95 stay within thresholds",
      subjectVersion: "v1", environment: "staging",
      workloadModel: "ramp", targetService: "checkout-api",
      plannedConcurrency: 200, plannedRps: 400,
      plannedDurationSeconds: 600,
      thresholds: { maxErrorRatePct: 1, maxP95Ms: 800,
        minThroughputRps: 300 },
      ownTenantOnly: true, syntheticDataOnly: true,
      authorizationRef: "auth-ref-1", abortErrorRatePct: 5 };
    let res = await student.client.post(
      "/api/v1/platform/load-test/plans", plan);
    assert.equal(res.status, 403, JSON.stringify(res.json));
    res = await owner.client.post(
      "/api/v1/platform/load-test/plans", plan);
    assert.equal(res.status, 201, JSON.stringify(res.json));
    assert.equal(res.data.data.status, "planned");
    assert.equal(res.data.data.capacity, "unknown");
    assert.equal(res.data.data.capacityProven, false);
    assert.equal(res.data.data.capacityClaim, null);
    assert.equal(res.data.portsBound.runnerPort, false);
    assert.equal(res.data.portsBound.staffGrant, false);
    res = await owner.client.post(
      "/api/v1/platform/load-test/plans/checkout-load/runs",
      { idempotencyKey: "k1" });
    assert.equal(res.status, 201, JSON.stringify(res.json));
    assert.equal(res.data.data.run.status, "not_executed");
    assert.equal(res.data.data.run.reason, "runner_unbound");
    assert.equal(res.data.data.run.metrics, null);
    res = await student.client.get(
      "/api/v1/platform/load-test/plans/checkout-load/capacity-check");
    assert.equal(res.status, 200, JSON.stringify(res.json));
    assert.equal(res.data.data.capacity, "unknown");
    assert.equal(res.data.data.capacityProven, false);
    assert.equal(res.data.data.capacityClaim, null);
    assert.equal(res.data.data.runnerBound, false);
    for (const action of ["check", "approve",
      "conditional-accept", "block", "revoke"]) {
      res = await owner.client.post(
        `/api/v1/platform/load-test/plans/checkout-load/${action}`,
        action === "conditional-accept" ? { reason: "শর্ত" } : {});
      assert.equal(res.status, 403,
        `${action}: ${JSON.stringify(res.json)}`);
    }
    for (const p of ["audit", "stats"]) {
      res = await owner.client.get(
        `/api/v1/admin/platform/load-test/${p}`);
      assert.equal(res.status, 403, `${p}: ${JSON.stringify(res.json)}`);
    }
    res = await owner.client.post("/api/v1/platform/load-test/plans",
      { ...plan, planKey: "x-load", role: "qa" });
    assert.equal(res.status, 400, JSON.stringify(res.json));
    assert.equal(res.error.code, "FORBIDDEN_FIELD");

    // Security audit: a member cannot create a run,
    // the tenant admin can (not_audited, secureClaim
    // false, no certification); scan/check/close/
    // block and audit/stats refuse (no auditor/
    // verifier grant, scanner unbound so automated
    // checks stay unknown), the gate stays closed.
    const def = {
      runKey: "platform-audit", titleBn: "প্ল্যাটফর্ম নিরীক্ষা",
      titleEn: "Platform audit",
      scopeBn: "অনুমতি, ভাড়াটে বিচ্ছিন্নতা ও গোপন-তথ্যের পথ",
      scopeEn: "Authorization, tenant isolation and secret handling paths",
      excludedBn: "বাইরের নিরীক্ষা ও মোবাইল অ্যাপ বাদ",
      excludedEn: "External audit and mobile apps excluded",
      subjectVersion: "1.2.0", checklistVersion: "v1",
      scopeItems: ["identity", "billing"] };
    res = await student.client.post(
      "/api/v1/platform/security-audit/runs", def);
    assert.equal(res.status, 403, JSON.stringify(res.json));
    res = await owner.client.post(
      "/api/v1/platform/security-audit/runs", def);
    assert.equal(res.status, 201, JSON.stringify(res.json));
    assert.equal(res.data.data.status, "not_audited");
    assert.equal(res.data.data.secureClaim, false);
    assert.equal(res.data.data.externalAudit, false);
    assert.equal(res.data.data.certification, null);
    assert.equal(res.data.portsBound.scannerPort, false);
    res = await student.client.get(
      "/api/v1/platform/security-audit/runs/platform-audit/report");
    assert.equal(res.status, 200, JSON.stringify(res.json));
    assert.equal(res.data.data.verdict, "not_audited");
    assert.equal(res.data.data.secureClaim, false);
    assert.equal(res.data.data.gateAllowed, false);
    for (const [action, body] of [
      ["scan", {}],
      ["checks", { category: "authorization", result: "pass",
        evidenceRef: "check:x-1", noteBn: "হাতে যাচাই",
        noteEn: "Checked by hand" }],
      ["close", {}], ["block", {}], ["revoke-close", {}],
    ]) {
      res = await owner.client.post(
        `/api/v1/platform/security-audit/runs/platform-audit/${action}`,
        body);
      assert.equal(res.status, 403,
        `${action}: ${JSON.stringify(res.json)}`);
    }
    res = await student.client.get(
      "/api/v1/platform/security-audit/runs/platform-audit/gate-check");
    assert.equal(res.status, 200, JSON.stringify(res.json));
    assert.equal(res.data.data.gateAllowed, false);
    assert.equal(res.data.data.secureClaim, false);
    for (const p of ["audit", "stats"]) {
      res = await owner.client.get(
        `/api/v1/admin/platform/security-audit/${p}`);
      assert.equal(res.status, 403, `${p}: ${JSON.stringify(res.json)}`);
    }

    // Privacy: host-seeded purpose/notice only so the
    // consent gate can be reached; unknown age (the
    // child-safety store has no adult band for these
    // accounts) is not adult proof, so optional
    // consent is CHILD_CONSENT_BLOCKED, collection
    // stays denied not_granted, legalAdvice false,
    // purpose writing and the request queue refuse
    // (queue answers as staff work, never as an id),
    // an own request stays identity_unverified with
    // identity unknown, assign/verify/fulfil/reject
    // and audit/stats refuse, a legal claim refuses.
    const hostOwner = { tenantId: tenant.id,
      actorId: "host-owner-1", role: "module_owner",
      staffGrant: { bound: true, tenantId: tenant.id,
        actorId: "host-owner-1", role: "module_owner",
        scopes: ["privacy"] } };
    const hostOps = { tenantId: tenant.id, actorId: "host-ops-1",
      role: "privacy_ops",
      staffGrant: { bound: true, tenantId: tenant.id,
        actorId: "host-ops-1", role: "privacy_ops",
        scopes: ["privacy"] } };
    const hostOps2 = { ...hostOps, actorId: "host-ops-2",
      staffGrant: { ...hostOps.staffGrant,
        actorId: "host-ops-2" } };
    const privacy = app.services.privacy826;
    privacy.createPurpose(hostOwner, {
      key: "marketing_email", ownerModule: "mail",
      dataCategories: ["contact", "usage"],
      purposeBn: "নতুন কোর্সের খবর ইমেইলে পাঠানোর জন্য যোগাযোগের তথ্য।",
      purposeEn: "Contact details to email news about new courses.",
      basisDeclared: "consent", optional: true,
      childAllowed: false, retentionClass: "until_withdrawal",
      recipientKeys: [] });
    privacy.activatePurpose(hostOps, "marketing_email");
    privacy.createNotice(hostOps, {
      version: "1.0.0", titleBn: "গোপনীয়তা বিজ্ঞপ্তি",
      titleEn: "Privacy notice",
      summaryBn: "কোন তথ্য কেন নেওয়া হয় তার সারসংক্ষেপ এখানে আছে।",
      summaryEn: "A summary of what data is taken and why.",
      sections: [{ headingBn: "উদ্দেশ্য", headingEn: "Purposes",
        bodyBn: "প্রতিটি উদ্দেশ্য আলাদাভাবে তালিকায় দেওয়া আছে।",
        bodyEn: "Each purpose is listed separately in the inventory." }],
      purposeKeys: ["marketing_email"], materialChange: false });
    privacy.publishNotice(hostOps2, "1.0.0");
    res = await student.client.get("/api/v1/platform/privacy/notice");
    assert.equal(res.status, 200, JSON.stringify(res.json));
    assert.equal(res.data.data.version, "1.0.0");
    res = await student.client.post(
      "/api/v1/platform/privacy/consents/grant", {
        purposeKey: "marketing_email", noticeVersion: "1.0.0",
        explicitConfirmation: true, locale: "bn" });
    assert.equal(res.status, 422, JSON.stringify(res.json));
    assert.equal(res.error.code, "CHILD_CONSENT_BLOCKED");
    res = await owner.client.post(
      "/api/v1/platform/privacy/consents/grant", {
        purposeKey: "marketing_email", noticeVersion: "1.0.0",
        explicitConfirmation: true, locale: "bn" });
    assert.equal(res.status, 422, JSON.stringify(res.json));
    assert.equal(res.error.code, "CHILD_CONSENT_BLOCKED");
    res = await student.client.post(
      "/api/v1/platform/privacy/collection-check",
      { purposeKey: "marketing_email" });
    assert.equal(res.status, 200, JSON.stringify(res.json));
    assert.equal(res.data.data.allowed, false);
    assert.equal(res.data.data.reason, "not_granted");
    assert.equal(res.data.data.legalAdvice, false);
    assert.equal(res.data.data.legalBasisProven, false);
    res = await student.client.get(
      "/api/v1/platform/privacy/me/consents");
    assert.equal(res.status, 200, JSON.stringify(res.json));
    assert.equal(res.data.data.total, 1);
    assert.equal(res.data.data.items[0].state, "not_granted");
    assert.equal(res.data.data.legalAdvice, false);
    assert.equal(res.data.data.guardianConsentProven, false);
    res = await owner.client.post(
      "/api/v1/platform/privacy/purposes", {});
    assert.equal(res.status, 403, JSON.stringify(res.json));
    res = await owner.client.get(
      "/api/v1/platform/privacy/requests/queue");
    assert.equal(res.status, 403, JSON.stringify(res.json));
    res = await student.client.post(
      "/api/v1/platform/privacy/requests", { type: "access" });
    assert.equal(res.status, 201, JSON.stringify(res.json));
    const privacyRequestId = res.data.data.id;
    assert.equal(res.data.data.status, "identity_unverified");
    assert.equal(res.data.data.identityVerification, "unknown");
    assert.equal(res.data.portsBound.identityPort, false);
    res = await student.client.get(
      "/api/v1/platform/privacy/me/requests");
    assert.equal(res.status, 200, JSON.stringify(res.json));
    assert.equal(res.data.data.total, 1);
    assert.equal(res.data.data.legalAdvice, false);
    res = await owner.client.get(
      `/api/v1/platform/privacy/requests/${privacyRequestId}`);
    assert.equal(res.status, 404, JSON.stringify(res.json));
    for (const action of ["assign", "verify-identity",
      "fulfil", "reject"]) {
      res = await owner.client.post(
        `/api/v1/platform/privacy/requests/${privacyRequestId}/${action}`,
        {});
      assert.equal(res.status, 403,
        `${action}: ${JSON.stringify(res.json)}`);
    }
    for (const p of ["audit", "stats"]) {
      res = await owner.client.get(
        `/api/v1/admin/platform/privacy/${p}`);
      assert.equal(res.status, 403, `${p}: ${JSON.stringify(res.json)}`);
    }
    res = await student.client.post(
      "/api/v1/platform/privacy/consents/grant", {
        purposeKey: "marketing_email", noticeVersion: "1.0.0",
        explicitConfirmation: true, legalAdvice: true });
    assert.equal(res.status, 400, JSON.stringify(res.json));
    assert.equal(res.error.code, "FORBIDDEN_FIELD");

    // Data deletion: a member requests and confirms
    // own deletion (not_deleted, no time promise);
    // approve/execute/block and ops/audit/stats
    // refuse (no privacy-ops grant), the tenant
    // admin cannot read the member request, the
    // certificate is honestly not ready. Host-seeded
    // approval only so the pending state can be
    // reached: still pending_execution/not_deleted
    // with the executor unbound, execute still
    // refuses over HTTP.
    res = await student.client.post(
      "/api/v1/platform/data-deletion/requests", {});
    assert.equal(res.status, 201, JSON.stringify(res.json));
    const deletionId = res.data.data.requestId;
    assert.equal(res.data.data.status, "pending_confirmation");
    assert.equal(res.data.data.deletionClaim, "not_deleted");
    assert.equal(res.data.data.completionTimePromise, null);
    assert.equal(res.data.portsBound.deletionExecutorPort, false);
    res = await student.client.post(
      `/api/v1/platform/data-deletion/requests/${deletionId}/confirm`,
      { confirmation: "আমার তথ্য মুছুন",
        identityProofRef: "idv:check-1" });
    assert.equal(res.status, 200, JSON.stringify(res.json));
    assert.equal(res.data.data.status, "pending_approval");
    assert.equal(res.data.data.deletionClaim, "not_deleted");
    for (const [action, body] of [
      ["approve", { reason: "যাচাই" }], ["execute", {}],
      ["block", {}],
    ]) {
      res = await owner.client.post(
        `/api/v1/platform/data-deletion/requests/${deletionId}/${action}`,
        body);
      assert.equal(res.status, 403,
        `${action}: ${JSON.stringify(res.json)}`);
    }
    res = await owner.client.get(
      `/api/v1/platform/data-deletion/requests/${deletionId}`);
    assert.equal(res.status, 404, JSON.stringify(res.json));
    res = await student.client.get(
      `/api/v1/platform/data-deletion/requests/${deletionId}/certificate`);
    assert.equal(res.status, 409, JSON.stringify(res.json));
    assert.equal(res.error.code, "CERTIFICATE_NOT_READY");
    for (const p of ["ops", "audit", "stats"]) {
      res = await owner.client.get(
        `/api/v1/admin/platform/data-deletion/${p}`);
      assert.equal(res.status, 403, `${p}: ${JSON.stringify(res.json)}`);
    }
    const hostDeletionOps = { tenantId: tenant.id,
      actorId: "host-ops-1", role: "privacy_ops",
      staffGrant: true };
    app.services.dataDeletion831.approveRequest(
      hostDeletionOps, deletionId,
      { reason: "পরিচয় ও পরিধি যাচাই হয়েছে" });
    res = await student.client.get(
      `/api/v1/platform/data-deletion/requests/${deletionId}`);
    assert.equal(res.status, 200, JSON.stringify(res.json));
    assert.equal(res.data.data.status, "pending_execution");
    assert.equal(res.data.data.deletionClaim, "not_deleted");
    assert.equal(res.data.data.certificate, null);
    res = await owner.client.post(
      `/api/v1/platform/data-deletion/requests/${deletionId}/execute`,
      {});
    assert.equal(res.status, 403, JSON.stringify(res.json));

    // Data export: a member requests own export
    // (pending, collector/storage unbound), process
    // stays pending, download is honest 503, the
    // tenant admin cannot read the member job,
    // audit/stats refuse (no ops-observer grant),
    // DELETE revokes honestly with no file claimed.
    res = await student.client.post(
      "/api/v1/platform/data-export/jobs", {
        subjectType: "personal", scopes: ["profile", "content"],
        format: "json", clientRequestKey: "req-1" });
    assert.equal(res.status, 202, JSON.stringify(res.json));
    const exportId = res.data.data.exportId;
    assert.equal(res.data.data.status, "pending");
    assert.equal(res.data.data.pendingReason,
      "collector_and_storage_unbound");
    assert.equal(res.data.data.downloadAvailable, false);
    assert.equal(res.data.portsBound.storagePort, false);
    res = await student.client.post(
      `/api/v1/platform/data-export/jobs/${exportId}/process`, {});
    assert.equal(res.status, 200, JSON.stringify(res.json));
    assert.equal(res.data.data.status, "pending");
    assert.equal(res.data.data.downloadAvailable, false);
    res = await student.client.get(
      `/api/v1/platform/data-export/jobs/${exportId}/download`);
    assert.equal(res.status, 503, JSON.stringify(res.json));
    assert.equal(res.error.code, "EXPORT_NOT_READY");
    res = await owner.client.get(
      `/api/v1/platform/data-export/jobs/${exportId}`);
    assert.equal(res.status, 404, JSON.stringify(res.json));
    for (const p of ["audit", "stats"]) {
      res = await owner.client.get(
        `/api/v1/admin/platform/data-export/${p}`);
      assert.equal(res.status, 403, `${p}: ${JSON.stringify(res.json)}`);
    }
    res = await student.client.delete(
      `/api/v1/platform/data-export/jobs/${exportId}`);
    assert.equal(res.status, 200, JSON.stringify(res.json));
    assert.equal(res.data.data.status, "revoked");
    assert.equal(res.data.data.downloadAvailable, false);
  } finally { await app.close(); }
});
