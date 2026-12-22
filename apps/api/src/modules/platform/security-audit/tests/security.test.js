// ধাপ ৮২৫ Security যাচাই: অনুমতি, ভাড়াটে বিচ্ছিন্নতা, চার-চোখ,
// গোপন তথ্য ও কিল-সুইচ — আক্রমণকারীর চোখে, নাম বাংলায়।
import test from "node:test";
import assert from "node:assert/strict";
import { SecurityAuditService } from "../service.js";
import { createSecurityAuditRoutes } from "../routes.js";

const admin = { tenantId: "school-1", actorId: "ta-1", role: "tenant_admin" };
const member = { tenantId: "school-1", actorId: "m-1", role: "member" };
const auditor = { tenantId: "school-1", actorId: "au-1", role: "auditor", staffGrant: true };
const verifier = { tenantId: "school-1", actorId: "v-1", role: "verifier", staffGrant: true };
const superAdmin = { tenantId: "school-1", actorId: "sa-1", role: "super_admin", staffGrant: true };
const otherTenant = { tenantId: "school-2", actorId: "ta-9", role: "tenant_admin" };
const code = (fn, expected) => assert.throws(fn,
  (e) => e.code === expected);
const def = (over = {}) => ({
  runKey: "platform-audit", titleBn: "প্ল্যাটফর্ম নিরীক্ষা",
  titleEn: "Platform audit",
  scopeBn: "অনুমতি, ভাড়াটে বিচ্ছিন্নতা ও গোপন-তথ্যের পথ",
  scopeEn: "Authorization, tenant isolation and secret handling paths",
  excludedBn: "বাইরের নিরীক্ষা বাদ আছে এখানে",
  excludedEn: "External audit is excluded here",
  subjectVersion: "1.2.0", checklistVersion: "v1",
  scopeItems: ["identity"], ...over });
const scanner = async ({ category }) => ({
  result: "pass", category, subjectVersion: "1.2.0",
  scanRef: `scan:${category}-1`, findings: [] });
const manual = ["authorization", "tenant_isolation",
  "input_validation", "audit_logging", "backup_restore",
  "abuse_rate_limit"];
async function readyRun(svc, creator = admin) {
  svc.createRun(creator, def());
  for (const category of manual)
    svc.recordCheck(auditor, "platform-audit", { category,
      result: "pass", evidenceRef: `check:${category}-1`,
      noteBn: "হাতে যাচাই করে প্রমাণ রাখা হয়েছে",
      noteEn: "Checked by hand with evidence kept" });
  await svc.runScan(auditor, "platform-audit", {});
}
const finding = (over = {}) => ({
  category: "authorization", severity: "high",
  titleBn: "অন্যের তথ্যে প্রবেশ", titleEn: "Cross account access",
  detailBn: "অন্য ভাড়াটের নথি আইডি বসিয়ে খোলা যায়",
  detailEn: "Another tenant record opens by guessing its id",
  locationRef: "module:identity-records", ...over });

test("কর্মী ভূমিকা grant ছাড়া denied; সদস্যের গায়ে grant থাকলেও কর্মী ক্ষমতা নয়", async () => {
  const svc = new SecurityAuditService({ scannerPort: scanner });
  svc.createRun(admin, def());
  const noGrant = { ...auditor, staffGrant: false };
  code(() => svc.recordCheck(noGrant, "platform-audit", {
    category: "authorization", result: "pass",
    evidenceRef: "check:auth-1", noteBn: "যাচাই করেছি",
    noteEn: "Checked it" }), "FORBIDDEN");
  await assert.rejects(svc.runScan(noGrant, "platform-audit", {}),
    (e) => e.code === "FORBIDDEN");
  code(() => svc.closeRun({ ...verifier, staffGrant: undefined },
    "platform-audit", {}), "FORBIDDEN");
  code(() => svc.auditTrail({ ...superAdmin, staffGrant: false }),
    "FORBIDDEN");
  code(() => svc.recordCheck({ ...member, staffGrant: true },
    "platform-audit", { category: "authorization", result: "pass",
      evidenceRef: "check:auth-1", noteBn: "যাচাই করেছি",
      noteEn: "Checked it" }), "FORBIDDEN");
  code(() => svc.addFinding(member, "platform-audit", finding()),
    "FORBIDDEN");
  code(() => svc.createRun({ tenantId: "school-1", actorId: "x-1",
    role: "root" }, def({ runKey: "other-audit" })), "FORBIDDEN");
});

