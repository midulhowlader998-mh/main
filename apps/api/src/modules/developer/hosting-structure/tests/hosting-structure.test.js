import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { HostingStructureService, hostingStructureScreen,
  createHostingStructureRoutes, HOSTING_STRUCTURE_ROUTES,
  HOSTING_KINDS, HOSTING_RUNTIMES, HOSTING_ROLES, PLAN_STATES,
  DOMAIN_STATES, SSL_STATES, QUOTA_CEILINGS, errorMessages,
  normalizeHostname } from "../index.js";

const dev = { tenantId: "t1", actorId: "dev1", role: "developer" };
const owner = { tenantId: "t1", actorId: "own1", role: "site_owner" };
const reviewer = { tenantId: "t1", actorId: "rev1", role: "reviewer" };
const admin = { tenantId: "t1", actorId: "root1", role: "super_admin" };
const fp = (c) => c.repeat(64);
const planBody = (over = {}) => ({ planId: "my-site", kind: "site",
  runtime: "static", name: "আমার সাইট",
  structure: { entrypoint: "index.html", publicDir: "public",
    healthPath: "/health", routes: ["/", "/about"],
    envKeys: ["API_URL"] },
  quotas: { storageMb: 512, maxDomains: 2, maxDeployments: 3 },
  ...over });
function setup(opts = {}) {
  const s = new HostingStructureService(opts);
  s.createPlan(dev, planBody());
  return s;
}
const throwsCode = (fn, code) =>
  assert.throws(fn, (e) => e.code === code);
const rejectsCode = async (fn, code) =>
  assert.rejects(fn, (e) => e.code === code);

test("গণনা: ধরন ৩, রানটাইম ৩, ভূমিকা ৪, অবস্থা ৩+৩+৪, পথ ২০, কোটা ৮", () => {
  assert.equal(HOSTING_KINDS.length, 3);
  assert.equal(HOSTING_RUNTIMES.length, 3);
  assert.equal(HOSTING_ROLES.length, 4);
  assert.equal(PLAN_STATES.length, 3);
  assert.equal(DOMAIN_STATES.length, 3);
  assert.equal(SSL_STATES.length, 4);
  assert.equal(HOSTING_STRUCTURE_ROUTES.length, 20);
  assert.equal(new Set(HOSTING_STRUCTURE_ROUTES).size, 20);
  assert.equal(Object.keys(QUOTA_CEILINGS).length, 8);
});

test("পরিকল্পনা: খসড়া থেকে তৈরি, ready মানে লাইভ নয়", () => {
  const s = setup();
  const p = s.getPlan(dev, "my-site");
  assert.equal(p.state, "draft"); assert.equal(p.live, false);
  assert.equal(p.activation, "pending"); assert.equal(p.revision, 1);
  assert.equal(p.quotas.storageMb, 512);
  assert.equal(p.quotas.cpuMillis, 500); // ডিফল্ট
  const ready = s.markReady(dev, "my-site");
  assert.equal(ready.state, "ready"); assert.equal(ready.live, false);
  assert.equal(ready.deploymentPortBound, false);
  assert.equal(s.listPlans(dev).total, 1);
});

test("দ্বৈত জমা একই ফল, ভিন্ন ঘোষণায় সংঘর্ষ", () => {
  const s = setup();
  assert.equal(s.createPlan(dev, planBody()).duplicate, true);
  assert.equal(s.listPlans(dev).total, 1);
  throwsCode(() => s.createPlan(dev, planBody({ name: "অন্য" })),
    "INVALID_STATE");
});

