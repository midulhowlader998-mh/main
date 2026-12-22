// ধাপ ৫৫৩ প্রান্তবিন্দু কারখানা — ভাগ করা সার্ভারে এখানে যুক্ত নয়;
// সমন্বয়কারী বসাবেন। ভাড়াটে/অভিনেতা/ভূমিকা শুধু হোস্ট অধিবেশন থেকে;
// মূল অংশে (body) কপি এলে সেবা প্রত্যাখ্যান করে।
import { errorMessages } from "./errors.js";
import { themeGalleryScreen, siteThemeScreen, themeErrorScreen } from "./screen.js";

export const THEME_STRUCTURE_ROUTES = Object.freeze([
  "GET /api/themes",
  "GET /api/themes/screen",
  "GET /api/themes/:slug",
  "POST /api/developer/themes",
  "POST /api/developer/themes/:slug/versions",
  "POST /api/developer/themes/:slug/versions/:version/review",
  "POST /api/developer/themes/:slug/versions/:version/publish",
  "POST /api/developer/themes/:slug/versions/:version/yank",
  "POST /api/sites",
  "GET /api/sites/:id/theme",
  "GET /api/sites/:id/theme/screen",
  "POST /api/sites/:id/theme/preview",
  "GET /api/sites/:id/theme/preview/:previewId",
  "POST /api/sites/:id/theme/apply",
  "POST /api/sites/:id/theme/settings",
  "POST /api/sites/:id/theme/rollback",
  "POST /api/sites/:id/theme/revert-default",
  "GET /api/admin/themes/audit",
  "GET /api/admin/themes/stats",
]);

export function createThemeStructureRoutes(service) {
  const actorOf = (c) => ({
    tenantId: c.tenantId ?? null, actorId: c.actorId ?? null,
    role: c.role ?? "site_owner",
  });
  return async function handle({ method, path, actor = {}, body = {}, query = {} } = {}) {
    const locale = query.locale === "en" ? "en" : "bn";
    const clean = String(path ?? "").split("?")[0];
    const a = actorOf(actor);
    try {
      if (method === "GET" && clean === "/api/themes")
        return { status: 200, body: service.listThemes(a, { siteType: query.siteType }) };
      if (method === "GET" && clean === "/api/themes/screen") {
        const result = service.listThemes(a, { siteType: query.siteType });
        return { status: 200, body: { screen: themeGalleryScreen(result, locale), total: result.total } };
      }
      if (method === "POST" && clean === "/api/developer/themes")
        return { status: 201, body: service.submitTheme(a, body) };
      if (method === "POST" && clean === "/api/sites")
        return { status: 201, body: service.registerSite(a, body) };
      if (method === "GET" && clean === "/api/admin/themes/audit")
        return { status: 200, body: service.auditTrail(a) };
      if (method === "GET" && clean === "/api/admin/themes/stats")
        return { status: 200, body: service.stats(a) };

      const versionAction = clean.match(
        /^\/api\/developer\/themes\/([^/]+)\/versions\/([^/]+)\/(review|publish|yank)$/);
      if (method === "POST" && versionAction) {
        const slug = decodeURIComponent(versionAction[1]);
        const version = decodeURIComponent(versionAction[2]);
        if (versionAction[3] === "review")
          return { status: 200, body: service.reviewTheme(a, slug, version, body) };
        if (versionAction[3] === "publish")
          return { status: 200, body: service.publishTheme(a, slug, version) };
        return { status: 200, body: service.yankTheme(a, slug, version, body) };
      }
      const newVersion = clean.match(/^\/api\/developer\/themes\/([^/]+)\/versions$/);
      if (method === "POST" && newVersion)
        return { status: 201, body: service.submitVersion(a, decodeURIComponent(newVersion[1]), body) };

      const previewGet = clean.match(/^\/api\/sites\/([^/]+)\/theme\/preview\/([^/]+)$/);
      if (method === "GET" && previewGet)
        return { status: 200, body: service.getPreview(
          a, decodeURIComponent(previewGet[1]), decodeURIComponent(previewGet[2])) };

      const siteTheme = clean.match(
        /^\/api\/sites\/([^/]+)\/theme(?:\/(screen|preview|apply|settings|rollback|revert-default))?$/);
      if (siteTheme) {
        const siteId = decodeURIComponent(siteTheme[1]);
        const action = siteTheme[2] ?? null;
        if (method === "GET" && action === null)
          return { status: 200, body: service.getSiteTheme(a, siteId) };
        if (method === "GET" && action === "screen")
          return { status: 200, body: { screen: siteThemeScreen(service.getSiteTheme(a, siteId), locale) } };
        if (method === "POST" && action === "preview")
          return { status: 201, body: service.previewTheme(a, siteId, body) };
        if (method === "POST" && action === "apply")
          return { status: 200, body: await service.applyTheme(a, siteId, body) };
        if (method === "POST" && action === "settings")
          return { status: 200, body: service.updateSettings(a, siteId, body) };
        if (method === "POST" && action === "rollback")
          return { status: 200, body: service.rollbackTheme(a, siteId) };
        if (method === "POST" && action === "revert-default")
          return { status: 200, body: service.revertToDefault(a, siteId) };
      }

      const themeGet = clean.match(/^\/api\/themes\/([^/]+)$/);
      if (method === "GET" && themeGet)
        return { status: 200, body: service.getTheme(a, decodeURIComponent(themeGet[1])) };

      const known = clean.startsWith("/api/themes") || clean.startsWith("/api/developer/themes")
        || clean.startsWith("/api/sites") || clean.startsWith("/api/admin/themes");
      const code = known ? "VALIDATION" : "NOT_FOUND";
      return { status: known ? 405 : 404,
        body: { error: { code, messages: errorMessages(code) },
          screen: themeErrorScreen(code, locale) } };
    } catch (e) {
      const code = e.code ?? "INTERNAL";
      return { status: e.status ?? 500,
        body: { error: { code, messages: errorMessages(code) },
          screen: themeErrorScreen(code, locale) } };
    }
  };
}