test("অন্য ভাড়াটের নিরীক্ষা ও ত্রুটি সব পথে NOT_FOUND", async () => {
  const svc = new SecurityAuditService({ scannerPort: scanner });
  await readyRun(svc);
  const { finding: f } = svc.addFinding(auditor, "platform-audit",
    finding());
  code(() => svc.getRun(otherTenant, "platform-audit"), "NOT_FOUND");
  code(() => svc.report(otherTenant, "platform-audit"), "NOT_FOUND");
  code(() => svc.gateCheck(otherTenant, "platform-audit"), "NOT_FOUND");
  code(() => svc.listFindings(otherTenant, "platform-audit"),
    "NOT_FOUND");
  code(() => svc.claimRemediation(otherTenant, "platform-audit",
    f.findingId, { summaryBn: "ঠিক করে ফেলেছি সবকিছু",
      summaryEn: "Fixed everything completely",
      evidenceRef: "fix:x-1" }), "NOT_FOUND");
  assert.equal(svc.listRuns(otherTenant).total, 0);
  assert.equal(svc.auditTrail({ tenantId: "school-2",
    actorId: "sa-9", role: "super_admin", staffGrant: true }).total, 0);
  assert.equal(svc.stats({ tenantId: "school-2", actorId: "sa-9",
    role: "super_admin", staffGrant: true }).runs, 0);
  const handle = createSecurityAuditRoutes(svc);
  const res = await handle({ method: "GET",
    path: "/api/platform/security-audit/runs/platform-audit",
    actor: otherTenant });
  assert.equal(res.status, 404);
  assert.equal(res.body.error.code, "NOT_FOUND");
});

test("দেহ থেকে ভূমিকা, অবস্থা বা নিরাপদ দাবি বসানো যায় না", () => {
  const svc = new SecurityAuditService();
  for (const bad of [{ role: "super_admin" }, { staffGrant: true },
    { status: "closed" }, { verdict: "secure" }, { secure: true },
    { secureClaim: true }, { certified: true },
    { externalAudit: true }, { closedBy: "v-1" },
    { tenantId: "school-2" }, { gateAllowed: true },
    { scannerPortBound: true }, { auditChain: true }])
    code(() => svc.createRun(admin, def(bad)), "FORBIDDEN_FIELD");
  svc.createRun(admin, def());
  code(() => svc.addFinding(auditor, "platform-audit",
    finding({ reportedBy: "someone-else" })), "FORBIDDEN_FIELD");
  code(() => svc.closeRun(verifier, "platform-audit",
    { secureClaim: true }), "FORBIDDEN_FIELD");
});

