// Teacher-invitation API surface (step 228). Pure handler; shared
// wiring/OpenAPI are the Coordinator's — not claimed live until
// wired. Actor and tenant come from the host session argument,
// never body/query: role/tenantId/status/tokenHash in the payload
// are dropped before the service (the invitee's own token is the
// one exception, and it only ever narrows what is allowed).
import { errorBody } from "./errors.js";
import { screenForInvitations, screenForAccept } from "./screen.js";

export const TEACHER_INVITATION_ROUTES = Object.freeze([
  "POST /api/institution/teacher-invitations",
  "GET /api/institution/teacher-invitations",
  "GET /api/institution/teacher-invitations/mine",
  "GET /api/institution/teacher-invitations/{id}",
  "POST /api/institution/teacher-invitations/{id}/accept",
  "POST /api/institution/teacher-invitations/{id}/decline",
  "POST /api/institution/teacher-invitations/{id}/revoke",
  "POST /api/institution/teacher-invitations/{id}/resend",
  "GET /api/institution/teacher-invitations/{id}/audit",
  "GET /api/institution/members",
  "POST /api/institution/members/{id}/verify-identity",
  "POST /api/institution/members/{id}/end",
]);

const ID = "([A-Za-z0-9][A-Za-z0-9._-]{0,127})";
const INV_PATH = new RegExp(
  `^/api/institution/teacher-invitations/${ID}$`);
const ACTION_PATH = new RegExp(
  `^/api/institution/teacher-invitations/${ID}/` +
  `(accept|decline|revoke|resend|audit)$`);
const MEMBER_PATH = new RegExp(
  `^/api/institution/members/${ID}/(verify-identity|end)$`);

const pick = (body, fields) => Object.fromEntries(
  fields.filter((f) => body?.[f] !== undefined).map((f) => [f, body[f]]));
const CREATE_FIELDS = ["institutionId", "institutionType",
  "inviteeEmail", "inviteeAccountId", "role", "subjectDuties",
  "message", "idempotencyKey"];

export function createTeacherInvitationRoutes(service) {
  return async function handle({ method, path, actor, tenantId,
    query = {}, body = {} } = {}) {
    const locale = query.locale === "en" ? "en" : "bn";
    const clean = String(path ?? "").split("?")[0];
    const invMatch = clean.match(INV_PATH);
    const actionMatch = clean.match(ACTION_PATH);
    const memberMatch = clean.match(MEMBER_PATH);
    const known = clean === "/api/institution/teacher-invitations" ||
      clean === "/api/institution/teacher-invitations/mine" ||
      clean === "/api/institution/members" ||
      Boolean(invMatch || actionMatch || memberMatch);
    try {
      if (method === "POST" &&
          clean === "/api/institution/teacher-invitations") {
        const data = await service.createInvitation(
          { tenantId, actor, ...pick(body, CREATE_FIELDS) });
        return { status: data.duplicate ? 200 : 201, body: { data } };
      }
      if (method === "GET" &&
          clean === "/api/institution/teacher-invitations") {
        const data = service.listInvitations({ tenantId, actor,
          institutionId: query.institutionId, status: query.status,
          limit: query.limit === undefined ? undefined : Number(query.limit),
          offset: query.offset === undefined
            ? undefined : Number(query.offset) });
        return { status: 200, body: { data,
          screen: screenForInvitations(data.items, locale) } };
      }
      if (method === "GET" &&
          clean === "/api/institution/teacher-invitations/mine") {
        const data = service.myInvitations({ tenantId, actor });
        return { status: 200, body: { data,
          screen: data.length ? screenForAccept(data[0], locale)
            : screenForAccept(null, locale) } };
      }
      if (method === "GET" && invMatch) {
        const data = service.getInvitation(
          { tenantId, actor, invitationId: invMatch[1] });
        return { status: 200, body: { data,
          screen: screenForAccept(data, locale) } };
      }
      if (method === "POST" && actionMatch?.[2] === "accept") {
        const data = service.acceptInvitation({ tenantId, actor,
          invitationId: actionMatch[1], ...pick(body, ["token"]) });
        return { status: 200, body: { data } };
      }
      if (method === "POST" && actionMatch?.[2] === "decline") {
        const data = service.declineInvitation({ tenantId, actor,
          invitationId: actionMatch[1], ...pick(body, ["token"]) });
        return { status: 200, body: { data } };
      }
      if (method === "POST" && actionMatch?.[2] === "revoke") {
        const data = service.revokeInvitation({ tenantId, actor,
          invitationId: actionMatch[1], ...pick(body, ["reason"]) });
        return { status: 200, body: { data } };
      }
      if (method === "POST" && actionMatch?.[2] === "resend") {
        const data = await service.resendInvitation({ tenantId, actor,
          invitationId: actionMatch[1] });
        return { status: 200, body: { data } };
      }
      if (method === "GET" && actionMatch?.[2] === "audit") {
        const data = service.auditForInvitation(
          { tenantId, actor, invitationId: actionMatch[1] });
        return { status: 200, body: { data } };
      }
      if (method === "GET" && clean === "/api/institution/members") {
        const data = service.listMembers({ tenantId, actor,
          institutionId: query.institutionId });
        return { status: 200, body: { data } };
      }
      if (method === "POST" && memberMatch?.[2] === "verify-identity") {
        const data = service.verifyMemberIdentity({ tenantId, actor,
          memberId: memberMatch[1], ...pick(body, ["evidenceRef"]) });
        return { status: 200, body: { data } };
      }
      if (method === "POST" && memberMatch?.[2] === "end") {
        const data = service.endMembership({ tenantId, actor,
          memberId: memberMatch[1], ...pick(body, ["reason"]) });
        return { status: 200, body: { data } };
      }
      return { status: known ? 405 : 404,
        body: errorBody(known ? "METHOD_NOT_ALLOWED" : "NOT_FOUND") };
    } catch (e) {
      const code = e?.code ?? "NOT_FOUND";
      return { status: e?.status ?? 404, body: errorBody(code) };
    }
  };
}
