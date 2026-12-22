// ধাপ ৭৪৬–৭৫০ ত্রুটি তালিকা: মূল প্রবাহের পরীক্ষা। নাম বাংলায়।
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { DefectListService, DEFECT_LIST_ROUTES,
  createDefectListRoutes, defectListScreen, computeCounts,
  evaluatePublishGate, ROLES, STATES } from "../index.js";

const qa = { tenantId: "t1", actorId: "qa1", role: "qa" };
const qa2 = { tenantId: "t1", actorId: "qa2", role: "qa" };
const dev = { tenantId: "t1", actorId: "dev1", role: "developer" };
const dev2 = { tenantId: "t1", actorId: "dev2", role: "developer" };
const architect = { tenantId: "t1", actorId: "arc1", role: "architect" };
const reviewer = { tenantId: "t1", actorId: "rev1", role: "reviewer" };
const security = { tenantId: "t1", actorId: "sec1", role: "security_reviewer" };
const admin = { tenantId: "t1", actorId: "adm1", role: "super_admin" };
const hash = createHash("sha256").update("evidence").digest("hex");
const port = { verify: async () => ({ verified: true, evidenceHash: hash }) };
const defect = (over = {}) => ({ titleBn: "অর্থ কাটা দুবার",
  titleEn: "Money charged twice", moduleSlug: "checkout",
  flowSlug: "pay", releaseSlug: "rel-1", category: "money",
  severity: "critical",
  stepsToReproduce: "১. পেমেন্ট করুন ২. আবার চেষ্টা করুন",
  expectedResult: "একবার কাটবে", actualResult: "দুবার কেটেছে",
  ...over });
const code = (fn) => { try { fn(); } catch (e) { return e.code; } return null; };
async function codeAsync(fn) {
  try { await fn(); } catch (e) { return e.code; } return null;
}
function toRetest(svc, over = {}) {
  const d = svc.createDefect(qa, defect(over));
  svc.triage(qa, d.defectId, { assigneeId: "dev1" });
  svc.startFix(dev, d.defectId);
  svc.submitFix(dev, d.defectId,
    { fixNote: "দ্বৈত কাটা বন্ধ করা হয়েছে", changedRef: "build/42" });
  return d.defectId;
}

test("নীতি: ৬ ভূমিকা, ৮ অবস্থা, ২১ পথ, গণনা রেকর্ড থেকে", () => {
  const svc = new DefectListService();
  const p = svc.policy(qa);
  assert.equal(ROLES.length, 6);
  assert.equal(STATES.length, 8);
  assert.equal(DEFECT_LIST_ROUTES.length, 21);
  assert.equal(new Set(DEFECT_LIST_ROUTES).size, 21);
  assert.deepEqual(p.lifecycle,
    ["new", "triaged", "fixing", "retest", "closed"]);
  assert.deepEqual(p.publishGateBlocksOn, ["critical", "high"]);
  assert.equal(p.countsFromRecordsOnly, true);
  assert.equal(p.attachmentContentStored, false);
  assert.equal(p.attachmentScanned, false);
  assert.equal(p.verificationBound, false);
  assert.equal(p.severityPolicy.find((s) => s.severity === "critical").waivable, false);
  assert.equal(p.severityPolicy.find((s) => s.severity === "medium").waivable, true);
});

test("নথিভুক্তি: ধাপ, প্রত্যাশিত ও প্রকৃত ফল বাধ্যতামূলক, শুরু নতুন", () => {
  const svc = new DefectListService();
  const d = svc.createDefect(qa, defect());
  assert.equal(d.state, "new");
  assert.equal(d.blocking, true);
  assert.equal(d.reopenCount, 0);
  assert.equal(code(() => svc.createDefect(qa,
    defect({ stepsToReproduce: "" }))), "VALIDATION");
  assert.equal(code(() => svc.createDefect(qa,
    defect({ expectedResult: undefined }))), "VALIDATION");
  assert.equal(code(() => svc.createDefect(qa,
    defect({ actualResult: undefined }))), "VALIDATION");
});

