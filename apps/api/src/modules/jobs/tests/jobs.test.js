import { test } from "node:test";
import assert from "node:assert/strict";
import { JobsService, validateCategory, JOB_CATEGORIES } from "../index.js";

let seq = 0;
function makeService(opts = {}) {
  let clock = Date.parse("2026-01-01T10:00:00.000Z");
  const svc = new JobsService({
    now: () => new Date(clock).toISOString(),
    idGen: (p) => `${p}_${++seq}`,
    ...opts,
  });
  return { svc, advanceDays: (d) => { clock += d * 86_400_000; } };
}
const employerInput = (over = {}) => ({
  ownerId: "owner1", name: "Dhaka Soft Ltd", slug: "dhaka-soft",
  websiteUrl: "https://dhakasoft.example.com",
  description: "We build education software for institutions in Bangladesh.",
  industry: "software", country: "BD", contactEmail: "hr@dhakasoft.example.com",
  ...over,
});
const jobInput = (employerId, over = {}) => ({
  employerId, actorId: "owner1", title: "Remote React Developer",
  description: "Build and maintain our learning platform frontend with React and TypeScript, fully remote, async-first team across Bangladesh.",
  category: "web-development", employmentType: "full-time", experienceLevel: "mid",
  skills: ["React", "typescript"], languages: ["bn", "en"], eligibleCountries: ["BD"],
  timezoneOverlapHours: 4,
  salaryMinMinor: 8_000_000, salaryMaxMinor: 12_000_000,
  salaryCurrency: "BDT", salaryPeriod: "monthly",
  openings: 2, screeningQuestions: ["Link to a React project you built?"],
  applicationDeadline: "2026-02-01T00:00:00.000Z",
  ...over,
});
const applyInput = (jobId, over = {}) => ({
  jobId, applicantId: "seeker1",
  coverLetter: "I have three years of React experience and love remote async work.",
  resumeRef: "files/resume-seeker1.pdf",
  answers: ["https://example.com/my-react-project"],
  ...over,
});
function verifiedEmployer(svc, over = {}) {
  const e = svc.registerEmployer(employerInput(over));
  svc.submitVerification({ employerId: e.id, actorId: e.ownerId, evidenceRefs: ["files/trade-licence.pdf"] });
  svc.reviewVerification({ employerId: e.id, actorId: "ops1", isOps: true, decision: "approve" });
  return svc.getEmployer({ employerId: e.id, actorId: e.ownerId });
}
function publishedJob(svc, jobOver = {}, empOver = {}) {
  const e = verifiedEmployer(svc, empOver);
  const actorId = empOver.ownerId ?? "owner1";
  const job = svc.createJob(jobInput(e.id, { actorId, ...jobOver }));
  svc.publishJob({ jobId: job.id, actorId });
  return { employer: e, job: svc.getJob({ jobId: job.id, actorId }) };
}

// ---- remote-only catalog ----
test("categories are a remote-only allowlist", () => {
  assert.ok(JOB_CATEGORIES.length >= 20);
  assert.equal(validateCategory("Web-Development"), "web-development");
  for (const c of ["delivery", "plumbing", "real-estate", "retail-sales-in-store", ""]) {
    assert.throws(() => validateCategory(c), (e) => e.code === "INVALID_CATEGORY", c);
  }
});
test("jobs reject hybrid/on-site modes and office fields", () => {
  const { svc } = makeService();
  const e = verifiedEmployer(svc);
  assert.throws(() => svc.createJob(jobInput(e.id, { workMode: "hybrid" })), (x) => x.code === "REMOTE_ONLY");
  assert.throws(() => svc.createJob(jobInput(e.id, { workMode: "on-site" })), (x) => x.code === "REMOTE_ONLY");
  assert.throws(() => svc.createJob(jobInput(e.id, { officeAddress: "Dhaka" })), (x) => x.code === "REMOTE_ONLY");
  assert.throws(() => svc.createJob(jobInput(e.id, { relocationRequired: true })), (x) => x.code === "REMOTE_ONLY");
  assert.equal(svc.createJob(jobInput(e.id, { workMode: "remote" })).workMode, "remote");
});
test("salary range is integer minor units, both bounds or neither", () => {
  const { svc } = makeService();
  const e = verifiedEmployer(svc);
  assert.throws(() => svc.createJob(jobInput(e.id, { salaryMinMinor: 10.5 })), /integer/);
  assert.throws(() => svc.createJob(jobInput(e.id, { salaryMaxMinor: null })), /together/);
  assert.throws(() => svc.createJob(jobInput(e.id, { salaryMaxMinor: 1 })), />= salaryMinMinor/);
  const noSalary = svc.createJob(jobInput(e.id, {
    salaryMinMinor: null, salaryMaxMinor: null, salaryCurrency: null, salaryPeriod: null,
  }));
  assert.equal(noSalary.salaryMinMinor, null);
});

