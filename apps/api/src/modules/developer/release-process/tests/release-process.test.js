import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { ReleaseProcessService, releaseProcessScreen,
  releaseProcessErrorScreen, createReleaseProcessRoutes,
  RELEASE_PROCESS_ROUTES, errorMessages, ERROR_TEXT,
  RELEASE_ROLES, RELEASE_STATES, CHECKLIST_GATES,
  INDEPENDENT_GATES, APPROVAL_SLOTS } from "../index.js";

const dev = { tenantId: "t1", actorId: "dev1", role: "developer" };
const dev2 = { tenantId: "t1", actorId: "dev2", role: "developer" };
const other = { tenantId: "t2", actorId: "dev9", role: "developer" };
const reviewer = { tenantId: "t1", actorId: "rev1", role: "reviewer" };
const reviewer2 = { tenantId: "t1", actorId: "rev2", role: "reviewer" };
const security = { tenantId: "t1", actorId: "sec1",
  role: "security_reviewer" };
const admin = { tenantId: "t1", actorId: "root1", role: "super_admin" };
const HASH = "a".repeat(64);
const body = (over = {}) => ({ releaseId: "rel-1", version: "2.0.0",
  rollbackVersion: "1.9.0", titleBn: "নতুন প্রকাশ",
  titleEn: "New release", notesBn: "পরিবর্তনের বিবরণ",
  notesEn: "Change details", sourceCommit: "abc1234",
  contentHash: HASH, hasMigration: true,
  backwardCompatible: true, stages: [5, 25, 100], ...over });
async function passAllGates(s, id = "rel-1") {
  for (const gate of CHECKLIST_GATES) {
    const actor = INDEPENDENT_GATES.includes(gate) ? security : dev;
    await s.attestGate(actor, id, gate,
      { outcome: "passed", evidenceRef: `evidence/${gate}-1` });
  }
}
async function approved(s) {
  s.createCandidate(dev, body());
  await passAllGates(s);
  s.submitForReview(dev, "rel-1");
  s.approve(reviewer, "rel-1", { slot: "release" });
  return s.approve(security, "rel-1", { slot: "security" });
}

test("প্রার্থী তৈরি: খসড়া, সাত দরজা বাকি, live false", () => {
  const s = new ReleaseProcessService();
  const r = s.createCandidate(dev, body());
  assert.equal(r.state, "draft");
  assert.equal(r.checklist.total, 7);
  assert.equal(r.checklist.passed, 0);
  assert.equal(r.checklist.complete, false);
  assert.equal(r.fourEyes.complete, false);
  assert.equal(r.delivery.live, false);
  assert.equal(r.delivery.appliedCount, null);
  assert.equal(r.rollback.toVersion, "1.9.0");
  assert.equal(r.duplicate, false);
});

test("একই সংস্করণ বা পরিচয় দুবার নয়", () => {
  const s = new ReleaseProcessService();
  s.createCandidate(dev, body());
  assert.throws(() => s.createCandidate(dev, body()),
    (e) => e.code === "CANDIDATE_EXISTS");
  assert.throws(() => s.createCandidate(dev,
    body({ releaseId: "rel-2" })), (e) => e.code === "VERSION_EXISTS");
});

test("ফেরার সংস্করণ ছোট ও বাধ্যতামূলক, নোট দুই ভাষায়", () => {
  const s = new ReleaseProcessService();
  assert.throws(() => s.createCandidate(dev,
    body({ rollbackVersion: "2.0.0" })),
    (e) => e.code === "ROLLBACK_VERSION_REQUIRED");
  assert.throws(() => s.createCandidate(dev,
    body({ rollbackVersion: "3.0.0" })),
    (e) => e.code === "ROLLBACK_VERSION_REQUIRED");
  assert.throws(() => s.createCandidate(dev, body({ notesEn: "" })),
    (e) => e.code === "NOTES_REQUIRED");
  assert.throws(() => s.createCandidate(dev, body({ version: "2.0" })),
    (e) => e.code === "INVALID_VERSION");
});

