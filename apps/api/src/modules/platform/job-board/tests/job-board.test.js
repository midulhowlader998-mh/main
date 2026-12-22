// ধাপ ৯১৬–৯২০ QA: মূল প্রবাহের পরীক্ষা, নাম বাংলায়।
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { JobBoardService, JOB_ROLES, POSTING_STATES,
  APPLICATION_STATES, VERIFICATION_STATES, REPORT_STATES,
  EMPLOYMENT_TYPES, WORK_MODES, REPORT_CATEGORIES }
  from "../service.js";
import { jobBoardScreen } from "../screen.js";
import { createJobBoardRoutes, JOB_BOARD_ROUTES } from "../routes.js";

const employer = { tenantId: "org-1", actorId: "em-1", role: "employer" };
const employer2 = { tenantId: "org-2", actorId: "em-2", role: "employer" };
const applicant = { tenantId: "person-1", actorId: "ap-1", role: "applicant" };
const applicant2 = { tenantId: "person-2", actorId: "ap-2", role: "applicant" };
const viewer = { tenantId: "guest-1", actorId: "v-1", role: "viewer" };
const moderator = { tenantId: "platform", actorId: "mod-1", role: "moderator" };
const code = (fn, expected) => assert.throws(fn,
  (e) => e.code === expected);
const rejects = async (fn, expected) => assert.rejects(fn,
  (e) => e.code === expected);
const ports = {
  verificationPort: async ({ tenantId, documentFileId }) => ({
    verified: true, tenantId, documentFileId,
    verificationRef: `ver:${tenantId}` }),
  publishPort: async ({ postingId, revision, contentHash }) => ({
    published: true, postingId, revision, contentHash,
    publicationRef: `pub:${postingId}:${revision}` }),
  cvPort: async ({ cvProfileId }) => ({
    owned: true, consent: true, cvProfileId }),
  applicationPort: async ({ applicationId }) => ({
    notified: true, applicationId,
    notificationRef: `note:${applicationId}` }),
};
const postingDef = (over = {}) => ({
  titleBn: "ওয়েব ডেভেলপার", titleEn: "Web developer",
  descriptionBn: "দূর থেকে ওয়েবসাইট বানানো ও যত্নের কাজ।",
  descriptionEn: "Remote website building and care work.",
  skillTags: ["javascript", "css"],
  locationLabelBn: "দূরবর্তী", locationLabelEn: "Remote",
  closesLabelBn: "পদ পূরণ হলেই বন্ধ",
  closesLabelEn: "Closes when filled",
  employmentType: "full_time", workMode: "remote",
  minimumAgeYears: 18, idempotencyKey: "post-1", ...over });
const applyDef = (over = {}) => ({
  coverNote: "আমি তিন বছর ওয়েবের কাজ করেছি, আগ্রহী।",
  cvProfileId: "cv:rahim-uddin", adultDeclaration: true,
  idempotencyKey: "apply-1", ...over });
async function verifiedEmployer(svc, actor = employer) {
  svc.submitEmployerVerification(actor, {
    employerNameBn: "অ্যাকমি ডিজিটাল", employerNameEn: "Acme Digital",
    documentFileId: "doc:trade-1" });
  return svc.reviewEmployerVerification(moderator, {
    employerTenantId: actor.tenantId, decision: "approve",
    reason: "নথি মিলেছে" });
}
async function publishedPosting(svc, over = {}) {
  await verifiedEmployer(svc);
  const created = svc.createPosting(employer, postingDef(over));
  svc.submitPosting(employer, created.postingId, {});
  svc.reviewPosting(moderator, created.postingId,
    { decision: "approve", reason: "ঠিক আছে" });
  const pub = await svc.publishPosting(employer,
    created.postingId, {});
  return { created, pub, postingId: created.postingId };
}

test("গণনা বাঁধা: ভূমিকা ৪, বিজ্ঞপ্তি-অবস্থা ৬, আবেদন-অবস্থা ৫, যাচাই ৫, রিপোর্ট ৩, পথ ২৮", () => {
  assert.equal(JOB_ROLES.length, 4);
  assert.equal(POSTING_STATES.length, 6);
  assert.equal(APPLICATION_STATES.length, 5);
  assert.equal(VERIFICATION_STATES.length, 5);
  assert.equal(REPORT_STATES.length, 3);
  assert.equal(EMPLOYMENT_TYPES.length, 4);
  assert.equal(WORK_MODES.length, 3);
  assert.equal(REPORT_CATEGORIES.length, 7);
  assert.equal(JOB_BOARD_ROUTES.length, 28);
});

