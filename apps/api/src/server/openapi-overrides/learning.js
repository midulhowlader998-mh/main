/**
 * learning core-route OpenAPI schema overrides (11 operations).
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
  jsonBody,
  nullableDateTime,
  nullableStr,
  obj,
  ok,
  queryParam,
  str,
} from "./helpers.js";



// ---- learning / courses / books / shop core (Wave 25) ---------------------
// Read from modules/{learning,courses,books,shop} routes + service +
// validation + errors and server/content-wiring.js +
// marketplace-wiring.js. Coercions/ignores are stated per field:
// handlers allowlist body fields (unknown fields, incl. actor-naming
// ones, are ignored) unless a module forwards physical-goods fields
// precisely so the service can reject them (shop).

const learnBase = {
  id: str(), tenantId: str(), versionNo: int({ minimum: 1 }),
  createdAt: dateTime(), updatedAt: dateTime(), createdBy: str(),
};
const learnCourse = obj(
  [...Object.keys(learnBase), "status", "slug", "titleBn", "titleEn",
   "descriptionBn", "descriptionEn", "level", "priceMinor", "currency",
   "sequential", "passPercent", "prerequisiteCourseIds", "ownerId"],
  {
    ...learnBase,
    status: { type: "string", enum: ["draft", "in_review", "published", "archived"] },
    slug: str(), titleBn: str(), titleEn: str(),
    descriptionBn: str(), descriptionEn: str(),
    level: { type: "string", enum: ["beginner", "intermediate", "advanced", "all"] },
    priceMinor: int({ minimum: 0, maximum: 1000000000 }),
    currency: str({ pattern: "^[A-Z]{3}$" }),
    sequential: bool(),
    passPercent: int({ minimum: 0, maximum: 100 }),
    prerequisiteCourseIds: { type: "array", items: str() },
    ownerId: str(),
  },
);
const learnLesson = obj(
  [...Object.keys(learnBase), "status", "courseId", "slug", "titleBn",
   "titleEn", "kind", "position", "durationSec", "freePreview", "contentRef"],
  {
    ...learnBase,
    status: { type: "string", enum: ["active", "archived"] },
    courseId: str(), slug: str(), titleBn: str(), titleEn: str(),
    kind: { type: "string", enum: ["video", "text", "audio", "exercise", "live_recording"] },
    position: int({ minimum: 1, maximum: 10000 }),
    durationSec: int({ minimum: 0, maximum: 86400 }),
    freePreview: bool(),
    contentRef: nullableStr(),
  },
);
const learnLessonView = obj(
  [...learnLesson.required, "locked", "completed"],
  {
    ...learnLesson.properties,
    contentRef: nullableStr({
      description: "Null while locked (not enrolled and not a free preview), even if a reference exists.",
    }),
    locked: bool(), completed: bool(),
  },
);
const learnEnrollment = obj(
  [...Object.keys(learnBase), "status", "courseId", "learnerId",
   "completedLessonIds", "xp", "streakDays", "lastActivityDate",
   "bestQuizPercent", "quizPassed", "completedAt"],
  {
    ...learnBase,
    status: { type: "string", enum: ["active", "completed", "dropped"] },
    courseId: str(), learnerId: str(),
    completedLessonIds: { type: "array", items: str() },
    xp: int({ minimum: 0 }), streakDays: int({ minimum: 0 }),
    lastActivityDate: { type: ["string", "null"], format: "date" },
    bestQuizPercent: { type: ["integer", "null"], minimum: 0, maximum: 100 },
    quizPassed: bool(), completedAt: nullableDateTime(),
  },
);
const learnProgress = obj(
  ["enrollmentId", "courseId", "status", "totalLessons", "completedLessons",
   "percent", "xp", "streakDays", "bestQuizPercent", "quizPassed", "nextLessonId"],
  {
    enrollmentId: str(), courseId: str(),
    status: { type: "string", enum: ["active", "completed", "dropped"] },
    totalLessons: int({ minimum: 0 }), completedLessons: int({ minimum: 0 }),
    percent: int({ minimum: 0, maximum: 100 }),
    xp: int({ minimum: 0 }), streakDays: int({ minimum: 0 }),
    bestQuizPercent: { type: ["integer", "null"], minimum: 0, maximum: 100 },
    quizPassed: bool(), nextLessonId: nullableStr(),
  },
);
const learnPage = (item) => obj(["items", "total", "limit", "offset"], {
  items: { type: "array", items: item },
  total: int({ minimum: 0 }),
  limit: int({ minimum: 1, maximum: 100 }),
  offset: int({ minimum: 0 }),
});
const learnPageParams = [
  queryParam("limit", { type: "string" },
    "Page size, read with Number() (default 20); a non-integer or a value outside 1-100 is 400 VALIDATION, never clamped."),
  queryParam("offset", { type: "string" },
    "Page offset, read with Number() (default 0); a non-integer or negative value is 400 VALIDATION."),
];
const learnSlugField = str({
  minLength: 3, maxLength: 80, pattern: "^[a-z0-9]+(?:-[a-z0-9]+)*$",
  description:
    "Trimmed and lowercased server-side before the 3-80 kebab-case " +
    "check; reserved names (admin, api, courses, student, ...) are 400 VALIDATION.",
});
const learnCourseFields = {
  titleBn: str({ minLength: 1, maxLength: 200, description: "Trimmed, non-empty, <= 200 chars." }),
  titleEn: str({ minLength: 1, maxLength: 200, description: "Trimmed, non-empty, <= 200 chars." }),
  descriptionBn: {
    type: ["string", "null"], maxLength: 5000,
    description: "Absent or null becomes \"\"; otherwise trimmed, non-empty, <= 5000 chars.",
  },
  descriptionEn: {
    type: ["string", "null"], maxLength: 5000,
    description: "Absent or null becomes \"\"; otherwise trimmed, non-empty, <= 5000 chars.",
  },
  level: {
    type: "string", enum: ["beginner", "intermediate", "advanced", "all"],
    description: "Absent defaults to \"all\" on create; null is 400 VALIDATION, not a default.",
  },
  priceMinor: int({
    minimum: 0, maximum: 1000000000,
    description: "Integer minor units, 0 = free; absent defaults to 0 on create, null is refused.",
  }),
  currency: str({
    pattern: "^[A-Z]{3}$",
    description: "Uppercase 3-letter code; absent defaults to \"BDT\" on create, lowercase/null is refused.",
  }),
  sequential: bool({ description: "Absent defaults to true on create; a non-boolean is refused, never coerced." }),
  passPercent: int({
    minimum: 0, maximum: 100,
    description: "Absent defaults to 60 on create; null is refused.",
  }),
  prerequisiteCourseIds: {
    type: ["array", "null"], items: str({ minLength: 1 }), maxItems: 20,
    description:
      "Absent or null means []; at most 20 non-blank ids, duplicates " +
      "are 400 VALIDATION and an unknown/other-tenant id is 404 NOT_FOUND.",
  },
};

export const LEARNING_OVERRIDES = Object.freeze({
  // ---- learning core (Wave 25) -------------------------------------------
  "POST /api/v1/learning/courses": {
    summary: "Create a draft course in the bound tenant (teacher/admin)",
    requestBody: jsonBody({
      type: "object",
      required: ["slug", "titleBn", "titleEn"],
      properties: { slug: learnSlugField, ...learnCourseFields },
    }, "Only the named fields are read; unknown fields are ignored. " +
       "The course is always created as draft, owned by the caller."),
    responses: {
      "201": ok("The created draft course.", learnCourse),
      "400": err("400 VALIDATION — slug/title/description/level/price/currency/sequential/passPercent/prerequisite bound violated."),
      "403": err("403 PERMISSION_DENIED (tenant gate / not a tenant member) or FORBIDDEN (learner/guardian role cannot create)."),
      "404": err("404 NOT_FOUND — a prerequisiteCourseIds entry is unknown or in another tenant."),
      "409": err("409 CONFLICT — a non-archived course with this slug already exists in the tenant."),
      "503": err("503 MODULE_DISABLED — learning kill switch is off."),
    },
  },

  "GET /api/v1/learning/courses": {
    summary: "List courses visible to the caller in the bound tenant",
    parameters: [
      ...learnPageParams,
      queryParam("status", { type: "string", enum: ["draft", "in_review", "published", "archived"] },
        "Exact status filter; an unknown value is 400 VALIDATION. Archived courses are never listed, so status=archived returns an empty page."),
      queryParam("level", { type: "string", enum: ["beginner", "intermediate", "advanced", "all"] },
        "Level filter; courses at level \"all\" match every level. An unknown value is 400 VALIDATION."),
      queryParam("q", { type: "string" },
        "Case-insensitive substring over titleEn/titleBn/slug (trimmed); blank means no search."),
    ],
    responses: {
      "200": ok("A page of courses; learners/guardians see published only, teachers also their own drafts, admins all non-archived.", learnPage(learnCourse)),
      "400": err("400 VALIDATION — limit/offset/status/level invalid (see parameters)."),
      "403": err("403 PERMISSION_DENIED — tenant gate / not a tenant member."),
      "503": err("503 MODULE_DISABLED — learning kill switch is off."),
    },
  },

  "GET /api/v1/learning/courses/:id": {
    summary: "Get one course by id or slug",
    responses: {
      "200": ok("The course. The path value is tried as an id first, then as a non-archived slug.", learnCourse),
      "403": err("403 PERMISSION_DENIED — tenant gate / not a tenant member."),
      "404": err("404 NOT_FOUND — unknown id/slug, another tenant's course, or an unpublished course the caller does not own (indistinguishable)."),
      "503": err("503 MODULE_DISABLED — learning kill switch is off."),
    },
  },

  "PATCH /api/v1/learning/courses/:id": {
    summary: "Update a course (owner teacher or admin, optimistic version)",
    requestBody: jsonBody({
      type: "object",
      required: ["expectedVersionNo"],
      properties: {
        expectedVersionNo: int({
          minimum: 1, maximum: MAX_SAFE,
          description: "The versionNo the caller read; a stale value is 409 CONFLICT, never a silent overwrite.",
        }),
        ...learnCourseFields,
      },
    }, "Partial: only named fields change. slug is not editable and " +
       "is ignored if sent, as are unknown fields. An archived course " +
       "cannot be edited (409 INVALID_TRANSITION)."),
    responses: {
      "200": ok("The updated course with versionNo incremented.", learnCourse),
      "400": err("400 VALIDATION — a sent field violates its bound, or the course is its own prerequisite."),
      "403": err("403 PERMISSION_DENIED (tenant gate) or FORBIDDEN (not the owner/admin)."),
      "404": err("404 NOT_FOUND — unknown/other-tenant course or prerequisite id."),
      "409": err("409 CONFLICT (stale expectedVersionNo) or INVALID_TRANSITION (archived course)."),
      "503": err("503 MODULE_DISABLED — learning kill switch is off."),
    },
  },

  "POST /api/v1/learning/courses/:id/transition": {
    summary: "Move a course through draft/in_review/published/archived",
    requestBody: jsonBody({
      type: "object",
      required: ["to"],
      properties: {
        to: {
          type: "string", enum: ["draft", "in_review", "published", "archived"],
          description:
            "draft -> in_review|archived, in_review -> published|draft|" +
            "archived, published -> archived, archived is terminal. " +
            "Sending the current status is an idempotent no-op (200). " +
            "Publishing needs at least one active lesson and every " +
            "prerequisite published (else 400 VALIDATION).",
        },
      },
    }, "Only `to` is read; unknown fields are ignored. A missing or " +
       "unknown `to` is not a 400 — it fails the state machine as " +
       "409 INVALID_TRANSITION."),
    responses: {
      "200": ok("The course in its new (or unchanged, on a same-status no-op) status.", learnCourse),
      "400": err("400 VALIDATION — publish gate: no active lesson, or a prerequisite is not published."),
      "403": err("403 PERMISSION_DENIED (tenant.resource.publish gate) or FORBIDDEN (not the owner/admin)."),
      "404": err("404 NOT_FOUND — unknown/other-tenant course or prerequisite."),
      "409": err("409 INVALID_TRANSITION — the move is not allowed from the current status (including a missing/unknown `to`)."),
      "503": err("503 MODULE_DISABLED — learning kill switch is off."),
    },
  },

  "POST /api/v1/learning/courses/:id/lessons": {
    summary: "Add a lesson to a course (owner teacher or admin)",
    requestBody: jsonBody({
      type: "object",
      required: ["slug", "titleBn", "titleEn"],
      properties: {
        slug: learnSlugField,
        titleBn: learnCourseFields.titleBn,
        titleEn: learnCourseFields.titleEn,
        kind: {
          type: "string",
          enum: ["video", "text", "audio", "exercise", "live_recording"],
          description: "Absent defaults to \"text\"; null is refused.",
        },
        position: int({
          minimum: 1, maximum: 10000,
          description: "Absent appends after the active lessons; a position already used is 409 CONFLICT.",
        }),
        durationSec: int({
          minimum: 0, maximum: 86400,
          description: "Absent defaults to 0; null is refused.",
        }),
        freePreview: bool({ description: "Absent defaults to false; a non-boolean is refused, never coerced." }),
        contentRef: {
          type: ["string", "null"], maxLength: 500,
          description: "Files-module reference; absent or null means none, otherwise trimmed non-empty <= 500 chars.",
        },
      },
    }, "Only the named fields are read; unknown fields are ignored."),
    responses: {
      "201": ok("The created active lesson.", learnLesson),
      "400": err("400 VALIDATION — slug/title/kind/position/durationSec/freePreview/contentRef bound violated."),
      "403": err("403 PERMISSION_DENIED (tenant gate) or FORBIDDEN (not the owner/admin)."),
      "404": err("404 NOT_FOUND — unknown/other-tenant course."),
      "409": err("409 CONFLICT (slug or position already used in the course) or INVALID_TRANSITION (archived course)."),
      "503": err("503 MODULE_DISABLED — learning kill switch is off."),
    },
  },

  "GET /api/v1/learning/courses/:id/lessons": {
    summary: "List a course's active lessons with lock/completion flags",
    responses: {
      "200": ok("Active lessons in position order (a bare array, not a page). contentRef is null while locked.", {
        type: "array", items: learnLessonView,
      }),
      "403": err("403 PERMISSION_DENIED — tenant gate / not a tenant member."),
      "404": err("404 NOT_FOUND — unknown/other-tenant course, or an unpublished course the caller does not own."),
      "503": err("503 MODULE_DISABLED — learning kill switch is off."),
    },
  },

  "POST /api/v1/learning/courses/:id/enroll": {
    summary: "Enrol the caller in a published course",
    parameters: [{
      name: "Idempotency-Key", in: "header", required: false,
      description:
        "Optional here (unlike money writes): when sent, 8-200 chars " +
        "after trimming, and the body idempotencyKey wins over the " +
        "header. Same key + same course replays the original result; " +
        "same key + different course is 409 CONFLICT.",
      schema: { type: "string", minLength: 8, maxLength: 200 },
    }],
    requestBody: jsonBody({
      type: "object",
      properties: {
        idempotencyKey: str({
          minLength: 8, maxLength: 200,
          description: "Optional; trimmed length 8-200. A null/non-string value is 400 VALIDATION, not ignored.",
        }),
      },
    }, "Only idempotencyKey is read. Re-enrolling while active/" +
       "completed returns the existing enrollment unchanged (still " +
       "201); a dropped enrollment is reactivated in place."),
    responses: {
      "201": ok("The caller's enrollment (new, reactivated, or the existing one unchanged).", learnEnrollment),
      "400": err("400 VALIDATION — idempotency key outside 8-200 chars."),
      "402": err("402 PAYMENT_REQUIRED — priced course and no verified entitlement from the payments side; this module never marks anything paid itself."),
      "403": err("403 PERMISSION_DENIED (tenant gate) or FORBIDDEN (guardian role cannot enrol)."),
      "404": err("404 NOT_FOUND — unknown/other-tenant course, or the course is not published."),
      "409": err("409 CONFLICT — idempotency key reused for a different course."),
      "422": err("422 PREREQUISITE_NOT_MET — a prerequisite course is not completed by the caller."),
      "503": err("503 MODULE_DISABLED — learning kill switch is off."),
    },
  },

  "GET /api/v1/learning/my-enrollments": {
    summary: "List the caller's enrollments in the bound tenant",
    parameters: learnPageParams,
    responses: {
      "200": ok("A page of the caller's own enrollments, oldest first.", learnPage(learnEnrollment)),
      "400": err("400 VALIDATION — limit/offset invalid (see parameters)."),
      "403": err("403 PERMISSION_DENIED — tenant gate / not a tenant member."),
      "503": err("503 MODULE_DISABLED — learning kill switch is off."),
    },
  },

  "GET /api/v1/learning/enrollments/:id/progress": {
    summary: "Progress view for one enrollment",
    responses: {
      "200": ok("Counts/percent derived from active lessons and completed ids; nextLessonId is the first incomplete active lesson or null.", learnProgress),
      "403": err("403 PERMISSION_DENIED — tenant gate / not a tenant member."),
      "404": err("404 NOT_FOUND — unknown/other-tenant enrollment, or another learner's (indistinguishable; admins may read any in the tenant)."),
      "503": err("503 MODULE_DISABLED — learning kill switch is off."),
    },
  },

  "POST /api/v1/learning/enrollments/:id/lessons/:lessonId/complete": {
    summary: "Mark a lesson complete for the caller's enrollment",
    requestBody: jsonBody({
      type: "object",
      properties: {
        activityDate: str({
          format: "date", pattern: "^[0-9]{4}-[0-9]{2}-[0-9]{2}$",
          description:
            "Learner-local YYYY-MM-DD (real calendar date, at most one " +
            "day ahead of UTC); absent defaults to today UTC, null is " +
            "400 VALIDATION. Drives the streak calculation.",
        }),
      },
    }, "Only activityDate is read. Completing an already-completed " +
       "lesson is an idempotent no-op (no double XP)."),
    responses: {
      "200": ok("The progress view after completion (+10 XP on first completion; may auto-complete the enrollment).", learnProgress),
      "400": err("400 VALIDATION — activityDate malformed, not a real date, or too far in the future."),
      "403": err("403 PERMISSION_DENIED (tenant gate) or FORBIDDEN (not the enrollment's learner, incl. admins recording for others)."),
      "404": err("404 NOT_FOUND — unknown/other-tenant enrollment or lesson, or the lesson is archived/not in this course."),
      "409": err("409 INVALID_TRANSITION — a dropped enrollment cannot record progress."),
      "422": err("422 PREREQUISITE_NOT_MET — sequential course and an earlier lesson is incomplete."),
      "503": err("503 MODULE_DISABLED — learning kill switch is off."),
    },
  },

});
