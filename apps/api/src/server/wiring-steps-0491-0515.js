/**
 * Steps 491-515 — chat core / moderation / report system /
 * search quality / fraud prevention shared wiring
 * (coordinator merge; all five teams finished with no
 * collision, module tests 22+28+25+36+32 = 143/143 counted
 * by the coordinator).
 *
 * Spec paths translate to /api/v1: chat core 22, moderation
 * 21, report system 14, search quality 10, fraud
 * prevention 10 — 77 operations, each exactly once;
 * catalog stays 49 (chat/community/search/platform
 * already discovered), router 1940 -> 2017. One collision
 * family: moderation and the report system both claim
 * POST /api/reports (and moderation GET /api/reports/
 * screen); the report system keeps /api/v1/reports... and
 * the moderation filing surface mounts under
 * /api/v1/moderation/reports... beside its own queue, so
 * neither live surface is shadowed (steps 466-490
 * precedent). Fraud spec paths carry no /api prefix
 * (/internal/risk, /admin/risk, /risk) and mount under
 * /api/v1/...; the module still receives its own spec
 * path in dispatch. DELETE is chat message tombstone,
 * chat block removal, chat mediator-grant revocation and
 * search synonym removal only; no report, case, message
 * evidence or risk history is hard-deleted. Routes mount
 * static segments before :id segments (chat search/
 * blocks/moderation, moderation queue/my-cases/audit/
 * actions/appeals, reports mine/owner-notices/form-
 * screen, admin reports audit/appeals, risk rules/queue)
 * so a literal segment is never captured as an id.
 *
 * Gates (existing catalog codes only, no new RBAC code;
 * gate necessary not sufficient, each module re-checks its
 * own table per request): all five tenant surfaces use
 * tenant.resource.read. Moderator grant absent = denied:
 * no tenant user is a chat moderator/platform moderator,
 * a moderation moderator/ops/system actor, a report
 * reviewer/platform admin, a search platform admin, or a
 * fraud internal service/risk reviewer/platform admin by
 * claim — those paths refuse tenant users until a real
 * staff/moderator grant exists. Search-quality tenant
 * admin derives only from real owner/admin membership.
 *
 * Actor role and age band derive from the session-bound
 * tenant membership and the child-safety store, re-read
 * per request (wiring.js); unknown age is "unknown", never
 * proven adult, so child-safety gates stay closed.
 * Body/query role/tenant/actor/age/moderator claims never
 * reach a module as authority (each route factory
 * overwrites tenant/actor from the host context).
 *
 * Ports bound by wiring.js to real existing stores: the
 * fraud audit port to the per-tenant audit chain
 * (fail-closed inside the module; an unauditable state
 * change does not happen). Chat, moderation, report and
 * search audits/events are internal append-only (no audit
 * sink port in those modules), so auditChain is false
 * there.
 *
 * Honestly unbound by default (blocked, never fake
 * success): chat contextChecker (conversation creation
 * honest 503 CONTEXT_REQUIRED, list/search counted-empty,
 * no stranger chat), deliveryPort (no message is ever
 * claimed delivered), notificationPort and fileChecker
 * (attachments honest 503); moderation contentPort
 * (filing honest 503 CONTENT_PORT_NOT_CONNECTED, no case
 * invented), effectPort, reputationPort and notifyPort
 * (status not_connected, nothing hidden/restricted by
 * claim); report targetResolver (filing honest 503
 * TARGET_UNVERIFIABLE, my-reports counted-empty),
 * actionExecutor, notifier and evidenceStore
 * (enforcement_not_connected, never claimed sent/opened);
 * search sourcePort (search/suggest counted-empty over an
 * empty index, reindex honest 503 NOT_CONNECTED for a
 * tenant admin, refused for a member). Every JSON answer
 * from this file carries portsBound.
 */
