import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { TemplateVerificationService } from "../service.js";
import { ERROR_TEXT, } from "../errors.js";

const dev = { tenantId: "studio-1", actorId: "dev-1", role: "member" };
const mate = { tenantId: "studio-1", actorId: "m-9", role: "member" };
const devAdmin = { tenantId: "studio-1", actorId: "ta-1",
  role: "tenant_admin" };
const readonly = { tenantId: "studio-1", actorId: "r-1",
  role: "readonly_member" };
const stranger = { tenantId: "clinic-1", actorId: "ta-2",
  role: "tenant_admin" };
const ops = { tenantId: "platform-1", actorId: "ops-1",
  role: "ops_observer", staffGrant: true };
const opsNoGrant = { tenantId: "platform-1", actorId: "ops-1",
  role: "ops_observer" };
const superAdmin = { tenantId: "platform-1", actorId: "sa-1",
  role: "super_admin", staffGrant: true };
const superNoGrant = { tenantId: "platform-1", actorId: "sa-1",
  role: "super_admin" };
const code = (fn, expected) =>
  assert.throws(fn, (e) => e.code === expected);
const rejects = async (fn, expected) =>
  assert.rejects(fn, (e) => e.code === expected);
const HASH = "a".repeat(64);
const checks = { originalityChecked: true, licenceChecked: true,
  securityChecked: true, mobileChecked: true };
let seq = 1000;
const payload = (over = {}) => {
  const { manifest: mOver, ...rest } = over;
  return {
    name: "নিজস্ব ছাঁচ", versionLabel: "1.0.0",
    packageFileId: "pkg-1", packageHash: HASH,
    manifest: {
      entryFile: "templates/home.html",
      files: [
        { path: "manifest.json", kind: "manifest", sizeBytes: 200,
          contentHash: "b".repeat(64) },
        { path: "templates/home.html", kind: "template",
          sizeBytes: 2000, contentHash: "c".repeat(64) },
      ],
      capabilities: ["read_site_content"], externalHosts: [],
      mobile: { responsive: true, minTouchTargetPx: 48,
        breakpoints: [390, 1280] },
      ...(mOver ?? {}),
    },
    declaredPermissions: [{ permissionKey: "read_site_content",
      justification: "পৃষ্ঠার লেখা দেখাতে লাগবে" }],
    designOrigin: "own_original", originalDesign: true, assets: [],
    clientRequestKey: `req-${++seq}`,
    ...rest,
  };
};
const scanOk = (over = {}) => async (arg) => ({
  packageHash: arg.packageHash, manifestHash: arg.manifestHash,
  scannerId: "scanner-1", scannerVersion: "1",
  checks: { structure: true, permissions: true, codeSafety: true,
    externalConnections: true, mobileLayout: true,
    performance: true, originality: true },
  detectedPermissions: ["read_site_content"], externalHosts: [],
  findings: [], ...over,
});
const svcWithScan = (over = {}) =>
  new TemplateVerificationService({ scanPort: scanOk(over) });
async function passed(svc, over = {}) {
  const sub = svc.submit(dev, payload(over));
  return svc.validateSubmission(dev, sub.submissionId);
}

test("কর্মী grant ছাড়া সব কর্মী-কাজে denied, জমাও NOT_FOUND", async () => {
  const svc = svcWithScan();
  const report = await passed(svc);
  for (const actor of [opsNoGrant, superNoGrant]) {
    code(() => svc.listReviewQueue(actor), "FORBIDDEN");
    code(() => svc.decide(actor, report.submissionId,
      { decision: "approve", checks }), "FORBIDDEN");
    code(() => svc.revoke(actor, report.submissionId,
      { reason: "কারণ লেখা হলো" }), "FORBIDDEN");
    code(() => svc.stats(actor), "FORBIDDEN");
    code(() => svc.getReport(actor, report.submissionId),
      "NOT_FOUND");
  }
  code(() => svc.auditTrail(ops), "FORBIDDEN");
  assert.equal(svc.auditTrail(superAdmin).auditChain, false);
});