test("গুরুত্বের সংজ্ঞা: অর্থ/তথ্য-ক্ষতি critical, অনুমতি অন্তত high, দৃশ্য সর্বোচ্চ low", () => {
  const svc = new DefectListService();
  assert.equal(code(() => svc.createDefect(qa,
    defect({ severity: "high" }))), "SEVERITY_FLOOR");
  assert.equal(code(() => svc.createDefect(qa, defect({
    category: "permission", severity: "medium" }))), "SEVERITY_FLOOR");
  assert.equal(code(() => svc.createDefect(qa, defect({
    category: "visual", severity: "high" }))), "SEVERITY_CAP");
  const v = svc.createDefect(qa, defect({
    category: "visual", severity: "low",
    titleBn: "রঙ মিলছে না", titleEn: "Colour mismatch" }));
  assert.equal(v.blocking, false);
});

test("পুরো জীবনচক্র: নতুন → গৃহীত → সংশোধন → পুনঃপরীক্ষা → আলাদা ব্যক্তির যাচাইয়ে বন্ধ", async () => {
  const svc = new DefectListService({ verificationPort: port });
  const id = toRetest(svc);
  assert.equal(svc.defectDetail(qa, id).state, "retest");
  const closed = await svc.verifyClose(qa2, id,
    { retestRef: "retest/7", regressionRef: "regression/9" });
  assert.equal(closed.state, "closed");
  assert.equal(closed.verifiedBy, "qa2");
  assert.equal(closed.fixedBy, "dev1");
  assert.equal(closed.evidenceHash, hash);
  assert.deepEqual(closed.history.map((h) => h.to),
    ["new", "triaged", "fixing", "retest", "closed"]);
});

test("ঠিককারীর নিজের যাচাই নয়; পোর্ট ছাড়া বন্ধ নয়, পুনঃপরীক্ষাতেই থাকে", async () => {
  const bound = new DefectListService({ verificationPort: port });
  const id = toRetest(bound);
  assert.equal(await codeAsync(() => bound.verifyClose(
    { tenantId: "t1", actorId: "dev1", role: "qa" }, id,
    { retestRef: "retest/7", regressionRef: "regression/9" })),
    "SELF_VERIFY");
  const unbound = new DefectListService();
  const id2 = toRetest(unbound);
  assert.equal(await codeAsync(() => unbound.verifyClose(qa2, id2,
    { retestRef: "retest/7", regressionRef: "regression/9" })),
    "VERIFICATION_UNBOUND");
  assert.equal(unbound.defectDetail(qa, id2).state, "retest");
  const lying = new DefectListService({
    verificationPort: { verify: async () => ({ verified: true }) } });
  const id3 = toRetest(lying);
  assert.equal(await codeAsync(() => lying.verifyClose(qa2, id3,
    { retestRef: "retest/7", regressionRef: "regression/9" })),
    "RESULT_UNVERIFIED");
  assert.equal(lying.defectDetail(qa, id3).state, "retest");
});

test("প্রকাশ গেট: critical/high খোলা বা যাচাই-হয়নি থাকলে বন্ধ, যাচাইয়ে খোলে", async () => {
  const svc = new DefectListService({ verificationPort: port });
  assert.equal(svc.publishGate(qa, { moduleSlug: "checkout" }).met, false);
  assert.equal(svc.publishGate(qa, { moduleSlug: "checkout" })
    .reasons[0].code, "scope_unregistered");
  const id = toRetest(svc);
  let gate = svc.publishGate(qa, { releaseSlug: "rel-1" });
  assert.equal(gate.met, false);
  assert.equal(gate.blocking, 1);
  assert.deepEqual(gate.blockingIds, [id]);
  await svc.verifyClose(qa2, id,
    { retestRef: "retest/7", regressionRef: "regression/9" });
  gate = svc.publishGate(qa, { releaseSlug: "rel-1" });
  assert.equal(gate.met, true);
  assert.equal(gate.blocking, 0);
  // medium খোলা থাকলেও গেট আটকায় না, গণনায় থাকে।
  svc.createDefect(qa, defect({ category: "functional",
    severity: "medium", titleBn: "ধীর লোড", titleEn: "Slow load" }));
  gate = svc.publishGate(qa, { releaseSlug: "rel-1" });
  assert.equal(gate.met, true);
  assert.equal(gate.counts.open, 1);
  assert.equal(gate.counts.bySeverity.medium, 1);
});

