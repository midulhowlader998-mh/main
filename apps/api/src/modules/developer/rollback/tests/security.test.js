import { test } from "node:test";
import assert from "node:assert/strict";
import { RollbackService, createRollbackRoutes,
  errorMessages } from "../index.js";

const dev = { tenantId: "t1", actorId: "dev1", role: "developer" };
const dev2 = { tenantId: "t1", actorId: "dev2", role: "developer" };
const reviewer = { tenantId: "t1", actorId: "rev1", role: "reviewer" };
const admin = { tenantId: "t1", actorId: "root1", role: "super_admin" };
const site = { tenantId: "t1", actorId: "site1", role: "site_owner" };
const site2 = { tenantId: "t1", actorId: "site2", role: "site_owner" };
const otherTenant = { tenantId: "t2", actorId: "site9", role: "site_owner" };
const otherAdmin = { tenantId: "t2", actorId: "root9", role: "super_admin" };
const fp = (c) => c.repeat(64);
function setup(opts = {}) {
  const calls = [];
  const s = new RollbackService({ deploymentPort: async (req) => {
    calls.push(req);
    return { switched: true, fingerprint: req.targetFingerprint };
  }, ...opts });
  for (const [v, c] of [["1.0.0", "a"], ["1.1.0", "b"], ["1.2.0", "c"],
    ["2.0.0", "d"]])
    s.registerRelease(dev, { artifactId: "my-plugin", kind: "plugin",
      version: v, fingerprint: fp(c) });
  s.recordDeployment(site, { siteId: "site-1", artifactId: "my-plugin",
    version: "2.0.0" });
  return { s, calls };
}
const rb = (over = {}) => ({ reason: "ত্রুটি", idempotencyKey: "key-1",
  ...over });
const isNotFound = (e) => e.code === "NOT_FOUND" && e.status === 404;

test("অন্য ভাড়াটে: সব পথে NOT_FOUND, তালিকা খালি, অস্তিত্ব ফাঁস নয়", async () => {
  const { s, calls } = setup();
  const done = await s.rollback(site, "site-1", "my-plugin", rb());
  assert.throws(() => s.getDeployment(otherTenant, "site-1", "my-plugin"),
    isNotFound);
  assert.throws(() => s.previewRollback(otherTenant, "site-1", "my-plugin"),
    isNotFound);
  assert.throws(() => s.history(otherTenant, "site-1", "my-plugin"),
    isNotFound);
  assert.throws(() => s.getExecution(otherTenant, done.executionId),
    isNotFound);
  assert.throws(() => s.listReleases(otherTenant, "my-plugin"), isNotFound);
  await assert.rejects(
    s.rollback(otherTenant, "site-1", "my-plugin", rb()), isNotFound);
  assert.equal(s.listDeployments(otherTenant).total, 0);
  assert.equal(s.auditTrail(otherAdmin).total, 0);
  assert.equal(s.stats(otherAdmin).deployments, 0);
  assert.equal(calls.length, 1);
  // না-থাকা আর অন্যের: একই বার্তা।
  assert.deepEqual(errorMessages("NOT_FOUND"),
    { bn: "চাওয়া তথ্য পাওয়া যায়নি।",
      en: "The requested item was not found." });
});

test("অন্য মালিক একই ভাড়াটে: স্থাপন দেখা বা রোলব্যাক নয়", async () => {
  const { s, calls } = setup();
  assert.throws(() => s.getDeployment(site2, "site-1", "my-plugin"),
    isNotFound);
  assert.throws(() => s.previewRollback(site2, "site-1", "my-plugin"),
    isNotFound);
  await assert.rejects(s.rollback(site2, "site-1", "my-plugin", rb()),
    isNotFound);
  assert.equal(s.listDeployments(site2).total, 0);
  assert.equal(calls.length, 0);
  // সুপার-অ্যাডমিন একই ভাড়াটের ভিতরে পারেন।
  const done = await s.rollback(admin, "site-1", "my-plugin", rb());
  assert.equal(done.toVersion, "1.2.0");
});

