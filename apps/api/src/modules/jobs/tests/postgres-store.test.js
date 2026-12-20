import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
// Real packages/db adapter over a recording fake pool: transaction
// framing and DbError wrapping are genuine, only the server is
// scripted. No live PostgreSQL is claimed.
import { createPostgresAdapter } from "../../../../../../packages/db/src/index.js";
import { PostgresJobsStore } from "../postgres-store.js";

function fakeStore(script) {
  const calls = [];
  const queue = [...script];
  async function query(text, params = []) {
    calls.push({ sql: text, params });
    const maxPlaceholder = Math.max(0, ...[...text.matchAll(/\$(\d+)/g)].map((m) => Number(m[1])));
    assert.equal(params.length, maxPlaceholder,
      `placeholder count ${maxPlaceholder} != params ${params.length}: ${text}`);
    if (["BEGIN", "COMMIT", "ROLLBACK"].includes(text.trim())) {
      return { rows: [], rowCount: 0 };
    }
    const entry = queue.shift();
    assert.ok(entry, `unscripted statement: ${text}`);
    assert.ok(text.includes(entry.match),
      `expected statement containing ${JSON.stringify(entry.match)}, got: ${text}`);
    if (entry.error) throw entry.error;
    return { rows: entry.rows ?? [], rowCount: (entry.rows ?? []).length };
  }
  const pool = {
    query,
    async connect() { return { query, release() {} }; },
    async end() {},
  };
  return { store: new PostgresJobsStore(createPostgresAdapter({ pool })), calls, queue };
}

const AT = "2026-12-20T10:00:00.000Z";
const LATER = "2027-12-20T10:00:00.000Z";
const employer = {
  id: "employer_1", ownerId: "owner_1", name: "UKEEA", slug: "ukeea",
  websiteUrl: "https://example.com", description: "x".repeat(30),
  industry: null, country: "BD", contactEmail: "hr@example.com",
  members: [
    { userId: "owner_1", role: "owner", addedAt: AT },
    { userId: "recruiter_1", role: "recruiter", addedAt: AT },
  ],
  verificationStatus: "verified", verificationEvidenceRefs: ["file_1"],
  verificationSubmittedAt: AT, verifiedAt: AT,
  verificationExpiresAt: LATER, verificationDecisionReason: null,
  suspendedAt: null, suspensionReason: null, createdAt: AT, updatedAt: AT,
};
const employerRow = {
  id: "employer_1", owner_id: "owner_1", name: "UKEEA", slug: "ukeea",
  website_url: "https://example.com", description: "x".repeat(30),
  industry: null, country: "BD", contact_email: "hr@example.com",
  verification_status: "verified", verification_evidence_refs: ["file_1"],
  verification_submitted_at: new Date(AT), verified_at: new Date(AT),
  verification_expires_at: new Date(LATER),
  verification_decision_reason: null, suspended_at: null,
  suspension_reason: null, created_at: new Date(AT), updated_at: new Date(AT),
};
const jobRow = {
  id: "job_1", employer_id: "employer_1", created_by: "owner_1",
  title: "Remote developer", description: "y".repeat(60),
  category: "software-development", employment_type: "full-time",
  experience_level: "mid", work_mode: "remote", skills: ["javascript"],
  languages: ["bn"], eligible_countries: [], timezone_overlap_hours: 4,
  salary_min_minor: "5000000", salary_max_minor: "8000000",
  salary_currency: "BDT", salary_period: "monthly", openings: 2,
  screening_questions: ["Why remote?"],
  application_deadline: new Date(LATER), status: "published",
  published_at: new Date(AT), closed_reason: null,
  created_at: new Date(AT), updated_at: new Date(AT),
};

test("constructor refuses a missing packages/db adapter", () => {
  assert.throws(() => new PostgresJobsStore(null), TypeError);
  assert.throws(() => new PostgresJobsStore({}), TypeError);
});

test("upsertEmployer syncs the member set atomically", async () => {
  const { store, calls } = fakeStore([
    { match: "INSERT INTO jobs_employers" },
    { match: "DELETE FROM jobs_employer_members" },
    { match: "INSERT INTO jobs_employer_members" },
    { match: "INSERT INTO jobs_employer_members" },
  ]);
  assert.deepEqual(await store.upsertEmployer(employer), employer);
  const del = calls.find((c) => c.sql.includes("DELETE FROM jobs_employer_members"));
  assert.deepEqual(del.params, ["employer_1", ["owner_1", "recruiter_1"]]);
  assert.equal(calls.at(-1).sql, "COMMIT");
});