test("কাঠামো যাচাই: পরম পথ, .., শেল, গোপন মান, ভুল env নাম বাতিল", () => {
  const s = new HostingStructureService();
  const bad = [
    { structure: { entrypoint: "/etc/passwd" } },
    { structure: { entrypoint: "../secret" } },
    { structure: { entrypoint: "a\\b.js" } },
    { structure: { entrypoint: "index.html", routes: ["/x", "/x"] } },
    { structure: { entrypoint: "index.html", envKeys: ["lower"] } },
    { structure: { entrypoint: "index.html", buildCommand: "rm -rf" } },
  ];
  for (const over of bad)
    throwsCode(() => s.createPlan(dev, planBody(over)),
      over.structure.buildCommand ? "FORBIDDEN_FIELD"
        : "INVALID_STRUCTURE");
  throwsCode(() => s.createPlan(dev,
    planBody({ envValues: { API_URL: "x" } })), "FORBIDDEN_FIELD");
  throwsCode(() => s.createPlan(dev, planBody({ kind: "shop" })),
    "VALIDATION");
  assert.equal(s.listPlans(dev).total, 0);
});

test("কোটা: ছাদের ওপরে, শূন্য, ভগ্নাংশ ও অজানা ক্ষেত্র বাতিল", () => {
  const s = new HostingStructureService();
  for (const quotas of [{ cpuMillis: 4001 }, { memoryMb: 0 },
    { storageMb: 1.5 }, { storageMb: -1 }])
    throwsCode(() => s.createPlan(dev, planBody({ quotas })),
      "INVALID_QUOTA");
  throwsCode(() => s.createPlan(dev,
    planBody({ quotas: { gpu: 1 } })), "FORBIDDEN_FIELD");
  assert.equal(s.listPlans(dev).total, 0);
});

test("ভাড়াটের মোট সংরক্ষণ-কোটা ছাদ ছাড়ালে প্রত্যাখ্যান", () => {
  const s = new HostingStructureService();
  for (let i = 0; i < 5; i++)
    s.createPlan(dev, planBody({ planId: `site-${i}`,
      quotas: { storageMb: 10240 } }));
  throwsCode(() => s.createPlan(dev, planBody({ planId: "site-9",
    quotas: { storageMb: 10240 } })), "QUOTA_EXCEEDED");
  assert.equal(s.listPlans(dev).total, 5);
});

test("কাঠামো হালনাগাদে revision বাড়ে, ready আবার খসড়া হয়", () => {
  const s = setup();
  s.markReady(dev, "my-site");
  const p = s.updateStructure(dev, "my-site",
    { structure: { entrypoint: "home.html" } });
  assert.equal(p.revision, 2); assert.equal(p.state, "draft");
  assert.equal(p.structure.entrypoint, "home.html");
  throwsCode(() => s.updateStructure(dev, "my-site",
    { quotas: { storageMb: 99999 } }), "INVALID_QUOTA");
});

test("স্থাপন-রেকর্ড: লাইভ নয়, রোলব্যাক লিংক আগের রেকর্ডে", () => {
  const s = setup();
  const d1 = s.recordDeployment(dev, { planId: "my-site",
    version: "1.0.0", fingerprint: fp("a"), sizeBytes: 1000 });
  assert.equal(d1.state, "recorded"); assert.equal(d1.live, false);
  assert.equal(d1.activation, "pending");
  assert.equal(d1.rollbackLink.eligible, false);
  assert.equal(d1.rollbackLink.previousVersion, null);
  const d2 = s.recordDeployment(dev, { planId: "my-site",
    version: "1.1.0", fingerprint: fp("b"), sizeBytes: 2000 });
  assert.equal(d2.previousDeploymentId, d1.deploymentId);
  assert.equal(d2.rollbackLink.module, "developer/rollback");
  assert.equal(d2.rollbackLink.eligible, true);
  assert.equal(d2.rollbackLink.previousVersion, "1.0.0");
  assert.equal(s.listDeployments(dev, "my-site").total, 2);
});