test("পুরো প্রবাহ: যাচাই, বিজ্ঞপ্তি, পর্যালোচনা, প্রকাশ, খোঁজা, আবেদন, অবস্থা", async () => {
  const svc = new JobBoardService(ports);
  const ver = await verifiedEmployer(svc);
  assert.equal(ver.status, "verified");
  assert.ok(ver.verificationRef);
  const created = svc.createPosting(employer, postingDef());
  assert.equal(created.status, "draft");
  assert.equal(svc.searchPublic({}).total, 0);
  code(() => svc.getPosting(viewer, created.postingId), "NOT_FOUND");
  svc.submitPosting(employer, created.postingId, {});
  assert.equal(svc.listReviewQueue(moderator).total, 1);
  svc.reviewPosting(moderator, created.postingId,
    { decision: "approve", reason: "ঠিক আছে" });
  const pub = await svc.publishPosting(employer, created.postingId, {});
  assert.equal(pub.status, "published");
  assert.ok(pub.publicationRef);
  const found = svc.searchPublic({ skill: "javascript" });
  assert.equal(found.total, 1);
  assert.equal(found.postings[0].employerVerified, true);
  assert.equal(found.postings[0].applicationCount, undefined);
  assert.equal(found.postings[0].tenantId, undefined);
  const applied = await svc.apply(applicant, created.postingId,
    applyDef());
  assert.equal(applied.status, "submitted");
  assert.equal(applied.notificationStatus, "notified");
  assert.equal(applied.cvCheckStatus, "cv_confirmed");
  assert.equal(applied.ageVerified, false);
  const list = svc.listPostingApplications(employer,
    created.postingId);
  assert.equal(list.total, 1);
  assert.equal(list.applications[0].cvProfileId, "cv:rahim-uddin");
  const changed = await svc.updateApplicationStatus(employer,
    applied.applicationId, { nextStatus: "shortlisted" });
  assert.equal(changed.status, "shortlisted");
  assert.equal(changed.statusNotificationStatus, "notified");
  const mine = svc.listMyApplications(applicant);
  assert.equal(mine.applications[0].status, "shortlisted");
  const again = await svc.publishPosting(employer,
    created.postingId, {});
  assert.equal(again.alreadyPublished, true);
});

test("যাচাই ছাড়া বিজ্ঞপ্তি নয়; নথি-পোর্ট অসংযুক্ত হলে অনুমোদনেও verified নয়", async () => {
  const svc = new JobBoardService(ports);
  code(() => svc.createPosting(employer, postingDef()),
    "EMPLOYER_NOT_VERIFIED");
  const bare = new JobBoardService();
  bare.submitEmployerVerification(employer, {
    employerNameBn: "অ্যাকমি", employerNameEn: "Acme",
    documentFileId: "doc:trade-1" });
  const reviewed = await bare.reviewEmployerVerification(moderator, {
    employerTenantId: "org-1", decision: "approve",
    reason: "দেখেছি" });
  assert.equal(reviewed.status, "pending");
  assert.equal(reviewed.verificationStatus, "pending_port_unbound");
  assert.equal(reviewed.verificationRef, null);
  code(() => bare.createPosting(employer, postingDef()),
    "EMPLOYER_NOT_VERIFIED");
  const rejected = await bare.reviewEmployerVerification(moderator, {
    employerTenantId: "org-1", decision: "reject",
    reason: "নথি মেলেনি" });
  assert.equal(rejected.status, "rejected");
});

test("প্রকাশ-পোর্ট অসংযুক্ত: publish_pending, জনসমক্ষে অস্তিত্বহীন", async () => {
  const svc = new JobBoardService({
    verificationPort: ports.verificationPort });
  await verifiedEmployer(svc);
  const created = svc.createPosting(employer, postingDef());
  svc.submitPosting(employer, created.postingId, {});
  svc.reviewPosting(moderator, created.postingId,
    { decision: "approve", reason: "ঠিক আছে" });
  const pub = await svc.publishPosting(employer, created.postingId, {});
  assert.equal(pub.status, "publish_pending");
  assert.equal(pub.publicationStatus, "pending_port_unbound");
  assert.equal(pub.publicationRef, null);
  assert.equal(svc.searchPublic({}).total, 0);
  code(() => svc.getPosting(viewer, created.postingId), "NOT_FOUND");
  const stats = svc.stats(employer);
  assert.equal(stats.publishPending, 1);
  assert.equal(stats.published, 0);
});

