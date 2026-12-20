/**
 * HTTP route table for the jobs module (Wave 12 Dev3).
 *
 * Actor identity comes only from the verified session
 * (ctx.accountId); body fields naming a user (ownerId, actorId,
 * applicantId, reporterId, isOps, …) are never read — handlers
 * allowlist what they forward. (Employer member management is the
 * exception that proves the rule: userId/newOwnerId there name the
 * *target* member, and the service checks the actor's own role.)
 * On-site fields and sensitive document numbers are forwarded on
 * purpose so the service rejects them (REMOTE_ONLY /
 * SENSITIVE_DATA) instead of the route silently dropping them.
 *
 * Permissions: the public board/employer list/detail use the
 * service's public views (published+verified+in-deadline jobs only;
 * no contact email, members, evidence or application data). Job
 * detail is "authenticated" so employer members can see drafts —
 * the service hides drafts from everyone else with NOT_FOUND.
 * Personal/member flows are "authenticated"; the service re-checks
 * employer membership roles and application privacy on every call.
 * Ops powers are platform.content.moderate (employer verification
 * review, suspend/unsuspend, report review, expiry sweep) and
 * platform.audit.read, re-derived per request via the injected
 * can(accountId, code), default deny. Nobody — ops included — can
 * verify/suspend/review their own employer; the service enforces
 * that even when isOps is true. NOT exposed: kill-switch toggles,
 * other applicants' applications.
 */
import { JobsError } from "./errors.js";

const STATUS_BY_CODE = {
  VALIDATION: 400, REMOTE_ONLY: 400, SENSITIVE_DATA: 400,
  INVALID_CATEGORY: 400, REASON_REQUIRED: 400, UNKNOWN_FLAG: 400,
  ACTOR_REQUIRED: 401,
  FORBIDDEN: 403, EMPLOYER_NOT_VERIFIED: 403, EMPLOYER_SUSPENDED: 403,
  VERIFICATION_EXPIRED: 403,
  NOT_FOUND: 404,
  SLUG_TAKEN: 409, ALREADY_MEMBER: 409, DUPLICATE_APPLICATION: 409,
  DUPLICATE_REPORT: 409, INVALID_STATE: 409,
  LIMIT_EXCEEDED: 422, DEADLINE_PASSED: 422,
  MODULE_DISABLED: 503,
};

const BN_BY_STATUS = {
  400: "তথ্য ঠিকভাবে দেওয়া হয়নি",
  401: "প্রথমে লগইন করতে হবে",
  403: "এই কাজের অনুমতি আপনার নেই",
  404: "খুঁজে পাওয়া যায়নি",
  409: "একই তথ্য আগেই আছে বা অবস্থা বদলে গেছে",
  422: "বর্তমান অবস্থায় এই কাজ করা যাবে না",
  503: "এই সেবা সাময়িকভাবে বন্ধ আছে",
};

export function jobsHttpError(err) {
  if (err instanceof JobsError) {
    const status = STATUS_BY_CODE[err.code] ?? 400;
    const out = new Error(err.message);
    out.status = status;
    out.code = err.code;
    out.messageBn = BN_BY_STATUS[status] ?? BN_BY_STATUS[400];
    if (err.details !== undefined) out.details = err.details;
    return out;
  }
  return err;
}

const pick = (obj, keys) => {
  const out = {};
  for (const k of keys) if (obj && obj[k] !== undefined) out[k] = obj[k];
  return out;
};
const intOrUndefined = (v) => {
  if (v === undefined) return undefined;
  const n = Number(v);
  return Number.isFinite(n) ? Math.trunc(n) : undefined;
};

// Forwarded so the service rejects them loudly (see header).
const FORBIDDEN_FIELDS = [
  "officeAddress", "workAddress", "postalAddress", "address",
  "location", "onSite", "inPerson", "hybrid", "relocationRequired",
  "travelRequired", "siteVisit", "meetInPerson", "physicalPresence",
  "workMode",
  "nid", "nationalId", "passportNumber", "tradeLicenseNumber",
  "taxId", "bankAccount", "password", "otp",
];
const EMPLOYER_FIELDS = [
  "name", "slug", "websiteUrl", "description", "industry",
  "country", "contactEmail", ...FORBIDDEN_FIELDS,
];
const EMPLOYER_PATCH_FIELDS = [
  "name", "websiteUrl", "description", "industry", "contactEmail",
  ...FORBIDDEN_FIELDS,
];
const JOB_FIELDS = [
  "title", "description", "category", "employmentType",
  "experienceLevel", "skills", "languages", "eligibleCountries",
  "timezoneOverlapHours", "salaryMinMinor", "salaryMaxMinor",
  "salaryCurrency", "salaryPeriod", "openings", "screeningQuestions",
  "applicationDeadline", ...FORBIDDEN_FIELDS,
];
const APPLICATION_FIELDS = [
  "coverLetter", "resumeRef", "resumeUrl", "portfolioUrl", "answers",
  "expectedSalaryMinor", "expectedSalaryCurrency", ...FORBIDDEN_FIELDS,
];

