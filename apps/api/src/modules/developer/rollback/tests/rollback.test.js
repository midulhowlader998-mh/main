import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { RollbackService, rollbackScreen, createRollbackRoutes,
  ROLLBACK_ROUTES, ROLLBACK_KINDS, ROLLBACK_ROLES, RELEASE_STATES,
  EXECUTION_STATES, errorMessages } from "../index.js";

const dev = { tenantId: "t1", actorId: "dev1", role: "developer" };
const reviewer = { tenantId: "t1", actorId: "rev1", role: "reviewer" };
const admin = { tenantId: "t1", actorId: "root1", role: "super_admin" };
const site = { tenantId: "t1", actorId: "site1", role: "site_owner" };
const fp = (c) => c.repeat(64);
const FP = { "1.0.0": fp("a"), "1.1.0": fp("b"), "1.2.0": fp("c"),
  "2.0.0": fp("d"), "2.1.0": fp("e") };
function okPort(calls = []) {
  return async (req) => { calls.push(req);
    return { switched: true, fingerprint: req.targetFingerprint }; };
}
function setup(opts = {}) {
  const calls = [];
  const s = new RollbackService(
    { deploymentPort: okPort(calls), ...opts });
  for (const v of ["1.0.0", "1.1.0", "1.2.0", "2.0.0"])
    s.registerRelease(dev, { artifactId: "my-plugin", kind: "plugin",
      version: v, fingerprint: FP[v] });
  s.recordDeployment(site, { siteId: "site-1", artifactId: "my-plugin",
    version: "2.0.0" });
  return { s, calls };
}
const rb = (over = {}) => ({ reason: "নতুন সংস্করণে ত্রুটি",
  idempotencyKey: "key-1", ...over });

test("গণনা: ধরন ৪, ভূমিকা ৪, পথ ১৩, অবস্থা ২+২", () => {
  assert.equal(ROLLBACK_KINDS.length, 4);
  assert.equal(ROLLBACK_ROLES.length, 4);
  assert.equal(ROLLBACK_ROUTES.length, 13);
  assert.equal(new Set(ROLLBACK_ROUTES).size, 13);
  assert.equal(RELEASE_STATES.length, 2);
  assert.equal(EXECUTION_STATES.length, 2);
});

test("প্রকাশ লেখা: তালিকা, সর্বশেষ, দ্বৈত জমা, ছাপ-সংঘর্ষ", () => {
  const { s } = setup();
  const list = s.listReleases(site, "my-plugin");
  assert.equal(list.total, 4);
  assert.equal(list.latestPublished, "2.0.0");
  const dup = s.registerRelease(dev, { artifactId: "my-plugin",
    kind: "plugin", version: "1.0.0", fingerprint: FP["1.0.0"] });
  assert.equal(dup.duplicate, true);
  assert.equal(s.listReleases(site, "my-plugin").total, 4);
  assert.throws(() => s.registerRelease(dev, { artifactId: "my-plugin",
    kind: "plugin", version: "1.0.0", fingerprint: fp("f") }),
    (e) => e.code === "FINGERPRINT_CONFLICT");
});

test("ভুল আকার প্রত্যাখ্যান: সংস্করণ, ছাপ, ধরন", () => {
  const s = new RollbackService();
  for (const body of [
    { artifactId: "x-plugin", kind: "plugin", version: "1.0",
      fingerprint: FP["1.0.0"] },
    { artifactId: "x-plugin", kind: "plugin", version: "1.0.0",
      fingerprint: "xyz" },
    { artifactId: "x-plugin", kind: "widget", version: "1.0.0",
      fingerprint: FP["1.0.0"] },
  ]) assert.throws(() => s.registerRelease(dev, body));
});

