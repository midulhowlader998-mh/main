import { test } from "node:test";
import assert from "node:assert/strict";
import { ReleaseProcessService, CHECKLIST_GATES,
  INDEPENDENT_GATES } from "../index.js";

const dev = { tenantId: "t1", actorId: "dev1", role: "developer" };
const dev2 = { tenantId: "t1", actorId: "dev2", role: "developer" };
const other = { tenantId: "t2", actorId: "dev9", role: "developer" };
const reviewer = { tenantId: "t1", actorId: "rev1", role: "reviewer" };
const security = { tenantId: "t1", actorId: "sec1",
  role: "security_reviewer" };
const admin = { tenantId: "t1", actorId: "root1", role: "super_admin" };
const HASH = "b".repeat(64);
const body = (over = {}) => ({ releaseId: "rel-1", version: "2.0.0",
  rollbackVersion: "1.9.0", titleBn: "নতুন প্রকাশ",
  titleEn: "New release", notesBn: "বিবরণ", notesEn: "Details",
  sourceCommit: "abc1234", contentHash: HASH, stages: [10, 100],
  ...over });
async function passAllGates(s, id = "rel-1") {
  for (const gate of CHECKLIST_GATES) {
    const actor = INDEPENDENT_GATES.includes(gate) ? security : dev;
    await s.attestGate(actor, id, gate,
      { outcome: "passed", evidenceRef: `evidence/${gate}-1` });
  }
}

test("দেহ থেকে ভাড়াটে/ভূমিকা/অবস্থা/দরজা-রায় পাঠানো নিষিদ্ধ",
  async () => {
    const s = new ReleaseProcessService();
    for (const f of ["tenantId", "actorId", "role", "state",
      "approvals", "gates", "checklist", "live", "delivered",
      "evidenceVerified", "fourEyesComplete", "currentPercent"])
      assert.throws(() => s.createCandidate(dev,
        body({ [f]: "x" })), (e) => e.code === "FORBIDDEN_FIELD", f);
    s.createCandidate(dev, body());
    await assert.rejects(() => s.attestGate(dev, "rel-1",
      "regression", { outcome: "passed",
        evidenceRef: "evidence/r-1", evidenceVerified: true }),
      (e) => e.code === "FORBIDDEN_FIELD");
    assert.throws(() => s.approve(reviewer, "rel-1",
      { slot: "release", approvedBy: "rev1" }),
      (e) => e.code === "FORBIDDEN_FIELD");
  });

test("বিপজ্জনক চাবিতে prototype দূষণ হয় না", () => {
  const s = new ReleaseProcessService();
  const evil = JSON.parse('{"__proto__":{"polluted":true}}');
  assert.throws(() => s.createCandidate(dev,
    { ...body(), ...evil }), (e) => e.code === "FORBIDDEN_FIELD");
  assert.equal({}.polluted, undefined);
});

test("অচেনা ভূমিকা ও ভাঙা অভিনেতা নিষিদ্ধ", () => {
  const s = new ReleaseProcessService();
  assert.throws(() => s.createCandidate(
    { tenantId: "t1", actorId: "x1", role: "qa" }, body()),
    (e) => e.code === "FORBIDDEN");
  assert.throws(() => s.listCandidates({ role: "developer" }),
    (e) => e.code === "FORBIDDEN");
  assert.throws(() => s.createCandidate(reviewer, body()),
    (e) => e.code === "FORBIDDEN");
});

test("অন্য ভাড়াটের প্রার্থী অস্তিত্বহীন বলে ফেরে", async () => {
  const s = new ReleaseProcessService();
  s.createCandidate(dev, body());
  assert.throws(() => s.getCandidate(other, "rel-1"),
    (e) => e.code === "NOT_FOUND");
  assert.throws(() => s.checks(other, "rel-1"),
    (e) => e.code === "NOT_FOUND");
  await assert.rejects(() => s.attestGate(
    { tenantId: "t2", actorId: "sec9", role: "security_reviewer" },
    "rel-1", "security_scan",
    { outcome: "passed", evidenceRef: "evidence/s-1" }),
    (e) => e.code === "NOT_FOUND");
  assert.equal(s.listCandidates(other).total, 0);
});

