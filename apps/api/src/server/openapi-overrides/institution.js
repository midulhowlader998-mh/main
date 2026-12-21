/**
 * institution core-route OpenAPI schema overrides (2 operations;
 * steps 206-210 added the 13 onboarding-wizard operations).
 * Split out of the former single openapi-overrides.js in Wave 28
 * (auto-push per-file limit); provenance/honesty rules are in the
 * aggregator header, ../openapi-overrides.js. Merged there with
 * duplicate-key detection — a key naming a route that no longer
 * exists still fails generation loudly (SPEC_DRIFT).
 */
import {
  arr,
  bool,
  dateTime,
  enumOf,
  err,
  int,
  jsonBody,
  nullableStr,
  obj,
  ok,
  str,
} from "./helpers.js";



// ---- institution onboarding ----------------------------------------------

const institutionTypes = [
  "kindergarten", "primary_school", "school", "college",
  "school_and_college", "madrasa", "university", "polytechnic",
  "coaching", "custom",
];
const codeField = (description) => str({
  pattern: "^[A-Za-z0-9][A-Za-z0-9-]{0,63}$",
  description: description ??
    "Code, lowercased server-side; must match ^[a-z0-9][a-z0-9-]{0,63}$ after that.",
});
const codeListField = (maxItems, description) => ({
  type: ["array", "null"],
  items: codeField(),
  minItems: 1, maxItems, uniqueItems: true,
  description,
});
const nameListField = (maxItems, description) => ({
  type: "array",
  items: str({ minLength: 1, maxLength: 60, description: "Trimmed; 1-60 chars." }),
  minItems: 1, maxItems, uniqueItems: true,
  description,
});
const subjectKind = { type: "string", enum: ["compulsory", "optional"] };

const onboardingProperties = {
  type: {
    type: "string", enum: institutionTypes,
    description:
      "Education institution type. Non-education tenant kinds (shop, " +
      "creator_space) are refused here (400 INVALID_TYPE).",
  },
  name: str({ minLength: 2, maxLength: 160, description: "Trimmed; 2-160 chars." }),
  nameBn: nullableStr({
    maxLength: 160,
    description: "Optional; absent, null or \"\" is stored as null. Trimmed, <= 160 chars.",
  }),
  eiin: nullableStr({
    pattern: "^[0-9]{4,10}$",
    description: "Optional; absent, null or \"\" is stored as null. When given, 4-10 digits.",
  }),
  locale: {
    type: ["string", "null"], enum: ["bn", "en", null],
    description: "Absent or null defaults to \"bn\"; any other value besides \"bn\"/\"en\" is a validation error (not coerced).",
  },
  academicYear: {
    type: ["integer", "null"], minimum: 2000, maximum: 2100,
    description: "Absent or null defaults to the current UTC year.",
  },
  selectedClassCodes: codeListField(500,
    "Optional subset of the type template's class codes; absent or " +
    "null selects every template class. Unknown codes and duplicates " +
    "(after lowercasing) are validation errors, never silently dropped."),
  selectedUnitCodes: codeListField(100,
    "University departments / polytechnic technologies to generate " +
    "classes for; absent or null selects all of them. Ignored " +
    "entirely for types without units."),
  sectionNames: nameListField(20,
    "Section names applied to every class. A falsy value is ignored " +
    "(template defaults apply); duplicates are case-insensitive " +
    "errors. Mutually exclusive with sectionsPerClass."),
  sectionsPerClass: int({
    minimum: 1, maximum: 10,
    description:
      "Generate letter sections A, B, C… for every class. Unlike most " +
      "optional fields, an explicit null is a validation error, not a default.",
  }),
  subjectsMode: {
    type: ["string", "null"], enum: ["default", "none", null],
    description: "Absent or null means \"default\" (template subjects); \"none\" creates classes with no subjects.",
  },
  customClasses: {
    type: "array", minItems: 1, maxItems: 500,
    description:
      "Required when type is \"custom\" (no structure is invented); " +
      "ignored for every other type.",
    items: {
      type: "object",
      required: ["code", "nameEn"],
      properties: {
        code: codeField(),
        nameEn: str({ minLength: 1, maxLength: 120, description: "Trimmed; 1-120 chars." }),
        nameBn: nullableStr({
          maxLength: 120,
          description: "Absent, null or \"\" falls back to nameEn.",
        }),
        ordinal: int({
          description: "Any integer; a missing or non-integer value is coerced to the class's 1-based position, not an error.",
        }),
        stage: nullableStr({
          maxLength: 40,
          description: "Absent, null or \"\" defaults to \"custom\".",
        }),
        sections: nameListField(20, "Section names for this class; absent uses the request/template default."),
        subjects: {
          type: "array",
          description: "Absent or null means no subjects for this class.",
          items: {
            type: "object",
            required: ["code", "nameEn"],
            properties: {
              code: codeField(),
              nameEn: str({ minLength: 1, maxLength: 120 }),
              nameBn: nullableStr({ maxLength: 120, description: "Absent, null or \"\" falls back to nameEn." }),
              kind: { ...subjectKind, description: "Absent or null defaults to \"compulsory\"." },
            },
          },
        },
      },
    },
  },
  terms: {
    type: ["object", "null"],
    description: "Term pattern overrides; absent or null uses the type template's terms.",
    properties: {
      count: int({ minimum: 1, maximum: 12, description: "Absent or null uses the template count." }),
      names: nameListField(12,
        "Term names; a falsy value is ignored. When given, the length " +
        "must equal count; the same name is used for nameEn and nameBn."),
      dates: {
        type: "array", minItems: 1, maxItems: 12,
        description:
          "Explicit term dates; a falsy value is ignored (dates are " +
          "derived from the academic year). Length must equal count; " +
          "terms must be ordered and non-overlapping.",
        items: {
          type: "object",
          required: ["startsOn", "endsOn"],
          properties: {
            startsOn: str({ format: "date", pattern: "^[0-9]{4}-[0-9]{2}-[0-9]{2}$" }),
            endsOn: str({ format: "date", pattern: "^[0-9]{4}-[0-9]{2}-[0-9]{2}$" }),
          },
        },
      },
    },
  },
};