// ---- employers & verification ----
test("register: slug unique, public view hides contact email and members", () => {
  const { svc } = makeService();
  const e = svc.registerEmployer(employerInput());
  assert.equal(e.verificationStatus, "unverified");
  assert.throws(() => svc.registerEmployer(employerInput({ ownerId: "other" })), (x) => x.code === "SLUG_TAKEN");
  const pub = svc.getEmployer({ employerId: e.id });
  assert.equal(pub.contactEmail, undefined);
  assert.equal(pub.members, undefined);
  assert.equal(pub.verified, false);
  assert.equal(svc.getEmployer({ employerId: e.id, actorId: "owner1" }).contactEmail, "hr@dhakasoft.example.com");
});
test("sensitive document numbers are rejected everywhere", () => {
  const { svc } = makeService();
  assert.throws(() => svc.registerEmployer(employerInput({ tradeLicenseNumber: "123" })),
    (x) => x.code === "SENSITIVE_DATA");
  const e = svc.registerEmployer(employerInput());
  assert.throws(() => svc.submitVerification({
    employerId: e.id, actorId: "owner1", evidenceRefs: ["files/a.pdf"], nid: "999",
  }), (x) => x.code === "SENSITIVE_DATA");
});
test("unverified employer can draft but cannot publish", () => {
  const { svc } = makeService();
  const e = svc.registerEmployer(employerInput());
  const job = svc.createJob(jobInput(e.id));
  assert.equal(job.status, "draft");
  assert.throws(() => svc.publishJob({ jobId: job.id, actorId: "owner1" }),
    (x) => x.code === "EMPLOYER_NOT_VERIFIED");
  assert.equal(svc.listJobs().total, 0);
});
test("verification flow: submit, ops-only review, no self-verify, reject needs reason", () => {
  const { svc } = makeService();
  const e = svc.registerEmployer(employerInput());
  assert.throws(() => svc.submitVerification({ employerId: e.id, actorId: "owner1", evidenceRefs: [] }),
    /1-5/);
  svc.submitVerification({ employerId: e.id, actorId: "owner1", evidenceRefs: ["files/licence.pdf"] });
  assert.throws(() => svc.submitVerification({ employerId: e.id, actorId: "owner1", evidenceRefs: ["files/x.pdf"] }),
    (x) => x.code === "INVALID_STATE");
  assert.throws(() => svc.reviewVerification({ employerId: e.id, actorId: "ops1", decision: "approve" }),
    (x) => x.code === "FORBIDDEN");
  assert.throws(() => svc.reviewVerification({ employerId: e.id, actorId: "owner1", isOps: true, decision: "approve" }),
    /own employer/);
  assert.throws(() => svc.reviewVerification({ employerId: e.id, actorId: "ops1", isOps: true, decision: "reject" }),
    (x) => x.code === "REASON_REQUIRED");
  const rejected = svc.reviewVerification({
    employerId: e.id, actorId: "ops1", isOps: true, decision: "reject", reason: "Licence scan unreadable",
  });
  assert.equal(rejected.verificationStatus, "rejected");
  // Re-submit after rejection, then approve.
  svc.submitVerification({ employerId: e.id, actorId: "owner1", evidenceRefs: ["files/licence2.pdf"] });
  const approved = svc.reviewVerification({ employerId: e.id, actorId: "ops1", isOps: true, decision: "approve" });
  assert.equal(approved.verificationStatus, "verified");
  assert.equal(approved.verified, true);
  assert.ok(approved.verificationExpiresAt > approved.verifiedAt);
});
test("expired verification blocks publishing and public listing", () => {
  const { svc, advanceDays } = makeService({ verificationTtlDays: 30 });
  const { employer, job } = publishedJob(svc);
  assert.equal(svc.listJobs().total, 1);
  advanceDays(31); // verification expired; deadline (Feb 1) also passed
  assert.equal(svc.getEmployer({ employerId: employer.id }).verified, false);
  assert.equal(svc.listJobs().total, 0);
  const draft = svc.createJob(jobInput(employer.id, { applicationDeadline: "2026-06-01T00:00:00.000Z" }));
  assert.throws(() => svc.publishJob({ jobId: draft.id, actorId: "owner1" }),
    (x) => x.code === "VERIFICATION_EXPIRED");
  assert.equal(job.status, "published"); // recorded state unchanged, just not listed
});
test("suspend pauses published jobs at once; unsuspend does not republish", () => {
  const { svc } = makeService();
  const { employer, job } = publishedJob(svc);
  assert.throws(() => svc.suspendEmployer({ employerId: employer.id, actorId: "owner1", isOps: true, reason: "scam" }),
    /own employer/);
  const suspended = svc.suspendEmployer({ employerId: employer.id, actorId: "ops1", isOps: true, reason: "Multiple scam reports" });
  assert.equal(suspended.pausedJobs, 1);
  assert.equal(svc.getJob({ jobId: job.id, actorId: "owner1" }).status, "paused");
  assert.equal(svc.listJobs().total, 0);
  assert.throws(() => svc.publishJob({ jobId: job.id, actorId: "owner1" }), (x) => x.code === "EMPLOYER_SUSPENDED");
  const back = svc.unsuspendEmployer({ employerId: employer.id, actorId: "ops1", isOps: true });
  assert.equal(back.verificationStatus, "verified");
  assert.equal(svc.getJob({ jobId: job.id, actorId: "owner1" }).status, "paused");
  svc.publishJob({ jobId: job.id, actorId: "owner1" });
  assert.equal(svc.listJobs().total, 1);
});
test("members: roles gate posting and applications; viewer sees neither", () => {
  const { svc } = makeService();
  const e = verifiedEmployer(svc);
  svc.addEmployerMember({ employerId: e.id, actorId: "owner1", userId: "rec1", role: "recruiter" });
  svc.addEmployerMember({ employerId: e.id, actorId: "owner1", userId: "view1", role: "viewer" });
  assert.throws(() => svc.addEmployerMember({ employerId: e.id, actorId: "owner1", userId: "x", role: "owner" }),
    /exactly one owner/);
  const job = svc.createJob(jobInput(e.id, { actorId: "rec1" }));
  svc.publishJob({ jobId: job.id, actorId: "rec1" });
  assert.throws(() => svc.createJob(jobInput(e.id, { actorId: "view1" })), (x) => x.code === "FORBIDDEN");
  const app = svc.applyToJob(applyInput(job.id));
  assert.throws(() => svc.getApplication({ applicationId: app.id, actorId: "view1" }), (x) => x.code === "FORBIDDEN");
  assert.equal(svc.getApplication({ applicationId: app.id, actorId: "rec1" }).id, app.id);
  assert.throws(() => svc.removeEmployerMember({ employerId: e.id, actorId: "owner1", userId: "owner1" }),
    /owner cannot be removed/);
  svc.removeEmployerMember({ employerId: e.id, actorId: "owner1", userId: "rec1" });
  assert.throws(() => svc.getApplication({ applicationId: app.id, actorId: "rec1" }), (x) => x.code === "FORBIDDEN");
});
test("ownership transfer keeps exactly one owner", () => {
  const { svc } = makeService();
  const e = svc.registerEmployer(employerInput());
  svc.addEmployerMember({ employerId: e.id, actorId: "owner1", userId: "admin1", role: "admin" });
  const after = svc.transferOwnership({ employerId: e.id, actorId: "owner1", newOwnerId: "admin1" });
  assert.equal(after.ownerId, "admin1");
  assert.equal(after.members.filter((m) => m.role === "owner").length, 1);
  assert.equal(after.members.find((m) => m.userId === "owner1").role, "admin");
});