test("কর্মী ও শুধু-পড়া সদস্য জমা বা যাচাই চালান না", async () => {
  const svc = svcWithScan();
  const sub = svc.submit(dev, payload());
  for (const actor of [ops, superAdmin, readonly]) {
    code(() => svc.submit(actor, payload({ name: "অন্য ছাঁচ" })),
      "FORBIDDEN");
  }
  for (const actor of [ops, superAdmin])
    await rejects(svc.validateSubmission(actor, sub.submissionId),
      "FORBIDDEN");
  await rejects(svc.validateSubmission(readonly, sub.submissionId),
    "NOT_FOUND");
  code(() => svc.listReviewQueue(dev), "FORBIDDEN");
  code(() => svc.decide(dev, sub.submissionId,
    { decision: "approve", checks }), "FORBIDDEN");
});

test("নিজের কাজ নিজে যাচাই নয়: একই অভিনেতা কর্মী হলেও আটকায়", async () => {
  const svc = svcWithScan();
  const report = await passed(svc);
  const selfAsOps = { tenantId: "platform-1", actorId: "dev-1",
    role: "ops_observer", staffGrant: true };
  code(() => svc.decide(selfAsOps, report.submissionId,
    { decision: "approve", checks }), "SELF_REVIEW_FORBIDDEN");
  code(() => svc.decide(selfAsOps, report.submissionId,
    { decision: "reject", note: "নিজেই প্রত্যাখ্যান" }),
    "SELF_REVIEW_FORBIDDEN");
  const approved = svc.decide(ops, report.submissionId,
    { decision: "approve", checks });
  assert.equal(approved.status, "approved");
});

test("অন্য ভাড়াটে, সহকর্মী ও শুধু-পড়া সদস্যের কাছে NOT_FOUND", async () => {
  const svc = svcWithScan();
  const sub = svc.submit(dev, payload());
  for (const actor of [stranger, mate, readonly]) {
    code(() => svc.getReport(actor, sub.submissionId), "NOT_FOUND");
    await rejects(svc.validateSubmission(actor, sub.submissionId),
      "NOT_FOUND");
    code(() => svc.withdraw(actor, sub.submissionId, {}),
      "NOT_FOUND");
    assert.equal(svc.listSubmissions(actor).total, 0);
  }
  // নিজ ভাড়াটের অ্যাডমিন (সাইট মালিক) দেখেন ও চালাতে পারেন।
  assert.equal(svc.getReport(devAdmin, sub.submissionId).status,
    "submitted");
  const report = await svc.validateSubmission(devAdmin,
    sub.submissionId);
  assert.equal(report.status, "awaiting_review");
});

test("অবস্থা, ফল ও যোগ্যতা দেহ থেকে পাঠানো যায় না", () => {
  const svc = svcWithScan();
  for (const field of ["status", "result", "verified", "passed",
    "marketplaceEligible", "findings", "tenantId", "role",
    "staffGrant", "scannerId", "detectedPermissions"])
    code(() => svc.submit(dev, { ...payload(), [field]: true }),
      "FORBIDDEN_FIELD");
  code(() => svc.submit(dev, payload({
    manifest: { entryFile: "templates/home.html", extra: 1 } })),
    "FORBIDDEN_FIELD");
});

test("স্ক্রিপ্ট, বাইরের লিংক, গোপন তথ্য ও পথ-পালানো জমাতেই প্রত্যাখ্যান", () => {
  const svc = svcWithScan();
  code(() => svc.submit(dev, payload({
    name: "<script>alert(1)</script>" })), "VALIDATION");
  code(() => svc.submit(dev, payload({
    declaredPermissions: [{ permissionKey: "read_site_content",
      justification: "দেখুন https://example.com" }] })),
    "VALIDATION");
  code(() => svc.submit(dev, payload({
    declaredPermissions: [{ permissionKey: "read_site_content",
      justification: "api_key=secret-value" }] })), "VALIDATION");
  code(() => svc.submit(dev, payload({ manifest: {
    files: [{ path: "../outside.html", kind: "template",
      sizeBytes: 1, contentHash: HASH }] } })), "VALIDATION");
  code(() => svc.submit(dev, payload({ manifest: {
    externalHosts: ["https://tracker.example.com"] } })),
    "VALIDATION");
});

test("সম্পদের অনুমতিপত্র ছাড়া জমা হয় না", () => {
  const svc = svcWithScan();
  code(() => svc.submit(dev, payload({ assets: [{
    assetKey: "hero", kind: "image", licence: "unknown",
    contentHash: HASH }] })), "LICENCE_REQUIRED");
  code(() => svc.submit(dev, payload({ assets: [{
    assetKey: "hero", kind: "image", licence: "licensed",
    contentHash: HASH }] })), "LICENCE_REQUIRED");
  const ok = svc.submit(dev, payload({ assets: [{
    assetKey: "hero", kind: "image", licence: "licensed",
    licenceNote: "ক্রয়ের অনুমতিপত্র আছে", contentHash: HASH }] }));
  assert.equal(ok.assets[0].licence, "licensed");
  assert.equal("licenceNote" in ok.assets[0], false);
});

