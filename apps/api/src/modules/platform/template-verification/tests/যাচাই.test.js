import test from "node:test";
import assert from "node:assert/strict";
import { TemplateVerificationService } from "../service.js";
import { templateVerificationScreen } from "../screen.js";
import { createTemplateVerificationRoutes,
  TEMPLATE_VERIFICATION_ROUTES } from "../routes.js";

const dev = { tenantId: "studio-1", actorId: "dev-1", role: "member" };
const devAdmin = { tenantId: "studio-1", actorId: "ta-1",
  role: "tenant_admin" };
const ops = { tenantId: "platform-1", actorId: "ops-1",
  role: "ops_observer", staffGrant: true };
const superAdmin = { tenantId: "platform-1", actorId: "sa-1",
  role: "super_admin", staffGrant: true };
const code = (fn, expected) =>
  assert.throws(fn, (e) => e.code === expected);
const rejects = async (fn, expected) =>
  assert.rejects(fn, (e) => e.code === expected);
const HASH = "a".repeat(64);
const checks = { originalityChecked: true, licenceChecked: true,
  securityChecked: true, mobileChecked: true };
let seq = 0;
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
        { path: "styles/main.css", kind: "style", sizeBytes: 900,
          contentHash: "d".repeat(64) },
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
  const report = await svc.validateSubmission(dev, sub.submissionId);
  assert.equal(report.verificationState, "passed");
  return report;
}

test("জমা → যাচাই পাস → পর্যালোচনা → অনুমোদনে বাজার-যোগ্য", async () => {
  const svc = svcWithScan();
  const sub = svc.submit(dev, payload());
  assert.equal(sub.status, "submitted");
  assert.equal(sub.marketplaceEligible, false);
  const report = await svc.validateSubmission(dev, sub.submissionId);
  assert.equal(report.status, "awaiting_review");
  assert.equal(report.marketplaceEligible, false);
  assert.equal(svc.listReviewQueue(ops).total, 1);
  const approved = svc.decide(ops, sub.submissionId,
    { decision: "approve", checks });
  assert.equal(approved.status, "approved");
  assert.equal(approved.marketplaceEligible, true);
  // পরিসংখ্যান নিজের ভাড়াটের সারিতেই ছাঁকা (merge অডিট):
  // অন্য ভাড়াটের কর্মীর গণনায় এই জমা আসে না।
  assert.equal(svc.stats(ops).marketplaceEligible, 0);
  const stats = svc.stats({ ...ops, tenantId: "studio-1" });
  assert.equal(stats.marketplaceEligible, 1);
  assert.deepEqual([stats.customers, stats.revenue, stats.pilot],
    [0, 0, 0]);
  assert.equal(stats.auditChain, false);
});

test("scan পোর্ট অসংযুক্ত হলে unverified, অনুমোদন নয়", async () => {
  const svc = new TemplateVerificationService({});
  const sub = svc.submit(dev, payload());
  const report = await svc.validateSubmission(dev, sub.submissionId);
  assert.equal(report.status, "unverified");
  assert.equal(report.verificationState, "unverified");
  assert.equal(report.latestRun.pendingReason, "scan_unbound");
  assert.equal(report.marketplaceEligible, false);
  code(() => svc.decide(ops, sub.submissionId,
    { decision: "approve", checks }), "SCAN_UNBOUND");
  // প্রত্যাখ্যান তবু চলে, কারণসহ।
  const rejected = svc.decide(ops, sub.submissionId,
    { decision: "reject", note: "যাচাই সম্পন্ন হয়নি" });
  assert.equal(rejected.status, "rejected");
});

test("অন্যের নকশা কপি ঘোষণাতেই যাচাই ব্যর্থ, অনুমোদন অসম্ভব", async () => {
  for (const over of [{ designOrigin: "copied_exact" },
    { designOrigin: "clone_of_other" }, { originalDesign: false }]) {
    const svc = svcWithScan();
    const sub = svc.submit(dev, payload(over));
    const report = await svc.validateSubmission(dev,
      sub.submissionId);
    assert.equal(report.status, "validation_failed");
    assert.ok(report.latestRun.findings.some(
      (f) => ["copied_design", "originality_not_declared"]
        .includes(f.code)));
    code(() => svc.decide(ops, sub.submissionId,
      { decision: "approve", checks }), "VALIDATION_NOT_PASSED");
  }
});