test("স্থানান্তরে পেছন-সামঞ্জস্য বাধ্যতামূলক, ধাপের নিয়ম", () => {
  const s = new ReleaseProcessService();
  assert.throws(() => s.createCandidate(dev,
    body({ backwardCompatible: false })),
    (e) => e.code === "MIGRATION_NOT_COMPATIBLE");
  assert.throws(() => s.createCandidate(dev, body({ stages: [100] })),
    (e) => e.code === "INVALID_STAGES");
  assert.throws(() => s.createCandidate(dev,
    body({ stages: [50, 25, 100] })),
    (e) => e.code === "INVALID_STAGES");
  assert.throws(() => s.createCandidate(dev, body({ stages: [5, 50] })),
    (e) => e.code === "INVALID_STAGES");
  const ok = s.createCandidate(dev,
    body({ hasMigration: false, backwardCompatible: false }));
  assert.equal(ok.hasMigration, false);
});

test("প্রমাণ-সূত্র ছাড়া দরজা পাস নয়, অচেনা দরজা নয়", async () => {
  const s = new ReleaseProcessService();
  s.createCandidate(dev, body());
  await assert.rejects(() => s.attestGate(dev, "rel-1", "regression",
    { outcome: "passed" }),
    (e) => e.code === "EVIDENCE_REF_REQUIRED");
  await assert.rejects(() => s.attestGate(dev, "rel-1", "regression",
    { outcome: "passed", evidenceRef: "../secret" }),
    (e) => e.code === "EVIDENCE_REF_REQUIRED");
  await assert.rejects(() => s.attestGate(dev, "rel-1", "waiver",
    { outcome: "passed", evidenceRef: "evidence/x-1" }),
    (e) => e.code === "UNKNOWN_GATE");
});

test("নিরাপত্তা ও লাইসেন্স দরজা নির্মাতা নিজে নয়", async () => {
  const s = new ReleaseProcessService();
  s.createCandidate(dev, body());
  for (const gate of INDEPENDENT_GATES)
    await assert.rejects(() => s.attestGate(dev, "rel-1", gate,
      { outcome: "passed", evidenceRef: `evidence/${gate}-1` }),
      (e) => e.code === "GATE_SELF_ATTEST");
  // সাধারণ ডেভেলপারের কাছে খসড়া অস্তিত্বহীন বলেই ফেরে।
  await assert.rejects(() => s.attestGate(dev2, "rel-1",
    "security_scan",
    { outcome: "passed", evidenceRef: "evidence/scan-1" }),
    (e) => e.code === "NOT_FOUND");
  const r = await s.attestGate(security, "rel-1", "security_scan",
    { outcome: "passed", evidenceRef: "evidence/scan-1" });
  assert.equal(r.status, "passed");
  assert.equal(r.evidenceVerified, false);
  assert.equal(r.verification, "unbound_attested");
});

test("সব দরজা পাস না হলে পর্যালোচনা নয়", async () => {
  const s = new ReleaseProcessService();
  s.createCandidate(dev, body());
  assert.throws(() => s.submitForReview(dev, "rel-1"),
    (e) => e.code === "CHECKLIST_INCOMPLETE"
      && e.details.pending.length === 7);
  await s.attestGate(dev, "rel-1", "regression",
    { outcome: "failed", evidenceRef: "evidence/regression-1" });
  const checks = s.checks(dev, "rel-1");
  assert.equal(checks.checklist.failed, 1);
  assert.equal(checks.canSubmit, false);
  assert.equal(checks.live, false);
});

test("চার-চোখ: দুই আসন, দুজন আলাদা, নির্মাতা নয়", async () => {
  const s = new ReleaseProcessService();
  s.createCandidate(dev, body());
  await passAllGates(s);
  s.submitForReview(dev, "rel-1");
  const one = s.approve(reviewer, "rel-1", { slot: "release" });
  assert.equal(one.state, "in_review");
  assert.equal(one.fourEyes.complete, false);
  assert.throws(() => s.approve(reviewer, "rel-1",
    { slot: "security" }), (e) => e.code === "FORBIDDEN");
  assert.throws(() => s.approve(
    { tenantId: "t1", actorId: "rev1", role: "super_admin" },
    "rel-1", { slot: "security" }),
    (e) => e.code === "FOUR_EYES_REQUIRED");
  assert.throws(() => s.approve(reviewer2, "rel-1",
    { slot: "release" }), (e) => e.code === "APPROVAL_SLOT_TAKEN");
  const dup = s.approve(reviewer, "rel-1", { slot: "release" });
  assert.equal(dup.duplicate, true);
  const done = s.approve(security, "rel-1", { slot: "security" });
  assert.equal(done.state, "approved");
  assert.equal(done.fourEyes.complete, true);
});

