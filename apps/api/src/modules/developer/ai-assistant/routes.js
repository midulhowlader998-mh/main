// ধাপ ৬৪৮ পথ-কারখানা: যৌথ সার্ভারে যুক্ত করা সমন্বয়কারীর কাজ।
// ভাড়াটে/অভিনেতা/ভূমিকা ও বিষয়-ব্যবহারকারীর বয়স-বন্ধনী হোস্ট
// অধিবেশন থেকে; দেহ থেকে কখনো নয়।
import { errorMessages } from "./errors.js";
import { aiAssistantScreen, aiAssistantErrorScreen } from "./screen.js";
export const AI_ASSISTANT_ROUTES = Object.freeze([
  "POST /api/developer/ai-assistant/assistants",
  "GET /api/developer/ai-assistant/assistants",
  "GET /api/developer/ai-assistant/assistants/:id",
  "POST /api/developer/ai-assistant/assistants/:id/update",
  "POST /api/developer/ai-assistant/assistants/:id/activate",
  "POST /api/developer/ai-assistant/assistants/:id/disable",
  "POST /api/developer/ai-assistant/sessions",
  "GET /api/developer/ai-assistant/sessions",
  "GET /api/developer/ai-assistant/sessions/:id",
  "POST /api/developer/ai-assistant/sessions/:id/ask",
  "POST /api/developer/ai-assistant/sessions/:id/close",
  "POST /api/developer/ai-assistant/sessions/:id/clear-memory",
  "GET /api/developer/ai-assistant/sessions/:id/actions",
  "POST /api/developer/ai-assistant/actions/:id/approve",
  "POST /api/developer/ai-assistant/actions/:id/reject",
  "GET /api/developer/ai-assistant/screen",
  "GET /api/admin/developer/ai-assistant/audit",
  "GET /api/admin/developer/ai-assistant/stats",
]);
export function createAiAssistantRoutes(service) {
  return async function handle({ method, path, actor = {}, subject = null,
    headers = {}, body = {}, query = {} } = {}) {
    const locale = query.locale === "en" ? "en" : "bn";
    const clean = String(path ?? "").split("?")[0];
    const a = { tenantId: actor.tenantId ?? null,
      actorId: actor.actorId ?? null, role: actor.role ?? "member" };
    const idemHeader = headers["idempotency-key"] ?? headers["Idempotency-Key"];
    const callBody = idemHeader && body && typeof body === "object"
      && !Array.isArray(body) ? { ...body, idempotencyKey: idemHeader } : body;
    try {
      if (method === "POST" && clean === "/api/developer/ai-assistant/assistants")
        return { status: 201, body: service.createAssistant(a, callBody) };
      if (method === "GET" && clean === "/api/developer/ai-assistant/assistants")
        return { status: 200, body: service.listAssistants(a) };
      if (method === "POST" && clean === "/api/developer/ai-assistant/sessions")
        return { status: 201, body: service.createSession(a, subject, body) };
      if (method === "GET" && clean === "/api/developer/ai-assistant/sessions")
        return { status: 200, body: service.listSessions(a) };
      if (method === "GET" && clean === "/api/developer/ai-assistant/screen") {
        const isUser = a.role === "member" || a.role === "developer";
        const assistants = isUser ? service.listAssistants(a).assistants : [];
        const sessions = isUser ? service.listSessions(a).sessions : [];
        const pendingApprovals = isUser ? sessions.reduce((n, s) =>
          n + service.listActions(a, s.sessionId).pendingApproval, 0) : 0;
        const usage = isUser ? service.usageFor(a) : null;
        return { status: 200, body: { screen: aiAssistantScreen(
          { assistants, sessions, pendingApprovals, usage,
            providerBound: service.providerBound, role: a.role }, locale) } };
      }
      if (method === "GET" && clean === "/api/admin/developer/ai-assistant/audit")
        return { status: 200, body: service.auditTrail(a) };
      if (method === "GET" && clean === "/api/admin/developer/ai-assistant/stats")
        return { status: 200, body: service.stats(a) };
      let m = clean.match(/^\/api\/developer\/ai-assistant\/assistants\/([^/]+)\/(update|activate|disable)$/);
      if (method === "POST" && m) {
        const id = decodeURIComponent(m[1]);
        if (m[2] === "update")
          return { status: 200, body: service.updateAssistant(a, id, body) };
        if (m[2] === "activate")
          return { status: 200, body: service.activateAssistant(a, id) };
        return { status: 200, body: service.disableAssistant(a, id) };
      }
      m = clean.match(/^\/api\/developer\/ai-assistant\/assistants\/([^/]+)$/);
      if (method === "GET" && m)
        return { status: 200, body: service.getAssistant(a, decodeURIComponent(m[1])) };
      m = clean.match(/^\/api\/developer\/ai-assistant\/sessions\/([^/]+)\/(ask|close|clear-memory)$/);
      if (method === "POST" && m) {
        const id = decodeURIComponent(m[1]);
        if (m[2] === "ask")
          return { status: 200, body: await service.ask(a, id, callBody) };
        if (m[2] === "close")
          return { status: 200, body: service.closeSession(a, id) };
        return { status: 200, body: service.clearMemory(a, id) };
      }
      m = clean.match(/^\/api\/developer\/ai-assistant\/sessions\/([^/]+)\/actions$/);
      if (method === "GET" && m)
        return { status: 200, body: service.listActions(a, decodeURIComponent(m[1])) };
      m = clean.match(/^\/api\/developer\/ai-assistant\/sessions\/([^/]+)$/);
      if (method === "GET" && m)
        return { status: 200, body: service.getSession(a, decodeURIComponent(m[1])) };
      m = clean.match(/^\/api\/developer\/ai-assistant\/actions\/([^/]+)\/(approve|reject)$/);
      if (method === "POST" && m) {
        const id = decodeURIComponent(m[1]);
        if (m[2] === "approve")
          return { status: 200, body: await service.approveAction(a, id) };
        return { status: 200, body: service.rejectAction(a, id) };
      }
      const known = clean.startsWith("/api/developer/ai-assistant")
        || clean.startsWith("/api/admin/developer/ai-assistant");
      const code = known ? "VALIDATION" : "NOT_FOUND";
      return { status: known ? 405 : 404,
        body: { error: { code, messages: errorMessages(code) },
          screen: aiAssistantErrorScreen(code, locale) } };
    } catch (e) {
      const code = e.code ?? "INTERNAL";
      const details = e.details ? { details: e.details } : {};
      return { status: e.status ?? 500,
        body: { error: { code, messages: errorMessages(code), ...details },
          screen: aiAssistantErrorScreen(code, locale) } };
    }
  };
}
