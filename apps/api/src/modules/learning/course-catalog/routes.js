// Course-catalog API surface (step 288). Pure handler; shared
// wiring/OpenAPI are the Coordinator's — not claimed live until wired.
// Actor, tenant, role and child/age claims come from the host session
// argument, never body/query: any role/tenantId/status/learnerCount/
// rating in the payload is dropped by the field whitelists before the
// service sees it.
import { errorBody, CourseCatalogError } from "./errors.js";
import { screenForCourse, screenForCourses } from "./screen.js";

export const COURSE_CATALOG_ROUTES = Object.freeze([
  "POST /api/course-catalog/courses",
  "GET /api/course-catalog/courses",
  "GET /api/course-catalog/courses/{id}",
  "PATCH /api/course-catalog/courses/{id}",
  "POST /api/course-catalog/courses/{id}/modules",
  "DELETE /api/course-catalog/courses/{id}/modules/{moduleId}",
  "POST /api/course-catalog/courses/{id}/modules/{moduleId}/lessons",
  "DELETE /api/course-catalog/courses/{id}/modules/{moduleId}/lessons/{lessonId}",
  "POST /api/course-catalog/courses/{id}/submit",
  "POST /api/course-catalog/courses/{id}/withdraw",
  "POST /api/course-catalog/courses/{id}/review",
  "POST /api/course-catalog/courses/{id}/price",
  "POST /api/course-catalog/courses/{id}/enrollment-toggle",
  "POST /api/course-catalog/courses/{id}/archive",
  "POST /api/course-catalog/courses/{id}/edition",
  "POST /api/course-catalog/courses/{id}/transfer",
  "POST /api/course-catalog/courses/{id}/enroll",
  "POST /api/course-catalog/courses/{id}/drop",
  "POST /api/course-catalog/courses/{id}/lessons/{lessonId}/complete",
  "GET /api/course-catalog/courses/{id}/reviews",
  "GET /api/course-catalog/courses/{id}/versions",
  "GET /api/course-catalog/courses/{id}/audit",
  "GET /api/course-catalog/courses/{id}/screen",
  "GET /api/course-catalog/my-enrollments",
]);

const ID = "([A-Za-z0-9][A-Za-z0-9._-]{0,127})";
const COURSE_PATH = new RegExp(`^/api/course-catalog/courses/${ID}$`);
const ACTION_PATH = new RegExp(
  `^/api/course-catalog/courses/${ID}/(modules|submit|withdraw|review|price|enrollment-toggle|archive|edition|transfer|enroll|drop|reviews|versions|audit|screen)$`);
const MODULE_PATH = new RegExp(`^/api/course-catalog/courses/${ID}/modules/${ID}$`);
const LESSONS_PATH = new RegExp(`^/api/course-catalog/courses/${ID}/modules/${ID}/lessons$`);
const LESSON_PATH = new RegExp(`^/api/course-catalog/courses/${ID}/modules/${ID}/lessons/${ID}$`);
const COMPLETE_PATH = new RegExp(`^/api/course-catalog/courses/${ID}/lessons/${ID}/complete$`);

const pick = (body, fields) => Object.fromEntries(
  fields.filter((f) => body?.[f] !== undefined).map((f) => [f, body[f]]));

const COURSE_FIELDS = ["slug", "titleBn", "titleEn", "descriptionBn", "descriptionEn",
  "subject", "level", "institutionType", "coverRef", "priceMinor", "currency",
  "childSuitability", "minAge", "idempotencyKey"];
const UPDATE_FIELDS = ["titleBn", "titleEn", "descriptionBn", "descriptionEn", "subject",
  "level", "institutionType", "coverRef", "childSuitability", "minAge", "expectedVersion"];