test("নির্মাতা নিজে অনুমোদন নয়, ভূমিকা ছাড়া আসন নয়", async () => {
  const s = new ReleaseProcessService();
  s.createCandidate(dev, body());
  await passAllGates(s);
  s.submitForReview(dev, "rel-1");
  assert.throws(() => s.approve(
    { tenantId: "t1", actorId: "dev1", role: "reviewer" },
    "rel-1", { slot: "release" }),
    (e) => e.code === "FOUR_EYES_REQUIRED");
  assert.throws(() => s.approve(dev2, "rel-1", { slot: "release" }),
    (e) => e.code === "NOT_FOUND");
  assert.throws(() => s.approve(security, "rel-1",
    { slot: "release" }), (e) => e.code === "FORBIDDEN");
});

test("দরজা বা প্রার্থী বদলালে অনুমোদন বাতিল, আবার খসড়া", async () => {
  const s = new ReleaseProcessService();
  await approved(s);
  const r = await s.attestGate(dev, "rel-1", "regression",
    { outcome: "passed", evidenceRef: "evidence/regression-2" });
  assert.equal(r.state, "draft");
  assert.equal(r.reReviewRequired, true);
  assert.equal(s.getCandidate(dev, "rel-1").fourEyes.complete, false);
  s.submitForReview(dev, "rel-1");
  s.approve(reviewer, "rel-1", { slot: "release" });
  const u = s.updateCandidate(dev, "rel-1",
    { notesEn: "Revised details" });
  assert.equal(u.state, "draft");
  assert.equal(u.reReviewRequired, true);
  assert.equal(u.fourEyes.approvals.release, null);
});

test("প্রত্যাখ্যানে কারণ বাধ্যতামূলক, সংস্করণ পুড়ে যায়", async () => {
  const s = new ReleaseProcessService();
  s.createCandidate(dev, body());
  await passAllGates(s);
  s.submitForReview(dev, "rel-1");
  assert.throws(() => s.reject(reviewer, "rel-1", {}),
    (e) => e.code === "REASON_REQUIRED");
  const r = s.reject(security, "rel-1",
    { reasonCode: "risk_too_high" });
  assert.equal(r.state, "rejected");
  assert.throws(() => s.createCandidate(dev,
    body({ releaseId: "rel-2" })), (e) => e.code === "VERSION_EXISTS");
});

test("ধাপে প্রকাশ ঘোষণামূলক, শেষ ধাপে সম্পূর্ণ", async () => {
  const s = new ReleaseProcessService();
  await approved(s);
  let r = s.startRollout(dev, "rel-1");
  assert.equal(r.state, "rolling_out");
  assert.equal(r.currentPercent, 5);
  assert.equal(r.delivery.live, false);
  r = s.advanceRollout(dev, "rel-1");
  assert.equal(r.currentPercent, 25);
  r = s.pauseRollout(reviewer, "rel-1");
  assert.equal(r.state, "paused");
  assert.throws(() => s.advanceRollout(dev, "rel-1"),
    (e) => e.code === "INVALID_STATE");
  r = s.resumeRollout(dev, "rel-1");
  r = s.advanceRollout(dev, "rel-1");
  assert.equal(r.state, "completed");
  assert.equal(r.currentPercent, 100);
  assert.equal(r.delivery.appliedCount, null);
});

test("অনুমোদন ছাড়া প্রকাশ শুরু নয়", async () => {
  const s = new ReleaseProcessService();
  s.createCandidate(dev, body());
  await passAllGates(s);
  assert.throws(() => s.startRollout(dev, "rel-1"),
    (e) => e.code === "INVALID_STATE");
  s.submitForReview(dev, "rel-1");
  s.approve(reviewer, "rel-1", { slot: "release" });
  assert.throws(() => s.startRollout(dev, "rel-1"),
    (e) => e.code === "INVALID_STATE");
});

test("থামানো ও রোলব্যাকে কারণ, রোলব্যাক দ্বৈত-নিরাপদ", async () => {
  const s = new ReleaseProcessService();
  await approved(s);
  s.startRollout(dev, "rel-1");
  assert.throws(() => s.haltRollout(dev, "rel-1", {}),
    (e) => e.code === "REASON_REQUIRED");
  const h = s.haltRollout(security, "rel-1",
    { reasonCode: "defect_found" });
  assert.equal(h.state, "halted");
  assert.throws(() => s.rollback(dev, "rel-1", {}),
    (e) => e.code === "REASON_REQUIRED");
  const r = s.rollback(dev, "rel-1",
    { reasonCode: "defect_found" });
  assert.equal(r.state, "rolled_back");
  assert.equal(r.rolledBack, true);
  assert.equal(r.rollback.toVersion, "1.9.0");
  const dup = s.rollback(dev, "rel-1", {});
  assert.equal(dup.duplicate, true);
});