test("আবেদন-পোর্ট অসংযুক্ত: আবেদন জমা, বিজ্ঞপ্তি not_sent; সিভি-পোর্ট ছাড়া সিভি যায় না", async () => {
  const svc = new JobBoardService({
    verificationPort: ports.verificationPort,
    publishPort: ports.publishPort });
  const { postingId } = await publishedPosting(svc);
  const applied = await svc.apply(applicant, postingId, applyDef());
  assert.equal(applied.status, "submitted");
  assert.equal(applied.notificationStatus, "not_sent");
  assert.equal(applied.notificationRef, null);
  assert.equal(applied.cvCheckStatus, "pending_port_unbound");
  const list = svc.listPostingApplications(employer, postingId);
  assert.equal(list.applications[0].cvProfileId, null);
  assert.ok(list.applications[0].coverNote);
  const changed = await svc.updateApplicationStatus(employer,
    applied.applicationId, { nextStatus: "in_review" });
  assert.equal(changed.statusNotificationStatus, "not_sent");
  assert.equal(svc.listMyApplications(applicant)
    .applications[0].status, "in_review");
});

test("ফি/জামানত/অগ্রিমের ভাষা আটকায় ও হিসাব পর্যালোচনায় যায়", async () => {
  const svc = new JobBoardService(ports);
  await verifiedEmployer(svc);
  for (const text of [
    "আবেদন ফি ৫০০ টাকা দিতে হবে।",
    "জামানত হিসেবে টাকা পাঠান।",
    "Pay an application fee to apply for this job.",
    "Security deposit required before joining the team.",
  ]) {
    code(() => svc.createPosting(employer, postingDef({
      descriptionBn: text, idempotencyKey: `k-${text.length}` })),
    "FEE_FORBIDDEN");
    assert.equal(svc.getEmployerVerification(employer).status,
      "under_review");
    await svc.reviewEmployerVerification(moderator, {
      employerTenantId: "org-1", decision: "clear_flag",
      reason: "সতর্ক করে ছাড়া হলো" });
    assert.equal(svc.getEmployerVerification(employer).status,
      "verified");
  }
  assert.equal(svc.listMyPostings(employer).total, 0);
});

test("ব্যক্তিগত আর্থিক/পরিচয় তথ্য চাওয়া ও শিশু-শ্রম আটকায়", async () => {
  const svc = new JobBoardService(ports);
  await verifiedEmployer(svc);
  code(() => svc.createPosting(employer, postingDef({
    descriptionBn: "জাতীয় পরিচয়পত্রের কপি পাঠাতে হবে।" })),
  "PERSONAL_DATA_FORBIDDEN");
  await svc.reviewEmployerVerification(moderator, {
    employerTenantId: "org-1", decision: "clear_flag",
    reason: "সতর্ক করা হলো" });
  code(() => svc.createPosting(employer, postingDef({
    minimumAgeYears: 15 })), "CHILD_LABOUR_FORBIDDEN");
  code(() => svc.createPosting(employer, postingDef({
    descriptionEn: "Child worker wanted for online tasks here." })),
  "CHILD_LABOUR_FORBIDDEN");
  await svc.reviewEmployerVerification(moderator, {
    employerTenantId: "org-1", decision: "clear_flag",
    reason: "সতর্ক করা হলো" });
  assert.equal(svc.listMyPostings(employer).total, 0);
});

test("প্রাপ্তবয়স্ক ঘোষণা ছাড়া আবেদন নয়", async () => {
  const svc = new JobBoardService(ports);
  const { postingId } = await publishedPosting(svc);
  await rejects(() => svc.apply(applicant, postingId,
    applyDef({ adultDeclaration: false })),
  "ADULT_DECLARATION_REQUIRED");
  assert.equal(svc.listMyApplications(applicant).total, 0);
});

test("বন্ধ বিজ্ঞপ্তিতে আবেদন আটকায়; খালি ছাঁকনিতে সৎ শূন্য", async () => {
  const svc = new JobBoardService(ports);
  const { postingId } = await publishedPosting(svc);
  assert.equal(svc.searchPublic({ skill: "rust" }).total, 0);
  assert.equal(svc.searchPublic({ query: "নেই" }).total, 0);
  const closed = svc.closePosting(employer, postingId,
    { closeReason: "filled", reason: "পদ পূরণ হয়েছে" });
  assert.equal(closed.status, "closed");
  assert.equal(svc.searchPublic({}).total, 0);
  await rejects(() => svc.apply(applicant, postingId, applyDef()),
    "POSTING_CLOSED");
  const stats = svc.stats(employer);
  assert.equal(stats.closed, 1);
  assert.equal(stats.published, 0);
});