test("দেহে পরিচয়/অবস্থা ঢোকানো প্রত্যাখ্যান: সব লেখার পথে", async () => {
  const { s } = setup();
  const bad = ["tenantId", "actorId", "role", "ownerId", "state",
    "currentVersion", "preserved", "rolledBack", "isAdmin",
    "writesEnabled", "unknownField"];
  for (const f of bad) {
    assert.throws(() => s.registerRelease(dev, { artifactId: "my-plugin",
      kind: "plugin", version: "2.1.0", fingerprint: fp("e"), [f]: "x" }),
      (e) => e.code === "FORBIDDEN_FIELD", f);
    assert.throws(() => s.recordDeployment(site, { siteId: "site-2",
      artifactId: "my-plugin", version: "1.0.0", [f]: "x" }),
      (e) => e.code === "FORBIDDEN_FIELD", f);
    await assert.rejects(s.rollback(site, "site-1", "my-plugin",
      rb({ [f]: "x" })), (e) => e.code === "FORBIDDEN_FIELD", f);
    assert.throws(() => s.yankRelease(reviewer, "my-plugin", "1.0.0",
      { reason: "ত্রুটি", [f]: "x" }),
      (e) => e.code === "FORBIDDEN_FIELD", f);
  }
  assert.equal(s.getDeployment(site, "site-1", "my-plugin").currentVersion,
    "2.0.0");
});

test("ভূমিকার সীমা: কে কী পারে না", async () => {
  const { s } = setup();
  assert.throws(() => s.registerRelease(site, { artifactId: "other-plugin",
    kind: "plugin", version: "1.0.0", fingerprint: fp("a") }),
    (e) => e.code === "FORBIDDEN");
  assert.throws(() => s.recordDeployment(dev, { siteId: "site-2",
    artifactId: "my-plugin", version: "1.0.0" }),
    (e) => e.code === "FORBIDDEN");
  await assert.rejects(s.rollback(dev, "site-1", "my-plugin", rb()),
    isNotFound);
  await assert.rejects(s.rollback(reviewer, "site-1", "my-plugin", rb()),
    isNotFound);
  assert.throws(() => s.yankRelease(dev2, "my-plugin", "1.0.0",
    { reason: "ত্রুটি" }), (e) => e.code === "FORBIDDEN");
  assert.throws(() => s.yankRelease(site, "my-plugin", "1.0.0",
    { reason: "ত্রুটি" }), (e) => e.code === "FORBIDDEN");
  assert.throws(() => s.auditTrail(site), (e) => e.code === "FORBIDDEN");
  assert.throws(() => s.stats(reviewer), (e) => e.code === "FORBIDDEN");
  // অন্য ডেভেলপার অন্যের পণ্যে সংস্করণ বসাতে পারেন না।
  assert.throws(() => s.registerRelease(dev2, { artifactId: "my-plugin",
    kind: "plugin", version: "2.1.0", fingerprint: fp("e") }), isNotFound);
});

test("অজানা ভূমিকা ও ভাঙা অভিনেতা প্রত্যাখ্যান", async () => {
  const { s } = setup();
  for (const actor of [
    { tenantId: "t1", actorId: "x1", role: "owner" },
    { tenantId: "", actorId: "x1", role: "site_owner" },
    { tenantId: "t1", role: "site_owner" },
    null, undefined,
  ]) {
    assert.throws(() => s.listDeployments(actor),
      (e) => e.code === "FORBIDDEN");
    await assert.rejects(s.rollback(actor, "site-1", "my-plugin", rb()),
      (e) => e.code === "FORBIDDEN");
  }
});

test("জোর করে পুরোনোতে নামানো বন্ধ: সব পথে", async () => {
  const { s, calls } = setup();
  s.yankRelease(reviewer, "my-plugin", "1.2.0", { reason: "দুর্বল" });
  // প্রত্যাহার করা সংস্করণকে লক্ষ্য বললেও নয়।
  await assert.rejects(s.rollback(site, "site-1", "my-plugin",
    rb({ targetVersion: "1.2.0" })),
    (e) => e.code === "TARGET_MISMATCH");
  // আরও পুরোনো প্রকাশিতকেও সরাসরি নয়।
  await assert.rejects(s.rollback(site, "site-1", "my-plugin",
    rb({ idempotencyKey: "key-2", targetVersion: "1.0.0" })),
    (e) => e.code === "TARGET_MISMATCH");
  // স্থাপন-লেখা দিয়েও নামা নয়।
  assert.throws(() => s.recordDeployment(site, { siteId: "site-1",
    artifactId: "my-plugin", version: "1.0.0" }),
    (e) => e.code === "DOWNGRADE_REQUIRES_ROLLBACK");
  assert.equal(calls.length, 0);
  assert.equal(s.getDeployment(site, "site-1", "my-plugin").currentVersion,
    "2.0.0");
});

