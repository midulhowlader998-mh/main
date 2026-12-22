// ধাপ ৬০৩ প্রান্তবিন্দু কারখানা — ভাগ করা সার্ভারে এখানে যুক্ত নয়;
// সমন্বয়কারী বসাবেন। ভাড়াটে/অভিনেতা/ভূমিকা শুধু হোস্ট অধিবেশন থেকে;
// মূল অংশে (body) কপি এলে সেবা প্রত্যাখ্যান করে।
import { errorMessages } from "./errors.js";
import { miniAppScreen, miniAppErrorScreen } from "./screen.js";

export const MINI_APP_STRUCTURE_ROUTES = Object.freeze([
  "GET /api/mini-apps",
  "GET /api/mini-apps/screen",
  "GET /api/mini-apps/:slug",
  "POST /api/mini-apps/:slug/launch",
  "POST /api/developer/mini-apps",
  "PUT /api/developer/mini-apps/:slug/versions/:version",
  "POST /api/developer/mini-apps/:slug/versions",
  "POST /api/developer/mini-apps/:slug/versions/:version/submit",
  "POST /api/developer/mini-apps/:slug/versions/:version/review",
  "POST /api/developer/mini-apps/:slug/versions/:version/clear-copy-hold",
  "POST /api/developer/mini-apps/:slug/versions/:version/publish",
  "POST /api/developer/mini-apps/:slug/versions/:version/yank",
  "POST /api/admin/mini-apps/writes",
  "GET /api/admin/mini-apps/audit",
  "GET /api/admin/mini-apps/stats",
]);

export function createMiniAppStructureRoutes(service) {
  const actorOf = (c) => ({
    tenantId: c.tenantId ?? null, actorId: c.actorId ?? null, role: c.role ?? null,
  });
  return async function handle({ method, path, actor = {}, body = {}, query = {} } = {}) {
    const locale = query.locale === "en" ? "en" : "bn";
    const clean = String(path ?? "").split("?")[0];
    const a = actorOf(actor);
    try {
      if (method === "GET" && clean === "/api/mini-apps")
        return { status: 200, body: service.list(a) };
      if (method === "GET" && clean === "/api/mini-apps/screen") {
        const result = service.list(a);
        return { status: 200, body: { screen: miniAppScreen(result, locale), total: result.total } };
      }
      if (method === "POST" && clean === "/api/developer/mini-apps")
        return { status: 201, body: service.createDraft(a, body) };
      if (method === "POST" && clean === "/api/admin/mini-apps/writes")
        return { status: 200, body: service.setWrites(a, body) };
      if (method === "GET" && clean === "/api/admin/mini-apps/audit")
        return { status: 200, body: service.auditTrail(a) };
      if (method === "GET" && clean === "/api/admin/mini-apps/stats")
        return { status: 200, body: service.stats(a) };

      const versionAction = clean.match(
        /^\/api\/developer\/mini-apps\/([^/]+)\/versions\/([^/]+)\/(submit|review|clear-copy-hold|publish|yank)$/);
      if (method === "POST" && versionAction) {
        const slug = decodeURIComponent(versionAction[1]);
        const version = decodeURIComponent(versionAction[2]);
        const action = versionAction[3];
        if (action === "submit") return { status: 200, body: service.submit(a, slug, version) };
        if (action === "review") return { status: 200, body: service.review(a, slug, version, body) };
        if (action === "clear-copy-hold")
          return { status: 200, body: service.clearCopyHold(a, slug, version, body) };
        if (action === "publish") return { status: 200, body: service.publish(a, slug, version) };
        return { status: 200, body: service.yank(a, slug, version, body) };
      }
      const draftPut = clean.match(/^\/api\/developer\/mini-apps\/([^/]+)\/versions\/([^/]+)$/);
      if (method === "PUT" && draftPut)
        return { status: 200, body: service.updateDraft(
          a, decodeURIComponent(draftPut[1]), decodeURIComponent(draftPut[2]), body) };
      const newVersion = clean.match(/^\/api\/developer\/mini-apps\/([^/]+)\/versions$/);
      if (method === "POST" && newVersion)
        return { status: 201, body: service.createVersionDraft(
          a, decodeURIComponent(newVersion[1]), body) };
      const launch = clean.match(/^\/api\/mini-apps\/([^/]+)\/launch$/);
      if (method === "POST" && launch)
        return { status: 200, body: await service.launch(a, decodeURIComponent(launch[1]), body) };
      const getOne = clean.match(/^\/api\/mini-apps\/([^/]+)$/);
      if (method === "GET" && getOne)
        return { status: 200, body: service.get(a, decodeURIComponent(getOne[1])) };

      const known = clean.startsWith("/api/mini-apps")
        || clean.startsWith("/api/developer/mini-apps")
        || clean.startsWith("/api/admin/mini-apps");
      const code = known ? "VALIDATION" : "NOT_FOUND";
      return { status: known ? 405 : 404,
        body: { error: { code, messages: errorMessages(code) },
          screen: miniAppErrorScreen(code, locale) } };
    } catch (e) {
      const code = e.code ?? "INTERNAL";
      return { status: e.status ?? 500,
        body: { error: { code, messages: errorMessages(code) },
          screen: miniAppErrorScreen(code, locale) } };
    }
  };
}
