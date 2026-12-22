import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { SecurityScanService, securityScanScreen,
  securityScanErrorScreen, createSecurityScanRoutes,
  SECURITY_SCAN_ROUTES, errorMessages, ERROR_TEXT, FINDING_TEXT,
  SEVERITY_TEXT, RULE_CATALOGUE } from "../index.js";

const dev = { tenantId: "t1", actorId: "dev1", role: "developer" };
const dev2 = { tenantId: "t1", actorId: "dev2", role: "developer" };
const otherTenant = { tenantId: "t2", actorId: "dev9", role: "developer" };
const reviewer = { tenantId: "t1", actorId: "sec1", role: "security_reviewer" };
const admin = { tenantId: "t1", actorId: "root1", role: "super_admin" };
const mk = (opts = {}) => new SecurityScanService(opts);
const FAKE_SECRET = "sk-" + "a1".repeat(12);
const clean = (over = {}) => ({
  submissionId: "sub-1", kind: "plugin", version: "1.0.0",
  manifest: { name: "আমার প্লাগইন", license: "MIT",
    permissions: [{ capability: "content.read",
      purposeBn: "লেখা পড়তে" }],
    dependencies: [{ name: "left-pad", version: "1.3.0" }] },
  files: [{ path: "index.js",
    content: "import pad from 'left-pad';\nexport const x = pad('হ্যালো', 5);\n" }],
  ...over,
});
const rules = (r) => r.findings.map((f) => f.ruleId);

test("পরিষ্কার জমা পাস, rules_only ঘোষিত, প্রকাশের দরজা খোলা", async () => {
  const s = mk();
  const r = await s.createScan(dev, clean());
  assert.equal(r.verdict, "passed");
  assert.deepEqual(r.findings, []);
  assert.equal(r.scannerBound, false);
  assert.equal(r.scannerMode, "rules_only");
  assert.equal(r.publishGate.canPublish, true);
  assert.equal(s.publishGate(dev, "sub-1").canPublish, true);
  assert.equal(s.listScans(dev).total, 1);
});

test("স্ক্যান না থাকলে প্রকাশের দরজা বন্ধ, কারণ দুই ভাষায়", () => {
  const s = mk();
  const gate = s.publishGate(dev, "sub-none");
  assert.equal(gate.canPublish, false);
  assert.equal(gate.reason, "no_scan");
  assert.ok(gate.messages.bn.length > 0 && gate.messages.en.length > 0);
});

test("ফাইলে গোপন তথ্য critical, প্রকাশ বন্ধ, মান ফেরে না", async () => {
  const s = mk();
  const body = clean({ files: [{ path: "config.js",
    content: `export const key = "${FAKE_SECRET}";` }] });
  const r = await s.createScan(dev, body);
  assert.equal(r.verdict, "blocked");
  assert.ok(rules(r).includes("secret_in_file"));
  assert.equal(r.findingCounts.critical >= 1, true);
  assert.equal(r.publishGate.canPublish, false);
  assert.equal(r.publishGate.reason, "critical_findings");
  assert.ok(!JSON.stringify(r).includes(FAKE_SECRET));
  const f = r.findings.find((x) => x.ruleId === "secret_in_file");
  assert.equal(f.severity, "critical");
  assert.ok(f.messages.bn.length > 0 && f.messages.en.length > 0);
  assert.ok(f.fix.bn.length > 0 && f.fix.en.length > 0);
  assert.equal(s.publishGate(dev, "sub-1").canPublish, false);
});

test(".env ফাইল ও ম্যানিফেস্টের গোপন তথ্য critical", async () => {
  const s = mk();
  const r1 = await s.createScan(dev, clean({
    files: [{ path: ".env", content: "MODE=prod" },
      { path: "index.js", content: "export const x = 1;" }] }));
  assert.equal(r1.verdict, "blocked");
  assert.ok(rules(r1).includes("secret_file"));
  const r2 = await s.createScan(dev, clean({
    submissionId: "sub-2",
    manifest: { name: "x", homepage: `https://x.test/?k=${FAKE_SECRET}` } }));
  assert.equal(r2.verdict, "blocked");
  assert.ok(rules(r2).includes("secret_in_manifest"));
  assert.ok(!JSON.stringify(r2).includes(FAKE_SECRET));
});