// ---- jobs ----
test("draft jobs are hidden from the public", () => {
  const { svc } = makeService();
  const e = verifiedEmployer(svc);
  const job = svc.createJob(jobInput(e.id));
  assert.throws(() => svc.getJob({ jobId: job.id }), (x) => x.code === "NOT_FOUND");
  assert.equal(svc.getJob({ jobId: job.id, actorId: "owner1" }).status, "draft");
  svc.publishJob({ jobId: job.id, actorId: "owner1" });
  assert.equal(svc.getJob({ jobId: job.id }).status, "published");
  assert.throws(() => svc.updateJob({ jobId: job.id, actorId: "owner1", title: "New Title Here" }),
    (x) => x.code === "INVALID_STATE");
  svc.pauseJob({ jobId: job.id, actorId: "owner1" });
  assert.equal(svc.updateJob({ jobId: job.id, actorId: "owner1", title: "Senior React Developer" }).title,
    "Senior React Developer");
  svc.publishJob({ jobId: job.id, actorId: "owner1" });
  svc.closeJob({ jobId: job.id, actorId: "owner1", filled: true });
  assert.equal(svc.getJob({ jobId: job.id, actorId: "owner1" }).status, "filled");
  assert.equal(svc.archiveJob({ jobId: job.id, actorId: "owner1" }).status, "archived");
});
test("publish requires a future deadline", () => {
  const { svc } = makeService();
  const e = verifiedEmployer(svc);
  const job = svc.createJob(jobInput(e.id, { applicationDeadline: "2025-12-31T00:00:00.000Z" }));
  assert.throws(() => svc.publishJob({ jobId: job.id, actorId: "owner1" }), /future/);
});
test("public listing filters; no fake listings when empty", () => {
  const { svc } = makeService();
  assert.deepEqual(svc.listJobs(), { total: 0, jobs: [] });
  const { job } = publishedJob(svc);
  publishedJob(svc, {
    title: "Remote Content Writer", category: "writing-and-translation",
    skills: ["writing"], eligibleCountries: [], salaryCurrency: "USD",
    salaryMinMinor: 100_000, salaryMaxMinor: 200_000,
  }, { slug: "write-co", ownerId: "owner2", contactEmail: "hr@write.example.com" });
  assert.equal(svc.listJobs().total, 2);
  assert.equal(svc.listJobs({ category: "web-development" }).total, 1);
  assert.equal(svc.listJobs({ skill: "React" }).jobs[0].id, job.id);
  assert.equal(svc.listJobs({ country: "BD" }).total, 2); // BD-only + worldwide
  assert.equal(svc.listJobs({ country: "IN" }).total, 1); // worldwide only
  assert.equal(svc.listJobs({ currency: "USD" }).total, 1);
  assert.equal(svc.listJobs({ minSalaryMinor: 9_000_000 }).total, 1);
  assert.equal(svc.listJobs({ query: "content writer" }).total, 1);
  assert.equal(svc.listJobs({ limit: 1 }).jobs.length, 1);
  assert.equal(svc.listJobs({ limit: 1, offset: 1 }).jobs.length, 1);
});
test("expiry sweep is explicit and keeps existing applications live", () => {
  const { svc, advanceDays } = makeService();
  const { job } = publishedJob(svc);
  const app = svc.applyToJob(applyInput(job.id));
  advanceDays(40);
  assert.equal(svc.listJobs().total, 0); // deadline passed: not listed
  assert.throws(() => svc.expireJobs({ actorId: "owner1" }), (x) => x.code === "FORBIDDEN");
  assert.deepEqual(svc.expireJobs({ actorId: "ops1", isOps: true }).count, 1);
  assert.equal(svc.getJob({ jobId: job.id, actorId: "owner1" }).status, "expired");
  const moved = svc.transitionApplication({ applicationId: app.id, actorId: "owner1", to: "screening" });
  assert.equal(moved.status, "screening");
});