test("স্থাপন খাতা: হালনাগাদ, দ্বৈত, নামা নিষেধ, প্রত্যাহারিত বসে না", () => {
  const { s } = setup();
  const same = s.recordDeployment(site, { siteId: "site-1",
    artifactId: "my-plugin", version: "2.0.0" });
  assert.equal(same.duplicate, true);
  assert.throws(() => s.recordDeployment(site, { siteId: "site-1",
    artifactId: "my-plugin", version: "1.0.0" }),
    (e) => e.code === "DOWNGRADE_REQUIRES_ROLLBACK");
  s.yankRelease(reviewer, "my-plugin", "1.2.0", { reason: "ত্রুটি" });
  assert.throws(() => s.recordDeployment(site, { siteId: "site-2",
    artifactId: "my-plugin", version: "1.2.0" }),
    (e) => e.code === "INVALID_STATE");
  s.registerRelease(dev, { artifactId: "my-plugin", kind: "plugin",
    version: "2.1.0", fingerprint: FP["2.1.0"] });
  const up = s.recordDeployment(site, { siteId: "site-1",
    artifactId: "my-plugin", version: "2.1.0" });
  assert.equal(up.previousVersion, "2.0.0");
  assert.equal(up.currentFingerprint, FP["2.1.0"]);
  assert.equal(up.revision, 2);
});

test("পূর্বরূপ: প্রত্যাহার করা এড়িয়ে ঠিক আগের প্রকাশিত", () => {
  const { s } = setup();
  s.yankRelease(reviewer, "my-plugin", "1.2.0", { reason: "ত্রুটি" });
  const p = s.previewRollback(site, "site-1", "my-plugin");
  assert.equal(p.currentVersion, "2.0.0");
  assert.equal(p.targetVersion, "1.1.0");
  assert.equal(p.targetFingerprint, FP["1.1.0"]);
  assert.deepEqual(p.skippedYanked, ["1.2.0"]);
  assert.equal(p.eligible, true);
  assert.equal(p.executable, true);
  assert.equal(p.reasonRequired, true);
  assert.match(p.previewToken, /^[0-9a-f]{64}$/);
});

test("পূর্বরূপ: লক্ষ্য না থাকলে সৎ খালি", async () => {
  const s = new RollbackService({ deploymentPort: okPort() });
  s.registerRelease(dev, { artifactId: "my-theme", kind: "theme",
    version: "1.0.0", fingerprint: FP["1.0.0"] });
  s.recordDeployment(site, { siteId: "site-1", artifactId: "my-theme",
    version: "1.0.0" });
  const p = s.previewRollback(site, "site-1", "my-theme");
  assert.equal(p.eligible, false);
  assert.equal(p.targetVersion, null);
  assert.equal(p.previewToken, null);
  await assert.rejects(s.rollback(site, "site-1", "my-theme", rb()),
    (e) => e.code === "NO_ROLLBACK_TARGET");
});

test("মূল প্রবাহ: একটানা বদল, ছাপের প্রমাণ, কারণ ও অডিট", async () => {
  const { s, calls } = setup();
  s.yankRelease(reviewer, "my-plugin", "1.2.0", { reason: "ত্রুটি" });
  const p = s.previewRollback(site, "site-1", "my-plugin");
  const done = await s.rollback(site, "site-1", "my-plugin",
    rb({ previewToken: p.previewToken }));
  assert.equal(done.rolledBack, true);
  assert.equal(done.state, "completed");
  assert.equal(done.fromVersion, "2.0.0");
  assert.equal(done.toVersion, "1.1.0");
  assert.deepEqual(done.skippedYanked, ["1.2.0"]);
  assert.equal(done.fingerprintBefore, FP["2.0.0"]);
  assert.equal(done.targetFingerprint, FP["1.1.0"]);
  assert.equal(done.fingerprintAfter, FP["1.1.0"]);
  assert.equal(done.preserved, true);
  assert.equal(done.reason, "নতুন সংস্করণে ত্রুটি");
  const dep = s.getDeployment(site, "site-1", "my-plugin");
  assert.equal(dep.currentVersion, "1.1.0");
  assert.equal(dep.currentFingerprint, FP["1.1.0"]);
  assert.equal(dep.previousVersion, "2.0.0");
  assert.equal(dep.revision, 2);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].tenantId, "t1");
  assert.equal(calls[0].toVersion, "1.1.0");
  const hist = s.history(site, "site-1", "my-plugin");
  assert.equal(hist.total, 1);
  assert.equal(s.getExecution(site, done.executionId).preserved, true);
  const audit = s.auditTrail(admin);
  assert.equal(audit.auditChain, false);
  assert.equal(audit.audit.at(-1).action, "rollback.execute");
  assert.equal(audit.audit.at(-1).outcome, "2.0.0->1.1.0");
});

