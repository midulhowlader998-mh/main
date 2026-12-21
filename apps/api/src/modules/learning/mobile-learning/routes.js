// Mobile-learning API surface (step 358). Pure handler factory;
// shared wiring/OpenAPI are the Coordinator's — not claimed live
// until wired. Actor, tenant and role come from the host session
// argument, never body/query: any tenantId/role/completed claim
// outside the whitelisted event fields is dropped before the
// service sees it. The device binding token travels in the
// x-device-token header (reads) or the whitelisted body field
// (writes); it is never echoed back.
import { errorBody, MobileLearningError } from "./errors.js";
import {
  screenForMobileHome, screenForMobileLesson, screenForSyncStatus,
  screenForMobileError,
} from "./screen.js";

export const MOBILE_LEARNING_ROUTES = Object.freeze([
  "GET /api/learning/mobile/home",
  "GET /api/learning/lessons/{id}/mobile",
  "POST /api/learning/mobile/progress",
  "POST /api/learning/mobile/devices",
  "GET /api/learning/mobile/devices",
  "DELETE /api/learning/mobile/devices/{deviceId}",
  "PUT /api/learning/mobile/preferences",
  "POST /api/learning/mobile/sync",
  "GET /api/learning/mobile/sync/status",
  "POST /api/learning/mobile/push/subscribe",
]);
const ID = "([A-Za-z0-9][A-Za-z0-9._-]{0,127})";
const LESSON_PATH = new RegExp(`^/api/learning/lessons/${ID}/mobile$`);
const DEVICE_PATH = new RegExp(`^/api/learning/mobile/devices/${ID}$`);

const pick = (body, fields) => Object.fromEntries(
  fields.filter((f) => body?.[f] !== undefined).map((f) => [f, body[f]]));

const EVENT_FIELDS = ["clientEventId", "lessonId", "clientSeq",
  "positionSeconds", "completed", "clientTime"];
const cleanEvent = (e) => (e && typeof e === "object" ? pick(e, EVENT_FIELDS) : e);

export function createMobileLearningRoutes(service) {
  return async function handle(
    { method, path, actor, query = {}, body = {}, headers = {} } = {}) {
    const locale = query.locale === "en" ? "en" : "bn";
    const clean = String(path ?? "").split("?")[0];
    const lessonMatch = clean.match(LESSON_PATH);
    const deviceMatch = clean.match(DEVICE_PATH);
    const known = MOBILE_LEARNING_ROUTES.some((r) => r.endsWith(` ${clean}`)) ||
      Boolean(lessonMatch || deviceMatch);
    const deviceToken = headers["x-device-token"] ?? body?.deviceToken;
    try {
      if (method === "GET" && clean === "/api/learning/mobile/home") {
        const data = await service.getHome(actor, {
          ...pick(query, ["learnerId", "deviceId", "connection"]),
          width: query.width !== undefined ? Number(query.width) : undefined,
          deviceToken,
        });
        if (query.format === "screen")
          return { status: 200, body: { html: screenForMobileHome(data, locale) } };
        return { status: 200, body: { data } };
      }
      if (lessonMatch && method === "GET") {
        const data = await service.getLesson(actor, lessonMatch[1], {
          ...pick(query, ["deviceId", "connection"]),
          width: query.width !== undefined ? Number(query.width) : undefined,
          deviceToken,
        });
        if (query.format === "screen")
          return { status: 200, body: { html: screenForMobileLesson(data, locale) } };
        return { status: 200, body: { data } };
      }
      if (method === "POST" && clean === "/api/learning/mobile/progress") {
        const data = await service.submitProgress(actor, {
          ...pick(body, ["deviceId", ...EVENT_FIELDS]), deviceToken,
        });
        const status = data.status === "applied" ? 201
          : data.status === "pending" ? 202
          : data.status === "conflict" ? 409
          : data.status === "rejected" ? 422 : 200;
        return { status, body: { data } };
      }
      if (method === "POST" && clean === "/api/learning/mobile/devices") {
        const data = await service.registerDevice(actor,
          pick(body, ["deviceId", "label", "idempotencyKey"]));
        return { status: data.duplicate ? 200 : 201, body: { data } };
      }
      if (method === "GET" && clean === "/api/learning/mobile/devices") {
        const data = await service.listDevices(actor);
        return { status: 200, body: { data } };
      }
      if (deviceMatch && method === "DELETE") {
        const data = await service.revokeDevice(actor, deviceMatch[1]);
        return { status: 200, body: { data } };
      }
      if (method === "PUT" && clean === "/api/learning/mobile/preferences") {
        const data = await service.updatePreferences(actor, {
          ...pick(body, ["deviceId", "locale", "dataSaver", "textScale",
            "reduceMotion"]),
          deviceToken,
        });
        return { status: 200, body: { data } };
      }
      if (method === "POST" && clean === "/api/learning/mobile/sync") {
        const events = Array.isArray(body?.events)
          ? body.events.map(cleanEvent) : body?.events;
        const data = await service.sync(actor, {
          deviceId: body?.deviceId, deviceToken, events,
        });
        return { status: 200, body: { data } };
      }
      if (method === "GET" && clean === "/api/learning/mobile/sync/status") {
        const data = await service.getSyncStatus(actor, {
          deviceId: query.deviceId, deviceToken,
        });
        if (query.format === "screen")
          return { status: 200, body: { html: screenForSyncStatus(data, locale) } };
        return { status: 200, body: { data } };
      }
      if (method === "POST" && clean === "/api/learning/mobile/push/subscribe") {
        const data = await service.subscribePush(actor, {
          ...pick(body, ["deviceId", "pushToken"]), deviceToken,
        });
        return { status: 200, body: { data } };
      }
      if (known) return { status: 405, body: errorBody("METHOD_NOT_ALLOWED") };
      return { status: 404, body: errorBody("NOT_FOUND") };
    } catch (e) {
      if (e instanceof MobileLearningError) {
        if (query.format === "screen" && e.status >= 500)
          return { status: e.status,
            body: { html: screenForMobileError(locale), ...errorBody(e.code, e.extra) } };
        return { status: e.status, body: errorBody(e.code, e.extra) };
      }
      throw e;
    }
  };
}
