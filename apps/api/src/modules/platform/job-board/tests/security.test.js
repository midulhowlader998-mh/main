// ধাপ ৯২০ Security: আক্রমণ-পরীক্ষা, নাম বাংলায়।
import test from "node:test";
import assert from "node:assert/strict";
import { JobBoardService } from "../service.js";
import { createJobBoardRoutes } from "../routes.js";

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
  skillTags: ["javascript"], locationLabelBn: "দূরবর্তী",
  locationLabelEn: "Remote", closesLabelBn: "পদ পূরণ হলেই বন্ধ",
  closesLabelEn: "Closes when filled",
  employmentType: "full_time", workMode: "remote",
  minimumAgeYears: 18, idempotencyKey: "post-1", ...over });
const applyDef = (over = {}) => ({
  coverNote: "আমি তিন বছর ওয়েবের কাজ করেছি, আগ্রহী।",
  cvProfileId: "cv:rahim-uddin", adultDeclaration: true,
  idempotencyKey: "apply-1", ...over });
async function verified(svc, actor) {
  svc.submitEmployerVerification(actor, {
    employerNameBn: "অ্যাকমি ডিজিটাল", employerNameEn: "Acme Digital",
    documentFileId: "doc:trade-1" });
  await svc.reviewEmployerVerification(moderator, {
    employerTenantId: actor.tenantId, decision: "approve",
    reason: "নথি মিলেছে" });
}
async function published(svc) {
  await verified(svc, employer);
  const created = svc.createPosting(employer, postingDef());
  svc.submitPosting(employer, created.postingId, {});
  svc.reviewPosting(moderator, created.postingId,
    { decision: "approve", reason: "ঠিক আছে" });
  await svc.publishPosting(employer, created.postingId, {});
  return created.postingId;
}

test("দেহে নিষিদ্ধ ক্ষেত্র: ভূমিকা, যাচাই-দাবি, সংখ্যা, ফি ও ব্যক্তিগত তথ্য ঢোকে না", async () => {
  const svc = new JobBoardService(ports);
  await verified(svc, employer);
  for (const field of ["tenantId", "actorId", "role", "staffGrant",
    "status", "reviewStatus", "verified", "published",
    "publicationRef", "verificationRef", "notificationStatus",
    "cvShared", "ageVerified", "applicationCount", "applicantCount",
    "viewCount", "customerCount", "revenue", "fee",
    "applicationFee", "deposit", "email", "phone", "nationalId",
    "dateOfBirth", "bankAccount", "otp", "auditChain"]) {
    code(() => svc.createPosting(employer,
      postingDef({ [field]: "x" })), "FORBIDDEN_FIELD");
  }
  const postingId = await published(new JobBoardService(ports));
  assert.ok(postingId);
  const svc2 = new JobBoardService(ports);
  const pid = await published(svc2);
  for (const field of ["applicantId", "email", "phone",
    "nationalId", "dateOfBirth", "age", "status", "cvShared"]) {
    await rejects(() => svc2.apply(applicant, pid,
      applyDef({ [field]: "x" })), "FORBIDDEN_FIELD");
  }
});

test("কর্মী ভূমিকা grant-সহ সব পথে denied", async () => {
  const svc = new JobBoardService(ports);
  const postingId = await published(svc);
  for (const role of ["staff", "super_admin", "qa", "verifier",
    "support", "platform_admin"]) {
    const staff = { tenantId: "org-1", actorId: "s-1", role,
      staffGrant: true };
    code(() => svc.createPosting(staff, postingDef()), "FORBIDDEN");
    code(() => svc.listMyPostings(staff), "FORBIDDEN");
    code(() => svc.listPostingApplications(staff, postingId),
      "FORBIDDEN");
    code(() => svc.listReports(staff), "FORBIDDEN");
    code(() => svc.listVerificationQueue(staff), "FORBIDDEN");
    code(() => svc.stats(staff), "FORBIDDEN");
    code(() => svc.auditTrail(staff), "FORBIDDEN");
    await rejects(() => svc.apply(staff, postingId, applyDef()),
      "FORBIDDEN");
  }
});