test("গণনা আসল রেকর্ড থেকে: গুরুত্ব, অবস্থা, ধরন মিলিয়ে", () => {
  const svc = new DefectListService();
  svc.createDefect(qa, defect());
  svc.createDefect(qa, defect({ category: "functional",
    severity: "high", titleBn: "ভাঙা প্রবাহ", titleEn: "Broken flow" }));
  const m = svc.createDefect(qa, defect({ category: "visual",
    severity: "low", titleBn: "রঙ", titleEn: "Colour" }));
  svc.waive(reviewer, m.defectId, { reason: "নকশা অনুযায়ী ঠিক আছে" });
  const counts = svc.summary(qa, { moduleSlug: "checkout" }).counts;
  assert.equal(counts.total, 3);
  assert.equal(counts.bySeverity.critical, 1);
  assert.equal(counts.bySeverity.high, 1);
  assert.equal(counts.byState.new, 2);
  assert.equal(counts.byState.waived, 1);
  assert.equal(counts.open, 2);
  assert.equal(counts.blocking, 2);
  assert.equal(counts.openCritical, 1);
  assert.equal(counts.openHigh, 1);
  assert.equal(computeCounts([]).total, 0);
  assert.equal(evaluatePublishGate([]).met, false);
});

test("বন্ধ ত্রুটি আবার ঘটলে পুনঃখোলা, গেট আবার বন্ধ, সংখ্যা বাড়ে", async () => {
  const svc = new DefectListService({ verificationPort: port });
  const id = toRetest(svc);
  await svc.verifyClose(qa2, id,
    { retestRef: "retest/7", regressionRef: "regression/9" });
  assert.equal(svc.publishGate(qa, { moduleSlug: "checkout" }).met, true);
  const reopened = svc.reopen(qa, id, { reason: "আবার দুবার কেটেছে" });
  assert.equal(reopened.state, "reopened");
  assert.equal(reopened.reopenCount, 1);
  assert.equal(reopened.verifiedBy, null);
  assert.equal(svc.publishGate(qa, { moduleSlug: "checkout" }).met, false);
  assert.equal(svc.summary(qa).counts.reopenEvents, 1);
  assert.equal(code(() => svc.reopen(qa, id, { reason: "আবার" })),
    "INVALID_STATE");
});

test("মওকুফ: critical/high নয়, নিজের তোলা নয়, কারণসহ অন্যের চলে", () => {
  const svc = new DefectListService();
  const c = svc.createDefect(qa, defect());
  assert.equal(code(() => svc.waive(reviewer, c.defectId,
    { reason: "ছেড়ে দিন" })), "WAIVER_NOT_ALLOWED");
  const m = svc.createDefect(reviewer, defect({ category: "functional",
    severity: "medium", titleBn: "ছোট সমস্যা", titleEn: "Small issue" }));
  assert.equal(code(() => svc.waive(reviewer, m.defectId,
    { reason: "নিজেরটা" })), "SELF_WAIVE");
  assert.equal(code(() => svc.waive(architect, m.defectId, {})),
    "REASON_REQUIRED");
  assert.equal(svc.waive(architect, m.defectId,
    { reason: "পরের সংস্করণে যাবে" }).state, "waived");
});

test("অনুলিপি: মূলের সংযোগ, বন্ধ মূল দিয়ে critical লুকানো নয়", async () => {
  const svc = new DefectListService({ verificationPort: port });
  const a = svc.createDefect(qa, defect());
  const b = svc.createDefect(qa, defect({ titleBn: "একই অর্থ-ত্রুটি",
    titleEn: "Same money defect" }));
  assert.equal(svc.markDuplicate(qa, b.defectId,
    { duplicateOfId: a.defectId, reason: "একই ত্রুটি" }).state, "duplicate");
  assert.equal(svc.summary(qa).counts.blocking, 1);
  const closedId = toRetest(svc, { releaseSlug: "rel-2" });
  await svc.verifyClose(qa2, closedId,
    { retestRef: "retest/8", regressionRef: "regression/10" });
  const c = svc.createDefect(qa, defect({ releaseSlug: "rel-2" }));
  assert.equal(code(() => svc.markDuplicate(qa, c.defectId,
    { duplicateOfId: closedId, reason: "লুকাই" })), "DUPLICATE_TARGET");
  assert.equal(code(() => svc.markDuplicate(qa, c.defectId,
    { duplicateOfId: c.defectId, reason: "নিজেই" })), "DUPLICATE_TARGET");
});

