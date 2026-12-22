// ধাপ ৬৯৮ প্রান্তবিন্দু কারখানা — ভাগ করা সার্ভারে এখানে যুক্ত নয়;
// সমন্বয়কারী বসাবেন। ভাড়াটে/অভিনেতা/ভূমিকা/বয়স শুধু হোস্ট অধিবেশন
// থেকে; মূল অংশে (body) কপি এলে সেবা প্রত্যাখ্যান করে।
import { errorMessages } from "./errors.js";
import { supportCategoryScreen, supportQuestionListScreen,
  supportDiscussionScreen, supportModerationScreen, supportErrorScreen } from "./screen.js";

export const SUPPORT_FORUM_ROUTES = Object.freeze([
  "GET /api/developer/support/categories",
  "GET /api/developer/support/categories/screen",
  "GET /api/developer/support/questions",
  "GET /api/developer/support/questions/screen",
  "POST /api/developer/support/questions",
  "POST /api/developer/support/questions/suggest-similar",
  "GET /api/developer/support/search",
  "GET /api/developer/support/search/screen",
  "GET /api/developer/support/questions/:id",
  "GET /api/developer/support/questions/:id/screen",
  "PATCH /api/developer/support/questions/:id",
  "DELETE /api/developer/support/questions/:id",
  "POST /api/developer/support/questions/:id/answers",
  "POST /api/developer/support/questions/:id/report",
  "PATCH /api/developer/support/answers/:id",
  "DELETE /api/developer/support/answers/:id",
  "POST /api/developer/support/answers/:id/accept",
  "POST /api/developer/support/answers/:id/unaccept",
  "POST /api/developer/support/answers/:id/report",
  "GET /api/admin/developer-support/reports",
  "GET /api/admin/developer-support/reports/screen",
  "POST /api/admin/developer-support/reports/:id/decide",
  "POST /api/developer/support/reports/:id/appeal",
  "POST /api/admin/developer-support/appeals/:id/decide",
  "POST /api/admin/developer-support/questions/:id/moderate",
  "POST /api/admin/developer-support/answers/:id/moderate",
  "GET /api/admin/developer-support/safety-flags",
  "GET /api/admin/developer-support/audit",
  "GET /api/admin/developer-support/stats",
]);