test("অন্য ভাড়াটের বিজ্ঞপ্তি ও আবেদন আইডি বদলেও NOT_FOUND", async () => {
  const svc = new JobBoardService(ports);
  const postingId = await published(svc);
  await verified(svc, employer2);
  const applied = await svc.apply(applicant, postingId, applyDef());
  code(() => svc.listPostingApplications(employer2, postingId),
    "NOT_FOUND");
  code(() => svc.updatePosting(employer2, postingId,
    { titleBn: "দখল করা নাম এখানে" }), "NOT_FOUND");
  code(() => svc.closePosting(employer2, postingId,
    { closeReason: "other", reason: "বন্ধ করছি এখন" }), "NOT_FOUND");
  await rejects(() => svc.updateApplicationStatus(employer2,
    applied.applicationId, { nextStatus: "rejected" }), "NOT_FOUND");
  code(() => svc.getMyApplication(applicant2, applied.applicationId),
    "NOT_FOUND");
  code(() => svc.withdrawApplication(applicant2,
    applied.applicationId, { reason: "অন্যেরটা প্রত্যাহার" }),
  "NOT_FOUND");
  assert.equal(svc.listMyApplications(applicant2).total, 0);
  assert.equal(svc.getMyApplication(applicant,
    applied.applicationId).status, "submitted");
});

test("মডারেটর আবেদনকারীর তথ্য দেখেন না; খসড়া তাঁর কাছেও বন্ধ", async () => {
  const svc = new JobBoardService(ports);
  await verified(svc, employer);
  const draft = svc.createPosting(employer, postingDef());
  code(() => svc.getPosting(moderator, draft.postingId), "NOT_FOUND");
  svc.submitPosting(employer, draft.postingId, {});
  svc.reviewPosting(moderator, draft.postingId,
    { decision: "approve", reason: "ঠিক আছে" });
  await svc.publishPosting(employer, draft.postingId, {});
  await svc.apply(applicant, draft.postingId, applyDef());
  code(() => svc.listPostingApplications(moderator, draft.postingId),
    "FORBIDDEN");
  code(() => svc.getMyApplication(moderator, "app-x"), "FORBIDDEN");
  const queue = JSON.stringify(svc.screenData(moderator));
  assert.ok(!queue.includes("তিন বছর"));
  assert.ok(!queue.includes("cv:rahim"));
  const stats = JSON.stringify(svc.stats(moderator));
  assert.ok(!stats.includes("cv:rahim"));
});

test("ভুয়া নিয়োগকর্তা: যাচাই ছাড়া প্রকাশ নয়, অন্যের নথি-সূত্রে যাচাই নয়", async () => {
  const svc = new JobBoardService({
    ...ports,
    verificationPort: async () => ({ verified: true,
      tenantId: "org-9", documentFileId: "doc:other",
      verificationRef: "ver:fake" }),
  });
  svc.submitEmployerVerification(employer, {
    employerNameBn: "ভুয়া কোম্পানি", employerNameEn: "Fake Co",
    documentFileId: "doc:trade-1" });
  const reviewed = await svc.reviewEmployerVerification(moderator, {
    employerTenantId: "org-1", decision: "approve",
    reason: "দেখেছি" });
  assert.equal(reviewed.status, "pending");
  assert.equal(reviewed.verificationStatus, "pending_port_mismatch");
  code(() => svc.createPosting(employer, postingDef()),
    "EMPLOYER_NOT_VERIFIED");
  // নিয়োগকর্তা নিজে নিজের যাচাই অনুমোদন করতে পারেন না।
  await rejects(() => svc.reviewEmployerVerification(employer, {
    employerTenantId: "org-1", decision: "approve",
    reason: "নিজেই অনুমোদন" }), "FORBIDDEN");
});

test("অন্যের সিভি সংযুক্ত করা: মালিকানা পোর্ট অস্বীকারে সিভি যায় না", async () => {
  const svc = new JobBoardService({ ...ports,
    cvPort: async () => ({ owned: false, consent: false }) });
  const postingId = await published(svc);
  const applied = await svc.apply(applicant, postingId,
    applyDef({ cvProfileId: "cv:someone-else" }));
  assert.equal(applied.cvCheckStatus, "pending_port_declined");
  const list = svc.listPostingApplications(employer, postingId);
  assert.equal(list.applications[0].cvProfileId, null);
  assert.ok(!JSON.stringify(list).includes("cv:someone-else"));
});