test("চার-চোখ: নিজের তৈরি/লেখা ত্রুটি/সংশোধন নিজে বন্ধ বা অনুমোদন নয়", async () => {
  const svc = new SecurityAuditService({ scannerPort: scanner });
  // verifier নিজে নিরীক্ষা তৈরি করলে নিজে বন্ধ করতে পারেন না।
  const verifierCreator = { ...verifier, actorId: "v-creator" };
  const svc2 = new SecurityAuditService({ scannerPort: scanner });
  svc2.createRun(admin, def());
  code(() => svc2.closeRun({ ...verifier, actorId: "ta-1" },
    "platform-audit", {}), "SELF_AUDIT");
  await readyRun(svc);
  const { finding: f } = svc.addFinding(auditor, "platform-audit",
    finding());
  // ত্রুটি লেখা নিরীক্ষা-বন্ধকারী হতে পারে না (একই ব্যক্তি verifier সেজে)।
  code(() => svc.closeRun({ ...verifier, actorId: "au-1" },
    "platform-audit", {}), "SELF_AUDIT");
  svc.claimRemediation(admin, "platform-audit", f.findingId, {
    summaryBn: "ভাড়াটে পরিসর যাচাই বসানো হয়েছে সার্ভারে",
    summaryEn: "Tenant scope check added on the server",
    evidenceRef: "fix:identity-42" });
  code(() => svc.verifyFinding({ ...verifier, actorId: "au-1" },
    "platform-audit", f.findingId,
    { decision: "close", reason: "নিজের ত্রুটি নিজে বন্ধ" }),
    "SELF_AUDIT");
  code(() => svc.verifyFinding({ ...superAdmin, actorId: "ta-1" },
    "platform-audit", f.findingId,
    { decision: "close", reason: "নিজের সংশোধন নিজে বন্ধ" }),
    "SELF_AUDIT");
  // ব্যতিক্রম: আবেদনকারী বা লেখক সুপার-অ্যাডমিন সেজে অনুমোদন নয়।
  const { finding: g } = svc.addFinding(auditor, "platform-audit",
    finding({ severity: "medium", titleEn: "Weak rate limit",
      titleBn: "দুর্বল হার-সীমা", locationRef: "module:gateway" }));
  svc.requestException(admin, "platform-audit", g.findingId, {
    reasonBn: "এই সংস্করণে বদল ঝুঁকিপূর্ণ বলে পরে করা হবে",
    reasonEn: "Changing in this version is risky, deferred",
    controlBn: "অতিরিক্ত পর্যবেক্ষণ ও হার-সীমা চালু আছে",
    controlEn: "Extra monitoring and rate limits are on",
    validForSubjectVersion: "1.2.0" });
  code(() => svc.approveException({ ...superAdmin, actorId: "ta-1" },
    "platform-audit", g.findingId, { reason: "নিজের আবেদন" }),
    "SELF_AUDIT");
  code(() => svc.approveException({ ...superAdmin, actorId: "au-1" },
    "platform-audit", g.findingId, { reason: "নিজের ত্রুটি" }),
    "SELF_AUDIT");
  assert.ok(verifierCreator);
});

test("প্রমাণে গোপন মান, মার্কআপ ও বাইরের লিংক প্রত্যাখ্যাত; উত্তরে গোপন ফেরে না", () => {
  const svc = new SecurityAuditService();
  svc.createRun(admin, def());
  code(() => svc.addFinding(auditor, "platform-audit", finding({
    detailEn: "Found password= hunter2 in the log output here" })),
    "SECRET_IN_EVIDENCE");
  code(() => svc.addFinding(auditor, "platform-audit", finding({
    detailBn: "<script>alert(1)</script> চালানো যায় এখানে" })),
    "PLAIN_TEXT_ONLY");
  const { finding: f } = svc.addFinding(auditor, "platform-audit",
    finding());
  code(() => svc.claimRemediation(admin, "platform-audit",
    f.findingId, { summaryBn: "চাবি বদলে নতুন করে বসানো হয়েছে",
      summaryEn: "Rotated api_key= abc123 and redeployed it",
      evidenceRef: "fix:identity-42" }), "SECRET_IN_EVIDENCE");
  const view = JSON.stringify(svc.getRun(member, "platform-audit"));
  assert.ok(!view.includes("hunter2"));
  assert.ok(!view.includes("abc123"));
});