export function createSupportForumRoutes(service) {
  const actorOf = (c) => ({
    tenantId: c.tenantId ?? null, actorId: c.actorId ?? null,
    role: c.role ?? "developer", ageBand: c.ageBand,
  });
  return async function handle({ method, path, actor = {}, body = {}, query = {} } = {}) {
    const locale = query.locale === "en" ? "en" : "bn";
    const clean = String(path ?? "").split("?")[0];
    const a = actorOf(actor);
    const q = { ...query }; delete q.locale;
    if (q.solved !== undefined) q.solved = q.solved === true || q.solved === "true";
    if (q.limit !== undefined && typeof q.limit === "string") q.limit = Number(q.limit);
    try {
      const seg = (re) => {
        const m = clean.match(re);
        return m ? m.slice(1).map((s) => {
          if (s === undefined) return undefined;
          try { return decodeURIComponent(s); } catch { return null; }
        }) : null;
      };
      const badId = (parts) => parts?.includes(null);
      let p;
      if (method === "GET" && clean === "/api/developer/support/categories")
        return { status: 200, body: await service.listCategories(a) };
      if (method === "GET" && clean === "/api/developer/support/categories/screen")
        return { status: 200, body: { screen: supportCategoryScreen(await service.listCategories(a), locale) } };
      if (method === "GET" && clean === "/api/developer/support/questions")
        return { status: 200, body: await service.listQuestions(a, q) };
      if (method === "GET" && clean === "/api/developer/support/questions/screen") {
        const result = await service.listQuestions(a, q);
        return { status: 200, body: { screen: supportQuestionListScreen(result, locale), total: result.total } };
      }
      if (method === "POST" && clean === "/api/developer/support/questions")
        return { status: 201, body: await service.createQuestion(a, body) };
      if (method === "POST" && clean === "/api/developer/support/questions/suggest-similar")
        return { status: 200, body: await service.suggestSimilar(a, body) };
      if (method === "GET" && clean === "/api/developer/support/search")
        return { status: 200, body: await service.search(a, q) };
      if (method === "GET" && clean === "/api/developer/support/search/screen") {
        const result = await service.search(a, q);
        return { status: 200, body: { screen: supportQuestionListScreen(result, locale), total: result.total } };
      }
      if (method === "GET" && clean === "/api/admin/developer-support/reports")
        return { status: 200, body: await service.listReports(a) };
      if (method === "GET" && clean === "/api/admin/developer-support/reports/screen") {
        const result = await service.listReports(a);
        return { status: 200, body: { screen: supportModerationScreen(result, locale), total: result.total } };
      }
      if (method === "GET" && clean === "/api/admin/developer-support/safety-flags")
        return { status: 200, body: await service.listSafetyFlags(a) };
      if (method === "GET" && clean === "/api/admin/developer-support/audit")
        return { status: 200, body: await service.auditTrail(a) };
      if (method === "GET" && clean === "/api/admin/developer-support/stats")
        return { status: 200, body: await service.stats(a) };

      p = seg(/^\/api\/developer\/support\/questions\/([^/]+)(?:\/(screen|answers|report))?$/);
      if (p && !badId(p)) {
        const [id, action] = p;
        if (method === "GET" && action === undefined)
          return { status: 200, body: await service.getQuestion(a, id) };
        if (method === "GET" && action === "screen")
          return { status: 200, body: { screen: supportDiscussionScreen(await service.getQuestion(a, id), locale) } };
        if (method === "PATCH" && action === undefined)
          return { status: 200, body: await service.editQuestion(a, id, body) };
        if (method === "DELETE" && action === undefined)
          return { status: 200, body: await service.deleteQuestion(a, id) };
        if (method === "POST" && action === "answers")
          return { status: 201, body: await service.createAnswer(a, id, body) };
        if (method === "POST" && action === "report")
          return { status: 201, body: await service.reportContent(a, { ...body, questionId: id, answerId: undefined }) };
      }
      p = seg(/^\/api\/developer\/support\/answers\/([^/]+)(?:\/(accept|unaccept|report))?$/);
      if (p && !badId(p)) {
        const [id, action] = p;
        if (method === "PATCH" && action === undefined)
          return { status: 200, body: await service.editAnswer(a, id, body) };
        if (method === "DELETE" && action === undefined)
          return { status: 200, body: await service.deleteAnswer(a, id) };
        if (method === "POST" && action === "accept")
          return { status: 200, body: await service.acceptAnswer(a, id) };
        if (method === "POST" && action === "unaccept")
          return { status: 200, body: await service.unacceptAnswer(a, id) };
        if (method === "POST" && action === "report")
          return { status: 201, body: await service.reportContent(a, { ...body, answerId: id }) };
      }
      p = seg(/^\/api\/admin\/developer-support\/reports\/([^/]+)\/decide$/);
      if (p && !badId(p) && method === "POST")
        return { status: 200, body: await service.decideReport(a, p[0], body) };
      p = seg(/^\/api\/developer\/support\/reports\/([^/]+)\/appeal$/);
      if (p && !badId(p) && method === "POST")
        return { status: 201, body: await service.appealModeration(a, p[0], body) };
      p = seg(/^\/api\/admin\/developer-support\/appeals\/([^/]+)\/decide$/);
      if (p && !badId(p) && method === "POST")
        return { status: 200, body: await service.decideAppeal(a, p[0], body) };
      p = seg(/^\/api\/admin\/developer-support\/questions\/([^/]+)\/moderate$/);
      if (p && !badId(p) && method === "POST")
        return { status: 200, body: await service.moderateQuestion(a, p[0], body) };
      p = seg(/^\/api\/admin\/developer-support\/answers\/([^/]+)\/moderate$/);
      if (p && !badId(p) && method === "POST")
        return { status: 200, body: await service.moderateAnswer(a, p[0], body) };

      const known = clean.startsWith("/api/developer/support")
        || clean.startsWith("/api/admin/developer-support");
      const code = known ? "VALIDATION" : "NOT_FOUND";
      return { status: known ? 405 : 404,
        body: { error: { code, messages: errorMessages(code) },
          screen: supportErrorScreen(code, locale) } };
    } catch (e) {
      const code = e.code ?? "INTERNAL";
      return { status: e.status ?? 500,
        body: { error: { code, messages: errorMessages(code) },
          screen: supportErrorScreen(code, locale) } };
    }
  };
}