test("গুরুত্ব-মতভেদ: সিদ্ধান্ত বাকি থাকলে গেটে বেশি গুরুত্ব, Architect সিদ্ধান্ত দেন", () => {
  const svc = new DefectListService();
  const d = svc.createDefect(qa, defect({ category: "functional",
    severity: "medium", titleBn: "মতভেদের ত্রুটি",
    titleEn: "Disputed defect" }));
  assert.equal(svc.publishGate(qa, { moduleSlug: "checkout" }).met, true);
  svc.proposeSeverity(dev, d.defectId,
    { proposedSeverity: "high", reason: "অর্থে প্রভাব পড়ে" });
  const gate = svc.publishGate(qa, { moduleSlug: "checkout" });
  assert.equal(gate.met, false);
  assert.equal(gate.blocking, 1);
  assert.equal(code(() => svc.decideSeverity(
    { tenantId: "t1", actorId: "dev1", role: "architect" },
    d.defectId, { decision: "reject", reason: "নিজের প্রস্তাব" })),
    "SELF_DECIDE");
  const decided = svc.decideSeverity(architect, d.defectId,
    { decision: "accept", reason: "প্রভাব প্রমাণিত" });
  assert.equal(decided.severity, "high");
  assert.equal(decided.dispute, null);
});

test("দায়িত্ব: অনুপস্থিত দায়িত্বপ্রাপ্তে আটকে থাকে না, অন্যে ঠিক শুরু নয়", () => {
  const svc = new DefectListService();
  const d = svc.createDefect(qa, defect());
  svc.triage(qa, d.defectId, { assigneeId: "dev1" });
  assert.equal(code(() => svc.startFix(dev2, d.defectId)), "NOT_ASSIGNEE");
  svc.reassign(qa, d.defectId,
    { assigneeId: "dev2", reason: "dev1 ছুটিতে" });
  assert.equal(svc.startFix(dev2, d.defectId).state, "fixing");
});

test("মন্তব্য ও সংযুক্তি: নির্দেশ-ছাপ থাকে, বিষয়বস্তু নয়, বড়/ক্ষতিকর আটকায়", () => {
  const svc = new DefectListService();
  const d = svc.createDefect(qa, defect());
  const c = svc.addComment(dev, d.defectId,
    { textBn: "দেখছি", textEn: "Looking into it" });
  assert.equal(c.comment.textBn, "দেখছি");
  const a = svc.addAttachment(qa, d.defectId, { kind: "image",
    ref: "shots/pay.png", contentType: "image/png",
    sizeBytes: 2048, sha256: hash });
  assert.equal(a.attachment.scanState, "not_scanned");
  assert.equal(a.attachment.contentStored, false);
  assert.equal(code(() => svc.addAttachment(qa, d.defectId,
    { kind: "image", ref: "shots/big.png", contentType: "image/png",
      sizeBytes: 6 * 1024 * 1024, sha256: hash })), "ATTACHMENT_REJECTED");
  assert.equal(code(() => svc.addAttachment(qa, d.defectId,
    { kind: "log", ref: "logs/run.exe", contentType: "text/plain",
      sizeBytes: 10, sha256: hash })), "ATTACHMENT_REJECTED");
  assert.equal(svc.defectDetail(qa, d.defectId).attachments.length, 1);
});