test("দ্বৈত আবেদন ও দ্বৈত বিজ্ঞপ্তি: একই রেকর্ড, দ্বিতীয়টি নয়", async () => {
  const svc = new JobBoardService(ports);
  const { postingId } = await publishedPosting(svc);
  code(() => svc.createPosting(employer,
    postingDef({ idempotencyKey: "post-2" })), "DUPLICATE_POSTING");
  const same = svc.createPosting(employer, postingDef());
  assert.equal(same.alreadyExists, true);
  const first = await svc.apply(applicant, postingId, applyDef());
  const second = await svc.apply(applicant, postingId,
    applyDef({ idempotencyKey: "apply-2" }));
  assert.equal(second.alreadyApplied, true);
  assert.equal(second.applicationId, first.applicationId);
  assert.equal(svc.listPostingApplications(employer, postingId)
    .total, 1);
});

test("আবেদন প্রত্যাহারের পর নিয়োগকর্তার কাছে ব্যক্তিগত তথ্য থাকে না", async () => {
  const svc = new JobBoardService(ports);
  const { postingId } = await publishedPosting(svc);
  const applied = await svc.apply(applicant, postingId, applyDef());
  const withdrawn = svc.withdrawApplication(applicant,
    applied.applicationId, { reason: "আর আগ্রহী নই" });
  assert.equal(withdrawn.status, "withdrawn");
  const list = svc.listPostingApplications(employer, postingId);
  assert.equal(list.applications[0].coverNote, null);
  assert.equal(list.applications[0].cvProfileId, null);
  assert.equal(list.activeTotal, 0);
  await rejects(() => svc.updateApplicationStatus(employer,
    applied.applicationId, { nextStatus: "shortlisted" }),
  "INVALID_STATE");
  const reapplied = await svc.apply(applicant, postingId, applyDef());
  assert.equal(reapplied.status, "submitted");
  assert.equal(reapplied.applicationId, applied.applicationId);
});

test("রিপোর্ট পর্যালোচনা-সারিতে যায়; মডারেটর প্রত্যাহারে হিসাব পর্যালোচনায়", async () => {
  const svc = new JobBoardService(ports);
  const { postingId } = await publishedPosting(svc);
  const report = svc.reportPosting(viewer, postingId, {
    reasonCategory: "fee_demand",
    reason: "বাইরে ফি চেয়েছে বলে জানিয়েছে",
    idempotencyKey: "rep-1" });
  assert.equal(report.status, "pending");
  const again = svc.reportPosting(viewer, postingId, {
    reasonCategory: "fee_demand", reason: "আবার একই রিপোর্ট",
    idempotencyKey: "rep-2" });
  assert.equal(again.alreadyReported, true);
  assert.equal(svc.listReports(moderator).pending, 1);
  const reviewed = svc.reviewReport(moderator, report.reportId, {
    decision: "withdraw_posting", reason: "অভিযোগ প্রমাণিত" });
  assert.equal(reviewed.status, "actioned");
  assert.equal(reviewed.postingStatus, "withdrawn");
  assert.equal(svc.searchPublic({}).total, 0);
  assert.equal(svc.getEmployerVerification(employer).status,
    "under_review");
});

test("পর্যালোচনা ছাড়া প্রকাশ নয়; প্রত্যাখ্যানে খসড়ায় ফেরে", async () => {
  const svc = new JobBoardService(ports);
  await verifiedEmployer(svc);
  const created = svc.createPosting(employer, postingDef());
  await rejects(() => svc.publishPosting(employer,
    created.postingId, {}), "INVALID_STATE");
  svc.submitPosting(employer, created.postingId, {});
  const reviewed = svc.reviewPosting(moderator, created.postingId,
    { decision: "reject", reason: "বিবরণ অস্পষ্ট" });
  assert.equal(reviewed.reviewStatus, "changes_requested");
  assert.equal(reviewed.status, "draft");
  assert.equal(reviewed.applicationCount, undefined);
});

