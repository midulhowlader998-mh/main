/**
 * institution core-route OpenAPI schema overrides (2 operations).
 * Split out of the former single openapi-overrides.js in Wave 28
 * (auto-push per-file limit); provenance/honesty rules are in the
 * aggregator header, ../openapi-overrides.js. Merged there with
 * duplicate-key detection — a key naming a route that no longer
 * exists still fails generation loudly (SPEC_DRIFT).
 */
import {
  dateTime,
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

});