// ---- applications ----
test("apply: happy path, screening answers, resume exactly one form", () => {
  const { svc } = makeService();
  const { job } = publishedJob(svc);
  const app = svc.applyToJob(applyInput(job.id, { expectedSalaryMinor: 9_000_000 }));
  assert.equal(app.status, "submitted");
  assert.equal(app.expectedSalaryCurrency, "BDT"); // defaults to job currency
  assert.throws(() => svc.applyToJob(applyInput(job.id, { applicantId: "s2", answers: [] })), /exactly 1/);
  assert.throws(() => svc.applyToJob(applyInput(job.id, {
    applicantId: "s2", resumeUrl: "https://example.com/cv.pdf",
  })), /exactly one of/);
  assert.throws(() => svc.applyToJob(applyInput(job.id, {
    applicantId: "s2", resumeRef: null, resumeUrl: "http://example.com/cv.pdf",
  })), /https/);
});
test("apply: duplicates, own-employer, deadline and unpublished are blocked", () => {
  const { svc, advanceDays } = makeService();
  const { job } = publishedJob(svc);
  svc.applyToJob(applyInput(job.id));
  assert.throws(() => svc.applyToJob(applyInput(job.id)), (x) => x.code === "DUPLICATE_APPLICATION");
  assert.throws(() => svc.applyToJob(applyInput(job.id, { applicantId: "owner1" })), (x) => x.code === "FORBIDDEN");
  svc.pauseJob({ jobId: job.id, actorId: "owner1" });
  assert.throws(() => svc.applyToJob(applyInput(job.id, { applicantId: "s2" })), (x) => x.code === "INVALID_STATE");
  svc.publishJob({ jobId: job.id, actorId: "owner1" });
  advanceDays(40);
  assert.throws(() => svc.applyToJob(applyInput(job.id, { applicantId: "s2" })), (x) => x.code === "DEADLINE_PASSED");
});
test("pipeline: forward-only, hired only from offer, openings cap", () => {
  const { svc } = makeService();
  const { job } = publishedJob(svc, { openings: 1 });
  const a1 = svc.applyToJob(applyInput(job.id));
  const a2 = svc.applyToJob(applyInput(job.id, { applicantId: "seeker2" }));
  assert.throws(() => svc.transitionApplication({ applicationId: a1.id, actorId: "owner1", to: "hired" }),
    (x) => x.code === "INVALID_STATE");
  assert.throws(() => svc.transitionApplication({ applicationId: a1.id, actorId: "seeker1", to: "screening" }),
    (x) => x.code === "FORBIDDEN");
  for (const to of ["screening", "shortlisted", "interview", "offer", "hired"]) {
    svc.transitionApplication({ applicationId: a1.id, actorId: "owner1", to });
  }
  assert.equal(svc.getApplication({ applicationId: a1.id, actorId: "seeker1" }).status, "hired");
  for (const to of ["shortlisted", "interview", "offer"]) {
    svc.transitionApplication({ applicationId: a2.id, actorId: "owner1", to });
  }
  assert.throws(() => svc.transitionApplication({ applicationId: a2.id, actorId: "owner1", to: "hired" }),
    (x) => x.code === "LIMIT_EXCEEDED");
});
test("rejection needs a reason and blocks re-applying; withdrawal allows it", () => {
  const { svc } = makeService();
  const { job } = publishedJob(svc);
  const a1 = svc.applyToJob(applyInput(job.id));
  assert.throws(() => svc.transitionApplication({ applicationId: a1.id, actorId: "owner1", to: "rejected" }),
    /rejectionReason/);
  svc.transitionApplication({
    applicationId: a1.id, actorId: "owner1", to: "rejected", rejectionReason: "skills_mismatch",
  });
  assert.equal(svc.getApplication({ applicationId: a1.id, actorId: "seeker1" }).rejectionReason, "skills_mismatch");
  assert.throws(() => svc.applyToJob(applyInput(job.id)), (x) => x.code === "DUPLICATE_APPLICATION");
  const a2 = svc.applyToJob(applyInput(job.id, { applicantId: "seeker2" }));
  assert.throws(() => svc.withdrawApplication({ applicationId: a2.id, actorId: "owner1" }), (x) => x.code === "FORBIDDEN");
  svc.withdrawApplication({ applicationId: a2.id, actorId: "seeker2" });
  assert.equal(svc.applyToJob(applyInput(job.id, { applicantId: "seeker2" })).status, "submitted");
});
test("privacy: strangers and other applicants cannot read an application; notes hidden", () => {
  const { svc } = makeService();
  const { job } = publishedJob(svc);
  const app = svc.applyToJob(applyInput(job.id));
  svc.addApplicationNote({ applicationId: app.id, actorId: "owner1", note: "Strong portfolio, fast-track." });
  assert.throws(() => svc.getApplication({ applicationId: app.id, actorId: "stranger" }), (x) => x.code === "FORBIDDEN");
  assert.throws(() => svc.getApplication({ applicationId: app.id, actorId: "seeker2" }), (x) => x.code === "FORBIDDEN");
  const mine = svc.getApplication({ applicationId: app.id, actorId: "seeker1" });
  assert.equal(mine.internalNotes, undefined);
  assert.deepEqual(Object.keys(mine.history[0]).sort(), ["at", "status"]);
  assert.equal(svc.getApplication({ applicationId: app.id, actorId: "owner1" }).internalNotes.length, 1);
  assert.equal(svc.listJobApplications({ jobId: job.id, actorId: "owner1" }).length, 1);
  assert.throws(() => svc.listJobApplications({ jobId: job.id, actorId: "seeker1" }), (x) => x.code === "FORBIDDEN");
  assert.equal(svc.listMyApplications({ applicantId: "seeker1" })[0].job.title, job.title);
});
test("screening questions freeze once applications exist", () => {
  const { svc } = makeService();
  const { job } = publishedJob(svc);
  svc.applyToJob(applyInput(job.id));
  svc.pauseJob({ jobId: job.id, actorId: "owner1" });
  assert.throws(() => svc.updateJob({
    jobId: job.id, actorId: "owner1", screeningQuestions: ["A different question?"],
  }), /cannot change after applications/);
  assert.ok(svc.updateJob({ jobId: job.id, actorId: "owner1", title: "React Developer (Remote)" }));
});