test("বাতিল খসড়ায় হয়, প্রকাশ চললে নয়", async () => {
  const s = new ReleaseProcessService();
  s.createCandidate(dev, body());
  const c = s.cancelCandidate(dev, "rel-1");
  assert.equal(c.state, "cancelled");
  assert.equal(s.cancelCandidate(dev, "rel-1").duplicate, true);
  const s2 = new ReleaseProcessService();
  await approved(s2);
  s2.startRollout(dev, "rel-1");
  assert.throws(() => s2.cancelCandidate(dev, "rel-1"),
    (e) => e.code === "INVALID_STATE");
});

test("প্রমাণ-পোর্ট বাঁধা থাকলে তার রায়ই চলে", async () => {
  const good = new ReleaseProcessService({
    evidencePort: { verify: async () => ({ verified: true }) } });
  good.createCandidate(dev, body());
  const r = await good.attestGate(dev, "rel-1", "regression",
    { outcome: "passed", evidenceRef: "evidence/regression-1" });
  assert.equal(r.status, "passed");
  assert.equal(r.evidenceVerified, true);
  assert.equal(r.verification, "port_verified");
  for (const port of [{ verify: async () => ({ verified: false }) },
    { verify: async () => null },
    { verify: async () => { throw new Error("down"); } }]) {
    const s = new ReleaseProcessService({ evidencePort: port });
    s.createCandidate(dev, body());
    const f = await s.attestGate(dev, "rel-1", "regression",
      { outcome: "passed", evidenceRef: "evidence/regression-1" });
    assert.equal(f.status, "failed");
    assert.equal(f.evidenceVerified, false);
    assert.equal(f.verification, "port_unverified");
  }
});

test("idempotency: একই চাবি একই অনুরোধে দ্বৈত নয়", () => {
  const s = new ReleaseProcessService();
  const b = body({ idempotencyKey: "key-1" });
  s.createCandidate(dev, b);
  assert.equal(s.createCandidate(dev, b).duplicate, true);
  assert.throws(() => s.createCandidate(dev,
    body({ idempotencyKey: "key-1", titleEn: "Other" })),
    (e) => e.code === "IDEMPOTENCY_CONFLICT");
});

test("লেখা বন্ধে নতুন কাজ ৫০৩, নিরাপত্তার পথ চলে", async () => {
  const s = new ReleaseProcessService();
  await approved(s);
  s.startRollout(dev, "rel-1");
  s.writesEnabled = false;
  assert.throws(() => s.createCandidate(dev,
    body({ releaseId: "rel-2", version: "2.1.0" })),
    (e) => e.code === "MODULE_DISABLED" && e.status === 503);
  assert.throws(() => s.advanceRollout(dev, "rel-1"),
    (e) => e.code === "MODULE_DISABLED");
  assert.equal(s.pauseRollout(dev, "rel-1").state, "paused");
  assert.equal(s.rollback(dev, "rel-1",
    { reasonCode: "data_risk" }).state, "rolled_back");
});

test("পর্দা বাংলা/ইংরেজি, মোবাইল, এক ভাষা-বদল, সৎ ঘোষণা",
  async () => {
    const s = new ReleaseProcessService();
    await approved(s);
    const rows = s.listCandidates(dev).candidates;
    for (const loc of ["bn", "en"]) {
      const scr = releaseProcessScreen(
        { candidates: rows, role: "developer" }, loc);
      assert.equal(scr.layout, "mobile-first");
      assert.equal(scr.languageToggle.count, 1);
      assert.equal(scr.minTouchTargetPx, 44);
      assert.equal(scr.candidates.cards[0].live, false);
      assert.equal(scr.candidates.cards[0].checklist.gates.length, 7);
      assert.equal(scr.candidates.cards[0].fourEyesComplete, true);
      assert.ok(scr.evidenceLabel);
      assert.ok(scr.note.length > 10);
    }
    const empty = releaseProcessScreen({ candidates: [] }, "bn");
    assert.ok(empty.candidates.emptyLabel);
    const err = releaseProcessErrorScreen("CHECKLIST_INCOMPLETE",
      "en");
    assert.equal(err.state, "error");
    assert.ok(err.messages.bn && err.messages.en);
  });

