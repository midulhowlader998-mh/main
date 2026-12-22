import { test } from "node:test";
import assert from "node:assert/strict";
import { HostingStructureService, createHostingStructureRoutes }
  from "../index.js";

const dev = { tenantId: "t1", actorId: "dev1", role: "developer" };
const other = { tenantId: "t1", actorId: "dev2", role: "developer" };
const stranger = { tenantId: "t2", actorId: "dev9", role: "developer" };
const reviewer = { tenantId: "t1", actorId: "rev1", role: "reviewer" };
const admin = { tenantId: "t1", actorId: "root1", role: "super_admin" };
const admin2 = { tenantId: "t2", actorId: "root9", role: "super_admin" };
const fp = (c) => c.repeat(64);
const planBody = (over = {}) => ({ planId: "my-site", kind: "site",
  runtime: "static", name: "সাইট",
  structure: { entrypoint: "index.html" }, ...over });
function setup(opts = {}) {
  const s = new HostingStructureService(opts);
  s.createPlan(dev, planBody());
  s.recordDeployment(dev, { planId: "my-site", version: "1.0.0",
    fingerprint: fp("a"), sizeBytes: 10 });
  s.bindDomain(dev, { planId: "my-site", hostname: "a.example.com" });
  return s;
}
const throwsCode = (fn, code) =>
  assert.throws(fn, (e) => e.code === code);
const rejectsCode = async (fn, code) =>
  assert.rejects(fn, (e) => e.code === code);

test("অন্য ভাড়াটে: সব পথে NOT_FOUND, তালিকা খালি", async () => {
  const s = setup();
  throwsCode(() => s.getPlan(stranger, "my-site"), "NOT_FOUND");
  throwsCode(() => s.listDeployments(stranger, "my-site"), "NOT_FOUND");
  throwsCode(() => s.usage(stranger, "my-site"), "NOT_FOUND");
  throwsCode(() => s.listDomains(stranger, "my-site"), "NOT_FOUND");
  await rejectsCode(() => s.verifyDomain(stranger, "a.example.com"),
    "NOT_FOUND");
  throwsCode(() => s.unbindDomain(stranger, "a.example.com",
    { reason: "x" }), "NOT_FOUND");
  throwsCode(() => s.suspendPlan(stranger, "my-site", { reason: "x" }),
    "NOT_FOUND");
  assert.equal(s.listPlans(stranger).total, 0);
  assert.equal(s.stats(admin2).plans, 0);
});

test("অন্য মালিক একই ভাড়াটে: NOT_FOUND, নিজের পরিকল্পনা আলাদা", () => {
  const s = setup();
  throwsCode(() => s.getPlan(other, "my-site"), "NOT_FOUND");
  throwsCode(() => s.createPlan(other, planBody()), "NOT_FOUND");
  throwsCode(() => s.recordDeployment(other, { planId: "my-site",
    version: "2.0.0", fingerprint: fp("b"), sizeBytes: 1 }),
    "NOT_FOUND");
  assert.equal(s.listPlans(other).total, 0);
  // super_admin একই ভাড়াটের ভিতরে দেখতে পারেন, বাইরে নয়।
  assert.equal(s.getPlan(admin, "my-site").planId, "my-site");
  throwsCode(() => s.getPlan(admin2, "my-site"), "NOT_FOUND");
});

test("দেহে পরিচয়/অবস্থা/লাইভ দাবি ঢোকালে প্রত্যাখ্যান", () => {
  const s = new HostingStructureService();
  for (const f of ["tenantId", "actorId", "role", "ownerId", "state",
    "live", "verified", "sslState", "certificateFingerprint",
    "challengeToken", "usage", "isAdmin", "secrets", "buildCommand",
    "unknownField"])
    throwsCode(() => s.createPlan(dev, planBody({ [f]: "x" })),
      "FORBIDDEN_FIELD");
  const s2 = setup();
  throwsCode(() => s2.recordDeployment(dev, { planId: "my-site",
    version: "2.0.0", fingerprint: fp("b"), sizeBytes: 1,
    live: true }), "FORBIDDEN_FIELD");
  throwsCode(() => s2.bindDomain(dev, { planId: "my-site",
    hostname: "b.example.com", verified: true }), "FORBIDDEN_FIELD");
});

