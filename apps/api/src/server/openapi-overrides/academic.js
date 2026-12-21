/**
 * academic OpenAPI schema overrides (steps 211-215, 13
 * operations). Provenance/honesty rules are in the aggregator
 * header, ../openapi-overrides.js. Roles derive from the
 * session-bound tenant membership (owner/admin write, staff
 * read-all, student/guardian own class only); another tenant's
 * class is NOT_FOUND. Classes deactivate, never hard-delete —
 * there is no DELETE operation. Onboarding institution_classes
 * are a separate record until provisioning joins them.
 */
import {
  arr, bool, enumOf, err, int, jsonBody, nullableStr, obj, ok,
  queryParam, str,
} from "./helpers.js";

const screen = {
  type: "object", additionalProperties: true,
  description: "Pure screen model (bn/en labels, text status, touch targets >=44px, HTML-escaped names).",
};
const localeParam = queryParam("locale", { type: "string" },
  "\"en\" for English labels; anything else means Bangla.");
const portsBound = { type: "object", additionalProperties: true };
const classView = { type: "object", additionalProperties: true,
  description: "Class record with kind meaning per institution type, ordinal, status, version, activeStudents/activeMembers counts." };
const dataOf = (description, data) => ok(description,
  obj(["data", "portsBound"], { data, portsBound }));

