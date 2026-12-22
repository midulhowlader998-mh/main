// ধাপ ৮২১–৮২৫ QA: মূল প্রবাহের পরীক্ষা, নাম বাংলায়।
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { SecurityAuditService, AUDIT_ROLES, STAFF_ROLES, RUN_STATES,
  FINDING_STATES, SEVERITIES, CHECK_CATEGORIES,
  AUTOMATED_CATEGORIES } from "../service.js";
import { securityAuditScreen } from "../screen.js";
import { createSecurityAuditRoutes, SECURITY_AUDIT_ROUTES }
  from "../routes.js";

const admin = { tenantId: "school-1", actorId: "ta-1", role: "tenant_admin" };
const member = { tenantId: "school-1", actorId: "m-1", role: "member" };
const auditor = { tenantId: "school-1", actorId: "au-1", role: "auditor", staffGrant: true };
const verifier = { tenantId: "school-1", actorId: "v-1", role: "verifier", staffGrant: true };
const superAdmin = { tenantId: "school-1", actorId: "sa-1", role: "super_admin", staffGrant: true };
const code = (fn, expected) => assert.throws(fn,
  (e) => e.code === expected);
const def = (over = {}) => ({
  runKey: "platform-audit", titleBn: "প্ল্যাটফর্ম নিরীক্ষা",
  titleEn: "Platform audit",
  scopeBn: "অনুমতি, ভাড়াটে বিচ্ছিন্নতা ও গোপন-তথ্যের পথ",
  scopeEn: "Authorization, tenant isolation and secret handling paths",
  excludedBn: "বাইরের নিরীক্ষা ও মোবাইল অ্যাপ বাদ",
  excludedEn: "External audit and mobile apps excluded",
  subjectVersion: "1.2.0", checklistVersion: "v1",
  scopeItems: ["identity", "billing"], ...over });
const scanner = async ({ category }) => ({
  result: "pass", category, subjectVersion: "1.2.0",
  scanRef: `scan:${category}-1`, findings: [] });
const manual = ["authorization", "tenant_isolation",
  "input_validation", "audit_logging", "backup_restore",
  "abuse_rate_limit"];
function passManual(svc, actor = auditor) {
  for (const category of manual)
    svc.recordCheck(actor, "platform-audit", { category,
      result: "pass", evidenceRef: `check:${category}-1`,
      noteBn: "হাতে যাচাই করে প্রমাণ রাখা হয়েছে",
      noteEn: "Checked by hand with evidence kept" });
}
const finding = (over = {}) => ({
  category: "authorization", severity: "high",
  titleBn: "অন্যের তথ্যে প্রবেশ", titleEn: "Cross account access",
  detailBn: "অন্য ভাড়াটের নথি আইডি বসিয়ে খোলা যায়",
  detailEn: "Another tenant record opens by guessing its id",
  locationRef: "module:identity-records", ...over });

test("গণনা বাঁধা: ভূমিকা ৫, কর্মী ৩, অবস্থা ৫+৫, গুরুত্ব ৫, খাত ৮, স্বয়ংক্রিয় ২, পথ ২৩", () => {
  assert.equal(AUDIT_ROLES.length, 5);
  assert.deepEqual([...STAFF_ROLES],
    ["auditor", "verifier", "super_admin"]);
  assert.equal(RUN_STATES.length, 5);
  assert.equal(FINDING_STATES.length, 5);
  assert.equal(SEVERITIES.length, 5);
  assert.equal(CHECK_CATEGORIES.length, 8);
  assert.deepEqual([...AUTOMATED_CATEGORIES],
    ["secrets_handling", "dependency_currency"]);
  assert.equal(SECURITY_AUDIT_ROUTES.length, 23);
  assert.equal(new Set(SECURITY_AUDIT_ROUTES).size, 23);
});

test("তৈরি মানেই নিরীক্ষা হয়নি: রায় not_audited, নিরাপদ দাবি নেই, গেট বন্ধ", () => {
  const svc = new SecurityAuditService();
  const run = svc.createRun(admin, def());
  assert.equal(run.status, "not_audited");
  assert.equal(run.verdict, "not_audited");
  assert.equal(run.secureClaim, false);
  assert.equal(run.externalAudit, false);
  assert.equal(run.certification, null);
  assert.equal(run.gateAllowed, false);
  assert.equal(run.untested.length, 8);
  assert.equal(svc.gateCheck(member, "platform-audit").gateAllowed,
    false);
  const again = svc.createRun(admin, def());
  assert.equal(again.alreadyExists, true);
  code(() => svc.createRun(admin, def({ titleEn: "Other audit" })),
    "RUN_EXISTS");
});

