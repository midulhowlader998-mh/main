/**
 * jobs core-route OpenAPI schema overrides (12 operations).
 * Split out of the former single openapi-overrides.js in Wave 28
 * (auto-push per-file limit); provenance/honesty rules are in the
 * aggregator header, ../openapi-overrides.js. Merged there with
 * duplicate-key detection — a key naming a route that no longer
 * exists still fails generation loudly (SPEC_DRIFT).
 */
import {
  MAX_SAFE,
  bool,
  dateTime,
  err,
  int,
  isoCoercedField,
  jsonBody,
  languageListField,
  noBody,
  nullableDateTime,
  nullableStr,
  obj,
  ok,
  queryParam,
  rejectedProps,
  slugListField,
  str,
} from "./helpers.js";


// ---- jobs -----------------------------------------------------------------

const jobCategories = [
  "software-development", "web-development", "mobile-app-development",
  "devops-and-cloud", "qa-and-testing", "data-and-ai",
  "cybersecurity-remote", "product-management", "ui-ux-design",
  "graphic-design", "video-and-animation", "writing-and-translation",
  "copywriting", "digital-marketing", "seo-and-content-strategy",
  "social-media-management", "customer-support-remote", "sales-remote",
  "operations-remote", "virtual-assistance",
  "accounting-and-finance-remote", "human-resources-remote",
  "online-tutoring", "course-creation", "ecommerce-remote",
  "legal-documents-remote",
];
const jobsForbidden = {
  ...rejectedProps(
    ["officeAddress", "workAddress", "postalAddress", "address",
     "location", "onSite", "inPerson", "hybrid", "relocationRequired",
     "travelRequired", "siteVisit", "meetInPerson", "physicalPresence"],
    "Remote-only: a value that is neither null nor false is forwarded " +
    "precisely so the service rejects it with 400 REMOTE_ONLY; absent, " +
    "null or false is ignored."),
  workMode: {
    description:
      "Absent or null is ignored; \"remote\"/\"fully-remote\"/" +
      "\"work-from-home\" (String()-coerced, case-insensitive) is " +
      "accepted and stored as \"remote\"; anything else is 400 REMOTE_ONLY.",
  },
  ...rejectedProps(
    ["nid", "nationalId", "passportNumber", "tradeLicenseNumber",
     "taxId", "bankAccount", "password", "otp"],
    "Sensitive document number: any non-null value (false included) " +
    "is forwarded precisely so the service rejects it with 400 " +
    "SENSITIVE_DATA; absent or null is ignored."),
};
// Employer registration forwards the same forbidden fields but the
// service only checks the sensitive ones there — on-site fields are
// silently ignored on this route (the remote-only check runs on job
// postings/applications), and the schema must not claim otherwise.
const jobsEmployerForbidden = {
  ...rejectedProps(
    ["officeAddress", "workAddress", "postalAddress", "address",
     "location", "onSite", "inPerson", "hybrid", "relocationRequired",
     "travelRequired", "siteVisit", "meetInPerson", "physicalPresence",
     "workMode"],
    "Forwarded but NOT checked on employer registration: silently " +
    "ignored here. The remote-only rejection runs on job postings " +
    "and applications."),
  ...rejectedProps(
    ["nid", "nationalId", "passportNumber", "tradeLicenseNumber",
     "taxId", "bankAccount", "password", "otp"],
    "Sensitive document number: any non-null value (false included) " +
    "is rejected with 400 SENSITIVE_DATA; absent or null is ignored."),
};
const employerPublic = obj(
  ["id", "name", "slug", "websiteUrl", "description", "industry",
   "country", "verified", "verificationStatus", "verifiedAt",
   "publishedJobCount", "createdAt"],
  {
    id: str(), name: str(), slug: str(), websiteUrl: str(),
    description: str(), industry: nullableStr(),
    country: nullableStr({ pattern: "^[A-Z]{2}$" }),
    verified: bool({
      description: "True only while ops verification is current (not expired/suspended) — computed at read time.",
    }),
    verificationStatus: {
      type: "string",
      enum: ["unverified", "pending", "verified", "rejected", "suspended"],
    },
    verifiedAt: nullableDateTime(),
    publishedJobCount: int({ minimum: 0 }),
    createdAt: dateTime(),
  },
);
const employerOwn = obj(
  ["id", "ownerId", "name", "slug", "websiteUrl", "description",
   "industry", "country", "contactEmail", "members",
   "verificationStatus", "verificationEvidenceRefs",
   "verificationSubmittedAt", "verifiedAt", "verificationExpiresAt",
   "verificationDecisionReason", "suspendedAt", "suspensionReason",
   "createdAt", "updatedAt", "verified", "yourRole"],
  {
    id: str(), ownerId: str(), name: str(), slug: str(),
    websiteUrl: str(), description: str(), industry: nullableStr(),
    country: nullableStr({ pattern: "^[A-Z]{2}$" }),
    contactEmail: str(),
    members: {
      type: "array", minItems: 1,
      items: obj(["userId", "role", "addedAt"], {
        userId: str(),
        role: { type: "string", enum: ["owner", "admin", "recruiter", "viewer"] },
        addedAt: dateTime(),
      }),
    },
    verificationStatus: employerPublic.properties.verificationStatus,
    verificationEvidenceRefs: { type: "array", items: str(), maxItems: 5 },
    verificationSubmittedAt: nullableDateTime(),
    verifiedAt: nullableDateTime(),
    verificationExpiresAt: nullableDateTime(),
    verificationDecisionReason: nullableStr(),
    suspendedAt: nullableDateTime(), suspensionReason: nullableStr(),
    createdAt: dateTime(), updatedAt: dateTime(),
    verified: employerPublic.properties.verified,
    yourRole: {
      type: ["string", "null"],
      enum: ["owner", "admin", "recruiter", "viewer", null],
      description: "The caller's member role; null for ops who are not members.",
    },
  },
);
const jobView = obj(
  ["id", "employerId", "createdBy", "title", "description", "category",
   "employmentType", "experienceLevel", "workMode", "skills",
   "languages", "eligibleCountries", "timezoneOverlapHours",
   "salaryMinMinor", "salaryMaxMinor", "salaryCurrency", "salaryPeriod",
   "openings", "screeningQuestions", "applicationDeadline", "status",
   "publishedAt", "closedReason", "createdAt", "updatedAt", "employer"],
  {
    id: str(), employerId: str(), createdBy: str(), title: str(),
    description: str(),
    category: { type: "string", enum: jobCategories },
    employmentType: {
      type: "string",
      enum: ["full-time", "part-time", "contract", "internship", "temporary"],
    },
    experienceLevel: {
      type: "string",
      enum: ["entry", "junior", "mid", "senior", "lead", "executive"],
    },
    workMode: { type: "string", const: "remote" },
    skills: { type: "array", items: str(), minItems: 1, maxItems: 15 },
    languages: { type: "array", items: str(), maxItems: 10 },
    eligibleCountries: {
      type: "array", items: str({ pattern: "^[A-Z]{2}$" }), maxItems: 50,
      description: "Empty means worldwide.",
    },
    timezoneOverlapHours: { type: ["integer", "null"], minimum: 0, maximum: 24 },
    salaryMinMinor: { type: ["integer", "null"], minimum: 1, maximum: MAX_SAFE },
    salaryMaxMinor: { type: ["integer", "null"], minimum: 1, maximum: MAX_SAFE },
    salaryCurrency: nullableStr({ pattern: "^[A-Z]{3}$" }),
    salaryPeriod: {
      type: ["string", "null"],
      enum: ["hourly", "monthly", "yearly", null],
    },
    openings: int({ minimum: 1, maximum: 1000 }),
    screeningQuestions: { type: "array", items: str(), maxItems: 5 },
    applicationDeadline: dateTime(),
    status: {
      type: "string",
      enum: ["draft", "published", "paused", "filled", "closed", "expired", "archived"],
    },
    publishedAt: nullableDateTime(), closedReason: nullableStr(),
    createdAt: dateTime(), updatedAt: dateTime(),
    employer: {
      type: ["object", "null"],
      required: ["id", "name", "slug", "verified"],
      properties: {
        id: str(), name: str(), slug: str(), verified: bool(),
      },
      additionalProperties: false,
    },
    applicationCount: int({
      minimum: 0,
      description: "Present only for employer members/ops (and on create/patch/publish); never on the public board.",
    }),
  },
);
const jobFields = {
  title: str({ minLength: 5, maxLength: 120, description: "Trimmed, 5-120 chars." }),
  description: str({ minLength: 50, maxLength: 10000, description: "Trimmed, 50-10000 chars." }),
  category: {
    type: "string", enum: jobCategories,
    description: "Trimmed and lowercased; only remote-job categories exist, anything else is 400 INVALID_CATEGORY.",
  },
  employmentType: {
    type: "string",
    enum: ["full-time", "part-time", "contract", "internship", "temporary"],
    description: "Trimmed and lowercased server-side.",
  },
  experienceLevel: {
    type: ["string", "null"],
    enum: ["entry", "junior", "mid", "senior", "lead", "executive", null],
    description: "Absent or null defaults to \"mid\"; trimmed and lowercased otherwise.",
  },
  skills: slugListField(15,
    "At least one skill after normalisation (trimmed, lowercased, " +
    "spaces become hyphens, de-duplicated, at most 15); absent, null " +
    "or [] is 400 VALIDATION."),
  languages: languageListField,
  eligibleCountries: {
    type: ["array", "null"], maxItems: 50,
    items: str({ pattern: "^[A-Za-z]{2}$" }),
    description: "Absent or null means worldwide ([]); entries are trimmed, UPPERCASED and de-duplicated ISO alpha-2 codes.",
  },
  timezoneOverlapHours: {
    type: ["integer", "null"], minimum: 0, maximum: 24,
    description: "Absent or null means no overlap requirement.",
  },
  salaryMinMinor: {
    type: ["integer", "null"], minimum: 1, maximum: MAX_SAFE,
    description: "Salary range in minor units: min and max together or neither; a lone bound is 400 VALIDATION. Floats refused, never rounded.",
  },
  salaryMaxMinor: {
    type: ["integer", "null"], minimum: 1, maximum: MAX_SAFE,
    description: "Must be >= salaryMinMinor; given together with it or neither.",
  },
  salaryCurrency: {
    type: ["string", "null"], minLength: 3, maxLength: 3,
    pattern: "^[A-Za-z]{3}$",
    description: "Required with a salary range (trimmed, UPPERCASED); a truthy currency/period without a range is 400 VALIDATION, null/absent without a range is ignored.",
  },
  salaryPeriod: {
    type: ["string", "null"],
    enum: ["hourly", "monthly", "yearly", null],
    description: "Required with a salary range; trimmed and lowercased.",
  },
  openings: {
    type: ["integer", "null"], minimum: 1, maximum: 1000,
    description: "Absent or null defaults to 1.",
  },
  screeningQuestions: {
    type: ["array", "null"], maxItems: 5,
    items: str({ minLength: 5, maxLength: 300 }),
    description: "Absent or null means []; at most 5 (default limit), each trimmed 5-300 chars.",
  },
  applicationDeadline: isoCoercedField(
    "Required; parsed with new Date() (any value Date accepts, incl. " +
    "a JSON number, is coerced) and normalised to ISO. A past " +
    "deadline may be drafted but publishing then is 400 VALIDATION."),
  ...jobsForbidden,
};
const applicationProps = {
  id: str(), jobId: str(), employerId: str(), applicantId: str(),
  coverLetter: str(), resumeRef: nullableStr(), resumeUrl: nullableStr(),
  portfolioUrl: nullableStr(),
  answers: { type: "array", items: str() },
  expectedSalaryMinor: { type: ["integer", "null"], minimum: 1, maximum: MAX_SAFE },
  expectedSalaryCurrency: nullableStr({ pattern: "^[A-Z]{3}$" }),
  status: {
    type: "string",
    enum: ["submitted", "screening", "shortlisted", "interview", "offer",
           "hired", "rejected", "withdrawn"],
  },
  rejectionReason: {
    type: ["string", "null"],
    enum: ["not_qualified", "experience_mismatch", "skills_mismatch",
           "salary_expectation", "position_filled", "no_response",
           "other", null],
  },
  rejectionNote: nullableStr(),
  createdAt: dateTime(), updatedAt: dateTime(),
};
const applicationApplicant = obj(
  [...Object.keys(applicationProps), "history"],
  {
    ...applicationProps,
    history: {
      type: "array", minItems: 1,
      items: obj(["status", "at"], {
        status: applicationProps.status, at: dateTime(),
      }),
      description: "Applicant view: who moved it (by) and internalNotes are stripped, never sent.",
    },
  },
);
const applicationEmployer = obj(
  [...Object.keys(applicationProps), "internalNotes", "history"],
  {
    ...applicationProps,
    internalNotes: {
      type: "array",
      items: obj(["id", "authorId", "note", "at"], {
        id: str(), authorId: str(), note: str(), at: dateTime(),
      }),
    },
    history: {
      type: "array", minItems: 1,
      items: obj(["status", "at", "by"], {
        status: applicationProps.status, at: dateTime(), by: str(),
      }),
    },
  },
);

