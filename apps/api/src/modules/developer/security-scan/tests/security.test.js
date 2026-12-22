import { test } from "node:test";
import assert from "node:assert/strict";
import { SecurityScanService, createSecurityScanRoutes }
  from "../index.js";

const dev = { tenantId: "t1", actorId: "dev1", role: "developer" };
const otherTenant = { tenantId: "t2", actorId: "dev9", role: "developer" };
const reviewer = { tenantId: "t1", actorId: "sec1", role: "security_reviewer" };
const admin = { tenantId: "t1", actorId: "root1", role: "super_admin" };
const FAKE_SECRET = "sk-" + "b2".repeat(12);
const clean = (over = {}) => ({
  submissionId: "sub-1", kind: "mini_app", version: "1.0.0",
  manifest: { name: "অ্যাপ",
    permissions: [{ capability: "ui.render", purposeBn: "পর্দা দেখাতে" }] },
  files: [{ path: "index.js", content: "export const x = 1;\n" }],
  ...over,
});

test("দেহে ভাড়াটে/ভূমিকা/রায়/দরজা দাবি করলে প্রত্যাখ্যান", async () => {
  const s = new SecurityScanService();
  for (const extra of [
    { tenantId: "t2" }, { role: "super_admin" }, { verdict: "passed" },
    { canPublish: true }, { findings: [] }, { scannerBound: true },
    { scannerMode: "rules_plus_scanner" }, { attempt: 9 },
  ]) await assert.rejects(() => s.createScan(dev, { ...clean(), ...extra }),
    (e) => e.code === "FORBIDDEN_FIELD", JSON.stringify(extra));
  assert.equal(s.listScans(dev).total, 0);
  assert.equal(s.publishGate(dev, "sub-1").canPublish, false);
});

test("বিপজ্জনক চাবি (__proto__ জাতীয়) গভীরে থাকলেও প্রত্যাখ্যান", async () => {
  const s = new SecurityScanService();
  const body = clean();
  body.manifest = JSON.parse('{"name":"x","__proto__":{"polluted":true}}');
  await assert.rejects(() => s.createScan(dev, body),
    (e) => e.code === "FORBIDDEN_FIELD");
  assert.equal({}.polluted, undefined);
});

test("স্ক্যানার শুধু কঠোর করে; critical-এ ডাকই পায় না, রায় নামে না", async () => {
  let calls = 0;
  const lenient = { scan: async () => { calls += 1;
    return { findings: [] }; } };
  const s = new SecurityScanService({ scanner: lenient });
  assert.equal(s.scannerMode, "rules_plus_scanner");
  const blocked = await s.createScan(dev, clean({
    files: [{ path: "c.js", content: `export const k = "${FAKE_SECRET}";` }] }));
  assert.equal(blocked.verdict, "blocked");
  assert.equal(calls, 0);
  const review = await s.createScan(dev, clean({ submissionId: "sub-2",
    manifest: { name: "x", permissions: ["teleport.use"] } }));
  assert.equal(review.verdict, "review_required");
  assert.equal(calls, 1);
  const strict = new SecurityScanService({ scanner: {
    scan: async () => ({ findings: [
      { ruleId: "secret_in_file", severity: "info", path: "index.js" }] }) } });
  const escalated = await strict.createScan(dev, clean());
  assert.equal(escalated.verdict, "blocked");
  const f = escalated.findings.find((x) => x.ruleId === "secret_in_file");
  assert.equal(f.severity, "critical");
  assert.equal(f.source, "scanner");
});

test("স্ক্যানার বিকৃত/নীরব/ব্যতিক্রম হলে review_required, পাস নয়", async () => {
  for (const scanner of [
    { scan: async () => null },
    { scan: async () => ({ findings: "none" }) },
    { scan: async () => ({ findings: [{ severity: "fatal" }] }) },
    { scan: async () => { throw new Error("scanner-secret-detail"); } },
  ]) {
    const s = new SecurityScanService({ scanner });
    const r = await s.createScan(dev, clean());
    assert.equal(r.verdict, "review_required");
    assert.ok(r.findings.some((f) => f.ruleId === "scanner_unavailable"));
    assert.equal(r.publishGate.canPublish, false);
    assert.ok(!JSON.stringify(r).includes("scanner-secret-detail"));
  }
  const slow = new SecurityScanService({ scannerTimeoutMs: 20,
    scanner: { scan: () => new Promise((res) =>
      setTimeout(() => res({ findings: [] }), 200)) } });
  const r = await slow.createScan(dev, clean());
  assert.equal(r.verdict, "review_required");
});

test("গোপন মান কোথাও ফেরে না: উত্তর, তালিকা, অডিট, পর্দা-পথ", async () => {
  const s = new SecurityScanService();
  const handle = createSecurityScanRoutes(s);
  const created = await handle({ method: "POST",
    path: "/api/developer/security/scans", actor: dev,
    body: clean({ manifest: { name: "x", homepage: FAKE_SECRET },
      files: [{ path: `keys/${FAKE_SECRET}.js`,
        content: `export const k = "${FAKE_SECRET}";` }] }) });
  assert.equal(created.status, 201);
  assert.equal(created.body.verdict, "blocked");
  const everything = JSON.stringify([
    created.body, s.listScans(reviewer), s.auditTrail(reviewer),
    s.stats(admin),
    await handle({ method: "GET", path: "/api/developer/security/screen",
      actor: dev })]);
  assert.ok(!everything.includes(FAKE_SECRET));
});

