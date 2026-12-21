import { ForumError, ERROR_TEXT } from "./errors.js";
import { forumCategoryScreen, forumTopicListScreen, forumDiscussionScreen } from "./screen.js";
/** Route factory (step 488) — NOT wired into the shared server here; the
 * coordinator mounts it. Tenant, actor, moderator flags and age band come
 * from the host session only; body copies are overridden/ignored. */
export function createForumRoutes(service) {
  const host = (c) => ({ tenantId: c.tenantId, actorId: c.actorId ?? null,
    isModerator: c.isModerator === true, isPlatformModerator: c.isPlatformModerator === true,
    ageBand: c.ageBand, hostAuthorInactive: c.hostAuthorInactive === true });
  const routes = [
    ["POST", /^\/api\/forum\/categories$/, (c, b) => service.createCategory({ ...b, ...host(c) })],
    ["GET", /^\/api\/forum\/categories$/, (c) => service.listCategories(host(c))],
    ["GET", /^\/api\/forum\/categories\/screen$/, async (c) =>
      forumCategoryScreen(await service.listCategories(host(c)), c.locale)],
    ["POST", /^\/api\/forum\/categories\/([^/]+)\/archive$/, (c, b, [categoryId]) =>
      service.archiveCategory({ ...b, ...host(c), categoryId })],
    ["GET", /^\/api\/forum\/categories\/([^/]+)\/topics$/, (c, b, [categoryId]) =>
      service.listTopics({ ...host(c), categoryId, solved: b?.solved, limit: b?.limit })],
    ["GET", /^\/api\/forum\/categories\/([^/]+)\/topics\/screen$/, async (c, b, [categoryId]) =>
      forumTopicListScreen(await service.listTopics({ ...host(c), categoryId }), c.locale)],
    ["POST", /^\/api\/forum\/topics\/suggest-similar$/, (c, b) =>
      service.suggestSimilar({ ...b, ...host(c) })],
    ["POST", /^\/api\/forum\/topics$/, (c, b) => service.createTopic({ ...b, ...host(c) })],
    ["GET", /^\/api\/forum\/search$/, (c, b) => service.search({ ...host(c), query: b?.query })],
    ["GET", /^\/api\/forum\/topics\/([^/]+)$/, (c, b, [topicId]) =>
      service.getTopic({ ...host(c), topicId })],
    ["GET", /^\/api\/forum\/topics\/([^/]+)\/screen$/, async (c, b, [topicId]) =>
      forumDiscussionScreen(await service.getTopic({ ...host(c), topicId }), c.locale)],
    ["PATCH", /^\/api\/forum\/topics\/([^/]+)$/, (c, b, [topicId]) =>
      service.editTopic({ ...b, ...host(c), topicId })],
    ["DELETE", /^\/api\/forum\/topics\/([^/]+)$/, (c, b, [topicId]) =>
      service.deleteTopic({ ...host(c), topicId })],
    ["POST", /^\/api\/forum\/topics\/([^/]+)\/replies$/, (c, b, [topicId]) =>
      service.createReply({ ...b, ...host(c), topicId })],
    ["POST", /^\/api\/forum\/topics\/([^/]+)\/moderate$/, (c, b, [topicId]) =>
      service.moderateTopic({ ...b, ...host(c), topicId })],
    ["POST", /^\/api\/forum\/topics\/([^/]+)\/report$/, (c, b, [topicId]) =>
      service.reportContent({ ...b, ...host(c), topicId, replyId: undefined })],
    ["PATCH", /^\/api\/forum\/replies\/([^/]+)$/, (c, b, [replyId]) =>
      service.editReply({ ...b, ...host(c), replyId })],
    ["DELETE", /^\/api\/forum\/replies\/([^/]+)$/, (c, b, [replyId]) =>
      service.deleteReply({ ...host(c), replyId })],
    ["POST", /^\/api\/forum\/replies\/([^/]+)\/vote$/, (c, b, [replyId]) =>
      service.voteReply({ ...b, ...host(c), replyId })],
    ["POST", /^\/api\/forum\/replies\/([^/]+)\/accept$/, (c, b, [replyId]) =>
      service.acceptReply({ ...b, ...host(c), replyId })],
    ["POST", /^\/api\/forum\/replies\/([^/]+)\/unaccept$/, (c, b, [replyId]) =>
      service.unacceptReply({ ...b, ...host(c), replyId })],
    ["POST", /^\/api\/forum\/replies\/([^/]+)\/moderate$/, (c, b, [replyId]) =>
      service.hideReply({ ...b, ...host(c), replyId })],
    ["POST", /^\/api\/forum\/replies\/([^/]+)\/report$/, (c, b, [replyId]) =>
      service.reportContent({ ...b, ...host(c), replyId, topicId: undefined })],
    ["GET", /^\/api\/forum\/moderation\/reports$/, (c) => service.listReports(host(c))],
    ["POST", /^\/api\/forum\/moderation\/reports\/([^/]+)\/decide$/, (c, b, [reportId]) =>
      service.decideReport({ ...b, ...host(c), reportId })],
    ["POST", /^\/api\/forum\/moderation\/reports\/([^/]+)\/appeal$/, (c, b, [reportId]) =>
      service.appealModeration({ ...b, ...host(c), reportId })],
    ["POST", /^\/api\/forum\/moderation\/appeals\/([^/]+)\/decide$/, (c, b, [appealId]) =>
      service.decideAppeal({ ...b, ...host(c), appealId })],
    ["GET", /^\/api\/forum\/moderation\/safety-flags$/, (c) => service.listSafetyFlags(host(c))],
    ["GET", /^\/api\/forum\/moderation\/audit$/, (c) => service.listAudit(host(c))],
  ];
  return async function handle({ method, path, context, body = {} }) {
    for (const [m, pattern, fn] of routes) {
      if (m !== method) continue;
      const match = pattern.exec(path); if (!match) continue;
      try {
        const data = await fn(context, body ?? {}, match.slice(1).map(decodeURIComponent));
        return { status: method === "POST" ? 201 : 200, body: { data } };
      } catch (e) {
        if (e instanceof ForumError) {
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