const institutionRecord = obj(
  ["id", "tenantId", "type", "name", "nameBn", "eiin", "locale",
   "academicYear", "status", "createdBy", "createdAt", "updatedAt"],
  {
    id: str(),
    tenantId: str(),
    type: { type: "string", enum: institutionTypes },
    name: str(),
    nameBn: nullableStr(),
    eiin: nullableStr(),
    locale: { type: "string", enum: ["bn", "en"] },
    academicYear: int({ minimum: 2000, maximum: 2100 }),
    status: { const: "active" },
    createdBy: str(),
    createdAt: dateTime(),
    updatedAt: dateTime(),
  },
);

const institutionCounts = obj(
  ["classes", "sections", "subjects", "classSubjects", "terms"],
  {
    classes: int({ minimum: 0 }),
    sections: int({ minimum: 0 }),
    subjects: int({ minimum: 0 }),
    classSubjects: int({ minimum: 0 }),
    terms: int({ minimum: 0 }),
  },
);

const institutionSection = obj(
  ["id", "tenantId", "classId", "classCode", "name", "ordinal", "status",
   "createdAt", "updatedAt"],
  {
    id: str(), tenantId: str(), classId: str(), classCode: str(),
    name: str(), ordinal: int({ minimum: 1 }),
    status: { type: "string", enum: ["active", "archived"] },
    createdAt: dateTime(), updatedAt: dateTime(),
  },
);

const institutionSubjectLink = obj(
  ["id", "tenantId", "classId", "sectionId", "subjectId", "subjectCode",
   "kind", "createdAt"],
  {
    id: str(), tenantId: str(), classId: str(),
    sectionId: nullableStr({ description: "Null = linked to the whole class; set = a group/stream subject for that section." }),
    subjectId: str(), subjectCode: str(), kind: subjectKind,
    createdAt: dateTime(),
  },
);

const institutionClass = obj(
  ["id", "tenantId", "institutionId", "code", "nameEn", "nameBn", "ordinal",
   "stage", "unitCode", "status", "createdAt", "updatedAt",
   "sections", "subjects", "sectionSubjects"],
  {
    id: str(), tenantId: str(), institutionId: str(), code: str(),
    nameEn: str(), nameBn: str(), ordinal: int(), stage: str(),
    unitCode: nullableStr(),
    status: { type: "string", enum: ["active", "archived"] },
    createdAt: dateTime(), updatedAt: dateTime(),
    sections: { type: "array", items: institutionSection },
    subjects: { type: "array", items: institutionSubjectLink },
    sectionSubjects: { type: "array", items: institutionSubjectLink },
  },
);