test("পরিধি অসম্পূর্ণ হলে নিরীক্ষা হয় না: বাদ-তালিকা, মডিউল, সংস্করণ আবশ্যিক", () => {
  const svc = new SecurityAuditService();
  code(() => svc.createRun(admin, def({ excludedBn: "" })),
    "SCOPE_INSUFFICIENT");
  code(() => svc.createRun(admin, def({ scopeItems: [] })),
    "SCOPE_INSUFFICIENT");
  code(() => svc.createRun(admin, def({ scopeBn: "todo পরে" })),
    "SCOPE_INSUFFICIENT");
  code(() => svc.createRun(admin, def({ checklistVersion: "v9" })),
    "VALIDATION");
  code(() => svc.createRun(member, def()), "FORBIDDEN");
});

test("পোর্ট অসংযুক্ত: স্ক্যান unknown, স্বয়ংক্রিয় খাত হাতে পাস নয়, বন্ধ আটকায়", async () => {
  const svc = new SecurityAuditService();
  svc.createRun(admin, def());
  passManual(svc);
  code(() => svc.recordCheck(auditor, "platform-audit", {
    category: "secrets_handling", result: "pass",
    evidenceRef: "check:secrets-1", noteBn: "হাতে দেখেছি",
    noteEn: "Looked by hand" }), "AUTOMATED_ONLY");
  const scan = await svc.runScan(auditor, "platform-audit", {});
  assert.equal(scan.scanStatus, "unknown");
  assert.equal(scan.scannerPortBound, false);
  assert.deepEqual(scan.results.map((r) => r.state),
    ["unknown", "unknown"]);
  assert.deepEqual(scan.run.evaluation.unknownChecks.sort(),
    ["dependency_currency", "secrets_handling"]);
  assert.equal(scan.run.verdict, "incomplete");
  assert.throws(() => svc.closeRun(verifier, "platform-audit", {}),
    (e) => e.code === "CHECKS_INCOMPLETE"
      && e.details.unknownChecks.length === 2);
  assert.equal(svc.getRun(member, "platform-audit").status, "blocked");
});

test("পুরো প্রবাহ: স্ক্যানার+হাতের খাত পাস, স্বতন্ত্র বন্ধ, তবু সনদ নয়", async () => {
  const svc = new SecurityAuditService({ scannerPort: scanner });
  svc.createRun(admin, def());
  passManual(svc);
  const scan = await svc.runScan(auditor, "platform-audit", {});
  assert.equal(scan.scanStatus, "done");
  assert.equal(scan.run.evaluation.manualPassCount, 6);
  assert.equal(scan.run.evaluation.scannerPassCount, 2);
  const closed = svc.closeRun(verifier, "platform-audit", {});
  assert.equal(closed.status, "closed");
  assert.equal(closed.verdict, "closed_no_open_findings_in_scope");
  assert.equal(closed.gateAllowed, true);
  assert.equal(closed.secureClaim, false);
  assert.equal(closed.externalAudit, false);
  assert.equal(closed.closeRecord.closedBy, "v-1");
  assert.equal(svc.closeRun(verifier, "platform-audit", {})
    .alreadyClosed, true);
  const report = svc.report(member, "platform-audit");
  assert.equal(report.untested.length, 0);
  assert.equal(report.openExceptions.length, 0);
});

test("ত্রুটির জীবন: খোলা থাকলে বন্ধ নয়, সংশোধন দাবি, পুনঃপরীক্ষায় বন্ধ", async () => {
  const svc = new SecurityAuditService({ scannerPort: scanner });
  svc.createRun(admin, def());
  passManual(svc);
  await svc.runScan(auditor, "platform-audit", {});
  const { finding: f } = svc.addFinding(auditor, "platform-audit",
    finding());
  assert.equal(f.state, "open");
  assert.throws(() => svc.closeRun(verifier, "platform-audit", {}),
    (e) => e.code === "OPEN_FINDINGS"
      && e.details.openCriticalHigh === 1);
  const dup = svc.addFinding(auditor, "platform-audit", finding());
  assert.equal(dup.alreadyRecorded, true);
  assert.equal(svc.listFindings(member, "platform-audit").total, 1);
  code(() => svc.addFinding(auditor, "platform-audit",
    finding({ severity: "low" })), "FINDING_CONFLICT");
  svc.claimRemediation(admin, "platform-audit", f.findingId, {
    summaryBn: "ভাড়াটে পরিসর যাচাই বসানো হয়েছে সার্ভারে",
    summaryEn: "Tenant scope check added on the server",
    evidenceRef: "fix:identity-42" });
  const verified = svc.verifyFinding(verifier, "platform-audit",
    f.findingId, { decision: "close",
      reason: "আবার চেষ্টা করে আটকাতে দেখেছি" });
  assert.equal(verified.finding.state, "verified_closed");
  assert.equal(svc.closeRun(verifier, "platform-audit", {})
    .gateAllowed, true);
});