import { HttpError } from "./errors.js";
import {
  createChatCoreService, createChatCoreRoutes,
  ERROR_TEXT as CHAT_ERROR_TEXT,
} from "../modules/chat/chat-core/index.js";
import {
  createModerationService, createModerationRoutes,
  ERROR_TEXT as MODERATION_ERROR_TEXT,
} from "../modules/community/moderation/index.js";
import {
  createReportSystemService, createReportSystemRoutes,
  ERROR_TEXT as REPORT_ERROR_TEXT,
} from "../modules/community/report-system/index.js";
import {
  createSearchQualityService, createSearchQualityRoutes,
  SEARCH_QUALITY_ROUTES,
} from "../modules/search/search-quality/index.js";
import {
  FraudPreventionService, createFraudPreventionRoutes,
  FRAUD_PREVENTION_ROUTES,
} from "../modules/platform/fraud-prevention/index.js";
import { migrationHttpError } from "./wiring-steps-0181-0185.js";

// These modules export no route list; these are their
// handlers' exact spec paths (routes.js), counted
// 22 + 21 + 14. Search quality and fraud export theirs.
export const CHAT_CORE_ROUTES = Object.freeze([
  "POST /api/chat-core/conversations",
  "GET /api/chat-core/conversations",
  "GET /api/chat-core/conversations/screen",
  "GET /api/chat-core/search",
  "GET /api/chat-core/conversations/{conversationId}",
  "GET /api/chat-core/conversations/{conversationId}/screen",
  "POST /api/chat-core/conversations/{conversationId}/messages",
  "POST /api/chat-core/conversations/{conversationId}/read",
  "PATCH /api/chat-core/messages/{messageId}",
  "DELETE /api/chat-core/messages/{messageId}",
  "POST /api/chat-core/messages/{messageId}/retry-delivery",
  "POST /api/chat-core/messages/{messageId}/remove-attachment",
  "GET /api/chat-core/messages/{messageId}/history",
  "POST /api/chat-core/messages/{messageId}/report",
  "POST /api/chat-core/blocks",
  "DELETE /api/chat-core/blocks/{userId}",
  "GET /api/chat-core/moderation/reports",
  "POST /api/chat-core/moderation/reports/{reportId}/decide",
  "POST /api/chat-core/moderation/mediator-grants",
  "DELETE /api/chat-core/moderation/mediator-grants",
  "GET /api/chat-core/moderation/safety-flags",
  "GET /api/chat-core/moderation/audit",
]);

export const MODERATION_ROUTES = Object.freeze([
  "POST /api/reports",
  "GET /api/reports/screen",
  "POST /api/moderation/automated-flags",
  "GET /api/moderation/queue",
  "GET /api/moderation/queue/screen",
  "GET /api/moderation/my-cases",
  "GET /api/moderation/audit",
  "GET /api/moderation/actions",
  "POST /api/moderation/reports/{reportId}/reveal-reporter",
  "GET /api/moderation/{caseId}",
  "GET /api/moderation/{caseId}/decision-screen",
  "GET /api/moderation/{caseId}/appeal-screen",
  "GET /api/moderation/{caseId}/notice-screen",
  "POST /api/moderation/{caseId}/claim",
  "POST /api/moderation/{caseId}/release",
  "POST /api/moderation/{caseId}/reassign",
  "POST /api/moderation/{caseId}/emergency-hide",
  "POST /api/moderation/{caseId}/decide",
  "POST /api/moderation/{caseId}/appeal",
  "POST /api/moderation/appeals/{appealId}/claim",
  "POST /api/moderation/appeals/{appealId}/decide",
]);

export const REPORT_SYSTEM_ROUTES = Object.freeze([
  "POST /api/reports",
  "GET /api/reports/form-screen",
  "GET /api/reports/mine",
  "GET /api/reports/mine/screen",
  "GET /api/reports/owner-notices",
  "GET /api/reports/owner-notices/screen",
  "POST /api/reports/{reportId}/appeal",
  "GET /api/reports/{reportId}/evidence/{evidenceId}/access",
  "GET /api/admin/reports",
  "GET /api/admin/reports/screen",
  "POST /api/admin/reports/{reportId}/claim",
  "POST /api/admin/reports/{reportId}/decision",
  "POST /api/admin/reports/appeals/{appealId}/decision",
  "GET /api/admin/reports/audit",
]);