test("পূর্বরূপের ছবি অন্য স্থাপনে বা ভাড়াটে চলে না", async () => {
  const { s } = setup();
  s.recordDeployment(site, { siteId: "site-2", artifactId: "my-plugin",
    version: "2.0.0" });
  const p1 = s.previewRollback(site, "site-1", "my-plugin");
  const p2 = s.previewRollback(site, "site-2", "my-plugin");
  assert.notEqual(p1.previewToken, p2.previewToken);
  await assert.rejects(s.rollback(site, "site-2", "my-plugin",
    rb({ previewToken: p1.previewToken })),
    (e) => e.code === "STALE_PREVIEW");
  await assert.rejects(s.rollback(otherTenant, "site-1", "my-plugin",
    rb({ previewToken: p1.previewToken })), isNotFound);
  await assert.rejects(s.rollback(site, "site-1", "my-plugin",
    rb({ idempotencyKey: "key-2", previewToken: "not-a-token" })),
    (e) => e.code === "STALE_PREVIEW");
});

test("বন্ধ অবস্থায় নিরাপত্তার পথ: খারাপ সংস্করণ আটকে থাকে না", async () => {
  const { s } = setup();
  s.writesEnabled = false;
  s.yankRelease(reviewer, "my-plugin", "2.0.0", { reason: "বিপজ্জনক" });
  const done = await s.rollback(site, "site-1", "my-plugin", rb());
  assert.equal(done.toVersion, "1.2.0");
  assert.equal(done.preserved, true);
});

test("একই সংস্করণে ভিন্ন বিষয়বস্তু কখনো নয়, প্রত্যাহারের পরও", () => {
  const { s } = setup();
  s.yankRelease(reviewer, "my-plugin", "1.0.0", { reason: "ত্রুটি" });
  assert.throws(() => s.registerRelease(dev, { artifactId: "my-plugin",
    kind: "plugin", version: "1.0.0", fingerprint: fp("f") }),
    (e) => e.code === "FINGERPRINT_CONFLICT");
  const list = s.listReleases(site, "my-plugin");
  assert.equal(list.releases.find((r) => r.version === "1.0.0").state,
    "yanked");
  assert.equal(list.releases.find((r) => r.version === "1.0.0").fingerprint,
    fp("a"));
});

test("কারণ ছাড়া প্রত্যাহার নয়; কারণ ইতিহাসে থাকে, অন্যে দেখে না", async () => {
  const { s } = setup();
  assert.throws(() => s.yankRelease(reviewer, "my-plugin", "1.0.0", {}),
    (e) => e.code === "REASON_REQUIRED");
  const done = await s.rollback(site, "site-1", "my-plugin",
    rb({ reason: "গোপন কারণ" }));
  assert.equal(s.getExecution(site, done.executionId).reason, "গোপন কারণ");
  assert.throws(() => s.getExecution(dev, done.executionId), isNotFound);
  assert.throws(() => s.getExecution(site2, done.executionId), isNotFound);
});

test("পথ-স্তরে ভূমিকা-দাবি: দেহের ভূমিকা কাজ করে না", async () => {
  const { s, calls } = setup();
  const handle = createRollbackRoutes(s);
  const r = await handle({ method: "POST",
    path: "/api/developer/rollback/deployments/site-1/my-plugin/rollback",
    actor: site2, body: { ...rb(), role: "super_admin",
      tenantId: "t1", actorId: "site1" } });
  assert.equal(r.status, 400);
  assert.equal(r.body.error.code, "FORBIDDEN_FIELD");
  assert.ok(r.body.error.messages.bn && r.body.error.messages.en);
  const r2 = await handle({ method: "POST",
    path: "/api/developer/rollback/deployments/site-1/my-plugin/rollback",
    actor: otherTenant, body: rb() });
  assert.equal(r2.status, 404);
  assert.equal(calls.length, 0);
});

test("পোর্ট অসংযুক্ত অবস্থায় পর্দা ও উত্তর সৎ: সাফল্যের দাবি নেই", async () => {
  const { s } = setup({ deploymentPort: null });
  const handle = createRollbackRoutes(s);
  const r = await handle({ method: "POST",
    path: "/api/developer/rollback/deployments/site-1/my-plugin/rollback",
    actor: site, body: rb() });
  assert.equal(r.status, 503);
  assert.equal(r.body.error.code, "PORT_UNBOUND");
  assert.equal(r.body.rolledBack, undefined);
  const screen = await handle({ method: "GET",
    path: "/api/developer/rollback/screen", actor: site,
    query: { siteId: "site-1", artifactId: "my-plugin" } });
  assert.equal(screen.body.screen.canRollback, false);
  assert.ok(screen.body.screen.preview.portUnboundLabel);
  assert.equal(screen.body.screen.history.total, 1);
  assert.equal(screen.body.screen.history.cards[0].state, "failed");
});