export const JOBS_OVERRIDES = Object.freeze({
  // ---- jobs (Wave 26) ------------------------------------------------------
  "GET /api/v1/jobs/board": {
    summary: "Public remote-job board (published, verified employers)",
    parameters: [
      queryParam("category", { type: "string" },
        "Trimmed and lowercased against the remote categories; unknown is 400 INVALID_CATEGORY. Empty is ignored."),
      queryParam("employmentType", { type: "string" },
        "Trimmed and lowercased; unknown is 400 VALIDATION. Empty is ignored."),
      queryParam("experienceLevel", { type: "string" },
        "Trimmed and lowercased; unknown is 400 VALIDATION. Empty is ignored."),
      queryParam("skill", { type: "string" },
        "Normalised like a skill slug (spaces become hyphens); invalid is 400 VALIDATION. Empty is ignored."),
      queryParam("language", { type: "string" },
        "Normalised language code; invalid is 400 VALIDATION. Empty is ignored."),
      queryParam("country", { type: "string" },
        "Trimmed and uppercased alpha-2; jobs with no eligibleCountries (worldwide) always match. Invalid is 400 VALIDATION."),
      queryParam("currency", { type: "string" },
        "Trimmed and uppercased 3-letter code matched against salaryCurrency; malformed is 400 VALIDATION."),
      queryParam("minSalaryMinor", { type: "string" },
        "Read with Number() and truncated; non-numeric is ignored (no floor). Negative is 400 VALIDATION; jobs without a salary never match a floor."),
      queryParam("q", { type: "string" },
        "Trimmed, lowercased substring over title/description/skills; empty is ignored."),
      queryParam("limit", { type: "string" },
        "Read with Number() and truncated (default 50); non-numeric falls back to 50, 0 or > 200 is 400 VALIDATION."),
      queryParam("offset", { type: "string" },
        "Read with Number() and truncated (default 0); non-numeric falls back to 0, negative is 400 VALIDATION."),
    ],
    responses: {
      "200": ok("Published, in-deadline jobs of currently verified employers, newest first. No application counts or contact data on the board; empty is empty, never seeded.", obj(["total", "jobs"], {
        total: int({ minimum: 0 }),
        jobs: { type: "array", items: jobView },
      })),
      "400": err("400 VALIDATION (filter/paging) or INVALID_CATEGORY."),
    },
  },

  "GET /api/v1/jobs/employers": {
    summary: "Public employer directory (suspended hidden)",
    parameters: [
      queryParam("verifiedOnly", { type: "string", enum: ["true"] },
        "Only the exact value \"true\" filters to currently verified employers; anything else lists all non-suspended."),
      queryParam("q", { type: "string" },
        "Trimmed, lowercased substring over name/description/industry; empty is ignored."),
      queryParam("limit", { type: "string" },
        "Read with Number() and truncated (default 50); non-numeric falls back to 50, 0 or > 200 is 400 VALIDATION."),
      queryParam("offset", { type: "string" },
        "Read with Number() and truncated (default 0); non-numeric falls back to 0, negative is 400 VALIDATION."),
    ],
    responses: {
      "200": ok("Employers oldest first in the public view (no contact email, members or evidence).", obj(["total", "employers"], {
        total: int({ minimum: 0 }),
        employers: { type: "array", items: employerPublic },
      })),
      "400": err("400 VALIDATION — paging bound."),
    },
  },

  "POST /api/v1/jobs/employers": {
    summary: "Register an employer (unverified; owner forced from session)",
    requestBody: jsonBody({
      type: "object",
      required: ["name", "websiteUrl", "description", "contactEmail"],
      properties: {
        name: str({ minLength: 2, maxLength: 120, description: "Trimmed, 2-120 chars." }),
        slug: {
          type: ["string", "null"], maxLength: 80,
          description: "Absent or null derives the slug from name; otherwise trimmed, lowercased and slugified (non-alphanumerics become hyphens), 2-80 chars. An empty string is refused, not derived.",
        },
        websiteUrl: str({
          maxLength: 2048,
          description: "Required https URL without embedded credentials, normalised.",
        }),
        description: str({ minLength: 20, maxLength: 2000, description: "Trimmed, 20-2000 chars." }),
        industry: {
          type: ["string", "null"], maxLength: 80,
          description: "Absent or null means none; otherwise trimmed non-empty <= 80 chars.",
        },
        country: {
          type: ["string", "null"],
          description: "A falsy value (absent, null, \"\") means none; otherwise trimmed and UPPERCASED alpha-2.",
        },
        contactEmail: str({
          maxLength: 254,
          description: "Required; trimmed and lowercased. Never shown in the public view.",
        }),
        ...jobsEmployerForbidden,
      },
    }, "Only the named fields are read. Honest limit: on-site fields " +
       "are forwarded but employer registration does not check them — " +
       "they are silently ignored here (only sensitive document " +
       "numbers are rejected); the remote-only check runs on job " +
       "postings and applications. The employer starts unverified " +
       "and cannot publish until ops verify it."),
    responses: {
      "201": ok("The employer in the owner's member view, verificationStatus unverified.", employerOwn),
      "400": err("400 VALIDATION (name/slug/website/description/email/country) or SENSITIVE_DATA."),
      "409": err("409 SLUG_TAKEN — employer slug already registered."),
      "422": err("422 LIMIT_EXCEEDED — owner already has the maximum employers (default 10)."),
      "503": err("503 MODULE_DISABLED — employer registration kill switch is off."),
    },
  },

  "GET /api/v1/jobs/employers/:id": {
    summary: "Get an employer (public view)",
    responses: {
      "200": ok("The public employer view: verified is computed live, publishedJobCount counted from rows; no contact email, members or evidence.", employerPublic),
      "404": err("404 NOT_FOUND — unknown employer id."),
    },
  },

  "POST /api/v1/jobs/jobs": {
    summary: "Create a remote job draft for an employer",
    requestBody: jsonBody({
      type: "object",
      required: ["employerId", "title", "description", "category",
                 "employmentType", "skills", "applicationDeadline"],
      properties: {
        employerId: str({
          description: "The employer the caller belongs to (owner/admin/recruiter); unknown is 404, non-member is 403.",
        }),
        ...jobFields,
      },
    }, "Drafts may be prepared before employer verification; " +
       "publishing is the gate. This module never collects fees from " +
       "applicants and never pays salaries."),
    responses: {
      "201": ok("The draft job with its application count (0).", jobView),
      "400": err("400 VALIDATION (field/salary/skills), INVALID_CATEGORY, REMOTE_ONLY or SENSITIVE_DATA."),
      "403": err("403 FORBIDDEN (not an owner/admin/recruiter member) or EMPLOYER_SUSPENDED."),
      "404": err("404 NOT_FOUND — unknown employerId."),
      "422": err("422 LIMIT_EXCEEDED — employer already has the maximum active jobs (default 100)."),
      "503": err("503 MODULE_DISABLED — job posting kill switch is off."),
    },
  },

  "GET /api/v1/jobs/jobs/:id": {
    summary: "Get one job (drafts hidden from non-members)",
    responses: {
      "200": ok("The job; applicationCount is present only for employer members/ops. Non-draft jobs are visible to any signed-in caller.", jobView),
      "404": err("404 NOT_FOUND — unknown id, or a draft the caller is not a member/ops for."),
    },
  },

  "PATCH /api/v1/jobs/jobs/:id": {
    summary: "Edit a draft/paused job (merged-field validation)",
    requestBody: jsonBody({
      type: "object",
      properties: jobFields,
    }, "Partial update validated as a merged whole: absent fields " +
       "keep their values, but a field sent as null counts as " +
       "provided — title/description/category/employmentType/" +
       "applicationDeadline null is refused, skills null becomes [] " +
       "and is refused, languages/eligibleCountries null clears, " +
       "experienceLevel null resets to \"mid\", openings null resets " +
       "to 1, screeningQuestions null clears (refused once " +
       "applications exist if that changes them), and clearing one " +
       "salary bound without the other is refused."),
    responses: {
      "200": ok("The updated job with its application count.", jobView),
      "400": err("400 VALIDATION, INVALID_CATEGORY, REMOTE_ONLY or SENSITIVE_DATA."),
      "403": err("403 FORBIDDEN — only owner/admin/recruiter members can edit."),
      "404": err("404 NOT_FOUND — unknown job id."),
      "409": err("409 INVALID_STATE — job is not draft/paused, or screeningQuestions change after applications exist."),
      "503": err("503 MODULE_DISABLED — job posting kill switch is off."),
    },
  },

  "POST /api/v1/jobs/jobs/:id/publish": {
    summary: "Publish a job (verified employer + future deadline)",
    requestBody: noBody(),
    responses: {
      "200": ok("The published job, now on the public board and accepting applications.", jobView),
      "400": err("400 VALIDATION — applicationDeadline must be in the future to publish."),
      "403": err("403 EMPLOYER_NOT_VERIFIED, VERIFICATION_EXPIRED or EMPLOYER_SUSPENDED — only a currently verified, non-suspended employer can publish; also FORBIDDEN for non-members."),
      "404": err("404 NOT_FOUND — unknown job id."),
      "409": err("409 INVALID_STATE — job is not draft/paused."),
      "503": err("503 MODULE_DISABLED — job posting kill switch is off."),
    },
  },

  "POST /api/v1/jobs/jobs/:id/applications": {
    summary: "Apply to a published job",
    requestBody: jsonBody({
      type: "object",
      required: ["coverLetter"],
      properties: {
        coverLetter: str({ minLength: 20, maxLength: 5000, description: "Trimmed, 20-5000 chars." }),
        resumeRef: {
          type: ["string", "null"], minLength: 3, maxLength: 512,
          description: "Opaque uploaded-file reference (no whitespace or \"..\"); exactly one of resumeRef/resumeUrl — sending both or neither (null counts as absent) is 400 VALIDATION.",
        },
        resumeUrl: {
          type: ["string", "null"], maxLength: 2048,
          description: "Https resume link without embedded credentials; exactly one of resumeRef/resumeUrl.",
        },
        portfolioUrl: {
          description: "Optional https link; a falsy value (absent, null, \"\") means none.",
        },
        answers: {
          type: ["array", "null"],
          items: str({ minLength: 1, maxLength: 2000 }),
          description: "Absent or null means []; must contain exactly one trimmed answer per screening question, else 400 VALIDATION.",
        },
        expectedSalaryMinor: {
          type: ["integer", "null"], minimum: 1, maximum: MAX_SAFE,
          description: "Absent or null means unstated (expectedSalaryCurrency is then ignored); otherwise safe integer minor units >= 1.",
        },
        expectedSalaryCurrency: {
          type: ["string", "null"], minLength: 3, maxLength: 3,
          pattern: "^[A-Za-z]{3}$",
          description: "With an expected salary: absent/null defaults to the job's salaryCurrency (refused if the job has none); otherwise trimmed and UPPERCASED.",
        },
        ...jobsForbidden,
      },
    }, "Only the named fields are read; applicant-naming fields are " +
       "ignored. No fee is ever collected from applicants."),
    responses: {
      "201": ok("The submitted application in the applicant view (no internal notes).", applicationApplicant),
      "400": err("400 VALIDATION (cover letter, resume choice, answers count), REMOTE_ONLY or SENSITIVE_DATA."),
      "403": err("403 FORBIDDEN (employer members cannot apply to their own jobs), EMPLOYER_NOT_VERIFIED, VERIFICATION_EXPIRED or EMPLOYER_SUSPENDED."),
      "404": err("404 NOT_FOUND — unknown job id."),
      "409": err("409 DUPLICATE_APPLICATION (live application exists, or already rejected/hired for this job) or INVALID_STATE (job not published)."),
      "422": err("422 DEADLINE_PASSED, or LIMIT_EXCEEDED (application cap, default 1000)."),
      "503": err("503 MODULE_DISABLED — applications kill switch is off."),
    },
  },

  "GET /api/v1/jobs/jobs/:id/applications": {
    summary: "List a job's applications (employer side or ops)",
    parameters: [
      queryParam("status", { type: "string" },
        "Trimmed and lowercased application-status filter; unknown is 400 VALIDATION. Empty is ignored."),
    ],
    responses: {
      "200": ok("Applications oldest first in the employer view, internal notes included. Viewers (role viewer) and other applicants never see this list.", obj(["applications"], {
        applications: { type: "array", items: applicationEmployer },
      })),
      "400": err("400 VALIDATION — unknown status filter."),
      "403": err("403 FORBIDDEN — only the employer's owner/admin/recruiter (or non-member ops) can list applications."),
      "404": err("404 NOT_FOUND — unknown job id."),
    },
  },

  "POST /api/v1/jobs/applications/:id/transition": {
    summary: "Move an application along the hiring pipeline",
    requestBody: jsonBody({
      type: "object",
      required: ["to"],
      properties: {
        to: {
          type: "string",
          enum: ["submitted", "screening", "shortlisted", "interview",
                 "offer", "hired", "rejected", "withdrawn"],
          description: "Trimmed and lowercased. Pipeline: submitted -> screening/shortlisted/rejected, screening -> shortlisted/interview/rejected, shortlisted -> interview/offer/rejected, interview -> offer/rejected, offer -> hired/rejected. \"withdrawn\" here is 400 VALIDATION (applicant-only), \"submitted\" is never a legal target.",
        },
        rejectionReason: {
          type: ["string", "null"],
          enum: ["not_qualified", "experience_mismatch", "skills_mismatch",
                 "salary_expectation", "position_filled", "no_response",
                 "other", null],
          description: "Required (trimmed/lowercased) when to is \"rejected\"; ignored for other targets.",
        },
        rejectionNote: {
          type: ["string", "null"], maxLength: 1000,
          description: "Optional with a rejection (absent/null means none, otherwise trimmed non-empty); ignored for other targets. It is visible in the applicant view.",
        },
      },
    }),
    responses: {
      "200": ok("The application in the employer view with its new status and history entry.", applicationEmployer),
      "400": err("400 VALIDATION — unknown/withdrawn target or missing rejectionReason."),
      "403": err("403 FORBIDDEN — only the employer's owner/admin/recruiter can move applications."),
      "404": err("404 NOT_FOUND — unknown application id."),
      "409": err("409 INVALID_STATE — the pipeline does not allow this move from the current status (terminal states never move)."),
      "422": err("422 LIMIT_EXCEEDED — hiring beyond the job's openings."),
      "503": err("503 MODULE_DISABLED — applications kill switch is off."),
    },
  },

  "POST /api/v1/jobs/applications/:id/withdraw": {
    summary: "Withdraw own application",
    requestBody: noBody(),
    responses: {
      "200": ok("The withdrawn application in the applicant view. A withdrawn applicant may apply again; rejected/hired may not.", applicationApplicant),
      "403": err("403 FORBIDDEN — only the applicant can withdraw."),
      "404": err("404 NOT_FOUND — unknown application id."),
      "409": err("409 INVALID_STATE — hired/rejected/withdrawn applications cannot be withdrawn."),
      "503": err("503 MODULE_DISABLED — module kill switch is off (withdrawal is a safety exit, never sub-flag gated)."),
    },
  },

});