export { SEARCH_QUALITY_ROUTES, FRAUD_PREVENTION_ROUTES };

// Live-path overrides for the spec families that collide
// or carry no /api prefix (see header). The module still
// receives its own spec path in dispatch.
function translate(spec, family) {
  const [method, specPath] = spec.split(" ");
  let livePath;
  if (family === "moderation" &&
      (specPath === "/api/reports" ||
       specPath === "/api/reports/screen"))
    livePath = specPath.replace("/api/reports",
      "/api/v1/moderation/reports");
  else if (specPath.startsWith("/api/"))
    livePath = specPath.replace(/^\/api\//, "/api/v1/");
  else
    livePath = `/api/v1${specPath}`;
  livePath = livePath.replace(/\{([A-Za-z]+)\}/g, ":$1");
  return { method, specPath, livePath };
}

function permissionsFor(specs, family) {
  return Object.freeze(Object.fromEntries(specs.map((spec) => {
    const { method, livePath } = translate(spec, family);
    return [`${method} ${livePath}`, "tenant.resource.read"];
  })));
}

export const CHAT_CORE_ROUTE_PERMISSIONS =
  permissionsFor(CHAT_CORE_ROUTES, "chat-core");
export const MODERATION_ROUTE_PERMISSIONS =
  permissionsFor(MODERATION_ROUTES, "moderation");
export const REPORT_SYSTEM_ROUTE_PERMISSIONS =
  permissionsFor(REPORT_SYSTEM_ROUTES, "report-system");
export const SEARCH_QUALITY_ROUTE_PERMISSIONS =
  permissionsFor(SEARCH_QUALITY_ROUTES, "search-quality");
export const FRAUD_PREVENTION_ROUTE_PERMISSIONS =
  permissionsFor(FRAUD_PREVENTION_ROUTES, "fraud-prevention");

function buildWiring({ deps, family, createService, createRoutes,
  specs, permissions, portsBound, style = "context",
  errorText = null, prepareBody = null }) {
  const service = deps.service ?? createService(deps);
  const handle = createRoutes(service);
  const delegate = async (ctx, method, specPath) => {
    const path = specPath
      .replace(/\{([A-Za-z]+)\}/g,
        (_m, name) => encodeURIComponent(ctx.params?.[name] ?? ""))
      .replace(/:([A-Za-z]+)/g,
        (_m, name) => encodeURIComponent(ctx.params?.[name] ?? ""));
    const { role: _r, tenantId: _t, ownerId: _o, accountId: _a,
      actorId: _ai, adultVerified: _av, ageBand: _ab,
      isModerator: _im, isPlatformModerator: _ipm,
      isReviewer: _ir, isPlatformAdmin: _ipa, isOps: _io,
      isSystem: _is, ...query } = ctx.query ?? {};
    const cleanQuery = { ...query,
      locale: ctx.query?.locale === "en" ? "en" : "bn" };
    if (!ctx?.accountId)
      throw new HttpError(401, "UNAUTHENTICATED",
        "authentication required", "প্রথমে লগইন করতে হবে");
    const actor = typeof deps.resolveActor === "function"
      ? await deps.resolveActor(ctx)
      : { accountId: ctx.accountId, id: ctx.accountId,
          userId: ctx.accountId, tenantId: ctx.tenantId ?? null,
          role: "member", ageBand: "unknown", isModerator: false,
          isPlatformModerator: false, isReviewer: false,
          isPlatformAdmin: false, isOps: false, isSystem: false };
    if (!actor?.tenantId)
      throw new HttpError(403, "TENANT_REQUIRED",
        "bind a tenant context before using this section",
        "এই অংশ ব্যবহারের আগে প্রতিষ্ঠানের প্রসঙ্গ বেছে নিন",
        { reason: "tenant_required" });
    let body = { ...(ctx.body ?? {}) };
    if (prepareBody)
      body = await prepareBody({ ctx, actor, method, specPath,
        body, query: cleanQuery });
    const run = () => {
      if (style === "actorQuery")
        return handle({ method, path, query: cleanQuery, body,
          actor: { tenantId: actor.tenantId,
            accountId: ctx.accountId,
            role: actor.role ?? "member" } });
      return handle({ method, path, body,
        context: { tenantId: actor.tenantId,
          actorId: ctx.accountId,
          actorRole: actor.role ?? "member",
          role: actor.role ?? "member",
          isModerator: actor.isModerator === true,
          isPlatformModerator:
            actor.isPlatformModerator === true,
          isReviewer: actor.isReviewer === true,
          isPlatformAdmin: actor.isPlatformAdmin === true,
          isOps: actor.isOps === true,
          isSystem: actor.isSystem === true,
          ageBand: ["adult", "minor", "unknown"]
            .includes(actor.ageBand) ? actor.ageBand : "unknown",
          locale: cleanQuery.locale } });
    };
    const res = await run();
    if (res.status >= 400 && res.body?.error && !res.body?.data) {
      const err = res.body.error;
      if (err && typeof err === "object") {
        if (err.messages && !err.message)
          err.message = { ...err.messages };
        else if (err.messageBn || err.messageEn)
          err.message = { bn: err.messageBn ?? err.messageEn,
            en: err.messageEn ?? err.messageBn };
        else if (typeof err.message === "string" &&
            errorText?.[err.code])
          err.message = { ...errorText[err.code] };
        if (err.detail !== undefined && err.details === undefined)
          err.details = err.detail;
      }
      throw migrationHttpError(res);
    }
    const headers = res.headers
      ? { ...res.headers,
          ...(res.headers.location
            ? { location: String(res.headers.location)
                .replace(/^\/api\//, "/api/v1/") } : {}) }
      : undefined;
    if (res.body && typeof res.body === "object" &&
        !("html" in res.body)) {
      const wrapped = "data" in res.body ? res.body
        : { data: res.body };
      return { status: res.status, headers,
        body: { ...wrapped, portsBound } };
    }
    return { status: res.status, headers, body: res.body };
  };
  // Static segments before :id segments, stable within each
  // class, so /moderation/queue, /reports/mine and
  // /admin/reports/audit are never captured as an id.
  const paramCount = (spec) =>
    (translate(spec, family).livePath.match(/:/g) ?? []).length;
  const ordered = [...specs].sort(
    (a, b) => paramCount(a) - paramCount(b));
  const routes = ordered.map((spec) => {
    const { method, specPath, livePath } = translate(spec, family);
    return { method, path: livePath,
      permission: permissions[`${method} ${livePath}`],
      handler: (ctx) => delegate(ctx, method, specPath) };
  });
  return { routes, service, portsBound };
}

const bound = (deps, key) =>
  Boolean(deps[key] ?? deps.service?.[key]);

export function createChatCoreWiring(deps = {}) {
  return buildWiring({ deps, family: "chat-core",
    createService: (d) => {
      const { service: _s, resolveActor: _r, ...opts } = d;
      return createChatCoreService(opts);
    },
    createRoutes: createChatCoreRoutes,
    specs: CHAT_CORE_ROUTES,
    permissions: CHAT_CORE_ROUTE_PERMISSIONS,
    errorText: CHAT_ERROR_TEXT,
    // The module reads search/list filters from the body;
    // forward only those query fields, nothing else.
    prepareBody: ({ method, specPath, body, query }) => {
      if (method !== "GET") return body;
      return { ...body,
        ...(query.q !== undefined || query.query !== undefined
          ? { query: query.q ?? query.query } : {}),
        ...(query.limit !== undefined
          ? { limit: Number(query.limit) } : {}),
        ...(query.beforeSeq !== undefined
          ? { beforeSeq: Number(query.beforeSeq) } : {}) };
    },
    portsBound: Object.freeze({
      contextChecker: bound(deps, "contextChecker"),
      deliveryPort: bound(deps, "deliveryPort"),
      notificationPort: bound(deps, "notificationPort"),
      fileChecker: bound(deps, "fileChecker"),
      // Moderator grant absent = denied for tenant users.
      moderatorGrant: false,
      internalAudit: true,
      auditChain: false,
    }) });
}

export function createModerationWiring(deps = {}) {
  return buildWiring({ deps, family: "moderation",
    createService: (d) => {
      const { service: _s, resolveActor: _r, ...opts } = d;
      return createModerationService(opts);
    },
    createRoutes: createModerationRoutes,
    specs: MODERATION_ROUTES,
    permissions: MODERATION_ROUTE_PERMISSIONS,
    errorText: MODERATION_ERROR_TEXT,
    prepareBody: ({ method, body, query }) => {
      if (method !== "GET") return body;
      return { ...body,
        ...(query.contentType !== undefined
          ? { contentType: query.contentType } : {}) };
    },
    portsBound: Object.freeze({
      contentPort: Boolean(
        deps.contentPort?.lookup ?? deps.service?.contentPort),
      effectPort: Boolean(
        deps.effectPort?.apply ?? deps.service?.effectPort),
      reputationPort: bound(deps, "reputationPort"),
      notifyPort: bound(deps, "notifyPort"),
      moderatorGrant: false,
      internalAudit: true,
      auditChain: false,
    }) });
}

export function createReportSystemWiring(deps = {}) {
  return buildWiring({ deps, family: "report-system",
    createService: (d) => {
      const { service: _s, resolveActor: _r, ...opts } = d;
      return createReportSystemService(opts);
    },
    createRoutes: createReportSystemRoutes,
    specs: REPORT_SYSTEM_ROUTES,
    permissions: REPORT_SYSTEM_ROUTE_PERMISSIONS,
    errorText: REPORT_ERROR_TEXT,
    portsBound: Object.freeze({
      targetResolver: bound(deps, "targetResolver"),
      actionExecutor: bound(deps, "actionExecutor"),
      notifier: bound(deps, "notifier"),
      evidenceStore: bound(deps, "evidenceStore"),
      reviewerGrant: false,
      internalAudit: true,
      auditChain: false,
    }) });
}

export function createSearchQualityWiring(deps = {}) {
  return buildWiring({ deps, family: "search-quality",
    createService: (d) => {
      const { service: _s, resolveActor: _r, ...opts } = d;
      return createSearchQualityService(opts);
    },
    createRoutes: createSearchQualityRoutes,
    specs: SEARCH_QUALITY_ROUTES,
    permissions: SEARCH_QUALITY_ROUTE_PERMISSIONS,
    style: "actorQuery",
    portsBound: Object.freeze({
      sourcePort: Boolean(
        deps.sourcePort?.fetchDocuments ??
        deps.service?.sourceConnected?.()),
      platformAdmin: false,
      internalEvents: true,
      auditChain: false,
    }) });
}

export function createFraudPreventionWiring(deps = {}) {
  const auditBound = Boolean(deps.auditPort?.record);
  return buildWiring({ deps, family: "fraud-prevention",
    createService: (d) => {
      const { service: _s, resolveActor: _r, ...opts } = d;
      return new FraudPreventionService(opts);
    },
    createRoutes: createFraudPreventionRoutes,
    specs: FRAUD_PREVENTION_ROUTES,
    permissions: FRAUD_PREVENTION_ROUTE_PERMISSIONS,
    style: "actorQuery",
    portsBound: Object.freeze({
      audit: auditBound,
      // Internal/reviewer/platform surfaces are not bound
      // to tenant users; evaluation and review refuse them.
      internalSurface: false,
      reviewerGrant: false,
      platformAdmin: false,
      auditChain: auditBound,
    }) });
}