test("বিপজ্জনক ম্যানিফেস্ট-ক্ষেত্র critical, অচেনা ক্ষেত্র medium সতর্কতা", async () => {
  const s = mk();
  const r = await s.createScan(dev, clean({
    manifest: { name: "x", disableSandbox: true, skipScan: true } }));
  assert.equal(r.verdict, "blocked");
  assert.ok(rules(r).includes("dangerous_manifest_field"));
  const mild = await s.createScan(dev, clean({ submissionId: "sub-3",
    manifest: { name: "x", অচেনা: 1, sandbox: true,
      dependencies: [{ name: "left-pad", version: "1.3.0" }] } }));
  assert.equal(mild.verdict, "passed");
  assert.ok(rules(mild).includes("unknown_manifest_field"));
  assert.ok(!rules(mild).includes("dangerous_manifest_field"));
});

test("install স্ক্রিপ্ট high — পর্যালোচনা ছাড়া প্রকাশ নয়", async () => {
  const s = mk();
  const r = await s.createScan(dev, clean({
    manifest: { name: "x", scripts: { postinstall: "node setup.js" } } }));
  assert.equal(r.verdict, "review_required");
  assert.ok(rules(r).includes("install_script"));
  assert.equal(r.publishGate.canPublish, false);
  assert.equal(r.publishGate.reason, "review_required");
});

test("অনুমতি: নিষিদ্ধ critical, অচেনা high, উচ্চ-ঝুঁকি ও উদ্দেশ্য", async () => {
  const s = mk();
  const never = await s.createScan(dev, clean({
    manifest: { name: "x", permissions: ["db.read"] } }));
  assert.equal(never.verdict, "blocked");
  assert.ok(rules(never).includes("never_permission"));
  const wild = await s.createScan(dev, clean({ submissionId: "sub-4",
    manifest: { name: "x", permissions: ["content.*"] } }));
  assert.ok(rules(wild).includes("never_permission"));
  const unknown = await s.createScan(dev, clean({ submissionId: "sub-5",
    manifest: { name: "x", permissions: ["teleport.use"] } }));
  assert.equal(unknown.verdict, "review_required");
  assert.ok(rules(unknown).includes("unknown_permission"));
  const highNoPurpose = await s.createScan(dev, clean({
    submissionId: "sub-6",
    manifest: { name: "x", permissions: ["location.read.precise"] } }));
  assert.equal(highNoPurpose.verdict, "review_required");
  assert.ok(rules(highNoPurpose).includes("high_risk_permission"));
  assert.ok(rules(highNoPurpose).includes("permission_purpose_missing"));
  const highOk = await s.createScan(dev, clean({ submissionId: "sub-7",
    manifest: { name: "x", permissions: [{ capability: "notify.send",
      purposeBn: "খবর পাঠাতে" }],
      dependencies: [{ name: "left-pad", version: "1.3.0" }] } }));
  assert.equal(highOk.verdict, "passed");
  assert.ok(rules(highOk).includes("high_risk_permission"));
});

test("নির্ভরতা: অঘোষিত high, বাঁধাহীন ও অবিশ্বস্ত উৎস high", async () => {
  const s = mk();
  const undeclared = await s.createScan(dev, clean({
    manifest: { name: "x" },
    files: [{ path: "index.js",
      content: "import _ from 'lodash';\nexport const x = _;" }] }));
  assert.equal(undeclared.verdict, "review_required");
  assert.ok(rules(undeclared).includes("undeclared_dependency"));
  const unpinned = await s.createScan(dev, clean({ submissionId: "sub-8",
    manifest: { name: "x",
      dependencies: [{ name: "left-pad", version: "latest" }] } }));
  assert.ok(rules(unpinned).includes("unpinned_dependency"));
  const untrusted = await s.createScan(dev, clean({ submissionId: "sub-9",
    manifest: { name: "x", dependencies: [{ name: "left-pad",
      version: "git+https://example.test/x.git" }] } }));
  assert.ok(rules(untrusted).includes("untrusted_dependency_source"));
  const dup = await s.createScan(dev, clean({ submissionId: "sub-10",
    manifest: { name: "x", dependencies: [
      { name: "left-pad", version: "1.3.0" },
      { name: "left-pad", version: "1.2.0" }] } }));
  assert.ok(rules(dup).includes("duplicate_dependency"));
  const catalogue = s.ruleCatalogue(dev);
  assert.equal(catalogue.dependencyVulnerabilityCheck, false);
});

