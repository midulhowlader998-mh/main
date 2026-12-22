// ধাপ ৬৭৩ প্রান্তবিন্দু কারখানা — ভাগ করা সার্ভারে এখানে যুক্ত নয়;
// সমন্বয়কারী বসাবেন। সব পথ developer/theme-templates উপসর্গে, যাতে
// থিম-কাঠামোর /api/themes পৃষ্ঠের সঙ্গে সংঘর্ষ না হয়। ভাড়াটে,
// অভিনেতা ও ভূমিকা শুধু হোস্ট অধিবেশন থেকে।
import { errorMessages } from "./errors.js";
import {
  templateGalleryScreen, siteTemplateScreen, templatePreviewScreen,
  templateErrorScreen,
} from "./screen.js";

const BASE = "/api/developer/theme-templates";
export const THEME_TEMPLATE_ROUTES = Object.freeze([
  `GET ${BASE}`,
  `GET ${BASE}/screen`,
  `GET ${BASE}/categories`,
  `POST ${BASE}`,
  `GET ${BASE}/:slug`,
  `POST ${BASE}/:slug/versions`,
  `POST ${BASE}/:slug/versions/:version/review`,
  `POST ${BASE}/:slug/versions/:version/publish`,
  `POST ${BASE}/:slug/versions/:version/yank`,
  `POST ${BASE}/sites`,
  `GET ${BASE}/sites/:id/assignment`,
  `GET ${BASE}/sites/:id/screen`,
  `POST ${BASE}/sites/:id/preview`,
  `GET ${BASE}/sites/:id/preview/:previewId`,
  `POST ${BASE}/sites/:id/apply`,
  `POST ${BASE}/sites/:id/rollback`,
  `POST ${BASE}/sites/:id/revert-default`,
  `GET ${BASE}/admin/audit`,
  `GET ${BASE}/admin/stats`,
]);

export function createThemeTemplateRoutes(service) {
  const actorOf = (c) => ({
    tenantId: c.tenantId ?? null, actorId: c.actorId ?? null,
    role: c.role ?? "site_owner",
  });
  return async function handle({ method, path, actor = {}, body = {}, query = {} } = {}) {
    const locale = query.locale === "en" ? "en" : "bn";
    const clean = String(path ?? "").split("?")[0];
    const a = actorOf(actor);
    try {
      const dec = (s) => decodeURIComponent(s);
      if (method === "GET" && clean === BASE)
        return { status: 200, body: service.listTemplates(a, { category: query.category, siteType: query.siteType }) };
      if (method === "GET" && clean === `${BASE}/screen`) {
        const result = service.listTemplates(a, { category: query.category, siteType: query.siteType });
        return { status: 200, body: { screen: templateGalleryScreen(result, locale), total: result.total } };
      }
      if (method === "GET" && clean === `${BASE}/categories`)
        return { status: 200, body: service.categories(a) };
      if (method === "POST" && clean === BASE)
        return { status: 201, body: service.submitTemplate(a, body) };
      if (method === "POST" && clean === `${BASE}/sites`)
        return { status: 201, body: service.registerSite(a, body) };
      if (method === "GET" && clean === `${BASE}/admin/audit`)
        return { status: 200, body: service.auditTrail(a) };
      if (method === "GET" && clean === `${BASE}/admin/stats`)
        return { status: 200, body: service.stats(a) };

      const versionAction = clean.match(
        new RegExp(`^${BASE}/([^/]+)/versions/([^/]+)/(review|publish|yank)$`));
      if (method === "POST" && versionAction) {
        const slug = dec(versionAction[1]), version = dec(versionAction[2]);
        if (versionAction[3] === "review")
          return { status: 200, body: service.reviewTemplate(a, slug, version, body) };
        if (versionAction[3] === "publish")
          return { status: 200, body: service.publishTemplate(a, slug, version) };
        return { status: 200, body: service.yankTemplate(a, slug, version, body) };
      }
      const newVersion = clean.match(new RegExp(`^${BASE}/([^/]+)/versions$`));
      if (method === "POST" && newVersion)
        return { status: 201, body: service.submitVersion(a, dec(newVersion[1]), body) };

      const previewGet = clean.match(new RegExp(`^${BASE}/sites/([^/]+)/preview/([^/]+)$`));
      if (method === "GET" && previewGet) {
        const preview = service.getPreview(a, dec(previewGet[1]), dec(previewGet[2]));
        return { status: 200, body: { ...preview, screen: templatePreviewScreen(preview, locale) } };
      }
      const siteAction = clean.match(
        new RegExp(`^${BASE}/sites/([^/]+)/(assignment|screen|preview|apply|rollback|revert-default)$`));
      if (siteAction) {
        const siteId = dec(siteAction[1]), action = siteAction[2];
        if (method === "GET" && action === "assignment")
          return { status: 200, body: service.getSiteTemplate(a, siteId) };
        if (method === "GET" && action === "screen")
          return { status: 200, body: { screen: siteTemplateScreen(service.getSiteTemplate(a, siteId), locale) } };
        if (method === "POST" && action === "preview") {
          const preview = service.previewTemplate(a, siteId, body);
          return { status: 201, body: { ...preview, screen: templatePreviewScreen(preview, locale) } };
        }
        if (method === "POST" && action === "apply")
          return { status: 200, body: await service.applyTemplate(a, siteId, body) };
        if (method === "POST" && action === "rollback")
          return { status: 200, body: service.rollbackTemplate(a, siteId) };
        if (method === "POST" && action === "revert-default")
          return { status: 200, body: service.revertToDefault(a, siteId) };
      }
      const getOne = clean.match(new RegExp(`^${BASE}/([^/]+)$`));
      if (method === "GET" && getOne)
        return { status: 200, body: service.getTemplate(a, dec(getOne[1])) };

      const known = clean === BASE || clean.startsWith(`${BASE}/`);
      const code = known ? "VALIDATION" : "NOT_FOUND";
      return { status: known ? 405 : 404,
        body: { error: { code, messages: errorMessages(code) },
          screen: templateErrorScreen(code, locale) } };
    } catch (e) {
      const code = e.code ?? "INTERNAL";
      const status = e instanceof URIError ? 404 : (e.status ?? 500);
      const finalCode = e instanceof URIError ? "NOT_FOUND" : code;
      return { status,
        body: { error: { code: finalCode, messages: errorMessages(finalCode),
            ...(e.details ? { details: e.details } : {}) },
          screen: templateErrorScreen(finalCode, locale) } };
    }
  };
}
