// Lesson-experience API surface (step 293). Pure handler; shared
// wiring/OpenAPI are the Coordinator's — not claimed live until wired.
// Actor, tenant, role and child/age claims come from the host session
// argument, never body/query: any role/tenantId/status/completed/
// score in the payload is dropped by the field whitelists before the
// service sees it.
import { errorBody, LessonError } from "./errors.js";
import { screenForLesson, screenForLessons } from "./screen.js";

export const LESSON_ROUTES = Object.freeze([
  "POST /api/lesson-experiences",
  "GET /api/lesson-experiences",
  "GET /api/lesson-experiences/{id}",
  "PATCH /api/lesson-experiences/{id}",
  "POST /api/lesson-experiences/{id}/blocks",
  "PATCH /api/lesson-experiences/{id}/blocks/{blockId}",
  "DELETE /api/lesson-experiences/{id}/blocks/{blockId}",
  "POST /api/lesson-experiences/{id}/blocks/reorder",
  "POST /api/lesson-experiences/{id}/blocks/{blockId}/media",
  "POST /api/lesson-experiences/{id}/prerequisites",
  "POST /api/lesson-experiences/{id}/publish",
  "POST /api/lesson-experiences/{id}/archive",
  "POST /api/lesson-experiences/{id}/revision",
  "GET /api/lesson-experiences/{id}/preview",
  "POST /api/lesson-experiences/{id}/progress",
  "GET /api/lesson-experiences/{id}/versions",
  "GET /api/lesson-experiences/{id}/audit",
  "GET /api/lesson-experiences/{id}/screen",
  "GET /api/lesson-experiences/my-progress",
]);

const ID = "([A-Za-z0-9][A-Za-z0-9._-]{0,127})";
const EXP_PATH = new RegExp(`^/api/lesson-experiences/${ID}$`);
const ACTION_PATH = new RegExp(
  `^/api/lesson-experiences/${ID}/(blocks|prerequisites|publish|archive|revision|preview|progress|versions|audit|screen)$`);
const REORDER_PATH = new RegExp(`^/api/lesson-experiences/${ID}/blocks/reorder$`);
const BLOCK_PATH = new RegExp(`^/api/lesson-experiences/${ID}/blocks/${ID}$`);
const MEDIA_PATH = new RegExp(`^/api/lesson-experiences/${ID}/blocks/${ID}/media$`);

const pick = (body, fields) => Object.fromEntries(
  fields.filter((f) => body?.[f] !== undefined).map((f) => [f, body[f]]));

const CREATE_FIELDS = ["courseId", "lessonId", "titleBn", "titleEn",
  "childSuitability", "minAge", "completionType", "completionPercent",
  "watchThresholdPercent", "passPercent", "idempotencyKey"];
const UPDATE_FIELDS = ["titleBn", "titleEn", "childSuitability", "minAge",
  "completionType", "completionPercent", "watchThresholdPercent",
  "passPercent", "expectedVersion"];
const BLOCK_FIELDS = ["type", "titleBn", "titleEn", "position", "required",
  "freePreview", "durationSec", "bodyBn", "bodyEn", "mediaRef",
  "exerciseRef", "externalUrl", "sourceAttribution", "rightsDeclaration",
  "expectedVersion"];
const PROGRESS_FIELDS = ["blockId", "readConfirmed", "watchedPercent", "attemptRef"];

export function createLessonRoutes(service) {
  return async function handle({ method, path, actor, query = {}, body = {} } = {}) {
    const locale = query.locale === "en" ? "en" : "bn";
    const clean = String(path ?? "").split("?")[0];
    const expMatch = clean.match(EXP_PATH);
    const actionMatch = clean.match(ACTION_PATH);
    const reorderMatch = clean.match(REORDER_PATH);
    const blockMatch = clean.match(BLOCK_PATH);
    const mediaMatch = clean.match(MEDIA_PATH);
    const known = clean === "/api/lesson-experiences" ||
      clean === "/api/lesson-experiences/my-progress" ||
      Boolean(expMatch || actionMatch || reorderMatch || blockMatch || mediaMatch);
    try {
      if (method === "POST" && clean === "/api/lesson-experiences") {
        const data = service.createExperience(actor, pick(body, CREATE_FIELDS));
        return { status: data.duplicate ? 200 : 201, body: { data } };
      }
      if (method === "GET" && clean === "/api/lesson-experiences") {
        const data = await service.listExperiences(
          actor, pick(query, ["courseId", "status", "mine"]));
        if (query.format === "screen")
          return { status: 200, body: { html: screenForLessons(data, locale) } };
        return { status: 200, body: { data } };
      }
      if (method === "GET" && clean === "/api/lesson-experiences/my-progress")
        return { status: 200, body: { data: service.myProgress(actor) } };
      if (expMatch && method === "GET")
        return { status: 200, body: { data: await service.getExperience(actor, expMatch[1]) } };
      if (expMatch && method === "PATCH")
        return { status: 200, body: { data: service.updateExperience(
          actor, expMatch[1], pick(body, UPDATE_FIELDS)) } };
      if (reorderMatch && method === "POST")
        return { status: 200, body: { data: service.reorderBlocks(
          actor, reorderMatch[1], pick(body, ["orderedBlockIds", "expectedVersion"])) } };
      if (mediaMatch && method === "POST")
        return { status: 200, body: { data: await service.resolveMedia(
          actor, mediaMatch[1], mediaMatch[2]) } };
      if (blockMatch && method === "PATCH")
        return { status: 200, body: { data: service.updateBlock(
          actor, blockMatch[1], blockMatch[2], pick(body, BLOCK_FIELDS)) } };
      if (blockMatch && method === "DELETE")
        return { status: 200, body: { data: service.removeBlock(
          actor, blockMatch[1], blockMatch[2]) } };
      if (actionMatch) {
        const [, id, action] = actionMatch;
        if (method === "POST" && action === "blocks")
          return { status: 201, body: { data: service.addBlock(
            actor, id, pick(body, BLOCK_FIELDS)) } };
        if (method === "POST" && action === "prerequisites")
          return { status: 200, body: { data: service.setPrerequisites(
            actor, id, pick(body, ["prerequisiteLessonIds", "expectedVersion"])) } };
        if (method === "POST" && action === "publish")
          return { status: 200, body: { data: service.publish(
            actor, id, pick(body, ["expectedVersion"])) } };
        if (method === "POST" && action === "archive")
          return { status: 200, body: { data: service.archive(
            actor, id, pick(body, ["expectedVersion"])) } };
        if (method === "POST" && action === "revision")
          return { status: 201, body: { data: service.createRevision(actor, id) } };
        if (method === "GET" && action === "preview")
          return { status: 200, body: { data: service.preview(actor, id) } };
        if (method === "POST" && action === "progress")
          return { status: 200, body: { data: await service.recordProgress(
            actor, id, pick(body, PROGRESS_FIELDS)) } };
        if (method === "GET" && action === "versions")
          return { status: 200, body: { data: service.listVersions(actor, id) } };
        if (method === "GET" && action === "audit")
          return { status: 200, body: { data: service.listAudit(actor, id) } };
        if (method === "GET" && action === "screen")
          return { status: 200, body: { html: screenForLesson(
            await service.getExperience(actor, id), locale) } };
      }
      if (known) return { status: 405, body: errorBody("METHOD_NOT_ALLOWED") };
      return { status: 404, body: errorBody("NOT_FOUND") };
    } catch (e) {
      if (e instanceof LessonError)
        return { status: e.status, body: errorBody(e.code, e.extra) };
      throw e;
    }
  };
}