test("স্থাপন: দ্বৈত, ছাপ-সংঘর্ষ, আকার-কোটা, রেকর্ড-কোটা", () => {
  const s = setup();
  const body = { planId: "my-site", version: "1.0.0",
    fingerprint: fp("a"), sizeBytes: 10 };
  s.recordDeployment(dev, body);
  assert.equal(s.recordDeployment(dev, body).duplicate, true);
  throwsCode(() => s.recordDeployment(dev,
    { ...body, fingerprint: fp("b") }), "FINGERPRINT_CONFLICT");
  throwsCode(() => s.recordDeployment(dev, { planId: "my-site",
    version: "2.0.0", fingerprint: fp("c"),
    sizeBytes: 513 * 1024 * 1024 }), "QUOTA_EXCEEDED");
  throwsCode(() => s.recordDeployment(dev, { planId: "my-site",
    version: "2.0", fingerprint: fp("c"), sizeBytes: 1 }),
    "INVALID_VERSION");
  s.recordDeployment(dev, { planId: "my-site", version: "1.1.0",
    fingerprint: fp("b"), sizeBytes: 1 });
  s.recordDeployment(dev, { planId: "my-site", version: "1.2.0",
    fingerprint: fp("c"), sizeBytes: 1 });
  throwsCode(() => s.recordDeployment(dev, { planId: "my-site",
    version: "1.3.0", fingerprint: fp("d"), sizeBytes: 1 }),
    "QUOTA_EXCEEDED");
});

test("পুনরাবৃত্তি-চাবি: একই অনুরোধ একই ফল, ভিন্ন অনুরোধে সংঘর্ষ", () => {
  const s = setup();
  const body = { planId: "my-site", version: "1.0.0",
    fingerprint: fp("a"), sizeBytes: 10, idempotencyKey: "k1" };
  const d1 = s.recordDeployment(dev, body);
  const d2 = s.recordDeployment(dev, body);
  assert.equal(d2.duplicate, true);
  assert.equal(d2.deploymentId, d1.deploymentId);
  throwsCode(() => s.recordDeployment(dev,
    { ...body, sizeBytes: 11 }), "IDEMPOTENCY_CONFLICT");
  assert.equal(s.listDeployments(dev, "my-site").total, 1);
});

test("ব্যবহার: শুধু আসল গণনা, চলমান হিসাব unavailable", () => {
  const s = setup();
  s.recordDeployment(dev, { planId: "my-site", version: "1.0.0",
    fingerprint: fp("a"), sizeBytes: 100 });
  s.recordDeployment(dev, { planId: "my-site", version: "1.1.0",
    fingerprint: fp("b"), sizeBytes: 250 });
  s.bindDomain(dev, { planId: "my-site", hostname: "example.com" });
  const u = s.usage(dev, "my-site");
  assert.deepEqual(u.counts, { deployments: 2, declaredSizeBytes: 350,
    domains: 1, verifiedDomains: 0, pendingDomains: 1,
    sslIssued: 0, sslPending: 0 });
  assert.equal(u.runtimeUsage.source, "unavailable");
  assert.equal(u.runtimeUsage.cpu, null);
  assert.equal(u.live, false);
});

test("ডোমেইন বাঁধন অপেক্ষমাণ, পোর্ট ছাড়া যাচাই সৎ ৫০৩", async () => {
  const s = setup();
  const b = s.bindDomain(dev,
    { planId: "my-site", hostname: "Example.COM." });
  assert.equal(b.hostname, "example.com");
  assert.equal(b.state, "pending_verification");
  assert.equal(b.live, false);
  assert.equal(b.txtName, "_hosting-challenge.example.com");
  assert.match(b.txtValue, /^hosting-verify=[0-9a-f]{32}$/);
  assert.equal(b.verificationPortBound, false);
  await rejectsCode(() => s.verifyDomain(dev, "example.com"),
    "DOMAIN_PORT_UNBOUND");
  const rows = s.listDomains(dev, "my-site").domains;
  assert.equal(rows[0].state, "pending_verification");
  assert.equal(rows[0].verificationAttempts, 1);
  assert.equal(rows[0].lastErrorCode, "DOMAIN_PORT_UNBOUND");
});

