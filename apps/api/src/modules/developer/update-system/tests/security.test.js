import { test } from "node:test";
import assert from "node:assert/strict";
import { UpdateSystemService, updateSystemScreen,
  createUpdateSystemRoutes } from "../index.js";

const dev = { tenantId: "t1", actorId: "dev1", role: "developer" };
const dev2 = { tenantId: "t1", actorId: "dev2", role: "developer" };
const other = { tenantId: "t2", actorId: "dev9", role: "developer" };
const otherAdmin = { tenantId: "t2", actorId: "root9",
  role: "super_admin" };
const reviewer = { tenantId: "t1", actorId: "rev1",
  role: "reviewer" };
const site = { tenantId: "t1", actorId: "site1",
  role: "site_owner" };
const admin = { tenantId: "t1", actorId: "root1",
  role: "super_admin" };
const fp = (c) => c.repeat(64);
const body = (over = {}) => ({
  releaseId: "aurora-1-1-0", kind: "theme",
  artifactId: "aurora-theme", version: "1.1.0",
  rollbackVersion: "1.0.0",
  changelogBn: "নতুন রঙ।", changelogEn: "New colours.",
  breaking: false, mandatorySecurity: false, channel: "stable",
  contentHash: fp("a"), stages: [5, 100], ...over });
const check = (over = {}) => ({ kind: "theme",
  artifactId: "aurora-theme", currentVersion: "1.0.0",
  bucket: 0, ...over });
const throwsCode = (fn, code) =>
  assert.throws(fn, (e) => e.code === code);
function rolling(s, over = {}) {
  const r = s.createRelease(dev, body(over));
  s.approveRelease(reviewer, r.releaseId,
    { mandatoryConfirmed: true });
  return s.startRollout(dev, r.releaseId);
}

test("অন্য ভাড়াটের রিলিজ: সব পথে পাওয়া যায়নি, অস্তিত্ব ফাঁস নয়", async () => {
  const s = new UpdateSystemService();
  const r = rolling(s);
  for (const actor of [other, otherAdmin]) {
    throwsCode(() => s.getRelease(actor, r.releaseId), "NOT_FOUND");
    throwsCode(() => s.rollbackRelease(actor, r.releaseId),
      "NOT_FOUND");
    throwsCode(() => s.pauseRollout(actor, r.releaseId),
      "NOT_FOUND");
    assert.equal(s.listReleases(actor).total, 0);
    const a = await s.checkAvailability(actor, check());
    assert.equal(a.known, false);
    assert.equal(a.updateAvailable, null);
  }
  assert.equal(s.auditTrail(admin).total > 0, true);
  assert.equal(s.auditTrail(otherAdmin).total, 0);
});

test("খসড়া অন্য ডেভেলপার ও সাইট-মালিকের কাছে অদৃশ্য", async () => {
  const s = new UpdateSystemService();
  const r = s.createRelease(dev, body());
  for (const actor of [dev2, site]) {
    throwsCode(() => s.getRelease(actor, r.releaseId), "NOT_FOUND");
    assert.equal(s.listReleases(actor).total, 0);
    const a = await s.checkAvailability(actor, check());
    assert.equal(a.known, false);
    assert.equal(a.reason, "registry_unbound");
  }
  s.approveRelease(reviewer, r.releaseId, {});
  const a = await s.checkAvailability(site, check());
  assert.equal(a.known, false);
  s.startRollout(dev, r.releaseId);
  assert.equal(s.listReleases(site).total, 1);
});

test("দেহে পরিচয়, অবস্থা বা জীবন্ত দাবি ঢোকালে প্রত্যাখ্যান", () => {
  const s = new UpdateSystemService();
  for (const f of ["tenantId", "actorId", "role", "ownerId",
    "state", "status", "currentPercent", "stageIndex", "percent",
    "delivered", "appliedCount", "live", "isAdmin", "superAdmin",
    "auditChain", "registryBound", "updateAvailable", "eligible",
    "actionRequired", "signature", "unknownField"])
    throwsCode(() => s.createRelease(dev, body({ [f]: true })),
      "FORBIDDEN_FIELD");
  assert.equal(s.listReleases(dev).total, 0);
});

test("ভূমিকার সীমা: সাইট-মালিক লিখতে পারেন না, পর্যালোচক তৈরি নয়", () => {
  const s = new UpdateSystemService();
  for (const actor of [site, reviewer, admin])
    throwsCode(() => s.createRelease(actor, body()), "FORBIDDEN");
  const r = rolling(s);
  throwsCode(() => s.advanceRollout(site, r.releaseId), "FORBIDDEN");
  throwsCode(() => s.rollbackRelease(site, r.releaseId),
    "FORBIDDEN");
  throwsCode(() => s.advanceRollout(dev2, r.releaseId),
    "FORBIDDEN");
  throwsCode(() => s.updateRelease(dev2, r.releaseId, {}),
    "FORBIDDEN");
  throwsCode(() => s.stats(dev), "FORBIDDEN");
  throwsCode(() => s.auditTrail(dev), "FORBIDDEN");
  throwsCode(() => s.listReleases(
    { tenantId: "t1", actorId: "x", role: "nobody" }), "FORBIDDEN");
  throwsCode(() => s.listReleases(null), "FORBIDDEN");
});