test("কারণ ও পুনরাবৃত্তি-চাবি বাধ্যতামূলক", async () => {
  const { s, calls } = setup();
  await assert.rejects(s.rollback(site, "site-1", "my-plugin",
    { idempotencyKey: "k" }), (e) => e.code === "REASON_REQUIRED");
  await assert.rejects(s.rollback(site, "site-1", "my-plugin",
    { reason: "কারণ" }), (e) => e.code === "VALIDATION");
  assert.equal(calls.length, 0);
  assert.equal(s.history(site, "site-1", "my-plugin").total, 0);
});

test("পুনরাবৃত্তি: একই চাবিতে একই ফল, পোর্ট একবার; ভিন্ন অনুরোধে সংঘর্ষ", async () => {
  const { s, calls } = setup();
  const first = await s.rollback(site, "site-1", "my-plugin", rb());
  const again = await s.rollback(site, "site-1", "my-plugin", rb());
  assert.equal(again.duplicate, true);
  assert.equal(again.executionId, first.executionId);
  assert.equal(calls.length, 1);
  assert.equal(s.getDeployment(site, "site-1", "my-plugin").currentVersion,
    "1.2.0");
  await assert.rejects(s.rollback(site, "site-1", "my-plugin",
    rb({ reason: "অন্য কারণ" })),
    (e) => e.code === "IDEMPOTENCY_CONFLICT");
});

test("পোর্ট অসংযুক্ত: সৎ ৫০৩, কিছু বদলায় না, একই চাবিতে পুনঃচেষ্টা চলে", async () => {
  const { s } = setup({ deploymentPort: null });
  const p = s.previewRollback(site, "site-1", "my-plugin");
  assert.equal(p.eligible, true);
  assert.equal(p.executable, false);
  assert.equal(p.portBound, false);
  await assert.rejects(s.rollback(site, "site-1", "my-plugin", rb()),
    (e) => e.code === "PORT_UNBOUND" && e.status === 503
      && Boolean(e.details.executionId));
  const dep = s.getDeployment(site, "site-1", "my-plugin");
  assert.equal(dep.currentVersion, "2.0.0");
  assert.equal(dep.revision, 1);
  const hist = s.history(site, "site-1", "my-plugin");
  assert.equal(hist.total, 1);
  assert.equal(hist.executions[0].state, "failed");
  assert.equal(hist.executions[0].preserved, false);
  s.deploymentPort = okPort();
  const done = await s.rollback(site, "site-1", "my-plugin", rb());
  assert.equal(done.toVersion, "1.2.0");
});

test("পোর্ট ব্যর্থ বা ছাপ অমিল: চলমান সংস্করণ অক্ষত", async () => {
  for (const port of [
    async () => { throw new Error("down"); },
    async () => ({ switched: false, fingerprint: FP["1.2.0"] }),
    async () => ({ switched: true, fingerprint: fp("f") }),
    async () => null,
  ]) {
    const { s } = setup({ deploymentPort: port });
    await assert.rejects(s.rollback(site, "site-1", "my-plugin", rb()),
      (e) => e.code === "DEPLOYMENT_FAILED" && e.status === 503);
    const dep = s.getDeployment(site, "site-1", "my-plugin");
    assert.equal(dep.currentVersion, "2.0.0");
    assert.equal(dep.currentFingerprint, FP["2.0.0"]);
    assert.equal(dep.revision, 1);
  }
});

