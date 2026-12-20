import { randomUUID } from "node:crypto";
import { fail } from "./errors.js";
import { KillSwitch } from "./kill-switch.js";
import {
  JOB_CATEGORIES, EMPLOYMENT_TYPES, EXPERIENCE_LEVELS, SALARY_PERIODS,
  assertRemoteOnly, validateCategory, validateEnum, slugList, languageList, countryList,
} from "./catalog.js";
import {
  reqString, optString, minorUnits, currency as validateCurrency,
  httpsUrl, isoDate, intInRange, email, fileRef,
} from "./validation.js";

export const EMPLOYER_VERIFICATION_STATUSES = Object.freeze([
  "unverified", "pending", "verified", "rejected", "suspended",
]);
export const EMPLOYER_MEMBER_ROLES = Object.freeze(["owner", "admin", "recruiter", "viewer"]);
export const JOB_STATUSES = Object.freeze([
  "draft", "published", "paused", "filled", "closed", "expired", "archived",
]);
export const APPLICATION_STATUSES = Object.freeze([
  "submitted", "screening", "shortlisted", "interview", "offer",
  "hired", "rejected", "withdrawn",
]);
export const REJECTION_REASONS = Object.freeze([
  "not_qualified", "experience_mismatch", "skills_mismatch",
  "salary_expectation", "position_filled", "no_response", "other",
]);
export const REPORT_REASONS = Object.freeze([
  "scam_or_fraud", "asks_for_money", "fake_employer", "misleading_posting",
  "discriminatory", "spam", "other",
]);
export const REPORT_STATUSES = Object.freeze(["open", "under_review", "resolved", "dismissed"]);

/** Forward pipeline. `hired` only from `offer`; rejection/withdrawal are
 *  handled separately and are reachable from any non-terminal status. */
const PIPELINE = Object.freeze({
  submitted: ["screening", "shortlisted", "rejected"],
  screening: ["shortlisted", "interview", "rejected"],
  shortlisted: ["interview", "offer", "rejected"],
  interview: ["offer", "rejected"],
  offer: ["hired", "rejected"],
  hired: [], rejected: [], withdrawn: [],
});
const APPLICATION_TERMINAL = Object.freeze(["hired", "rejected", "withdrawn"]);
/** Evidence/document numbers must never enter this module: verification
 *  evidence is opaque file refs held by the parent app, nothing else. */
const SENSITIVE_KEYS = Object.freeze([
  "nid", "nationalId", "passportNumber", "tradeLicenseNumber",
  "taxId", "bankAccount", "password", "otp",
]);
const clone = (v) => structuredClone(v);
const DAY_MS = 86_400_000;

/**
 * Remote job board, in-memory reference implementation.
 *
 * Anti-scam core: an employer can register and draft jobs unverified, but
 * only an ops-verified, non-suspended employer (verification not expired)
 * can publish, and only published jobs of such employers are publicly
 * listed or accept applications. Suspending an employer immediately pauses
 * its published jobs. Nobody can verify, suspend or review a report about
 * their own employer, even with isOps.
 *
 * Privacy core: applications (cover letter, resume ref, answers, expected
 * salary) are visible only to the applicant, the employer's
 * owner/admin/recruiter members, and ops. Internal employer notes are never
 * shown to the applicant. Public job/employer views carry no member list,
 * no contact email and no application data — counts are computed from real
 * rows only, never invented.
 *
 * actorId/isOps are inputs, not proof of identity or role; the parent app
 * must wire auth, HTTP routes, file storage behind resume/evidence refs,
 * notifications and persistence (see migrations/). This module records
 * hiring state only — it never collects fees from applicants (a job asking
 * applicants for money is a reportable scam, not a feature) and never pays
 * salaries.
 */
export class JobsService {
  constructor({
    now = () => new Date().toISOString(),
    idGen = (prefix) => `${prefix}_${randomUUID()}`,
    killSwitch = new KillSwitch({ now }),
    verificationTtlDays = 365,
    limits = {},
  } = {}) {
    this.now = now;
    this.idGen = idGen;
    this.killSwitch = killSwitch;
    this.verificationTtlDays = intInRange(verificationTtlDays, "verificationTtlDays",
      { required: true, min: 1, max: 3650 });
    this.limits = {
      maxEmployersPerOwner: limits.maxEmployersPerOwner ?? 10,
      maxMembersPerEmployer: limits.maxMembersPerEmployer ?? 50,
      maxActiveJobsPerEmployer: limits.maxActiveJobsPerEmployer ?? 100,
      maxApplicationsPerJob: limits.maxApplicationsPerJob ?? 1000,
      maxScreeningQuestions: limits.maxScreeningQuestions ?? 5,
      maxNotesPerApplication: limits.maxNotesPerApplication ?? 100,
    };
    for (const [k, v] of Object.entries(this.limits)) {
      if (!Number.isSafeInteger(v) || v < 1) fail("VALIDATION", `limit ${k} must be a positive integer`);
    }
    this.employers = new Map();
    this.jobs = new Map();
    this.applications = new Map();
    this.reports = new Map();
    this.savedJobs = new Map(); // `${userId}:${jobId}` -> {userId, jobId, savedAt}
    this.audit = [];
  }