test("unique backstops map to service codes", async () => {
  const dup = (constraint) => Object.assign(new Error("duplicate key"),
    { code: "23505", constraint });
  const { store } = fakeStore([
    { match: "INSERT INTO jobs_employers", error: dup("jobs_employers_slug_key") },
    { match: "INSERT INTO jobs_applications",
      error: dup("jobs_applications_one_live_idx") },
    { match: "INSERT INTO jobs_reports", error: dup("jobs_reports_one_open_idx") },
  ]);
  await assert.rejects(store.upsertEmployer(employer),
    (err) => err.code === "SLUG_TAKEN");
  await assert.rejects(store.upsertApplication({
    id: "application_1", jobId: "job_1", employerId: "employer_1",
    applicantId: "applicant_1", coverLetter: "z".repeat(30),
    resumeRef: "file_2", resumeUrl: null, portfolioUrl: null, answers: ["a"],
    expectedSalaryMinor: null, expectedSalaryCurrency: null,
    status: "submitted", rejectionReason: null, rejectionNote: null,
    internalNotes: [], history: [], createdAt: AT, updatedAt: AT,
  }), (err) => err.code === "DUPLICATE_APPLICATION");
  await assert.rejects(store.upsertReport({
    id: "report_1", reporterId: "user_1", targetType: "job",
    targetId: "job_1", employerId: "employer_1", reason: "scam_or_fraud",
    detail: "w".repeat(20), status: "open", resolution: null,
    reviewedBy: null, createdAt: AT, updatedAt: AT,
  }), (err) => err.code === "DUPLICATE_REPORT");
});

test("hydrate: verified listing visible, internal notes hidden from applicant", async () => {
  const applicationRow = {
    id: "application_1", job_id: "job_1", employer_id: "employer_1",
    applicant_id: "applicant_1", cover_letter: "z".repeat(30),
    resume_ref: "file_2", resume_url: null, portfolio_url: null,
    answers: ["because"], expected_salary_minor: null,
    expected_salary_currency: null, status: "screening",
    rejection_reason: null, rejection_note: null,
    history: [
      { status: "submitted", at: AT, by: "applicant_1" },
      { status: "screening", at: AT, by: "recruiter_1" },
    ],
    created_at: new Date(AT), updated_at: new Date(AT),
  };
  const { store, queue } = fakeStore([
    { match: "FROM jobs_employers ORDER BY", rows: [employerRow] },
    { match: "FROM jobs_employer_members ORDER BY", rows: [
      { employer_id: "employer_1", user_id: "owner_1", role: "owner",
        added_at: new Date(AT) },
      { employer_id: "employer_1", user_id: "recruiter_1", role: "recruiter",
        added_at: new Date(AT) },
    ] },
    { match: "FROM jobs_listings ORDER BY", rows: [jobRow] },
    { match: "FROM jobs_applications ORDER BY", rows: [applicationRow] },
    { match: "FROM jobs_application_notes ORDER BY", rows: [{
      id: "note_1", application_id: "application_1",
      author_id: "recruiter_1", note: "strong candidate",
      created_at: new Date(AT),
    }] },
    { match: "FROM jobs_saved ORDER BY", rows: [{
      user_id: "applicant_1", job_id: "job_1", saved_at: new Date(AT),
    }] },
    { match: "FROM jobs_reports ORDER BY", rows: [] },
    { match: "FROM jobs_audit_log ORDER BY", rows: [] },
    { match: "FROM jobs_kill_switch ORDER BY",
      rows: [{ flag: "applications", enabled: false }] },
  ]);
  const service = await store.hydrate(null, { now: () => AT });
  assert.equal(queue.length, 0);
  const listed = service.listJobs({});
  assert.equal(listed.jobs.length, 1);
  assert.equal(listed.jobs[0].salaryMinMinor, 5000000); // bigint string -> int
  assert.equal(JSON.stringify(listed).includes("hr@example.com"), false);
  const applicantView = service.getApplication(
    { applicationId: "application_1", actorId: "applicant_1" });
  assert.equal("internalNotes" in applicantView, false);
  assert.equal(JSON.stringify(applicantView).includes("strong candidate"), false);
  assert.deepEqual(applicantView.history.map((h) => h.status),
    ["submitted", "screening"]);
  const employerView = service.getApplication(
    { applicationId: "application_1", actorId: "recruiter_1" });
  assert.equal(employerView.internalNotes[0].note, "strong candidate");
  assert.equal(service.listSavedJobs({ actorId: "applicant_1" }).length, 1);
  assert.equal(service.killSwitch.isEnabled("applications"), false);
});

test("migration 0002 adds the kill-switch table", () => {
  const up = readFileSync(new URL(
    "../migrations/0002_jobs_pg_adapter.sql", import.meta.url), "utf8");
  const down = readFileSync(new URL(
    "../migrations/0002_jobs_pg_adapter.down.sql", import.meta.url), "utf8");
  assert.match(up, /CREATE TABLE jobs_kill_switch/);
  assert.match(down, /DROP TABLE IF EXISTS jobs_kill_switch/);
});
