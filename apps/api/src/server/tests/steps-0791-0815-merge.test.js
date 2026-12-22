/**
 * Steps 791-815 coordinator merge regression: support
 * desk, proof gate, pilot readiness, pricing test,
 * feedback collection — 93 operations mounted once
 * under platform, membership and child-safety age
 * band/class re-read per request (unknown age is
 * never proven adult, so pricing distribution
 * refuses unknown-age members), staff grant never
 * bound or minted from a self-claimed identity =
 * denied (no tenant user is a super_admin,
 * support_lead/agent, verifier, qa, ops_staff,
 * pricing_ops, finance_observer, triage_ops or
 * module_owner; ticket assignment/status, article
 * writing, gate check/pass, cohort creation/
 * checklist/open, experiment creation/decision/
 * results, feedback triage/queue and audit/stats
 * all refuse tenant users, proof-gate four-eyes
 * cannot be self-satisfied), no audit sink port
 * exists in these modules (internal append-only
 * audit, auditChain false), and staff-grant/
 * notification/attachment-storage/evidence-
 * verifier/pilot-evidence/pricing-grant/payment
 * ports honestly unbound (notification not_sent,
 * attachments not_stored with download 503,
 * evidence unverified/port_unbound and gate
 * fail-closed, readiness not_ready with
 * realPilotProven false and pilot 0, checkout
 * pending and never paid, feedback k=5 suppression
 * with rating null). Exact, parameter-pattern and
 * literal/parameter overlap collisions against the
 * live surface were counted zero, so no family
 * needed a prefix; internally one literal/parameter
 * overlap (feedback items/mine against items/:id)
 * is resolved by literal-first mounting, proven
 * below by the mine list answering as a list.
 * Every assertion runs over real HTTP through
 * createWiredApp, in-memory; the pilot cohort and
 * pricing experiment are seeded through the host
 * service seam only so the readiness/adult gates
 * can be reached over HTTP (no staff grant is
 * bound for any tenant user by that seeding).
 * Live PostgreSQL migration/RLS is NOT proven
 * here. Customers 0, revenue 0, pilot 0.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { createWiredApp } from "../wiring.js";
import {
  SUPPORT_DESK_ROUTE_PERMISSIONS,
  PROOF_GATE_ROUTE_PERMISSIONS,
  PILOT_READINESS_ROUTE_PERMISSIONS,
  PRICING_TEST_ROUTE_PERMISSIONS,
  FEEDBACK_COLLECTION_ROUTE_PERMISSIONS,
} from "../wiring-steps-0791-0815.js";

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
  ...Object.entries(SUPPORT_DESK_ROUTE_PERMISSIONS),
  ...Object.entries(PROOF_GATE_ROUTE_PERMISSIONS),
  ...Object.entries(PILOT_READINESS_ROUTE_PERMISSIONS),
  ...Object.entries(PRICING_TEST_ROUTE_PERMISSIONS),
  ...Object.entries(FEEDBACK_COLLECTION_ROUTE_PERMISSIONS),
].map(([key, permission]) => {
  const [method, path] = key.split(" ");
  return [method, path, permission];
});

test("791-815 routes mounted once with exact gates; anonymous refused", async () => {
  assert.equal(
    Object.keys(SUPPORT_DESK_ROUTE_PERMISSIONS).length, 24);
  assert.equal(
    Object.keys(PROOF_GATE_ROUTE_PERMISSIONS).length, 18);
  assert.equal(
    Object.keys(PILOT_READINESS_ROUTE_PERMISSIONS).length, 23);
  assert.equal(
    Object.keys(PRICING_TEST_ROUTE_PERMISSIONS).length, 15);
  assert.equal(
    Object.keys(FEEDBACK_COLLECTION_ROUTE_PERMISSIONS).length, 13);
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
    assert.ok(summary.wired.includes("platform"), "platform");
    for (const phantom of ["support-desk", "proof-gate",
      "pilot-readiness", "pricing-test", "feedback-collection"])
      assert.ok(!summary.wired.includes(phantom), phantom);
    assert.deepEqual(summary.noEntry, []);
    assert.equal(summary.discovered, 49); // no new top-level module
    assert.equal(app.router.size, 3804); // +32 steps 991-1000, +86 steps 966-990, +115 steps 941-965, +120 steps 916-940, +106 steps 891-915, +94 steps 866-890, +98 steps 841-865, +96 steps 816-840, 2964 + 93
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
    assert.deepEqual(app.services.supportDeskWiring.portsBound,
      { staffGrantChecker: false, notificationPort: false,
        attachmentStorage: false, supportLead: false,
        supportAgent: false, superAdmin: false,
        staffGrant: false, internalAudit: true,
        auditChain: false });
    assert.deepEqual(app.services.proofGateWiring.portsBound,
      { evidenceVerifierPort: false, verifier: false,
        qa: false, superAdmin: false, staffGrant: false,
        internalAudit: true, auditChain: false });
    assert.deepEqual(
      app.services.pilotReadinessWiring.portsBound,
      { evidencePort: false, opsStaff: false,
        superAdmin: false, staffGrant: false,
        realPilotProven: false, internalAudit: true,
        auditChain: false });
    assert.deepEqual(app.services.pricingTestWiring.portsBound,
      { staffGrantPort: false, paymentPort: false,
        quoteSecretBound: false, pricingOps: false,
        financeObserver: false, superAdmin: false,
        staffGrant: false, internalAudit: true,
        auditChain: false });
    assert.deepEqual(
      app.services.feedbackCollectionWiring.portsBound,
      { notificationPort: false, triageOps: false,
        moduleOwner: false, superAdmin: false,
        staffGrant: false, internalAudit: true,
        auditChain: false });
  } finally { await app.close(); }
});

test("791-815 chain: honest blocked ports, staff denied, member limits", async () => {
  const app = await createWiredApp(
    { loadModuleCode: false, rateLimit: false });
  try {
    const { port } = await app.start(0);
    const base = `http://127.0.0.1:${port}`;
    const owner = await makeUser(base, "zeta791owner");
    const tenant = await makeTenant(owner, "zeta791school");
    const student = await makeUser(base, "zeta791student");
    await addMember(owner, tenant, student, "member");

    // Support desk: a member opens a ticket (honest
    // not_sent, rating null), the tenant admin reads
    // the tenant list, staff work (assign/status/
    // note/escalate/article/audit/stats/anonymize)
    // refuses, attachment metadata is not_stored and
    // download is honest 503, a role claim refuses.
    let res = await student.client.post(
      "/api/v1/platform/support-desk/tickets", {
        category: "technical", subject: "প্রবেশে ত্রুটি",
        message: "লগইন করতে গেলে পর্দা আটকে যাচ্ছে বারবার।",
      });
    assert.equal(res.status, 201, JSON.stringify(res.json));
    const ticketId = res.data.data.id;
    assert.equal(res.data.data.status, "open");
    assert.equal(res.data.data.notification.status, "not_sent");
    assert.equal(res.data.data.notification.reason,
      "port_not_connected");
    assert.equal(res.data.data.rating, null);
    assert.equal(res.data.portsBound.notificationPort, false);
    assert.equal(res.data.portsBound.staffGrant, false);
    res = await owner.client.get(
      "/api/v1/platform/support-desk/tickets?scope=tenant");
    assert.equal(res.status, 200, JSON.stringify(res.json));
    assert.equal(res.data.data.total, 1);
    res = await student.client.post(
      `/api/v1/platform/support-desk/tickets/${ticketId}/reply`,
      { message: "ত্রুটির লেখাটি হুবহু পাঠালাম।" });
    assert.equal(res.status, 200, JSON.stringify(res.json));
    for (const [path, body] of [
      [`/api/v1/platform/support-desk/tickets/${ticketId}/assign`,
        { assigneeId: "agent-1" }],
      [`/api/v1/platform/support-desk/tickets/${ticketId}/status`,
        { action: "start" }],
      [`/api/v1/platform/support-desk/tickets/${ticketId}/note`,
        { message: "অভ্যন্তরীণ নোট" }],
      [`/api/v1/platform/support-desk/tickets/${ticketId}/escalate`,
        { reason: "জরুরি দেখা দরকার" }],
      ["/api/v1/platform/support-desk/articles",
        { slug: "login-help", category: "account",
          titleBn: "প্রবেশ সাহায্য", titleEn: "Login help",
          bodyBn: "x".repeat(50), bodyEn: "y".repeat(50) }],
      ["/api/v1/admin/platform/support-desk/anonymize",
        { targetTenantId: tenant.id, targetActorId: student.id,
          reason: "হিসাব মোছা" }],
    ]) {
      res = await owner.client.post(path, body);
      assert.equal(res.status, 403, `${path}: ${JSON.stringify(res.json)}`);
    }
    for (const p of ["audit", "stats"]) {
      res = await owner.client.get(
        `/api/v1/admin/platform/support-desk/${p}`);
      assert.equal(res.status, 403, `${p}: ${JSON.stringify(res.json)}`);
    }
    res = await student.client.post(
      `/api/v1/platform/support-desk/tickets/${ticketId}/attachments`,
      { fileName: "screen.png", mimeType: "image/png",
        sizeBytes: 12345 });
    assert.equal(res.status, 201, JSON.stringify(res.json));
    assert.equal(res.data.data.attachment.status, "not_stored");
    assert.equal(res.data.data.storageConnected, false);
    const attachmentId = res.data.data.attachment.id;
    res = await student.client.get(
      `/api/v1/platform/support-desk/tickets/${ticketId}` +
      `/attachments/${attachmentId}`);
    assert.equal(res.status, 503, JSON.stringify(res.json));
    assert.equal(res.error.code, "ATTACHMENT_NOT_STORED");
    res = await student.client.post(
      "/api/v1/platform/support-desk/tickets", {
        category: "technical", subject: "আরেকটি সমস্যা",
        message: "আরেকটি সমস্যার বিবরণ এখানে লেখা হলো।",
        role: "super_admin",
      });
    assert.equal(res.status, 400, JSON.stringify(res.json));
    assert.equal(res.error.code, "FORBIDDEN_FIELD");
    res = await student.client.get(
      "/api/v1/platform/support-desk/articles");
    assert.equal(res.status, 200, JSON.stringify(res.json));
    assert.equal(res.data.data.total, 0);

    // Proof gate: the tenant admin defines a gate, a
    // member submits evidence that stays unverified
    // (port unbound), check/pass/conditional/block
    // refuse (no verifier/qa grant, four-eyes cannot
    // self-pass), release stays blocked, audit/stats
    // refuse, a verified claim refuses.
    const gateDef = {
      gateKey: "login-flow", titleBn: "লগইন প্রবাহ",
      titleEn: "Login flow",
      workBn: "আসল হিসাবে লগইন করে ড্যাশবোর্ড পর্যন্ত যাওয়া",
      workEn: "Log in with a real account through to the dashboard",
      outcomeBn: "নিজের তথ্যসহ ড্যাশবোর্ড দেখা যায়",
      outcomeEn: "The dashboard shows the account's own data",
      observedWhereBn: "জীবন্ত পর্দা ও সার্ভার লগ",
      observedWhereEn: "Live screen and server log",
      subjectVersion: "1.2.0",
      requiredEvidenceTypes: ["end_to_end_walk", "count_report"],
    };
    res = await student.client.post(
      "/api/v1/platform/proof-gate/gates", gateDef);
    assert.equal(res.status, 403, JSON.stringify(res.json));
    res = await owner.client.post(
      "/api/v1/platform/proof-gate/gates", gateDef);
    assert.equal(res.status, 201, JSON.stringify(res.json));
    assert.equal(res.data.data.status, "open");
    assert.equal(res.data.data.releaseAllowed, false);
    assert.equal(res.data.data.unproven.length, 2);
    assert.equal(res.data.portsBound.evidenceVerifierPort, false);
    const evidence = (type, ref) => ({
      type, subjectVersion: "1.2.0",
      summaryBn: "শুরু থেকে ফল পর্যন্ত হেঁটে দেখা হয়েছে সৎভাবে",
      summaryEn: "Walked from start to outcome and observed the result",
      evidenceRef: ref });
    res = await student.client.post(
      "/api/v1/platform/proof-gate/gates/login-flow/evidence",
      evidence("end_to_end_walk", "walk:login-1"));
    assert.equal(res.status, 201, JSON.stringify(res.json));
    assert.equal(res.data.data.evidence.status, "unverified");
    assert.equal(res.data.data.evidence.verificationReason,
      "port_unbound");
    res = await student.client.post(
      "/api/v1/platform/proof-gate/gates/login-flow/evidence",
      evidence("count_report", "count:login-1"));
    assert.equal(res.status, 201, JSON.stringify(res.json));
    assert.equal(res.data.data.evidence.status, "unverified");
    res = await student.client.post(
      "/api/v1/platform/proof-gate/gates/login-flow/evidence",
      { ...evidence("count_report", "count:login-2"),
        verified: true });
    assert.equal(res.status, 400, JSON.stringify(res.json));
    assert.equal(res.error.code, "FORBIDDEN_FIELD");
    for (const action of ["check", "pass", "conditional-pass",
      "block", "revoke", "tighten"]) {
      res = await owner.client.post(
        `/api/v1/platform/proof-gate/gates/login-flow/${action}`,
        action === "conditional-pass"
          ? { reason: "শর্তসাপেক্ষ" }
          : action === "tighten"
            ? { requiredEvidenceTypes: ["end_to_end_walk",
                "count_report", "qa_review"] }
            : {});
      assert.equal(res.status, 403,
        `${action}: ${JSON.stringify(res.json)}`);
    }
    res = await student.client.get(
      "/api/v1/platform/proof-gate/gates/login-flow");
    assert.equal(res.status, 200, JSON.stringify(res.json));
    assert.equal(res.data.data.evaluation.eligible, false);
    assert.equal(res.data.data.evaluation.evidencePortBound, false);
    assert.equal(res.data.data.releaseAllowed, false);
    assert.equal(res.data.data.fullProofStillRequired, true);
    res = await student.client.get(
      "/api/v1/platform/proof-gate/gates/login-flow/release-check");
    assert.equal(res.status, 200, JSON.stringify(res.json));
    assert.equal(res.data.data.releaseAllowed, false);
    for (const p of ["audit", "stats"]) {
      res = await owner.client.get(
        `/api/v1/admin/platform/proof-gate/${p}`);
      assert.equal(res.status, 403, `${p}: ${JSON.stringify(res.json)}`);
    }

    // Pilot readiness: host-seeded cohort only so the
    // gate can be reached; a checklist passed claim
    // stays unknown without the evidence port, the
    // observer reads not_ready with realPilotProven
    // false, cohort creation/checklist/open and
    // audit/stats refuse, a non-member pilot_member
    // sees no cohort and no memberships (pilot 0).
    const hostOps = { tenantId: tenant.id, actorId: "host-ops-1",
      role: "ops_staff", staffGrant: true };
    app.services.pilotReadiness801.createCohort(hostOps, {
      id: "pilot-a", nameBn: "প্রথম পাইলট দল",
      nameEn: "First pilot cohort",
      purposeBn: "সীমিত ব্যবহারকারীর কাছে সেবা যাচাই",
      purposeEn: "Verify the service with limited users",
      services: ["course"], supportContact: "support@example.test",
      consentVersion: "1.0",
      consentTextBn:
        "আমি বুঝেছি এটি সীমিত পাইলট, যেকোনো সময় প্রত্যাহার করতে পারি।",
      consentTextEn:
        "I understand this is a limited pilot and I may withdraw anytime.",
      maxMembers: 10 });
    const claimed = await app.services.pilotReadiness801
      .setChecklistItem(hostOps, "pilot-a", "audit_log",
        { state: "passed", evidenceRef: "ev-audit" });
    assert.equal(claimed.state, "unknown");
    assert.equal(claimed.portBound, false);
    assert.equal(claimed.evidenceVerified, false);
    res = await owner.client.get(
      "/api/v1/platform/pilot-readiness/cohorts/pilot-a/readiness");
    assert.equal(res.status, 200, JSON.stringify(res.json));
    assert.equal(res.data.data.status, "not_ready");
    assert.equal(res.data.data.ready, false);
    assert.equal(res.data.data.evidencePortBound, false);
    assert.equal(res.data.data.realPilotProven, false);
    assert.ok(res.data.data.unknown >= 1);
    assert.equal(res.data.portsBound.realPilotProven, false);
    res = await owner.client.post(
      "/api/v1/platform/pilot-readiness/cohorts", {});
    assert.equal(res.status, 403, JSON.stringify(res.json));
    res = await owner.client.post(
      "/api/v1/platform/pilot-readiness/cohorts/pilot-a/open", {});
    assert.equal(res.status, 403, JSON.stringify(res.json));
    res = await owner.client.post(
      "/api/v1/platform/pilot-readiness/cohorts/pilot-a" +
      "/checklist/audit_log",
      { state: "passed", evidenceRef: "ev-audit" });
    assert.equal(res.status, 403, JSON.stringify(res.json));
    for (const p of ["audit", "stats"]) {
      res = await owner.client.get(
        `/api/v1/admin/platform/pilot-readiness/${p}`);
      assert.equal(res.status, 403, `${p}: ${JSON.stringify(res.json)}`);
    }
    res = await student.client.get(
      "/api/v1/platform/pilot-readiness/cohorts");
    assert.equal(res.status, 200, JSON.stringify(res.json));
    assert.equal(res.data.data.total, 0);
    assert.equal(res.data.data.realPilotProven, false);
    res = await student.client.get(
      "/api/v1/platform/pilot-readiness/cohorts/pilot-a/readiness");
    assert.equal(res.status, 404, JSON.stringify(res.json));
    res = await student.client.get(
      "/api/v1/platform/pilot-readiness/me");
    assert.equal(res.status, 200, JSON.stringify(res.json));
    assert.equal(res.data.data.total, 0);

    // Pricing test: host-seeded running experiment
    // only so the adult gate can be reached; unknown
    // age (child-safety store has no adult band for
    // these accounts) is not adult proof, so quote
    // distribution refuses ADULT_ONLY for member and
    // owner alike, an adultAttested claim refuses,
    // experiment creation/summary/results/audit/
    // stats refuse (no pricing grant), checkout has
    // no assignment and nothing is ever paid.
    const hostRoot = { tenantId: tenant.id, actorId: "host-root-1",
      role: "super_admin" };
    const experiment = await app.services.pricingTest806
      .createExperiment(hostRoot, {
        packageRef: "pro-plan", currency: "BDT",
        maxAssignments: 100,
        hypothesisBn:
          "কম মূল্যে বেশি ক্রেতা সম্পন্ন পেমেন্ট করবেন বলে অনুমান।",
        hypothesisEn:
          "More buyers will complete payment at the lower price.",
        variants: [
          { key: "low", labelBn: "কম", labelEn: "Low",
            priceMinor: 29900, weightBps: 5000 },
          { key: "high", labelBn: "বেশি", labelEn: "High",
            priceMinor: 49900, weightBps: 5000 }] });
    await app.services.pricingTest806.startExperiment(
      hostRoot, experiment.experimentRef, { expectedVersion: 1 });
    const ref = experiment.experimentRef;
    res = await student.client.post(
      `/api/v1/platform/pricing-test/experiments/${ref}/quote`, {});
    assert.equal(res.status, 403, JSON.stringify(res.json));
    assert.equal(res.error.code, "ADULT_ONLY");
    res = await owner.client.post(
      `/api/v1/platform/pricing-test/experiments/${ref}/quote`, {});
    assert.equal(res.status, 403, JSON.stringify(res.json));
    assert.equal(res.error.code, "ADULT_ONLY");
    res = await student.client.post(
      `/api/v1/platform/pricing-test/experiments/${ref}/quote`,
      { adultAttested: true });
    assert.equal(res.status, 400, JSON.stringify(res.json));
    assert.equal(res.error.code, "FORBIDDEN_FIELD");
    res = await student.client.get(
      `/api/v1/platform/pricing-test/experiments/${ref}/my-quote`);
    assert.equal(res.status, 404, JSON.stringify(res.json));
    res = await student.client.post(
      `/api/v1/platform/pricing-test/experiments/${ref}/checkout`,
      { quoteToken: "x", idempotencyKey: "c1" });
    assert.equal(res.status, 404, JSON.stringify(res.json));
    res = await owner.client.post(
      "/api/v1/platform/pricing-test/experiments", {});
    assert.equal(res.status, 403, JSON.stringify(res.json));
    res = await owner.client.get(
      "/api/v1/platform/pricing-test/summary");
    assert.equal(res.status, 403, JSON.stringify(res.json));
    res = await owner.client.get(
      `/api/v1/platform/pricing-test/experiments/${ref}/results`);
    assert.equal(res.status, 403, JSON.stringify(res.json));
    for (const p of ["audit", "stats"]) {
      res = await owner.client.get(
        `/api/v1/admin/platform/pricing-test/${p}`);
      assert.equal(res.status, 403, `${p}: ${JSON.stringify(res.json)}`);
    }
    assert.equal(
      app.services.pricingTestWiring.portsBound.paymentPort, false);

    // Feedback collection: a member submits (rating
    // null, not public), items/mine answers as the
    // own list (literal before :id), the tenant
    // admin aggregate is k=5 suppressed with count
    // null, queue/triage/audit refuse, the tenant
    // admin cannot read the private item, a rating
    // claim refuses, own follow-up sends nothing,
    // withdraw clears the text.
    res = await student.client.post(
      "/api/v1/platform/feedback-collection/items", {
        category: "bug", screenKey: "dashboard",
        actionKey: "save-button",
        description: "সংরক্ষণ বোতামে চাপ দিলে পর্দা আটকে যায়।",
        locale: "bn", contactConsent: true });
    assert.equal(res.status, 201, JSON.stringify(res.json));
    const itemId = res.data.data.id;
    assert.equal(res.data.data.status, "submitted");
    assert.equal(res.data.data.rating, null);
    assert.equal(res.data.data.public, false);
    assert.equal(res.data.portsBound.notificationPort, false);
    res = await student.client.get(
      "/api/v1/platform/feedback-collection/items/mine");
    assert.equal(res.status, 200, JSON.stringify(res.json));
    assert.equal(res.data.data.total, 1);
    assert.equal(res.data.data.items[0].id, itemId);
    res = await owner.client.get(
      "/api/v1/platform/feedback-collection/stats");
    assert.equal(res.status, 200, JSON.stringify(res.json));
    assert.equal(res.data.data.total, null);
    assert.equal(res.data.data.suppressed, true);
    assert.equal(res.data.data.kSuppression, 5);
    assert.equal(res.data.data.rating, null);
    assert.equal(res.data.data.successClaim, false);
    res = await student.client.get(
      "/api/v1/platform/feedback-collection/stats");
    assert.equal(res.status, 403, JSON.stringify(res.json));
    res = await owner.client.get(
      "/api/v1/platform/feedback-collection/queue");
    assert.equal(res.status, 403, JSON.stringify(res.json));
    res = await owner.client.post(
      `/api/v1/platform/feedback-collection/items/${itemId}/triage`,
      { priority: "high" });
    assert.equal(res.status, 403, JSON.stringify(res.json));
    res = await owner.client.get(
      "/api/v1/admin/platform/feedback-collection/audit");
    assert.equal(res.status, 403, JSON.stringify(res.json));
    res = await owner.client.get(
      `/api/v1/platform/feedback-collection/items/${itemId}`);
    assert.equal(res.status, 404, JSON.stringify(res.json));
    res = await student.client.post(
      "/api/v1/platform/feedback-collection/items", {
        category: "bug", screenKey: "dashboard",
        description: "আরেকটি সমস্যার বিবরণ এখানে লেখা হলো।",
        locale: "bn", rating: 5 });
    assert.equal(res.status, 400, JSON.stringify(res.json));
    assert.equal(res.error.code, "FORBIDDEN_FIELD");
    res = await student.client.post(
      `/api/v1/platform/feedback-collection/items/${itemId}/responses`,
      { text: "আরও তথ্য যোগ করলাম এখানে।" });
    assert.equal(res.status, 200, JSON.stringify(res.json));
    assert.equal(
      res.data.data.responses[0].notification.status, "not_sent");
    res = await student.client.post(
      `/api/v1/platform/feedback-collection/items/${itemId}/withdraw`,
      {});
    assert.equal(res.status, 200, JSON.stringify(res.json));
    assert.equal(res.data.data.status, "withdrawn");
    assert.equal(res.data.data.description, "");
  } finally { await app.close(); }
});