test("ব্যতিক্রম: কারণ+মেয়াদ, স্বতন্ত্র অনুমোদন, ত্রুটি বন্ধ নয়, প্রত্যাহারে আবার খোলে", async () => {
  const svc = new SecurityAuditService({ scannerPort: scanner });
  svc.createRun(admin, def());
  passManual(svc);
  await svc.runScan(auditor, "platform-audit", {});
  const { finding: f } = svc.addFinding(auditor, "platform-audit",
    finding({ severity: "medium" }));
  code(() => svc.requestException(admin, "platform-audit",
    f.findingId, { reasonBn: "এই সংস্করণে বদল ঝুঁকিপূর্ণ বলে পরে",
      reasonEn: "Changing in this version is risky",
      controlBn: "অতিরিক্ত পর্যবেক্ষণ ও হার-সীমা চালু আছে",
      controlEn: "Extra monitoring and rate limits are on",
      validForSubjectVersion: "9.9.9" }), "EXCEPTION_INVALID");
  svc.requestException(admin, "platform-audit", f.findingId, {
    reasonBn: "এই সংস্করণে বদল ঝুঁকিপূর্ণ বলে পরে করা হবে",
    reasonEn: "Changing in this version is risky, deferred",
    controlBn: "অতিরিক্ত পর্যবেক্ষণ ও হার-সীমা চালু আছে",
    controlEn: "Extra monitoring and rate limits are on",
    validForSubjectVersion: "1.2.0" });
  code(() => svc.approveException(verifier, "platform-audit",
    f.findingId, { reason: "ঠিক আছে" }), "FORBIDDEN");
  const approved = svc.approveException(superAdmin, "platform-audit",
    f.findingId, { reason: "ক্ষতিপূরণ-নিয়ন্ত্রণ দেখেছি" });
  assert.equal(approved.finding.state, "exception_approved");
  const closed = svc.closeRun(verifier, "platform-audit", {});
  assert.equal(closed.gateAllowed, true);
  assert.equal(closed.evaluation.exceptionCount, 1);
  assert.equal(svc.report(member, "platform-audit")
    .openExceptions.length, 1);
  const revoked = svc.revokeException(superAdmin, "platform-audit",
    f.findingId, { reason: "মেয়াদ শেষ, এখন ঠিক করতে হবে" });
  assert.equal(revoked.finding.state, "reopened");
  assert.equal(revoked.run.status, "blocked");
  assert.equal(revoked.run.gateAllowed, false);
});

test("critical ত্রুটিতে ব্যতিক্রম হয় না; প্রমাণ হারালে বন্ধ ত্রুটি আবার খোলে", async () => {
  const svc = new SecurityAuditService({ scannerPort: scanner });
  svc.createRun(admin, def());
  const { finding: crit } = svc.addFinding(auditor, "platform-audit",
    finding({ severity: "critical" }));
  code(() => svc.requestException(admin, "platform-audit",
    crit.findingId, { reasonBn: "পরে ঠিক করা হবে বলে রাখা হোক",
      reasonEn: "Keep it for later fixing please",
      controlBn: "পর্যবেক্ষণ চালু আছে সবসময়",
      controlEn: "Monitoring is always on here",
      validForSubjectVersion: "1.2.0" }), "EXCEPTION_INVALID");
  svc.claimRemediation(admin, "platform-audit", crit.findingId, {
    summaryBn: "প্রবেশের পথ বন্ধ করে যাচাই বসানো হয়েছে",
    summaryEn: "Access path closed and checks added",
    evidenceRef: "fix:identity-43" });
  svc.verifyFinding(verifier, "platform-audit", crit.findingId,
    { decision: "close", reason: "পুনঃপরীক্ষায় আটকেছে" });
  const lost = svc.markEvidenceLost(admin, "platform-audit",
    crit.findingId, { reason: "প্রমাণের ফাইল পাওয়া যাচ্ছে না" });
  assert.equal(lost.finding.state, "reopened");
  assert.equal(lost.finding.evidenceLost, true);
});