test("ভাড়াটে বিচ্ছিন্নতা: অন্য ভাড়াটের স্ক্যান/আপিল/দরজা দেখা যায় না", async () => {
  const s = new SecurityScanService();
  const r = await s.createScan(dev, clean({
    manifest: { name: "x", permissions: ["teleport.use"] } }));
  const appeal = s.createAppeal(dev, r.scanId, { note: "ভুল ধরা" });
  assert.throws(() => s.scanDetail(otherTenant, r.scanId),
    (e) => e.code === "NOT_FOUND");
  assert.equal(s.listScans(otherTenant).total, 0);
  assert.equal(s.listAppeals(otherTenant).total, 0);
  assert.equal(s.publishGate(otherTenant, "sub-1").reason, "no_scan");
  const foreignReviewer = { tenantId: "t2", actorId: "sec9",
    role: "security_reviewer" };
  assert.throws(() => s.decideAppeal(foreignReviewer, appeal.appealId,
    { outcome: "overturned" }), (e) => e.code === "NOT_FOUND");
  assert.equal(s.listAppeals(reviewer).total, 1);
});

test("ভূমিকা-সীমানা: পর্যালোচক স্ক্যান/আপিল বানাতে পারেন না, নিজে সিদ্ধান্ত নয়", async () => {
  const s = new SecurityScanService();
  await assert.rejects(() => s.createScan(reviewer, clean()),
    (e) => e.code === "FORBIDDEN");
  await assert.rejects(() => s.createScan(admin, clean()),
    (e) => e.code === "FORBIDDEN");
  await assert.rejects(() => s.createScan(
    { tenantId: "t1", actorId: "u1", role: "member" }, clean()),
    (e) => e.code === "FORBIDDEN");
  await assert.rejects(() => s.createScan(null, clean()),
    (e) => e.code === "FORBIDDEN");
  const r = await s.createScan(dev, clean({
    manifest: { name: "x", permissions: ["teleport.use"] } }));
  assert.throws(() => s.createAppeal(reviewer, r.scanId, { note: "x" }),
    (e) => e.code === "FORBIDDEN");
  const appeal = s.createAppeal(dev, r.scanId, { note: "ভুল ধরা" });
  assert.throws(() => s.decideAppeal(admin, appeal.appealId,
    { outcome: "overturned" }), (e) => e.code === "FORBIDDEN");
});

test("স্ক্যান এড়ানোর চেষ্টা: লুকানো পথ, দ্বৈত পথ, সংকুচিত ও বাইনারি ধরা পড়ে", async () => {
  const s = new SecurityScanService();
  const r = await s.createScan(dev, clean({
    manifest: { name: "x" },
    files: [
      { path: "src/../../escape.js", content: "export const x = 1;" },
      { path: "index.js", content: "export const x = 1;" },
      { path: "index.js", content: "export const y = 2;" },
      { path: "assets/payload.zip", sizeBytes: 99 },
      { path: "src/code.js", content: "export const z = 3;\u0000binary" },
      { path: "node_modules/evil/index.js",
        content: "export const e = 1;" },
      { path: ".git/config", content: "[core]" },
    ] }));
  const found = r.findings.map((f) => f.ruleId);
  for (const rule of ["dangerous_path", "duplicate_path",
    "nested_archive", "unscannable_file", "vendored_code",
    "vcs_directory"])
    assert.ok(found.includes(rule), rule);
  assert.equal(r.verdict, "blocked");
  assert.equal(r.publishGate.canPublish, false);
});

test("অতিবড় ও বিকৃত ইনপুটে সৎ প্রত্যাখ্যান, পাসের রেকর্ড হয় না", async () => {
  const s = new SecurityScanService({ maxTotalContentChars: 50 });
  await assert.rejects(() => s.createScan(dev, clean({
    files: [{ path: "index.js", content: "x".repeat(100) }] })),
    (e) => e.code === "PACKAGE_TOO_LARGE");
  await assert.rejects(() => s.createScan(dev, clean({
    files: [{ path: "index.js", content: 42 }] })),
    (e) => e.code === "VALIDATION");
  await assert.rejects(() => s.createScan(dev, clean({
    manifest: { name: "x", permissions: "all" } })),
    (e) => e.code === "VALIDATION");
  assert.equal(s.listScans(dev).total, 0);
  assert.equal(s.publishGate(dev, "sub-1").canPublish, false);
});

test("আপিলের নোট ও সিদ্ধান্ত-নোট ছেঁটে থাকে", async () => {
  const s = new SecurityScanService();
  const r = await s.createScan(dev, clean({
    manifest: { name: "x", permissions: ["teleport.use"] } }));
  const appeal = s.createAppeal(dev, r.scanId,
    { note: `আমার চাবি ${FAKE_SECRET} ভুলে লিখেছি` });
  assert.ok(!appeal.note.includes(FAKE_SECRET));
  const decided = s.decideAppeal(reviewer, appeal.appealId,
    { outcome: "upheld", note: `চাবি ${FAKE_SECRET} দেখা গেছে` });
  assert.ok(!JSON.stringify(decided).includes(FAKE_SECRET));
});