test("স্ক্রিপ্ট, বাইরের লিংক ও গোপন তথ্য বিজ্ঞপ্তি ও আবেদনে ঢোকে না", async () => {
  const svc = new JobBoardService(ports);
  await verified(svc, employer);
  for (const [text, expected] of [
    ["<script>alert(1)</script> কাজের বিবরণ এখানে", "PLAIN_TEXT_ONLY"],
    ["বিস্তারিত দেখুন https://example.com/jobs পাতায়", "PLAIN_TEXT_ONLY"],
    ["password: hunter2 দিয়ে ঢুকুন এখানে", "SECRET_IN_CONTENT"],
  ]) {
    code(() => svc.createPosting(employer, postingDef({
      descriptionBn: text })), expected);
  }
  const svc2 = new JobBoardService(ports);
  const postingId = await published(svc2);
  await rejects(() => svc2.apply(applicant, postingId, applyDef({
    coverNote: "আমার সিভি https://example.com/cv এখানে আছে।" })),
  "PLAIN_TEXT_ONLY");
  assert.equal(svc2.listMyApplications(applicant).total, 0);
});

test("স্প্যাম আবেদনের ঢল: honeypot, উৎস-সীমা ও আবেদন-সীমা", async () => {
  const svc = new JobBoardService({ ...ports,
    maxApplicationsPerApplicant: 1 });
  const postingId = await published(svc);
  await rejects(() => svc.apply(applicant, postingId,
    applyDef({ honeypot: "bot" })), "SPAM_REJECTED");
  await svc.apply(applicant, postingId, applyDef(), "src-1");
  // দ্বিতীয় বিজ্ঞপ্তিতে সীমা পূর্ণ।
  const second = svc.createPosting(employer, postingDef({
    titleBn: "ডিজাইনার পদ", titleEn: "Designer role",
    idempotencyKey: "post-2" }));
  svc.submitPosting(employer, second.postingId, {});
  svc.reviewPosting(moderator, second.postingId,
    { decision: "approve", reason: "ঠিক আছে" });
  await svc.publishPosting(employer, second.postingId, {});
  await rejects(() => svc.apply(applicant, second.postingId,
    applyDef()), "LIMIT_REACHED");
  // একই উৎস থেকে ঢল।
  const svc2 = new JobBoardService(ports);
  const pid2 = await published(svc2);
  for (let i = 0; i < 20; i++) {
    await svc2.apply({ tenantId: `person-${i}`, actorId: `ap-${i}`,
      role: "applicant" }, pid2, applyDef(), "same-source");
  }
  await rejects(() => svc2.apply(
    { tenantId: "person-99", actorId: "ap-99", role: "applicant" },
    pid2, applyDef(), "same-source"), "SPAM_REJECTED");
});

test("ফেরত কপি বদলালে মূল রেকর্ড অক্ষত; ত্রুটিতে ব্যক্তিগত তথ্য ফাঁস হয় না", async () => {
  const svc = new JobBoardService(ports);
  const postingId = await published(svc);
  const applied = await svc.apply(applicant, postingId, applyDef());
  const list = svc.listPostingApplications(employer, postingId);
  list.applications[0].coverNote = "বদলে দেওয়া";
  list.applications[0].status = "rejected";
  const fresh = svc.listPostingApplications(employer, postingId);
  assert.equal(fresh.applications[0].status, "submitted");
  assert.ok(fresh.applications[0].coverNote.includes("তিন বছর"));
  const handle = createJobBoardRoutes(svc);
  const res = await handle({ method: "GET",
    path: `/api/platform/job-board/applications/${applied.applicationId}`,
    actor: applicant2 });
  assert.equal(res.status, 404);
  assert.ok(!JSON.stringify(res.body).includes("তিন বছর"));
  assert.ok(!JSON.stringify(res.body).includes("cv:rahim"));
  const pub = svc.searchPublic({});
  assert.ok(!JSON.stringify(pub).includes("cv:rahim"));
  assert.ok(!JSON.stringify(pub).includes("তিন বছর"));
});

test("প্রকাশ-পোর্টের অমিল/ব্যর্থতায় ভুয়া প্রকাশ নয়", async () => {
  for (const publishPort of [
    async () => ({ published: true, postingId: "job-other",
      publicationRef: "pub:fake" }),
    async () => ({ published: false }),
    async () => { throw new Error("down"); },
    async ({ postingId }) => ({ published: true, postingId }),
  ]) {
    const svc = new JobBoardService({ ...ports, publishPort });
    await verified(svc, employer);
    const created = svc.createPosting(employer, postingDef());
    svc.submitPosting(employer, created.postingId, {});
    svc.reviewPosting(moderator, created.postingId,
      { decision: "approve", reason: "ঠিক আছে" });
    const pub = await svc.publishPosting(employer,
      created.postingId, {});
    assert.equal(pub.status, "publish_pending");
    assert.equal(pub.publicationRef, null);
    assert.equal(svc.searchPublic({}).total, 0);
  }
});