test("বিপজ্জনক কোড-আকার high, অনিরাপদ HTML medium, লুকানো অংশ medium", async () => {
  const s = mk();
  const r = await s.createScan(dev, clean({
    manifest: { name: "x" },
    files: [{ path: "index.js",
      content: "export const run = (c) => eval(c);" }] }));
  assert.equal(r.verdict, "review_required");
  assert.ok(rules(r).includes("dangerous_code_pattern"));
  const html = await s.createScan(dev, clean({ submissionId: "sub-11",
    manifest: { name: "x" },
    files: [{ path: "view.js",
      content: "export const v = (el, t) => { el.innerHTML = t; };" }] }));
  assert.equal(html.verdict, "passed");
  assert.ok(rules(html).includes("unsafe_html_pattern"));
  const blob = await s.createScan(dev, clean({ submissionId: "sub-12",
    manifest: { name: "x" },
    files: [{ path: "data.js",
      content: `export const d = "${"QUJD".repeat(150)}";` }] }));
  assert.ok(rules(blob).includes("obfuscated_content"));
});

test("ফাইল-ঝুঁকি: বাইনারি, সংকুচিত, পথ-আক্রমণ, symlink, খালি প্যাকেজ", async () => {
  const s = mk();
  const cases = [
    [{ path: "tool.exe", sizeBytes: 10 }, "executable_file", "review_required"],
    [{ path: "bundle.zip", sizeBytes: 10 }, "nested_archive", "review_required"],
    [{ path: "../outside.js", content: "export const x = 1;" },
      "dangerous_path", "blocked"],
    [{ path: "/etc/passwd.js", content: "export const x = 1;" },
      "dangerous_path", "blocked"],
    [{ path: "link.js", type: "symlink" }, "symlink_file", "review_required"],
    [{ path: "main.js" }, "unscannable_file", "review_required"],
  ];
  let i = 0;
  for (const [file, rule, verdict] of cases) {
    i += 1;
    const r = await s.createScan(dev, clean({
      submissionId: `sub-f${i}`, manifest: { name: "x" }, files: [file] }));
    assert.ok(rules(r).includes(rule), rule);
    assert.equal(r.verdict, verdict, rule);
    assert.equal(r.publishGate.canPublish, false, rule);
  }
  const empty = await s.createScan(dev, clean({
    submissionId: "sub-empty", manifest: { name: "x" }, files: [] }));
  assert.equal(empty.verdict, "blocked");
  assert.ok(rules(empty).includes("empty_package"));
});

test("পুনঃস্ক্যান: ঠিক করে আবার দিলে নতুন রেকর্ড, দরজা সর্বশেষ ধরে", async () => {
  const s = mk();
  const bad = await s.createScan(dev, clean({
    files: [{ path: "index.js",
      content: "export const r = (c) => eval(c);" }] }));
  assert.equal(bad.verdict, "review_required");
  const fixed = await s.rescan(dev, bad.scanId, clean());
  assert.equal(fixed.verdict, "passed");
  assert.equal(fixed.attempt, 2);
  assert.equal(fixed.previousScanId, bad.scanId);
  assert.equal(s.scanDetail(dev, bad.scanId).verdict, "review_required");
  assert.equal(s.publishGate(dev, "sub-1").canPublish, true);
  await assert.rejects(
    () => s.rescan(dev, bad.scanId, clean({ submissionId: "sub-other" })),
    (e) => e.code === "RESCAN_MISMATCH");
  await assert.rejects(() => s.rescan(dev2, bad.scanId, clean()),
    (e) => e.code === "NOT_FOUND");
});