test("ভূমিকার সীমা: পর্যালোচক লিখতে পারেন না, অজানা ভূমিকা বাতিল", () => {
  const s = new HostingStructureService();
  throwsCode(() => s.createPlan(reviewer, planBody()), "FORBIDDEN");
  throwsCode(() => s.createPlan(
    { tenantId: "t1", actorId: "x", role: "member" }, planBody()),
    "FORBIDDEN");
  throwsCode(() => s.createPlan(null, planBody()), "FORBIDDEN");
  throwsCode(() => s.createPlan(
    { tenantId: "", actorId: "x", role: "developer" }, planBody()),
    "FORBIDDEN");
});

test("ডোমেইন দখল: অন্যের বাঁধা ডোমেইন নেওয়া যায় না, মালিক ফাঁস হয় না", () => {
  const s = setup();
  s.createPlan(stranger, planBody({ planId: "their-site" }));
  assert.throws(() => s.bindDomain(stranger,
    { planId: "their-site", hostname: "a.example.com" }),
    (e) => e.code === "DOMAIN_TAKEN"
      && !JSON.stringify(e.details ?? {}).includes("dev1"));
  s.createPlan(other, planBody({ planId: "other-site" }));
  throwsCode(() => s.bindDomain(other,
    { planId: "other-site", hostname: "a.example.com" }),
    "DOMAIN_TAKEN");
  // খুলে দিলে আবার বাঁধা যায়।
  s.unbindDomain(dev, "a.example.com", { reason: "ছাড়লাম" });
  const b = s.bindDomain(stranger,
    { planId: "their-site", hostname: "a.example.com" });
  assert.equal(b.state, "pending_verification");
});

test("চ্যালেঞ্জ-মান শুধু মালিকের উত্তরে", () => {
  const s = setup();
  const mine = s.listDomains(dev, "my-site").domains[0];
  assert.match(mine.txtValue, /^hosting-verify=/);
  throwsCode(() => s.listDomains(other, "my-site"), "NOT_FOUND");
  throwsCode(() => s.listDomains(stranger, "my-site"), "NOT_FOUND");
});

test("ভুয়া সাফল্য নয়: পোর্ট ছাড়া verified/issued/live কোনোটিই নয়",
  async () => {
    const s = setup();
    await rejectsCode(() => s.verifyDomain(dev, "a.example.com"),
      "DOMAIN_PORT_UNBOUND");
    throwsCode(() => s.requestSsl(dev, "a.example.com"),
      "DOMAIN_NOT_VERIFIED");
    const st = s.stats(admin);
    assert.equal(st.verifiedDomains, 0);
    assert.equal(st.sslIssued, 0);
    assert.equal(st.livePlans, 0);
    assert.equal(s.getPlan(dev, "my-site").live, false);
  });

test("পোর্ট মিথ্যা/অবোধ্য উত্তর দিলে অবস্থা বদলায় না", async () => {
  for (const port of [async () => ({ verified: false }),
    async () => null, async () => { throw new Error("down"); }]) {
    const s = setup({ domainVerificationPort: port });
    await rejectsCode(() => s.verifyDomain(dev, "a.example.com"),
      "VERIFICATION_FAILED");
    assert.equal(s.listDomains(dev, "my-site").domains[0].state,
      "pending_verification");
  }
  let bound;
  const s = setup({
    domainVerificationPort: async () =>
      ({ verified: true, txtValue: bound.txtValue }),
    sslPort: async () => ({ issued: true,
      certificateFingerprint: "not-a-hash" }) });
  bound = s.listDomains(dev, "my-site").domains[0];
  await s.verifyDomain(dev, "a.example.com");
  s.requestSsl(dev, "a.example.com");
  await rejectsCode(() => s.issueSsl(dev, "a.example.com"),
    "SSL_FAILED");
  assert.equal(s.listDomains(dev, "my-site").domains[0].sslState,
    "pending");
});