test("scan-এ মৌলিকত্ব ব্যর্থ বা নকলের মিল ধরা পড়লে ব্যর্থ", async () => {
  const svc = new TemplateVerificationService({ scanPort: async (arg) => ({
    ...(await scanOk()(arg)),
    checks: { structure: true, permissions: true, codeSafety: true,
      externalConnections: true, mobileLayout: true,
      performance: true, originality: false },
    findings: [{ code: "copied_design", severity: "blocking",
      path: "templates/home.html" }],
  }) });
  const sub = svc.submit(dev, payload());
  const report = await svc.validateSubmission(dev, sub.submissionId);
  assert.equal(report.status, "validation_failed");
  assert.ok(report.latestRun.findings
    .some((f) => f.code === "copied_design"));
  assert.ok(report.latestRun.findings
    .some((f) => f.code === "copied_design_suspected"));
  assert.equal(report.marketplaceEligible, false);
});

test("ঘোষণায় কম, কোডে বেশি ক্ষমতা ধরা পড়ে", async () => {
  // ঘোষণাপত্রেই অতিরিক্ত ক্ষমতা।
  const svc1 = svcWithScan();
  const sub1 = svc1.submit(dev, payload({
    manifest: { capabilities: ["read_site_content", "write_media"] } }));
  const r1 = await svc1.validateSubmission(dev, sub1.submissionId);
  assert.equal(r1.status, "validation_failed");
  assert.ok(r1.latestRun.findings
    .some((f) => f.code === "permission_undeclared"));
  // scan-এ ধরা পড়া অতিরিক্ত ক্ষমতা।
  const svc2 = svcWithScan({
    detectedPermissions: ["read_site_content", "write_media"] });
  const sub2 = svc2.submit(dev, payload());
  const r2 = await svc2.validateSubmission(dev, sub2.submissionId);
  assert.equal(r2.status, "validation_failed");
  assert.deepEqual(r2.detectedPermissions,
    ["read_site_content", "write_media"]);
});

test("নিষিদ্ধ অনুমতি ঘোষণা বা ব্যবহারে পাস নয়", async () => {
  const svc = svcWithScan();
  const sub = svc.submit(dev, payload({
    declaredPermissions: [
      { permissionKey: "read_site_content",
        justification: "পৃষ্ঠার লেখা দেখাতে লাগবে" },
      { permissionKey: "read_secrets",
        justification: "গোপন তথ্য পড়তে চাই" }] }));
  const report = await svc.validateSubmission(dev, sub.submissionId);
  assert.equal(report.status, "validation_failed");
  assert.ok(report.latestRun.findings
    .some((f) => f.code === "permission_prohibited"));
});

test("লুকানো ফাইল ও মোবাইল ভাঙা প্রতিবেদনে; সংশোধনে নতুন সংস্করণ পাস", async () => {
  const svc = svcWithScan();
  const bad = svc.submit(dev, payload({ manifest: {
    files: [
      { path: "manifest.json", kind: "manifest", sizeBytes: 200,
        contentHash: "b".repeat(64) },
      { path: "templates/home.html", kind: "template",
        sizeBytes: 2000, contentHash: "c".repeat(64) },
      { path: ".hidden/track.js", kind: "script", sizeBytes: 10,
        contentHash: "e".repeat(64) },
    ],
    mobile: { responsive: false, minTouchTargetPx: 20,
      breakpoints: [1280] },
  } }));
  const failed = await svc.validateSubmission(dev, bad.submissionId);
  assert.equal(failed.status, "validation_failed");
  const codes = failed.latestRun.findings.map((f) => f.code);
  for (const c of ["hidden_file", "mobile_not_responsive",
    "touch_target_too_small", "mobile_breakpoint_missing"])
    assert.ok(codes.includes(c), c);
  assert.equal(failed.canResubmit, true);
  const fixed = svc.submit(dev, payload({
    versionLabel: "1.0.1", packageHash: "f".repeat(64),
    supersedesSubmissionId: bad.submissionId }));
  const report = await svc.validateSubmission(dev,
    fixed.submissionId);
  assert.equal(report.status, "awaiting_review");
  assert.equal(svc.getReport(dev, bad.submissionId)
    .supersededBySubmissionId, fixed.submissionId);
});

test("বাইরের হোস্ট অঘোষিত হলে বা অনুমতি ছাড়া হলে ব্যর্থ", async () => {
  const svc1 = svcWithScan({ externalHosts: ["tracker.example.com"] });
  const sub1 = svc1.submit(dev, payload());
  const r1 = await svc1.validateSubmission(dev, sub1.submissionId);
  assert.equal(r1.status, "validation_failed");
  assert.ok(r1.latestRun.findings.some(
    (f) => f.code === "external_connection_undeclared"));
  const svc2 = svcWithScan();
  const sub2 = svc2.submit(dev, payload({
    manifest: { externalHosts: ["api.example.com"] } }));
  const r2 = await svc2.validateSubmission(dev, sub2.submissionId);
  assert.equal(r2.status, "validation_failed");
  assert.ok(r2.latestRun.findings.some(
    (f) => f.code === "external_permission_missing"));
});