const MODERATE = "platform.content.moderate";
const AUDIT_READ = "platform.audit.read";

export function createJobsRoutes(svc, { can = () => false } = {}) {
  const wrap = (status, fn) => async (ctx) => {
    try {
      return { status, body: await fn(ctx) };
    } catch (err) {
      throw jobsHttpError(err);
    }
  };
  const actor = (ctx) => ctx.accountId;
  const ops = (ctx, code = MODERATE) =>
    Boolean(ctx.accountId) && can(ctx.accountId, code) === true;

  return [
    // ---- public board + employers (service public views) ----
    { method: "GET", path: "/api/v1/jobs/board", permission: "public",
      handler: wrap(200, (ctx) => svc.listJobs({
        category: ctx.query?.category ?? null,
        employmentType: ctx.query?.employmentType ?? null,
        experienceLevel: ctx.query?.experienceLevel ?? null,
        skill: ctx.query?.skill ?? null,
        language: ctx.query?.language ?? null,
        country: ctx.query?.country ?? null,
        currency: ctx.query?.currency ?? null,
        minSalaryMinor: intOrUndefined(ctx.query?.minSalaryMinor) ?? null,
        query: ctx.query?.q ?? null,
        limit: intOrUndefined(ctx.query?.limit) ?? 50,
        offset: intOrUndefined(ctx.query?.offset) ?? 0,
      })) },
    { method: "GET", path: "/api/v1/jobs/employers", permission: "public",
      handler: wrap(200, (ctx) => svc.listEmployers({
        verifiedOnly: ctx.query?.verifiedOnly === "true",
        query: ctx.query?.q ?? null,
        limit: intOrUndefined(ctx.query?.limit) ?? 50,
        offset: intOrUndefined(ctx.query?.offset) ?? 0,
      })) },
    { method: "GET", path: "/api/v1/jobs/employers/:id", permission: "public",
      handler: wrap(200, (ctx) => svc.getEmployer({ employerId: ctx.params.id })) },

    // ---- employers (members) ----
    { method: "POST", path: "/api/v1/jobs/employers", permission: "authenticated",
      handler: wrap(201, (ctx) => svc.registerEmployer({
        ...pick(ctx.body, EMPLOYER_FIELDS), ownerId: actor(ctx),
      })) },
    { method: "GET", path: "/api/v1/jobs/employers/:id/manage", permission: "authenticated",
      handler: wrap(200, (ctx) => {
        const view = svc.getEmployer({
          employerId: ctx.params.id, actorId: actor(ctx), isOps: ops(ctx),
        });
        if (!("yourRole" in view)) {
          const err = new JobsError("FORBIDDEN", "only employer members or ops can view this");
          err.status = 403;
          throw err;
        }
        return view;
      }) },
    { method: "PATCH", path: "/api/v1/jobs/employers/:id", permission: "authenticated",
      handler: wrap(200, (ctx) => svc.updateEmployer({
        ...pick(ctx.body, EMPLOYER_PATCH_FIELDS),
        employerId: ctx.params.id, actorId: actor(ctx),
      })) },
    { method: "POST", path: "/api/v1/jobs/employers/:id/members", permission: "authenticated",
      handler: wrap(201, (ctx) => svc.addEmployerMember({
        employerId: ctx.params.id, actorId: actor(ctx),
        ...pick(ctx.body, ["userId", "role"]),
      })) },
    { method: "DELETE", path: "/api/v1/jobs/employers/:id/members/:userId",
      permission: "authenticated",
      handler: wrap(200, (ctx) => svc.removeEmployerMember({
        employerId: ctx.params.id, actorId: actor(ctx), userId: ctx.params.userId,
      })) },
    { method: "POST", path: "/api/v1/jobs/employers/:id/transfer-ownership",
      permission: "authenticated",
      handler: wrap(200, (ctx) => svc.transferOwnership({
        employerId: ctx.params.id, actorId: actor(ctx),
        ...pick(ctx.body, ["newOwnerId"]),
      })) },
    { method: "POST", path: "/api/v1/jobs/employers/:id/verification",
      permission: "authenticated",
      handler: wrap(200, (ctx) => svc.submitVerification({
        ...pick(ctx.body, FORBIDDEN_FIELDS),
        employerId: ctx.params.id, actorId: actor(ctx),
        ...pick(ctx.body, ["evidenceRefs", "note"]),
      })) },
    { method: "GET", path: "/api/v1/jobs/employers/:id/jobs", permission: "authenticated",
      handler: wrap(200, (ctx) => ({
        jobs: svc.listEmployerJobs({
          employerId: ctx.params.id, actorId: actor(ctx),
          status: ctx.query?.status ?? null,
        }),
      })) },
    { method: "GET", path: "/api/v1/jobs/employers/:id/summary", permission: "authenticated",
      handler: wrap(200, (ctx) => svc.summaryForEmployer({
        employerId: ctx.params.id, actorId: actor(ctx),
      })) },

    // ---- jobs ----
    { method: "POST", path: "/api/v1/jobs/jobs", permission: "authenticated",
      handler: wrap(201, (ctx) => svc.createJob({
        ...pick(ctx.body, JOB_FIELDS),
        employerId: ctx.body?.employerId, actorId: actor(ctx),
      })) },
    { method: "GET", path: "/api/v1/jobs/jobs/:id", permission: "authenticated",
      handler: wrap(200, (ctx) => svc.getJob({
        jobId: ctx.params.id, actorId: actor(ctx), isOps: ops(ctx),
      })) },
    { method: "PATCH", path: "/api/v1/jobs/jobs/:id", permission: "authenticated",
      handler: wrap(200, (ctx) => svc.updateJob({
        ...pick(ctx.body, JOB_FIELDS),
        jobId: ctx.params.id, actorId: actor(ctx),
      })) },
    { method: "POST", path: "/api/v1/jobs/jobs/:id/publish", permission: "authenticated",
      handler: wrap(200, (ctx) => svc.publishJob({
        jobId: ctx.params.id, actorId: actor(ctx),
      })) },
    { method: "POST", path: "/api/v1/jobs/jobs/:id/pause", permission: "authenticated",
      handler: wrap(200, (ctx) => svc.pauseJob({ jobId: ctx.params.id, actorId: actor(ctx) })) },
    { method: "POST", path: "/api/v1/jobs/jobs/:id/close", permission: "authenticated",
      handler: wrap(200, (ctx) => svc.closeJob({
        jobId: ctx.params.id, actorId: actor(ctx), isOps: ops(ctx),
        ...pick(ctx.body, ["reason", "filled"]),
      })) },
    { method: "POST", path: "/api/v1/jobs/jobs/:id/archive", permission: "authenticated",
      handler: wrap(200, (ctx) => svc.archiveJob({
        jobId: ctx.params.id, actorId: actor(ctx),
      })) },

    // ---- saved jobs + applications ----
    { method: "POST", path: "/api/v1/jobs/jobs/:id/save", permission: "authenticated",
      handler: wrap(200, (ctx) => svc.saveJob({ jobId: ctx.params.id, actorId: actor(ctx) })) },
    { method: "DELETE", path: "/api/v1/jobs/jobs/:id/save", permission: "authenticated",
      handler: wrap(200, (ctx) => svc.unsaveJob({ jobId: ctx.params.id, actorId: actor(ctx) })) },
    { method: "GET", path: "/api/v1/jobs/my-saved-jobs", permission: "authenticated",
      handler: wrap(200, (ctx) => ({ saved: svc.listSavedJobs({ actorId: actor(ctx) }) })) },
    { method: "POST", path: "/api/v1/jobs/jobs/:id/applications", permission: "authenticated",
      handler: wrap(201, (ctx) => svc.applyToJob({
        ...pick(ctx.body, APPLICATION_FIELDS),
        jobId: ctx.params.id, applicantId: actor(ctx),
      })) },
    { method: "GET", path: "/api/v1/jobs/my-applications", permission: "authenticated",
      handler: wrap(200, (ctx) => ({
        applications: svc.listMyApplications({
          applicantId: actor(ctx), status: ctx.query?.status ?? null,
        }),
      })) },
    { method: "GET", path: "/api/v1/jobs/my-summary", permission: "authenticated",
      handler: wrap(200, (ctx) => svc.summaryForApplicant({ applicantId: actor(ctx) })) },
    { method: "GET", path: "/api/v1/jobs/applications/:id", permission: "authenticated",
      handler: wrap(200, (ctx) => svc.getApplication({
        applicationId: ctx.params.id, actorId: actor(ctx), isOps: ops(ctx),
      })) },
    { method: "GET", path: "/api/v1/jobs/jobs/:id/applications", permission: "authenticated",
      handler: wrap(200, (ctx) => ({
        applications: svc.listJobApplications({
          jobId: ctx.params.id, actorId: actor(ctx), isOps: ops(ctx),
          status: ctx.query?.status ?? null,
        }),
      })) },
    { method: "POST", path: "/api/v1/jobs/applications/:id/transition",
      permission: "authenticated",
      handler: wrap(200, (ctx) => svc.transitionApplication({
        applicationId: ctx.params.id, actorId: actor(ctx),
        ...pick(ctx.body, ["to", "rejectionReason", "rejectionNote"]),
      })) },
    { method: "POST", path: "/api/v1/jobs/applications/:id/withdraw", permission: "authenticated",
      handler: wrap(200, (ctx) => svc.withdrawApplication({
        applicationId: ctx.params.id, actorId: actor(ctx),
      })) },
    { method: "POST", path: "/api/v1/jobs/applications/:id/notes", permission: "authenticated",
      handler: wrap(201, (ctx) => svc.addApplicationNote({
        applicationId: ctx.params.id, actorId: actor(ctx),
        ...pick(ctx.body, ["note"]),
      })) },

    // ---- reports (reporter) ----
    { method: "POST", path: "/api/v1/jobs/reports", permission: "authenticated",
      handler: wrap(201, (ctx) => svc.reportTarget({
        ...pick(ctx.body, ["targetType", "targetId", "reason", "detail"]),
        reporterId: actor(ctx),
      })) },

    // ---- ops ----
    { method: "POST", path: "/api/v1/jobs/employers/:id/verification/review",
      permission: MODERATE,
      handler: wrap(200, (ctx) => svc.reviewVerification({
        employerId: ctx.params.id, actorId: actor(ctx), isOps: ops(ctx),
        ...pick(ctx.body, ["decision", "reason"]),
      })) },
    { method: "POST", path: "/api/v1/jobs/employers/:id/suspend", permission: MODERATE,
      handler: wrap(200, (ctx) => svc.suspendEmployer({
        employerId: ctx.params.id, actorId: actor(ctx), isOps: ops(ctx),
        ...pick(ctx.body, ["reason"]),
      })) },
    { method: "POST", path: "/api/v1/jobs/employers/:id/unsuspend", permission: MODERATE,
      handler: wrap(200, (ctx) => svc.unsuspendEmployer({
        employerId: ctx.params.id, actorId: actor(ctx), isOps: ops(ctx),
        ...pick(ctx.body, ["reason"]),
      })) },
    { method: "POST", path: "/api/v1/jobs/admin/expire-jobs", permission: MODERATE,
      handler: wrap(200, (ctx) => svc.expireJobs({
        actorId: actor(ctx), isOps: ops(ctx),
      })) },
    { method: "GET", path: "/api/v1/jobs/admin/reports", permission: MODERATE,
      handler: wrap(200, (ctx) => ({
        reports: svc.listReports({
          actorId: actor(ctx), isOps: ops(ctx), status: ctx.query?.status ?? null,
        }),
      })) },
    { method: "POST", path: "/api/v1/jobs/reports/:id/review", permission: MODERATE,
      handler: wrap(200, (ctx) => svc.reviewReport({
        reportId: ctx.params.id, actorId: actor(ctx), isOps: ops(ctx),
        ...pick(ctx.body, ["decision", "action", "resolution"]),
      })) },
    { method: "GET", path: "/api/v1/jobs/admin/audit", permission: AUDIT_READ,
      handler: wrap(200, (ctx) => ({
        entries: svc.listAudit({
          actorId: actor(ctx), isOps: ops(ctx, AUDIT_READ),
          entityId: typeof ctx.query?.entityId === "string" ? ctx.query.entityId : null,
        }),
      })) },
  ];
}