test("আপিল: ভুল-ধরা উল্টালে দরজা খোলে, মূল রায় অপরিবর্তিত", async () => {
  const s = mk();
  const r = await s.createScan(dev, clean({
    manifest: { name: "x" },
    files: [{ path: "index.js",
      content: "export const run = (c) => eval(c);" }] }));
  const appeal = s.createAppeal(dev, r.scanId,
    { note: `এটি পরীক্ষার কোড, চাবি ${FAKE_SECRET} নয়` });
  assert.equal(appeal.status, "pending");
  assert.ok(!JSON.stringify(appeal).includes(FAKE_SECRET));
  assert.throws(() => s.createAppeal(dev, r.scanId, { note: "আবার" }),
    (e) => e.code === "APPEAL_ALREADY_PENDING");
  assert.throws(() => s.decideAppeal(dev, appeal.appealId,
    { outcome: "overturned" }), (e) => e.code === "FORBIDDEN");
  const decided = s.decideAppeal(reviewer, appeal.appealId,
    { outcome: "overturned", note: "ভুল ধরা" });
  assert.equal(decided.status, "overturned");
  assert.equal(s.scanDetail(dev, r.scanId).verdict, "review_required");
  const gate = s.publishGate(dev, "sub-1");
  assert.equal(gate.canPublish, true);
  assert.equal(gate.reason, "cleared_by_appeal");
  assert.throws(() => s.decideAppeal(reviewer, appeal.appealId,
    { outcome: "upheld" }), (e) => e.code === "APPEAL_ALREADY_DECIDED");
});

test("গোপন তথ্যের critical আপিলে উল্টানো যায় না, শুধু upheld", async () => {
  const s = mk();
  const r = await s.createScan(dev, clean({
    files: [{ path: "c.js", content: `export const k = "${FAKE_SECRET}";` }] }));
  const appeal = s.createAppeal(dev, r.scanId, { note: "ভুল ধরা মনে হয়" });
  assert.throws(() => s.decideAppeal(reviewer, appeal.appealId,
    { outcome: "overturned" }),
    (e) => e.code === "APPEAL_NOT_OVERTURNABLE");
  const decided = s.decideAppeal(reviewer, appeal.appealId,
    { outcome: "upheld" });
  assert.equal(decided.status, "upheld");
  assert.equal(s.publishGate(dev, "sub-1").canPublish, false);
  const passed = await s.createScan(dev, clean({ submissionId: "sub-ok" }));
  assert.throws(() => s.createAppeal(dev, passed.scanId, { note: "কেন" }),
    (e) => e.code === "APPEAL_NOT_ALLOWED");
});

test("দৃশ্যমানতা: নিজের, পর্যালোচক/সুপার-অ্যাডমিন সব, অন্যের নয়", async () => {
  const s = mk();
  const r = await s.createScan(dev, clean());
  assert.equal(s.scanDetail(reviewer, r.scanId).scanId, r.scanId);
  assert.equal(s.scanDetail(admin, r.scanId).scanId, r.scanId);
  assert.throws(() => s.scanDetail(dev2, r.scanId),
    (e) => e.code === "NOT_FOUND");
  assert.throws(() => s.scanDetail(otherTenant, r.scanId),
    (e) => e.code === "NOT_FOUND");
  assert.equal(s.listScans(dev2).total, 0);
  assert.equal(s.listScans(reviewer, { verdict: "passed" }).total, 1);
  assert.equal(s.scanFindings(dev, r.scanId).findings.length, 0);
  await assert.rejects(() => s.createScan(reviewer, clean()),
    (e) => e.code === "FORBIDDEN");
});