test("একই সংস্করণ বারবার জমা: হুবহু একই ফেরে, ভিন্ন প্যাকেজ সংঘর্ষ", () => {
  const svc = svcWithScan();
  const first = svc.submit(dev, payload());
  const again = svc.submit(dev, payload());
  assert.equal(again.submissionId, first.submissionId);
  assert.equal(again.alreadySubmitted, true);
  code(() => svc.submit(dev, payload({
    packageHash: "f".repeat(64) })), "VERSION_CONFLICT");
  const key = `req-fixed-${++seq}`;
  svc.submit(devAdmin, payload({ name: "আরেক ছাঁচ",
    clientRequestKey: key }));
  code(() => svc.submit(devAdmin, payload({ name: "তৃতীয় ছাঁচ",
    clientRequestKey: key })), "SUBMISSION_CONFLICT");
});

test("যাচাই চলাকালে প্যাকেজ বদল, চুক্তি-ভাঙা ও ব্যর্থ scan = unverified", async () => {
  const changed = new TemplateVerificationService({
    scanPort: async (arg) => ({ ...(await scanOk()(arg)),
      packageHash: "f".repeat(64) }) });
  const s1 = changed.submit(dev, payload());
  const r1 = await changed.validateSubmission(dev, s1.submissionId);
  assert.equal(r1.status, "unverified");
  assert.equal(r1.latestRun.pendingReason, "package_changed");
  assert.ok(r1.latestRun.findings
    .some((f) => f.code === "package_changed"));

  const broken = svcWithScan({ findings: [{ code: "unknown_code",
    severity: "blocking", path: null }] });
  const s2 = broken.submit(dev, payload());
  const r2 = await broken.validateSubmission(dev, s2.submissionId);
  assert.equal(r2.status, "unverified");
  assert.equal(r2.latestRun.pendingReason, "scan_contract_invalid");

  const throwing = new TemplateVerificationService({
    scanPort: async () => { throw new Error("down"); } });
  const s3 = throwing.submit(dev, payload());
  const r3 = await throwing.validateSubmission(dev, s3.submissionId);
  assert.equal(r3.status, "unverified");
  assert.equal(r3.marketplaceEligible, false);
});

test("প্রত্যাখ্যানে কারণ লাগে; অনুমোদনে চার যাচাই-চিহ্ন লাগে", async () => {
  const svc = svcWithScan();
  const report = await passed(svc);
  code(() => svc.decide(ops, report.submissionId,
    { decision: "reject" }), "REASON_REQUIRED");
  code(() => svc.decide(ops, report.submissionId,
    { decision: "approve",
      checks: { originalityChecked: true } }),
    "REVIEW_CHECKS_REQUIRED");
  const rejected = svc.decide(ops, report.submissionId,
    { decision: "reject", note: "নকশা যথেষ্ট মৌলিক নয়" });
  assert.equal(rejected.status, "rejected");
  assert.equal(svc.getReport(dev, report.submissionId).canResubmit,
    true);
});

test("কিল-সুইচে জমা/যাচাই/অনুমোদন বন্ধ, প্রত্যাখ্যান ও প্রত্যাহার চলে", async () => {
  let enabled = true;
  const svc = new TemplateVerificationService({
    scanPort: scanOk(),
    killSwitch: { isEnabled: () => enabled } });
  const report = await passed(svc);
  const second = svc.submit(dev, payload({ name: "দ্বিতীয় ছাঁচ" }));
  enabled = false;
  code(() => svc.submit(dev, payload({ name: "তৃতীয় ছাঁচ" })),
    "MODULE_DISABLED");
  await rejects(svc.validateSubmission(dev, second.submissionId),
    "MODULE_DISABLED");
  code(() => svc.decide(ops, report.submissionId,
    { decision: "approve", checks }), "MODULE_DISABLED");
  const rejected = svc.decide(ops, report.submissionId,
    { decision: "reject", note: "বন্ধ অবস্থায় প্রত্যাখ্যান" });
  assert.equal(rejected.status, "rejected");
  const withdrawn = svc.withdraw(dev, second.submissionId, {});
  assert.equal(withdrawn.status, "withdrawn");
});