export function createCourseCatalogRoutes(service) {
  return async function handle({ method, path, actor, query = {}, body = {} } = {}) {
    const locale = query.locale === "en" ? "en" : "bn";
    const clean = String(path ?? "").split("?")[0];
    const courseMatch = clean.match(COURSE_PATH);
    const actionMatch = clean.match(ACTION_PATH);
    const moduleMatch = clean.match(MODULE_PATH);
    const lessonsMatch = clean.match(LESSONS_PATH);
    const lessonMatch = clean.match(LESSON_PATH);
    const completeMatch = clean.match(COMPLETE_PATH);
    const known = clean === "/api/course-catalog/courses" ||
      clean === "/api/course-catalog/my-enrollments" ||
      Boolean(courseMatch || actionMatch || moduleMatch || lessonsMatch || lessonMatch || completeMatch);
    try {
      if (method === "POST" && clean === "/api/course-catalog/courses") {
        const data = service.createCourse(actor, pick(body, COURSE_FIELDS));
        return { status: data.duplicate ? 200 : 201, body: { data } };
      }
      if (method === "GET" && clean === "/api/course-catalog/courses") {
        const data = service.listCourses(actor, pick(query, ["status", "subject", "mine"]));
        if (query.format === "screen")
          return { status: 200, body: { html: screenForCourses(data, locale) } };
        return { status: 200, body: { data } };
      }
      if (method === "GET" && clean === "/api/course-catalog/my-enrollments")
        return { status: 200, body: { data: service.myEnrollments(actor) } };
      if (courseMatch && method === "GET")
        return { status: 200, body: { data: service.getCourse(actor, courseMatch[1]) } };
      if (courseMatch && method === "PATCH")
        return { status: 200, body: { data: service.updateCourse(actor, courseMatch[1], pick(body, UPDATE_FIELDS)) } };
      if (lessonsMatch && method === "POST")
        return { status: 201, body: { data: service.addLesson(actor, lessonsMatch[1], lessonsMatch[2],
          pick(body, ["titleBn", "titleEn", "kind", "position", "freePreview", "contentRef"])) } };
      if (lessonMatch && method === "DELETE")
        return { status: 200, body: { data: service.removeLesson(actor, lessonMatch[1], lessonMatch[2], lessonMatch[3]) } };
      if (moduleMatch && method === "DELETE")
        return { status: 200, body: { data: service.removeModule(actor, moduleMatch[1], moduleMatch[2]) } };
      if (completeMatch && method === "POST")
        return { status: 200, body: { data: service.markLessonComplete(actor, completeMatch[1], completeMatch[2]) } };
      if (actionMatch) {
        const [, id, action] = actionMatch;
        if (method === "POST" && action === "modules")
          return { status: 201, body: { data: service.addModule(actor, id, pick(body, ["titleBn", "titleEn", "position"])) } };
        if (method === "POST" && action === "submit")
          return { status: 200, body: { data: service.submitForReview(actor, id, pick(body, ["expectedVersion"])) } };
        if (method === "POST" && action === "withdraw")
          return { status: 200, body: { data: service.withdrawReview(actor, id) } };
        if (method === "POST" && action === "review")
          return { status: 200, body: { data: service.reviewCourse(actor, id, pick(body, ["decision", "reason", "expectedVersion"])) } };
        if (method === "POST" && action === "price")
          return { status: 200, body: { data: service.setPrice(actor, id, pick(body, ["priceMinor", "currency", "expectedVersion"])) } };
        if (method === "POST" && action === "enrollment-toggle")
          return { status: 200, body: { data: service.setEnrollmentOpen(actor, id, pick(body, ["open"])) } };
        if (method === "POST" && action === "archive")
          return { status: 200, body: { data: service.archiveCourse(actor, id, pick(body, ["expectedVersion"])) } };
        if (method === "POST" && action === "edition")
          return { status: 201, body: { data: service.createEdition(actor, id, pick(body, ["slug"])) } };
        if (method === "POST" && action === "transfer")
          return { status: 200, body: { data: service.transferOwnership(actor, id, pick(body, ["newOwnerId", "reason"])) } };
        if (method === "POST" && action === "enroll") {
          const data = await service.enroll(actor, id, pick(body, ["idempotencyKey"]));
          return { status: data.duplicate ? 200 : 201, body: { data } };
        }
        if (method === "POST" && action === "drop")
          return { status: 200, body: { data: service.dropEnrollment(actor, id) } };
        if (method === "GET" && action === "reviews")
          return { status: 200, body: { data: service.listReviews(actor, id) } };
        if (method === "GET" && action === "versions")
          return { status: 200, body: { data: service.listVersions(actor, id) } };
        if (method === "GET" && action === "audit")
          return { status: 200, body: { data: service.listAudit(actor, id) } };
        if (method === "GET" && action === "screen")
          return { status: 200, body: { html: screenForCourse(service.getCourse(actor, id), locale) } };
      }
      if (known) return { status: 405, body: errorBody("METHOD_NOT_ALLOWED") };
      return { status: 404, body: errorBody("NOT_FOUND") };
    } catch (e) {
      if (e instanceof CourseCatalogError)
        return { status: e.status, body: errorBody(e.code, e.extra) };
      throw e;
    }
  };
}