export const ACADEMIC_OVERRIDES = Object.freeze({
  "POST /api/v1/academic/classes": {
    summary: "Tenant owner/admin: create a class (kind per institution type)",
    requestBody: jsonBody({ type: "object",
      required: ["institutionId", "institutionType", "academicYear",
        "code", "nameBn", "nameEn"],
      properties: {
        institutionId: str({ maxLength: 128 }),
        institutionType: enumOf(["kindergarten", "primary_school",
          "school", "college", "school_and_college", "madrasa",
          "university", "polytechnic", "coaching", "custom"]),
        kind: enumOf(["level", "grade", "year", "jamaat",
          "semester_cohort", "semester", "batch", "custom"],
          { description: "Must match the institution type's meaning; defaults per type." }),
        academicYear: int({ minimum: 2000, maximum: 2100 }),
        code: str({ pattern: "^[a-z0-9][a-z0-9-]{0,31}$" }),
        nameBn: str({ minLength: 1, maxLength: 120 }),
        nameEn: str({ minLength: 1, maxLength: 120 }),
        capacity: { type: ["integer", "null"], minimum: 1,
          maximum: 500 },
        homeroomTeacherId: nullableStr(),
        levelId: nullableStr(),
        idempotencyKey: nullableStr(),
      } }, "Body status/tenantId/role/ordinal are dropped; code and bn/en names are unique per tenant+institution+year."),
    responses: {
      "201": dataOf("Created class at the end of the order.", classView),
      "200": dataOf("Idempotent replay (duplicate: true).", classView),
      "403": err("403 PERMISSION_DENIED (no tenant.institution.manage) or FORBIDDEN (staff/student/guardian cannot write)."),
      "409": err("409 DUPLICATE_CODE / DUPLICATE_NAME / IDEMPOTENCY_CONFLICT."),
      "422": err("422 VALIDATION — name/code/year/capacity/kind bounds; nothing partially written."),
      "429": err("429 RATE_LIMITED — mutations per minute."),
      "503": err("503 AUDIT_UNAVAILABLE — audit failure rolls the change back."),
    },
  },
  "GET /api/v1/academic/classes": {
    summary: "Class list in order (role-scoped visibility)",
    parameters: [localeParam,
      queryParam("institutionId", { type: "string" }, "Scope filter (required).", true),
      queryParam("academicYear", { type: "string" }, "Year filter."),
      queryParam("status", { type: "string" }, "active|inactive."),
      queryParam("kind", { type: "string" }, "Kind filter."),
      queryParam("q", { type: "string" },
        "Search bn/en name or code, max 100 chars."),
      queryParam("limit", { type: "string" }, "Page size, max 100."),
      queryParam("offset", { type: "string" }, "Page offset.")],
    responses: {
      "200": ok("Ordered classes the actor may see (owner/admin/staff all; student/guardian own only), honest empty list, screen and portsBound.",
        obj(["data", "screen", "portsBound"], {
          data: { type: "object", additionalProperties: true },
          screen, portsBound,
        })),
      "403": err("403 PERMISSION_DENIED — tenant.institution.read and bound-tenant membership required."),
      "422": err("422 VALIDATION — query/limit bounds."),
    },
  },
  "POST /api/v1/academic/classes/reorder": {
    summary: "Tenant owner/admin: reorder classes (full list only)",
    requestBody: jsonBody({ type: "object",
      required: ["institutionId", "academicYear", "orderedIds"],
      properties: {
        institutionId: str({ maxLength: 128 }),
        academicYear: int({ minimum: 2000, maximum: 2100 }),
        orderedIds: arr(str(), { description:
          "Exact permutation of the active classes; partial/duplicate/foreign ids conflict and order is unchanged." }),
      } }),
    responses: {
      "200": dataOf("Reordered scope.", { type: "object",
        additionalProperties: true }),
      "403": err("403 PERMISSION_DENIED or FORBIDDEN."),
      "409": err("409 ORDER_CONFLICT — list is not an exact permutation."),
    },
  },
  "GET /api/v1/academic/classes/:id": {
    summary: "One class (own class only for student/guardian)",
    parameters: [localeParam],
    responses: {
      "200": ok("Class view with screen and portsBound.",
        obj(["data", "screen", "portsBound"],
          { data: classView, screen, portsBound })),
      "404": err("404 NOT_FOUND — unknown, another tenant's, or not the actor's class."),
    },
  },
  "PATCH /api/v1/academic/classes/:id": {
    summary: "Tenant owner/admin: edit a class (structure locks with members)",
    requestBody: jsonBody({ type: "object", properties: {
      code: str({ pattern: "^[a-z0-9][a-z0-9-]{0,31}$" }),
      kind: str(), institutionType: str(),
      academicYear: int({ minimum: 2000, maximum: 2100 }),
      nameBn: str({ maxLength: 120 }), nameEn: str({ maxLength: 120 }),
      capacity: { type: ["integer", "null"], minimum: 1, maximum: 500 },
      homeroomTeacherId: nullableStr(), levelId: nullableStr(),
      expectedVersion: int({ minimum: 1 }),
    } }, "Ordinal cannot change here (reorder only); status/tenant/role dropped."),
    responses: {
      "200": dataOf("Updated class.", classView),
      "403": err("403 PERMISSION_DENIED or FORBIDDEN."),
      "404": err("404 NOT_FOUND."),
      "409": err("409 STRUCTURE_LOCKED (members exist) / VERSION_CONFLICT / DUPLICATE_CODE / DUPLICATE_NAME / CAPACITY_BELOW_MEMBERS."),
      "422": err("422 VALIDATION."),
    },
  },
  "POST /api/v1/academic/classes/:id/deactivate": {
    summary: "Tenant owner/admin: deactivate a class (history kept)",
    requestBody: jsonBody({ type: "object", properties: {
      reason: nullableStr(),
      acknowledgeMembers: bool({ description:
        "Required when active members exist." }),
    } }),
    responses: {
      "200": dataOf("Inactive class; members and history remain.", classView),
      "403": err("403 PERMISSION_DENIED or FORBIDDEN."),
      "404": err("404 NOT_FOUND."),
      "409": err("409 CLASS_HAS_MEMBERS — acknowledge active members first."),
    },
  },
  "POST /api/v1/academic/classes/:id/reactivate": {
    summary: "Tenant owner/admin: reactivate a class",
    requestBody: jsonBody({ type: "object", properties: {} },
      "No body fields are read; ordinal is restored or appended on conflict."),
    responses: {
      "200": dataOf("Active class (duplicate: true when already active).",
        classView),
      "403": err("403 PERMISSION_DENIED or FORBIDDEN."),
      "404": err("404 NOT_FOUND."),
    },
  },
  "POST /api/v1/academic/classes/:id/members": {
    summary: "Tenant owner/admin: add a class member",
    requestBody: jsonBody({ type: "object",
      required: ["accountId", "role"],
      properties: {
        accountId: str({ maxLength: 128 }),
        role: enumOf(["student", "teacher", "guardian"]),
      } }, "Capacity counts active students only; re-adding an active member returns the same row."),
    responses: {
      "201": dataOf("Membership row.", { type: "object",
        additionalProperties: true }),
      "200": dataOf("Already an active member (duplicate: true).",
        { type: "object", additionalProperties: true }),
      "403": err("403 PERMISSION_DENIED or FORBIDDEN."),
      "404": err("404 NOT_FOUND."),
      "409": err("409 CLASS_FULL / CLASS_INACTIVE."),
      "422": err("422 VALIDATION."),
    },
  },
  "GET /api/v1/academic/classes/:id/members": {
    summary: "Class members (owner/admin and the class teacher)",
    parameters: [localeParam,
      queryParam("includeEnded", { type: "string" },
        "\"true\" includes ended memberships (history).")],
    responses: {
      "200": dataOf("Membership rows; a student never sees other students' list.",
        { type: "object", additionalProperties: true }),
      "403": err("403 FORBIDDEN — student/guardian cannot list members."),
      "404": err("404 NOT_FOUND."),
    },
  },
  "POST /api/v1/academic/classes/:id/members/:membershipId/end": {
    summary: "Tenant owner/admin: end a membership (row kept as history)",
    requestBody: jsonBody({ type: "object", properties: {
      reason: nullableStr() } }),
    responses: {
      "200": dataOf("Ended membership (duplicate: true when already ended).",
        { type: "object", additionalProperties: true }),
      "403": err("403 PERMISSION_DENIED or FORBIDDEN."),
      "404": err("404 NOT_FOUND."),
    },
  },
  "GET /api/v1/academic/classes/:id/audit": {
    summary: "Class audit trail (owner/admin/staff)",
    parameters: [localeParam],
    responses: {
      "200": dataOf("Append-only audit entries for this class (who/what/summary, no secrets).",
        { type: "object", additionalProperties: true }),
      "403": err("403 FORBIDDEN."),
      "404": err("404 NOT_FOUND."),
    },
  },
  "POST /api/v1/academic/class-levels": {
    summary: "Tenant owner/admin: create a class level group",
    requestBody: jsonBody({ type: "object",
      required: ["institutionId", "code", "nameBn", "nameEn"],
      properties: {
        institutionId: str({ maxLength: 128 }),
        code: str({ pattern: "^[a-z0-9][a-z0-9-]{0,31}$" }),
        nameBn: str({ maxLength: 120 }), nameEn: str({ maxLength: 120 }),
        ordinal: int({ minimum: 1, maximum: 10000 }),
      } }),
    responses: {
      "201": dataOf("Created level.", { type: "object",
        additionalProperties: true }),
      "403": err("403 PERMISSION_DENIED or FORBIDDEN."),
      "409": err("409 DUPLICATE_LEVEL."),
      "422": err("422 VALIDATION."),
    },
  },
  "GET /api/v1/academic/class-levels": {
    summary: "Class level groups for an institution",
    parameters: [localeParam,
      queryParam("institutionId", { type: "string" }, "Scope filter (required).", true)],
    responses: {
      "200": dataOf("Levels in order; honest empty list.",
        { type: "object", additionalProperties: true }),
      "403": err("403 PERMISSION_DENIED — membership required."),
    },
  },
});