test("ডোমেইন যাচাই: পোর্টের TXT হুবহু মিললেই verified", async () => {
  let bound;
  const s = setup({ domainVerificationPort: async () =>
    ({ verified: true, txtValue: bound.txtValue }) });
  bound = s.bindDomain(dev, { planId: "my-site", hostname: "a.example.com" });
  const v = await s.verifyDomain(dev, "a.example.com");
  assert.equal(v.state, "verified"); assert.equal(v.live, false);
  assert.equal((await s.verifyDomain(dev, "a.example.com")).duplicate,
    true);
  const bad = setup({ domainVerificationPort: async () =>
    ({ verified: true, txtValue: "hosting-verify=wrong" }) });
  bad.bindDomain(dev, { planId: "my-site", hostname: "b.example.com" });
  await rejectsCode(() => bad.verifyDomain(dev, "b.example.com"),
    "VERIFICATION_FAILED");
  assert.equal(bad.listDomains(dev, "my-site").domains[0].state,
    "pending_verification");
});

test("ভুল ডোমেইন ও ডোমেইন-কোটা প্রত্যাখ্যান", () => {
  const s = setup();
  for (const hostname of ["localhost", "x.local", "1.2.3.4",
    "-bad.com", "no-tld", "a_b.com", "example.internal"])
    throwsCode(() => s.bindDomain(dev, { planId: "my-site", hostname }),
      "INVALID_DOMAIN");
  assert.equal(normalizeHostname("EXAMPLE.com."), "example.com");
  s.bindDomain(dev, { planId: "my-site", hostname: "one.example.com" });
  s.bindDomain(dev, { planId: "my-site", hostname: "two.example.com" });
  throwsCode(() => s.bindDomain(dev,
    { planId: "my-site", hostname: "three.example.com" }),
    "QUOTA_EXCEEDED");
});

test("SSL: যাচাই ছাড়া নয়, পোর্ট ছাড়া সৎ ৫০৩ ও অপেক্ষমাণ", async () => {
  let bound;
  const s = setup({ domainVerificationPort: async () =>
    ({ verified: true, txtValue: bound.txtValue }) });
  bound = s.bindDomain(dev, { planId: "my-site", hostname: "a.example.com" });
  throwsCode(() => s.requestSsl(dev, "a.example.com"),
    "DOMAIN_NOT_VERIFIED");
  await s.verifyDomain(dev, "a.example.com");
  const req = s.requestSsl(dev, "a.example.com");
  assert.equal(req.sslState, "pending"); assert.equal(req.sslPortBound,
    false);
  assert.equal(s.requestSsl(dev, "a.example.com").duplicate, true);
  await rejectsCode(() => s.issueSsl(dev, "a.example.com"),
    "SSL_PORT_UNBOUND");
  const row = s.listDomains(dev, "my-site").domains[0];
  assert.equal(row.sslState, "pending");
  assert.equal(row.certificateFingerprint, null);
  assert.equal(row.sslAttempts, 1);
});

test("SSL: পোর্টের ছাপসহ নিশ্চয়তাতেই issued", async () => {
  let bound;
  const s = setup({
    domainVerificationPort: async () =>
      ({ verified: true, txtValue: bound.txtValue }),
    sslPort: async () => ({ issued: true,
      certificateFingerprint: fp("e") }) });
  bound = s.bindDomain(dev, { planId: "my-site", hostname: "a.example.com" });
  await s.verifyDomain(dev, "a.example.com");
  await rejectsCode(() => s.issueSsl(dev, "a.example.com"),
    "INVALID_STATE");
  s.requestSsl(dev, "a.example.com");
  const issued = await s.issueSsl(dev, "a.example.com");
  assert.equal(issued.sslState, "issued");
  assert.equal(issued.certificateFingerprint, fp("e"));
  assert.equal(issued.live, false);
});