test("প্রান্তিক: অতিবড় প্যাকেজ ৪১৩, ভুল কাঠামো প্রত্যাখ্যান, দ্বৈত জমা এক রেকর্ড", async () => {
  const s = mk({ maxFiles: 2 });
  await assert.rejects(() => s.createScan(dev, clean({
    files: [1, 2, 3].map((n) => ({ path: `f${n}.js`,
      content: "export const x = 1;" })) })),
    (e) => e.code === "PACKAGE_TOO_LARGE" && e.status === 413);
  await assert.rejects(() => s.createScan(dev, clean({ kind: "game" })),
    (e) => e.code === "VALIDATION");
  await assert.rejects(() => s.createScan(dev, clean({ manifest: null })),
    (e) => e.code === "VALIDATION");
  const body = { ...clean(), idempotencyKey: "key-1" };
  const first = await s.createScan(dev, body);
  const again = await s.createScan(dev, body);
  assert.equal(again.scanId, first.scanId);
  assert.equal(again.duplicate, true);
  assert.equal(s.listScans(dev).total, 1);
  await assert.rejects(() => s.createScan(dev,
    { ...clean({ version: "2.0.0" }), idempotencyKey: "key-1" }),
    (e) => e.code === "IDEMPOTENCY_CONFLICT");
});

test("হার-সীমা ৪২৯ ও জানালা পেরোলে আবার চলে; লেখা বন্ধে ৫০৩", async () => {
  let now = 1000000;
  const s = mk({ now: () => now, rateLimit: { limit: 2, windowSec: 60 } });
  await s.createScan(dev, clean());
  await s.createScan(dev, clean({ submissionId: "sub-2" }));
  await assert.rejects(() => s.createScan(dev, clean({ submissionId: "sub-3" })),
    (e) => e.code === "RATE_LIMITED" && e.status === 429
      && e.details.retryAfterSec >= 1);
  now += 61000;
  assert.equal((await s.createScan(dev,
    clean({ submissionId: "sub-3" }))).verdict, "passed");
  const off = mk({ writesEnabled: false });
  await assert.rejects(() => off.createScan(dev, clean()),
    (e) => e.code === "MODULE_DISABLED" && e.status === 503);
  assert.equal(off.publishGate(dev, "sub-1").canPublish, false);
});

test("পর্দা বাংলা/ইংরেজি, মোবাইল-প্রথম, এক ভাষা-বদল, সৎ খালি অবস্থা", async () => {
  const s = mk();
  const emptyBn = securityScanScreen({ scans: [], appeals: [] }, "bn");
  assert.equal(emptyBn.layout, "mobile-first");
  assert.equal(emptyBn.languageToggle.count, 1);
  assert.ok(emptyBn.scans.emptyLabel.length > 0);
  assert.ok(emptyBn.scanner.stateLabel.includes("নিয়মভিত্তিক"));
  assert.equal(emptyBn.scanner.dependencyVulnerabilityCheck, false);
  const r = await s.createScan(dev, clean({
    files: [{ path: "c.js", content: `export const k = "${FAKE_SECRET}";` }] }));
  for (const loc of ["bn", "en"]) {
    const screen = securityScanScreen(
      { scans: [s.scanDetail(dev, r.scanId)], appeals: [] }, loc);
    assert.equal(screen.locale, loc);
    assert.equal(screen.verdicts.blocked.value, 1);
    assert.equal(screen.scans.cards[0].canPublish, false);
    assert.equal(screen.scans.cards[0].canAppeal, true);
    assert.equal(screen.scans.cards[0].canRescan, true);
    assert.ok(screen.scans.cards[0].findings[0].message.length > 0);
    assert.ok(!JSON.stringify(screen).includes(FAKE_SECRET));
  }
  const err = securityScanErrorScreen("NOT_FOUND", "en");
  assert.equal(err.state, "error");
  assert.equal(err.message, ERROR_TEXT.NOT_FOUND.en);
});

