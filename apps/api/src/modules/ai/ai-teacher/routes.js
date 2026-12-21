// AI-teacher API surface (step 333): the spec's three paths plus
// the teacher-flag, admin-usage and parent-summary reads the
// design binds to oversight roles. Pure handler factory; shared
// wiring/OpenAPI are the Coordinator's — not claimed live until
// wired. Actor, tenant, role, age band and linked children come
// from the host session argument, never body/query: actor/lesson/
// approvedSourceIds/examActive/role/tenantId fields in a payload
// are dropped by the whitelists before the service sees them. The
// lesson binding and exam state are host ports (lessonSource /
// examState); unbound means an honest 503 / hint-downgrade rules
// still apply, never a learner-supplied source list.
import { aiTeacherErrorBody } from "./errors.js";
import { screenModel } from "./screen.js";

export const AI_TEACHER_ROUTES = Object.freeze([
  "POST /api/learning/ai-teacher/ask",
  "GET /api/learning/ai-teacher/conversations",
  "POST /api/learning/ai-teacher/report",
  "GET /api/learning/ai-teacher/teacher-flags",
  "GET /api/learning/ai-teacher/admin-usage",
  "GET /api/learning/ai-teacher/parent-summary",
]);

const pick = (body, fields) => Object.fromEntries(
  fields.filter((f) => body?.[f] !== undefined)
    .map((f) => [f, body[f]]));

function fail(status, code) {
  return { status, body: aiTeacherErrorBody(code) };
}

export function createAiTeacherRoutes(service, host = {}) {
  return async function handle({ method, path, actor, query = {}, body = {} } = {}) {
    const locale = query.locale === "en" ? "en" : "bn";
    const clean = String(path ?? "").split("?")[0];
    const known = AI_TEACHER_ROUTES.some((r) => r.endsWith(` ${clean}`));
    try {
      if (method === "POST" &&
          clean === "/api/learning/ai-teacher/ask") {
        const input = pick(body, ["question", "mode",
          "conversationId", "idempotencyKey", "lessonId"]);
        // Host-bound lesson: only the id may come from the learner;
        // approved sources/context are the host's truth. Unbound
        // port or unknown lesson -> lesson null -> service 503
        // (child-safety safe messages still served first).
        let lesson = null;
        if (typeof host.lessonSource === "function") {
          try {
            lesson = await host.lessonSource({
              tenantId: actor?.tenantId, learnerId: actor?.userId,
              lessonId: input.lessonId ?? null,
            }) ?? null;
          } catch { lesson = null; }
        }
        let examActive = false;
        if (typeof host.examState === "function") {
          try {
            examActive = await host.examState({
              tenantId: actor?.tenantId, learnerId: actor?.userId,
            }) === true;
          } catch { examActive = true; } // fail toward hint-only
        }
        const { lessonId: _lessonId, ...rest } = input;
        const data = await service.ask({
          actor: { ...actor, language: locale },
          lesson, examActive, ...rest,
        });
        return { status: 200, body: { data } };
      }
      if (method === "GET" &&
          clean === "/api/learning/ai-teacher/conversations") {
        const data = service.listConversations(actor);
        if (query.format === "screen")
          return { status: 200, body: { data,
            screen: screenModel(locale) } };
        return { status: 200, body: { data } };
      }
      if (method === "POST" &&
          clean === "/api/learning/ai-teacher/report") {
        const data = service.report({ actor,
          ...pick(body, ["conversationId", "reason"]) });
        return { status: 200, body: { data } };
      }
      if (method === "GET" &&
          clean === "/api/learning/ai-teacher/teacher-flags")
        return { status: 200, body: { data: service.teacherFlags(actor) } };
      if (method === "GET" &&
          clean === "/api/learning/ai-teacher/admin-usage")
        return { status: 200, body: { data: service.adminUsage(actor) } };
      if (method === "GET" &&
          clean === "/api/learning/ai-teacher/parent-summary") {
        const childId = typeof query.childId === "string"
          ? query.childId : null;
        return { status: 200,
          body: { data: service.parentSummary(actor, childId) } };
      }
      if (known) return fail(405, "METHOD_NOT_ALLOWED");
      return fail(404, "NOT_FOUND");
    } catch (e) {
      return fail(e?.status ?? 500, e?.code ?? "INVALID_REQUEST");
    }
  };
}

// Direct handler helpers kept for service-level callers; they apply
// the same whitelists, so a payload can never override the actor,
// the lesson binding, or the exam state.
function wrap(fn) {
  return async (...args) => {
    try { return { status: 200, body: { data: await fn(...args) } }; }
    catch (e) {
      return fail(e?.status ?? 500, e?.code ?? "INVALID_REQUEST");
    }
  };
}
export const askHandler = (svc, host = {}) => wrap(async (actor, body) => {
  const handle = createAiTeacherRoutes(svc, host);
  const res = await handle({ method: "POST",
    path: "/api/learning/ai-teacher/ask", actor, body });
  if (res.status >= 400) {
    const e = new Error(res.body.error.code);
    e.status = res.status; e.code = res.body.error.code;
    throw e;
  }
  return res.body.data;
});
export const conversationsHandler = (svc) =>
  wrap((actor) => svc.listConversations(actor));
export const reportHandler = (svc) => wrap((actor, body) =>
  svc.report({ actor, ...pick(body, ["conversationId", "reason"]) }));
export const teacherFlagsHandler = (svc) =>
  wrap((actor) => svc.teacherFlags(actor));
export const adminUsageHandler = (svc) =>
  wrap((actor) => svc.adminUsage(actor));
export const parentSummaryHandler = (svc) =>
  wrap((actor, body) => svc.parentSummary(actor, body?.childId));