test("অনুমোদন প্রত্যাহারে বাজার-যোগ্যতা ওঠে, কিল-সুইচেও চলে", async () => {
  let enabled = true;
  const svc = new TemplateVerificationService({
    scanPort: scanOk(),
    killSwitch: { isEnabled: () => enabled } });
  const report = await passed(svc);
  svc.decide(ops, report.submissionId,
    { decision: "approve", checks });
  enabled = false;
  code(() => svc.revoke(superAdmin, report.submissionId, {}),
    "REASON_REQUIRED");
  const revoked = svc.revoke(superAdmin, report.submissionId,
    { reason: "নকলের অভিযোগ প্রমাণিত" });
  assert.equal(revoked.status, "revoked");
  assert.equal(revoked.marketplaceEligible, false);
  const again = svc.revoke(superAdmin, report.submissionId,
    { reason: "আবার প্রত্যাহার" });
  assert.equal(again.alreadyRevoked, true);
});

test("প্রতিবেদনে দুই ভাষার কারণ ও চালনার ইতিহাস থাকে", async () => {
  const svc = new TemplateVerificationService({});
  const sub = svc.submit(dev, payload({
    designOrigin: "copied_exact" }));
  await svc.validateSubmission(dev, sub.submissionId);
  const report = await svc.validateSubmission(dev, sub.submissionId);
  assert.equal(report.runCount, 2);
  assert.equal(report.runs[0].result, "failed");
  const f = report.latestRun.findings
    .find((x) => x.code === "copied_design");
  assert.ok(f.messages.bn.length > 0 && f.messages.en.length > 0);
});

test("পর্দা: একটিমাত্র বাংলা|EN, অযাচাইকৃত ও যোগ্যতা সৎভাবে", async () => {
  const svc = new TemplateVerificationService({});
  const sub = svc.submit(dev, payload());
  await svc.validateSubmission(dev, sub.submissionId);
  const bn = templateVerificationScreen(svc.screenData(dev), "bn");
  assert.equal(bn.languageToggle.count, 1);
  assert.deepEqual(bn.languageToggle.options, ["bn", "en"]);
  assert.equal(bn.layout, "mobile_first_cards");
  assert.match(bn.selected.statusLabel, /অযাচাইকৃত/);
  assert.match(bn.scanLabel, /সংযুক্ত নয়/);
  assert.equal(bn.selected.marketplaceEligible, false);
  const en = templateVerificationScreen(svc.screenData(dev), "en");
  assert.match(en.selected.statusLabel, /Unverified/);
  assert.equal(en.auditChain, false);
  const empty = templateVerificationScreen(
    new TemplateVerificationService({}).screenData(dev), "bn");
  assert.equal(empty.state, "empty");
  assert.ok(empty.emptyLabel.length > 0);
});

test("পথ-কারখানা: অধিবেশন থেকে ভূমিকা, দেহে tenantId নয়", async () => {
  const svc = svcWithScan();
  const handle = createTemplateVerificationRoutes(svc);
  assert.equal(TEMPLATE_VERIFICATION_ROUTES.length, 11);
  const created = await handle({ method: "POST",
    path: "/api/platform/template-verification/submissions",
    actor: dev, body: payload() });
  assert.equal(created.status, 201);
  const id = created.body.submissionId;
  const validated = await handle({ method: "POST",
    path: `/api/platform/template-verification/submissions/${id}/validate`,
    actor: dev, body: {} });
  assert.equal(validated.body.status, "awaiting_review");
  const report = await handle({ method: "GET",
    path: `/api/platform/template-verification/submissions/${id}/report`,
    actor: ops });
  assert.equal(report.status, 200);
  const decided = await handle({ method: "POST",
    path: `/api/admin/platform/template-verification/submissions/${id}/decision`,
    actor: ops, body: { decision: "approve", checks } });
  assert.equal(decided.body.marketplaceEligible, true);
  const forged = await handle({ method: "POST",
    path: "/api/platform/template-verification/submissions",
    actor: dev, body: { ...payload(), tenantId: "other-1" } });
  assert.equal(forged.status, 400);
  assert.equal(forged.body.error.code, "FORBIDDEN_FIELD");
  assert.ok(forged.body.error.messages.bn.length > 0);
  assert.ok(forged.body.error.messages.en.length > 0);
  const wrong = await handle({ method: "DELETE",
    path: "/api/platform/template-verification/submissions",
    actor: dev });
  assert.equal(wrong.status, 405);
  const unknown = await handle({ method: "GET",
    path: "/api/elsewhere", actor: dev });
  assert.equal(unknown.status, 404);
});