test("লক্ষ্য নির্দিষ্ট করা: ঠিক আগেরটি চলে, আরও পুরোনো নয়", async () => {
  const { s } = setup();
  await assert.rejects(s.rollback(site, "site-1", "my-plugin",
    rb({ targetVersion: "1.0.0" })),
    (e) => e.code === "TARGET_MISMATCH");
  assert.equal(s.getDeployment(site, "site-1", "my-plugin").currentVersion,
    "2.0.0");
  const done = await s.rollback(site, "site-1", "my-plugin",
    rb({ idempotencyKey: "key-2", targetVersion: "1.2.0" }));
  assert.equal(done.toVersion, "1.2.0");
});

test("পুরোনো পূর্বরূপ: মাঝখানে বদল হলে প্রত্যাখ্যান", async () => {
  const { s } = setup();
  const p = s.previewRollback(site, "site-1", "my-plugin");
  s.yankRelease(reviewer, "my-plugin", "1.2.0", { reason: "ত্রুটি" });
  await assert.rejects(s.rollback(site, "site-1", "my-plugin",
    rb({ previewToken: p.previewToken })),
    (e) => e.code === "STALE_PREVIEW");
  assert.equal(s.getDeployment(site, "site-1", "my-plugin").currentVersion,
    "2.0.0");
  const fresh = s.previewRollback(site, "site-1", "my-plugin");
  const done = await s.rollback(site, "site-1", "my-plugin",
    rb({ idempotencyKey: "key-2", previewToken: fresh.previewToken }));
  assert.equal(done.toVersion, "1.1.0");
});

test("লেখা বন্ধ: নতুন লেখা আটকায়, রোলব্যাক ও প্রত্যাহার চলে", async () => {
  const { s } = setup();
  s.writesEnabled = false;
  assert.throws(() => s.registerRelease(dev, { artifactId: "my-plugin",
    kind: "plugin", version: "2.1.0", fingerprint: FP["2.1.0"] }),
    (e) => e.code === "MODULE_DISABLED" && e.status === 503);
  assert.throws(() => s.recordDeployment(site, { siteId: "site-2",
    artifactId: "my-plugin", version: "1.0.0" }),
    (e) => e.code === "MODULE_DISABLED");
  const p = s.previewRollback(site, "site-1", "my-plugin");
  assert.equal(p.writesFrozen, true);
  assert.equal(p.executable, true);
  s.yankRelease(reviewer, "my-plugin", "2.0.0", { reason: "বিপজ্জনক" });
  const done = await s.rollback(site, "site-1", "my-plugin", rb());
  assert.equal(done.toVersion, "1.2.0");
});

test("কিল-সুইচ বন্ধ: রোলব্যাক তবু চলে", async () => {
  let publishing = true;
  const killSwitch = { isEnabled: (flag) =>
    flag !== "publishing" || publishing };
  const { s } = setup({ killSwitch });
  publishing = false;
  assert.throws(() => s.registerRelease(dev, { artifactId: "my-plugin",
    kind: "plugin", version: "2.1.0", fingerprint: FP["2.1.0"] }),
    (e) => e.code === "MODULE_DISABLED");
  const done = await s.rollback(site, "site-1", "my-plugin", rb());
  assert.equal(done.rolledBack, true);
});

test("চলমান সংস্করণ প্রত্যাহার করা হলেও রোলব্যাক হয়", async () => {
  const { s } = setup();
  s.yankRelease(dev, "my-plugin", "2.0.0", { reason: "নিরাপত্তা ত্রুটি" });
  const p = s.previewRollback(site, "site-1", "my-plugin");
  assert.equal(p.currentState, "yanked");
  assert.equal(p.targetVersion, "1.2.0");
  const done = await s.rollback(site, "site-1", "my-plugin", rb());
  assert.equal(done.preserved, true);
});