const institutionTerm = obj(
  ["id", "tenantId", "institutionId", "code", "nameEn", "nameBn", "ordinal",
   "academicYear", "startsOn", "endsOn", "status", "createdAt", "updatedAt"],
  {
    id: str(), tenantId: str(), institutionId: str(), code: str(),
    nameEn: str(), nameBn: str(), ordinal: int({ minimum: 1 }),
    academicYear: int({ minimum: 2000, maximum: 2100 }),
    startsOn: str({ format: "date" }), endsOn: str({ format: "date" }),
    status: { const: "active" },
    createdAt: dateTime(), updatedAt: dateTime(),
  },
);

export const INSTITUTION_OVERRIDES = Object.freeze({
  // ---- institution onboarding (Wave 23) -----------------------------------
  "POST /api/v1/institution/onboarding/preview": {
    summary: "Preview onboarding structure (dry run; commits nothing)",
    requestBody: jsonBody({
      type: "object",
      required: ["type", "name"],
      properties: onboardingProperties,
    }, "Unknown fields are ignored (the handler allowlists the " +
       "onboarding fields); tenant/actor/role fields in the body are " +
       "never read."),
    responses: {
      "200": ok(
        "Exact counts and codes onboarding would create.",
        obj(["type", "academicYear", "counts", "classes", "terms"], {
          type: { type: "string", enum: institutionTypes },
          academicYear: int({ minimum: 2000, maximum: 2100 }),
          counts: institutionCounts,
          classes: {
            type: "array",
            items: obj(["code", "nameEn", "nameBn", "stage", "sections"], {
              code: str(), nameEn: str(), nameBn: str(), stage: str(),
              sections: { type: "array", items: str() },
            }),
          },
          terms: {
            type: "array",
            items: obj(["code", "nameEn", "nameBn", "ordinal", "academicYear", "startsOn", "endsOn"], {
              code: str(), nameEn: str(), nameBn: str(),
              ordinal: int({ minimum: 1 }),
              academicYear: int({ minimum: 2000, maximum: 2100 }),
              startsOn: str({ format: "date" }), endsOn: str({ format: "date" }),
            }),
          },
        })),
      "400": err("400 VALIDATION (field bounds, unknown class/unit codes, section/term rules, structure caps: 500 classes / 2000 sections / 10000 class-subject links) or INVALID_TYPE (non-education type)."),
    },
  },

  "POST /api/v1/institution/onboarding": {
    summary: "Onboard the tenant's institution (auto-creates classes/sections/subjects/terms)",
    parameters: [{
      name: "Idempotency-Key", in: "header", required: false,
      description:
        "Alternative to the body's idempotencyKey (header wins). One " +
        "of the two is required; 8-128 chars after trimming.",
      schema: { type: "string", minLength: 8, maxLength: 128 },
    }],
    requestBody: jsonBody({
      type: "object",
      required: ["type", "name", "idempotencyKey"],
      properties: {
        ...onboardingProperties,
        idempotencyKey: str({
          minLength: 8, maxLength: 128,
          description:
            "8-128 chars after trimming, in the Idempotency-Key header " +
            "or this field. Same key + same payload replays the " +
            "existing result with 200 and duplicate: true; the stored " +
            "key/fingerprint never leave the server.",
        }),
      },
    }, "One institution per tenant, created atomically (whole " +
       "structure or nothing). Unknown fields are ignored; " +
       "tenant/actor/role fields in the body are never read."),
    responses: {
      "201": ok(
        "Institution onboarded with its full structure.",
        obj(["institution", "counts", "classes", "terms", "duplicate"], {
          institution: institutionRecord,
          counts: institutionCounts,
          classes: { type: "array", items: institutionClass },
          terms: { type: "array", items: institutionTerm },
          duplicate: { const: false },
        })),
      "200": ok(
        "Idempotent replay of the original onboarding (same key + " +
        "same payload); duplicate: true, current structure returned.",
        obj(["institution", "counts", "classes", "terms", "duplicate"], {
          institution: institutionRecord,
          counts: institutionCounts,
          classes: { type: "array", items: institutionClass },
          terms: { type: "array", items: institutionTerm },
          duplicate: { const: true },
        })),
      "400": err("400 VALIDATION (field bounds, unknown class/unit codes, section/term rules, structure caps, or a missing/short idempotency key) or INVALID_TYPE."),
      "403": err("403 FORBIDDEN — only the tenant owner/admin can onboard."),
      "409": err("409 ALREADY_ONBOARDED (tenant already has an institution under a different key; edit structure instead) or IDEMPOTENCY_CONFLICT (same key, different payload)."),
      "503": err("503 MODULE_DISABLED — institution onboarding kill-switch is off."),
    },
  },

  // ---- steps 206-210 institution onboarding wizard ----
  "POST /api/v1/institutions/onboarding": {
    summary: "Start institution onboarding (wizard draft, all 10 types)",
    requestBody: jsonBody({ type: "object", properties: {
      idempotencyKey: nullableStr(),
      profile: { type: ["object", "null"], additionalProperties: true,
        description: "Optional first profile step data; body role/owner/status/verified/isPublic are ignored." },
    } }, "Creator becomes owner. An incomplete institution is never public."),
    responses: {
      "201": ok("Draft with step progress, nextStep, screen and portsBound.",
        obj(["onboarding", "screen", "portsBound"], {
          onboarding: { type: "object", additionalProperties: true },
          screen: { type: "object", additionalProperties: true },
          portsBound: { type: "object", additionalProperties: true },
        })),
      "409": err("409 IDEMPOTENCY_CONFLICT — same key, different payload."),
      "422": err("422 VALIDATION / INVALID_TYPE."),
      "429": err("429 RATE_LIMITED — creates per hour."),
    },
  },
  "GET /api/v1/institutions/onboarding/mine": {
    summary: "My onboarding drafts (honest empty list)",
    responses: {
      "200": ok("Own drafts with progress and screen; empty is stated, never fabricated.",
        obj(["onboarding", "screen", "portsBound"], {
          onboarding: arr({ type: "object", additionalProperties: true }),
          screen: { type: "object", additionalProperties: true },
          portsBound: { type: "object", additionalProperties: true },
        })),
      "401": err("401 UNAUTHENTICATED."),
    },
  },
  "GET /api/v1/institutions/onboarding/:id": {
    summary: "One onboarding draft (owner/admin/ops only)",
    responses: {
      "200": ok("Draft view with steps, structure counts, EIIN verification state as text, screen and portsBound.",
        { type: "object", additionalProperties: true }),
      "404": err("404 NOT_FOUND — unknown or another account's draft (existence not leaked)."),
    },
  },
  "PUT /api/v1/institutions/onboarding/:id/steps/:step": {
    summary: "Complete one wizard step (profile/subdomain/structure/admin/website)",
    requestBody: jsonBody({ type: "object", properties: {
      data: { type: "object", additionalProperties: true,
        description: "Step data; structure uses the real InstitutionService templates for the declared type (university department, polytechnic technology, custom explicit classes). Website step carries childSafetyAcknowledged for minor-serving types." },
      expectedVersion: int({ minimum: 1 }),
    } }, "Steps run in order; a failed step leaves prior state unchanged."),
    responses: {
      "200": ok("Updated draft with progress/nextStep, screen and portsBound.",
        { type: "object", additionalProperties: true }),
      "404": err("404 NOT_FOUND."),
      "409": err("409 STEP_OUT_OF_ORDER / VERSION_CONFLICT / STRUCTURE_RESET_UNAVAILABLE."),
      "409": err("409 SUBDOMAIN_TAKEN / EIIN_ALREADY_CLAIMED."),
      "422": err("422 VALIDATION / SUBDOMAIN_RESERVED."),
      "503": err("503 STRUCTURE_FAILED (no partial structure kept) / SUBDOMAIN_UNAVAILABLE."),
    },
  },
  "POST /api/v1/institutions/onboarding/:id/complete": {
    summary: "Complete onboarding (all mandatory steps; still not public)",
    requestBody: jsonBody({ type: "object", properties: {
      expectedVersion: int({ minimum: 1 }) } },
      "Completion is not publication: ops approval is separate."),
    responses: {
      "200": ok("Completed draft, isPublic false, public read still 404, screen and portsBound.",
        { type: "object", additionalProperties: true }),
      "404": err("404 NOT_FOUND."),
      "409": err("409 INCOMPLETE (missing steps named) / VERSION_CONFLICT / SUBDOMAIN_TAKEN."),
    },
  },
  "POST /api/v1/institutions/onboarding/:id/admin/accept": {
    summary: "Accept a pending institution-admin assignment",
    requestBody: jsonBody({ type: "object", properties: {} },
      "No body fields are read; only the named account can accept."),
    responses: {
      "200": ok("Draft with the accepted admin, screen and portsBound.",
        { type: "object", additionalProperties: true }),
      "404": err("404 NOT_FOUND — no pending assignment for this account."),
    },
  },
  "POST /api/v1/institutions/onboarding/:id/transfer": {
    summary: "Owner: request ownership transfer mid-setup",
    requestBody: jsonBody({ type: "object",
      required: ["toAccountId"],
      properties: { toAccountId: str({ maxLength: 128 }),
        reason: nullableStr() } },
      "Old owner stays responsible until the new admin accepts."),
    responses: {
      "200": ok("Draft with pending transfer, screen and portsBound.",
        { type: "object", additionalProperties: true }),
      "403": err("403 FORBIDDEN — owner only."),
      "404": err("404 NOT_FOUND."),
    },
  },
  "POST /api/v1/institutions/onboarding/:id/transfer/accept": {
    summary: "Accept an ownership transfer",
    requestBody: jsonBody({ type: "object", properties: {} },
      "No body fields are read."),
    responses: {
      "200": ok("Draft under the new owner; old owner loses write access.",
        { type: "object", additionalProperties: true }),
      "404": err("404 NOT_FOUND — no pending transfer for this account."),
    },
  },
  "POST /api/v1/institutions/onboarding/:id/subdomain/change-request": {
    summary: "Request a subdomain change after completion (ops-approved)",
    requestBody: jsonBody({ type: "object",
      required: ["newSubdomain"],
      properties: { newSubdomain: str({ minLength: 3, maxLength: 40 }),
        reason: nullableStr() } },
      "The old name stays held after approval (hijack protection)."),
    responses: {
      "200": ok("Draft with pending subdomain change, screen and portsBound.",
        { type: "object", additionalProperties: true }),
      "404": err("404 NOT_FOUND."),
      "422": err("422 SUBDOMAIN_RESERVED / SUBDOMAIN_TAKEN / VALIDATION."),
      "503": err("503 SUBDOMAIN_UNAVAILABLE."),
    },
  },
  "POST /api/v1/institutions/onboarding/:id/verify-eiin": {
    summary: "Verify EIIN through the verification port (none wired: 503)",
    requestBody: jsonBody({ type: "object", properties: {} },
      "EIIN is a claim until a real provider proves it."),
    responses: {
      "200": ok("Draft with eiinStatus verified only on provider proof, otherwise still unverified.",
        { type: "object", additionalProperties: true }),
      "403": err("403 FORBIDDEN — owner or ops only."),
      "404": err("404 NOT_FOUND."),
      "409": err("409 EIIN_ALREADY_CLAIMED."),
      "422": err("422 VALIDATION — no EIIN on the profile."),
      "503": err("503 VERIFICATION_UNAVAILABLE — no EIIN provider bound by default; nothing claimed verified."),
    },
  },
  "POST /api/v1/institutions/onboarding/:id/ops/approve-publication": {
    summary: "Ops: approve publication of a completed institution",
    requestBody: jsonBody({ type: "object",
      required: ["reason"],
      properties: { reason: str({ minLength: 3, maxLength: 300 }) } },
      "Self-approval is forbidden; child-safety acknowledgement required for minor-serving types."),
    responses: {
      "200": ok("Published draft; public read now answers with verification state explicit (unverified EIIN hidden).",
        { type: "object", additionalProperties: true }),
      "403": err("403 PERMISSION_DENIED (no platform.tenant.review) or SELF_APPROVAL_FORBIDDEN."),
      "404": err("404 NOT_FOUND."),
      "409": err("409 NOT_COMPLETED / CHILD_SAFETY_REQUIRED / EIIN_ALREADY_CLAIMED."),
    },
  },
  "POST /api/v1/institutions/onboarding/:id/ops/approve-subdomain-change": {
    summary: "Ops: approve a subdomain change (old name held)",
    requestBody: jsonBody({ type: "object",
      required: ["reason"],
      properties: { reason: str({ minLength: 3, maxLength: 300 }) } },
      "Self-approval is forbidden."),
    responses: {
      "200": ok("Draft on the new subdomain; the old name remains held and cannot be claimed.",
        { type: "object", additionalProperties: true }),
      "403": err("403 PERMISSION_DENIED or SELF_APPROVAL_FORBIDDEN."),
      "404": err("404 NOT_FOUND."),
      "409": err("409 SUBDOMAIN_TAKEN."),
      "422": err("422 VALIDATION — no pending change."),
    },
  },
  "GET /api/v1/institutions/public/:subdomain": {
    summary: "Public institution page data (published only)",
    responses: {
      "200": ok("Published institution: type labels, district, verificationStatus (EIIN shown only when verified), structure counts, page list, screen and portsBound.",
        obj(["institution", "screen", "portsBound"], {
          institution: { type: "object", additionalProperties: true },
          screen: { type: "object", additionalProperties: true },
          portsBound: { type: "object", additionalProperties: true },
        })),
      "404": err("404 NOT_FOUND — unknown, draft, completed-but-unpublished, or held subdomain (existence not leaked)."),
    },
  },

});