test("পাস ছাড়া অনুমোদন নয়; দ্বৈত সিদ্ধান্ত ও ভুল প্রত্যাহার নয়", async () => {
  const svc = svcWithScan();
  const sub = svc.submit(dev, payload());
  code(() => svc.decide(ops, sub.submissionId,
    { decision: "approve", checks }), "VALIDATION_NOT_PASSED");
  code(() => svc.revoke(superAdmin, sub.submissionId,
    { reason: "অনুমোদিতই নয়" }), "INVALID_STATE");
  await svc.validateSubmission(dev, sub.submissionId);
  svc.decide(ops, sub.submissionId, { decision: "approve", checks });
  code(() => svc.decide(ops, sub.submissionId,
    { decision: "approve", checks }), "INVALID_STATE");
  code(() => svc.revoke(ops, sub.submissionId,
    { reason: "অপস প্রত্যাহার নয়" }), "FORBIDDEN");
  code(() => svc.withdraw(dev, sub.submissionId, {}),
    "INVALID_STATE");
});

test("একই সঙ্গে দ্বৈত যাচাই নয়; চলাকালে withdraw হলে অবস্থা থাকে", async () => {
  let release;
  const svc = new TemplateVerificationService({
    scanPort: (arg) => new Promise((resolve) => {
      release = () => resolve({
        packageHash: arg.packageHash,
        manifestHash: arg.manifestHash,
        scannerId: "scanner-1", scannerVersion: "1",
        checks: { structure: true, permissions: true,
          codeSafety: true, externalConnections: true,
          mobileLayout: true, performance: true,
          originality: true },
        detectedPermissions: ["read_site_content"],
        externalHosts: [], findings: [] });
    }) });
  const sub = svc.submit(dev, payload());
  const running = svc.validateSubmission(dev, sub.submissionId);
  await rejects(svc.validateSubmission(dev, sub.submissionId),
    "INVALID_STATE");
  svc.withdraw(dev, sub.submissionId, {});
  release();
  const report = await running;
  assert.equal(report.status, "withdrawn");
  assert.equal(report.verificationState, "unverified");
  assert.equal(report.latestRun.pendingReason, "package_changed");
  assert.equal(report.marketplaceEligible, false);
});

test("সীমা ও revision সংঘর্ষ", async () => {
  const svc = new TemplateVerificationService({
    scanPort: scanOk(), maxSubmissionsPerTenant: 1 });
  const sub = svc.submit(dev, payload());
  code(() => svc.submit(dev, payload({ name: "দ্বিতীয় ছাঁচ" })),
    "LIMIT_REACHED");
  await rejects(svc.validateSubmission(dev, sub.submissionId,
    { expectedRevision: 99 }), "REVISION_CONFLICT");
  const report = await svc.validateSubmission(dev, sub.submissionId,
    { expectedRevision: sub.revision });
  code(() => svc.decide(ops, sub.submissionId,
    { decision: "approve", checks, expectedRevision: 99 }),
    "REVISION_CONFLICT");
  assert.equal(report.status, "awaiting_review");
});

test("অব্যবহৃত অনুমতি সতর্কতা; নিষিদ্ধ ধরা পড়লে ব্যর্থ", async () => {
  const svc1 = svcWithScan();
  const sub1 = svc1.submit(dev, payload({
    declaredPermissions: [
      { permissionKey: "read_site_content",
        justification: "পৃষ্ঠার লেখা দেখাতে লাগবে" },
      { permissionKey: "read_media",
        justification: "ছবি দেখাতে লাগতে পারে" }],
    manifest: { capabilities: ["read_site_content", "read_media"] } }));
  const r1 = await svc1.validateSubmission(dev, sub1.submissionId);
  assert.equal(r1.status, "awaiting_review");
  assert.ok(r1.latestRun.findings.some(
    (f) => f.code === "permission_unused"
      && f.severity === "warning"));
  const svc2 = svcWithScan({
    detectedPermissions: ["read_site_content", "read_customer_data"] });
  const sub2 = svc2.submit(dev, payload());
  const r2 = await svc2.validateSubmission(dev, sub2.submissionId);
  assert.equal(r2.status, "validation_failed");
  assert.ok(r2.latestRun.findings
    .some((f) => f.code === "permission_prohibited"));
});

