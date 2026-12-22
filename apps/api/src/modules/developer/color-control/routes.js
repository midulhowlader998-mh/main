// ধাপ ৭০৮ প্রান্তবিন্দু কারখানা — ভাগ করা সার্ভারে এখানে যুক্ত নয়;
// সমন্বয়কারী বসাবেন। সব পথ developer/color-control উপসর্গে, যাতে
// থিম-ছাঁচ বা নকশা-ব্যবস্থার পৃষ্ঠের সঙ্গে সংঘর্ষ না হয়। ভাড়াটে,
// অভিনেতা ও ভূমিকা শুধু হোস্ট অধিবেশন থেকে।
import { errorMessages } from "./errors.js";
import {
  paletteGalleryScreen, palettePreviewScreen, brandScreen, colorErrorScreen,
} from "./screen.js";

const BASE = "/api/developer/color-control";
export const COLOR_CONTROL_ROUTES = Object.freeze([
  `GET ${BASE}`,
  `GET ${BASE}/screen`,
  `GET ${BASE}/tokens`,
  `POST ${BASE}/contrast-check`,
  `POST ${BASE}/preview`,
  `POST ${BASE}`,
  `GET ${BASE}/:slug`,
  `POST ${BASE}/:slug/update`,
  `POST ${BASE}/:slug/submit`,
  `POST ${BASE}/:slug/review`,
  `POST ${BASE}/:slug/publish`,
  `POST ${BASE}/:slug/yank`,
  `POST ${BASE}/:slug/preview`,
  `GET ${BASE}/brand`,
  `GET ${BASE}/brand/screen`,
  `POST ${BASE}/brand/preview`,
  `POST ${BASE}/brand/apply`,
  `POST ${BASE}/brand/rollback`,
  `POST ${BASE}/brand/revert-default`,
  `GET ${BASE}/admin/audit`,
  `GET ${BASE}/admin/stats`,
]);

export function createColorControlRoutes(service) {
  const actorOf = (c) => ({
    tenantId: c.tenantId ?? null, actorId: c.actorId ?? null,
    role: c.role ?? "member",
  });
  return async function handle({ method, path, actor = {}, body = {}, query = {} } = {}) {
    const locale = query.locale === "en" ? "en" : "bn";
    const clean = String(path ?? "").split("?")[0];
    const a = actorOf(actor);
    try {
      const dec = (s) => decodeURIComponent(s);
      if (method === "GET" && clean === BASE)
        return { status: 200, body: service.listPalettes(a, { status: query.status }) };
      if (method === "GET" && clean === `${BASE}/screen`) {
        const result = service.listPalettes(a, { status: query.status });
        return { status: 200, body: { screen: paletteGalleryScreen(result, locale), total: result.total } };
      }
      if (method === "GET" && clean === `${BASE}/tokens`)
        return { status: 200, body: service.catalog(a) };
      if (method === "POST" && clean === `${BASE}/contrast-check`)
        return { status: 200, body: service.contrastCheck(a, body) };
      if (method === "POST" && clean === `${BASE}/preview`) {
        const preview = service.previewDraft(a, body);
        return { status: 200, body: { ...preview, screen: palettePreviewScreen(preview, locale) } };
      }
      if (method === "POST" && clean === BASE)
        return { status: 201, body: service.createPalette(a, body) };
      if (method === "GET" && clean === `${BASE}/admin/audit`)
        return { status: 200, body: service.auditTrail(a) };
      if (method === "GET" && clean === `${BASE}/admin/stats`)
        return { status: 200, body: service.stats(a) };

      const brandAction = clean.match(
        new RegExp(`^${BASE}/brand(?:/(screen|preview|apply|rollback|revert-default))?$`));
      if (brandAction) {
        const action = brandAction[1] ?? null;
        if (method === "GET" && action === null)
          return { status: 200, body: service.getBrand(a) };
        if (method === "GET" && action === "screen")
          return { status: 200, body: { screen: brandScreen(service.getBrand(a), locale) } };
        if (method === "POST" && action === "preview") {
          const preview = service.previewBrand(a, body);
          return { status: 200, body: { ...preview, screen: palettePreviewScreen(preview, locale) } };
        }
        if (method === "POST" && action === "apply")
          return { status: 200, body: service.applyBrand(a, body) };
        if (method === "POST" && action === "rollback")
          return { status: 200, body: service.rollbackBrand(a) };
        if (method === "POST" && action === "revert-default")
          return { status: 200, body: service.revertBrandToDefault(a) };
      }

      const slugAction = clean.match(
        new RegExp(`^${BASE}/([^/]+)/(update|submit|review|publish|yank|preview)$`));
      if (method === "POST" && slugAction) {
        const slug = dec(slugAction[1]), action = slugAction[2];
        if (action === "update")
          return { status: 200, body: service.updatePalette(a, slug, body) };
        if (action === "submit")
          return { status: 200, body: service.submitPalette(a, slug) };
        if (action === "review")
          return { status: 200, body: service.reviewPalette(a, slug, body) };
        if (action === "publish")
          return { status: 200, body: service.publishPalette(a, slug, body) };
        if (action === "yank")
          return { status: 200, body: service.yankPalette(a, slug, body) };
        const preview = service.previewPalette(a, slug);
        return { status: 200, body: { ...preview, screen: palettePreviewScreen(preview, locale) } };
      }
      const getOne = clean.match(new RegExp(`^${BASE}/([^/]+)$`));
      if (method === "GET" && getOne)
        return { status: 200, body: service.getPalette(a, dec(getOne[1])) };

      const known = clean === BASE || clean.startsWith(`${BASE}/`);
      const code = known ? "VALIDATION" : "NOT_FOUND";
      return { status: known ? 405 : 404,
        body: { error: { code, messages: errorMessages(code) },
          screen: colorErrorScreen(code, locale) } };
    } catch (e) {
      const code = e.code ?? "INTERNAL";
      const status = e instanceof URIError ? 404 : (e.status ?? 500);
      const finalCode = e instanceof URIError ? "NOT_FOUND" : code;
      return { status,
        body: { error: { code: finalCode, messages: errorMessages(finalCode),
            ...(e.details ? { details: e.details } : {}) },
          screen: colorErrorScreen(finalCode, locale) } };
    }
  };
}