test("স্থগিত: কারণ বাধ্যতামূলক, স্থগিতে নতুন লেখা বন্ধ, ফেরত চলে", () => {
  const s = setup();
  s.markReady(dev, "my-site");
  throwsCode(() => s.suspendPlan(dev, "my-site", {}),
    "REASON_REQUIRED");
  const p = s.suspendPlan(dev, "my-site", { reason: "অপব্যবহার" });
  assert.equal(p.state, "suspended");
  throwsCode(() => s.recordDeployment(dev, { planId: "my-site",
    version: "1.0.0", fingerprint: fp("a"), sizeBytes: 1 }),
    "INVALID_STATE");
  throwsCode(() => s.bindDomain(dev,
    { planId: "my-site", hostname: "a.example.com" }), "INVALID_STATE");
  assert.equal(s.unsuspendPlan(dev, "my-site").state, "ready");
});

test("লেখা বন্ধ: নতুন লেখা আটকায়, নিরাপত্তার পথ চলে", async () => {
  let bound;
  const s = setup({
    domainVerificationPort: async () =>
      ({ verified: true, txtValue: bound.txtValue }) });
  bound = s.bindDomain(dev, { planId: "my-site", hostname: "a.example.com" });
  await s.verifyDomain(dev, "a.example.com");
  s.requestSsl(dev, "a.example.com");
  s.writesEnabled = false;
  throwsCode(() => s.createPlan(dev, planBody({ planId: "other-site" })),
    "MODULE_DISABLED");
  throwsCode(() => s.markReady(dev, "my-site"), "MODULE_DISABLED");
  throwsCode(() => s.unsuspendPlan(dev, "my-site"), "MODULE_DISABLED");
  assert.equal(s.revokeSsl(dev, "a.example.com",
    { reason: "ঝুঁকি" }).sslState, "revoked");
  assert.equal(s.unbindDomain(dev, "a.example.com",
    { reason: "ঝুঁকি" }).state, "unbound");
  assert.equal(s.suspendPlan(dev, "my-site",
    { reason: "ঝুঁকি" }).state, "suspended");
});

test("কিল-সুইচ বন্ধ থাকলেও একই আচরণ", () => {
  const flag = { on: true, isEnabled: () => flag.on };
  const s = setup({ killSwitch: flag });
  flag.on = false;
  throwsCode(() => s.recordDeployment(dev, { planId: "my-site",
    version: "1.0.0", fingerprint: fp("a"), sizeBytes: 1 }),
    "MODULE_DISABLED");
  assert.equal(s.suspendPlan(dev, "my-site",
    { reason: "বন্ধ" }).state, "suspended");
  assert.equal(s.stats(admin).writesFrozen, true);
});

test("পর্দা: সৎ খালি, এক ভাষা-বদল, অপেক্ষমাণ লেবেল, বোতাম শর্তসাপেক্ষ", () => {
  const empty = hostingStructureScreen({}, "bn");
  assert.equal(empty.languageToggle.count, 1);
  assert.equal(empty.layout, "mobile-first");
  assert.ok(empty.emptyLabel);
  assert.equal(empty.canVerifyDomain, false);
  assert.equal(empty.canIssueSsl, false);
  const s = setup();
  s.bindDomain(dev, { planId: "my-site", hostname: "a.example.com" });
  const screen = hostingStructureScreen({
    plans: s.listPlans(dev).plans,
    domains: s.listDomains(dev, "my-site").domains,
    usage: s.usage(dev, "my-site") }, "en");
  assert.equal(screen.plans.cards[0].live, false);
  assert.match(screen.domains.cards[0].domainLabel, /pending/);
  assert.ok(screen.portUnboundLabel);
  assert.ok(screen.usage.runtimeUsageLabel);
});

