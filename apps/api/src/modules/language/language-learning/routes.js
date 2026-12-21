// Language-learning API surface (steps 311-315). Pure handler factory;
// shared wiring/OpenAPI/RBAC are the Coordinator's — not claimed live
// until wired. Actor, tenant, role and child/age claims come from the
// host session argument, never body/query: any role/tenantId/status/
// level/score/ageYears in the payload is dropped by the field
// whitelists before the service sees it.
import { errorBody, LanguageLearningError } from "./errors.js";
import {
  screenForLanguageChoice, screenForPath, screenForPaths,
  screenForLookup, screenForPronunciation, screenForVocabAttempt,
} from "./screen.js";

export const LANGUAGE_LEARNING_ROUTES = Object.freeze([
  "POST /api/learning/language/paths",
  "GET /api/learning/language/paths",
  "GET /api/learning/language/path",
  "GET /api/learning/language/path/screen",
  "GET /api/learning/language/paths/{id}",
  "POST /api/learning/language/paths/{id}/units",
  "POST /api/learning/language/paths/{id}/units/{unitId}/lessons",
  "POST /api/learning/language/paths/{id}/publish",
  "POST /api/learning/language/paths/{id}/archive",
  "POST /api/learning/language/paths/{id}/enroll",
  "POST /api/learning/language/paths/{id}/drop",
  "POST /api/learning/language/lessons/{id}/complete",
  "POST /api/learning/language/pronunciation",
  "POST /api/learning/language/vocab-attempts",
  "GET /api/learning/language/lookup",
  "GET /api/learning/language/paths/{id}/summary",
  "GET /api/learning/language/child-level",
  "GET /api/learning/language/quality",
  "GET /api/learning/language/paths/{id}/audit",
  "GET /api/learning/language/paths/{id}/screen",
]);

const ID = "([A-Za-z0-9][A-Za-z0-9._-]{0,127})";
const BASE = "/api/learning/language";
const PATH_PATH = new RegExp(`^${BASE}/paths/${ID}$`);
const ACTION_PATH = new RegExp(
  `^${BASE}/paths/${ID}/(units|publish|archive|enroll|drop|summary|audit|screen)$`);
const LESSONS_PATH = new RegExp(`^${BASE}/paths/${ID}/units/${ID}/lessons$`);
const COMPLETE_PATH = new RegExp(`^${BASE}/lessons/${ID}/complete$`);

const pick = (body, fields) => Object.fromEntries(
  fields.filter((f) => body?.[f] !== undefined).map((f) => [f, body[f]]));

const PATH_FIELDS = ["slug", "titleBn", "titleEn", "targetLanguage", "sourceLanguage",
  "cefrLevel", "scriptDirection", "childSuitability", "minAge", "idempotencyKey"];