test("পথ-কারখানায় পুরো প্রবাহ, ভুল পদ্ধতিতে ৪০৫, অচেনায় ৪০৪",
  async () => {
    const s = new ReleaseProcessService();
    const handle = createReleaseProcessRoutes(s);
    let r = await handle({ method: "POST",
      path: "/api/developer/release-process/candidates",
      actor: dev, body: body() });
    assert.equal(r.status, 201);
    for (const gate of CHECKLIST_GATES) {
      const actor = INDEPENDENT_GATES.includes(gate)
        ? security : dev;
      r = await handle({ method: "POST",
        path: `/api/developer/release-process/candidates/rel-1/gates/${gate}`,
        actor, body: { outcome: "passed",
          evidenceRef: `evidence/${gate}-1` } });
      assert.equal(r.status, 200);
    }
    r = await handle({ method: "GET",
      path: "/api/developer/release-process/candidates/rel-1/checks",
      actor: reviewer });
    assert.equal(r.body.checklist.complete, true);
    r = await handle({ method: "POST",
      path: "/api/developer/release-process/candidates/rel-1/submit",
      actor: dev });
    assert.equal(r.body.state, "in_review");
    r = await handle({ method: "POST",
      path: "/api/developer/release-process/candidates/rel-1/approve",
      actor: reviewer, body: { slot: "release" } });
    assert.equal(r.body.fourEyes.complete, false);
    r = await handle({ method: "POST",
      path: "/api/developer/release-process/candidates/rel-1/approve",
      actor: security, body: { slot: "security" } });
    assert.equal(r.body.state, "approved");
    r = await handle({ method: "POST",
      path: "/api/developer/release-process/candidates/rel-1/rollout/start",
      actor: dev });
    assert.equal(r.body.currentPercent, 5);
    r = await handle({ method: "GET",
      path: "/api/developer/release-process/screen",
      actor: dev, query: { locale: "en" } });
    assert.equal(r.body.screen.locale, "en");
    r = await handle({ method: "DELETE",
      path: "/api/developer/release-process/candidates",
      actor: dev });
    assert.equal(r.status, 405);
    r = await handle({ method: "GET", path: "/api/nope",
      actor: dev });
    assert.equal(r.status, 404);
  });

test("পরিসংখ্যান আসল গণনা, গ্রাহক/আয়/পাইলট শূন্য", async () => {
  const s = new ReleaseProcessService();
  await approved(s);
  const st = s.stats(admin);
  assert.equal(st.candidates, 1);
  assert.equal(st.approved, 1);
  assert.equal(st.deliveryLive, false);
  assert.equal(st.auditChain, false);
  assert.deepEqual([st.customers, st.revenue, st.pilot], [0, 0, 0]);
  assert.throws(() => s.stats(reviewer),
    (e) => e.code === "FORBIDDEN");
});

test("গণনা বাঁধা: ভূমিকা ৪, অবস্থা ১০, দরজা ৭, আসন ২, পথ ১৯",
  () => {
    assert.equal(RELEASE_ROLES.length, 4);
    assert.equal(RELEASE_STATES.length, 10);
    assert.equal(CHECKLIST_GATES.length, 7);
    assert.equal(INDEPENDENT_GATES.length, 2);
    assert.equal(APPROVAL_SLOTS.length, 2);
    assert.equal(RELEASE_PROCESS_ROUTES.length, 19);
    for (const t of Object.values(ERROR_TEXT))
      assert.ok(t.bn && t.en);
    assert.ok(errorMessages("UNKNOWN_CODE").bn);
  });

test("মাইগ্রেশন: টেবিল ৫, সবকটিতে জোরপূর্বক RLS, down-এ মোছা",
  () => {
    const up = readFileSync(new URL(
      "../migrations/0001_release_process.sql", import.meta.url),
      "utf8");
    const down = readFileSync(new URL(
      "../migrations/0001_release_process.down.sql",
      import.meta.url), "utf8");
    assert.equal((up.match(/CREATE TABLE/g) ?? []).length, 5);
    assert.equal((up.match(/FORCE ROW LEVEL SECURITY/g) ?? [])
      .length, 5);
    assert.equal((up.match(/CREATE POLICY/g) ?? []).length, 5);
    assert.ok(up.includes("declarative_only"));
    assert.equal((down.match(/DROP TABLE IF EXISTS/g) ?? [])
      .length, 5);
  });
