/**
 * courses core-route OpenAPI schema overrides (11 operations).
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


const coursesCourse = obj(
  ["id", "slug", "title", "description", "instructorId", "status",
   "priceMinor", "currency", "level", "language", "maxEnrolments",
   "enrolmentOpensAt", "enrolmentClosesAt", "accessDurationDays",
   "certificateEnabled", "sequential", "prerequisiteCourseIds",
   "createdAt", "updatedAt", "publishedAt"],
  {
    id: str(), slug: str(), title: str(), description: nullableStr(),
    instructorId: str(),
    status: { type: "string", enum: ["draft", "published", "archived"] },
    priceMinor: int({ minimum: 0, maximum: MAX_SAFE }),
    currency: nullableStr({ pattern: "^[A-Z]{3}$", description: "Null exactly when the course is free." }),
    level: nullableStr(), language: nullableStr(),
    maxEnrolments: { type: ["integer", "null"], minimum: 1 },
    enrolmentOpensAt: nullableDateTime(), enrolmentClosesAt: nullableDateTime(),
    accessDurationDays: { type: ["integer", "null"], minimum: 1, maximum: 36500 },
    certificateEnabled: bool(), sequential: bool(),
    prerequisiteCourseIds: { type: "array", items: str() },
    createdAt: dateTime(), updatedAt: dateTime(), publishedAt: nullableDateTime(),
    duplicateDelivery: {
      type: "boolean", const: true,
      description: "Present only when publish/enrol replayed an already-done state instead of changing anything.",
    },
  },
);
const coursesLesson = obj(
  ["id", "courseId", "title", "position", "type", "required", "preview",
   "status", "durationSeconds", "contentRef", "passScorePercent",
   "createdAt", "updatedAt"],
  {
    id: str(), courseId: str(), title: str(),
    position: int({ minimum: 1, maximum: MAX_SAFE }),
    type: { type: "string", enum: ["video", "text", "quiz", "file", "live"] },
    required: bool(), preview: bool(),
    status: { type: "string", enum: ["draft", "published"] },
    durationSeconds: { type: ["integer", "null"], minimum: 1, maximum: 604800 },
    contentRef: nullableStr(),
    passScorePercent: { type: ["number", "null"], minimum: 0, maximum: 100 },
    createdAt: dateTime(), updatedAt: dateTime(),
  },
);
const coursesLessonView = obj(
  [...coursesLesson.required, "locked"],
  {
    ...coursesLesson.properties,
    contentRef: nullableStr({
      description: "Null while locked (no active/completed enrolment and not a preview lesson).",
    }),
    locked: bool(),
  },
);
const coursesEnrolment = obj(
  ["id", "courseId", "learnerId", "status", "priceMinorSnapshot",
   "currencySnapshot", "paymentId", "enrolledAt", "expiresAt",
   "completedAt", "suspendedReason", "createdAt", "updatedAt"],
  {
    id: str(), courseId: str(), learnerId: str(),
    status: {
      type: "string",
      enum: ["pending_payment", "active", "suspended", "completed", "expired", "cancelled"],
    },
    priceMinorSnapshot: int({ minimum: 0, maximum: MAX_SAFE }),
    currencySnapshot: nullableStr({ pattern: "^[A-Z]{3}$" }),
    paymentId: nullableStr(),
    enrolledAt: nullableDateTime(), expiresAt: nullableDateTime(),
    completedAt: nullableDateTime(), suspendedReason: nullableStr(),
    createdAt: dateTime(), updatedAt: dateTime(),
    duplicateDelivery: {
      type: "boolean", const: true,
      description: "Present only when an existing active/completed/pending enrolment was returned unchanged.",
    },
  },
);
const coursesOptText = (maxLength, description) => ({
  type: ["string", "null"], maxLength,
  description: description ??
    `Absent or null becomes null; a string is stored as sent (not trimmed, empty allowed), <= ${maxLength} chars.`,
});
const coursesCourseFields = {
  title: str({ minLength: 1, maxLength: 200, description: "Trimmed, non-empty, <= 200 chars." }),
  description: coursesOptText(5000),
  priceMinor: int({
    minimum: 0, maximum: MAX_SAFE,
    description:
      "Safe integer minor units, 0 = free; absent defaults to 0 on " +
      "create. A float/negative/non-number is 400 INVALID_PRICE " +
      "(unmapped code, so the route's default 400), never rounded.",
  }),
  currency: {
    type: ["string", "null"], pattern: "^[A-Z]{3}$",
    description:
      "Required uppercase ISO code when priceMinor > 0; a free course " +
      "must send null or omit it — carrying a currency at price 0 is " +
      "400 INVALID_CURRENCY. Lowercase is refused, never uppercased.",
  },
  level: coursesOptText(50, "Free text (no enum in this module); absent/null becomes null, <= 50 chars, stored untrimmed."),
  language: coursesOptText(20, "Free text; absent/null becomes null, <= 20 chars, stored untrimmed."),
  maxEnrolments: {
    type: ["integer", "null"], minimum: 1, maximum: MAX_SAFE,
    description: "Absent or null means unlimited; otherwise a positive safe integer.",
  },
  enrolmentOpensAt: {
    type: ["string", "null"], format: "date-time",
    description: "Absent/null means no opening bound; a parseable date-time is normalised to ISO, unparseable is 400.",
  },
  enrolmentClosesAt: {
    type: ["string", "null"], format: "date-time",
    description: "Absent/null means no closing bound; must be after enrolmentOpensAt when both are set.",
  },
  accessDurationDays: {
    type: ["integer", "null"], minimum: 1, maximum: 36500,
    description: "Absent or null means access does not expire.",
  },
  certificateEnabled: {
    description:
      "Coerced with Boolean(value): any truthy JSON value enables, " +
      "absent defaults to true on create. Not type-checked.",
  },
  sequential: {
    description:
      "Coerced with Boolean(value): any truthy JSON value enables, " +
      "absent defaults to false on create. Not type-checked.",
  },
};

export const COURSES_OVERRIDES = Object.freeze({
  // ---- courses core (Wave 25) --------------------------------------------
  "GET /api/v1/courses": {
    summary: "Public catalog: published courses only",
    responses: {
      "200": ok("Every published course (no paging, no query parameters are read).", obj(["courses"], {
        courses: { type: "array", items: coursesCourse },
      })),
    },
  },

  "GET /api/v1/courses/by-slug/:slug": {
    summary: "Public course detail by slug (published only)",
    responses: {
      "200": ok("The published course.", coursesCourse),
      "404": err("404 COURSE_NOT_FOUND — unknown slug, or the course is draft/archived (indistinguishable)."),
    },
  },

  "GET /api/v1/courses/mine": {
    summary: "Courses the caller instructs (all statuses)",
    responses: {
      "200": ok("The caller's own courses; no query parameters are read.", obj(["courses"], {
        courses: { type: "array", items: coursesCourse },
      })),
    },
  },

  "GET /api/v1/courses/my-enrolments": {
    summary: "The caller's enrolments",
    responses: {
      "200": ok("The caller's enrolments in every status (expiry refreshed lazily); no query parameters are read.", obj(["enrolments"], {
        enrolments: { type: "array", items: coursesEnrolment },
      })),
    },
  },

  "POST /api/v1/courses": {
    summary: "Create a draft course as the caller (instructor)",
    requestBody: jsonBody({
      type: "object",
      required: ["slug", "title"],
      properties: {
        slug: str({
          maxLength: 120, pattern: "^[a-z0-9]+(?:-[a-z0-9]+)*$",
          description:
            "Lowercase kebab-case, <= 120 chars, checked exactly as " +
            "sent — no trimming or lowercasing in this module.",
        }),
        ...coursesCourseFields,
        prerequisiteCourseIds: {
          type: "array", items: str({ minLength: 1, maxLength: 200 }),
          description:
            "Absent defaults to []; duplicates are de-duplicated, an " +
            "unknown id is 404 COURSE_NOT_FOUND, a non-array is 400. " +
            "Create-only: PATCH ignores this field.",
        },
      },
    }, "Only the named fields are read; actor-naming fields " +
       "(instructorId, actorId, isAdmin) and unknowns are ignored."),
    responses: {
      "201": ok("The created draft course.", coursesCourse),
      "400": err("400 VALIDATION_FAILED / INVALID_PRICE / INVALID_CURRENCY — slug/title/price/currency/date bound violated, closes not after opens, or a free course carrying a currency."),
      "404": err("404 COURSE_NOT_FOUND — a prerequisiteCourseIds entry does not exist."),
      "409": err("409 SLUG_TAKEN — the slug is already in use (any status)."),
      "503": err("503 MODULE_DISABLED — courses kill switch is off."),
    },
  },

  "GET /api/v1/courses/:id": {
    summary: "Get one course (unpublished: instructor/admin only)",
    responses: {
      "200": ok("The course.", coursesCourse),
      "404": err("404 COURSE_NOT_FOUND — unknown id, or a draft/archived course the caller does not instruct (indistinguishable)."),
    },
  },

  "PATCH /api/v1/courses/:id": {
    summary: "Update a course (instructor or platform moderator)",
    requestBody: jsonBody({
      type: "object",
      properties: { ...coursesCourseFields },
    }, "Partial: only named fields change, an empty object is a " +
       "no-op that still bumps updatedAt. slug and " +
       "prerequisiteCourseIds are not picked by the handler and are " +
       "silently ignored, as are unknown fields. Existing enrolments " +
       "keep their price snapshot."),
    responses: {
      "200": ok("The updated course.", coursesCourse),
      "400": err("400 VALIDATION_FAILED / INVALID_PRICE / INVALID_CURRENCY — a sent field violates its bound (incl. price set to 0 without currency: null)."),
      "403": err("403 FORBIDDEN — not the instructor and not a platform moderator."),
      "404": err("404 COURSE_NOT_FOUND — unknown id."),
      "409": err("409 COURSE_ARCHIVED — an archived course cannot be edited."),
      "503": err("503 MODULE_DISABLED — courses kill switch is off."),
    },
  },

  "POST /api/v1/courses/:id/publish": {
    summary: "Publish a draft course (instructor or moderator)",
    requestBody: jsonBody({ type: "object", properties: {} },
      "No body fields are read. Publishing an already-published " +
      "course returns it with duplicateDelivery: true."),
    responses: {
      "200": ok("The published course (duplicateDelivery only on a replay).", coursesCourse),
      "403": err("403 FORBIDDEN — not the instructor and not a platform moderator."),
      "404": err("404 COURSE_NOT_FOUND — unknown id."),
      "409": err("409 COURSE_ARCHIVED — an archived course cannot be re-published."),
      "422": err("422 COURSE_NOT_READY — no published lessons, or none of them required."),
      "503": err("503 MODULE_DISABLED — publishing kill switch is off."),
    },
  },

  "POST /api/v1/courses/:id/lessons": {
    summary: "Add a draft lesson to a course (instructor or moderator)",
    requestBody: jsonBody({
      type: "object",
      required: ["title", "position"],
      properties: {
        title: str({ minLength: 1, maxLength: 200, description: "Trimmed, non-empty, <= 200 chars." }),
        position: int({
          minimum: 1, maximum: MAX_SAFE,
          description: "Positive safe integer; a position already used in the course is 409 POSITION_TAKEN.",
        }),
        type: {
          type: "string", enum: ["video", "text", "quiz", "file", "live"],
          description: "Absent defaults to \"video\"; null is refused.",
        },
        required: {
          description: "Coerced with Boolean(value); absent defaults to true. Not type-checked.",
        },
        preview: {
          description: "Coerced with Boolean(value); absent defaults to false. Not type-checked.",
        },
        durationSeconds: {
          type: ["integer", "null"], minimum: 1, maximum: 604800,
          description: "Absent or null means unknown; otherwise a positive integer <= 7 days.",
        },
        contentRef: coursesOptText(2000),
        passScorePercent: {
          type: ["number", "null"], minimum: 0, maximum: 100,
          description: "Absent or null means none; a quiz lesson needs one before it can publish.",
        },
      },
    }, "Only the named fields are read; unknown fields are ignored."),
    responses: {
      "201": ok("The created draft lesson.", coursesLesson),
      "400": err("400 VALIDATION_FAILED — title/position/type/duration/contentRef/passScore bound violated."),
      "403": err("403 FORBIDDEN — not the instructor and not a platform moderator."),
      "404": err("404 COURSE_NOT_FOUND — unknown course id."),
      "409": err("409 POSITION_TAKEN (position in use) or COURSE_ARCHIVED (cannot add lessons)."),
      "503": err("503 MODULE_DISABLED — courses kill switch is off."),
    },
  },

  "GET /api/v1/courses/:id/lessons": {
    summary: "List a course's lessons with the paid gate applied",
    parameters: [
      queryParam("includeDrafts", { type: "string", enum: ["true", "false"] },
        "Only the exact string \"true\" includes draft lessons (instructor/moderator only, else 403); every other value is treated as false, never an error."),
    ],
    responses: {
      "200": ok("Lessons in position order; contentRef is null and locked true without access or preview.", obj(["lessons"], {
        lessons: { type: "array", items: coursesLessonView },
      })),
      "403": err("403 FORBIDDEN — includeDrafts=true from a non-instructor."),
      "404": err("404 COURSE_NOT_FOUND — unknown id, or an unpublished course the caller does not instruct."),
    },
  },

  "POST /api/v1/courses/:id/enrol": {
    summary: "Enrol the caller (free: active, paid: pending_payment)",
    requestBody: jsonBody({ type: "object", properties: {} },
      "No body fields are read — the learner is the session account. " +
      "A paid course enrols as pending_payment and grants nothing " +
      "until payment is verified elsewhere; this route never marks " +
      "anything paid. Re-enrolling while active/completed/" +
      "pending_payment returns the existing enrolment with " +
      "duplicateDelivery: true (still 201)."),
    responses: {
      "201": ok("The enrolment with its price snapshot.", coursesEnrolment),
      "400": err("400 VALIDATION_FAILED — the instructor cannot enrol in their own course."),
      "404": err("404 COURSE_NOT_FOUND — unknown course id."),
      "409": err("409 ENROLMENT_BLOCKED — an existing enrolment is suspended/expired and must be resolved first."),
      "422": err("422 COURSE_NOT_PUBLISHED / ENROLMENT_NOT_OPEN / ENROLMENT_CLOSED / COURSE_FULL / PREREQUISITE_NOT_MET."),
      "503": err("503 MODULE_DISABLED — enrolment kill switch is off."),
    },
  },

});