test("বাংলা ও ইংরেজিতে খোঁজা, ছাঁকনি ও পর্দা মোবাইল-প্রথম এক ভাষা-বদল", () => {
  const svc = new DefectListService();
  svc.createDefect(qa, defect());
  svc.createDefect(qa, defect({ category: "visual", severity: "low",
    titleBn: "রঙ মিলছে না", titleEn: "Colour mismatch" }));
  assert.equal(svc.listDefects(qa, { q: "অর্থ" }).total, 1);
  assert.equal(svc.listDefects(qa, { q: "colour" }).total, 1);
  assert.equal(svc.listDefects(qa, { severity: "critical" }).total, 1);
  const listed = svc.listDefects(qa);
  for (const locale of ["bn", "en"]) {
    const screen = defectListScreen({ defects: listed.defects,
      counts: listed.counts,
      gate: svc.publishGate(qa, { moduleSlug: "checkout" }),
      verificationBound: false, role: "qa" }, locale);
    assert.equal(screen.layout, "mobile-first");
    assert.equal(screen.languageToggle.count, 1);
    assert.equal(screen.summary.total, 2);
    assert.equal(screen.summary.blocking, 1);
    assert.equal(screen.publishGate.met, false);
    assert.ok(screen.verification.stateLabel.length > 5);
  }
  const empty = defectListScreen({}, "bn");
  assert.ok(empty.defects.emptyLabel);
});

test("পথ-কারখানা HTTP আকারে পুরো প্রবাহ, ভুল পদ্ধতিতে ৪০৫ অজানায় ৪০৪", async () => {
  const svc = new DefectListService({ verificationPort: port });
  const handle = createDefectListRoutes(svc);
  const created = await handle({ method: "POST",
    path: "/api/developer/defect-list/defects", actor: qa, body: defect() });
  assert.equal(created.status, 201);
  const id = created.body.defectId;
  const B = `/api/developer/defect-list/defects/${id}`;
  assert.equal((await handle({ method: "POST", path: `${B}/triage`,
    actor: qa, body: { assigneeId: "dev1" } })).status, 200);
  assert.equal((await handle({ method: "POST", path: `${B}/start-fix`,
    actor: dev, body: {} })).status, 200);
  assert.equal((await handle({ method: "POST", path: `${B}/submit-fix`,
    actor: dev, body: { fixNote: "ঠিক করা হয়েছে",
      changedRef: "build/42" } })).status, 200);
  const gate = await handle({ method: "GET",
    path: "/api/developer/defect-list/publish-gate", actor: qa,
    query: { moduleSlug: "checkout" } });
  assert.equal(gate.body.met, false);
  assert.equal((await handle({ method: "POST", path: `${B}/verify-close`,
    actor: qa2, body: { retestRef: "retest/7",
      regressionRef: "regression/9" } })).body.state, "closed");
  const screen = await handle({ method: "GET",
    path: "/api/developer/defect-list/screen", actor: qa,
    query: { moduleSlug: "checkout", locale: "en" } });
  assert.equal(screen.body.screen.publishGate.met, true);
  assert.equal((await handle({ method: "DELETE",
    path: "/api/developer/defect-list/defects", actor: qa })).status, 405);
  assert.equal((await handle({ method: "GET",
    path: "/api/unknown", actor: qa })).status, 404);
});

test("মাইগ্রেশন পাঠে যাচাই: ৪ টেবিলেই বাধ্যতামূলক সারি-নিরাপত্তা ও down", () => {
  const up = readFileSync(new URL(
    "../migrations/0001_defect_list.sql", import.meta.url), "utf8");
  const down = readFileSync(new URL(
    "../migrations/0001_defect_list.down.sql", import.meta.url), "utf8");
  for (const t of ["developer_defects", "developer_defect_comments",
    "developer_defect_attachments", "developer_defect_audit"]) {
    assert.ok(up.includes(`CREATE TABLE ${t}`), t);
    assert.ok(up.includes(`ALTER TABLE ${t} FORCE ROW LEVEL SECURITY`), t);
    assert.ok(down.includes(`DROP TABLE IF EXISTS ${t}`), t);
  }
  assert.ok(up.includes("verified_by <> fixed_by"));
  assert.ok(up.includes("severity NOT IN ('critical','high')"));
  assert.ok(up.includes("category NOT IN ('data_loss','money')"));
  assert.ok(up.includes("NOT applied to any live database"));
  assert.ok(!up.includes("attachment_content"));
});

test("পরিসংখ্যানে গ্রাহক ০, আয় ০, পাইলট ০", () => {
  const svc = new DefectListService();
  svc.createDefect(qa, defect());
  const stats = svc.stats(admin);
  assert.equal(stats.customers, 0);
  assert.equal(stats.revenue, 0);
  assert.equal(stats.pilot, 0);
  assert.equal(stats.counts.total, 1);
  assert.equal(security.role, "security_reviewer");
});