test("সম্পদ দখল: কোটা ছাড়িয়ে পরিকল্পনা/স্থাপন/ডোমেইন হয় না", () => {
  const s = new HostingStructureService();
  throwsCode(() => s.createPlan(dev, planBody(
    { quotas: { cpuMillis: 100000 } })), "INVALID_QUOTA");
  s.createPlan(dev, planBody({ quotas: { storageMb: 1,
    maxDomains: 1, maxDeployments: 1 } }));
  throwsCode(() => s.recordDeployment(dev, { planId: "my-site",
    version: "1.0.0", fingerprint: fp("a"),
    sizeBytes: 2 * 1024 * 1024 }), "QUOTA_EXCEEDED");
  s.bindDomain(dev, { planId: "my-site", hostname: "a.example.com" });
  throwsCode(() => s.bindDomain(dev,
    { planId: "my-site", hostname: "b.example.com" }),
    "QUOTA_EXCEEDED");
});

test("পথ-স্তরে ভূমিকা-দাবি ও অন্য ভাড়াটে আটকায়", async () => {
  const s = setup();
  const handle = createHostingStructureRoutes(s);
  let r = await handle({ method: "POST",
    path: "/api/developer/hosting-structure/plans",
    actor: dev, body: planBody({ planId: "x-site", role: "super_admin" }) });
  assert.equal(r.status, 400);
  assert.equal(r.body.error.code, "FORBIDDEN_FIELD");
  r = await handle({ method: "GET",
    path: "/api/developer/hosting-structure/plans/my-site",
    actor: stranger });
  assert.equal(r.status, 404);
  r = await handle({ method: "GET",
    path: "/api/admin/developer/hosting-structure/stats", actor: dev });
  assert.equal(r.status, 403);
});

test("বন্ধ অবস্থায়ও নিরাপত্তার পথ খোলা, নতুন লেখা বন্ধ", () => {
  const s = setup();
  s.writesEnabled = false;
  throwsCode(() => s.bindDomain(dev,
    { planId: "my-site", hostname: "b.example.com" }),
    "MODULE_DISABLED");
  assert.equal(s.suspendPlan(dev, "my-site",
    { reason: "জরুরি" }).state, "suspended");
  assert.equal(s.unbindDomain(dev, "a.example.com",
    { reason: "জরুরি" }).state, "unbound");
});

test("অডিট নিজের ভাড়াটেতেই সীমাবদ্ধ", () => {
  const s = setup();
  s.createPlan(stranger, planBody({ planId: "their-site" }));
  const mine = s.auditTrail(reviewer);
  assert.ok(mine.audit.every((r) => r.tenantId === "t1"));
  assert.equal(mine.auditChain, false);
});

test("পর্যালোচক মালিক-পরিচয়েও লিখতে/পড়তে পারেন না, শুধু অডিট", async () => {
  const s = setup();
  const revOwner = { tenantId: "t1", actorId: "dev1", role: "reviewer" };
  throwsCode(() => s.getPlan(revOwner, "my-site"), "FORBIDDEN");
  await rejectsCode(() => s.verifyDomain(revOwner, "a.example.com"),
    "FORBIDDEN");
  throwsCode(() => s.unbindDomain(revOwner, "a.example.com",
    { reason: "x" }), "FORBIDDEN");
  assert.ok(s.auditTrail(revOwner).total > 0);
});

test("ব্যর্থ হালনাগাদে আংশিক বদল থাকে না", () => {
  const s = setup();
  throwsCode(() => s.updateStructure(dev, "my-site",
    { structure: { entrypoint: "new.html" },
      quotas: { storageMb: 99999 } }), "INVALID_QUOTA");
  const p = s.getPlan(dev, "my-site");
  assert.equal(p.structure.entrypoint, "index.html");
  assert.equal(p.revision, 1);
});