test("সম্পাদনায় প্রকাশিত রূপ বদলায় না; সংস্করণ-দ্বন্দ্বে তথ্য অপরিবর্তিত", async () => {
  const svc = new JobBoardService(ports);
  const { postingId } = await publishedPosting(svc);
  const updated = svc.updatePosting(employer, postingId,
    { titleBn: "জ্যেষ্ঠ ওয়েব ডেভেলপার",
      titleEn: "Senior web developer" });
  assert.equal(updated.hasUnpublishedChanges, true);
  assert.equal(svc.searchPublic({}).postings[0].titleBn,
    "ওয়েব ডেভেলপার");
  code(() => svc.updatePosting(employer, postingId,
    { titleBn: "আরেকটি নাম এখানে", expectedRevision: 1 }),
  "REVISION_CONFLICT");
  assert.equal(svc.getPosting(employer, postingId).titleBn,
    "জ্যেষ্ঠ ওয়েব ডেভেলপার");
});

test("লেখা বন্ধ ও কিল-সুইচ: আবেদন আটকায়, প্রত্যাহার/বন্ধ/রিপোর্ট চলে", async () => {
  const svc = new JobBoardService(ports);
  const { postingId } = await publishedPosting(svc);
  const applied = await svc.apply(applicant, postingId, applyDef());
  svc.writesEnabled = false;
  await rejects(() => svc.apply(applicant2, postingId, applyDef()),
    "MODULE_DISABLED");
  code(() => svc.createPosting(employer,
    postingDef({ idempotencyKey: "post-9" })), "MODULE_DISABLED");
  const report = svc.reportPosting(viewer, postingId, {
    reasonCategory: "spam", reason: "সন্দেহজনক বিজ্ঞপ্তি",
    idempotencyKey: "rep-9" });
  assert.equal(report.status, "pending");
  const withdrawn = svc.withdrawApplication(applicant,
    applied.applicationId, { reason: "প্রত্যাহার করছি" });
  assert.equal(withdrawn.status, "withdrawn");
  const closed = svc.closePosting(employer, postingId,
    { closeReason: "expired", reason: "মেয়াদ শেষ" });
  assert.equal(closed.status, "closed");
  const frozen = new JobBoardService({ ...ports,
    killSwitch: { isEnabled: () => false } });
  assert.equal(frozen.isFrozen(), true);
  const broken = new JobBoardService({ ...ports,
    killSwitch: { isEnabled: () => { throw new Error("x"); } } });
  assert.equal(broken.isFrozen(), true);
});

test("পর্দা: একটিমাত্র ভাষা-বদল, মোবাইল-প্রথম, ফি-সতর্কতা ও not_sent লেবেল দুই ভাষায়", async () => {
  const svc = new JobBoardService({
    verificationPort: ports.verificationPort,
    publishPort: ports.publishPort });
  const { postingId } = await publishedPosting(svc);
  await svc.apply(applicant, postingId, applyDef());
  for (const locale of ["bn", "en"]) {
    const screen = jobBoardScreen(svc.screenData(applicant), locale);
    assert.equal(screen.languageToggle.count, 1);
    assert.equal(screen.layout, "mobile_first_cards");
    assert.equal(screen.minTouchTargetPx, 44);
    assert.ok(screen.feeWarningLabel.length > 10);
    assert.ok(screen.applicationPortLabel.length > 10);
    assert.ok(screen.cvPortLabel.length > 10);
    assert.equal(screen.applicationCards[0].notificationStatus,
      "not_sent");
    assert.ok(screen.applicationCards[0].notificationLabel
      .includes(locale === "en" ? "not sent" : "not_sent"));
    assert.equal(screen.postingCards[0].applicationCount, undefined);
    assert.equal(screen.live, false);
    assert.equal(screen.auditChain, false);
  }
  const empty = jobBoardScreen(
    new JobBoardService().screenData(viewer), "bn");
  assert.equal(empty.state, "empty");
  assert.ok(empty.emptyLabel);
  assert.ok(empty.publishPortLabel);
});