test("একসঙ্গে দুই রোলব্যাক: দ্বিতীয়টি আটকায়, একই চাবি যোগ দেয়", async () => {
  let release;
  const gate = new Promise((res) => { release = res; });
  let portCalls = 0;
  const port = async (req) => { portCalls += 1; await gate;
    return { switched: true, fingerprint: req.targetFingerprint }; };
  const { s } = setup({ deploymentPort: port });
  const first = s.rollback(site, "site-1", "my-plugin", rb());
  const joined = s.rollback(site, "site-1", "my-plugin", rb());
  await assert.rejects(s.rollback(site, "site-1", "my-plugin",
    rb({ idempotencyKey: "key-2" })),
    (e) => e.code === "ROLLBACK_IN_PROGRESS");
  assert.throws(() => s.recordDeployment(site, { siteId: "site-1",
    artifactId: "my-plugin", version: "2.0.0" }),
    (e) => e.code === "ROLLBACK_IN_PROGRESS");
  assert.throws(() => s.yankRelease(reviewer, "my-plugin", "1.2.0",
    { reason: "ত্রুটি" }), (e) => e.code === "ROLLBACK_IN_PROGRESS");
  release();
  const [a, b] = await Promise.all([first, joined]);
  assert.equal(a.executionId, b.executionId);
  assert.equal(b.duplicate, true);
  assert.equal(portCalls, 1);
});

test("ধাপে ধাপে পেছনে: প্রতিবার ঠিক আগেরটি, শেষে লক্ষ্য নেই", async () => {
  const { s } = setup();
  const seen = [];
  for (let i = 1; i <= 3; i += 1) {
    const done = await s.rollback(site, "site-1", "my-plugin",
      rb({ idempotencyKey: `key-${i}` }));
    seen.push(done.toVersion);
  }
  assert.deepEqual(seen, ["1.2.0", "1.1.0", "1.0.0"]);
  await assert.rejects(s.rollback(site, "site-1", "my-plugin",
    rb({ idempotencyKey: "key-4" })),
    (e) => e.code === "NO_ROLLBACK_TARGET");
  assert.equal(s.history(site, "site-1", "my-plugin").total, 4);
});

test("পর্দা: সৎ খালি, একটিমাত্র ভাষা-বদল, পোর্ট ছাড়া বোতাম নয়", async () => {
  const empty = rollbackScreen({}, "bn");
  assert.equal(empty.layout, "mobile-first");
  assert.equal(empty.languageToggle.count, 1);
  assert.ok(empty.emptyLabel);
  assert.equal(empty.history.emptyLabel.length > 0, true);
  assert.equal(empty.canRollback, false);
  const { s } = setup({ deploymentPort: null });
  const dep = s.getDeployment(site, "site-1", "my-plugin");
  const preview = s.previewRollback(site, "site-1", "my-plugin");
  const en = rollbackScreen({ deployment: dep, preview, history: [],
    role: "site_owner" }, "en");
  assert.equal(en.headline, "Rollback");
  assert.equal(en.preview.targetVersion, "1.2.0");
  assert.ok(en.preview.portUnboundLabel.includes("not connected"));
  assert.equal(en.canRollback, false);
  s.deploymentPort = okPort();
  const done = await s.rollback(site, "site-1", "my-plugin", rb());
  const after = rollbackScreen({ deployment:
    s.getDeployment(site, "site-1", "my-plugin"),
    preview: s.previewRollback(site, "site-1", "my-plugin"),
    history: s.history(site, "site-1", "my-plugin").executions,
    role: "site_owner" }, "bn");
  assert.equal(after.history.total, 1);
  assert.equal(after.history.cards[0].executionId, done.executionId);
  assert.ok(after.history.cards[0].preservedLabel);
  assert.equal(after.canRollback, true);
});