  // ---------- helpers ----------
  #audit(actorId, action, entityKind, entityId, detail = {}) {
    this.audit.push({ id: this.idGen("audit"), actorId, action, entityKind, entityId, detail, at: this.now() });
  }
  listAudit({ actorId, isOps = false, entityId = null } = {}) {
    this.#actor(actorId);
    if (!isOps) fail("FORBIDDEN", "audit log is ops-only");
    return clone(entityId ? this.audit.filter((a) => a.entityId === entityId) : this.audit);
  }
  #employer(id) { const e = this.employers.get(id); if (!e) fail("NOT_FOUND", `employer not found: ${id}`); return e; }
  #job(id) { const j = this.jobs.get(id); if (!j) fail("NOT_FOUND", `job not found: ${id}`); return j; }
  #application(id) { const a = this.applications.get(id); if (!a) fail("NOT_FOUND", `application not found: ${id}`); return a; }
  #report(id) { const r = this.reports.get(id); if (!r) fail("NOT_FOUND", `report not found: ${id}`); return r; }
  #actor(actorId) { if (!actorId) fail("ACTOR_REQUIRED", "actorId is required"); return actorId; }
  #assertNoSensitive(input = {}) {
    for (const k of SENSITIVE_KEYS) {
      if (input[k] !== undefined && input[k] !== null) {
        fail("SENSITIVE_DATA", `${k} must not be sent to the jobs module; use opaque file references`);
      }
    }
  }
  #memberRole(employer, actorId) {
    const m = employer.members.find((x) => x.userId === actorId);
    return m ? m.role : null;
  }
  #assertMember(employer, actorId, roles, what = "do this") {
    this.#actor(actorId);
    const role = this.#memberRole(employer, actorId);
    if (!role || !roles.includes(role)) {
      fail("FORBIDDEN", `actor cannot ${what} for this employer (requires ${roles.join("/")})`);
    }
    return role;
  }
  #isVerificationCurrent(employer) {
    return employer.verificationStatus === "verified"
      && employer.verificationExpiresAt !== null
      && Date.parse(employer.verificationExpiresAt) > Date.parse(this.now());
  }
  #assertPublishable(employer) {
    if (employer.verificationStatus === "suspended") {
      fail("EMPLOYER_SUSPENDED", "suspended employers cannot publish or accept applications");
    }
    if (employer.verificationStatus === "verified" && !this.#isVerificationCurrent(employer)) {
      fail("VERIFICATION_EXPIRED", "employer verification has expired; re-verify before publishing");
    }
    if (!this.#isVerificationCurrent(employer)) {
      fail("EMPLOYER_NOT_VERIFIED",
        `employer must be verified before publishing (status: ${employer.verificationStatus})`);
    }
  }
  #publicEmployer(e) {
    return {
      id: e.id, name: e.name, slug: e.slug, websiteUrl: e.websiteUrl,
      description: e.description, industry: e.industry, country: e.country,
      verified: this.#isVerificationCurrent(e),
      verificationStatus: e.verificationStatus,
      verifiedAt: e.verifiedAt,
      publishedJobCount: [...this.jobs.values()]
        .filter((j) => j.employerId === e.id && j.status === "published").length,
      createdAt: e.createdAt,
    };
  }
  #employerView(e, actorId, isOps) {
    const role = actorId ? this.#memberRole(e, actorId) : null;
    if (!role && !isOps) return this.#publicEmployer(e);
    return { ...clone(e), verified: this.#isVerificationCurrent(e), yourRole: role };
  }
  #jobView(j, { includeApplicationCount = false } = {}) {
    const employer = this.employers.get(j.employerId);
    const view = {
      ...clone(j),
      employer: employer ? {
        id: employer.id, name: employer.name, slug: employer.slug,
        verified: this.#isVerificationCurrent(employer),
      } : null,
    };
    if (includeApplicationCount) {
      view.applicationCount = [...this.applications.values()]
        .filter((a) => a.jobId === j.id && a.status !== "withdrawn").length;
    }
    return view;
  }
  #applicationView(a, viewer) {
    // viewer: "applicant" | "employer" | "ops". Internal notes and the
    // employer's rejection note detail beyond the reason stay employer-side.
    const view = clone(a);
    if (viewer === "applicant") {
      delete view.internalNotes;
      view.history = a.history.map(({ status, at }) => ({ status, at }));
    }
    return view;
  }

  // ---------- employers ----------
  registerEmployer(input = {}) {
    this.killSwitch.assertEnabled("employerRegistration");
    this.#assertNoSensitive(input);
    const ownerId = reqString(input.ownerId, "ownerId", { max: 128 });
    const owned = [...this.employers.values()].filter((e) => e.ownerId === ownerId).length;
    if (owned >= this.limits.maxEmployersPerOwner) {
      fail("LIMIT_EXCEEDED", `owner already has ${owned} employers (max ${this.limits.maxEmployersPerOwner})`);
    }
    const name = reqString(input.name, "name", { min: 2, max: 120 });
    const slug = reqString(input.slug ?? name, "slug", { max: 80 })
      .toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
    if (!/^[a-z0-9][a-z0-9-]{1,79}$/.test(slug)) fail("VALIDATION", "slug must be 2-80 lowercase letters/digits/hyphens");
    if ([...this.employers.values()].some((e) => e.slug === slug)) {
      fail("SLUG_TAKEN", `employer slug already taken: ${slug}`);
    }
    const employer = {
      id: this.idGen("employer"),
      ownerId, name, slug,
      websiteUrl: httpsUrl(input.websiteUrl, "websiteUrl"),
      description: reqString(input.description, "description", { min: 20, max: 2000 }),
      industry: optString(input.industry, "industry", { max: 80 }),
      country: countryList(input.country ? [input.country] : [], "country")[0] ?? null,
      contactEmail: email(input.contactEmail, "contactEmail"),
      members: [{ userId: ownerId, role: "owner", addedAt: this.now() }],
      verificationStatus: "unverified",
      verificationEvidenceRefs: [],
      verificationSubmittedAt: null,
      verifiedAt: null,
      verificationExpiresAt: null,
      verificationDecisionReason: null,
      suspendedAt: null,
      suspensionReason: null,
      createdAt: this.now(),
      updatedAt: this.now(),
    };
    this.employers.set(employer.id, employer);
    this.#audit(ownerId, "employer.registered", "employer", employer.id, { slug });
    return this.#employerView(employer, ownerId, false);
  }

  getEmployer({ employerId, actorId = null, isOps = false } = {}) {
    return this.#employerView(this.#employer(employerId), actorId, isOps);
  }
  listEmployers({ verifiedOnly = false, query = null, limit = 50, offset = 0 } = {}) {
    const lim = intInRange(limit, "limit", { required: true, min: 1, max: 200 });
    const off = intInRange(offset, "offset", { required: true, min: 0, max: 1_000_000 });
    const q = query ? String(query).trim().toLowerCase() : null;
    const rows = [...this.employers.values()]
      .filter((e) => e.verificationStatus !== "suspended")
      .filter((e) => !verifiedOnly || this.#isVerificationCurrent(e))
      .filter((e) => !q || `${e.name} ${e.description} ${e.industry ?? ""}`.toLowerCase().includes(q))
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
    return { total: rows.length, employers: rows.slice(off, off + lim).map((e) => this.#publicEmployer(e)) };
  }

  updateEmployer({ employerId, actorId, ...patch } = {}) {
    this.killSwitch.assertEnabled("employerRegistration");
    this.#assertNoSensitive(patch);
    const e = this.#employer(employerId);
    this.#assertMember(e, actorId, ["owner", "admin"], "edit this employer profile");
    if (patch.name !== undefined) e.name = reqString(patch.name, "name", { min: 2, max: 120 });
    if (patch.websiteUrl !== undefined) e.websiteUrl = httpsUrl(patch.websiteUrl, "websiteUrl");
    if (patch.description !== undefined) e.description = reqString(patch.description, "description", { min: 20, max: 2000 });
    if (patch.industry !== undefined) e.industry = optString(patch.industry, "industry", { max: 80 });
    if (patch.contactEmail !== undefined) e.contactEmail = email(patch.contactEmail, "contactEmail");
    // slug and ownerId are identity: never editable here.
    e.updatedAt = this.now();
    this.#audit(actorId, "employer.updated", "employer", e.id, {});
    return this.#employerView(e, actorId, false);
  }

  addEmployerMember({ employerId, actorId, userId, role } = {}) {
    this.killSwitch.assertEnabled("employerRegistration");
    const e = this.#employer(employerId);
    this.#assertMember(e, actorId, ["owner", "admin"], "manage members");
    const memberId = reqString(userId, "userId", { max: 128 });
    const memberRole = validateEnum(role, EMPLOYER_MEMBER_ROLES, "role");
    if (memberRole === "owner") fail("VALIDATION", "there is exactly one owner; use transferOwnership");
    if (e.members.some((m) => m.userId === memberId)) fail("ALREADY_MEMBER", "user is already a member");
    if (e.members.length >= this.limits.maxMembersPerEmployer) fail("LIMIT_EXCEEDED", "member limit reached");
    e.members.push({ userId: memberId, role: memberRole, addedAt: this.now() });
    e.updatedAt = this.now();
    this.#audit(actorId, "employer.member_added", "employer", e.id, { userId: memberId, role: memberRole });
    return this.#employerView(e, actorId, false);
  }

  removeEmployerMember({ employerId, actorId, userId } = {}) {
    this.killSwitch.assertEnabled("module"); // safety exit: revoking access is never sub-flag gated
    const e = this.#employer(employerId);
    const actorRole = this.#assertMember(e, actorId, ["owner", "admin"], "manage members");
    if (userId === e.ownerId) fail("VALIDATION", "the owner cannot be removed; transfer ownership first");
    if (actorRole === "admin" && userId === actorId) fail("VALIDATION", "admins cannot remove themselves here");
    const before = e.members.length;
    e.members = e.members.filter((m) => m.userId !== userId);
    if (e.members.length === before) fail("NOT_FOUND", `member not found: ${userId}`);
    e.updatedAt = this.now();
    this.#audit(actorId, "employer.member_removed", "employer", e.id, { userId });
    return this.#employerView(e, actorId, false);
  }

  transferOwnership({ employerId, actorId, newOwnerId } = {}) {
    this.killSwitch.assertEnabled("employerRegistration");
    const e = this.#employer(employerId);
    this.#assertMember(e, actorId, ["owner"], "transfer ownership");
    const next = reqString(newOwnerId, "newOwnerId", { max: 128 });
    const target = e.members.find((m) => m.userId === next);
    if (!target) fail("VALIDATION", "new owner must already be a member");
    if (next === e.ownerId) fail("VALIDATION", "new owner is already the owner");
    e.members.find((m) => m.userId === e.ownerId).role = "admin";
    target.role = "owner";
    e.ownerId = next;
    e.updatedAt = this.now();
    this.#audit(actorId, "employer.ownership_transferred", "employer", e.id, { newOwnerId: next });
    return this.#employerView(e, actorId, false);
  }

  // ---------- employer verification ----------
  submitVerification({ employerId, actorId, evidenceRefs, note = null, ...rest } = {}) {
    this.killSwitch.assertEnabled("verification");
    this.#assertNoSensitive(rest);
    const e = this.#employer(employerId);
    this.#assertMember(e, actorId, ["owner", "admin"], "submit verification");
    if (e.verificationStatus === "suspended") fail("EMPLOYER_SUSPENDED", "suspended employers cannot submit verification; contact ops");
    if (e.verificationStatus === "pending") fail("INVALID_STATE", "verification is already pending review");
    if (this.#isVerificationCurrent(e)) fail("INVALID_STATE", "employer is already verified and current");
    if (!Array.isArray(evidenceRefs) || evidenceRefs.length < 1 || evidenceRefs.length > 5) {
      fail("VALIDATION", "evidenceRefs must contain 1-5 opaque file references");
    }
    e.verificationEvidenceRefs = evidenceRefs.map((r, i) => fileRef(r, `evidenceRefs[${i}]`));
    e.verificationStatus = "pending";
    e.verificationSubmittedAt = this.now();
    e.verificationDecisionReason = null;
    e.updatedAt = this.now();
    this.#audit(actorId, "employer.verification_submitted", "employer", e.id,
      { evidenceCount: e.verificationEvidenceRefs.length, note: optString(note, "note", { max: 500 }) });
    return this.#employerView(e, actorId, false);
  }

  reviewVerification({ employerId, actorId, isOps = false, decision, reason = null } = {}) {
    this.killSwitch.assertEnabled("verification");
    const e = this.#employer(employerId);
    this.#actor(actorId);
    if (!isOps) fail("FORBIDDEN", "only ops can review employer verification");
    if (this.#memberRole(e, actorId)) fail("FORBIDDEN", "nobody can verify their own employer");
    if (e.verificationStatus !== "pending") {
      fail("INVALID_STATE", `verification in status ${e.verificationStatus} cannot be reviewed`);
    }
    const d = validateEnum(decision, ["approve", "reject"], "decision");
    if (d === "reject" && !reason) fail("REASON_REQUIRED", "rejecting verification requires a reason");
    if (d === "approve") {
      e.verificationStatus = "verified";
      e.verifiedAt = this.now();
      e.verificationExpiresAt = new Date(Date.parse(this.now()) + this.verificationTtlDays * DAY_MS).toISOString();
      e.verificationDecisionReason = optString(reason, "reason", { max: 500 });
    } else {
      e.verificationStatus = "rejected";
      e.verifiedAt = null;
      e.verificationExpiresAt = null;
      e.verificationDecisionReason = reqString(reason, "reason", { min: 3, max: 500 });
    }
    e.updatedAt = this.now();
    this.#audit(actorId, `employer.verification_${d === "approve" ? "approved" : "rejected"}`,
      "employer", e.id, { reason: e.verificationDecisionReason });
    return this.#employerView(e, actorId, true);
  }

  suspendEmployer({ employerId, actorId, isOps = false, reason } = {}) {
    this.killSwitch.assertEnabled("module"); // safety action: never sub-flag gated
    const e = this.#employer(employerId);
    this.#actor(actorId);
    if (!isOps) fail("FORBIDDEN", "only ops can suspend an employer");
    if (this.#memberRole(e, actorId)) fail("FORBIDDEN", "nobody can suspend their own employer");
    if (e.verificationStatus === "suspended") fail("INVALID_STATE", "employer is already suspended");
    const why = reqString(reason, "reason", { min: 3, max: 500 });
    e.verificationStatus = "suspended";
    e.suspendedAt = this.now();
    e.suspensionReason = why;
    e.updatedAt = this.now();
    // Published jobs come down immediately; they stay paused after any
    // unsuspension until the employer deliberately republishes.
    let pausedJobs = 0;
    for (const j of this.jobs.values()) {
      if (j.employerId === e.id && j.status === "published") {
        j.status = "paused";
        j.updatedAt = this.now();
        pausedJobs += 1;
      }
    }
    this.#audit(actorId, "employer.suspended", "employer", e.id, { reason: why, pausedJobs });
    return { ...this.#employerView(e, actorId, true), pausedJobs };
  }

  unsuspendEmployer({ employerId, actorId, isOps = false, reason = null } = {}) {
    this.killSwitch.assertEnabled("verification");
    const e = this.#employer(employerId);
    this.#actor(actorId);
    if (!isOps) fail("FORBIDDEN", "only ops can unsuspend an employer");
    if (this.#memberRole(e, actorId)) fail("FORBIDDEN", "nobody can unsuspend their own employer");
    if (e.verificationStatus !== "suspended") fail("INVALID_STATE", "employer is not suspended");
    // Back to verified only if a still-current verification exists;
    // otherwise the employer must go through verification again.
    const stillCurrent = e.verificationExpiresAt !== null
      && Date.parse(e.verificationExpiresAt) > Date.parse(this.now());
    e.verificationStatus = stillCurrent ? "verified" : "unverified";
    e.suspendedAt = null;
    e.suspensionReason = null;
    e.updatedAt = this.now();
    this.#audit(actorId, "employer.unsuspended", "employer", e.id,
      { reason: optString(reason, "reason", { max: 500 }), verificationStatus: e.verificationStatus });
    return this.#employerView(e, actorId, true);
  }

  // ---------- jobs ----------
  #validateJobFields(input, base = {}) {
    assertRemoteOnly(input, { workMode: input.workMode });
    this.#assertNoSensitive(input);
    const pick = (k) => (input[k] !== undefined ? input[k] : base[k]);
    const salaryMin = pick("salaryMinMinor");
    const salaryMax = pick("salaryMaxMinor");
    const hasSalary = salaryMin !== undefined && salaryMin !== null;
    if (hasSalary !== (salaryMax !== undefined && salaryMax !== null)) {
      fail("VALIDATION", "salaryMinMinor and salaryMaxMinor must be given together, or neither");
    }
    let salary = { salaryMinMinor: null, salaryMaxMinor: null, salaryCurrency: null, salaryPeriod: null };
    if (hasSalary) {
      salary = {
        salaryMinMinor: minorUnits(salaryMin, "salaryMinMinor"),
        salaryMaxMinor: minorUnits(salaryMax, "salaryMaxMinor"),
        salaryCurrency: validateCurrency(pick("salaryCurrency")),
        salaryPeriod: validateEnum(pick("salaryPeriod"), SALARY_PERIODS, "salaryPeriod"),
      };
      if (salary.salaryMaxMinor < salary.salaryMinMinor) {
        fail("VALIDATION", "salaryMaxMinor must be >= salaryMinMinor");
      }
    } else if (pick("salaryCurrency") || pick("salaryPeriod")) {
      fail("VALIDATION", "salaryCurrency/salaryPeriod require a salary range");
    }
    const questions = pick("screeningQuestions") ?? [];
    if (!Array.isArray(questions) || questions.length > this.limits.maxScreeningQuestions) {
      fail("VALIDATION", `screeningQuestions allows at most ${this.limits.maxScreeningQuestions} questions`);
    }
    const deadline = isoDate(pick("applicationDeadline"), "applicationDeadline", { required: true });
    return {
      title: reqString(pick("title"), "title", { min: 5, max: 120 }),
      description: reqString(pick("description"), "description", { min: 50, max: 10000 }),
      category: validateCategory(pick("category")),
      employmentType: validateEnum(pick("employmentType"), EMPLOYMENT_TYPES, "employmentType"),
      experienceLevel: validateEnum(pick("experienceLevel") ?? "mid", EXPERIENCE_LEVELS, "experienceLevel"),
      workMode: "remote",
      skills: slugList(pick("skills"), "skills"),
      languages: languageList(pick("languages")),
      eligibleCountries: countryList(pick("eligibleCountries")),
      timezoneOverlapHours: intInRange(pick("timezoneOverlapHours"), "timezoneOverlapHours",
        { min: 0, max: 24, fallback: null }),
      ...salary,
      openings: intInRange(pick("openings") ?? 1, "openings", { required: true, min: 1, max: 1000 }),
      screeningQuestions: questions.map((q, i) =>
        reqString(q, `screeningQuestions[${i}]`, { min: 5, max: 300 })),
      applicationDeadline: deadline,
    };
  }
  #assertSkillsPresent(fields) {
    if (fields.skills.length < 1) fail("VALIDATION", "at least one skill is required");
  }

  createJob(input = {}) {
    this.killSwitch.assertEnabled("jobPosting");
    const employer = this.#employer(input.employerId);
    this.#assertMember(employer, input.actorId, ["owner", "admin", "recruiter"], "post jobs");
    if (employer.verificationStatus === "suspended") {
      fail("EMPLOYER_SUSPENDED", "suspended employers cannot create jobs");
    }
    const active = [...this.jobs.values()]
      .filter((j) => j.employerId === employer.id && ["draft", "published", "paused"].includes(j.status)).length;
    if (active >= this.limits.maxActiveJobsPerEmployer) {
      fail("LIMIT_EXCEEDED", `employer already has ${active} active jobs (max ${this.limits.maxActiveJobsPerEmployer})`);
    }
    const fields = this.#validateJobFields(input);
    this.#assertSkillsPresent(fields);
    // Drafts may be prepared before verification; publishing is the gate.
    const job = {
      id: this.idGen("job"),
      employerId: employer.id,
      createdBy: input.actorId,
      ...fields,
      status: "draft",
      publishedAt: null,
      closedReason: null,
      createdAt: this.now(),
      updatedAt: this.now(),
    };
    this.jobs.set(job.id, job);
    this.#audit(input.actorId, "job.created", "job", job.id, { employerId: employer.id });
    return this.#jobView(job, { includeApplicationCount: true });
  }

  updateJob({ jobId, actorId, ...patch } = {}) {
    this.killSwitch.assertEnabled("jobPosting");
    const job = this.#job(jobId);
    const employer = this.#employer(job.employerId);
    this.#assertMember(employer, actorId, ["owner", "admin", "recruiter"], "edit jobs");
    if (!["draft", "paused"].includes(job.status)) {
      fail("INVALID_STATE", `job in status ${job.status} cannot be edited; pause it first`);
    }
    const fields = this.#validateJobFields(patch, job);
    this.#assertSkillsPresent(fields);
    // Screening questions cannot change under existing applications: the
    // answers on file must keep meaning what they meant when written.
    const hasApplications = [...this.applications.values()].some((a) => a.jobId === job.id);
    if (hasApplications
        && JSON.stringify(fields.screeningQuestions) !== JSON.stringify(job.screeningQuestions)) {
      fail("INVALID_STATE", "screeningQuestions cannot change after applications exist");
    }
    Object.assign(job, fields, { updatedAt: this.now() });
    this.#audit(actorId, "job.updated", "job", job.id, {});
    return this.#jobView(job, { includeApplicationCount: true });
  }

  publishJob({ jobId, actorId } = {}) {
    this.killSwitch.assertEnabled("jobPosting");
    const job = this.#job(jobId);
    const employer = this.#employer(job.employerId);
    this.#assertMember(employer, actorId, ["owner", "admin", "recruiter"], "publish jobs");
    if (!["draft", "paused"].includes(job.status)) {
      fail("INVALID_STATE", `job in status ${job.status} cannot be published`);
    }
    this.#assertPublishable(employer);
    if (Date.parse(job.applicationDeadline) <= Date.parse(this.now())) {
      fail("VALIDATION", "applicationDeadline must be in the future to publish");
    }
    job.status = "published";
    job.publishedAt = this.now();
    job.closedReason = null;
    job.updatedAt = this.now();
    this.#audit(actorId, "job.published", "job", job.id, { employerId: employer.id });
    return this.#jobView(job, { includeApplicationCount: true });
  }

  pauseJob({ jobId, actorId } = {}) {
    this.killSwitch.assertEnabled("module"); // safety exit
    const job = this.#job(jobId);
    const employer = this.#employer(job.employerId);
    this.#assertMember(employer, actorId, ["owner", "admin", "recruiter"], "pause jobs");
    if (job.status !== "published") fail("INVALID_STATE", `job in status ${job.status} cannot be paused`);
    job.status = "paused";
    job.updatedAt = this.now();
    this.#audit(actorId, "job.paused", "job", job.id, {});
    return this.#jobView(job, { includeApplicationCount: true });
  }

  closeJob({ jobId, actorId, isOps = false, reason = null, filled = false } = {}) {
    this.killSwitch.assertEnabled("module"); // safety exit; ops takedown too
    const job = this.#job(jobId);
    const employer = this.#employer(job.employerId);
    this.#actor(actorId);
    const isMember = ["owner", "admin", "recruiter"].includes(this.#memberRole(employer, actorId));
    if (!isMember && !isOps) fail("FORBIDDEN", "actor cannot close this job");
    if (isOps && this.#memberRole(employer, actorId)) fail("FORBIDDEN", "nobody can ops-close their own employer's job");
    if (!["draft", "published", "paused"].includes(job.status)) {
      fail("INVALID_STATE", `job in status ${job.status} cannot be closed`);
    }
    job.status = filled ? "filled" : "closed";
    job.closedReason = optString(reason, "reason", { max: 500 })
      ?? (filled ? "position_filled" : null);
    job.updatedAt = this.now();
    this.#audit(actorId, filled ? "job.filled" : "job.closed", "job", job.id,
      { reason: job.closedReason, byOps: Boolean(isOps && !isMember) });
    return this.#jobView(job, { includeApplicationCount: true });
  }

  archiveJob({ jobId, actorId } = {}) {
    this.killSwitch.assertEnabled("module");
    const job = this.#job(jobId);
    const employer = this.#employer(job.employerId);
    this.#assertMember(employer, actorId, ["owner", "admin"], "archive jobs");
    if (!["closed", "filled", "expired"].includes(job.status)) {
      fail("INVALID_STATE", `job in status ${job.status} cannot be archived`);
    }
    job.status = "archived";
    job.updatedAt = this.now();
    this.#audit(actorId, "job.archived", "job", job.id, {});
    return this.#jobView(job, { includeApplicationCount: true });
  }

  /** Explicit sweep, never a silent timer: published/paused jobs past their
   *  application deadline become `expired` (no new applications). Existing
   *  applications stay live — the deadline ends applying, not hiring. */
  expireJobs({ actorId, isOps = false } = {}) {
    this.killSwitch.assertEnabled("module");
    this.#actor(actorId);
    if (!isOps) fail("FORBIDDEN", "only ops can run the expiry sweep");
    const expired = [];
    for (const job of this.jobs.values()) {
      if (["published", "paused"].includes(job.status)
          && Date.parse(job.applicationDeadline) <= Date.parse(this.now())) {
        job.status = "expired";
        job.updatedAt = this.now();
        expired.push(job.id);
        this.#audit(actorId, "job.expired", "job", job.id, {});
      }
    }
    return { expiredJobIds: expired, count: expired.length };
  }

  getJob({ jobId, actorId = null, isOps = false } = {}) {
    const job = this.#job(jobId);
    const employer = this.#employer(job.employerId);
    const isMember = actorId ? Boolean(this.#memberRole(employer, actorId)) : false;
    if (job.status === "draft" && !isMember && !isOps) fail("NOT_FOUND", `job not found: ${jobId}`);
    return this.#jobView(job, { includeApplicationCount: isMember || isOps });
  }

  /** Public board: published, deadline not passed, employer currently
   *  verified and not suspended. No fake or seeded listings — empty is empty. */
  listJobs({
    category = null, employmentType = null, experienceLevel = null,
    skill = null, language = null, country = null, currency = null,
    minSalaryMinor = null, query = null, limit = 50, offset = 0,
  } = {}) {
    const lim = intInRange(limit, "limit", { required: true, min: 1, max: 200 });
    const off = intInRange(offset, "offset", { required: true, min: 0, max: 1_000_000 });
    const cat = category ? validateCategory(category) : null;
    const type = employmentType ? validateEnum(employmentType, EMPLOYMENT_TYPES, "employmentType") : null;
    const level = experienceLevel ? validateEnum(experienceLevel, EXPERIENCE_LEVELS, "experienceLevel") : null;
    const cur = currency ? validateCurrency(currency) : null;
    const minSal = minSalaryMinor === null ? null : minorUnits(minSalaryMinor, "minSalaryMinor", { min: 0 });
    const skillSlug = skill ? slugList([skill], "skill")[0] : null;
    const lang = language ? languageList([language])[0] : null;
    const ctry = country ? countryList([country], "country")[0] : null;
    const q = query ? String(query).trim().toLowerCase() : null;
    const rows = [...this.jobs.values()]
      .filter((j) => j.status === "published"
        && Date.parse(j.applicationDeadline) > Date.parse(this.now())
        && this.#isVerificationCurrent(this.#employer(j.employerId)))
      .filter((j) => !cat || j.category === cat)
      .filter((j) => !type || j.employmentType === type)
      .filter((j) => !level || j.experienceLevel === level)
      .filter((j) => !skillSlug || j.skills.includes(skillSlug))
      .filter((j) => !lang || j.languages.includes(lang))
      .filter((j) => !ctry || j.eligibleCountries.length === 0 || j.eligibleCountries.includes(ctry))
      .filter((j) => !cur || j.salaryCurrency === cur)
      .filter((j) => minSal === null || (j.salaryMaxMinor !== null && j.salaryMaxMinor >= minSal))
      .filter((j) => !q || `${j.title} ${j.description} ${j.skills.join(" ")}`.toLowerCase().includes(q))
      .sort((a, b) => b.publishedAt.localeCompare(a.publishedAt) || a.id.localeCompare(b.id));
    return { total: rows.length, jobs: rows.slice(off, off + lim).map((j) => this.#jobView(j)) };
  }

  listEmployerJobs({ employerId, actorId, status = null } = {}) {
    const employer = this.#employer(employerId);
    this.#assertMember(employer, actorId, EMPLOYER_MEMBER_ROLES, "view employer jobs");
    const st = status ? validateEnum(status, JOB_STATUSES, "status") : null;
    const rows = [...this.jobs.values()]
      .filter((j) => j.employerId === employerId && (!st || j.status === st))
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    return rows.map((j) => this.#jobView(j, { includeApplicationCount: true }));
  }

  // ---------- saved jobs ----------
  saveJob({ jobId, actorId } = {}) {
    this.killSwitch.assertEnabled("applications");
    this.#actor(actorId);
    const job = this.#job(jobId);
    if (job.status !== "published") fail("INVALID_STATE", "only published jobs can be saved");
    const key = `${actorId}:${jobId}`;
    if (!this.savedJobs.has(key)) {
      this.savedJobs.set(key, { userId: actorId, jobId, savedAt: this.now() });
    }
    return { ...this.savedJobs.get(key) };
  }
  unsaveJob({ jobId, actorId } = {}) {
    this.killSwitch.assertEnabled("module"); // safety exit
    this.#actor(actorId);
    return { removed: this.savedJobs.delete(`${actorId}:${jobId}`) };
  }
  listSavedJobs({ actorId } = {}) {
    this.#actor(actorId);
    return [...this.savedJobs.values()]
      .filter((s) => s.userId === actorId)
      .sort((a, b) => b.savedAt.localeCompare(a.savedAt))
      .map((s) => ({ ...s, job: this.jobs.has(s.jobId) ? this.#jobView(this.jobs.get(s.jobId)) : null }));
  }

  // ---------- applications ----------
  applyToJob(input = {}) {
    this.killSwitch.assertEnabled("applications");
    this.#assertNoSensitive(input);
    const applicantId = reqString(input.applicantId, "applicantId", { max: 128 });
    const job = this.#job(input.jobId);
    const employer = this.#employer(job.employerId);
    if (this.#memberRole(employer, applicantId)) {
      fail("FORBIDDEN", "employer members cannot apply to their own employer's jobs");
    }
    if (job.status !== "published") fail("INVALID_STATE", `job in status ${job.status} does not accept applications`);
    this.#assertPublishable(employer);
    if (Date.parse(job.applicationDeadline) <= Date.parse(this.now())) {
      fail("DEADLINE_PASSED", "the application deadline has passed");
    }
    const mine = [...this.applications.values()]
      .filter((a) => a.jobId === job.id && a.applicantId === applicantId);
    if (mine.some((a) => !APPLICATION_TERMINAL.includes(a.status))) {
      fail("DUPLICATE_APPLICATION", "applicant already has a live application for this job");
    }
    if (mine.some((a) => a.status === "rejected" || a.status === "hired")) {
      fail("DUPLICATE_APPLICATION", "applicant was already decided on for this job and cannot re-apply");
    }
    const total = [...this.applications.values()].filter((a) => a.jobId === job.id).length;
    if (total >= this.limits.maxApplicationsPerJob) fail("LIMIT_EXCEEDED", "application limit for this job reached");
    const answers = input.answers ?? [];
    if (!Array.isArray(answers) || answers.length !== job.screeningQuestions.length) {
      fail("VALIDATION", `answers must contain exactly ${job.screeningQuestions.length} entries, one per screening question`);
    }
    const hasResumeRef = input.resumeRef !== undefined && input.resumeRef !== null;
    const hasResumeUrl = input.resumeUrl !== undefined && input.resumeUrl !== null;
    if (hasResumeRef === hasResumeUrl) {
      fail("VALIDATION", "provide exactly one of resumeRef (uploaded file) or resumeUrl (https link)");
    }
    let expectedSalaryMinor = null;
    let expectedSalaryCurrency = null;
    if (input.expectedSalaryMinor !== undefined && input.expectedSalaryMinor !== null) {
      expectedSalaryMinor = minorUnits(input.expectedSalaryMinor, "expectedSalaryMinor");
      expectedSalaryCurrency = validateCurrency(input.expectedSalaryCurrency ?? job.salaryCurrency);
    }
    const application = {
      id: this.idGen("application"),
      jobId: job.id,
      employerId: employer.id,
      applicantId,
      coverLetter: reqString(input.coverLetter, "coverLetter", { min: 20, max: 5000 }),
      resumeRef: hasResumeRef ? fileRef(input.resumeRef, "resumeRef") : null,
      resumeUrl: hasResumeUrl ? httpsUrl(input.resumeUrl, "resumeUrl") : null,
      portfolioUrl: input.portfolioUrl ? httpsUrl(input.portfolioUrl, "portfolioUrl") : null,
      answers: answers.map((a, i) => reqString(a, `answers[${i}]`, { min: 1, max: 2000 })),
      expectedSalaryMinor,
      expectedSalaryCurrency,
      status: "submitted",
      rejectionReason: null,
      rejectionNote: null,
      internalNotes: [],
      history: [{ status: "submitted", at: this.now(), by: applicantId }],
      createdAt: this.now(),
      updatedAt: this.now(),
    };
    this.applications.set(application.id, application);
    this.#audit(applicantId, "application.submitted", "application", application.id, { jobId: job.id });
    return this.#applicationView(application, "applicant");
  }

  #applicationViewer(application, actorId, isOps) {
    this.#actor(actorId);
    if (application.applicantId === actorId) return "applicant";
    const employer = this.#employer(application.employerId);
    const role = this.#memberRole(employer, actorId);
    if (["owner", "admin", "recruiter"].includes(role)) return "employer";
    if (isOps && !role) return "ops";
    fail("FORBIDDEN", "actor cannot view this application");
  }

  getApplication({ applicationId, actorId, isOps = false } = {}) {
    const a = this.#application(applicationId);
    return this.#applicationView(a, this.#applicationViewer(a, actorId, isOps));
  }

  listMyApplications({ applicantId, status = null } = {}) {
    this.#actor(applicantId);
    const st = status ? validateEnum(status, APPLICATION_STATUSES, "status") : null;
    return [...this.applications.values()]
      .filter((a) => a.applicantId === applicantId && (!st || a.status === st))
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      .map((a) => ({
        ...this.#applicationView(a, "applicant"),
        job: this.jobs.has(a.jobId)
          ? { id: a.jobId, title: this.jobs.get(a.jobId).title, status: this.jobs.get(a.jobId).status }
          : null,
      }));
  }

  listJobApplications({ jobId, actorId, isOps = false, status = null } = {}) {
    const job = this.#job(jobId);
    const employer = this.#employer(job.employerId);
    this.#actor(actorId);
    const role = this.#memberRole(employer, actorId);
    if (!["owner", "admin", "recruiter"].includes(role) && !(isOps && !role)) {
      fail("FORBIDDEN", "only the employer's owner/admin/recruiter (or ops) can list applications");
    }
    const st = status ? validateEnum(status, APPLICATION_STATUSES, "status") : null;
    return [...this.applications.values()]
      .filter((a) => a.jobId === jobId && (!st || a.status === st))
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
      .map((a) => this.#applicationView(a, isOps && !role ? "ops" : "employer"));
  }

  /** Employer moves an application along the pipeline. Rejection needs a
   *  reason from the fixed list — applicants are never silently dropped. */
  transitionApplication({ applicationId, actorId, to, rejectionReason = null, rejectionNote = null } = {}) {
    this.killSwitch.assertEnabled("applications");
    const a = this.#application(applicationId);
    const employer = this.#employer(a.employerId);
    this.#assertMember(employer, actorId, ["owner", "admin", "recruiter"], "review applications");
    const target = validateEnum(to, APPLICATION_STATUSES, "to");
    if (target === "withdrawn") fail("VALIDATION", "only the applicant can withdraw an application");
    if (!PIPELINE[a.status].includes(target)) {
      fail("INVALID_STATE", `application in status ${a.status} cannot become ${target}`);
    }
    if (target === "rejected") {
      a.rejectionReason = validateEnum(rejectionReason, REJECTION_REASONS, "rejectionReason");
      a.rejectionNote = optString(rejectionNote, "rejectionNote", { max: 1000 });
    }
    if (target === "hired") {
      const job = this.#job(a.jobId);
      const hired = [...this.applications.values()]
        .filter((x) => x.jobId === job.id && x.status === "hired").length;
      if (hired >= job.openings) {
        fail("LIMIT_EXCEEDED", `all ${job.openings} opening(s) are already filled by hired applicants`);
      }
    }
    a.status = target;
    a.updatedAt = this.now();
    a.history.push({ status: target, at: this.now(), by: actorId });
    this.#audit(actorId, `application.${target}`, "application", a.id,
      { jobId: a.jobId, rejectionReason: a.rejectionReason });
    return this.#applicationView(a, "employer");
  }

  withdrawApplication({ applicationId, actorId } = {}) {
    this.killSwitch.assertEnabled("module"); // safety exit
    const a = this.#application(applicationId);
    this.#actor(actorId);
    if (a.applicantId !== actorId) fail("FORBIDDEN", "only the applicant can withdraw this application");
    if (APPLICATION_TERMINAL.includes(a.status)) {
      fail("INVALID_STATE", `application in status ${a.status} cannot be withdrawn`);
    }
    a.status = "withdrawn";
    a.updatedAt = this.now();
    a.history.push({ status: "withdrawn", at: this.now(), by: actorId });
    this.#audit(actorId, "application.withdrawn", "application", a.id, { jobId: a.jobId });
    return this.#applicationView(a, "applicant");
  }

  addApplicationNote({ applicationId, actorId, note } = {}) {
    this.killSwitch.assertEnabled("applications");
    const a = this.#application(applicationId);
    const employer = this.#employer(a.employerId);
    this.#assertMember(employer, actorId, ["owner", "admin", "recruiter"], "note on applications");
    if (a.internalNotes.length >= this.limits.maxNotesPerApplication) {
      fail("LIMIT_EXCEEDED", "note limit for this application reached");
    }
    a.internalNotes.push({
      id: this.idGen("note"), authorId: actorId,
      note: reqString(note, "note", { min: 1, max: 2000 }), at: this.now(),
    });
    a.updatedAt = this.now();
    this.#audit(actorId, "application.note_added", "application", a.id, { jobId: a.jobId });
    return this.#applicationView(a, "employer");
  }

  // ---------- reports (scam / abuse) ----------
  reportTarget({ reporterId, targetType, targetId, reason, detail } = {}) {
    this.killSwitch.assertEnabled("reports");
    const reporter = reqString(reporterId, "reporterId", { max: 128 });
    const type = validateEnum(targetType, ["job", "employer"], "targetType");
    const target = type === "job" ? this.#job(targetId) : this.#employer(targetId);
    const employerId = type === "job" ? target.employerId : target.id;
    if (this.#memberRole(this.#employer(employerId), reporter)) {
      fail("FORBIDDEN", "employer members cannot report their own employer/jobs");
    }
    const duplicate = [...this.reports.values()].some((r) =>
      r.reporterId === reporter && r.targetType === type && r.targetId === targetId
      && ["open", "under_review"].includes(r.status));
    if (duplicate) fail("DUPLICATE_REPORT", "reporter already has an open report on this target");
    const report = {
      id: this.idGen("report"),
      reporterId: reporter,
      targetType: type,
      targetId,
      employerId,
      reason: validateEnum(reason, REPORT_REASONS, "reason"),
      detail: reqString(detail, "detail", { min: 10, max: 2000 }),
      status: "open",
      resolution: null,
      reviewedBy: null,
      createdAt: this.now(),
      updatedAt: this.now(),
    };
    this.reports.set(report.id, report);
    this.#audit(reporter, "report.created", "report", report.id, { targetType: type, targetId });
    return clone(report);
  }

  listReports({ actorId, isOps = false, status = null } = {}) {
    this.#actor(actorId);
    if (!isOps) fail("FORBIDDEN", "reports are ops-only");
    const st = status ? validateEnum(status, REPORT_STATUSES, "status") : null;
    return [...this.reports.values()]
      .filter((r) => !st || r.status === st)
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
      .map((r) => clone(r));
  }

  /** Ops review. `action: "close_job"` closes a reported job,
   *  `action: "suspend_employer"` suspends the employer (pausing its jobs);
   *  both are recorded on the report and in audit. */
  reviewReport({ reportId, actorId, isOps = false, decision, action = null, resolution = null } = {}) {
    this.killSwitch.assertEnabled("module"); // takedowns are never sub-flag gated
    const r = this.#report(reportId);
    this.#actor(actorId);
    if (!isOps) fail("FORBIDDEN", "only ops can review reports");
    if (this.#memberRole(this.#employer(r.employerId), actorId)) {
      fail("FORBIDDEN", "nobody can review a report about their own employer");
    }
    if (!["open", "under_review"].includes(r.status)) {
      fail("INVALID_STATE", `report in status ${r.status} cannot be reviewed`);
    }
    const d = validateEnum(decision, ["start_review", "resolve", "dismiss"], "decision");
    if (d === "start_review") {
      r.status = "under_review";
    } else {
      const act = action ? validateEnum(action, ["none", "close_job", "suspend_employer"], "action") : "none";
      if (d === "dismiss" && act !== "none") fail("VALIDATION", "a dismissed report cannot take an action");
      if (act === "close_job") {
        if (r.targetType !== "job") fail("VALIDATION", "close_job action requires a job report");
        const job = this.#job(r.targetId);
        if (["draft", "published", "paused"].includes(job.status)) {
          job.status = "closed";
          job.closedReason = `report:${r.reason}`;
          job.updatedAt = this.now();
        }
      }
      if (act === "suspend_employer") {
        const e = this.#employer(r.employerId);
        if (e.verificationStatus !== "suspended") {
          e.verificationStatus = "suspended";
          e.suspendedAt = this.now();
          e.suspensionReason = `report:${r.reason}`;
          e.updatedAt = this.now();
          for (const j of this.jobs.values()) {
            if (j.employerId === e.id && j.status === "published") {
              j.status = "paused";
              j.updatedAt = this.now();
            }
          }
        }
      }
      r.status = d === "resolve" ? "resolved" : "dismissed";
      r.resolution = optString(resolution, "resolution", { max: 1000 });
      r.action = act;
    }
    r.reviewedBy = actorId;
    r.updatedAt = this.now();
    this.#audit(actorId, `report.${r.status}`, "report", r.id,
      { targetType: r.targetType, targetId: r.targetId, action: r.action ?? null });
    return clone(r);
  }

  // ---------- summaries (recorded rows only) ----------
  summaryForEmployer({ employerId, actorId } = {}) {
    const employer = this.#employer(employerId);
    this.#assertMember(employer, actorId, ["owner", "admin", "recruiter"], "view employer summary");
    const jobs = [...this.jobs.values()].filter((j) => j.employerId === employerId);
    const apps = [...this.applications.values()].filter((a) => a.employerId === employerId);
    const countBy = (rows, key) => rows.reduce((acc, r) => {
      acc[r[key]] = (acc[r[key]] ?? 0) + 1; return acc;
    }, {});
    return {
      employerId,
      verified: this.#isVerificationCurrent(employer),
      verificationStatus: employer.verificationStatus,
      jobsByStatus: countBy(jobs, "status"),
      applicationsByStatus: countBy(apps, "status"),
      totalJobs: jobs.length,
      totalApplications: apps.length,
      source: "recorded_rows_only",
    };
  }
  summaryForApplicant({ applicantId } = {}) {
    this.#actor(applicantId);
    const apps = [...this.applications.values()].filter((a) => a.applicantId === applicantId);
    const byStatus = apps.reduce((acc, a) => {
      acc[a.status] = (acc[a.status] ?? 0) + 1; return acc;
    }, {});
    return {
      applicantId,
      applicationsByStatus: byStatus,
      totalApplications: apps.length,
      savedJobs: [...this.savedJobs.values()].filter((s) => s.userId === applicantId).length,
      source: "recorded_rows_only",
    };
  }
}