test("পথ-কারখানা HTTP আকারে পুরো প্রবাহ ও প্রকাশ্য পথ", async () => {
  const svc = new JobBoardService(ports);
  const handle = createJobBoardRoutes(svc);
  const base = "/api/platform/job-board";
  let res = await handle({ method: "POST",
    path: `${base}/employer-verification`, actor: employer,
    body: { employerNameBn: "অ্যাকমি ডিজিটাল",
      employerNameEn: "Acme Digital",
      documentFileId: "doc:trade-1" } });
  assert.equal(res.status, 201);
  res = await handle({ method: "POST",
    path: `${base}/verification-review`, actor: moderator,
    body: { employerTenantId: "org-1", decision: "approve",
      reason: "নথি মিলেছে" } });
  assert.equal(res.body.status, "verified");
  res = await handle({ method: "POST", path: `${base}/postings`,
    actor: employer, body: postingDef() });
  assert.equal(res.status, 201);
  const postingId = res.body.postingId;
  await handle({ method: "POST",
    path: `${base}/postings/${postingId}/submit`,
    actor: employer, body: {} });
  await handle({ method: "POST",
    path: `${base}/postings/${postingId}/review`,
    actor: moderator, body: { decision: "approve",
      reason: "ঠিক আছে" } });
  res = await handle({ method: "POST",
    path: `${base}/postings/${postingId}/publish`,
    actor: employer, body: {} });
  assert.equal(res.body.status, "published");
  res = await handle({ method: "GET",
    path: `${base}/public/postings`, query: { skill: "css" } });
  assert.equal(res.body.total, 1);
  res = await handle({ method: "POST",
    path: `${base}/postings/${postingId}/applications`,
    actor: applicant, body: applyDef() });
  assert.equal(res.status, 201);
  const applicationId = res.body.applicationId;
  res = await handle({ method: "PATCH",
    path: `${base}/applications/${applicationId}`, actor: employer,
    body: { nextStatus: "in_review" } });
  assert.equal(res.body.status, "in_review");
  res = await handle({ method: "GET",
    path: `${base}/applications/mine`, actor: applicant });
  assert.equal(res.body.applications[0].status, "in_review");
  res = await handle({ method: "DELETE", path: `${base}/postings`,
    actor: employer });
  assert.equal(res.status, 405);
  assert.ok(res.body.error.messages.bn);
  assert.ok(res.body.error.messages.en);
  res = await handle({ method: "GET", path: "/api/jobs/postings",
    actor: employer });
  assert.equal(res.status, 404);
});

test("মাইগ্রেশন পাঠে যাচাই: ৫ টেবিলে RLS ও down, তারিখ/সময় নয়, ১৮+ বাধা", () => {
  const sql = readFileSync(new URL(
    "../migrations/0001_job_board.sql", import.meta.url), "utf8");
  const down = readFileSync(new URL(
    "../migrations/0001_job_board.down.sql", import.meta.url),
  "utf8");
  for (const table of ["job_postings", "job_applications",
    "employer_verifications", "job_reports", "job_audit"]) {
    assert.ok(sql.includes(`CREATE TABLE ${table}`), table);
    assert.ok(sql.includes(
      `ALTER TABLE ${table} FORCE ROW LEVEL SECURITY`), table);
    assert.ok(down.includes(`DROP TABLE IF EXISTS ${table}`), table);
  }
  assert.ok(!/timestamp|timestamptz|\bdate\b/i.test(sql));
  assert.ok(sql.includes("minimum_age_years BETWEEN 18 AND 60"));
  assert.ok(sql.includes("adult_declaration = true"));
  assert.ok(sql.includes("NOT applied to any live database"));
  assert.ok(!/national_id|date_of_birth|bank_account/i.test(sql));
});

test("পরিসংখ্যানে গ্রাহক ০, আয় ০, পাইলট ০; auditChain false", async () => {
  const svc = new JobBoardService(ports);
  const { postingId } = await publishedPosting(svc);
  await svc.apply(applicant, postingId, applyDef());
  const stats = svc.stats(employer);
  assert.equal(stats.customers, 0);
  assert.equal(stats.revenue, 0);
  assert.equal(stats.pilot, 0);
  assert.equal(stats.published, 1);
  assert.equal(stats.applications, 1);
  assert.equal(stats.auditChain, false);
  // অডিট/পরিসংখ্যান নিজের ভাড়াটেরই: মডারেটর (platform
  // ভাড়াটে) নিয়োগকর্তার সংখ্যা বা অডিট সারি দেখেন না।
  assert.equal(svc.stats(moderator).published, 0);
  assert.equal(svc.stats(moderator).applications, 0);
  const audit = svc.auditTrail(moderator);
  assert.ok(audit.entries.every(
    (e) => e.tenantId === "platform"));
  assert.ok(!JSON.stringify(audit).includes("তিন বছর"));
  assert.ok(!JSON.stringify(audit).includes("cv:rahim"));
});