test("সাধারণ ডেভেলপার খসড়া দেখে না, প্রকাশ চললে দেখে",
  async () => {
    const s = new ReleaseProcessService();
    s.createCandidate(dev, body());
    assert.throws(() => s.getCandidate(dev2, "rel-1"),
      (e) => e.code === "NOT_FOUND");
    await passAllGates(s);
    s.submitForReview(dev, "rel-1");
    s.approve(reviewer, "rel-1", { slot: "release" });
    s.approve(security, "rel-1", { slot: "security" });
    s.startRollout(dev, "rel-1");
    assert.equal(s.getCandidate(dev2, "rel-1").state, "rolling_out");
    assert.throws(() => s.pauseRollout(dev2, "rel-1"),
      (e) => e.code === "FORBIDDEN");
    assert.throws(() => s.rollback(dev2, "rel-1",
      { reasonCode: "defect_found" }),
      (e) => e.code === "FORBIDDEN");
  });

test("গোপন আকারের লেখা ও প্রমাণ-সূত্র প্রত্যাখ্যান", async () => {
  const s = new ReleaseProcessService();
  const secret = "ghp_" + "x".repeat(24);
  assert.throws(() => s.createCandidate(dev,
    body({ notesEn: `token ${secret}` })),
    (e) => e.code === "NOTES_REQUIRED");
  s.createCandidate(dev, body());
  await assert.rejects(() => s.attestGate(dev, "rel-1",
    "regression", { outcome: "passed", evidenceRef: secret }),
    (e) => e.code === "EVIDENCE_REF_REQUIRED");
});

test("অডিটে নোট বা প্রমাণ-সূত্র থাকে না, শুধু পরিচয় ও ফল",
  async () => {
    const s = new ReleaseProcessService();
    s.createCandidate(dev, body());
    await passAllGates(s);
    const trail = s.auditTrail(security);
    const text = JSON.stringify(trail);
    assert.ok(!text.includes("evidence/"));
    assert.ok(!text.includes("বিবরণ"));
    assert.equal(trail.auditChain, false);
    assert.throws(() => s.auditTrail(dev),
      (e) => e.code === "FORBIDDEN");
  });

test("হার-সীমা পেরোলে ৪২৯", () => {
  const s = new ReleaseProcessService(
    { rateLimit: { limit: 2, windowSec: 60 } });
  s.createCandidate(dev, body());
  s.createCandidate(dev, body({ releaseId: "rel-2",
    version: "2.1.0" }));
  assert.throws(() => s.createCandidate(dev,
    body({ releaseId: "rel-3", version: "2.2.0" })),
    (e) => e.code === "RATE_LIMITED" && e.status === 429);
});

test("সুপার অ্যাডমিন দুই আসন একা পূরণ করতে পারেন না", async () => {
  const s = new ReleaseProcessService();
  s.createCandidate(dev, body());
  await passAllGates(s);
  s.submitForReview(dev, "rel-1");
  s.approve(admin, "rel-1", { slot: "release" });
  assert.throws(() => s.approve(admin, "rel-1",
    { slot: "security" }), (e) => e.code === "FOUR_EYES_REQUIRED");
  const done = s.approve(security, "rel-1", { slot: "security" });
  assert.equal(done.state, "approved");
});

test("kill switch বন্ধে লেখা ৫০৩, রোলব্যাক তবু চলে", async () => {
  let enabled = true;
  const s = new ReleaseProcessService({
    killSwitch: { isEnabled: () => enabled } });
  s.createCandidate(dev, body());
  await passAllGates(s);
  s.submitForReview(dev, "rel-1");
  s.approve(reviewer, "rel-1", { slot: "release" });
  s.approve(security, "rel-1", { slot: "security" });
  s.startRollout(dev, "rel-1");
  enabled = false;
  assert.equal(s.isFrozen(), true);
  assert.throws(() => s.advanceRollout(dev, "rel-1"),
    (e) => e.code === "MODULE_DISABLED");
  assert.equal(s.rollback(security, "rel-1",
    { reasonCode: "security_issue" }).state, "rolled_back");
});