test("সব ত্রুটির বাংলা ও ইংরেজি বার্তা, সময়ের প্রতিশ্রুতি নয়", () => {
  for (const [codeName, text] of Object.entries(ERROR_TEXT)) {
    assert.ok(text.bn.length > 0, codeName);
    assert.ok(text.en.length > 0, codeName);
    assert.doesNotMatch(`${text.bn} ${text.en}`,
      /ঘণ্টা|মিনিট|দিনের মধ্যে|hours|minutes|within \d/i, codeName);
  }
});

test("অডিটে যুক্তি, হ্যাশ বা ঘোষণা থাকে না; পরিসংখ্যান ০/০/০", async () => {
  const svc = svcWithScan();
  const report = await passed(svc);
  svc.decide(ops, report.submissionId,
    { decision: "approve", checks });
  const audit = svc.auditTrail(superAdmin);
  const text = JSON.stringify(audit.entries);
  assert.doesNotMatch(text, /পৃষ্ঠার লেখা দেখাতে/);
  assert.ok(!text.includes(HASH));
  assert.equal(audit.auditChain, false);
  const stats = svc.stats(superAdmin);
  assert.deepEqual([stats.customers, stats.revenue, stats.pilot],
    [0, 0, 0]);
});

test("মাইগ্রেশন: RLS, তারিখ/সময় স্তম্ভ নয়, down সব টেবিল ফেলে", () => {
  const sql = readFileSync(new URL(
    "../migrations/0001_template_verification.sql", import.meta.url),
    "utf8");
  const down = readFileSync(new URL(
    "../migrations/0001_template_verification.down.sql",
    import.meta.url), "utf8");
  for (const table of ["template_submissions",
    "template_validation_runs", "template_permissions_declared",
    "template_review_decisions", "template_verification_audit"]) {
    assert.match(sql, new RegExp(`CREATE TABLE ${table}\\b`));
    assert.match(sql, new RegExp(
      `ALTER TABLE ${table} ENABLE ROW LEVEL SECURITY`));
    assert.match(sql, new RegExp(
      `ALTER TABLE ${table} FORCE ROW LEVEL SECURITY`));
    assert.match(down, new RegExp(`DROP TABLE IF EXISTS ${table};`));
  }
  const ddl = sql.split("\n")
    .filter((line) => !line.trim().startsWith("--")).join("\n");
  assert.doesNotMatch(ddl,
    /\b(timestamp|timestamptz|date|time|interval)\b/i);
  assert.doesNotMatch(sql, /created_at|updated_at|expires_at/);
  assert.match(sql, /result <> 'passed'/);
  assert.match(sql, /originality_checked/);
});

test("অডিট ও পরিসংখ্যান নিজের ভাড়াটের সারিতে ছাঁকা, অন্যেরটা ফাঁস নয়", async () => {
  const svc = svcWithScan();
  const report = await passed(svc);
  svc.decide(ops, report.submissionId,
    { decision: "approve", checks });
  // অন্য ভাড়াটের (platform-1) কর্মী: নিজের সিদ্ধান্তের
  // সারি ছাড়া studio-1-এর সারি বা গণনা পান না।
  const audit = svc.auditTrail(superAdmin);
  assert.ok(audit.entries.length > 0);
  assert.ok(audit.entries.every(
    (e) => e.tenantId === "platform-1"));
  assert.equal(svc.stats(superAdmin).submissions, 0);
  assert.equal(svc.stats(ops).marketplaceEligible, 0);
  // একই ভাড়াটে বাঁধা কর্মী নিজের ভাড়াটের গণনা পান।
  const ownOps = { ...ops, tenantId: "studio-1" };
  assert.equal(svc.stats(ownOps).submissions, 1);
  assert.equal(svc.stats(ownOps).marketplaceEligible, 1);
  const ownSuper = { ...superAdmin, tenantId: "studio-1" };
  const ownAudit = svc.auditTrail(ownSuper);
  assert.ok(ownAudit.entries.length > 0);
  assert.ok(ownAudit.entries.every(
    (e) => e.tenantId === "studio-1"));
});