test("পথ-কারখানা পুরো প্রবাহ ও ত্রুটির আকার", async () => {
  const s = new HostingStructureService();
  const handle = createHostingStructureRoutes(s);
  const call = (method, path, body = {}, query = {}) =>
    handle({ method, path, actor: dev, body, query });
  let r = await call("POST", "/api/developer/hosting-structure/plans",
    planBody());
  assert.equal(r.status, 201);
  r = await call("POST",
    "/api/developer/hosting-structure/plans/my-site/ready");
  assert.equal(r.body.live, false);
  r = await call("POST", "/api/developer/hosting-structure/domains",
    { planId: "my-site", hostname: "a.example.com" });
  assert.equal(r.status, 201);
  assert.equal(r.body.state, "pending_verification");
  r = await call("POST",
    "/api/developer/hosting-structure/domains/a.example.com/verify");
  assert.equal(r.status, 503);
  assert.equal(r.body.error.code, "DOMAIN_PORT_UNBOUND");
  assert.ok(r.body.error.messages.bn && r.body.error.messages.en);
  r = await call("GET", "/api/developer/hosting-structure/screen",
    {}, { planId: "my-site", locale: "en" });
  assert.equal(r.body.screen.languageToggle.count, 1);
  r = await call("DELETE", "/api/developer/hosting-structure/plans");
  assert.equal(r.status, 405);
  r = await call("GET", "/api/unknown");
  assert.equal(r.status, 404);
  r = await call("GET",
    "/api/developer/hosting-structure/plans/%E0%A4%A");
  assert.equal(r.status, 404);
});

test("পরিসংখ্যান ও অডিট: আসল গণনা, ০/০/০, auditChain false", async () => {
  const s = setup();
  s.bindDomain(dev, { planId: "my-site", hostname: "a.example.com" });
  await rejectsCode(() => s.verifyDomain(dev, "a.example.com"),
    "DOMAIN_PORT_UNBOUND");
  const st = s.stats(admin);
  assert.equal(st.plans, 1); assert.equal(st.livePlans, 0);
  assert.equal(st.pendingDomains, 1); assert.equal(st.verifiedDomains, 0);
  assert.equal(st.domainVerificationPortBound, false);
  assert.equal(st.sslPortBound, false);
  assert.equal(st.deploymentPortBound, false);
  assert.equal(st.customers, 0); assert.equal(st.revenue, 0);
  assert.equal(st.pilot, 0); assert.equal(st.auditChain, false);
  const audit = s.auditTrail(reviewer);
  assert.ok(audit.total >= 3);
  assert.equal(audit.auditChain, false);
  throwsCode(() => s.stats(dev), "FORBIDDEN");
  throwsCode(() => s.auditTrail(dev), "FORBIDDEN");
});

test("ত্রুটি-বার্তা দুই ভাষাতেই আছে", () => {
  for (const code of ["DOMAIN_PORT_UNBOUND", "SSL_PORT_UNBOUND",
    "QUOTA_EXCEEDED", "MODULE_DISABLED", "NOT_FOUND"]) {
    const m = errorMessages(code);
    assert.ok(m.bn.length > 0 && m.en.length > 0, code);
  }
});

test("মাইগ্রেশন পাঠে যাচাই: ৪ টেবিল, RLS, down, সৎ বাধা", () => {
  const sql = readFileSync(new URL(
    "../migrations/0001_hosting_structure.sql", import.meta.url), "utf8");
  const down = readFileSync(new URL(
    "../migrations/0001_hosting_structure.down.sql",
    import.meta.url), "utf8");
  for (const t of ["hosting_structure_plans",
    "hosting_structure_deployments", "hosting_structure_domains",
    "hosting_structure_audit"]) {
    assert.match(sql, new RegExp(`CREATE TABLE ${t}`));
    assert.match(sql, new RegExp(
      `ALTER TABLE ${t} FORCE ROW LEVEL SECURITY`));
    assert.match(down, new RegExp(`DROP TABLE IF EXISTS ${t}`));
  }
  assert.match(sql, /NOT applied to any live database/);
  assert.equal((sql.match(/is_live = false/g) ?? []).length, 3);
  assert.match(sql, /verification_proof_hash IS NOT NULL/);
  assert.match(sql, /ssl_state <> 'issued'/);
});