test("স্ক্যানের ত্রুটি লেখা হয় ছাপসহ; বিকৃত পোর্ট ফল unknown, পাস নয়", async () => {
  const withFinding = async ({ category }) => ({
    result: category === "secrets_handling" ? "fail" : "pass",
    category, subjectVersion: "1.2.0",
    scanRef: `scan:${category}-2`,
    findings: category === "secrets_handling" ? [{
      severity: "critical", titleBn: "গোপন মান লগে",
      titleEn: "Secret value in log",
      detailBn: "লগে গোপন মানের আকার পাওয়া গেছে",
      detailEn: "A secret-shaped value was found in logs",
      locationRef: "log:app-main" }] : [] });
  const svc = new SecurityAuditService({ scannerPort: withFinding });
  svc.createRun(admin, def());
  const scan = await svc.runScan(auditor, "platform-audit", {});
  assert.equal(scan.addedFindings, 1);
  assert.equal(scan.run.evaluation.failedChecks.length, 1);
  assert.equal(scan.run.evaluation.bySeverity.critical, 1);
  const again = await svc.runScan(auditor, "platform-audit", {});
  assert.equal(again.addedFindings, 0);
  assert.equal(svc.listFindings(member, "platform-audit").total, 1);

  const broken = new SecurityAuditService({
    scannerPort: async () => ({ result: "pass" }) });
  broken.createRun(admin, def());
  const bad = await broken.runScan(auditor, "platform-audit", {});
  assert.equal(bad.scanStatus, "unknown");
  assert.deepEqual(bad.results.map((r) => r.reason),
    ["port_mismatch", "port_mismatch"]);
});

test("পর্দা: একটিমাত্র বাংলা|EN, মোবাইল-প্রথম, অজানা ও পোর্ট-অসংযুক্ত স্পষ্ট", () => {
  const svc = new SecurityAuditService();
  svc.createRun(admin, def());
  const bn = securityAuditScreen(svc.screenData(member), "bn");
  assert.equal(bn.languageToggle.count, 1);
  assert.deepEqual(bn.languageToggle.options, ["bn", "en"]);
  assert.equal(bn.layout, "mobile_first_cards");
  assert.equal(bn.minTouchTargetPx, 44);
  assert.equal(bn.auditChain, false);
  assert.equal(bn.secureClaim, false);
  assert.equal(bn.externalAudit, false);
  assert.ok(bn.portLabel.includes("স্ক্যানার সংযুক্ত নয়"));
  assert.ok(bn.statusLabel.includes("নিরীক্ষা হয়নি"));
  assert.equal(bn.checkCards.length, 8);
  assert.equal(bn.untestedCards.length, 8);
  const en = securityAuditScreen(svc.screenData(member), "en");
  assert.ok(en.statusLabel.includes("Not audited"));
  const empty = securityAuditScreen(
    new SecurityAuditService().screenData(member), "bn");
  assert.equal(empty.state, "empty");
  assert.ok(empty.emptyLabel.includes("নিরাপদ বলা যাবে না"));
});

test("পথ-কারখানা: তৈরি, প্রতিবেদন, গেট ও পর্দা; অজানা পথ সৎ 404", async () => {
  const svc = new SecurityAuditService();
  const handle = createSecurityAuditRoutes(svc);
  const created = await handle({ method: "POST",
    path: "/api/platform/security-audit/runs", actor: admin,
    body: def() });
  assert.equal(created.status, 201);
  assert.equal(created.body.verdict, "not_audited");
  const report = await handle({ method: "GET",
    path: "/api/platform/security-audit/runs/platform-audit/report",
    actor: member });
  assert.equal(report.status, 200);
  assert.equal(report.body.secureClaim, false);
  assert.equal(report.body.untested.length, 8);
  const screen = await handle({ method: "GET",
    path: "/api/platform/security-audit/screen", actor: member,
    query: { locale: "en" } });
  assert.equal(screen.body.screen.languageToggle.count, 1);
  const missing = await handle({ method: "GET",
    path: "/api/platform/security-audit/nope", actor: member });
  assert.equal(missing.status, 405);
  const outside = await handle({ method: "GET",
    path: "/api/other", actor: member });
  assert.equal(outside.status, 404);
});

test("মাইগ্রেশন: ৬ টেবিল, RLS ENABLE+FORCE, তারিখ কলাম নেই, নিরাপদ দাবির কলাম নেই", () => {
  const sql = readFileSync(new URL(
    "../migrations/0001_security_audit.sql", import.meta.url), "utf8");
  const down = readFileSync(new URL(
    "../migrations/0001_security_audit.down.sql", import.meta.url),
    "utf8");
  assert.equal((sql.match(/CREATE TABLE/g) ?? []).length, 6);
  assert.equal((sql.match(/ENABLE ROW LEVEL SECURITY/g) ?? []).length, 6);
  assert.equal((sql.match(/FORCE ROW LEVEL SECURITY/g) ?? []).length, 6);
  assert.equal((down.match(/DROP TABLE/g) ?? []).length, 6);
  assert.ok(!/\b(timestamp|timestamptz|date|time)\b/i.test(
    sql.replace(/--[^\n]*/g, "")));
  assert.ok(!/secure|certified|external_audit/i.test(
    sql.replace(/--[^\n]*/g, "")));
  assert.ok(sql.includes("closed_by <> created_by"));
  assert.ok(sql.includes("verified_by <> remediated_by"));
  assert.ok(sql.includes("approved_by <> requested_by"));
});
