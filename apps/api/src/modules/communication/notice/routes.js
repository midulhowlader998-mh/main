// Notice API surface (step 258). Pure handler; shared wiring/OpenAPI
// are the Coordinator's — not claimed live until wired. Actor and
// tenant come from the host session argument, never body/query: any
// role/tenantId/status in the payload is dropped before the service.
import { errorBody } from "./errors.js";
import { screenForNotice, screenForNotices } from "./screen.js";

export const NOTICE_ROUTES = Object.freeze([
  "POST /api/communication/notices",
  "GET /api/communication/notices",
  "GET /api/communication/notices/{id}",
  "PATCH /api/communication/notices/{id}",
  "DELETE /api/communication/notices/{id}",
  "POST /api/communication/notices/{id}/publish",
  "POST /api/communication/notices/{id}/withdraw",
  "POST /api/communication/notices/{id}/read",
  "GET /api/communication/notices/{id}/reads",
  "GET /api/communication/notices/{id}/read-stats",
  "GET /api/communication/notices/{id}/audit",
  "GET /api/communication/notices/{id}/notifications",
]);

const ID = "([A-Za-z0-9][A-Za-z0-9._-]{0,127})";
const NOTICE_PATH = new RegExp(`^/api/communication/notices/${ID}$`);
const ACTION_PATH = new RegExp(
  `^/api/communication/notices/${ID}/(publish|withdraw|read|reads|` +
  `read-stats|audit|notifications)$`);

// Whitelists: unknown fields (status, tenantId, role, version…) drop.
const pick = (body, fields) => Object.fromEntries(
  fields.filter((f) => body?.[f] !== undefined).map((f) => [f, body[f]]));
const CONTENT_FIELDS = ["titleBn", "titleEn", "bodyBn", "bodyEn",
  "priority", "expiresAt", "audiences", "attachments"];

export function createNoticeRoutes(service) {
  return async function handle({ method, path, actor, tenantId,
    query = {}, body = {} } = {}) {
    const locale = query.locale === "en" ? "en" : "bn";
    const clean = String(path ?? "").split("?")[0];
    const noticeMatch = clean.match(NOTICE_PATH);
    const actionMatch = clean.match(ACTION_PATH);
    const known = clean === "/api/communication/notices" ||
      Boolean(noticeMatch || actionMatch);
    try {
      if (method === "POST" && clean === "/api/communication/notices") {
        const data = service.createNotice({ tenantId, actor,
          ...pick(body, ["institutionId", ...CONTENT_FIELDS,
            "idempotencyKey"]) });
        return { status: data.duplicate ? 200 : 201, body: { data } };
      }
      if (method === "GET" && clean === "/api/communication/notices") {
        const data = service.listNotices({ tenantId, actor,
          institutionId: query.institutionId, status: query.status,
          limit: query.limit === undefined ? undefined : Number(query.limit),
          offset: query.offset === undefined ? undefined
            : Number(query.offset) });
        return { status: 200, body: { data,
          screen: screenForNotices(data.items, locale) } };
      }
      if (method === "GET" && noticeMatch) {
        const data = service.getNotice(
          { tenantId, actor, noticeId: noticeMatch[1] });
        return { status: 200, body: { data,
          screen: screenForNotice(data, locale) } };
      }
      if (method === "PATCH" && noticeMatch) {
        const data = service.updateNotice({ tenantId, actor,
          noticeId: noticeMatch[1],
          ...pick(body, [...CONTENT_FIELDS, "expectedVersion"]) });
        return { status: 200, body: { data } };
      }
      if (method === "DELETE" && noticeMatch) {
        // Draft discard only; published notices withdraw, never vanish.
        const data = service.discardNotice(
          { tenantId, actor, noticeId: noticeMatch[1] });
        return { status: 200, body: { data } };
      }
      if (method === "POST" && actionMatch?.[2] === "publish") {
        const data = service.publishNotice({ tenantId, actor,
          noticeId: actionMatch[1],
          ...pick(body, ["expectedVersion"]) });
        return { status: 200, body: { data } };
      }
      if (method === "POST" && actionMatch?.[2] === "withdraw") {
        const data = service.withdrawNotice({ tenantId, actor,
          noticeId: actionMatch[1],
          ...pick(body, ["reason", "expectedVersion"]) });
        return { status: 200, body: { data } };
      }
      if (method === "POST" && actionMatch?.[2] === "read") {
        const data = service.markRead(
          { tenantId, actor, noticeId: actionMatch[1] });
        return { status: 200, body: { data } };
      }
      if (method === "GET" && actionMatch?.[2] === "reads") {
        const data = service.listReads(
          { tenantId, actor, noticeId: actionMatch[1] });
        return { status: 200, body: { data } };
      }
      if (method === "GET" && actionMatch?.[2] === "read-stats") {
        const data = service.readStats(
          { tenantId, actor, noticeId: actionMatch[1] });
        return { status: 200, body: { data } };
      }
      if (method === "GET" && actionMatch?.[2] === "audit") {
        const data = service.auditForNotice(
          { tenantId, actor, noticeId: actionMatch[1] });
        return { status: 200, body: { data } };
      }
      if (method === "GET" && actionMatch?.[2] === "notifications") {
        const data = service.listNotifications(
          { tenantId, actor, noticeId: actionMatch[1] });
        return { status: 200, body: { data } };
      }
      return { status: known ? 405 : 404,
        body: errorBody(known ? "METHOD_NOT_ALLOWED" : "NOT_FOUND") };
    } catch (e) {
      const code = e?.code ?? "NOT_FOUND";
      return { status: e?.status ?? 404, body: errorBody(code, e?.extra) };
    }
  };
}