test("সব ত্রুটি, ফলাফল ও গুরুত্ব বার্তা দুই ভাষায়; নিয়ম-তালিকা মেলে", () => {
  for (const [code, t] of Object.entries(ERROR_TEXT)) {
    assert.ok(t.bn.length > 0 && t.en.length > 0, code);
    assert.equal(errorMessages(code), t);
  }
  for (const [ruleId, severity] of Object.entries(RULE_CATALOGUE)) {
    assert.ok(FINDING_TEXT[ruleId], ruleId);
    assert.ok(FINDING_TEXT[ruleId].bn.length > 0, ruleId);
    assert.ok(FINDING_TEXT[ruleId].en.length > 0, ruleId);
    assert.ok(FINDING_TEXT[ruleId].fixBn.length > 0, ruleId);
    assert.ok(FINDING_TEXT[ruleId].fixEn.length > 0, ruleId);
    assert.ok(SEVERITY_TEXT[severity], ruleId);
  }
});

test("পথ-কারখানা: স্ক্যান, ফলাফল, দরজা, পর্দা ও ত্রুটি-আকার", async () => {
  const s = mk();
  const handle = createSecurityScanRoutes(s);
  assert.equal(SECURITY_SCAN_ROUTES.length, 13);
  const created = await handle({ method: "POST",
    path: "/api/developer/security/scans", actor: dev, body: clean() });
  assert.equal(created.status, 201);
  assert.equal(created.body.verdict, "passed");
  const findings = await handle({ method: "GET",
    path: `/api/developer/security/scans/${created.body.scanId}/findings`,
    actor: dev });
  assert.equal(findings.status, 200);
  const gate = await handle({ method: "GET",
    path: "/api/developer/security/submissions/sub-1/publish-gate",
    actor: dev });
  assert.equal(gate.body.canPublish, true);
  const screen = await handle({ method: "GET",
    path: "/api/developer/security/screen", actor: dev,
    query: { locale: "en" } });
  assert.equal(screen.body.screen.locale, "en");
  const missing = await handle({ method: "GET",
    path: "/api/developer/security/scans/nope", actor: dev });
  assert.equal(missing.status, 404);
  assert.ok(missing.body.error.messages.bn.length > 0);
  const wrong = await handle({ method: "DELETE",
    path: "/api/developer/security/scans", actor: dev });
  assert.equal(wrong.status, 405);
});

test("মাইগ্রেশন: RLS জোরপূর্বক, কাঁচা বিষয়বস্তুর কলাম নেই, down সম্পূর্ণ", () => {
  const up = readFileSync(new URL(
    "../migrations/0001_security_scan.sql", import.meta.url), "utf8");
  const down = readFileSync(new URL(
    "../migrations/0001_security_scan.down.sql", import.meta.url), "utf8");
  for (const t of ["developer_security_scans",
    "developer_security_scan_findings",
    "developer_security_scan_appeals",
    "developer_security_scan_audit"]) {
    assert.ok(up.includes(`ALTER TABLE ${t} FORCE ROW LEVEL SECURITY`), t);
    assert.ok(down.includes(`DROP TABLE IF EXISTS ${t}`), t);
  }
  assert.ok(!/\bcontent\s+text\b/.test(up));
  assert.ok(!/secret_value|raw_content/.test(up));
  assert.ok(up.includes("rules_only"));
  assert.ok(up.includes("secret_in_file"));
});

test("পরিসংখ্যান ও অডিট: ভূমিকা-বাঁধা, ০/০/০ সৎ", async () => {
  const s = mk();
  await s.createScan(dev, clean());
  const stats = s.stats(admin);
  assert.equal(stats.scans, 1);
  assert.equal(stats.byVerdict.passed, 1);
  assert.equal(stats.scannerMode, "rules_only");
  assert.equal(stats.dependencyVulnerabilityCheck, false);
  assert.equal(stats.auditChain, false);
  assert.deepEqual([stats.customers, stats.revenue, stats.pilot], [0, 0, 0]);
  assert.throws(() => s.stats(dev), (e) => e.code === "FORBIDDEN");
  assert.ok(s.auditTrail(reviewer).total >= 1);
  assert.throws(() => s.auditTrail(dev), (e) => e.code === "FORBIDDEN");
});