test("পথ-কারখানা: পুরো প্রবাহ, ৪০৫ ও ৪০৪ দুই ভাষায়", async () => {
  const calls = [];
  const s = new RollbackService({ deploymentPort: okPort(calls) });
  const handle = createRollbackRoutes(s);
  let r = await handle({ method: "POST",
    path: "/api/developer/rollback/releases", actor: dev,
    body: { artifactId: "my-app", kind: "app", version: "1.0.0",
      fingerprint: FP["1.0.0"] } });
  assert.equal(r.status, 201);
  await handle({ method: "POST", path: "/api/developer/rollback/releases",
    actor: dev, body: { artifactId: "my-app", kind: "app",
      version: "1.1.0", fingerprint: FP["1.1.0"] } });
  r = await handle({ method: "POST",
    path: "/api/developer/rollback/deployments", actor: site,
    body: { siteId: "site-1", artifactId: "my-app", version: "1.1.0" } });
  assert.equal(r.status, 201);
  r = await handle({ method: "GET",
    path: "/api/developer/rollback/deployments/site-1/my-app/preview",
    actor: site });
  assert.equal(r.body.targetVersion, "1.0.0");
  r = await handle({ method: "POST",
    path: "/api/developer/rollback/deployments/site-1/my-app/rollback",
    actor: site, body: rb({ previewToken: r.body.previewToken }) });
  assert.equal(r.status, 200);
  assert.equal(r.body.preserved, true);
  r = await handle({ method: "GET",
    path: "/api/developer/rollback/screen", actor: site,
    query: { siteId: "site-1", artifactId: "my-app", locale: "en" } });
  assert.equal(r.body.screen.history.total, 1);
  r = await handle({ method: "DELETE",
    path: "/api/developer/rollback/deployments", actor: site });
  assert.equal(r.status, 405);
  assert.ok(r.body.error.messages.bn && r.body.error.messages.en);
  r = await handle({ method: "GET", path: "/api/unknown", actor: site });
  assert.equal(r.status, 404);
  r = await handle({ method: "GET",
    path: "/api/developer/rollback/deployments/%E0%A4/site-1",
    actor: site });
  assert.equal(r.status, 404);
});

test("মাইগ্রেশন পাঠে: ৪ টেবিলে বাধ্যতামূলক RLS, down, ছাপের বাধা", () => {
  const sql = readFileSync(new URL(
    "../migrations/0001_rollback.sql", import.meta.url), "utf8");
  const down = readFileSync(new URL(
    "../migrations/0001_rollback.down.sql", import.meta.url), "utf8");
  for (const t of ["rollback_releases", "rollback_deployments",
    "rollback_executions", "rollback_audit"]) {
    assert.ok(sql.includes(`CREATE TABLE ${t}`), t);
    assert.ok(sql.includes(`ALTER TABLE ${t} FORCE ROW LEVEL SECURITY`), t);
    assert.ok(down.includes(`DROP TABLE IF EXISTS ${t}`), t);
  }
  assert.ok(sql.includes("fingerprint_after = target_fingerprint"));
  assert.ok(sql.includes("state = 'completed'"));
  assert.ok(sql.includes("NOT applied"));
});

test("পরিসংখ্যান ও ত্রুটি-বার্তা: গ্রাহক ০, আয় ০, পাইলট ০; সব বার্তা দুই ভাষায়", async () => {
  const { s } = setup();
  await s.rollback(site, "site-1", "my-plugin", rb());
  const stats = s.stats(admin);
  assert.equal(stats.customers, 0);
  assert.equal(stats.revenue, 0);
  assert.equal(stats.pilot, 0);
  assert.equal(stats.completedRollbacks, 1);
  assert.equal(stats.deploymentPortBound, true);
  assert.equal(stats.auditChain, false);
  for (const code of ["VALIDATION", "NOT_FOUND", "PORT_UNBOUND",
    "NO_ROLLBACK_TARGET", "STALE_PREVIEW", "MODULE_DISABLED"]) {
    const m = errorMessages(code);
    assert.ok(m.bn.length > 0 && m.en.length > 0, code);
  }
});