test("কিল-সুইচ: নতুন কাজ ও শিথিল বন্ধ, আটকানো/আবার খোলা/প্রত্যাহার চলে", async () => {
  let enabled = true;
  const killSwitch = { isEnabled: (name) =>
    name === "security_audit" ? enabled : true };
  const svc = new SecurityAuditService({ scannerPort: scanner,
    killSwitch });
  await readyRun(svc);
  const { finding: f } = svc.addFinding(auditor, "platform-audit",
    finding({ severity: "medium" }));
  svc.requestException(admin, "platform-audit", f.findingId, {
    reasonBn: "এই সংস্করণে বদল ঝুঁকিপূর্ণ বলে পরে করা হবে",
    reasonEn: "Changing in this version is risky, deferred",
    controlBn: "অতিরিক্ত পর্যবেক্ষণ ও হার-সীমা চালু আছে",
    controlEn: "Extra monitoring and rate limits are on",
    validForSubjectVersion: "1.2.0" });
  svc.approveException(superAdmin, "platform-audit", f.findingId,
    { reason: "নিয়ন্ত্রণ দেখেছি" });
  svc.closeRun(verifier, "platform-audit", {});
  enabled = false;
  code(() => svc.createRun(admin, def({ runKey: "second-audit" })),
    "MODULE_DISABLED");
  code(() => svc.recordCheck(auditor, "platform-audit", {
    category: "authorization", result: "pass",
    evidenceRef: "check:auth-2", noteBn: "আবার যাচাই করেছি",
    noteEn: "Checked again here" }), "MODULE_DISABLED");
  await assert.rejects(svc.runScan(auditor, "platform-audit", {}),
    (e) => e.code === "MODULE_DISABLED");
  code(() => svc.addFinding(auditor, "platform-audit",
    finding({ titleEn: "Another issue", locationRef: "module:x" })),
    "MODULE_DISABLED");
  code(() => svc.closeRun(verifier, "platform-audit", {}),
    "MODULE_DISABLED");
  // কড়া পথগুলো তবু চলে।
  const revoked = svc.revokeException(superAdmin, "platform-audit",
    f.findingId, { reason: "বন্ধ অবস্থাতেও প্রত্যাহার চলবে" });
  assert.equal(revoked.finding.state, "reopened");
  assert.equal(revoked.run.status, "blocked");
  const blocked = svc.blockRun(auditor, "platform-audit",
    { reason: "সন্দেহজনক অবস্থা, আটকে রাখা হলো" });
  assert.equal(blocked.status, "blocked");
  const withdrawn = svc.withdrawRun(admin, "platform-audit",
    { reason: "পরিধি বদলে নতুন করে শুরু হবে" });
  assert.equal(withdrawn.status, "withdrawn");
  // কিল-সুইচ নিজে ভাঙলেও fail-closed।
  const broken = new SecurityAuditService({
    killSwitch: { isEnabled: () => { throw new Error("down"); } } });
  code(() => broken.createRun(admin, def()), "MODULE_DISABLED");
});

test("বন্ধের পর নতুন ত্রুটি বা আবার খোলা গেট নামিয়ে দেয়; পুরনো সংস্করণের ব্যতিক্রম নয়", async () => {
  const svc = new SecurityAuditService({ scannerPort: scanner });
  await readyRun(svc);
  svc.closeRun(verifier, "platform-audit", {});
  assert.equal(svc.gateCheck(member, "platform-audit").gateAllowed,
    true);
  svc.addFinding(auditor, "platform-audit", finding());
  const gate = svc.gateCheck(member, "platform-audit");
  assert.equal(gate.gateAllowed, false);
  assert.ok(gate.reasons.includes("open_findings"));
  assert.equal(gate.secureClaim, false);
});

test("পরিসংখ্যান ও অডিট শুধু সুপার-অ্যাডমিনের; গ্রাহক/আয়/পাইলট শূন্য", async () => {
  const svc = new SecurityAuditService({ scannerPort: scanner });
  await readyRun(svc);
  svc.closeRun(verifier, "platform-audit", {});
  code(() => svc.stats(verifier), "FORBIDDEN");
  code(() => svc.auditTrail(auditor), "FORBIDDEN");
  const stats = svc.stats(superAdmin);
  assert.equal(stats.runs, 1);
  assert.equal(stats.gateAllowed, 1);
  assert.equal(stats.secureClaim, false);
  assert.equal(stats.externalAudit, false);
  assert.equal(stats.auditChain, false);
  assert.equal(stats.customers, 0);
  assert.equal(stats.revenue, 0);
  assert.equal(stats.pilot, 0);
  const trail = svc.auditTrail(superAdmin);
  assert.ok(trail.total >= 9);
  assert.equal(trail.auditChain, false);
});