// ---- saved jobs, reports, summaries ----
test("saved jobs round-trip", () => {
  const { svc } = makeService();
  const { job } = publishedJob(svc);
  svc.saveJob({ jobId: job.id, actorId: "seeker1" });
  svc.saveJob({ jobId: job.id, actorId: "seeker1" }); // idempotent
  assert.equal(svc.listSavedJobs({ actorId: "seeker1" }).length, 1);
  assert.equal(svc.listSavedJobs({ actorId: "seeker1" })[0].job.id, job.id);
  assert.deepEqual(svc.unsaveJob({ jobId: job.id, actorId: "seeker1" }), { removed: true });
  assert.equal(svc.listSavedJobs({ actorId: "seeker1" }).length, 0);
});
test("reports: scam job closed by ops, duplicate open report blocked", () => {
  const { svc } = makeService();
  const { job } = publishedJob(svc);
  const r = svc.reportTarget({
    reporterId: "seeker9", targetType: "job", targetId: job.id,
    reason: "asks_for_money", detail: "They asked for a 5000 taka registration fee by bKash.",
  });
  assert.throws(() => svc.reportTarget({
    reporterId: "seeker9", targetType: "job", targetId: job.id,
    reason: "scam_or_fraud", detail: "Same scam again, reporting twice.",
  }), (x) => x.code === "DUPLICATE_REPORT");
  assert.throws(() => svc.reportTarget({
    reporterId: "owner1", targetType: "job", targetId: job.id,
    reason: "spam", detail: "Reporting my own job should fail.",
  }), (x) => x.code === "FORBIDDEN");
  assert.throws(() => svc.listReports({ actorId: "seeker9" }), (x) => x.code === "FORBIDDEN");
  svc.reviewReport({ reportId: r.id, actorId: "ops1", isOps: true, decision: "start_review" });
  const done = svc.reviewReport({
    reportId: r.id, actorId: "ops1", isOps: true, decision: "resolve",
    action: "close_job", resolution: "Confirmed fee scam; job closed.",
  });
  assert.equal(done.status, "resolved");
  assert.equal(svc.getJob({ jobId: job.id, actorId: "owner1" }).status, "closed");
  assert.equal(svc.listJobs().total, 0);
});
test("report action suspend_employer pauses all its jobs", () => {
  const { svc } = makeService();
  const { employer, job } = publishedJob(svc);
  const r = svc.reportTarget({
    reporterId: "seeker9", targetType: "employer", targetId: employer.id,
    reason: "fake_employer", detail: "This company does not exist at the claimed website.",
  });
  svc.reviewReport({
    reportId: r.id, actorId: "ops1", isOps: true, decision: "resolve", action: "suspend_employer",
  });
  assert.equal(svc.getEmployer({ employerId: employer.id }).verificationStatus, "suspended");
  assert.equal(svc.getJob({ jobId: job.id, actorId: "owner1" }).status, "paused");
  assert.equal(svc.listEmployers().total, 0); // suspended employers not listed
});
test("summaries count recorded rows only", () => {
  const { svc } = makeService();
  const { employer, job } = publishedJob(svc);
  svc.applyToJob(applyInput(job.id));
  svc.applyToJob(applyInput(job.id, { applicantId: "seeker2" }));
  const s = svc.summaryForEmployer({ employerId: employer.id, actorId: "owner1" });
  assert.equal(s.source, "recorded_rows_only");
  assert.deepEqual(s.jobsByStatus, { published: 1 });
  assert.deepEqual(s.applicationsByStatus, { submitted: 2 });
  assert.equal(svc.summaryForApplicant({ applicantId: "seeker1" }).totalApplications, 1);
  assert.throws(() => svc.summaryForEmployer({ employerId: employer.id, actorId: "seeker1" }),
    (x) => x.code === "FORBIDDEN");
});