test("জাল বাধ্যতামূলক পতাকা ও ধাপ এড়ানোর পথ নেই", async () => {
  const s = new UpdateSystemService();
  const r = rolling(s);
  throwsCode(() => s.updateRelease(dev, r.releaseId,
    { mandatorySecurity: true,
      securityReasonCode: "active_exploit" }), "INVALID_STATE");
  const a = await s.checkAvailability(site,
    check({ bucket: 99 }));
  assert.equal(a.mandatorySecurity, false);
  await assert.rejects(s.checkAvailability(site,
    { ...check(), live: true }),
    (e) => e.code === "FORBIDDEN_FIELD");
  throwsCode(() => s.advanceRollout(dev, r.releaseId)
    && s.advanceRollout(dev, r.releaseId), "INVALID_STATE");
});

test("পোর্ট ছাড়া ভুয়া সাফল্য নেই, পোর্টের মিথ্যা উত্তরেও নয়", async () => {
  let s = new UpdateSystemService();
  let a = await s.checkAvailability(site,
    check({ artifactId: "ghost-theme" }));
  assert.notEqual(a.updateAvailable, false);
  assert.equal(a.updateAvailable, null);
  s = new UpdateSystemService({ registryPort: {
    lookup: async () => ({ latestVersion: "1.0.0",
      rollbackVersion: "0.9.0", mandatorySecurity: "yes",
      changelogBn: "ক", changelogEn: "x" }) } });
  a = await s.checkAvailability(site,
    check({ artifactId: "ghost-theme" }));
  assert.equal(a.known, false);
  assert.equal(a.mandatorySecurity, null);
});

test("অডিট ও পর্দায় পরিবর্তন-তালিকা বা ছাপের বাড়তি ফাঁস নয়", () => {
  const s = new UpdateSystemService();
  rolling(s);
  const audit = JSON.stringify(s.auditTrail(admin));
  assert.ok(!audit.includes("নতুন রঙ"));
  assert.ok(!audit.includes(fp("a")));
  assert.equal(s.auditTrail(admin).auditChain, false);
  const screen = updateSystemScreen({
    releases: s.listReleases(dev).releases, role: "developer",
    registryBound: false }, "bn");
  assert.ok(!JSON.stringify(screen).includes(fp("a")));
  assert.equal(screen.releases.cards[0].live, false);
});

test("গোপন-আকারের লেখা ও ভাঙা ছাপ প্রত্যাখ্যান", () => {
  const s = new UpdateSystemService();
  throwsCode(() => s.createRelease(dev, body({
    changelogEn: "key sk-123456789012345678901234" })),
    "CHANGELOG_REQUIRED");
  throwsCode(() => s.createRelease(dev,
    body({ contentHash: "xyz" })), "VALIDATION");
  throwsCode(() => s.createRelease(dev,
    body({ version: "1.1" })), "INVALID_VERSION");
  assert.equal(s.listReleases(dev).total, 0);
});

test("পথ-স্তরে ভূমিকা-দাবি ও অন্য ভাড়াটে আটকায়", async () => {
  const s = new UpdateSystemService();
  const h = createUpdateSystemRoutes(s);
  const base = "/api/developer/update-system";
  let r = await h({ method: "POST", path: `${base}/releases`,
    actor: dev, body: body({ role: "super_admin" }) });
  assert.equal(r.status, 400);
  assert.equal(r.body.error.code, "FORBIDDEN_FIELD");
  assert.ok(r.body.error.messages.bn.length > 0);
  assert.ok(r.body.error.messages.en.length > 0);
  await h({ method: "POST", path: `${base}/releases`,
    actor: dev, body: body() });
  r = await h({ method: "GET",
    path: `${base}/releases/aurora-1-1-0`, actor: otherAdmin });
  assert.equal(r.status, 404);
  r = await h({ method: "POST",
    path: `${base}/availability/check`, actor: other,
    body: check() });
  assert.equal(r.body.known, false);
  assert.equal(r.body.updateAvailable, null);
});

test("থামানো রিলিজ আবার চালু বা এগোনো যায় না", () => {
  const s = new UpdateSystemService();
  const r = rolling(s);
  s.haltRollout(reviewer, r.releaseId,
    { reasonCode: "security_issue" });
  throwsCode(() => s.resumeRollout(dev, r.releaseId),
    "INVALID_STATE");
  throwsCode(() => s.advanceRollout(dev, r.releaseId),
    "INVALID_STATE");
  throwsCode(() => s.startRollout(dev, r.releaseId),
    "INVALID_STATE");
  assert.equal(s.getRelease(dev, r.releaseId).state, "halted");
});