export function createLanguageLearningRoutes(service) {
  return async function handle({ method, path, actor, query = {}, body = {} } = {}) {
    const locale = query.locale === "en" ? "en" : "bn";
    const clean = String(path ?? "").split("?")[0];
    const pathMatch = clean.match(PATH_PATH);
    const actionMatch = clean.match(ACTION_PATH);
    const lessonsMatch = clean.match(LESSONS_PATH);
    const completeMatch = clean.match(COMPLETE_PATH);
    const fixed = new Set([
      `${BASE}/paths`, `${BASE}/path`, `${BASE}/path/screen`,
      `${BASE}/pronunciation`, `${BASE}/vocab-attempts`,
      `${BASE}/lookup`, `${BASE}/child-level`, `${BASE}/quality`,
    ]);
    const known = fixed.has(clean) ||
      Boolean(pathMatch || actionMatch || lessonsMatch || completeMatch);
    try {
      if (method === "POST" && clean === `${BASE}/paths`) {
        const data = service.createPath(actor, pick(body, PATH_FIELDS));
        return { status: data.duplicate ? 200 : 201, body: { data } };
      }
      if (method === "GET" && clean === `${BASE}/paths`) {
        const data = service.listPaths(actor,
          pick(query, ["targetLanguage", "status", "mine"]));
        if (query.format === "screen")
          return { status: 200, body: { html: screenForPaths(data, locale) } };
        return { status: 200, body: { data } };
      }
      if (method === "GET" && clean === `${BASE}/path`)
        return { status: 200, body: { data: service.myPath(actor,
          pick(query, ["targetLanguage"])) } };
      if (method === "GET" && clean === `${BASE}/path/screen`) {
        const data = service.myPath(actor, pick(query, ["targetLanguage"]));
        return { status: 200, body: { html: screenForLanguageChoice(data, locale) } };
      }
      if (method === "GET" && clean === `${BASE}/lookup`) {
        const data = await service.lookup(actor,
          pick(query, ["targetLanguage", "sourceLanguage", "term"]));
        if (query.format === "screen")
          return { status: 200, body: { html: screenForLookup(data, locale) } };
        return { status: 200, body: { data } };
      }
      if (method === "GET" && clean === `${BASE}/child-level`)
        return { status: 200, body: { data: service.childLevel(actor,
          pick(query, ["childId"])) } };
      if (method === "GET" && clean === `${BASE}/quality`)
        return { status: 200, body: { data: await service.quality(actor) } };
      if (method === "POST" && clean === `${BASE}/pronunciation`) {
        const data = await service.recordPronunciation(actor,
          pick(body, ["lessonId", "targetRef", "audioRef", "micDenied", "clientAttemptId"]));
        if (query.format === "screen")
          return { status: 201, body: { html: screenForPronunciation(data, locale), data } };
        return { status: 201, body: { data } };
      }
      if (method === "POST" && clean === `${BASE}/vocab-attempts`) {
        const data = await service.recordVocabAttempt(actor,
          pick(body, ["lessonId", "refId", "answer", "clientAttemptId"]));
        if (query.format === "screen")
          return { status: 201, body: { html: screenForVocabAttempt(data, locale), data } };
        return { status: 201, body: { data } };
      }
      if (completeMatch && method === "POST")
        return { status: 200, body: { data: await service.completeLesson(
          actor, completeMatch[1], pick(body, ["evidenceRef", "idempotencyKey"])) } };
      if (pathMatch && method === "GET")
        return { status: 200, body: { data: service.getPath(actor, pathMatch[1]) } };
      if (lessonsMatch && method === "POST")
        return { status: 201, body: { data: service.addLesson(
          actor, lessonsMatch[1], lessonsMatch[2],
          pick(body, ["titleBn", "titleEn", "position", "kind", "contentRefs"])) } };
      if (actionMatch) {
        const [, id, action] = actionMatch;
        if (method === "POST" && action === "units")
          return { status: 201, body: { data: service.addUnit(actor, id,
            pick(body, ["titleBn", "titleEn", "position", "cefr"])) } };
        if (method === "POST" && action === "publish")
          return { status: 200, body: { data: await service.publishPath(
            actor, id, pick(body, ["expectedVersion"])) } };
        if (method === "POST" && action === "archive")
          return { status: 200, body: { data: service.archivePath(
            actor, id, pick(body, ["expectedVersion"])) } };
        if (method === "POST" && action === "enroll") {
          const data = await service.enroll(actor, id, pick(body, ["idempotencyKey"]));
          return { status: data.duplicate ? 200 : 201, body: { data } };
        }
        if (method === "POST" && action === "drop")
          return { status: 200, body: { data: service.drop(actor, id) } };
        if (method === "GET" && action === "summary")
          return { status: 200, body: { data: service.summary(actor, id) } };
        if (method === "GET" && action === "audit")
          return { status: 200, body: { data: service.listAudit(actor, id) } };
        if (method === "GET" && action === "screen")
          return { status: 200, body: {
            html: screenForPath(service.getPath(actor, id), locale) } };
      }
      if (known) return { status: 405, body: errorBody("METHOD_NOT_ALLOWED") };
      return { status: 404, body: errorBody("NOT_FOUND") };
    } catch (e) {
      if (e instanceof LanguageLearningError)
        return { status: e.status, body: errorBody(e.code, e.extra) };
      throw e;
    }
  };
}