// ---- kill-switch ----
test("kill-switch: sub-flags block new work, safety exits and reads stay open", () => {
  const { svc } = makeService();
  const { employer, job } = publishedJob(svc);
  const app = svc.applyToJob(applyInput(job.id));
  svc.killSwitch.set("applications", false, { by: "ops1", reason: "spam wave" });
  assert.throws(() => svc.applyToJob(applyInput(job.id, { applicantId: "s2" })),
    (x) => x.code === "MODULE_DISABLED");
  assert.equal(svc.listJobs().total, 1); // reads open
  svc.withdrawApplication({ applicationId: app.id, actorId: "seeker1" }); // safety exit
  svc.killSwitch.set("jobPosting", false, { by: "ops1", reason: "maintenance" });
  assert.throws(() => svc.createJob(jobInput(employer.id)), (x) => x.code === "MODULE_DISABLED");
  svc.pauseJob({ jobId: job.id, actorId: "owner1" }); // safety exit
  svc.suspendEmployer({ employerId: employer.id, actorId: "ops1", isOps: true, reason: "scam" }); // takedown open
  svc.killSwitch.set("module", false, { by: "ops1", reason: "incident" });
  assert.throws(() => svc.closeJob({ jobId: job.id, actorId: "owner1" }), (x) => x.code === "MODULE_DISABLED");
  assert.equal(svc.listJobs().total, 0); // reads still work (job paused/suspended)
  assert.throws(() => svc.killSwitch.set("nope", false, { by: "ops1", reason: "x" }),
    (x) => x.code === "UNKNOWN_FLAG");
  assert.throws(() => svc.killSwitch.set("reports", false, { by: "ops1" }),
    (x) => x.code === "REASON_REQUIRED");
  assert.ok(svc.killSwitch.snapshot().history.length >= 3);
});
test("audit log is ops-only and records the flow", () => {
  const { svc } = makeService();
  const { job } = publishedJob(svc);
  svc.applyToJob(applyInput(job.id));
  assert.throws(() => svc.listAudit({ actorId: "owner1" }), (x) => x.code === "FORBIDDEN");
  const actions = svc.listAudit({ actorId: "ops1", isOps: true }).map((a) => a.action);
  for (const expected of ["employer.registered", "employer.verification_submitted",
    "employer.verification_approved", "job.created", "job.published", "application.submitted"]) {
    assert.ok(actions.includes(expected), expected);
  }
});
