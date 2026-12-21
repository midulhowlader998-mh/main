import { ChatCoreError, ERROR_TEXT } from "./errors.js";
import { chatListScreen, chatConversationScreen } from "./screen.js";
/** Route factory (step 493) — NOT wired into the shared server here; the
 * coordinator mounts it. Tenant, actor and moderator flags come from the
 * host session only; body copies are overridden/ignored. */
export function createChatCoreRoutes(service) {
  const host = (c) => ({ tenantId: c.tenantId, actorId: c.actorId ?? null,
    isModerator: c.isModerator === true, isPlatformModerator: c.isPlatformModerator === true,
    ageBand: c.ageBand });
  const routes = [
    ["POST", /^\/api\/chat-core\/conversations$/, (c, b) => service.openConversation({ ...b, ...host(c) })],
    ["GET", /^\/api\/chat-core\/conversations$/, (c) => service.listConversations(host(c))],
    ["GET", /^\/api\/chat-core\/conversations\/screen$/, async (c) =>
      chatListScreen(await service.listConversations(host(c)), c.locale)],
    ["GET", /^\/api\/chat-core\/search$/, (c, b) => service.searchMessages({ ...host(c), query: b?.query })],
    ["GET", /^\/api\/chat-core\/conversations\/([^/]+)$/, (c, b, [conversationId]) =>
      service.getConversation({ ...host(c), conversationId, limit: b?.limit, beforeSeq: b?.beforeSeq })],
    ["GET", /^\/api\/chat-core\/conversations\/([^/]+)\/screen$/, async (c, b, [conversationId]) =>
      chatConversationScreen(await service.getConversation({ ...host(c), conversationId }), c.locale)],
    ["POST", /^\/api\/chat-core\/conversations\/([^/]+)\/messages$/, (c, b, [conversationId]) =>
      service.sendMessage({ ...b, ...host(c), conversationId })],
    ["POST", /^\/api\/chat-core\/conversations\/([^/]+)\/read$/, (c, b, [conversationId]) =>
      service.markRead({ ...b, ...host(c), conversationId })],
    ["PATCH", /^\/api\/chat-core\/messages\/([^/]+)$/, (c, b, [messageId]) =>
      service.editMessage({ ...b, ...host(c), messageId })],
    ["DELETE", /^\/api\/chat-core\/messages\/([^/]+)$/, (c, b, [messageId]) =>
      service.deleteMessage({ ...b, ...host(c), messageId })],
    ["POST", /^\/api\/chat-core\/messages\/([^/]+)\/retry-delivery$/, (c, b, [messageId]) =>
      service.retryDelivery({ ...host(c), messageId })],
    ["POST", /^\/api\/chat-core\/messages\/([^/]+)\/remove-attachment$/, (c, b, [messageId]) =>
      service.removeAttachment({ ...host(c), messageId })],
    ["GET", /^\/api\/chat-core\/messages\/([^/]+)\/history$/, (c, b, [messageId]) =>
      service.editHistory({ ...host(c), messageId })],
    ["POST", /^\/api\/chat-core\/messages\/([^/]+)\/report$/, (c, b, [messageId]) =>
      service.reportMessage({ ...b, ...host(c), messageId })],
    ["POST", /^\/api\/chat-core\/blocks$/, (c, b) => service.blockUser({ ...b, ...host(c) })],
    ["DELETE", /^\/api\/chat-core\/blocks\/([^/]+)$/, (c, b, [userId]) =>
      service.unblockUser({ ...host(c), userId })],
    ["GET", /^\/api\/chat-core\/moderation\/reports$/, (c) => service.listReports(host(c))],
    ["POST", /^\/api\/chat-core\/moderation\/reports\/([^/]+)\/decide$/, (c, b, [reportId]) =>
      service.decideReport({ ...b, ...host(c), reportId })],
    ["POST", /^\/api\/chat-core\/moderation\/mediator-grants$/, (c, b) =>
      service.grantMediatorAccess({ ...b, ...host(c) })],
    ["DELETE", /^\/api\/chat-core\/moderation\/mediator-grants$/, (c, b) =>
      service.revokeMediatorAccess({ ...b, ...host(c) })],
    ["GET", /^\/api\/chat-core\/moderation\/safety-flags$/, (c) => service.listSafetyFlags(host(c))],
    ["GET", /^\/api\/chat-core\/moderation\/audit$/, (c) => service.listAudit(host(c))],
  ];
  return async function handle({ method, path, context, body = {} }) {
    for (const [m, pattern, fn] of routes) {
      if (m !== method) continue;
      const match = pattern.exec(path); if (!match) continue;
      try {
        const data = await fn(context, body ?? {}, match.slice(1).map(decodeURIComponent));
        return { status: method === "POST" ? 201 : 200, body: { data } };
      } catch (e) {
        if (e instanceof ChatCoreError) {
          const text = ERROR_TEXT[e.code] ?? ERROR_TEXT.VALIDATION;
          return { status: e.status, body: { error: { code: e.code,
            message: context?.locale === "en" ? text.en : text.bn, details: e.details ?? null } } };
        }
        throw e;
      }
    }
    return { status: 404, body: { error: { code: "NOT_FOUND", message: ERROR_TEXT.NOT_FOUND.bn, details: null } } };
  };
}
